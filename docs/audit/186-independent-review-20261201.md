# 186 — independent review of 2.36.0–2.39.0 and their audits

Reviewer: independent (this review did not edit `lib/`, `tests/`, or `package.json`).
Worktree: `/home/ova/dsh/.artifacts/websearch-research/publish-work/wt-round-8`
Date: 2026-12-01.

## Verdict

The last four releases are not empty: the browser harness really did find the
unreachable reader toggle, the cache fix really is a two-layer no-store fix for the
result cache, and the 2.39 fence tests really do exercise common request shapes. But
the two headline claims — "the gate now proves every Config field is a real control"
and "no product defect surfaced in the five keyed backends" — are false.

Most serious: **the Mojeek backend cannot work against the vendor's API**. It uses the
wrong path, the wrong authentication mechanism, the wrong result-count parameter, and
the wrong date field. The 2.39 fake test does not merely miss this; it asserts the
wrong contract as the expected one. The trust fence also has an untested fail-open
shape (array/non-string `Origin`/`Referer`, and a mounted `admit` returning a bare
status), hidden behind a 100%-line-coverage number. The config gate can be passed by a
new `*Model` field that the card never renders, and its "guard test" would still pass
if the gate regressed to the old `CLIENT.includes()` rule.

Scoped suites run for this review:

```sh
node --test tests/trust-fence.test.js tests/keyed-backends-fakes.test.js \
  tests/config-coverage.test.js tests/cache-window-matrix.test.js
# 31 tests, 31 pass

node --test tests/client-behavior.test.js
# 71 tests, 71 pass

node --test --experimental-test-coverage tests/trust-fence.test.js
# trust.js: 100.00% lines, 98.84% branches, 100.00% funcs
```

