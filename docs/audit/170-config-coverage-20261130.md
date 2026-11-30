# 170 — every Config field now has a home in the settings card (2.25.0)

Baseline 2.24.0 (`49cbfcc`, 359 tests). Final **362/362**.

## Why

Issue #6 ("where is the Save button?") turned out to be a control that was
rendered but invisible. The same class of defect is a field the provider reads
but the card never shows: users cannot tell whether a knob exists, and a
report like "the breaker keeps skipping my backend" has no discoverable fix.

Auditing `Config` against `lib/client.js` found **11 of 70 fields with no card
control**: `breakerEnabled`, `breakerThreshold`, `breakerCooldownMs`,
`historyEnabled`, `multiQueryEnabled`, `deepCoverage`, `includeDomains`,
`excludeDomains`, `tavilySearchDepth` (plus `searxngBaseURLs`,
`enabledBackends`, `customBackends` / `customBackendErrors`, which are
deliberately profile-only). They were settable only by editing a profile patch.

## What changed

The card gains an **Advanced** section (`高级（一般不用改）`), collapsed in
spirit by placement and copy rather than by a disclosure widget:

| Control | Field | Bounds / options |
|---|---|---|
| Breaker threshold | `breakerThreshold` | 1–20 |
| Breaker cooldown (ms) | `breakerCooldownMs` | 1000–3600000 |
| Circuit breaker | `breakerEnabled` | checkbox |
| Search history (diagnostics) | `historyEnabled` | checkbox |
| Multi-query fusion | `multiQueryEnabled` | checkbox, disabled under the `official` gear |
| Deep coverage | `deepCoverage` | checkbox, disabled under the `official` gear |
| Only these domains | `includeDomains` | free text, hint documents the 20-entry cap |
| Exclude these domains | `excludeDomains` | free text, hint documents include-wins |
| Tavily search depth | `tavilySearchDepth` | `basic` / `advanced` |

The two experimental flags disable themselves under `official` instead of
staging a value the provider would ignore — the same rule the existing
`OFFICIAL_IGNORED_FIELDS` / `THOROUGH_IGNORED_FIELDS` lists already applied to
the tier-controlled fields.

## The gate

`tests/config-coverage.test.js` fails when a new field breaks any of:

1. **Every field has a description** — read from `meta.description`, the copy
   the host's own settings form renders.
2. **Every field is reachable or explicitly profile-only** — a field absent
   from `lib/client.js` must be in the `CONFIG_ONLY` map with a reason
   (`searxngBaseURLs`: multi-instance rotation; `enabledBackends`: derived from
   the toggles; `customBackends` / `customBackendErrors`: needs a structured
   editor).
3. **Every per-backend field belongs to a backend the card renders** — the four
   derived families (`enable<Id>`, `<id>ApiKeyEnv`, `<id>BaseURL`, `<id>Model`)
   must resolve to an id in the card's `BACKENDS` list, so adding a backend
   without a card row fails.

The card's `BACKENDS` list is parsed from source, so the gate is about coverage
rather than about duplicating the registry.

## Verification

- Suite 359 → 362; `node --test tests/config-coverage.test.js` 3/3.
- Client suite 68/68 after updating the enum-select count (9, Tavily depth added)
  and the checkbox-toggle count (19, four advanced flags added).
- No provider behaviour changed: the two numeric bounds mirror the schema, and
  the staging/save path is the existing `BOOLEAN_FIELDS` / `GLOBAL_FIELDS` /
  `SELECT_FIELDS` machinery.

## Left profile-only on purpose

`customBackends` is a declarative list with URL + JSON-pointer extraction; a
one-line text box would be worse than the patch file. It stays documented in the
README rather than half-rendered. A structured editor is the follow-up if users
ask for it.
