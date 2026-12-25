# Operations: publish, deploy, verify, roll back

Scope: `@240xu/dsh-websearch` installed in the DSH profile `web` on this host.
Principles: install plugins only through `dsh plugin` (never `npm install` in the
profile), verify the published tarball byte-for-byte before touching the
profile, and treat a service restart as exceptional.

## 1. Preflight

Run from the release checkout; the first command moves to the repository root
(never reuse an old publish worktree):

```bash
cd "$(git rev-parse --show-toplevel)"
git status --porcelain                 # must be empty
git rev-parse HEAD                     # record this commit; tag the same commit in §5
git describe --tags --exact-match HEAD # v<version> when HEAD is already tagged
node -p "require('./package.json').version"
```

The version must match the README install pins, CHANGELOG heading,
`docs/releases/<version>.md`, and the newer release's AGENTS line. Confirm the
recorded HEAD is the commit you publish and tag, and that the checkout is the
current release tree.

## 2. Local gates

```bash
node --test tests/*.test.js                    # all green, ten consecutive runs before a release
npm run test:coverage                          # thresholds 90/77/82, exit 0
npm run test:offline                           # network-isolated full gate + guard self-test + offline pack check
npm run test:offline:guard                     # guard negative/positive self-test only
npm run test:offline:pack                      # npm pack --offline, tarball allowlist, Node entry imports
bash g5/refresh.sh                             # both patches byte-identical (each label N/N, exit 0)
node --test tests/docs-consistency.test.js     # version/count/table gates
npm run perf:smoke                             # offline local hot-path validation (not a release gate; see PERFORMANCE.md)
```

Run the ten repetitions only for a release, not for every commit.

`test:offline` runs with an isolated temporary `DSH_HOME`/`TMPDIR`, clears proxy
variables, and preloads `scripts/offline-network-guard.mjs` through
`NODE_OPTIONS` so spawned test children inherit it. Loopback hosts (`127.0.0.0/8`,
`::1`, `localhost`, `*.localhost`) and Unix sockets are allowed; every other
`net`/`tls`/`http`/`https`/`fetch`/`WebSocket`/`dns` call is refused with
`ERR_OFFLINE_NETWORK_BLOCKED` before a socket or resolver is touched.
`DSH_OFFLINE_GUARD=0` disables the guard for debugging; blocked API calls are
summarized at the end of the run.

## 3. Package and integrity

```bash
npm pack --pack-destination /tmp               # writes /tmp/240xu-dsh-websearch-<ver>.tgz
stat -c '%s bytes' /tmp/240xu-dsh-websearch-<ver>.tgz
openssl dgst -sha512 -binary /tmp/240xu-dsh-websearch-<ver>.tgz | openssl base64 -A
```

Record size and integrity in `docs/releases/<ver>.md` before publishing. The
tarball must contain `lib/`, `examples/`, `CHANGELOG.md`, both READMEs,
`LICENSE`, `cordis.patch.yml`, and `package.json` — never tests, scripts, g5,
eval, webcheck, or `docs/releases/` (a release note inside the tarball would
change whenever the commit is recorded, breaking the integrity record).

## 4. Publish and CDN wait

```bash
npm publish --registry=https://registry.npmjs.org
```

The registry metadata updates before the tarball is served. Never touch the
profile in that window (a half-install removes the bundle row). Wait until both
are true, then download and compare:

```bash
npm view @240xu/dsh-websearch version --registry=https://registry.npmjs.org
curl -s -x http://172.30.66.1:1091 -o /dev/null -w '%{http_code}\n' \
  https://registry.npmjs.org/@240xu/dsh-websearch/-/dsh-websearch-<ver>.tgz
curl -s -x http://172.30.66.1:1091 -o /tmp/reg-<ver>.tgz \
  https://registry.npmjs.org/@240xu/dsh-websearch/-/dsh-websearch-<ver>.tgz
cmp /tmp/reg-<ver>.tgz /tmp/240xu-dsh-websearch-<ver>.tgz   # must be identical
```

## 5. Git and GitHub

```bash
git push origin HEAD:main HEAD:merge/upstream-288-plus-fixes
git tag -a v<ver> -m "<ver>" <release-record-commit>
git push origin v<ver>
gh release create v<ver> -R 240xu/dsh-websearch --latest \
  --title "@240xu/dsh-websearch <ver>" --notes-file docs/releases/<ver>.md
gh release upload v<ver> /tmp/t<ver>.tgz -R 240xu/dsh-websearch
```

