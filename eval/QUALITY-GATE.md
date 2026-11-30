# Standing quality gate

Fixed protocol so every release is measured the same way. Run it before a
release that changes model-facing text, provider behaviour, caching, or ranking;
skip it (and say so) for packaging-only changes.

## Protocol

```
model   WorkBuddy DS4.1 (`deepseek-v4.1-flash`) — the only channel on this host
        that completes a tool loop without emitting raw tool markup
tasks   node-lts, mcp-firebase-tools, pnpm-latest          (evals/TASKS in the harness)
cells   2 repetitions per condition
caps    --max-results 8 --num-results 8
budget  4 tool rounds + one forced answer turn per run
```

```sh
. /tmp/wb.env
HTTP_PROXY=http://172.30.66.1:1091 HTTPS_PROXY=http://172.30.66.1:1091 \
AMR_BASE=https://workbuddy.sepic.space/v1 AMR_KEY="$WBCN_KEY" \
AMR_MODEL=deepseek-v4.1-flash \
node scripts/research-eval.mjs --reps 2 --max-results 8 --num-results 8 \
  --out eval/<release>-quality-gate.json --run-timeout 150000
```

Metric self-check runs first and is part of the gate:

```sh
node scripts/research-eval.mjs --selftest   # must print 4/4
```

## Conditions

| id | backends | gear | guidance |
|---|---|---|---|
| `parallel-only` | Parallel | official | none |
| `parallel-guidance` | Parallel | balanced | standard |
| `official` | Parallel + TinyFish | official | none |
| `balanced` | Parallel + TinyFish | balanced | standard |
| `thorough` | Parallel + TinyFish | thorough | deep + skill body |

## Metrics that decide

1. **supported citations per answer** — primary. Citations that are both
   resolvable to a returned URL and supported by that source's text.
2. **fabricated citations** — must be 0. A nonzero count blocks a release.
3. **zero-citation answers** among runs that used a tool — a guidance regression.
4. unique hosts and sources — coverage, not quality.
5. tokens, search ms/call, wall time — cost of any improvement.

The per-citation grounding rate is reported but never decides alone: it rewards
citing fewer URLs (audit 172).

## Operational note

A single 30-run invocation can stall: one upstream call in the 2.28.0 run outlived
its abort signal and blocked a cell for 17 minutes. Run the gate as five
per-condition invocations under a watchdog instead:

```sh
for cond in parallel-only parallel-guidance official balanced thorough; do
  timeout 900 node scripts/research-eval.mjs --conditions "$cond" --reps 2 \
    --max-results 8 --num-results 8 --call-timeout 15000 \
    --out "eval/gate-$cond.json" --run-timeout 120000
done
```

Then aggregate the five files (see audit 174 for the aggregation script). Each
file is self-describing, and a stall costs one cell rather than the whole run.

## Thresholds

- fabricated citations: **0** across the run for a release that changes
  model-facing text or ranking; other releases record the number and track it
  (audit 174 is the first such record: 4 of 30 runs, none in the condition that
  matters most for the shipped default).
- supported citations per answer: not lower than the previous gate's value for
  the same condition by more than 0.5, or the difference must be explained in the
  release notes.
- tests: `node --test tests/*.test.js` green, ten consecutive runs, plus
  `node --test tests/up-health.test.mjs`.

## Recorded gates

| Release | File | Notes |
|---|---|---|
| 2.25.0 | `baseline-reps2-20261130.json` | first gate with the sentence-level metric |
| 2.27.0 | `baseline-2x2-20261130.json` | adds the one-backend + guidance cell |

## 2.34.0 gate — 30 cells, first complete run (2026-11-30)

`eval/2.34.0-quality-gate.json`. Five conditions × three tasks × two repetitions,
`runs 30`, `skipped []`, `partial None` — the first invocation since the protocol
was written that finished every cell (the harness now records skipped cells instead
of aborting; see audit 180).

| Condition | Finished | Supported/answer (all) | Supported/answer (finished) | Fabricated |
|---|---|---|---|---|
| `parallel-only` | 3/6 | 1.17 | 2.33 | 1 |
| `parallel-guidance` | 5/6 | 2.50 | 3.00 | 0 |
| `official` | 4/6 | 2.83 | 4.25 | 0 |
| `balanced` | 5/6 | 2.83 | 3.40 | 0 |
| `thorough` | 6/6 | 3.33 | 3.33 | 1 |

Read with the caveat that seven runs hit the 120 s timeout during an upstream
slowdown; "all" counts their zero citations, "finished" excludes them.

## Acceptance audit — 2.38.0 (2026-12-01)

The six goal items were audited in `docs/audit/184-acceptance-audit-20261201.md`.
Two findings: the config-coverage gate had a dead helper (nothing called it), and
sixteen fields had no control — four of them from another dead list. Both fixed.

Standing references:

| Reference | File |
|---|---|
| Last complete 30-cell gate | `eval/2.34.0-quality-gate.json` (`runs 30`, `skipped []`, `partial None`) |
| Reader / shell experiments | `eval/pages-2.33.0.json`, `eval/cite-rule-*.json` |
| Freshness + deadline | `eval/freshness-2.35.0.json` |
| Cache/TTL invariants | `tests/cache-window-matrix.test.js` (no eval JSON: not model-facing) |
