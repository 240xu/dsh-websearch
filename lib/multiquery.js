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
 * Separators that join two different things (a comparison) versus separators
 * that can also join the two halves of one compound term.
 *
 * "A vs B" and "A 对比 B" are always two subjects, so a single-word side is
 * legitimate ("pnpm vs npm"). "A and B" is ambiguous: "research and
 * development spending at Apple" is one subject, and splitting it produced a
 * bare "research" variant that only diluted the fusion.
 */
const COMPARISON_SPLIT_SOURCE = "\\s+(?:vs\\.?|比较|对比)\\s+|(?:比较|对比)\\s+|\\s+(?:比较|对比)";
const CONJUNCTION_SPLIT_SOURCE = "\\s+(?:and)\\s+|\\s+(?:和)|(?:和)\\s+";
const COMPARISON_SPLIT_RE = new RegExp(COMPARISON_SPLIT_SOURCE, "i");
const CONJUNCTION_SPLIT_RE = new RegExp(CONJUNCTION_SPLIT_SOURCE, "i");
// Global twins for .replace(): without /g only the first separator is removed,
// which left "cats and dogs vs ferrets and birds" with an unsplittable tail.
const COMPARISON_REPLACE_RE = new RegExp(COMPARISON_SPLIT_SOURCE, "gi");
const CONJUNCTION_REPLACE_RE = new RegExp(CONJUNCTION_SPLIT_SOURCE, "gi");

/**
 * Whether one split segment can stand alone as a search variant. A single
 * lowercase word with no digit is usually a fragment of a compound term
 * ("research" out of "research and development"); phrase, proper-noun, digit
 * and multi-character CJK segments carry their own subject.
 * @param {string} segment - trimmed split part.
 * @returns {boolean} true when the segment is a usable standalone query.
 */
function isSubstantiveSegment(segment) {
  const words = segment.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return true;
  if (/\d/.test(segment)) return true;
  if (/^[A-Z]/.test(segment)) return true;
  // A CJK term of two or more characters is a word, not a fragment.
  return (segment.match(/[\u3400-\u9fff]/g) ?? []).length >= 2;
}

/**
 * Split a query into variant parts.
 *
 * Comparison separators are tried first and trusted: "A vs B" names two
 * subjects, so a single word on either side is fine ("vite vs webpack build
 * speed and config"). Only when there is no comparison does the conjunction
 * separator apply, and then every piece must be able to stand alone — "research
 * and development spending at Apple" is one subject, and splitting it yields a
 * bare "research" variant that only dilutes the fusion.
 *
 * @param {string} query - trimmed query.
 * @returns {string[]} parts worth searching (length >= 2), or [] for no split.
 */
function splitForVariants(query) {
  const comparison = query
    .replace(COMPARISON_REPLACE_RE, "\u0000")
    .split(/\u0000/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  if (comparison.length >= 2) return comparison;

  const conjunction = query
    .replace(CONJUNCTION_REPLACE_RE, "\u0000")
    .split(/\u0000|\s*[、；;。！？!?|]+\s*/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  if (conjunction.length < 2) return [];
  // Symmetric single-word disjunctions ("a and b") are two subjects; an
  // asymmetric one ("research" and a phrase) usually splits a compound noun.
  const allSingleWord = conjunction.every((part) => part.split(/\s+/).filter(Boolean).length === 1);
  if (allSingleWord || conjunction.every((part) => isSubstantiveSegment(part))) return conjunction;
  return [];
}

/**
 * Derive 2-3 sub-query variants from a complex query: the original query
 * (always first, full weight in fusion) plus up to two mechanical splits at
 * separator boundaries. Never rewrites entity text; returns [query] when no
 * usable split exists.
 *
 * A conjunction split ("A and B") is only used when every piece is
 * substantive; otherwise the query is treated as one compound subject. That
 * keeps "research and development spending at Apple" intact while
 * "pnpm vs npm" still produces two variants.
 */
export function deriveSubQueries(query) {
  const base = typeof query === "string" ? query.trim() : "";
  if (base.length === 0) return [];
  const parts = splitForVariants(base);
  if (parts.length < 2) return [base];
  const variants = [base, parts[0], parts.slice(1).join(" ")];
  return [...new Set(variants.map((v) => v.trim()).filter(Boolean))].slice(0, MAX_SUB_QUERIES);
}
