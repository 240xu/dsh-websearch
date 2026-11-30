# 183 — cacheTtl × freshness window: the matrix, and a no-store that stored (2.37.0)

Baseline 2.36.0 (`2839769`, 396 tests). Final **401/401**.

## The question

Two settings bound how stale a result can be:

| Setting | Default | Meaning |
|---|---|---|
| `cacheTtl` | 900 s | entry lifetime, `0 = no-store` |
| `timeSensitiveCacheTtl` | 300 s | window for recency queries, `0 = never cache them` |

They are independent knobs with an interaction, and until now each was tested
alone: the freshness tests covered the window, the cache tests covered the store.
`tests/cache-window-matrix.test.js` pins the combined behaviour as five invariants:

1. `cacheTtl: 0` is no-store — no reads, no writes, for every query;
2. a zero recency window bypasses the cache **only** for recency queries;
3. an ordinary entry is served until `cacheTtl`, then misses;
4. a recency entry never outlives its window, even with a 24-hour `cacheTtl`;
5. the shorter of the two bounds wins (`cacheTtl` 60 s with a 3600 s window).

## The defect the matrix found

**`cacheTtl: 0` wrote to the cache.** The provider only consulted `cacheEnabled`
and the recency window; `cacheTtl` reached the cache object as an entry TTL, and a
zero TTL did not stop `set()`. Measured before the fix:

```
backend calls: 2 (2 = never cached)   cache writes: 2 (0 = no-store honoured)
```

So "no-store" still left result files on disk. Hits were unreliable at a zero age
(the comparison is `age * 1000 > ttl`, and a same-second age is 0), but the entries
were there — and a later settings change that raised `cacheTtl` would have served
them as if they had been cached deliberately. That is the actual harm: "I turned
caching off" is a privacy and freshness expectation, and the data stayed.

## The fix

- The provider now derives `cacheTtlS` and treats `cacheTtlS <= 0` as a bypass, the
  same way it already treated a zero recency window: no read, no write.
- `cache.set()` returns early when the configured TTL is `<= 0`, so a stale entry
  cannot be reintroduced by any caller path.

After the fix the same probe reports `cache writes: 0`.

## Tests

`tests/cache-window-matrix.test.js` (5) uses the **real** disk cache — the TTL rule
lives in `lib/cache.js`, so a double that never expires would test nothing — with a
stubbed clock aligned to each window's bucket boundary. The first version of the
test failed on invariant 4 for exactly that reason: an unaligned base put `t=0` in
the last fraction of a window, so `t=120 s` crossed into the next bucket. That is a
test bug, not a product bug, and the alignment is commented in the helper.

## Cost

`cacheTtl: 0` now costs a fan-out per query, which is what "no-store" means. The
default (`900`) is unaffected: the ordinary-query invariant shows a hit inside the
TTL and a miss past it.

## Not covered

- The disk cache still sweeps by mtime and caps entries; eviction interaction with
  the window is not part of these invariants.
- A recency entry is stored with the same TTL as any other entry; when the window is
  longer than `cacheTtl` the TTL wins, which is now asserted rather than assumed.
