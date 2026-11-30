# 177 — where fabricated citations come from, and a verbatim-copy rule (2.31.0)

Six releases have recorded citation grounding. This is the first time the 78
recorded runs were analysed as a corpus rather than per release.

## The corpus

`eval/baseline-reps2-20261130.json` (24), `eval/baseline-2x2-20261130.json` (12),
`eval/2.28.0-quality-gate.json` (30), `eval/regress-2.29.0-*.json` (12). Same
model, same three tasks, 78 runs total.

| Slice | Runs | Runs with a fabricated citation |
|---|---|---|
| All | 78 | 7 (9%) |
| `mcp-firebase-tools` | 26 | **5 (19%)** |
| `node-lts` | 26 | 1 (4%) |
| `pnpm-latest` | 26 | 1 (4%) |
| `parallel-guidance` | 12 | 0 |
| `parallel-only` | 12 | 1 |
| `official` | 18 | 2 |
| `balanced` | 18 | 3 |
| `thorough` | 18 | 1 |

Fabricated runs cite slightly more (5.14 vs 4.00 citations) and see slightly more
sources (32.0 vs 26.5) — weak support for "more claims, more chances to slip".
**The dominant factor is the task**: enumerating a tool catalogue from
table-driven documentation is where the model fills gaps.

## The mechanism, from the answers

The fabricated URLs are not arbitrary. In one `mcp-firebase-tools` answer the
model cited `https://firebase.google.com/docs/cli/mcp-server` — the *older* path
for the page it had actually fetched at
`https://firebase.google.com/docs/ai-assistance/mcp-server`. In another it cited
`.../src/mcp/README.md` when the tool had returned the same directory tree.
The model is reconstructing a plausible URL for a source it believes exists, not
inventing a domain.

## The change

Both guidance texts and the skill now say: copy each URL character for character
from the tool output; never rebuild one from memory or substitute a "canonical"
or "older" form of a URL you did not receive; when an item has no URL in the
results, write "source not retrieved" for that item instead of attaching a
plausible link.

## Does it work?

`mcp-firebase-tools`, four runs per condition on the shipped rule
(`eval/cite-rule-balanced.json`, `eval/cite-rule-thorough.json`):

| Condition | Runs | Fabricated | Cited/answer |
|---|---|---|---|
| `balanced` | 4 | **0** | 4.75 |
| `thorough` | 4 | 1 | 4.75 |

Against the historical 5/26 (19%) for this task that is 1/8 (12.5%): the direction
is right and the failure that remains is the same "older URL" substitution the
rule forbids. **With eight runs this is not significant** (Fisher's exact test,
two-sided, p ≈ 0.5) — the honest reading is that the rule is cheap, targets the
observed mechanism, and did not eliminate the behaviour.

## Measurement change shipped with it

The harness now separates `variantCitations` from `fabricatedCitations`: a cited
URL that differs from a returned one only by scheme, trailing slash, `www`, or a
readable suffix (`.md` vs `.md.txt`) counts as a variant — the model copied
badly — while an unknown page stays fabricated. Both are reported, and the
metric self-test grew to ten cases covering the classification.

This matters for reading past gates: some of what earlier releases counted as
"fabricated" may be re-spellings. The corpus above predates the split, so the
7-of-78 figure is the conservative one.

## What this does not fix

The plugin cannot inspect the answer (`ctx.web` is one-way), so a post-generation
URL check is impossible from inside the provider. A host-side or subagent-side
verifier is the only way to catch these after the fact, and the deep-research
skill already recommends delegating that pass when the gear is `thorough`.
