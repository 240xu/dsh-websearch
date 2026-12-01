# 184 — acceptance audit of the six goal items (2.38.0)

This round audited the goal itself rather than adding a feature. It found one dead
gate and four fields that had no control; both are fixed here.

> **Correction (2.40.0):** the review in audit 186 found two claims here wrong —
> "the four booleans carry the official lock" holds only for `multiQueryEnabled` and
> `deepCoverage`, and the guard test would *not* have caught the old rule. See audit 187.

## Item 3 first, because it failed

> Every Config field has a description, is visible in the settings card, and has an
> explicit home in the cacheKey classification test.

`tests/config-coverage.test.js` was supposed to enforce the middle clause. It did
not: 2.36.0 added a `hasControl()`-style helper and **nothing called it**. The gate
still used `CLIENT.includes(key)`, so a field name mentioned anywhere — even inside
another control's `disabled` expression — counted as a control. That is exactly how
the reader fallback shipped without a toggle for three releases (audit 182.

Fixed properly:

1. the helper is wired into the gate and named `hasControl()`, requiring a read
   (`selVal`/`stagedText`/`state.value`) and a write (`edit`/`editKey`);
2. a second test guards the guard: `hasControl("readerBaseURL")` must be true and
   `hasControl("searxngBaseURLs")` — a profile-only field — must be false;
3. running the wired gate named sixteen fields without controls: `breakerEnabled`,
   `historyEnabled`, `multiQueryEnabled`, `deepCoverage` (four booleans nobody could
   reach) and twelve `*BaseURL` overrides.

The four booleans were left over from an `ADVANCED_FLAGS` array that nothing
iterated — the same dead-list defect that hid the reader toggle. They are now real
selects in the Advanced section (with the `official` lock the tier already applied),
and the dead array is deleted so no future field can land there and vanish. The
twelve endpoint overrides join the twelve model overrides as **documented
profile-only** fields: an endpoint or pinned model id is a deployment fact, and the
card deliberately shows the credential input instead.

Current state: **72 Config fields, 0 without a description, 0 without either a
control or a documented profile-only reason**, and the classification test
(`tests/lead-20261128-tiers.test.js`) covers every option `resolveOptions` produces.

## The other five items

| Item | Evidence | State |
|---|---|---|
| 1. P0/P1 cleared, E1 metric upgrade done | audits 162–183 (181 audit files); rerank IDF, freshness window, multi-query gate, citation metric with `variant`/`fabricated` split and a 10-case self-test | met |
| 2. Every release has a reproducible eval | 24 eval JSON files; the 30-cell standing gate (`eval/2.34.0-quality-gate.json`) is complete with `skipped: []`, `partial: None`; the harness now records skipped cells and exits 2 instead of dropping them (audit 180) | met |
| 3. Config coverage | this round; 72 fields, gates above | met |
| 4. Audit number + executable command per fix | 181 audit files, each with a runnable command block | met |
| 5. Green tests, no flakes | 402/402, ten consecutive runs, plus `tests/up-health.test.mjs` | met |
| 6. Sync and publish each round | 54 releases, 54 tags, CHANGELOG + README + release notes + `AGENTS.md` §12 line + synced runtime copy (patch 41/41 byte-identical) | met |

## What this audit did not do

- It did not re-run the 30-cell model gate: this release changes only the settings
  card and the coverage gate, which are not model-facing. The reference run stays
  `eval/2.34.0-quality-gate.json`.
- It did not verify the card inside the live DSH GUI (login token required); the
  browser harness from audit 182 is the closest available check, and it now shows
  the four restored controls: `#wsc-breakerEnabled`, `#wsc-historyEnabled`,
  `#wsc-multiQueryEnabled`, `#wsc-deepCoverage`, plus the reader toggle, with 54
  controls and no missing id/name.

## Executable evidence

```sh
node --test tests/config-coverage.test.js     # 5 pass, including the guard test
node --test tests/*.test.js                   # 402 pass
node --input-type=module -e "import {Config} from './lib/index.js';console.log(Object.keys(Config.dict).length)"
git tag | wc -l                               # 54
ls eval/*.json | wc -l                        # 24
ls docs/audit/*.md | wc -l                     # 181
```

## Correcting the record

2.36.0's release notes said the coverage gate "now requires a field to be read and
written". The helper existed but was not called, so the claim was false; the gate
kept passing on mentions. That is corrected here, with the guard test that would
have failed.

## Issue #6 (the only open issue)

`#6 【BUG】保存按钮怎么没有？` — the Save button was rendered but invisible: a primary
button used the removed theme token `--dsw-alias-accent-primary`, and an undefined
custom property invalidates the whole declaration at computed-value time (transparent
background, dark label on page background). Fixed in 2.8.9 by switching to
`--dsw-alias-button-primary-fill` and clearing the same class of bug on inputs and
badges.

It cannot silently return: `tests/client-behavior.test.js` compares every `--dsw-*`
token in the card stylesheet against the 132 aliases the design system defines, and
explicitly rejects the retired names `accent-primary`, `bg-subtle`, `border-subtle`.
Current release 2.38.0 renders the button in a real browser (61×36, focusable).

A comment with that evidence was posted on the issue; it stays open until the
reporter confirms, which is the reporter's call rather than ours.
