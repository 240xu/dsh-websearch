<!-- Paste-ready reply for PR #7. The body below is the comment; no internal notes are included. -->

Thanks @bestnite — both bugs are real, and the packet-level evidence (connections to the public `searx.be`
while the configured instance logged nothing) is exactly what the old code did. We reproduced your
"before" request on the pre-fix tree and got the same `https://searx.be/...&safesearch=1` call.

Both fixes are **already on `main`**, verified against `v2.21.1` (commit `ebf8284`):

1. **Settings inert on DSH 0.2.x — fixed.**
   `apply()` still starts from `current = () => config` (`lib/index.js:605`), but in the `describe` + `mutate`
   branch (`lib/index.js:628-642`) it now resolves per search from `settings.describe()` and falls back to the
   entry config when the service is missing, empty or throws (`lib/index.js:634-641`). Every consumer goes
   through `current()`: cache TTL (`:655`), provider fan-out (`:662`), history (`:669`), health/prompt (`:736`).
   Row selection is shared with the HTTP settings bridge (`lib/settings-api.js:131`) in
   `lib/util/namespace.js:19-28`: exact `dsh-websearch` profile entry id first, then the legacy
   `unified-search` id, then a shape match that requires two plugin-specific fields (so another plugin's row
   cannot be picked up).
   Regression coverage: `tests/lead-20261107.test.js` — a fake settings service with a private baseURL and
   `safeSearch:false` really drives the request (`...:21-68`), plus namespace-precedence tests (`...:82-98`).
   Your own added test still passes unchanged against v2.21.1 and fails on the pre-fix tree.
2. **RFC1918 plain-http baseURL — fixed.**
   The one-character class fix is present verbatim in the single source of truth:
   `lib/util/base-url.js:16` now has `192\.168(\.\d{1,3}){2}` and `172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}`.
   The provider gate calls it at `lib/provider.js:563`; SearXNG multi-instance candidates
   (`lib/backends/searxng.js:80`) and custom MCP endpoints (`lib/custom/mcp.js:58`) use the same validator.
   Measured: `http://192.168.0.105:8385`, `http://192.168.1.100:8385`, `http://172.16.5.4:8385` and
   `http://172.31.255.254:8385` are accepted and actually queried; `172.32.0.1`, `192.169.1.1`, `8.8.8.8`
   and `192.168.1.1.evil.com` are still rejected; `127.0.0.1`, `localhost` and `10.x` are unchanged.

**Merging this PR as-is will not apply.** `git apply --check` fails on `v2.21.1` at `lib/index.js:418` and
`lib/provider.js:324`; both sites were rewritten after you opened the PR (the trust gate moved into
`lib/util/base-url.js`, and settings row resolution moved into `lib/util/namespace.js`). A forced rebase
would duplicate the logic, regress the single-validator refactor, and add a test file that overlaps
`tests/lead-20261107.test.js`. One small note for the record: on DSH 0.2.x the namespace is the profile
entry id (`dsh-websearch`, from `describe()`'s `entry.options.id`), so `ns: "unified-search"` in the new test
only exercises the legacy path; our test covers `dsh-websearch`, the legacy id and the shape fallback.

Both fixes first shipped in `v2.8.9` and are in every release since. We'd therefore like to close this PR
as superseded — no further work is needed on your side. Thanks again for the careful investigation; the
network-level diagnosis made this straightforward to verify.
