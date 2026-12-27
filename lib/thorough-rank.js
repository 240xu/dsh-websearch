/**
 * @module dsh-websearch/thorough-rank
 *
 * Thorough-mode fusion and coverage ranking. Pure and dependency-free:
 * each variant carries that query's raw per-backend lists, so ranking never
 * makes another request. The result is fully deduped and ordered but left
 * untruncated for the provider's existing maxResults/seam handling.
 */

import { canonicalUrlKey, rerankSources, tokenize, tokenSimilarity } from "./util/rank.js";
import { RRF_K, rrfFuse } from "./rrf.js";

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

function numericSetsDiffer(a, b) {
  if (a.size === 0 && b.size === 0) return false;
  if (a.size !== b.size) return true;
  for (const token of a) if (!b.has(token)) return true;
  return false;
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
  return [...tokenize(typeof query === "string" ? query : "")].filter(
    (token) => !QUERY_STOPWORDS.has(token),
  );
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
    const longest = validLists.reduce((max, list) => Math.max(max, list.length), 0);
    for (let rank = 0; rank < longest; rank += 1) {
      for (let li = 0; li < validLists.length; li += 1) {
        const source = validLists[li][rank];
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

function dedupeByTitle(pool) {
  const ordered = [...pool].sort(compareBase);
  const kept = [];
  for (const record of ordered) {
    const title = record.source.title;
    if (typeof title !== "string" || title.length === 0) {
      kept.push(record);
      continue;
    }
    const duplicate = kept.some((existing) => {
      if (typeof existing.source.title !== "string" || existing.source.title.length === 0) return false;
      if ((record.text.nums.size > 0 || existing.text.nums.size > 0)
        && numericSetsDiffer(record.text.nums, existing.text.nums)) return false;
      return tokenSimilarity(existing.text.titleTokens, record.text.titleTokens) >= TITLE_DUP_THRESHOLD;
    });
    if (!duplicate) kept.push(record);
  }
  return kept;
}

function diversityScore(record, selected, covered, hostCounts, queryTokens) {
  let newCount = 0;
  for (const token of record.covTokens) if (!covered.has(token)) newCount += 1;
  const gain = queryTokens.length > 0
    ? (newCount / queryTokens.length) * NEW_INFO_WEIGHT
    : 0;

  let maxSimilarity = 0;
  for (const selectedRecord of selected) {
    const similarity = tokenSimilarity(record.text.content, selectedRecord.text.content);
    if (similarity > maxSimilarity) maxSimilarity = similarity;
  }
  let penalty = 0;
  if (maxSimilarity > SIMILARITY_THRESHOLD) {
    let factor = (maxSimilarity - SIMILARITY_THRESHOLD) / (1 - SIMILARITY_THRESHOLD);
    if (newCount > 0) factor *= NEW_ENTITY_FACTOR;
    const newerNumber = record.text.nums.size > 0 && selected.some((selectedRecord) =>
      selectedRecord.text.nums.size > 0
      && [...record.text.nums].some((num) => !selectedRecord.text.nums.has(num)));
    if (newerNumber) factor *= VERSION_RELIEF;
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
  const querySet = new Set(queryTokens);
  for (const record of records) {
    record.text = analyzeText(record.source);
    record.rrf = scores.get(record.key) ?? 0;
    record.covTokens = [...record.text.all].filter((token) => querySet.has(token));
    record.coverage = queryTokens.length > 0 ? record.covTokens.length / queryTokens.length : 0;
  }

  const lexicalRank = new Map(
    rerankSources(records.map((record) => record.source), safeQuery)
      .map((source, index) => [canonicalUrlKey(source.url), index]),
  );
  for (const record of records) {
    record.lexRank = lexicalRank.get(record.key) ?? records.length;
    record.base = record.rrf
      + LEXICAL_RANK_WEIGHT / (RRF_K + record.lexRank)
      + TERM_COVERAGE_WEIGHT * record.coverage / RRF_K;
  }

  const pool = dedupStrategy === "url+title" ? dedupeByTitle(records) : records;
  const sorted = [...pool].sort(compareBase);
  const limit = Number.isFinite(Number(maxResults)) && Number(maxResults) >= 1
    ? Math.min(sorted.length, Math.floor(Number(maxResults)))
    : sorted.length;

  const selected = [];
  const selectedKeys = new Set();
  const covered = new Set();
  const hostCounts = new Map();
  const choose = (record) => {
    selected.push(record);
    selectedKeys.add(record.key);
    for (const token of record.covTokens) covered.add(token);
    hostCounts.set(record.text.host, (hostCounts.get(record.text.host) ?? 0) + 1);
  };

  let first = mainVariantIndex >= 0
    ? sorted.find((record) => record.variantIndices.has(mainVariantIndex))
    : undefined;
  if (!first) first = sorted[0];
  if (first) choose(first);

  while (selected.length < limit) {
    let best;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const record of sorted) {
      if (selectedKeys.has(record.key)) continue;
      const score = diversityScore(record, selected, covered, hostCounts, queryTokens);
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
