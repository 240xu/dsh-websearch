/**
 * @module dsh-websearch/util/rank
 *
 * Pure result-set post-processing for the unified provider:
 *   - dedupeSources(sources, strategy) : cross-backend dedup with field fill-in
 *   - rerankSources(sources, query)    : deterministic query-relevance ordering
 *
 * Both are pure, dependency-free and unit-tested in tests/rank.test.js.
 * Determinism matters: identical inputs must always produce identical output
 * so cached/replayed searches stay stable.
 */

/**
 * English function words that carry no retrieval signal. Without this list,
 * IDF alone cannot stop a title made only of the query's function words from
 * outranking a real match: five weak weights still beat two strong ones.
 * Deliberately small and fixed (no stemming, no language detection) so rerank
 * stays deterministic and dependency-free; CJK has no stopword list because
 * its char tokens are already discriminative.
 */
const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "can", "could",
  "did", "do", "does", "for", "from", "had", "has", "have", "how", "i", "if", "in",
  "into", "is", "it", "its", "me", "my", "no", "not", "of", "on", "or", "our",
  "should", "so", "than", "that", "the", "their", "them", "then", "there", "these",
  "they", "this", "to", "was", "we", "were", "what", "when", "where", "which",
  "who", "why", "will", "with", "would", "you", "your",
]);

/** Lowercase + tokenize into a Set. ASCII words (len>=2) plus CJK chars singly,
 * so Chinese/Japanese titles still produce meaningful overlap signals. */
export function tokenize(text) {
  const tokens = new Set();
  if (typeof text !== "string" || text.length === 0) return tokens;
  const lower = text.toLowerCase();
  // ASCII word runs of length >= 2, plus every digit run: single digits are
  // version discriminators ("GPT-4" vs "GPT-5"), and dropping them made
  // url+title dedupe merge different versions and made rerank blind to them.
  for (const w of lower.match(/[a-z0-9]+/g) ?? []) {
    if (w.length >= 2 || /^\d+$/.test(w)) tokens.add(w);
  }
  // ... plus individual CJK chars (U+3400-U+9FFF common range covers CJK).
  for (const ch of lower.match(/[\u3400-\u9fff]/g) ?? []) tokens.add(ch);
  return tokens;
}

