// multiquery.js — v2.8.0 query-variant derivation (pure functions, zero deps).
//
// Gated multi-query: ARAGOG (Eibich, Nagpal, Fred-Ojala; arXiv:2404.01037)
// reports that BLIND multi-query can degrade retrieval over a fixed corpus; we
// treat extrapolation to open-web search as unproven, so variants are only derived for queries that look
// genuinely multi-faceted, and the original query always participates in the
// fusion with full weight. Splitting is purely mechanical (at separator
// words/punctuation); entity text is never rewritten.
//
// Separators per the v2.8 spec: "vs", "and", 比较, 对比, 和 — plus sentence
// punctuation for the long-query case.

// 2.8.2（P2）：CJK 分隔符必须两侧有空白才切——裸 "和"（无空格）常在词内
// （柔和/和平/和尚），原无边界写法会把实体拦腰切断
// （"柔和光线和自然光" → 变体丢 "柔和"；"和平精英" → 切出 "平精英"）。
// 显式空格分隔的 "A 和 B" 与顿号/标点分隔仍正常切。
// 2.8.2（P2 定稿）：CJK 分隔符须**任一侧**有空白/标点边界才切——词内裸和
// （柔和/和平/和尚，两侧都无空白）不切，保住实体；"sftp 和面板"（单侧空格）
// 这类真分隔照切。
const SEPARATOR_SPLIT_RE = /\s+(?:vs\.?|and)\s+|\s+(?:比较|对比|和)|(?:比较|对比|和)\s+|\s*[、；;。！？!?|]+\s*/i;
const COMPLEX_MARK_RE = /(?:\bvs\.?\b|\band\b|比较|对比|和)/i;

/** Sub-query hard cap (original + 2 variants max). */
export const MAX_SUB_QUERIES = 3;

/**
 * Heuristic gate: does this query look multi-faceted enough to justify
 * multi-query fan-out? Long queries (>60 chars) or queries containing a
 * separator word qualify. Returns false for anything else — blind
 * multi-query degrades (ARAGOG (arXiv:2404.01037)), so the default is NO.
 */
export function isComplexQuery(query) {
  if (typeof query !== "string") return false;
  const q = query.trim();
  if (q.length === 0) return false;
  if (q.length > 60) return true;
  return COMPLEX_MARK_RE.test(q);
}

/**
 * Derive 2-3 sub-query variants from a complex query: the original query
 * (always first, full weight in fusion) plus up to two mechanical splits at
 * separator boundaries. Never rewrites entity text; returns [query] when no
 * usable split exists.
 */
export function deriveSubQueries(query) {
  const base = typeof query === "string" ? query.trim() : "";
  if (base.length === 0) return [];
  const parts = base
    .split(SEPARATOR_SPLIT_RE)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  if (parts.length < 2) return [base];
  const variants = [base, parts[0], parts.slice(1).join(" ")];
  return [...new Set(variants.map((v) => v.trim()).filter(Boolean))].slice(0, MAX_SUB_QUERIES);
}