The tag-triggered workflow is a **verifier, not a publisher**: it checks the tag/version, README
pins, CHANGELOG entry, release note, tarball forbidden paths, and that the version already exists
on npm. An unpublished tag fails the workflow; it never ships an ungated tarball.

State-changing plugin routes (settings POST, history clear) answer 503 when the host does not
provide the `connection` admission service; a structural loopback check alone is not authentication.

POST body reads (settings 64 KiB, inspect 8 KiB) have a 10-second read deadline: a stalled
body returns `408`, an oversized body returns `413`, and both drain the remaining stream.
`history/clear` releases an unread body before clearing. Tunneled redirects strip credential
headers on cross-origin hops (`authorization`, `proxy-authorization`, `cookie`, `x-api-key`,
`api-key`, `x-goog-api-key`, `x-auth-token`); same-origin redirects keep them. Reader fallback
text shares `maxResponseBytes` (5 MB default) with direct fetches and reports byte truncation.

## 6. Hot deploy

```bash
dsh plugin --profile web remove @240xu/dsh-websearch
dsh plugin --profile web add @240xu/dsh-websearch@<ver> --registry=https://registry.npmjs.org
```

Verify the dependency, `node_modules` version, and the `dsh.profile.bundles`
row. Server-side code and routes hot-reload in place; the client bundle is only
picked up after a browser refresh. A restart is needed only when the host does
not hot-reload plugin routes or the profile composition changed; a server-side
change requires a restart when a runtime module must be re-created and hot
reload cannot be proven.

## 7. Verify the live deployment

```bash
scripts/verify-live.sh <ver>
```

It checks the service, process, installed version, profile pin, bundle row,
composed config, route auth (`401` without a browser cookie), untrusted-Host
`403`, a single Cordis copy, and that npm `latest` matches. A `[warn]` for
"plugin files are newer than the process" means the process predates the
install; refresh the browser and confirm the card before deciding on a restart.
`config: enableDdg: false` / `config: enableSearxng: false` warnings are
deployment choices, not release failures: compare them with the profile's
actual configuration instead of changing the profile from this runbook.

Manual checks after the script:

- settings card: 16 backend rows and the DeepSeek switch;
- one real `web_search` returns sources and its telemetry has no disabled
  backend;
- `/api/websearch/history` shows the search.

## 8. Rollback

```bash
dsh plugin --profile web remove @240xu/dsh-websearch
dsh plugin --profile web add @240xu/dsh-websearch@<previous> --registry=https://registry.npmjs.org
scripts/verify-live.sh <previous>
```

Rollback is also hot; no restart. Do not hand-apply the legacy G5 patches.

## 9. Known hazards

| Hazard | Handling |
|---|---|
| CDN lag after publish | wait for tarball `200` and byte-compare before `remove` |
| npmmirror / pnpm metadata cache | pass `--registry=https://registry.npmjs.org` to `dsh plugin add` |
| Half-install (bundle row removed) | re-run `remove` + `add` after the tarball is live |
| Browser auth token is single-use | a `401` at loopback is expected; never treat it as a plugin failure |
| Client bundle change | browser refresh; no restart |
| Restart from the agent session | agent runs in `dsh-web`'s cgroup; use a detached `systemd-run` unit, never a direct restart |
| `restore-plugin.sh` on a modern release | refuses by design; modern recovery is a reinstall, the legacy 2.8.x patch cannot apply |
| Auth URLs in rotated logs | tokens rotate; do not export logs without redaction |
| `docs/releases` shipped in the tarball | never add it: the record commit rewrites the note and changes the tarball |
| Reader fallback exceeds the response budget | streamed and cancelled at `maxResponseBytes`; `truncated` is set when bytes or chars are cut |
| Cross-origin redirect carries an API key | known credential headers are stripped on the tunneled path; non-standard custom header names are not auto-detected |
| Custom MCP endpoint resolves to a private address | runtime DNS check refuses loopback/RFC1918/link-local/CGNAT/reserved answers; DNS failure or 1.5s timeout stays fail-open |

## 10. Release checklist

- [ ] version bumped in package.json, both READMEs, CHANGELOG, release note
- [ ] all tests green, ten consecutive runs
- [ ] coverage gate exit 0
- [ ] both compatibility patches byte-identical (confirm with `bash g5/refresh.sh`; each label must report N/N and exit 0)
- [ ] docs gate green (including the backend-count heading)
- [ ] tarball size/integrity recorded and bytes compared after publish
- [ ] GitHub `main`, tag, `Latest` release, asset
- [ ] profile version + bundle row + config
- [ ] `scripts/verify-live.sh` exit 0 (warnings understood)
- [ ] real `web_search` returns sources
- [ ] AGENTS version line updated
