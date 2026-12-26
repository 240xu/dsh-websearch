# Local performance smoke

`npm run perf:smoke` runs an offline, repeatable validation of the plugin's
local hot paths:

```bash
npm run perf:smoke                    # readable summary + structural checks
npm run perf:smoke -- --json          # machine-readable report on stdout
npm run perf:smoke -- --out report.json
```

The script (`scripts/perf-smoke.mjs`) uses fixed inputs, a fixed seed
(`20261225`), a private temporary `DSH_HOME`, and injected fake backends. It
never performs a network request, reads credentials or user data, or writes
state outside that temporary root (the optional `--out` report path is the
only other write). It exits non-zero if a structural check fails.

Only structural bounds are asserted: settings snapshot reuse (`describe()`
call counts), cache entry counts and hit/expiry results, history entry count/
order/migration/lock success, provider fan-out call count/result uniqueness/
result cap, and a 512 KiB client-bundle ceiling. Wall-clock timings are printed
for local comparison and are deliberately not CI thresholds; the machine class
and load dominate small millisecond measurements.

## What is measured

| area | workload | structural check |
|---|---|---|
| Settings snapshot | first `ready()`, 5,000 `available()` reads, 3,000 `ready()` reads, unrelated and own `settings/document-updated` events, then 3,000 `resolveOptions()` calls | one `describe()` for the initial snapshot; unrelated events ignored; own update refreshes once; post-update reads reuse the refreshed snapshot |
| Result cache | 20 writes under the default 200-entry cap, 20 writes under cap 8 (forces eviction), 500 in-TTL hits, 500 past-TTL misses, using explicit `nowMs` | entries stay within the cap; newest entry survives; oldest is evicted; hits return the stored value; expired entries miss |
| History storage | 50 sequential `record()` writes, repeated `list()`, first-use legacy migration of 50 entries, 100 lock acquire/release cycles | 50 entries read back newest-first; migration moves the legacy file and preserves all entries; lock tokens acquire and release |
| Provider fan-out | 16 injected fake backends, concurrency 6, `maxResults: 8`, fixed overlapping URLs with tracking parameters; dedupe-only and dedupe+rerank | every backend is called once per search; returned URLs are unique; result cap holds; rerank changes the deterministic order |
| Client bundle | `lib/client.js` raw/gzip size and line count; embedded card CSS bytes; client backend-row count | client bundle stays under 512 KiB; card rows match the server backend registry; card root selector is present |

## Exclusions

- Real search-provider network latency, DNS/TLS/proxy time, and model latency.
- The host's real `settings.describe()` profile-bundle rebuild cost: the fake
  settings service returns an in-memory row cheaply, so the measured value is
  the call count and snapshot reuse, not the host rebuild cost.
- Browser parse/paint/layout/input latency and actual card DOM rendering;
  only static bundle and stylesheet sizes are measured.
- Cold-cache disk state, fsync durability, cross-process lock contention, and
  Windows rename behavior. History and cache benchmarks use warm local
  temporary directories.
- Production `resolveOptions()` is timed directly (1,000 calls); the running
  plugin reuses the resolved snapshot until the settings value changes, so
  this is the per-configuration-change cost, not a per-search cost.

## Baseline (v2.46.1, commit `3c7e744`)

Command:

```bash
node scripts/perf-smoke.mjs --out docs/perf/perf-smoke-baseline-3c7e744.json
```

Environment: Node `v24.22.3`, Linux x86_64, Intel Core i5-8365U (8 logical
CPU entries reported by Node), 2026-12-25. Raw per-sample arrays and every
check are in
`docs/perf/perf-smoke-baseline-3c7e744.json`; aggregate values (mean, range
across samples):

| metric | result |
|---|---|
| settings `describe()` calls | first ready `1`; after 5,000 `available()` `1`; after 3,000 `ready()` `1`; unrelated event `1`; own update `2`; after post-update reads `2` |
| settings `available()` × 1,000 | 0.662 ms (0.203–1.556 ms) |
| settings `ready()` × 1,000 | 1.073 ms (0.955–1.143 ms) |
| `resolveOptions()` × 1,000 | 64.58 ms (55.00–72.22 ms), ~0.065 ms per call |
| cache write × 20, under cap 200 | 1.915 ms (1.558–2.250 ms), 20 entries |
| cache write × 20, cap 8 (evicting) | 2.483 ms (1.972–2.973 ms), 8 entries |
| cache hit × 500 | 6.849 ms (4.843–10.494 ms) |
| cache expired miss × 500 | 5.312 ms (4.562–6.609 ms) |
| history `record()` × 50 | 12.42 ms (11.63–13.54 ms) |
| history `list()` × 50 on 50 entries | 2.353 ms (2.022–2.800 ms) |
| history legacy migration of 50 entries | 0.501 ms (0.302–0.741 ms) |
| history lock acquire/release × 100 | 10.67 ms (8.83–13.60 ms) |
| provider fan-out + dedupe (16 backends) | 1.830 ms (1.293–2.521 ms) |
| provider fan-out + dedupe + rerank (16 backends) | 1.611 ms (1.012–2.559 ms) |
| client bundle | 135,738 bytes raw / 35,624 gzip, 2,309 lines |
| card stylesheet / rows | 15,105 bytes CSS; 16 rows matching the server registry |

### Conclusion

No measured hot path shows a material local bottleneck at the current scale:
settings snapshot reuse is already effective (one `describe()` across
thousands of reads), cache writes are ~0.1 ms and hits ~0.014 ms, history
appends are ~0.25 ms and asynchronous, and 16-way fake fan-out with
dedupe/rerank is under 2 ms. The direct `resolveOptions()` cost (~0.065 ms) is
paid only when the settings value changes. Candidate micro-optimizations
(for example merging the cache's per-write directory scans, or trimming
history's pretty-printed JSON) would save at most a fraction of a millisecond
per search and were rejected as not worth the complexity and behavior risk.
No production logic changed in this validation pass.
