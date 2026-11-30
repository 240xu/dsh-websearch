# 181 — stale answers leaked through a detector with holes (2.35.0)

Baseline 2.34.0 (`527b054`, 390 tests). Final **392/392**.

## The mechanism

Time-sensitive queries get their own cache path: a freshness window enters the
cache key, so an answer from the previous window can never be replayed, and a
configured window of `0` bypasses the cache for them entirely. Ordinary queries
keep one stable key for the full `cacheTtl` — 24 hours by default.

That design is only as good as the detector that decides which queries are
time-sensitive. `isTimeSensitiveQuery` is a fixed keyword list, and the comment in
`lib/util/time.js` states the tradeoff exactly: *a false positive only costs one
extra fan-out while a false negative replays a stale answer.*

The list had holes. Twenty-three realistic queries, eight of them missed:

| Query | Detected before | Why it matters |
|---|---|---|
| `what is the Node LTS version now` | no | `current(?:ly)?` matched, bare `now` did not |
| `when does Node 25 come out` | no | question form absent from the list |
| `upcoming Chrome release schedule` | no | `upcoming` and `release schedule` absent |
| `recent Node security advisories` | no | `recent` absent |
| `just released pnpm 10` | no | only `release date/notes` were matched |
| `Node.js 版本时间表` | no | Chinese `时间表` absent |
| `上次发布是什么时候` | no | Chinese question form absent |
| `who won the game last night` | no | `score` was covered, `who won` was not |

Each of them would be cached for 24 hours and replayed verbatim.

## The change

The list gained the phrasings those eight queries need, plus the close relatives
that share their shape: `now`, `recent(ly)`, `upcoming`, `so far`, `just
released`, `come out`, `when does|do|will|did|is`, `last night|week|month|year`,
`release schedule|calendar`, `trending`, `who won`; and on the Chinese side
`近期`, `时间表`, `上次发布`, `刚刚发布`, `当前版本`, `最新版本`, `版本发布`,
`当前版`, `发布(日期|说明|时间|计划)`.

Validated on 35 queries with explicit expected values — 12 time-sensitive, 9
ordinary, plus the earlier set: **0 false negatives, 0 false positives**. The
ordinary controls are the ones that matter for cost: `how do I know if a port is
open`, `typescript satisfies operator`, `如何配置 nginx 反向代理` and six others
stay on the generic cache.

## Tests

`tests/time-freshness.test.js` (8, two new):

- twelve question-form / recency / schedule phrasings are detected, nine ordinary
  ones are not;
- with `timeSensitiveCacheTtlS: 0`, `when does Node 25 come out`,
  `upcoming Chrome release schedule` and `Node.js 版本时间表` never touch the
  cache — the deterministic proof that these phrasings now take the freshness
  path. Before the change the same assertion would have seen one cache read and
  one write.

## Executable evidence

```sh
node --test tests/time-freshness.test.js
node --input-type=module -e "import {isTimeSensitiveQuery as t} from './lib/util/time.js'; console.log(t('when does Node 25 come out'), t('how to install pnpm'))"
# true false
```

## Second fix in the same release: the run deadline now holds

While measuring this release the harness hung again — one cell sat for ~19
minutes, the invocation was killed by the outer wrapper, and the file on disk said
`partial: true` with a single run. Two causes:

1. `AbortSignal.timeout(RUN_TIMEOUT_MS)` only stops work that honours the signal.
   A model call stuck in a retry loop outlived its own deadline.
2. `chat()` retried **every** failure three times, including a caller abort — the
   abort was treated as a transient error.

Fixes: `withDeadline(promise, ms, onTimeout)` races each run body against a timer
and records `finished: false` with an explicit answer when the deadline passes; and
`chat()` rethrows immediately when the caller's signal is aborted. The two new
cases in `tests/eval-deadline.test.js` cover the settle, never-settle and rejection
paths, and the timer is `unref`'d so it cannot keep the process alive.

Confirmed on the spot check below: cells now end at 110 s / 115 s and are recorded
as unfinished instead of hanging, and the file has `partial: None` with all twelve
runs written.

One further step was needed: a deadline-abandoned run is not cancelled, so its
socket or retry timer can outlive the matrix and keep the process alive *after* the
record is written — the spot check wrote all twelve runs and then hung until the
outer `timeout` killed it (exit 124 with a complete file). The runner now exits
explicitly once the record is on disk (`0`, or `2` when cells were skipped).

## Spot check (2 conditions × 3 tasks × 2 reps)

`eval/freshness-2.35.0.json`, reader and cache at their shipped defaults:

| Condition | Runs | Finished | Supported/answer (all) | Supported/answer (finished) | Fabricated |
|---|---|---|---|---|---|
| `balanced` | 6 | 5 | 2.67 | 3.20 | 0 |
| `thorough` | 6 | 2 | 0.67 | 2.00 | 1 |

**Five of twelve runs hit the deadline** — this was recorded at 23:00 Asia/Shanghai,
when the upstream gateway was answering in 100–120 s for pages that took 40 s
earlier in the evening. With `thorough` finishing only two of six runs, this cell
cannot say anything about the release; it is published because the alternative is
publishing a number that looks better than the data. The 30-cell gate from 2.34.0
remains the reference run.

## Cost

A false positive costs one extra fan-out and a 5-minute cache instead of a 24-hour
one. The widened list was checked against ordinary technical queries first; none
of them match.

## Not covered

- Languages other than English and Chinese still fall through to the normal TTL.
  That is unchanged by design: the list is keyword-based, not a language detector.
- The window itself is still a fixed 300 s default; a query about something that
  changes hourly would stay up to one window stale. Narrowing it further would
  cost fan-outs on every query, so it stays configurable rather than tighter by
  default.
