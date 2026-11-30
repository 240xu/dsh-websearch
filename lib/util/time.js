// util/time.js — normalize publisher dates to the ISO-8601 the web seam declares.

/**
 * Convert a date-shaped value to an ISO-8601 timestamp. Relative ages ("2 days
 * ago") and invalid dates are dropped rather than passed through as if they
 * were ISO; the seam's `publishedAt` is defined as ISO-8601.
 * @param {unknown} raw
 * @returns {string | undefined}
 */
export function isoPublishedAt(raw) {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return undefined;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return undefined;
  try {
    return new Date(ms).toISOString();
  } catch {
    return undefined;
  }
}

/**
 * Query intents whose answers change on a scale shorter than a normal result
 * cache, so their cached results must not outlive one freshness window.
 * Deliberately a fixed keyword list (no NLP, no locale detection): the point is
 * a deterministic, conservative trigger, and a false positive only costs one
 * extra fan-out while a false negative replays a stale answer.
 *
 * The list is English + Chinese because those are the two prompt languages the
 * provider shapes for; other languages fall through to the normal TTL.
 */
const TIME_SENSITIVE_PATTERNS = [
  /\blatest\b/i, /\bnewest\b/i, /\bmost recent\b/i, /\bup[- ]to[- ]date\b/i,
  /\btoday\b/i, /\btonight\b/i, /\byesterday\b/i, /\bthis (?:week|month|year)\b/i,
  /\blast (?:night|week|month|year)\b/i,
  /\bcurrent(?:ly)?\b/i, /\bright now\b/i, /\bnow\b/i, /\bas of (?:now|today)\b/i,
  /\brecent(?:ly)?\b/i, /\bupcoming\b/i, /\bso far\b/i,
  /\bbreaking\b/i, /\blive\b/i, /\brelease(?:d)? (?:date|notes?|schedule|calendar)\b/i,
  /\bjust released?\b/i, /\bcome out\b/i,
  /\bwhen (?:does|do|will|did|is)\b/i,
  /\bchangelog\b/i, /\bversion history\b/i, /\bprice[sd]?\b/i, /\bpricing\b/i,
  /\bexchange rate\b/i, /\bstock price\b/i, /\bweather\b/i, /\bscore\b/i, /\bwho won\b/i,
  /\btrending\b/i,
  /最新/, /最近/, /近期/, /今天/, /今日/, /现在/, /目前/, /本周/, /本月/, /今年/,
  /实时/, /当前/, /当前版/, /价格/, /发布(?:日期|说明|时间|计划)/, /更新(?:日志|记录)/,
  /股价/, /汇率/, /天气/, /时间表/, /上次发布/, /刚刚发布/, /当前版本/, /最新版本/, /版本发布/,
];

/**
 * Whether a query asks for information whose value expires quickly.
 * @param {unknown} query - raw query text.
 * @returns {boolean} true when the cache must be bucketed by time.
 */
export function isTimeSensitiveQuery(query) {
  if (typeof query !== "string" || query.length === 0) return false;
  return TIME_SENSITIVE_PATTERNS.some((re) => re.test(query));
}

/**
 * Cache-key bucket for a time-sensitive query.
 *
 * Within one bucket a cached result is at most `ttlMs` old; across buckets the
 * key differs so the previous answer is never replayed. A ttl of 0 means
 * "never cache this query" and yields `null`.
 *
 * @param {unknown} query - shaped query text.
 * @param {number} nowMs - current time in ms.
 * @param {number} ttlMs - freshness window for time-sensitive queries.
 * @returns {{bucket: number, ttlMs: number} | null} key fragment, or null to skip the cache.
 */
export function freshnessBucketFor(query, nowMs, ttlMs) {
  if (!isTimeSensitiveQuery(query)) return null;
  const window = Math.max(0, Math.floor(Number(ttlMs) || 0));
  if (window === 0) return null;
  return { bucket: Math.floor(Math.max(0, Number(nowMs) || 0) / window), ttlMs: window };
}
