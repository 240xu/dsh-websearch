# 169 — sentence-level citation metric, and the earlier baseline claim does not survive repetition

Backlog item E1 from [audit 166](166-search-research-20261130.md), plus a
24-run re-measurement that overturns the conclusion in
[audit 162](162-baseline-compare-20261130.md).

## Why the metric changed

The harness grounded a citation by URL matching: known prefix in, unknown prefix
out. That counts a real-looking link carrying a fabricated claim as grounded —
exactly the failure the guidance asks the model to avoid. Two facts it could not
express: "the URL was returned but the sentence says something the source does
not", and "the sentence asserts nothing to check".

`citationSupport` now gives every cited URL one of four verdicts:

| Verdict | Condition |
|---|---|
| `supported` | URL resolvable **and** ≥2 content-word hits over ≥20% of the sentence's claim words |
| `partial` | ≥1 content-word hit, below that bar |
| `unsupported` | URL resolvable, zero content-word overlap |
| `unjudged` | fewer than 3 claim words after stripping markdown link targets and URLs |
| `fabricated` | URL never appeared in any tool result |

Source text comes from what the tools actually returned: search results keep
title + snippet, fetches keep the fetched body up to 1800 chars (and the
redirect target, so citing the landing URL is not counted as fabrication).
`node scripts/research-eval.mjs --selftest` runs four synthetic cases and fails
the process when a verdict drifts.

## The re-measurement

Same model (WorkBuddy DS4.1 `deepseek-v4.1-flash`), same tasks, `maxResults: 8`,
`numResults: 8`, **2 repetitions per cell** — 24 runs, no timeouts
(`eval/baseline-reps2-20261130.json`).

| Condition | cited | supported | grounded rate | fabricated | sources | unique hosts | tokens | search ms/call |
|---|---|---|---|---|---|---|---|---|
| `parallel-only` | 3.17 | 2.83 | **0.94** | 0 | 17.3 | 6.17 | 11.0k | 3907 |
| `official` | 3.50 | 2.50 | 0.65 | 1 | 28.0 | **8.67** | 12.4k | 8200 |
| `balanced` | 3.67 | 2.67 | 0.64 | 1 | 20.0 | 7.17 | 11.6k | 5226 |
| `thorough` | 4.50 | 3.50 | 0.75 | 0 | 24.0 | **11.5** | 16.8k | 7400 |

## What this means

**The claim in audit 162 that aggregation improves citation grounding does not
survive repetition.** That conclusion rested on three runs per condition; at six,
the single-backend condition has the highest supported-citation rate (0.94) and
zero fabricated citations, while the aggregated conditions sit at 0.64–0.75. The
recency of the single-backend numbers in the first run was noise, not an effect.

What does hold:

- **Aggregation increases host diversity** at a loose cap: 6.17 unique hosts for
  a single backend versus 8.67 (`official`) and 11.5 (`thorough`). This is the
  one benefit that reproduces across both cap settings.
- **`thorough` cites the most** (4.5 per answer, 3.5 supported) and is the only
  condition that both raised citations and kept the fabricated count at zero, at
  the cost of 52% more tokens than the single backend.
- **Grounding rates are lower than the prompt-only narrative suggests** (0.64–0.94).
  Prose sentences carry connective language the source text does not, so
  `partial` is common (6 of 24 runs) — the metric is deliberately conservative.
- **Two fabricated citations in 24 runs** (2 of 88 citations). After the
  redirect-target fix a two-run spot check produced zero, but the two original
  runs cannot be replayed: recorded runs keep counts, not the URL sets. Treat
  ~2% as the working estimate and re-measure with the fixed harness.

Product implication: the guidance remains the right lever (it is what keeps
fabrication rare), but we should stop claiming aggregation improves citation
quality in the README. Aggregation buys redundancy and source breadth; the
single keyless backend is not worse on grounding at this task set.

## Caveats

- **The conditions are not a clean 2x2.** `parallel-only` and `official` both run
  without model guidance, so that pair isolates aggregation; `balanced` and
  `thorough` add the tier's playbook on top of aggregation, so their numbers mix
  two variables. A proper design needs "single backend + guidance" and
  "aggregated + no guidance" independently — we have the latter (`official`) but
  not the former. The one clean statement supported by this data is: with no
  guidance, aggregation did not improve citation quality in six runs per cell.
- One model, one provider family, three tasks. `mcp-firebase-tools` dominates the
  unsupported verdicts (2 of 3 in one run): listing MCP tool names from a docs
  page is exactly where a model paraphrases beyond its snippets.
- Repetition is 2 per cell, not 5; confidence intervals remain wide.
- `partial` vs `supported` is a fixed 20%/2-hit rule, not a calibrated judge.
