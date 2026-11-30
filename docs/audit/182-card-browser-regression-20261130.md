# 182 — the settings card in a real browser (2.36.0)

Baseline 2.35.1 (`1d75ee1`, 396 tests). Final **396/396**.

## Why this was needed

Every card change so far was verified with react-dom/server and a fake React: the
tests walk an element tree, so they prove *composition*, not *rendering*. A control
that never reaches the DOM looks identical to one that does.

## Method

`webcheck/` builds a browser harness around the shipped bundle:

- `react-globals.js` is bundled by esbuild from React 19.1.2 **with
  `process.env.NODE_ENV="production"`**, matching the shipped GUI: the DSH web
  frontend asset contains `react.production` and no development warning strings.
- `prelude.js` supplies the host protocol the bundle expects
  (`window.__ModuleLoader__.load({ id, factory })`) plus a `fetch` that answers the
  settings route with a fixture carrying `diagnostics` and `customBackends`.
- `harness.js` mounts the real card with a fake Cordis context and subscribes to the
  controller (`useSyncExternalStore`) so interactions repaint, as the host does.
- `index.html` loads the **real** `lib/client.js` from the repository.

```sh
cd webcheck && PORT=8123 node serve.mjs      # then open http://127.0.0.1:8123/
```

## What the browser found

1. **The reader fallback had no control.** 2.29.0 added `readerFallback` and
   `readerBaseURL`; the URL input landed in the Advanced section, the on/off toggle
   never did — it was appended to an `ADVANCED_FLAGS` list that nothing renders. The
   URL field is disabled unless the toggle is on, so with no toggle the setting was
   **unreachable from the UI** for three releases, and three release notes said the
   opposite. The browser was the only place this was visible: the coverage gate
   looked for the field name and found it inside the disabled expression of the URL
   input.
2. **42 of 49 form controls had no `id` or `name`** — all 15 backend checkboxes, all
   12 credential inputs, every select, the intervention slider, the custom-backend
   editor and four text fields. Chrome reported it as
   *"A form field element should have an id or name attribute (count: 26)"*; the
   measured count was higher once the whole card was rendered.
3. **One React 19 misuse of my own:** a diagnostics row passed `key` inside the props
   object (`jsx("p", { …, key })`), which React rejects with *"A props object
   containing a key prop is being spread into JSX"*. Fixed by passing the key as the
   third argument.
4. A *keyless static children array* warning appeared only because the first harness
   used the React **development** build; the shipped GUI runs production React, where
   that check does not exist. The harness now matches production instead of adding
   product code to satisfy a development-only warning.

## Fixes

- The reader fallback is now a real select (`#wsc-readerFallback`) with its hint
  attached, next to the URL input it gates.
- `SelectField` carries `id`/`name`; every select passes one. Backend toggles are
  `wsc-backend-<id>` / `enable-<id>`; credential inputs are `wsc-key-<ENV>` with the
  env name as `name` so password managers can file them; the slider is
  `wsc-intervention`; the editor is `wsc-customBackends`.
- `tests/config-coverage.test.js` now requires a field to be **read and written**
  (`selVal("field"`/`state.value.field` plus `edit("field"`), not merely mentioned.
  Under the old rule the missing toggle passed; under the new one it would fail.

## Browser evidence

```
controls: 50     missingIdOrName: 0        (was 42)
readerFallback select: value "on"
readerBaseURL input:  value https://reader.internal.example
custom editor:        #wsc-customBackends with the stored declaration
diagnostics:          customEntryInvalid: … / domainsInvalid: …
```

Interaction, driven through real DOM events:

```
select #wsc-readerFallback "on" -> "off"
  before { toggle: "on",  baseDisabled: false }
  after  { toggle: "off", baseDisabled: true }      ← the gate repaints

editor "{ not json"           -> Save -> 0 POSTs, aria-invalid="true"
editor valid JSON             -> Save -> 1 POST:
  ops = [["set","readerFallback",false],
         ["set","customBackends",[{ id:"acme", … }]]]
```

Screenshot: `docs/audit/182-card-browser.png` (harness CSS, so the product theme
tokens are not in play; the labels are i18n keys because the harness `t` returns the
key).

## Correction to earlier release notes

2.29.0, 2.32.0 and 2.33.0 stated that both reader fields were in the Advanced
section. The endpoint was; the toggle was not. That is corrected here and the
previous statements should be read as wrong.

## Not covered

- The harness runs the card outside DSH, so host services (appearance tokens, real
  credentials, the live settings route) are stubbed. The GUI at `127.0.0.1:3080`
  requires a login token from a signed-in device and could not be entered from this
  session's browser profile.
- No visual-regression baseline: the screenshot is evidence of structure, not a
  pixel comparison.
