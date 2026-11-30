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

## Thresholds

- fabricated citations: **0** across the run.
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
