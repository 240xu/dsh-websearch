/**
 * @module dsh-websearch/thorough-rank
 *
 * Thorough-mode fusion and coverage ranking. Pure and dependency-free:
 * each variant carries that query's raw per-backend lists, so ranking never
 * makes another request. The result is fully deduped and ordered but left
 * untruncated for the provider's existing maxResults/seam handling.
 */

import { canonicalUrlKey, canMergeTitles, titleIdentity, rerankSources, tokenize, tokenSimilarity } from "./util/rank.js";
import { RRF_K, rrfFuse } from "./rrf.js";
import { preferredDocument } from "./document-match.js";

const MAX_TEXT_CHARS = 400;
const TITLE_DUP_THRESHOLD = 0.9;
const FILL_FIELDS = ["title", "snippet", "publishedAt"];

// Base rank is backend RRF plus the existing lexical rank and query-term
// coverage. Both extra terms are expressed on the RRF scale (1 / RRF_K).
const LEXICAL_RANK_WEIGHT = 0.5;
const TERM_COVERAGE_WEIGHT = 1;

// Greedy top-K selection: prefer valid new query terms, then softly demote
// near-duplicate content and same-host repeats. Every penalty is soft so a
// relevant result can still backfill when no better alternative exists.
const NEW_INFO_WEIGHT = 0.07;
const SIMILARITY_THRESHOLD = 0.3;
const SIMILARITY_WEIGHT = 0.035;
const COVERAGE_RELIEF = 0.7;
const NEW_ENTITY_FACTOR = 0.1;
const VERSION_RELIEF = 0.3;
const SAME_HOST_WEIGHT = 0.0003;
const SAME_HOST_CAP = 2;

// Same English function words as util/rank's reranker; CJK conjunctions are
// excluded from coverage terms only (token similarity still sees every token).
const QUERY_STOPWORDS = new Set([
  ..."a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my no not of on or our should so than that the their them then there these they this to was we were what when where which who why will with would you your".split(" "),
  ..."和与及或的之吗呢吧啊了",
]);

