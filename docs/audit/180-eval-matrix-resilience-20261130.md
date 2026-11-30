# 180 — a truncated gate looked complete; the matrix now reports skipped cells (2.34.0)

Baseline 2.33.0 (`c12155e`, 388 tests). Final **390/390**.

## The defect, caught in the act

Two of the last four releases lost part of their gate without saying so. The
evidence was already on disk:

```
eval/shell-rule-2.33.0-balanced.json   partial: true   runs: 2   tasks: 3
```

That file is a *partial write*: the invocation stopped after the first task,
`main()` rejected before the final record was written, and the only trace went to
stderr — which the wrapper's `grep -E "calls=|wrote"` filtered away. The JSON on
disk looked like a two-run cell over three tasks, and nothing in the run protocol
distinguished it from a complete one.

## Why it stopped

`bootProviders(condition)` sits at the top of each cell and throws when the
providers do not register — typically a backend that cannot initialise (an
upstream refusal, a keyless pool answering 429). Because that call was inside
`main()`'s body and outside any `try`, it rejected the whole invocation.

The mechanism is confirmed by the shape (`partial: true`, a clean stop at a task
boundary) but the original stderr was filtered, so the specific backend is not
recorded. The fix makes that irrelevant: either cause is now visible.

## The change

- The matrix moved into `runMatrix()`, which wraps the boot in `try/catch`,
  records `{ task, tier, reason }` in a `skipped` array, prints a `SKIPPED` line to
  **stdout**, and continues with the next cell.
- The final record and the partial record both carry `skipped`, so an incomplete
  gate says so in its own data.
- The process exits **2** when any cell was skipped: a wrapper can no longer read
  a truncated gate as a full one, even if it ignores stdout.
- `runMatrix` takes injectable `boot` and `runCell`, and the script only runs
  `main()` when executed directly, so the behaviour is testable without a model key
  or network.

## Tests

`tests/eval-matrix.test.js` (2):

- three cells where the middle one fails to boot → the invocation continues, both
  healthy cells produce runs, and `skipped` holds exactly the failed cell with its
  reason;
- a healthy matrix produces runs and an empty `skipped`.

The rest of the harness is unchanged; `--selftest` still reports 10/10 citation
cases.

## The gate this release

The full standing matrix — five conditions × three tasks × two repetitions, 30
cells — ran to completion for the first time since the protocol was written:

```
runs 30   skipped []   partial None
```

| Condition | Finished | Supported/answer (all) | Supported/answer (finished) | Cites (finished) | Fabricated |
|---|---|---|---|---|---|
| `parallel-only` | 3/6 | 1.17 | 2.33 | 3.33 | 1 |
| `parallel-guidance` | 5/6 | 2.50 | 3.00 | 3.00 | 0 |
| `official` | 4/6 | 2.83 | **4.25** | 4.50 | 0 |
| `balanced` | 5/6 | 2.83 | 3.40 | 4.80 | 0 |
| `thorough` | 6/6 | 3.33 | 3.33 | 4.33 | 1 |

**Seven of thirty runs hit the 120 s run timeout** and answered with the abort
text — the upstream gateway was slow through this window (40 s → 120 s for the
same pages). They are counted as zero citations in the "all" column, which is why
that column reads lower than the 2.28.0 gate; the "finished" column excludes them.
Both are reported because neither is the whole truth.

Two readings survive the noise:

- `balanced` produced **0 fabricated citations** in 6 runs, against 2 in the
  2.28.0 gate;
- `official` — the tier with no guidance at all — has the highest per-answer
  grounding (4.25), which is the strongest evidence yet that the playbook text is
  not what drives citation quality; fetch and result quality are.

`variantCitations` is 0 across all 30 runs: with the verbatim-copy rule shipped in
2.31.0, no answer cited a re-spelled URL.

The three-run `thorough` gap against `balanced` persists (3.33 vs 3.40 finished),
which is consistent with the 2.28.0 finding that aggregation buys breadth, not
citation quality.

## Executable evidence

```sh
node --test tests/eval-matrix.test.js
node scripts/research-eval.mjs --selftest
python3 -c "import json;d=json.load(open('eval/2.34.0-quality-gate.json'));print(len(d['runs']), d.get('skipped'))"
```

## Not covered

- A cell that starts and then hangs is bounded by `--run-timeout`; the harness
  records the aborted answer, which is why some cells show `unfinished: true`.
  Those are recorded, not skipped, and they are visible in the summary.
- The exit code distinguishes "some cells skipped" (2) from a clean run (0) but
  not from a hard crash (non-zero, non-2). A crash still leaves a partial file;
  the `partial: true` flag is what identifies it.
