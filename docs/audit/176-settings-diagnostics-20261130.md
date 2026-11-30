# 176 — settings card shows provider-side validation errors (2.30.0)

Baseline 2.29.0 (`cb87fdb`, 378 tests). Final **383/383**.

## The gap

Two settings values pass their schema but can still be rejected by the provider:

- `customBackends` — the schema accepts any array; `normalizeCustomBackends` then
  drops entries whose endpoint is not public HTTPS, whose id is malformed, or
  whose tool name fails the pattern.
- `includeDomains` / `excludeDomains` — the schema accepts any string; the
  provider caps the list at 20 entries and reports `domainFilterError`.

Both verdicts already existed in `resolveOptions` (`customBackendErrors`,
`domainFilterError`) and were reachable only from code. A user could save a typo,
see "Saved ✓", and watch the backend never appear in the fan-out with no
explanation anywhere in the UI.

## The change

The settings GET payload now carries a `diagnostics` section, computed by the
plugin from the live options:

```json
{ "diagnostics": { "customBackends": ["custom backend \"acme\" endpoint must be HTTPS"], "domains": null } }
```

The card renders each entry under the custom-backend editor (`该条目未生效: …`)
and the domain-filter error under the geometry fields (`域名过滤未生效: …`).

Design points:

- **Advisory, never blocking.** A diagnostics failure is swallowed and the
  payload simply omits the section; the form still renders real values. Tested by
  making `getDiagnostics` throw.
- **Computed on read, not on write.** The card polls the snapshot; the provider's
  own resolver is the single source of truth, so the UI cannot drift from runtime
  behaviour.
- **No new Config fields**, so the coverage and classification gates are
  unchanged apart from `customBackends` moving out of the documented
  profile-only list — it now has a control.

## Cost

`getDiagnostics` calls `resolveOptions` once per settings poll. Measured on this
host, 3000 calls with one custom backend declared:

```
resolveOptions x3000: 347.3ms total, 115.8µs/call
```

A poll therefore adds ~0.12 ms. The card polls on mount, on focus, and after a
write, so the added cost is not measurable against the HTTP round-trip.

## Tests

- `tests/settings-api.test.js` (22, two new): the snapshot carries the verdicts;
  a throwing `getDiagnostics` omits the section and still returns the values.
- `tests/client-behavior.test.js` (71, three new): the editor renders the stored
  declaration; unparseable JSON blocks the POST and marks the field failed; both
  diagnostic messages render under their controls.
- `tests/config-coverage.test.js`: `customBackends` leaves the profile-only
  allowlist, so the reachability gate now enforces that it has a control.

## Not covered

- The diagnostics describe *declaration* problems, not connectivity. A backend
  that is declared correctly but unreachable still fails at search time; that
  surface stays in the health route, which reports per-backend outcomes.
- Diagnostics are recomputed on every poll; there is no push when the provider's
  view changes without a settings write.