/** Jaccard similarity of two token sets: |A∩B| / |A∪B| ∈ [0,1]. */
export function tokenSimilarity(a, b) {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

/** Titles this similar (Jaccard >= threshold) count as the same story when
 * strategy is "url+title" (aggregator mirrors / syndicated copies). */
const TITLE_DUP_THRESHOLD = 0.9;

/**
 * Dedupe an ordered source list.
 *
 * strategy "url"       — key on canonical URL (lowercase host, no anchor or
 *                        tracking params); later duplicates fill in any missing
 *                        title/snippet/publishedAt fields.
 * strategy "url+title" — additionally drop later entries whose TITLE overlaps
 *                        an already-kept entry's title at >=0.9 Jaccard (both
 *                        titles non-empty). Different URLs reporting the same
 *                        story collapse to the higher-priority backend's hit.
 *
 * The input array is not mutated; returns a fresh array.
 */
/** Ignore ordinary anchors, but not client-side routes. */
export function canonicalUrlKey(raw) {
  try {
    const u = new URL(raw);
    if (!/^#!?\//.test(u.hash)) u.hash = "";
    // Hosts are case-insensitive; paths are not (`/A` and `/a` can differ).
    u.hostname = u.hostname.toLowerCase();
    for (const name of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(name) || /^(fbclid|gclid|mc_cid|mc_eid)$/i.test(name)) u.searchParams.delete(name);
    }
    if (u.pathname === "/") u.pathname = "";
    return u.toString();
  } catch {
    // A malformed URL still needs a stable key; only the origin is case-insensitive.
    return raw.replace(/#.*$/, "").toLowerCase();
  }
}

/** Keep release suffixes intact for dedupe. Only explicit v-prefixed host
 * labels count: bare numbers in host names may be IP address components. */
export function urlVersions(url) {
  const segments = [
    ...url.hostname.split(".").slice(0, -2).filter(label => /^v\d/.test(label)),
    ...url.pathname.split("/"), ...url.hash.split("/"),
    ...url.searchParams.getAll("version"), ...url.searchParams.getAll("v"),
  ];
  return segments.map(part => part.toLowerCase().replace(/^latest-/, ""))
    .filter(part => /^v?\d+(?:\.(?:\d+|x))*(?:[a-z]+\d*)?(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/.test(part));
}

/** Version-bearing tokens stay whole: 1.2.3 and 1.3.2 have identical word sets. */
function titleVersions(title) {
  const words = title.toLowerCase().match(/[a-z0-9]+(?:\.[a-z0-9]+)*/g) ?? [];
  return words.filter(word => /\d/.test(word));
}

export function titleIdentity(key, title) {
  const url = URL.canParse(key) ? new URL(key) : null;
  const route = url?.hash ?? "";
  const path = url?.pathname ?? "";
  const versions = new Set(titleVersions(title));
  if (url) for (const version of urlVersions(url)) versions.add(version);
  return {
    route, versions: [...versions].sort().join("/"),
    host: url?.hostname.replace(/^www\./, ""), path,
  };
}

/** Different pages on one app and potential transport aliases are not syndication. */
export function canMergeTitles(a, b) {
  return a.route === b.route && a.versions === b.versions && !(a.host === b.host && a.path === b.path);
}

function sameChapter(a, b) {
  if (a === b) return true;
  if (titleVersions(a).join("/") !== titleVersions(b).join("/")) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 5 && long.split(/\s*[:|—–]\s*|\s+-\s+/).includes(short);
}

/** Defer (never delete) likely protocol/www copies; keep the first ranked URL. */
export function deferAliases(sources) {
  const chapters = new Map();
  const independent = [];
  const aliases = [];
  for (const source of sources) {
    const title = typeof source.title === "string" ? source.title.slice(0, 400).trim().toLowerCase().replace(/\s+/g, " ") : "";
    const url = new URL(canonicalUrlKey(source.url));
    if (!title || url.pathname === "/" || url.username || url.password) {
      independent.push(source);
      continue;
    }
    const key = url.host.replace(/^www\./, "") + url.pathname + url.search + url.hash;
    const group = chapters.get(key) ?? [];
    if (group.some(prior => sameChapter(prior, title))) aliases.push(source);
    else independent.push(source);
    group.push(title);
    chapters.set(key, group);
  }
  return independent.concat(aliases);
}

export function dedupeSources(sources, strategy) {
  const out = [];
  const byUrl = new Map(); // urlKey -> kept source
  const keptTitles = [];   // [{ tokens }] only when strategy is url+title

  for (const s of sources ?? []) {
    if (!s || typeof s.url !== "string" || s.url.length === 0) continue;
    const key = canonicalUrlKey(s.url);
    const existing = byUrl.get(key);
    if (existing) {
      if (!existing.title && s.title) existing.title = s.title;
      if (!existing.snippet && s.snippet) existing.snippet = s.snippet;
      if (!existing.publishedAt && s.publishedAt) existing.publishedAt = s.publishedAt;
      continue;
    }

    const copy = { ...s };
    if (strategy === "url+title" && typeof s.title === "string" && s.title.length > 0) {
      const tokens = tokenize(s.title);
      const identity = titleIdentity(key, s.title);
      const dupOf = keptTitles.find(k => canMergeTitles(k.identity, identity)
        && tokenSimilarity(k.tokens, tokens) >= TITLE_DUP_THRESHOLD);
      if (dupOf) {
        // Same story from another outlet: enrich the kept entry with any
        // fields the mirror carries and the original lacks.
        if (!dupOf.source.title && s.title) dupOf.source.title = s.title;
        if (!dupOf.source.snippet && s.snippet) dupOf.source.snippet = s.snippet;
        if (!dupOf.source.publishedAt && s.publishedAt) dupOf.source.publishedAt = s.publishedAt;
        continue;
      }
      keptTitles.push({ tokens, identity, source: copy });
    }

    byUrl.set(key, copy);
    out.push(copy);
  }
  return out;
}

/**
 * Inverse document frequency of one query token over the candidate set.
 * `log((N + 1) / (df + 0.5))` keeps a clear gap between "in every candidate"
 * (≈0.13 at N=3) and "in one candidate" (≈0.98 at N=3), which is what stops a
 * title made of the query's function words from outranking a real match.
 * @param {number} total - candidate count.
 * @param {number} df - candidates containing the token.
 * @returns {number} positive weight; tokens absent everywhere still score > 0.
 */
function idf(total, df) {
  return Math.log((total + 1) / (df + 0.5));
}

/** One candidate's token sets, computed once per rerank. */
function candidateTokenSets(source) {
  return {
    title: tokenize(source.title ?? ""),
    snippet: tokenize(source.snippet ?? ""),
    url: tokenize(String(source.url ?? "")),
  };
}

/**
 * Score one source against the query tokens, weighted by field and by how
 * discriminative each token is across the candidates:
 *   title match ×3, snippet match ×2, URL match ×1, each × idf(token).
 * Unweighted counting made function words ("what", "is", "the") dominate:
 * a title that was only the query's stopwords outscored the real answer.
 */
function scoreSource(tokens, queryTokens, weights) {
  let score = 0;
  for (const q of queryTokens) {
    const w = weights.get(q) ?? 0;
    if (tokens.title.has(q)) score += 3 * w;
    if (tokens.snippet.has(q)) score += 2 * w;
    if (tokens.url.has(q)) score += 1 * w;
  }
  return score;
}

/**
 * Deterministic relevance rerank. Scores are field-weighted and IDF-weighted
 * over the candidate set; stable sort by descending score, so equal scores
 * keep their original relative order (fan-out priority wins ties).
 * Returns a fresh array; input untouched.
 */
export function rerankSources(sources, query) {
  const queryTokens = tokenize(query);
  if (queryTokens.size === 0 || !Array.isArray(sources)) return [...(sources ?? [])];
  const total = sources.length;
  const tokenSets = sources.map(candidateTokenSets);
  const weights = new Map();
  // Stopwords carry no signal; scoring them let a title built from the
  // query's function words win. If the query is only stopwords there is no
  // relevance signal at all, so keep the incoming (fan-out) order.
  const signalTokens = [...queryTokens].filter((q) => !STOPWORDS.has(q));
  if (signalTokens.length === 0) return [...sources];
  for (const q of signalTokens) {
    let df = 0;
    for (const set of tokenSets) {
      if (set.title.has(q) || set.snippet.has(q) || set.url.has(q)) df++;
    }
    weights.set(q, idf(total, df));
  }
  const weighted = new Set(signalTokens);
  return sources
    .map((s, index) => ({ s, index, score: scoreSource(tokenSets[index], weighted, weights) }))
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .map((e) => e.s);
}
