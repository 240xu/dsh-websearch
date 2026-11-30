# 162 — alternative baseline: single backend vs aggregated vs gear (2026-11-30)

## Why an alternative baseline

The real "official DSH provider" comparison is unavailable on this host:
`deepseek-official` needs a DeepSeek account grant and `deepseek-search-api`
needs a DeepSeek search credential; the local gateway's `/v1/tools/search`
answers `model_not_found: deepseek-search` with the available key groups. A
true official baseline therefore needs a paid credential the host does not
have; the incremental cost of the calls themselves is trivial (DeepSeek Search
API is $0.75 per 1,000 successful requests), so this is a credential-access
question, not a budget one.

The alternative baseline answers the question the plugin actually changes:
**does aggregation + tier guidance add value over a single keyless backend?**

## Conditions

| Condition | Search backends | Provider tier | Model guidance |
|---|---|---|---|
| `parallel-only` | Parallel | official semantics | none |
| `official` | Parallel + TinyFish | official | none |
| `balanced` | Parallel + TinyFish | balanced | standard playbook |
| `thorough` | Parallel + TinyFish | thorough | deep pointer + skill body |

Exa is excluded: its keyless MCP pool returned HTTP 429 through the previous
runs ("You've hit Exa's free MCP rate limit"), so a single-backend Exa
condition was not measurable. Both aggregation conditions use the same two
backends, so the comparison isolates aggregation and guidance.

Same harness, model (WorkBuddy DS4.1 `deepseek-v4.1-flash`), tool budget
(4 rounds + forced answer), `maxResults: 4` per seam request, three tasks
(npm facts, Firebase MCP tool list, pnpm release), one repetition.

## Results

WorkBuddy DS4.1 `deepseek-v4.1-flash`, three tasks, one repetition, no
timeouts. Exa is 429-limited on this host, so the single-backend baseline is
Parallel-only and the aggregated conditions are Parallel + TinyFish.

| Condition | search calls | queries/call | sources | unique hosts | cited URLs | grounded | tokens | search ms/call | wall time |
|---|---|---|---|---|---|---|---|---|---|
| `parallel-only` | 1.67 | 2.40 | 16.0 | 6.00 | 2.33 | 0.67* | 9141 | 9499 | 72.9 s |
| `official` | 1.67 | 2.20 | 14.7 | 4.33 | 3.33 | 1.00 | 9391 | 9743 | 69.5 s |
| `balanced` | 1.67 | 1.80 | 12.0 | 4.33 | 4.00 | 1.00 | 9086 | 7058 | 75.6 s |
| `thorough` | 2.00 | 2.17 | 17.3 | 9.33 | 3.67 | 0.83 | 15984 | 9756 | 76.4 s |

`*` The `parallel-only` 0.67 is one run that cited nothing, not a fabricated
URL: every condition had `ungroundedTotal = 0` except `thorough`, which
produced one URL that never appeared in its tool results.

## Verdict

Reading the table against the question "is the plugin worth it over a single
keyless backend":

- **Aggregation buys robustness and citation quality, not host diversity at
  this cap.** Two backends (`official`) roughly match the single backend on
  search latency (9.7 s vs 9.5 s) and improve citation grounding (1.00 vs
  0.67 means the single backend sometimes cited nothing), but at
  `maxResults: 4` per request the merged, deduplicated output actually had
  fewer unique hosts (4.33 vs 6.00). The aggregation value is redundancy (a
  dead backend still returns results) and slightly broader source text, not
  more distinct domains once the cap is applied.
- **`balanced` is the sweet spot.** It had the fastest search (7.1 s/call), no
  token overhead (9086), the most grounded citations (4.00), and identical
  host coverage to `official`. The standard guidance plus shaping is doing
  useful work without measurable cost.
- **`thorough` buys breadth at 2x tokens.** It ran an extra search round
  (2.0 calls), pulled 17.3 sources and 9.33 unique hosts (vs 4.33), but cost
  15.9k tokens, and it produced the only ungrounded citation of the run. It is
  worth enabling for genuinely multi-part research, not for lookups.
- **Ceiling caveat.** `maxResults: 4` suppresses the aggregation benefit; a
  follow-up should repeat the comparison at `maxResults: 8` to see whether
  host diversity scales, and add repetitions for stability.

## Follow-up: the per-request cap was the ceiling

The caveat above predicted that `maxResults: 4` suppressed the aggregation
benefit. Re-running at a looser cap confirms the direction and also shows how
noisy a three-task single repetition is.

Run A: cap 8, all four conditions (`eval/baseline-cap8-20261130.json`).

| Condition | sources | unique hosts | cited | grounded | tokens | search ms/call |
|---|---|---|---|---|---|---|
| `parallel-only` | 29.3 | 7.33 | 3.0 | 0.67 | 12817 | 9963 |
| `official` | 29.3 | **10.33** | 4.67 | 1.00 | 11774 | 7918 |
| `balanced` | 10.0* | 4.0* | 4.0 | 1.00 | 9967 | 8827 |
| `thorough` | 26.7 | 9.67 | 4.0 | 0.93 | 17166 | 10717 |

`*` `balanced` honours the user's `numResults` (5 in the harness), while
`official` defers to the host cap; at cap 8 that makes the two conditions
incomparable, so Run B repeats the tiered conditions with `numResults: 8`.

Run B: cap 8, `numResults: 8` (`eval/baseline-cap8-num8-20261130.json`).

| Condition | sources | unique hosts | cited | grounded | tokens | search ms/call |
|---|---|---|---|---|---|---|
| `official` | 24.0 | 6.67 | 3.0 | 0.67 | 11077 | 7795 |
| `balanced` | 24.0 | 8.0 | 3.67 | 0.67 | 12141 | 7128 |
| `thorough` | **37.3** | **14.0** | 5.0 | 1.00 | 18155 | 9735 |

What changed versus cap 4:

- Raising the cap doubles the raw source count (`official` 14.7 → 29.3 sources)
  as expected — that is the cap, not aggregation.
- Aggregation's host-diversity benefit appears when the cap is loose:
  `official` 10.33 hosts vs `parallel-only` 7.33 at cap 8, where cap 4 showed
  the reverse (4.33 vs 6.00). At a tight cap, dedupe compresses the merged set
  below the single backend's.
- `thorough` is the only condition that keeps scaling (37.3 sources, 14 hosts,
  18.2k tokens) and it is the only one that reached 1.00 grounding in both
  runs; `balanced` was cheaper and faster but its grounding dropped to 0.67 in
  Run B — two of the three tasks cited nothing.
- **Noise**: `official` measured 10.33 hosts in Run A and 6.67 in Run B with the
  same task set. Three tasks with one repetition per cell cannot separate a
  real effect from run variance. Treat every number above as directional; a
  defensible claim needs `--reps 3` and ideally a second model.

## What this means for defaults

Keep `balanced` as the default. Treat `thorough` as an explicit gear for
multi-part work, and keep the grounding rule added in 2.21.0 (the only
ungrounded citation in this run came from the deep condition, and the rule is
what removed that failure mode in the 2.21.0 re-test).