function isValidSource(source) {
  if (!source || typeof source.url !== "string" || !/^https?:\/\//i.test(source.url)) return false;
  try {
    const url = new URL(source.url);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function boundedText(value) {
  return typeof value === "string" ? value.slice(0, MAX_TEXT_CHARS) : "";
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function numericTokens(tokens) {
  const nums = new Set();
  for (const token of tokens) if (/^\d+$/.test(token)) nums.add(token);
  return nums;
}

function analyzeText(source) {
  const title = boundedText(source.title);
  const snippet = boundedText(source.snippet);
  const url = boundedText(source.url);
  const titleTokens = tokenize(title);
  const snippetTokens = tokenize(snippet);
  const urlTokens = tokenize(url);
  const all = new Set([...titleTokens, ...snippetTokens, ...urlTokens]);
  const content = new Set([...titleTokens, ...snippetTokens]);
  return {
    titleTokens,
    content,
    all,
    nums: numericTokens(titleTokens),
    host: hostOf(source.url),
  };
}

function queryContentTokens(query) {
  return [...tokenize(boundedText(typeof query === "string" ? query : ""))].filter(
    (token) => !QUERY_STOPWORDS.has(token),
  );
}

function isSingleHanToken(token) {
  return typeof token === "string" && /^[\u3400-\u9fff]$/.test(token);
}

/** Read all variant lists once, dedupe per list and merge same-URL fields. */
function collectCandidates(variants, query) {
  const safeVariants = Array.isArray(variants) ? variants : [];
  const multi = safeVariants.length > 1;
  const mainVariantIndex = safeVariants.findIndex((variant) => variant && variant.query === query);
  const records = new Map();
  const order = [];
  const flatLists = [];
  const flatWeights = [];
  let ordinal = 0;

  for (let vi = 0; vi < safeVariants.length; vi += 1) {
    const variant = safeVariants[vi];
    if (!variant) continue;
    const weight = multi && variant.query === query ? 2 : 1;
    const rawLists = Array.isArray(variant.lists) ? variant.lists : [];
    const validLists = rawLists.map((list) => (
      Array.isArray(list) ? list.filter((source) => isValidSource(source)) : []
    ));
    const normalizedLists = validLists.map((list) => {
      const seen = new Set();
      const out = [];
      for (const source of list) {
        const key = canonicalUrlKey(source.url);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(source);
      }
      return out;
    });

    // Rank-major rotation over this variant's backends preserves the old
    // fan-out first-seen order while each backend keeps its own rank.
    const longest = normalizedLists.reduce((max, list) => Math.max(max, list.length), 0);
    for (let rank = 0; rank < longest; rank += 1) {
      for (let li = 0; li < normalizedLists.length; li += 1) {
        const source = normalizedLists[li][rank];
        if (source === undefined) continue;
        const key = canonicalUrlKey(source.url);
        let record = records.get(key);
        if (!record) {
          record = {
            key,
            source: { ...source },
            order: ordinal++,
            variantIndices: new Set(),
            text: null,
            rrf: 0,
            lexRank: 0,
            coverage: 0,
            covTokens: [],
            base: 0,
          };
          records.set(key, record);
          order.push(record);
        } else {
          for (const field of FILL_FIELDS) {
            if (!record.source[field] && source[field]) record.source[field] = source[field];
          }
        }
        record.variantIndices.add(vi);
        if (vi === mainVariantIndex && rank < 2) record.mainHead = true;
      }
    }

    // Duplicate occurrences inside one list do not vote or shift first-seen
    // order, but they can still fill fields missing from the best-ranked copy.
    for (const list of validLists) {
      for (const source of list) {
        const record = records.get(canonicalUrlKey(source.url));
        if (!record) continue;
        for (const field of FILL_FIELDS) {
          if (!record.source[field] && source[field]) record.source[field] = source[field];
        }
      }
    }

    for (const list of normalizedLists) {
      if (list.length === 0) continue;
      flatLists.push(list);
      flatWeights.push(weight);
    }
  }

  return { records: order, flatLists, flatWeights, mainVariantIndex };
}

function compareBase(a, b) {
  return (b.base - a.base) || (a.order - b.order);
}

function dedupeByTitle(ordered, first, document) {
  const kept = [];
  for (const record of ordered) record.identity = titleIdentity(record.key, boundedText(record.source.title));
  if (first) kept.push(first);
  if (document && document !== first) kept.push(document);
  for (const record of ordered) {
    if (record === first || record === document) continue;
    const title = record.source.title;
    if (typeof title !== "string" || title.length === 0) {
      kept.push(record);
      continue;
    }
    const duplicate = kept.some((existing) => {
      if (typeof existing.source.title !== "string" || existing.source.title.length === 0) return false;
      if (!canMergeTitles(record.identity, existing.identity)) return false;
      return tokenSimilarity(existing.text.titleTokens, record.text.titleTokens) >= TITLE_DUP_THRESHOLD;
    });
    if (!duplicate) kept.push(record);
  }
  return kept;
}

function diversityScore(record, covered, hostCounts, queryTokens) {
  let newCount = 0;
  for (const token of record.covTokens) if (!covered.has(token)) newCount += 1;
  const gain = queryTokens.length > 0
    ? (newCount / queryTokens.length) * NEW_INFO_WEIGHT
    : 0;

  let penalty = 0;
  if (record.maxSimilarity > SIMILARITY_THRESHOLD) {
    let factor = (record.maxSimilarity - SIMILARITY_THRESHOLD) / (1 - SIMILARITY_THRESHOLD);
    if (newCount > 0) factor *= NEW_ENTITY_FACTOR;
    if (record.versionSignal) factor *= VERSION_RELIEF;
    penalty += SIMILARITY_WEIGHT * factor * (1 - COVERAGE_RELIEF * record.coverage);
  }
  const sameHost = hostCounts.get(record.text.host) ?? 0;
  if (sameHost > 0) {
    penalty += SAME_HOST_WEIGHT * Math.min(SAME_HOST_CAP, sameHost) * (newCount > 0 ? 0.25 : 1);
  }
  return record.base + gain - penalty;
}

/**
 * Fuse thorough-mode variant lists and order the candidates for the top K.
 *
 * The primary variant is the one whose `query` equals `options.query`; empty
 * or missing primary results degrade to the derived variants. Candidates are
 * returned untruncated so the provider owns maxResults and `truncated`.
 *
 * @param {Array<{query?: string, lists?: Array<Array<object>>}>} variants raw per-variant backend lists.
 * @param {{query?: string, maxResults?: number, dedupStrategy?: string}} [options] ranking options.
 * @returns {Array<object>} deduped, ordered source copies without a length cut.
 */
export function rankThorough(variants, options = {}) {
  const { query, maxResults, dedupStrategy } = options ?? {};
  const safeQuery = typeof query === "string" ? query : "";
  const { records, flatLists, flatWeights, mainVariantIndex } = collectCandidates(variants, safeQuery);
  if (records.length === 0) return [];

  const { scores } = rrfFuse(flatLists, { k: RRF_K, weights: flatWeights });
  const queryTokens = queryContentTokens(safeQuery);
  const queryHanCount = queryTokens.filter(isSingleHanToken).length;
  for (const record of records) {
    record.text = analyzeText(record.source);
    record.rrf = scores.get(record.key) ?? 0;
    const matched = queryTokens.filter((token) => record.text.all.has(token));
    const matchedHanCount = matched.filter(isSingleHanToken).length;
    // One Han character alone is weak evidence when the query has more Han
    // characters (e.g. 转 in 转账 vs 故障转移); it earns no coverage credit.
    record.covTokens = matchedHanCount === 1 && queryHanCount > 1
      ? matched.filter((token) => !isSingleHanToken(token))
      : matched;
    record.coverage = queryTokens.length > 0 ? record.covTokens.length / queryTokens.length : 0;
  }

  const boundedQuery = boundedText(safeQuery);
  const rerankViews = records.map((record) => ({
    title: boundedText(record.source.title),
    snippet: boundedText(record.source.snippet),
    url: boundedText(record.source.url),
  }));
  const lexicalRank = new Map(
    rerankSources(rerankViews, boundedQuery).map((view, index) => [view, index]),
  );
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    record.lexRank = lexicalRank.get(rerankViews[index]) ?? records.length;
    record.base = record.rrf
      + LEXICAL_RANK_WEIGHT / (RRF_K + record.lexRank)
      + TERM_COVERAGE_WEIGHT * record.coverage / RRF_K;
  }

  const baseSorted = [...records].sort(compareBase);
  let first = mainVariantIndex >= 0
    ? baseSorted.find((record) => record.variantIndices.has(mainVariantIndex))
    : undefined;
  if (!first) first = baseSorted[0];
  const document = Number(maxResults) > 1 ? preferredDocument(baseSorted, boundedQuery) : undefined;
  const sorted = dedupStrategy === "url+title"
    ? dedupeByTitle(baseSorted, first, document)
    : baseSorted;
  const limit = Number.isFinite(Number(maxResults)) && Number(maxResults) >= 1
    ? Math.min(sorted.length, Math.floor(Number(maxResults)))
    : sorted.length;

  const selected = [];
  const selectedKeys = new Set();
  const covered = new Set();
  const hostCounts = new Map();
  for (const record of sorted) {
    record.maxSimilarity = 0;
    record.versionSignal = false;
  }
  const choose = (record) => {
    selected.push(record);
    selectedKeys.add(record.key);
    for (const token of record.covTokens) covered.add(token);
    hostCounts.set(record.text.host, (hostCounts.get(record.text.host) ?? 0) + 1);
    if (selected.length >= limit) return;
    for (const other of sorted) {
      if (selectedKeys.has(other.key)) continue;
      const similarity = tokenSimilarity(other.text.content, record.text.content);
      if (similarity > other.maxSimilarity) other.maxSimilarity = similarity;
      if (!other.versionSignal
        && other.text.nums.size > 0
        && record.text.nums.size > 0
        && [...other.text.nums].some((num) => !record.text.nums.has(num))) {
        other.versionSignal = true;
      }
    }
  };

  if (first) choose(first);

  while (selected.length < limit) {
    if (document && !selectedKeys.has(document.key) && selected.length === Math.min(3, limit) - 1) {
      choose(document);
      continue;
    }
    let best;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const record of sorted) {
      if (selectedKeys.has(record.key)) continue;
      const score = diversityScore(record, covered, hostCounts, queryTokens);
      if (best === undefined || score > bestScore) {
        best = record;
        bestScore = score;
      }
    }
    if (best === undefined) break;
    choose(best);
  }

  const tail = sorted.filter((record) => !selectedKeys.has(record.key));
  return [...selected, ...tail].map((record) => record.source);
}
