# 168 — stale answers for time-sensitive queries, and a compound-term split (2.24.0)

Backlog items T1 and Q2 from [audit 166](166-search-research-20261130.md).
Baseline 2.23.0 (`a1aafc5`, 348 tests). Final **359/359**.

## T1 — a "latest X" query could replay yesterday's answer

`cacheKeyFor` carried no time semantics and `cacheTtl` allows 24 h, so a query
whose answer expires in minutes was cached exactly like a documentation lookup.
The `recency` filter does not help: it narrows what the *backends* return, not
whether the cached list is still current.

Fix, in three parts:

1. **`isTimeSensitiveQuery`** in `lib/util/time.js` — a fixed keyword list
   (English + Chinese: `latest`, `newest`, `today`, `current`, `price`,
   `pricing`, `exchange rate`, `weather`, `最新`, `今天`, `现在`, `价格`, `汇率`,
   `天气`, …). A false positive costs one extra fan-out; a false negative replays
   a stale answer, so the list leans inclusive for recency words and excludes
   plain version lookups (`version history` is included, bare `version` is not).
2. **Window bucket in the cache key** (`freshnessBucketFor`): the window index
   (`floor(now / window)`) enters `cacheKeyFor`'s result options *only* for
   time-sensitive queries. An answer from the previous window therefore cannot be
   replayed, while ordinary queries keep their existing keys byte-for-byte.
3. **`timeSensitiveCacheTtl` Config field** (seconds, step 30, default 300,
   `0` = never cache these queries) with a Settings input beside the main cache
   TTL. Because the bucket changes the key, no `CACHE_SEMANTICS_VERSION` bump is
   needed: old entries simply never match.

Chosen window: 300 s. A 5-minute window matches how quickly "latest version",
"price" and "today's weather" move without turning every recency query into a
guaranteed miss.

## Q2 — "research and development" split into "research"

`deriveSubQueries` split on any `and`, so "research and development spending at
Apple" produced a bare `research` variant that carries no subject and only
dilutes the rank fusion.

Fix: comparison separators (`vs`, `比较`, `对比`) are tried first and trusted —
"A vs B" names two subjects, so a single word per side is legitimate
(`vite vs webpack build speed and config` still yields three variants). Only when
there is no comparison does the conjunction separator apply, and then every piece
must stand alone:

- a phrase (2+ words),
- a proper noun (leading capital),
- something containing a digit, or
- a CJK term of 2+ characters,

or the whole split is symmetric single words (`a and b`). Otherwise the query is
treated as one compound subject and `deriveSubQueries` returns `[query]`.

Trade-off: "sftp 和面板" no longer splits (the ASCII side is a single lowercase
word). The original query is always searched first, so the cost is one skipped
variant, not a wrong result.

## Verification

- `tests/time-freshness.test.js` (6): recency detection in both languages; bucket
  arithmetic across one window and the disabled case; `resolveOptions` default and
  override; provider-level — same window shares a key, the next window does not,
  ordinary queries keep one key, and a zero window means no read *and* no write
  for recency queries only.
- `tests/multiquery-gate.test.js` (5): compound `and` stays intact; comparisons
  still split; qualifiers ride their own side; entity text is never rewritten;
  the three-variant cap holds.
- Suite 348 → 359, ten consecutive green runs, health 1/1, both runtime patches
  byte-identical.

## Not done here

- The eval-side grounding metric (audit 166 E1) still matches URLs by prefix.
- The window list is keyword-based; a query like "who won the match" is
  time-sensitive but not detected. A semantic detector would need a model call
  inside the cache path, which costs more than it saves.
