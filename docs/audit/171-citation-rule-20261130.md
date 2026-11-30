# 171 — answers that used tools must link a source (2.26.0)

Baseline 2.25.0 (`afaa4f3`, 362 tests). Final **364/364**.

## The finding

Two of 24 recorded runs in [audit 169](169-citation-metric-20261130.md) answered
"which Node.js lines are LTS" from fetched pages with **zero URLs**:

```
## Current Node.js LTS status
Based on the official Node.js Release Working Group schedule (the table that
powers the nodejs.org releases page): …
| Release | Status | Codename | Initial Release | … |
```

The guidance already said "cite the URL for every fact", but the model read a
table as a single derived artifact and never attached the source. An unlinked
answer is unverifiable, and in table form it is the most common shape for
fact questions.

## The change

Both guidance texts and the skill now state the rule explicitly, including the
table case:

- `balanced`: "If your answer used a tool it must contain at least one markdown
  link to a returned URL: put the link next to the claim, and for a table either
  link inside the cell or list the sources under it."
- `thorough`: same rule, plus "an unlinked answer cannot be checked".
- `websearch-deep-research` skill: the citation pass now says the answer needs
  at least one markdown link, with the table instruction.

The rule applies only where the plug-in adds guidance by design. `official`
stays silent — that is the tier's contract — so an `official` answer can still
be unlinked. That is a property of the stop, not a regression.

## Effect measured

`node-lts`, `maxResults 8`, two repetitions per condition
(`/tmp/eval-cite-rule.json`, not committed as a baseline file: n=2):

| Condition | citations per answer | supported |
|---|---|---|
| `balanced` before | 0, 1 | 0, 1 |
| `balanced` after | 5, 5 | 4, 5 |
| `official` before | 0, 5 | 0, 4 |
| `official` after | 2, 0 | 2, 0 |

`balanced` now links its sources in both runs. `official` is unchanged in kind —
it still sometimes answers unlinked, because it receives no guidance. Two runs
per cell is indicative only; the metric that matters for a release decision is
the zero-citation rate over the full 24-run set, which should be re-measured.

## Tests

`tests/research-guidance.test.js` (8, two new): the standard and deep texts
contain the "at least one markdown link" rule and mention tables; the skill
carries the same rule and still forbids inventing URLs. Suite 362 → 364.