The full suite is not hermetic in this environment: a full `node --test tests/*.test.js`
run reached `tests/up-egress-fetch.test.js:30` ("no proxy env -> native fetch
passthrough") and failed with `UND_ERR_SOCKET` through `172.30.66.1:1091`. That is an
environment-sensitive test, not one of the files under review, but it means the
"423/423" number should be quoted with the environment it was measured in.

---

## Findings

### DEFECT-1 (HIGH) — the Mojeek backend is non-functional: wrong endpoint and wrong auth

**Evidence.** `lib/backends/mojeek.js`:

```js
const MOJEEK_ENDPOINT = "https://api.mojeek.com/v1/search";   // :14
...
url.searchParams.set("q", request.query);                     // :38
url.searchParams.set("fmt", "json");                          // :39
url.searchParams.set("count", String(count));                 // :40
...
const headers = {
  "Authorization": "Bearer " + apiKey,                        // :46
```

`lib/index.js:124` has the same wrong default (`https://api.mojeek.com/v1/search`);
`README.md:29` repeats that endpoint, so the documentation does not correct it either.
The vendor quickstart is `https://api.mojeek.com/search?q=...&api_key=YOUR_API_KEY&fmt=json`
([quickstart](https://www.mojeek.com/support/api/search/quickstart.html));
the [request-parameters page](https://www.mojeek.com/support/api/search/request_parameters.html)
lists `api_key` as the credential parameter and `t` as the result-count parameter. It does
not document `Authorization: Bearer` or `count`.

Probes against the live API (proxy needed on this host):

```sh
curl -sS -m 20 -x http://172.30.66.1:1091 \
  'https://api.mojeek.com/v1/search?q=test' -o /dev/null -w '%{http_code}\n'
# 404

curl -sS -m 20 -x http://172.30.66.1:1091 \
  'https://api.mojeek.com/search?q=test&api_key=invalid&fmt=json' -o /dev/null -w '%{http_code}\n'
# 200  ({"response":{"status":"Access Denied: invalid key/password",...}})

curl -sS -m 20 -x http://172.30.66.1:1091 -H 'Authorization: Bearer invalid' \
  'https://api.mojeek.com/search?q=test&fmt=json' -o /dev/null -w '%{http_code}\n'
# 403
```

So the current backend cannot pass either the endpoint or the authentication gate.
`tests/keyed-backends-fakes.test.js` never sees this because `options(url)` replaces
`baseURL` with a local `/search` and the fake server answers every path; its assertion
`call.url.includes("test-key") === false` (line 128) is a security claim about a request
that the vendor rejects anyway.

**Repro.** The two `curl` lines above; or start the backend with a fake key and observe
the 404 from `https://api.mojeek.com/v1/search`.

---

### DEFECT-2 (MEDIUM) — Mojeek's response date and result-count fields are also wrong

**Evidence.** The vendor JSON example uses `results[].date`; the backend reads
`item.last_updated`:

```js
...(item.desc ? { snippet: item.desc.slice(0, 500) } : {}),   // :104
...(item.last_updated ? { publishedAt: item.last_updated } : {}), // :105
```

The test fake uses `last_updated` (test line 122), so it passes. A vendor-shaped record
with `date` yields no `publishedAt`:

```sh
node --input-type=module -e '
import {parseMojeekResult} from "./lib/backends/mojeek.js";
console.log(parseMojeekResult({response:{results:[{url:"https://x",title:"t",desc:"d",date:"2023-05-05"}]}},5));
'
# [ { url: "https://x", title: "t", snippet: "d" } ]   (publishedAt missing)
```

Also `count` is not the vendor parameter (`t` is); the current request is rejected on
auth before this matters, but fixing only the auth would still leave the count and date
wrong. This is part of the same false "documented-shape" claim in audit 185; it is split
out here because fixing Defect-1 alone will not fix it.

---

### DEFECT-3 (MEDIUM) — Tavily never surfaces a published date; the test fake encodes the bug

**Evidence.** Tavily's [response schema](https://docs.tavily.com/documentation/api-reference/endpoint/search.md)
documents `results[].published_date` and requires `include_published_date: true` to
include it. `lib/backends/tavily.js` never sends that request field and reads the wrong
response field:

```js
...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),   // :120
```

The fake payload supplies `publishedAt` (test line 109):

```js
results: [{ url: "https://t.example/1", title: "T", content: "x".repeat(800), publishedAt: "2024-01-02" }],
```

A vendor-shaped payload is silently dropped:

```sh
node --input-type=module -e '
import {parseTavilyResult} from "./lib/backends/tavily.js";
console.log(parseTavilyResult({results:[{url:"https://x",title:"t",content:"c",published_date:"2024-01-02"}]},5));
'
# { sources: [ { url: "https://x", title: "t", snippet: "c" } ] }
```

**Repro.** The parser one-liner above; or inspect any real Tavily response (the code
would need `include_published_date: true` first).

---

### WEAKNESS-1 (HIGH, security) — the fence silently treats non-string / array header values as "no marker"

**Evidence.** `lib/trust.js:143-145`:

```js
for (const header of ['origin', 'referer']) {
  const raw = req.headers[header]
  if (typeof raw !== 'string' || raw.trim() === '') continue
```

A request whose `origin` or `referer` is an array (some frameworks/proxies expose
duplicate headers this way) is skipped, not rejected:

```sh
node --input-type=module -e '
import {structuralRejection} from "./lib/trust.js";
console.log(structuralRejection({headers:{host:"127.0.0.1:3080",origin:["http://evil.example"]}}));
console.log(structuralRejection({headers:{host:"127.0.0.1:3080",referer:["http://evil.example"]}}));
'
# undefined
# undefined
```

Node's own `http` server joins duplicate `Origin` values into the string
`"a, b"` (verified locally), which then fails URL parsing and is rejected. So this is
not currently reachable through Node's `IncomingMessage`; it becomes a real bypass if a
custom `webServer`/proxy adapter passes arrays or an `Origin`-cased object. The audit's
"100% lines" does not cover this branch (98.84% branches); the only uncovered branch is
the write-off branch.

The same file also treats a non-object return from a mounted `admit` as "allow":

```js
const status = admission && typeof admission === 'object' ? admission.rejection : undefined;
if (status === undefined) return undefined;   // :94-95
```

```sh
node --input-type=module -e '
import {rejectionFor} from "./lib/trust.js";
const req={headers:{host:"127.0.0.1:3080",origin:"http://evil.example"}};
console.log(rejectionFor(req,{admit:()=>401}));   // undefined (allow)
console.log(rejectionFor(req,{admit:()=>false})); // undefined
'
```

The real DSH `connection.admit` returns an object, so this is also latent rather than
currently exploitable; but it is a fail-open on a shape the function does not defend
against, and no test covers it.

---

### WEAKNESS-2 (MEDIUM) — `connectionAdmissionView` is dead code, yet the test and audit present it as the live path

**Evidence.** `grep -rn connectionAdmissionView lib tests` finds only the definition in
`lib/trust.js:56` and the test import/use in `tests/trust-fence.test.js:13,102`.
Production `lib/index.js:757-763` is:

```js
const getConnection = () => {
  try { return ctx.get("connection"); } catch { return undefined; }
};
```

It passes the raw service to `rejectionFor`; the exported late-binding view is never
used. The test's "the admission view follows a service published after load" therefore
pins dead code. The production late binding is done by the `getConnection` closure, not
by the view. Audit 185's line "the admission view follows a service published after
load" is technically true of the exported function but misleading about what protects
requests. The test's line 80 ("a mounted Host that admits is authoritative" with
`origin: http://evil.example`) also verifies a policy, not the real host's fence; the
real host's `isTrustedApiRequest` does reject that Origin, but the test uses a fake
`{admit: () => undefined}` that would allow anything.

**Repro.** `grep -rn connectionAdmissionView lib tests`; compare with `lib/index.js:757`.

---

### DEFECT-4 (MEDIUM) — the card locks `breakerEnabled` and `historyEnabled` in `official`, although the provider honors them

**Evidence.** The new selects:

```js
... id: "wsc-breakerEnabled", ..., disabled: officialLocked("breakerEnabled"), ...
... id: "wsc-historyEnabled", ..., disabled: officialLocked("historyEnabled"), ...
```

`lib/index.js:604,609`:

```js
breakerEnabled: config?.breakerEnabled !== false,
...
historyEnabled: config?.historyEnabled !== false,
```

Neither is forced by the `official` tier, and `officialHint` (client dictionary) lists
the official overrides as numResults, rerank, resultTelemetry, resultHeader, multiQuery
and deepCoverage — not breaker/history. So in the default official profile the two
controls are permanently disabled (`officialLocked` is `official && !hasDraft(f)`), but
their values are still honored by the provider. The user can only change them from a
profile or the settings API, not from the card.

**Repro.** Set `intervention: "official"`, open the Advanced section: both selects are
disabled. `resolveOptions({get:()=>undefined},{intervention:"official",breakerEnabled:false,historyEnabled:false})`
returns `false/false`, proving the values are live.

Audit 184/2.38's claim that the four booleans are "carrying the `official` lock the tier
already applied" is only true for `multiQueryEnabled` and `deepCoverage`; it is false for
these two.

---

### DEFECT-5 (MEDIUM) — `deepCoverage` is forced on in `thorough` but the new select neither shows nor enforces that

**Evidence.** `lib/index.js:564`:

```js
deepCoverage: thorough || (!official && config?.deepCoverage === true),
```

The new select (client line 1542) has no `thorough` handling:

```js
... id: "wsc-deepCoverage", value: selVal("deepCoverage", "false"), options: boolOptions,
    disabled: officialLocked("deepCoverage"), ...
```

By contrast, `rerank` is handled correctly at line 1550:
`value: thorough ? "true" : selVal("rerank", "false")`, `disabled: officialLocked("rerank") || thorough`.

With `intervention: "thorough"` and `deepCoverage: false`, `resolveOptions` returns
`deepCoverage: true`, while the card displays "false" and lets the user select "false"
again. Saving that value has no effect, and the card gives no "forced" hint (the
`deepCoverageHint` dictionary key exists but the select's `describedBy` points only at
`wsc-intervention-hint` when `official` is true).

**Repro.** `resolveOptions({get:()=>undefined},{intervention:"thorough",deepCoverage:false}).deepCoverage === true`;
render the Advanced section with `intervention: "thorough"`; the select shows false.

---

### DEFECT-6 (MEDIUM) — two error-path i18n keys are missing from both dictionaries; the audit screenshot itself shows the raw keys

**Evidence.** `lib/client.js:1581,1583` uses:

```js
children: t("customEntryInvalid") + ": " + message
...
children: t("domainsInvalid") + ": " + state.diagnostics.domains
```

Neither key exists in `zh` or `en`. Scan:

```sh
node --input-type=module -e '
import {readFileSync} from "node:fs";
const s=readFileSync("lib/client.js","utf8");
const z=s.slice(s.indexOf("const zh = {"),s.indexOf("\n\t\t};",s.indexOf("const zh = {")));
const e=s.slice(s.indexOf("const en = {"),s.indexOf("\n\t\t};",s.indexOf("const en = {")));
for (const k of ["customEntryInvalid","domainsInvalid","backendPerplexity"]) {
  console.log(k, "zh", z.includes(k+":"), "en", e.includes(k+":"));
}
'
# customEntryInvalid zh false en false
# domainsInvalid     zh false en false
# backendPerplexity  zh true  en false
```

Audit 182's own browser evidence says:

```
diagnostics: customEntryInvalid: … / domainsInvalid: …
```

That is the raw key showing in the rendered card, not a translated message. This is a
real user-visible defect whenever a custom backend or domain filter fails validation.
(`backendPerplexity` is only a NIT because its Chinese value is already the same English
text "Perplexity Search"; the missing key still falls back to `zh`.)

---

### DEFECT-7 (MEDIUM) — `searxngBaseURL` is documented as card-editable, but the card has no such control and the gate marks it profile-only

**Evidence.** README.md:92:

> 在设置面板修改 `searxngBaseURL` 即可切换，常见候选：

`tests/config-coverage.test.js:36`:

```js
// Rotation across several private instances; the card edits searxngBaseURL.
```

But line 46 puts `searxngBaseURL` in `CONFIG_ONLY` as "deployment endpoint override,
profile-only", and the card contains zero occurrences of `searxngBaseURL`:

```sh
grep -c searxngBaseURL lib/client.js   # 0
```

The gate therefore accepts the field as "documented profile-only" while both the README
and the gate's own comment tell the user it is in the card. This is exactly the class of
defect the gate was supposed to eliminate.

**Repro.** grep above; compare README.md:92 and tests/config-coverage.test.js:36/46.

---

### WEAKNESS-3 (HIGH, gate) — the Config gate accepts a new non-operable `*Model` field because the family marker is a bare substring

**Evidence.** `tests/config-coverage.test.js:112-119`:

```js
const family = key.startsWith("enable") ? "enable"
  : key.endsWith("ApiKeyEnv") ? "ApiKeyEnv"
    : key.endsWith("BaseURL") ? "BaseURL" : "Model";
return { family, wired: CLIENT.includes(FAMILY_MARKERS[family]) };
```

and `FAMILY_MARKERS.Model = "model"`. The card contains the substring `model` in the
English hint at client.js:344 ("affects the model"), not in any model control. So a new
Config field `braveModel` (or any `*Model` field) passes without a card control, even
though the card renders no model selector for any backend. I verified this against the
real test with a copy under `/tmp`:

```sh
cp -a lib /tmp/gate-review/lib; cp -a tests /tmp/gate-review/tests
cp package.json /tmp/gate-review/; ln -s "$PWD/node_modules" /tmp/gate-review/node_modules
# insert `braveModel: z.string().default("")` into the copied Config
node --test /tmp/gate-review/tests/config-coverage.test.js
# 5/5 pass, including "every Config field has a control..."
```

The same is true of `enableFake` and `fakeApiKeyEnv` if the backend id is already in the
card registry; `CLIENT.includes("toggleField")` / `"keyEnv"` are global markers, not
per-field evidence. This is not a hypothetical: 2.38 itself added sixteen endpoint/model
overrides to `CONFIG_ONLY`, and the gate's "family" branch exists to avoid checking them.

**Repro.** The `/tmp/gate-review` command above; or
`node --input-type=module -e '...familyOf("braveModel")...'` prints `wired: true`.

---

### WEAKNESS-4 (HIGH, gate) — the "guard test" would not catch the regression it was written for

**Evidence.** `tests/config-coverage.test.js:134-139`:

```js
test("the control check rejects a field that is only mentioned", () => {
  assert.equal(hasControl("readerBaseURL"), true, "a real control must pass");
  assert.equal(hasControl("searxngBaseURLs"), false, "a profile-only field must not pass");
});
```

`searxngBaseURLs` does not appear anywhere in `lib/client.js`, so the old rule
`CLIENT.includes(field)` also returns false for it. If `hasControl` regressed to
`CLIENT.includes`, both assertions would still pass:

```sh
node --input-type=module -e '
import {readFileSync} from "node:fs";
const c=readFileSync("lib/client.js","utf8");
console.log(c.includes("readerBaseURL"), c.includes("searxngBaseURLs"));
'
# true false
```

The first assertion is about a field that always had a control. The second is about a
field absent from the client. Neither exercises a field mentioned only in a `disabled:`
expression — the exact reader-toggle shape. A real guard would use a key present in
`CLIENT` but with no read/write, or would inject a synthetic key into the gate.

This matters because audit 184 says the guard "would have failed" for the old behavior;
it would not. The **main** gate would have caught the original reader-toggle shape
(`readerFallback` is not in `CONFIG_ONLY`, and neither `selVal("readerFallback"` nor
`edit("readerFallback"` existed in v2.37), but that is not what the guard tests, and
`CONFIG_ONLY` can hide a future occurrence.

---

### WEAKNESS-5 (MEDIUM) — `CONFIG_ONLY` is now a 19-field escape hatch; 18 of them are absent from the card

**Evidence.** `CONFIG_ONLY` contains 19 entries: three diagnostics/fan-out fields and
sixteen endpoint/model overrides. Eighteen do not appear in `lib/client.js` at all (only
`enabledBackends` is mentioned, read-only). The gate skips every one before `hasControl`.
The gate's stated purpose ("every Config field has a control") is therefore false by
construction. The 2.38 commit added the sixteen entries in the same change that claimed
the gate was fixed; any future "readerFallback-like" field can be hidden the same way,
and the gate will pass.

**Repro.** List the map and grep the card; the only fields not in `CONFIG_ONLY` that lack
a control are the ones the gate reports. There is no test that a `CONFIG_ONLY` entry is
actually not operable, or that a field with a control is not also listed.

---

### WEAKNESS-6 (MEDIUM) — `cacheTtl: 0` is no-store for the result cache, but history still writes the query; the matrix test hides this path

**Evidence.** The test builds the provider with `history: undefined` (line 47). The
provider's `recordHistory` is independent of `cacheTtl`; with the default
`historyEnabled: true`, a `cacheTtl: 0` search still writes `history.json`. Measured with
the real history store:

```sh
node --input-type=module -e '
import {mkdtempSync,readFileSync} from "node:fs"; import {tmpdir} from "node:os"; import path from "node:path";
import {createUnifiedSearchProvider} from "./lib/provider.js"; import {createSearchCache} from "./lib/cache.js";
import {createHistoryStore} from "./lib/history.js"; import {resolveOptions} from "./lib/index.js";
const dir=mkdtempSync(path.join(tmpdir(),"wsc-hist-"));
const cache=createSearchCache({dir:path.join(dir,"cache"),ttlMs:0,maxEntries:10});
const history=createHistoryStore({dir:path.join(dir,"history")});
let calls=0;
const p=createUnifiedSearchProvider({ctx:{},cache,history,backends:{b:{id:"b",available:()=>true,async search(){calls++;return {sources:[{url:"https://b.example/1",title:"b"}]}}}},resolveOptions:()=>({...resolveOptions({get:()=>undefined},{}),enabledBackends:["b"],backends:{b:{}},filters:{},safeSearch:true,dedupStrategy:"url",concurrency:1,backendTimeoutMs:1000,language:"",recency:"any",cacheEnabled:true,breakerEnabled:false,historyEnabled:true,cacheTtlS:0,timeSensitiveCacheTtlS:300})});
await p.search({query:"rust ownership rules",maxResults:3},new AbortController().signal);
await p.search({query:"rust ownership rules",maxResults:3},new AbortController().signal);
await new Promise(r=>setTimeout(r,50));
console.log(calls, readFileSync(path.join(dir,"history","history.json"),"utf8").match(/rust ownership/g).length);
'
# 2 2
```

So the result cache is correctly no-store (no `cache/` directory, two backend calls),
but the search query is persisted twice. Audit 183's "no reads, no writes, for every
query" is true only of the cache object; if it is meant as a privacy/freshness claim it
is too broad. The test should either wire a history store and assert its behavior, or
say "result cache" explicitly.

---

### WEAKNESS-7 (MEDIUM) — the keyed fake tests pin the implementation in several places; they do not test the vendor contract they claim

The useful parts: Brave `X-Subscription-Token` + `web.results`; Serper `X-API-KEY` +
`organic`/`news`; Tavily `answer`→`content`; Perplexity URL scheme filtering; 429/402/403
mapping; missing credential before dial; no credential in `recordRequest`. Those are real.

The tautologies/gaps:

| Test assertion | Why it is not a vendor check |
|---|---|
| Mojeek `call.headers.authorization === "Bearer test-key"` (line 127) | Vendor documents `api_key`; the test pins the backend's wrong choice. |
| Mojeek `publishedAt === "2023-05-05"` from fake `last_updated` (lines 122,129) | Vendor JSON uses `date`; the fake is shaped to the code. |
| Mojeek "no key in the URL" (line 128) | The vendor requires the key in the URL; the assertion celebrates the broken auth path. |
| Tavily fake `publishedAt: "2024-01-02"` (line 109) | Vendor uses `published_date`; the fake is shaped to the code (and the test never asserts it, so the bug is invisible). |
| `fakeApi` serves every path (lines 33-51) | No test asserts the default endpoint path. A backend could request `/v1/search` (Mojeek does) and the fake returns 200. |
| Perplexity `typeof body.max_results === "number"` (line 136) | Accepts 0, 999, NaN; does not pin the documented 1–20 / clamp. |
| Brave test asserts `q` but not `count` (line 76) | The 20-result clamp and lower bound are unasserted. |
| `assert.equal(result.sources[0].snippet.length, 500)` | This is the product's chosen bound, not a vendor field; it is fine as a regression pin but not evidence of API shape. |

**Repro.** `node --test tests/keyed-backends-fakes.test.js` passes; change
`MOJEEK_ENDPOINT` to any 404 path or the auth to any wrong header and the test still
passes because the fake URL is the endpoint.

---

### WEAKNESS-8 (MEDIUM) — titles are unbounded in four backends; Brave snippets are unbounded

**Evidence.**

```js
// brave.js:101-102
...(item.title ? { title: item.title } : {}),
...(item.description ? { snippet: item.description } : {}),

// serper.js:103,115; tavily.js:118; mojeek.js:103
...(item.title ? { title: item.title } : {}),
```

Only Tavily's snippet is asserted to be bounded (test line 117); Perplexity bounds both
title (300) and snippet (800). A 5,000-character title from a vendor reaches the model
unchanged:

```sh
node --input-type=module -e '
import {parseBraveResult} from "./lib/backends/brave.js";
const r=parseBraveResult({web:{results:[{url:"https://x",title:"T".repeat(5000),description:"D".repeat(5000)}]}},5)[0];
console.log(r.title.length, r.snippet.length);
'
# 5000 5000
```

This is a hardening gap rather than a broken request, but it is exactly the kind of
untrusted vendor text the seam should bound.

---

### WEAKNESS-9 (LOW, audit) — audit 184's "54 controls, 0 missing id/name" browser claim is not supported by any artifact or command

**Evidence.** The browser harness added in 2.36 (`webcheck/`) has no reference to the new
IDs:

```sh
grep -n "breakerEnabled\|historyEnabled\|multiQueryEnabled\|deepCoverage\|readerFallback" webcheck/harness.js
# no output
```

`docs/audit/182-card-browser.png` is the 2.36 screenshot; there is no 2.38 screenshot or
automated DOM count. The static IDs are unique (`grep -o 'id: "wsc-[^"]*"'` shows 14
distinct select IDs), and I have no reason to doubt 54 controls, but the audit's evidence
is not in the repo. The same applies to "0 missing id/name" for the new selects: it is
plausible from the source, not demonstrated by a runnable check.

---

### NIT-1 — `isLoopbackHost("::1")` is false, and audit 185's "three loopback names" is wrong

`LOOPBACK_NAMES` includes `'::1'` (trust.js:23), but `authorityOf("::1")` builds
`http://::1`, which WHATWG URL rejects because IPv6 must be bracketed:

```sh
node --input-type=module -e 'import {isLoopbackHost} from "./lib/trust.js"; console.log(isLoopbackHost("::1"), isLoopbackHost("[::1]"));'
# false true
```

The test only covers `[::1]`. A profile value of bare `::1` is refused. This is
fail-closed, not a security hole, but the audit sentence "accepts the three loopback
names" is not true of the bare spelling.

### NIT-2 — `backendPerplexity` is missing from the English dictionary

`en` has no `backendPerplexity` (zh does); the value is identical ("Perplexity Search"),
so the fallback is harmless today, but it violates the "both dictionaries" rule.

### NIT-3 — the Tavily test title says "with Bearer auth and api_key", but the code sends only Bearer

`tests/keyed-backends-fakes.test.js:102`; `lib/backends/tavily.js` has no `api_key` field
in the body. The test does not assert one, so the title is just wrong. (Vendor docs allow
either, so this is not a product defect.)

### NIT-4 — dead hints and a stale comment after `ADVANCED_FLAGS` was deleted

`lib/client.js:45-49` still describes `ADVANCED_FLAGS` and `forcedOff` after the array was
removed in 2.38. The new selects do not use `multiQueryHint` or `deepCoverageHint`, so
those dictionary entries are dead. The official select's `describedBy` is the generic
intervention hint.

### NIT-5 — no lower-bound clamp in four backends, but the provider already clamps

`brave.js:36`, `serper.js:36`, `tavily.js:36`, `mojeek.js:35` use
`Math.min(request.maxResults ?? 8, 20)`; a direct caller with `maxResults: 0` or `-1`
would send an invalid count. `lib/provider.js:357` clamps to at least 1, so the user path
is safe. A defensive `Math.max(1, ...)` would make the backend contract self-contained.

### NIT-6 — duplicate `id` property in the optional-key input object

`lib/client.js:1603-1604` has the same `id: "wsc-key-" + b.keyEnv` property twice in one
object literal (the second wins, same value). No runtime effect; cleanup only.

### NIT-7 — the cache test's clock alignment is legitimate, but it never tests the late-bucket case

I did not find a staleness hole. The cache key uses `Math.floor(now / window)` and the
entry TTL uses the write timestamp; the alignment to the bucket boundary makes the test
deterministic. The only untested case is an entry written near the end of a bucket: it
lives for less than a full window (shorter freshness, not longer). The test's alignment
hides that boundary behavior, but not a stale replay. A future regression in the
`freshnessBucketFor` arithmetic would still be caught by `tests/time-freshness.test.js`.

### NIT-8 — test coverage for default ports, uppercase Host, trailing dot, and `::ffff` is absent

Manual probes show:

```sh
structuralRejection({headers:{host:"LOCALHOST:3080"}})        # undefined (allowed)
structuralRejection({headers:{host:"127.0.0.1",origin:"http://127.0.0.1:80"}}) # undefined (allowed)
structuralRejection({headers:{host:"localhost.:3080"}})       # 403
structuralRejection({headers:{host:"[::ffff:127.0.0.1]"}})    # 403
```

So the behavior is sensible (uppercase normalized, default port normalized, trailing-dot
name and IPv4-mapped IPv6 fail closed); the 2.39 test simply does not pin any of it. This
is a coverage gap, not a finding of a bypass.

---

## What the last four releases genuinely achieved

- **2.36.0 (audit 182):** the browser harness found a real, user-visible defect that
  element-tree tests could not: the reader fallback toggle was in a dead `ADVANCED_FLAGS`
  list, and 42 of 49 controls lacked `id`/`name`. The fixes (`#wsc-readerFallback`,
  `SelectField` ids, credential input names, keyed diagnostics) are real. The browser
  evidence is the strongest audit artifact in this set.
- **2.37.0 (audit 183):** `cacheTtl: 0` really did write result files before the fix, and
  the two-layer fix (provider bypass + `cache.set()` early return) is correct for the
  result cache. The matrix test uses the real disk cache, which is the right choice; the
  five invariants are meaningful and pass.
- **2.38.0 (audit 184):** the `hasControl()` helper was genuinely dead and is now wired;
  the four Advanced booleans are now rendered; the dead `ADVANCED_FLAGS` array is gone.
  This is real progress, but the four selects were added with two wrong `official` locks
  and one missing `thorough` treatment, and the gate was widened with a 16-field
  `CONFIG_ONLY` map at the same time.
- **2.39.0 (audit 185):** the fence test is not a pure restatement: it pins DNS
  rebinding, cross-site, Origin/Referer authority, the desktop relay exception, the 503
  failure mode, the legacy `requestRejection` spelling, and diagnostic field stability.
  The keyed tests do exercise the full `search()` path and catch 429/402/403 mapping,
  missing credentials, and credential leakage into `recordRequest`. Coverage of
  `lib/trust.js` is genuinely 100% lines / 98.84% branches.

The scoped suites are green: 31/31 for the four reviewed files, 71/71 for the card
behavior suite.

---

## Tautologies and unenforced claims

1. **Mojeek fake contract (2.39).** The fake endpoint is `.../search`, the auth is
   `Bearer`, the response field is `last_updated`, and the test asserts all three. The
   vendor uses `/search`, `api_key`, and `date`; the backend is therefore pinned to a
   contract the vendor does not offer.
2. **Tavily fake `publishedAt` (2.39).** The payload is shaped to the code, not to the
   vendor's `published_date`; the test never asserts the date, so the field mismatch is
   invisible.
3. **`fakeApi` accepts every path.** All endpoint-path mistakes are unobservable; the
   test's `call.url` assertions only cover query strings and the baseURL it was handed.
4. **Perplexity `typeof max_results`.** It does not pin 1–20 or the upper clamp.
5. **`hasControl` is substring matching, and the guard is vacuous.** `braveModel` passes
   the family rule because `"model"` appears in a hint; `hasControl("searxngBaseURLs")`
   is false under the old rule too.
6. **`connectionAdmissionView` is dead code.** The test's "late-bound view" assertion
   does not describe the production path (`ctx.get("connection")` in a closure).
7. **Audit 185's "No product defect surfaced".** False: Mojeek is broken in four ways,
   and Tavily loses its published date. The tests could not see either because the fakes
   encode the implementation.
8. **Audit 184's "the four booleans carry the official lock the tier already applied".**
   False for `breakerEnabled` and `historyEnabled`; the provider honors both in official.
9. **Audit 184's "54 controls, 0 missing id/name" browser evidence.** No harness change,
   command, or screenshot for 2.38; the 2.36 screenshot predates the four selects.
10. **Audit 185's "isLoopbackHost accepts the three loopback names".** Bare `::1` is
    rejected; only the bracketed form works.

---

## Recommended next actions

1. **Fix Mojeek before any further "wire shape" claim.** Use
   `https://api.mojeek.com/search`, `api_key` as the vendor requires (and redact it from
   history/telemetry/logs; the `recordRequest` body should not contain it), `t` for the
   result count, and `date` for `publishedAt`. Add a fake test whose server returns 404
   for any path except `/search`, and assert the exact query parameters and a
   vendor-shaped JSON body.
2. **Fix Tavily dates.** Send `include_published_date: true` and read
   `results[].published_date`; update the fake payload to the vendor field and assert it.
3. **Fix the card tier logic.** Remove `officialLocked` from `breakerEnabled` and
   `historyEnabled` (or add them to the official-forced list and the official hint).
   Mirror the `rerank` treatment for `deepCoverage` under `thorough`
   (`thorough ? "true" : ...`, `disabled: ... || thorough`). Add a card test for both
   tiers.
4. **Fix the i18n gaps.** Add `customEntryInvalid` and `domainsInvalid` to both
   dictionaries, and `backendPerplexity` to `en`; add a test that every `t("literal")`
   key exists in both maps.
5. **Make the fence fail closed on shapes it does not understand.** Reject (don't skip)
   non-string `Origin`/`Referer`; treat a non-object `admit` return as 503/401 rather
   than allow; add array/duplicate-header, default-port, uppercase Host, trailing-dot,
   and `::ffff` cases. Either wire `connectionAdmissionView` or delete it and remove the
   test/audit claim.
6. **Make the config gate able to fail.** Strip comments before matching; require the
   read and the `card.edit` write to be in the same control; do not accept a family
   marker that is a generic substring (`model`, `keyEnv`, `baseURL`); add a synthetic
   field test to the test file itself. Audit every `CONFIG_ONLY` entry against the card
   and remove `searxngBaseURL` from it or restore the control and README claim.
7. **Decide what `cacheTtl: 0` promises about history.** If no-store includes history,
   gate `recordHistory` on the cache TTL as well; if it does not, say "result cache" in
   the release notes and test the history path explicitly.
8. **Bound untrusted text uniformly.** Apply a title bound (e.g. 300) and a snippet bound
   to every backend, and assert it in the fake tests.
9. **Correct the audit record.** 184 and 185 should be amended: the six fields are not
   all tier-locked, the guard test does not guard the old rule, the Mojeek test pins a
   non-vendor contract, and the Tavily field is wrong. Add a runnable command or artifact
   for the 54-control browser claim.
10. **Keep the suite hermetic.** The full-suite run should not depend on a real outbound
    fetch or the host proxy; make `up-egress-fetch` use a local stub for the native-fetch
    passthrough case, or skip it with an explicit environment reason.
