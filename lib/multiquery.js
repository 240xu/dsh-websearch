// multiquery.js — query-variant derivation (pure functions, zero deps).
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

// CJK 分隔符须**任一侧**有空白/标点边界才切——词内裸和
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

// Thorough mode rewrites only queries whose boundaries are unambiguous: quotes,
// search operators and compound CJK words stay on the original query.
const PROTECTED_EXPRESSION_RE = /["'“”‘’「」『』]|(?:^|\s)[-+]\S|\b(?:AND|OR|NOT)\b|[|()*]/;
// Any letter-led field/operator token ("site:", "InTitle:", "intext:",
// "allinanchor:") is protected regardless of case.
const PROTECTED_OPERATOR_RE = /\b[A-Za-z][A-Za-z0-9_-]*:/;

// Explicit separators between two sides. The last branch admits unspaced mixed
// script queries such as "Redis和Valkey集群" while leaving bare Han compounds
// ("柔和光线和自然光") untouched.
const THOROUGH_SEPARATOR_RE = new RegExp(
  [
    "\\s+(?:vs\\.?|versus|and)\\s+",
    "\\s+(?:和|与|比较|对比)\\s+",
    "\\s+(?:和|与)(?=\\S)",
    "(?<=\\S)(?:和|与)\\s+",
    "(?<=[A-Za-z0-9._+-])(?:和|与|比较|对比)(?=[A-Za-z0-9._+-])",
  ].join("|"),
  "gi",
);
const COMPARISON_MARK_RE = /vs\.?|versus|比较|对比/i;
const HAN_RUN_RE = /[\p{Script=Han}]+/gu;
const UNIT_RE = /[\p{Script=Han}]+|[^\s\p{Script=Han}]+/gu;
const VERSION_UNIT_RE = /^v?\d+(?:[.\-]\d+)*(?:[a-z]+\d*)?$/i;

function splitUnits(text) {
  const units = [];
  for (const match of text.matchAll(UNIT_RE)) {
    const value = match[0];
    units.push({
      text: value,
      start: match.index,
      end: match.index + value.length,
      han: /^[\p{Script=Han}]/u.test(value),
    });
  }
  return units;
}

function isStrongEntity(unit) {
  if (unit.han) return (unit.text.match(HAN_RUN_RE)?.[0].length ?? 0) >= 2;
  if (/\d/.test(unit.text)) return true;
  return /^[A-Z]/.test(unit.text);
}

function finalizeThoroughVariants(base, derived) {
  return [...new Set([base, ...derived].map((variant) => variant.trim()).filter(Boolean))]
    .slice(0, MAX_SUB_QUERIES);
}

// Atomic entities (optionally name + version) followed by a shared tail on the
// right side: "Redis 和 Valkey 集群故障转移" and "pnpm vs npm workspace 协议差异".
// The left entity count fixes the right entity boundary, so the tail is never
// guessed from a multi-word phrase.
function splitAtomicWithSharedTail(leftRaw, rightRaw, leftUnits, rightUnits, comparison) {
  if (leftUnits.length < 1 || leftUnits.length > 2) return null;
  if (leftUnits.length === 2 && !VERSION_UNIT_RE.test(leftUnits[1].text)) return null;
  if (!comparison) {
    for (const unit of leftUnits) {
      if (!isStrongEntity(unit)) return null;
    }
  }
  if (rightUnits.length < leftUnits.length) return null;
  const entityCount = leftUnits.length;
  for (let index = 0; index < entityCount; index += 1) {
    const right = rightUnits[index];
    if (index === 1 && !VERSION_UNIT_RE.test(right.text)) return null;
    if (!comparison && !isStrongEntity(right)) return null;
  }
  const tailUnits = rightUnits.slice(entityCount);
  const hasHanEntity = [...leftUnits, ...rightUnits.slice(0, entityCount)]
    .some((unit) => unit.han);
  // A Han entity needs an explicitly separated tail; a continuous Han block
  // such as "微软云服务价格" does not reveal where the entity ends.
  if (hasHanEntity && tailUnits.length === 0) return null;
  // A strong non-Han token immediately after the entity boundary signals an
  // extra entity word or version ("Apache Kafka", "Windows 11", "Valkey 8.0"),
  // so the tail boundary is not clear enough to redistribute.
  const firstTail = tailUnits[0];
  if (firstTail !== undefined && !firstTail.han && isStrongEntity(firstTail)) return null;
  const entityEnd = rightUnits[entityCount - 1].end;
  const tailRaw = rightRaw.slice(entityEnd);
  return [`${leftRaw}${tailRaw}`.trim(), rightRaw];
}

// Each side is already a complete subtopic: one strong entity token plus one
// Han phrase, with no asymmetrical trailing phrase that could be a dropped
// shared condition. "DSH 0.3 插件安装 和 Windows 签名" qualifies.
function isIndependentSubtopic(units) {
  if (units.length < 2) return false;
  const hanUnits = units.filter((unit) => unit.han);
  const otherUnits = units.filter((unit) => !unit.han);
  if (hanUnits.length !== 1 || otherUnits.length < 1) return false;
  if ((hanUnits[0].text.match(HAN_RUN_RE)?.[0].length ?? 0) < 2) return false;
  return otherUnits.some(isStrongEntity);
}

/**
 * Derive thorough-mode query variants: the original query first, then up to two
 * variants that keep explicit shared conditions. Protected expressions and
 * ambiguous boundaries return only the original query.
 * @param {string} query - shaped query string.
 * @returns {string[]} unique variants, original first; [] for an empty query.
 */
export function deriveThoroughQueries(query) {
  const base = typeof query === "string" ? query.trim() : "";
  if (base.length === 0) return [];
  if (PROTECTED_EXPRESSION_RE.test(base) || PROTECTED_OPERATOR_RE.test(base)) return [base];

  const separators = [...base.matchAll(THOROUGH_SEPARATOR_RE)];
  if (separators.length !== 1) return [base];
  const [separator] = separators;
  const leftRaw = base.slice(0, separator.index).trim();
  const rightRaw = base.slice(separator.index + separator[0].length).trim();
  if (!leftRaw || !rightRaw) return [base];

  const leftUnits = splitUnits(leftRaw);
  const rightUnits = splitUnits(rightRaw);
  if (leftUnits.length === 0 || rightUnits.length === 0) return [base];
  const comparison = COMPARISON_MARK_RE.test(separator[0]);

  const atomic = splitAtomicWithSharedTail(leftRaw, rightRaw, leftUnits, rightUnits, comparison);
  if (atomic !== null) return finalizeThoroughVariants(base, atomic);

  if (isIndependentSubtopic(leftUnits) && isIndependentSubtopic(rightUnits)) {
    return finalizeThoroughVariants(base, [leftRaw, rightRaw]);
  }
  return [base];
}
