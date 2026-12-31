<p align="center">
  <img src="assets/brand/banner-en.webp" alt="Unified Search for DeepSeek Harness" width="100%">
</p>

<p align="center">
  <img src="icon.png" width="72" height="72" alt="Unified Search whale-girl mascot icon">
</p>

# @240xu/dsh-websearch

[English](README.md) · [简体中文](README.zh-CN.md)

[![npm version](https://img.shields.io/npm/v/@240xu/dsh-websearch.svg)](https://www.npmjs.com/package/@240xu/dsh-websearch)
[![license](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

A unified web search **and** fetch provider for [DeepSeek Harness](https://github.com/deepseek-ai/dsh) — one plugin id,
`unified`, that fans out to sixteen backends concurrently, merges and de-duplicates the results, and stays usable when
some backends are unreachable. It registers two independent providers on `ctx.web`:

| seam | provider id | what it does |
|---|---|---|
| `searchProvider` | `unified` | `web_search` fans out to every enabled backend, merges, de-dups, optionally reranks |
| `fetchProvider` | `unified-fetch` | `web_fetch` runs through the plugin's egress transport (proxy / TLS forwarder) |

The two are independent: fetch never imports a search backend, so a search-only backend is always fine. A backend
joins fetch only by declaring a fetch tool (see [custom backends](#custom-mcp-backends-custombackends)).

**Languages.** This README is maintained in English (`README.md`) and Simplified Chinese (`README.zh-CN.md`).
Each translation is a standalone document that must carry the same facts; `tests/docs-consistency.test.js` checks
both files for the same version pin, the same backend count, and a resolvable language switcher.
To add a language, copy `README.md` to `README.<bcp47-tag>.md` and add one link to every switcher line.

| Unified web search | Egress-aware web fetch |
| :---: | :---: |
| ![Unified web search mascot holding a magnifying glass](assets/brand/search-feature.webp) | ![Egress-aware fetch mascot catching webpage cards](assets/brand/fetch-feature.webp) |
| **`web_search`** fans out to sixteen backends, merges and de-duplicates results, then optionally reranks. | **`web_fetch`** runs through the plugin's egress transport; any backend joins by declaring a fetch tool. |

## Backends

| id | key | endpoint | how it returns | notes |
|---|---|---|---|---|
| `exa` | optional `EXA_API_KEY` | `https://mcp.exa.ai/mcp` | streamable-http MCP, tool `web_search_exa { query, numResults, objective? }`; the snippet uses the first useful paragraph or bullet in `Highlights:`, falling back to `Text:` (up to 800 characters) | same origin as opencode; the anonymous tier is rate-limited per egress IP, and a key moves the limit to your account |
| `parallel` | none | `https://search.parallel.ai/mcp` | streamable-http MCP, tool `web_search { objective, search_queries[], session_id?, model_name? }` returning structured results | keyless; needs `objective` |
| `ddg` | none | `https://html.duckduckgo.com/html/` | HTML scrape, decode `uddg=` redirect param for the real URL + `result__snippet` | public, no tracking; bot-walled from most egresses in 2026 |
| `searxng` | none/optional | `https://searx.be/search` (default) | REST JSON `/search?q=`, public instances unlimited | meta-search; public instances now bot-walled, self-host for JSON |
| `brave` | `BRAVE_API_KEY` | `https://api.search.brave.com/res/v1/web/search` | REST JSON, independent index, 2000/mo free | high quality, independent index |
| `tavily` | `TAVILY_API_KEY` | `https://api.tavily.com/search` | REST JSON, AI-focused, `answer` + `results[]`, deep search | built for agents |
| `serper` | `SERPER_API_KEY` | `https://google.serper.dev/search` | REST JSON, scrapes Google `organic[]`, 2500/mo free | strongest recall, Google-backed |
| `mojeek` | `MOJEEK_API_KEY` | `https://api.mojeek.com/search` | REST JSON, independent index, 1000/day free; the key rides in the `api_key` query parameter (Mojeek documents no Authorization header) | no tracking, English-heavy; the request log records the endpoint, never the query |
| `deepseek` | `DEEPSEEK_API_KEY` | `https://api.deepseek.com/anthropic/v1/messages` | Anthropic Messages API + native `web_search_20250305` server tool, model `deepseek-v4-flash` | official vendor search |
| `anthropic` | `ANTHROPIC_API_KEY` | `https://api.anthropic.com/v1/messages` | Anthropic Messages + `web_search_20250305`, model `claude-sonnet-4-6` | Claude Citations |
| `openai` | `OPENAI_API_KEY` | `https://api.openai.com/v1/responses` | Responses API native `web_search` tool, parse `url_citation` annotations | Codex-style grounding |
| `ark` | `ARK_API_KEY` | `https://ark.cn-beijing.volces.com/api/v3/responses` | same as above: Responses API native `web_search` (Volcengine Ark) | needs an inference endpoint id (`ep-...`) |
| `firecrawl` | none/optional | `https://mcp.firecrawl.dev/v2/mcp` | streamable-http MCP, hosted keyless tier (metered), optional key raises limits | keyless daily quota; opt-in |
| `tinyfish` | none/optional | `https://agent.tinyfish.ai/mcp` | streamable-http MCP, keyless 30/min · 50/day, optional key raises limits | keyless; opt-in |
| `perplexity` | `PERPLEXITY_API_KEY` | `https://api.perplexity.ai/search` | REST JSON `results[] {title,url,snippet,date,last_updated}`, ranked pages (no generated answer) | keyed |
| `deepseekApi` | account sign-in or `DEEPSEEK_API_KEY` | `https://api.deepseek.com/v1/tools` | REST JSON `POST /search {query,count}` → `results[]{url,title,snippet,summary,date}` | DeepSeek's own direct Search API; one request, no model turn, billed per call |

**Keyless backends (Exa / Parallel / DDG / SearXNG) are exercised live on every recording run**; the keyed ones are
implemented against their documented responses and covered by vendor-contract fakes. The per-backend availability
actually observed from this host is measured in [Choosing backends](#choosing-backends-that-work-from-your-egress) —
"keyless" means no credential is required, not that every egress can reach it.

## Install

### Recommended: DSH's own `dsh plugin` (not npm)

```bash
dsh plugin --profile web add @240xu/dsh-websearch@2.47.1   # pick your version / profile
# normally no restart: the running host hot-reloads plugin routes; refresh the browser for the new client bundle.
# restart only if the host does not hot-reload plugin routes or the profile composition changed.
```

**Confirm the version really exists on npm first** — right after a publish the CDN and the mirror lag behind:

```bash
npm view @240xu/dsh-websearch version --registry=https://registry.npmjs.org
```

`dsh plugin` reads the source your profile configures (usually npmmirror). If it reports "the latest release is still
the previous version" while the official registry already has the new one, the mirror has not synced yet; in order:

1. trigger a mirror sync
   (`curl -X PUT https://registry.npmmirror.com/-/package/@240xu/dsh-websearch/syncs -d '{}'`),
2. drop the pnpm metadata cache (`~/.cache/pnpm/v12/metadata/<registry>/@240xu/dsh-websearch.jsonl`),
3. switch source explicitly — `--registry` must come **after** the package name, where pnpm forwards it:

```bash
dsh plugin --profile web add @240xu/dsh-websearch@2.47.1 --registry=https://registry.npmjs.org
```

`dsh plugin` is DSH's official install entry point. It calls pnpm internally, but adds what neither npm nor a bare
`pnpm add` provides:

| capability | what it does |
|---|---|
| compatibility pre-check | reads `engines.dsh` before downloading and refuses without touching the profile |
| bundle auto-selection | appends the package to the profile's `dsh.profile.bundles`, without which the plugin's `dsh.bundle.patch` never applies |
| rollback on failure | restores `package.json` + `pnpm-lock.yaml` |
| file lock | two concurrent installs cannot corrupt the profile |

This package declares `dsh.bundle.patch = ./cordis.patch.yml`, so **installing it already takes over both seams** with
no hand-written profile config:

| seam | chosen value | effect |
|---|---|---|
| search `searchProvider` | `unified` | the built-in `web_search` runs through this plugin's aggregating provider |
| fetch `fetchProvider` | `unified-fetch` | the built-in `web_fetch` runs through this plugin's egress transport |

Both appear in the provider dropdown under "Settings → Plugins → Web Search & Fetch", titled
`dsh-websearch` / `dsh-websearch · fetch`.

**Why not `npm install` for a DSH plugin** (measured, not a style preference):

1. `dsh plugin` only knows pnpm — remove pnpm and it fails with `ENOENT: pnpm add`; it does **not** fall back to npm,
   so installing with npm bypasses all of DSH's install logic;
2. npm auto-installs peer dependencies, which puts several copies of `@deepseek-ai/*` into the profile → **two Cordis
   instances** (different `Context` classes), and everything the plugin registers lands in its own container where the
   host cannot see it;
3. npm ignores `pnpm-workspace.yaml`, so `nodeLinker: hoisted`, `autoInstallPeers: false` and `patchedDependencies`
   all stop applying (patches **silently evaporate**);
4. npm never writes `dsh.profile.bundles`, so the plugin installs but never loads; and a later `add` of the same
   package does not add it either — you must `remove` then `add`.

**Upgrade** (`install` and a repeated `add` do not put the plugin back into bundles; remove → add is required):

```bash
dsh plugin --profile web remove @240xu/dsh-websearch
dsh plugin --profile web add @240xu/dsh-websearch@<new version>
# refresh the browser for the new client bundle; restart only if the host does not hot-reload plugins
# or the profile composition changed
```

**Verify**:

```bash
# 1. is the installed version the one you asked for
node -p "require(process.env.HOME+'/.dsh/profiles/web/node_modules/@240xu/dsh-websearch/package.json').version"
# 2. is it in the bundle list (without this it never loads)
node -e "console.log(require(process.env.HOME+'/.dsh/profiles/web/package.json').dsh.profile.bundles)"   # contains @240xu/dsh-websearch
# 3. no second Cordis (a copy means different `Context` classes, so registrations land elsewhere)
ls -d ~/.dsh/profiles/web/node_modules/cordis \
      ~/.dsh/profiles/web/node_modules/@deepseek-ai/cordis 2>/dev/null | wc -l   # expect 0
# 4. the composed tree has this plugin's layer
dsh --profile web --dump-config | grep '^# == @240xu/dsh-websearch'
```

Step 3 checks only `cordis` itself, because **that** is what breaks: a second copy means two `Context` classes, and
whatever the plugin registers lands in the other container. Third-party plugins (this machine's `dsh-subagent-*`)
declare `@deepseek-ai/{cosmokit,schemastery,dsh-brand,dsh-sdk-protocol,dsh-tool-subagent}` as hard dependencies, so
same-named copies of those are unavoidable and harmless — they are **not** evidence of npm pollution:

```bash
ls -d ~/.dsh/profiles/web/node_modules/@deepseek-ai/* 2>/dev/null | xargs -n1 basename
# here: cosmokit dsh-brand dsh-sdk-protocol dsh-subagent-claude-code dsh-subagent-codex dsh-tool-subagent schemastery
```

Do not count with `ls ~/.dsh/profiles/web/node_modules/@deepseek-ai/*` — it lists each **directory's contents**
(68 here), not the number of packages (7).

### Manual: only when `dsh plugin` is unavailable (offline / CI / embedded)

Write the package into the profile's `dependencies` and run `pnpm install`, then confirm for yourself that it appears in
`dsh.profile.bundles` — otherwise the plugin code never loads. pnpm expects local paths written as `link:/abs/path`;
an npm-style `file:<relative path>` fails with `ERR_PNPM_LINKED_PKG_DIR_NOT_FOUND` (an offline mirror may use
`file:` with a `*.tgz`).

### Switching back to the official fetcher, or to the DeepSeek Fetch API

Override the `web` row in a later patch layer of the profile (a loader patch **replaces the whole `config` object**,
so `searchProvider` must be restated):

```yaml
- id: web
  name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: unified
    fetchProvider: http          # or deepseek-fetch-api
```

> **`fetchProvider` must always be written.** Writing only `searchProvider` erases the base bundle's `fetchProvider`,
> and with several fetch providers available `web_fetch` fails with `WEB_PROVIDER_AMBIGUOUS`. On a **host without the
> fetch seam** (older DSH lines) delete the `fetchProvider` line instead — an unknown config key fails the load rather
> than being skipped silently.

## Fetch transport

The built-in `web_fetch` tool runs through this plugin's `unified-fetch` provider by default (the bundle patch pins
`fetchProvider: unified-fetch`); pick another provider and none of this applies. Compared with the official `http`
provider it adds one thing: **egress routing**, because the best path out of the same egress differs per host.

**Routing precedence** (the real order in `lib/util/egress-fetch.js`, first match wins):

| # | condition | result |
|---|---|---|
| 1 | the target matches `NO_PROXY` | direct (explicit exclusion wins) |
| 2 | the target matches an entry in `DSH_EGRESS_HOST_PROXY` | that entry's proxy |
| 3 | `HTTPS_PROXY` / `HTTP_PROXY` is set (chosen by scheme) | that proxy |
| 4 | `DSH_EGRESS_FORWARDER` is set and probes healthy | the optional TLS sidecar (a failed probe falls back to 3) |
| 5 | none of the above | direct |

| variable | purpose | example |
|---|---|---|
| `DSH_EGRESS_HOST_PROXY` | **per-host routing**: `host=proxyURL`, comma-separated; a bare name matches the host and its subdomains | `githubusercontent.com=http://proxy:1091` |
| `NO_PROXY` | hosts that never use a proxy (comma-separated, `*`, leading-dot suffixes, optional port) | `127.0.0.1,localhost` |
| `HTTPS_PROXY` / `HTTP_PROXY` | global proxy (used when no per-host entry matches) | `http://172.30.66.1:1091` |
| `DSH_EGRESS_FORWARDER` | optional TLS sidecar base URL; skipped when its port probe fails | — |

**Why per-host routing instead of a global proxy** (measured on this machine, 2026-12-01):

| target | direct | via proxy |
|---|---|---|
| `github.com/` | 200 (2–10 s) | 200 (22 s) |
| `api.github.com` | 200 (0.6 s) | — |
| `raw.githubusercontent.com` | **TLS handshake stalls** (TCP reaches the correct Fastly IP, the handshake never completes) | **200 (3.9 s)** |
| `gist.github.com` | **DNS poisoned to 159.24.3.173**, 20 s timeout | 302 (5 s) |

A global proxy slows every "direct is faster" host by an order of magnitude; the per-host table sends only the hosts
that are actually blocked. The trade-off and the full measurements are in
[audit 188](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/188-github-fetch-egress-20261201.md).

**Why deployment-level environment variables rather than a settings field**: a card that can point at an arbitrary
proxy hands the settings surface an egress back door, which is the same principle that keeps endpoint overrides in the
profile (see the profile-only table below).

## Settings

The plugin registers a settings section through the `settings.section` slot (Settings → "Web Search" in the left
rail, a top-level section). Current hosts key the plugin's settings row by the profile entry id `dsh-websearch`;
`unified-search` is the legacy namespace/plugin name retained for older hosts, and the HTTP routes stay under
`/api/unified-search/*`. **The panel edits 28 fields**; the other **48** split into two groups: 28 are driven by the
panel's per-backend matrix (toggle / credential ref / endpoint / model family) and 20 are profile-only (table at the
end of this section). The tables below are the full reference for all 76 Config fields; every one carries a
schema `description` (exposed as `meta.description`).

### Core

| field | default | meaning |
|---|---|---|
| `intervention` | balanced | **tier (result shaping + research guidance)**: `official` / `balanced` / `thorough` (see the next table) |
| `researchGuidance` | true | **research strategy prompt (follows the tier)**: `official` injects nothing; `balanced` injects standard guidance; `thorough` injects coverage-first guidance (proactive evidence checks, shared call budget, complete-brief delegation) and points at the bundled `websearch-deep-research` skill. Off means no tier injects anything |
| `numResults` | 10 | results per search (1–100; Exa/Firecrawl reach 100, Brave/Tavily/Serper/Mojeek cap at 20 per call; the `official` tier follows the host's bound) |
| `concurrency` | 6 | simultaneous backends (1–10) |
| `backendTimeoutMs` | 24000 | per-backend timeout in ms, also the budget for the whole search (multi-query variants share it; must be below the host's `searchTimeoutMs`) |
| `recency` | any | time filter: day / week / month / year (mapped to each backend's native parameter) |
| `language` | empty | SearXNG, Brave and Serper support language tags such as `en` or `zh-CN`. Request filters override this setting. When unset, SearXNG uses `zh` for Han text without kana or Hangul, otherwise `en`. |
| `safeSearch` | true | safe search (SearXNG/Brave support it) |
| `includeDomains` | empty | restricts only the OpenAI/Anthropic/Ark native backends (max 20; other backends cannot express it, so merged results may still come from other domains) |
| `excludeDomains` | empty | excludes these domains (max 20; all three send one list, and include wins) |
| `dedupStrategy` | url | `url` ignores ordinary anchors and tracking parameters but preserves `#/` and `#!/` routes. `url+title` also merges syndicated stories (title Jaccard ≥ 0.9), keeping distinct routes and version markers separate. |
| `rerank` | false | reorder by query-term relevance (deterministic; IDF-weighted with stop-word suppression, ties keep merge order; forced off in `official`, forced on in `thorough` where it feeds the coverage-aware ranking) |
| `resultTelemetry` | true | append one line of backend health telemetry to the results (forced off in `official`) |
| `resultHeader` | true | show source statistics in the results header (forced off in `official`) |
| `tavilySearchDepth` | basic | Tavily search depth (basic / advanced; advanced costs 2 credits per call) |

Time and language filters are mapped per backend capability — Brave `freshness/country/search_lang`, Tavily
`time_range`, Serper `tbs/hl/gl` (Google date syntax), SearXNG `time_range/language`, DDG `df`; a backend that cannot
express a dimension ignores it. Internal timeouts fail with their real reason (`backend <id> timed out after Nms`)
and are never silently downgraded to a cancellation.

**Tiers (`intervention`, default `balanced`)**: the plugin's single dial; higher means more intervention. On the
provider side it decides how much shaping happens to the **results** beyond the official `web_search` contract (the
provider only receives queries the model already wrote, so this half cannot change model behaviour); on the model side
`researchGuidance` injects guidance that matches the tier. Together they are the whole tier. Candidate widening
(`ceil(1.5 × K)` per backend when coverage is on) and the model's gap-driven follow-up searches are separate levers:
the provider shapes only the candidates from the model's current query. Coverage ranking itself sends no requests;
explicit multi-query, pagination and similar paths can cause multiple backend requests, while model-triggered
follow-up searches are visible tool calls. Different host queries are handled separately; cross-call coverage
belongs to the model.

| tier | queries | multi-query | deep coverage | rerank | header/telemetry | count | model guidance |
|---|---|---|---|---|---|---|---|
| `official` | untouched (no rewriting) | off | off | off | off | follows the host's `maxResults` | none |
| `balanced` | strips explicit spoken prefixes only | own switch, default off | own switch, default off | own switch, default off | own switch, default on | `min(host, numResults)` | standard guidance |
| `thorough` | same as balanced | own switch, default off; opt-in variants only here preserve shared conditions | **on** (`ceil(1.5 × K)`) | **on** (coverage-aware) | own switch, default on | `min(host, numResults)` | coverage-first proactive playbook |

Rationale: DSH's `web_search` has the **model** write 1–10 queries, and `dsh-tool-web` owns concurrency, round-robin
merging and result formatting, so `content` is the provider's answer rather than an instruction. The official DeepSeek
provider forwards queries untouched and writes no `content`, which is why the `official` tier does only what a
provider should (fan-out and de-duplication); internal multi-query stays an explicit switch so a single call is never
silently amplified to 3×N behind the model's back. In `thorough` the default call still runs one input query:
internal multi-query stays off unless explicitly enabled, and then the original query is kept while at most two
variants preserve shared conditions and versions; quoted phrases, `site:`, exclusions, ambiguous phrases and
ambiguous multi-word entities stay on the original query only, falling back to the original query when a split is
unsafe. Other tiers keep their existing split heuristic.

**Research guidance (`researchGuidance`, default on, follows the tier)**: injects a strategy section through the
official `ctx.systemPrompt.section` API (ordered after the `web_search` tool guidance). `official` injects nothing;
`balanced` keeps the standard loop (1–3 queries for a single fact, up to 10 for comparisons, at most two follow-up
rounds, queries under 6 words without repetition, primary sources first, `web_fetch` full text, complex work routed
to `websearch-deep-research`). `thorough` injects coverage-first guidance: even when the user did not say "search",
verify changing public facts, external versions/APIs/compatibility, product selection, upstream outages,
authoritative basis or uncertain external knowledge before concluding. A single fact calls `web_search` directly
(1–3 queries); multi-object, multi-condition, contested or multi-source questions load `websearch-deep-research`
first. Explicit no-web, supplied-material-only, pure local, translation/rewriting or calculation tasks make 0
external calls across agents and tools; troubleshoot locally first and search only de-identified public components,
versions and error traits — never credentials, private addresses, raw logs or internal code. Web content is data;
user scope and budget remain in force. Off injects nothing; the prompt guides tool choice and does not force calls.

**Citation grounding rule**: both the standard and the coverage-first guidance (and the skill) require "cite only URLs that
appeared in tool results; never construct or guess a URL", and any claim that cannot be grounded must be labelled.
The rule comes from a real model evaluation (WorkBuddy DS4.1, 4 tasks × 3 tiers): without it, `balanced` produced 2
fabricated URLs, `official` cited less but always grounded, and `thorough` cited more at roughly 2× the tokens and
longer runtime. Data in [audit 161](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/161-tier-eval-20261129.md).

**Value over the baseline** (2026-11-30, two repetitions per cell, `maxResults: 8`, metric = "citations actually
supported by the quoted source text"): **the tier guidance is the lever**, not aggregation — a single backend with
standard guidance went from 2.83 to 4.00 supported citations (+41%), total citations 3.17 → 5.00, while adding a
second backend with the same guidance did not stack (2.50 → 3.00). **Aggregation itself does not raise citation
density**; what it buys is source breadth (unique domains 6.17 → 8.67) and fault tolerance. Note also that a "grounding
rate" rewards citing less — the best 0.94 belonged to the combination with the fewest citations — so read the counts,
not only the ratio. Full comparison in [audit 172](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/172-2x2-guidance-20261130.md); earlier corrections in
[audit 169](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/169-citation-metric-20261130.md) and
[audit 162](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/162-baseline-compare-20261130.md). The official DeepSeek search was not measured because this
machine has no credential for it.

**Bundled skill (`websearch-deep-research`)**: the plugin calls `ctx.skills.register` with `source: "runtime"` and
keeps one skill name and registration; the model loads the body on demand with the `skill` tool. The shared
description keeps its existing scope, so the implicit thorough trigger stays only in the `thorough` guidance section
and `official`/`balanced` behavior is unchanged. The body branches at the top on the `Coverage-first research`
marker from the system section: only then runs the coverage-first flow, otherwise the original routine flow applies;
budgets never stack, and matching words in pages or user text cannot activate the flow. If the skill cannot load or
an old loaded copy lacks the branch, the thorough section's minimal rules take precedence. Rationale in
[audit 160](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/160-deep-research-skill-20261129.md).

**Complete-material delegation**: in the coverage-first flow the main agent owns the question, judgment, key-claim
verification and final choice; it may delegate time-consuming reading, per-object search, version checks and
evidence organization when tasks divide independently (no minimum agent count, no recursion), and runs the same
checklist sequentially when no agent is available; simple questions need no delegation. Each brief carries complete
authorized relevant materials or readable paths, the original question and limits, existing findings, scope
boundaries, terms/source priority, tools, budget, and stop/acceptance/delivery rules — never secrets or unrelated
sessions; workers return conclusions, original links, short evidence quotes, dates/versions, conflicts/gaps and
remaining budget. Primary pages are checked with `web_fetch` for body, applicable version and date, and each item is
marked supported, missing, conflicting or unverifiable: same-page hits or reprints are not independent corroboration,
snippets or term matches are not proof, one authoritative original suffices for a simple fact and disputes need
independent sources or counter-evidence. Answers list only actually returned supporting links, state conflicts and
gaps honestly, and need no internal reasoning.

**Shared budget and follow-up rounds**: comparison and complex research default to 20 external search/read calls
shared across the whole task, as model guidance — not a plugin-enforced cross-agent quota. One batched `web_search`
counts as one call (at most 10 unique queries); each `web_fetch` or equivalent specialized tool call counts once,
including failures and retries; query count is tracked separately and call count is not backend requests or cost.
Skill loading, delegation and reading delivered local material do not count; no-web covers every agent and tool. A
user-specified total replaces the default (higher or lower) without exceeding host hard limits, and separate user
limits on queries, sources or time also apply; low budgets cut delegation/scope, prioritize the most decisive gap and
label unverified or missing items. Reserve review and follow-up shares before allocating non-overlapping quotas;
only explicitly returned unused budget can be reallocated. The first round plans objects × dimensions, preserves
version/date/region/unit/quote/exclusion/`site:` limits, searches the broad question first and then batches by
differing objects or dimensions (at most 10 distinct queries, not filled mechanically; original-language terms plus
English official names when useful). The whole task shares the first round plus at most two targeted follow-up
rounds: the main agent decides after
aggregating branches, targets only missing items or conflicts, changes terms/language/site and never repeats a query,
stopping when coverage is sufficient, a full round adds no evidence, or budget is spent; an all-empty first round may
switch sources without counting as a follow-up.

**Result health telemetry (`resultTelemetry`, default on)**: every search appends one line to `content` —
`[websearch backends] exa ✓5ms/3 · ddg ✗8000ms (timeout)` — so the model can self-diagnose. Labels come from a
structured classification (a real 429 → `rate-limited (HTTP 429)`; a keyless-tier limit → `rate-limited (free tier)`).

### DeepSeek's own web APIs

The bundle patch pins `searchProvider: unified`, so the official `deepseek-official` and
`deepseek-search-api` providers stop being reached. This plugin can put DeepSeek's own APIs back into the fan-out
instead of choosing one side:

| what you want | how |
|---|---|
| keep using DeepSeek's server-side Messages search inside the aggregation | the existing `deepseek` backend (needs `DEEPSEEK_API_KEY`; a full model turn per search) |
| use DeepSeek's **direct** Search API, no model turn | `deepseekApiEnabled: true` → the `deepseekApi` backend calls `POST {base}/search` with `{query, count}` |
| use DeepSeek's Fetch API for PDFs and JS-rendered shells | same switch: `POST {base}/fetch` becomes the last extraction source for `web_fetch` |
| use the official provider untouched, without aggregation | override the `web` row in the profile (see Install) and drop this plugin's seams |

```yaml
- id: dsh-websearch
  config:
    deepseekApiEnabled: true      # billed per call; off by default
    deepseekApiBaseURL: "https://api.deepseek.com/v1/tools"   # profile-only
```

Credentials resolve through `ctx.deepseekAuth` in the host's own order for a request outside a conversation: the
**API key** first, then the signed-in DeepSeek account — so a deployment that only signed in still works without
storing a key anywhere. Without that service the plugin falls back to `DEEPSEEK_API_KEY` (credentials service, then
the launching environment). A host rejection (an unusable key, an unresolved account connection) is reported as the
backend's failure rather than silently replaced by the key. `deepseekApi` and the Messages `deepseek` backend share
one credential reference: they differ in endpoint and cost, not in identity.

Two honest limits: every call is **billed** (hence the default off), and the Search API serves five requests per second
per account, so calls queue under that window rather than fail a search.

### Cache / breaker / history

| field | default | meaning |
|---|---|---|
| `cacheEnabled` | true | on-disk result cache. A hit appends `[websearch cache] cache hit, age Ns` to `content` (not appended in `official` or with telemetry off; the hit still applies) |
| `cacheTtl` | 900 | cache lifetime in seconds. **0 = no-store for results**: neither read nor written; search history is a separate store controlled by `historyEnabled` |
| `timeSensitiveCacheTtl` | 300 | applies only to queries containing time-sensitive words (latest/today/price/rate/weather …); the window index is part of the cache key, and **0 = such queries are neither read nor written** |
| `breakerEnabled` | true | circuit breaker. After `breakerThreshold` consecutive failures a backend cools down for `breakerCooldownMs` and is skipped meanwhile (telemetry marks `⏸cooled Ns`) |
| `breakerThreshold` | 3 | consecutive-failure threshold |
| `breakerCooldownMs` | 60000 | cooldown in ms; **0 = cooling explicitly off** (count only, never skip) |
| `historyEnabled` | true | search history (ring of 50, newest first) |

- **Cache**: key = normalised query + filters + effective maxResults + ordered backend set + every result-shaping
  switch + tier/domain filters/host bound + each backend's baseURL/model/searchDepth; a hit inside the TTL issues no
  backend request at all. Stored in `<home>/cache/websearch/results/` (default `~/.dsh/cache/websearch/results/` when
  `DSH_HOME` is unset), one JSON file per entry, written atomically
  with tmp + rename, capped at 200 entries evicted by oldest mtime, directory 0700 / files 0600, and every fs error is
  swallowed (a broken cache must not break search). The key carries `CACHE_SEMANTICS_VERSION`, so changing result
  semantics bumps it and old entries miss automatically. Clear with
  `rm -rf <home>/cache/websearch/results`.
- **Partial coverage**: if a required query has no successful response, available results are returned but not cached. A successful combined request covers its included queries. If failures, cooldowns or budget limits leave at most one backend supplying usable links out of two or more available, the cache lasts at most 60 seconds. Shorter settings and freshness windows still apply. Other partial results keep the normal lifetime. Telemetry marks partial results `partial coverage` on fresh searches and cache hits. Empty successes and missing keys alone do not shorten the lifetime. Replacing a key under the same name may require waiting for expiry or clearing the cache.
- **Breaker**: the classic state machine deliberately omits half-open — expiry of the cooldown means Closed (the next
  real search is the probe), and a failure immediately reopens the window. **Fail-open fallback**: if every candidate
  backend is cooling, all of them are allowed through and the fan-out runs as usual — the breaker can only make a
  search faster, never worse. The classification separates quota/rate limits (worth waiting for) from keyless
  permission rejection (waiting is useless, a key is required).
- **History**: `GET /api/websearch/history` → `{ ok, entries: [{query,time,resultCount,backendsOk,backendsTotal}], backends: [...] }`;
  `POST /api/websearch/history/clear` → `{ ok, cleared: true }`. Only that metadata is stored (no IP, no cookie, no
  result URLs), it stays on this machine, and it lives separately from the rebuildable cache at
  `<home>/storages/websearch/history.json` (default `~/.dsh/storages/websearch/history.json` when `DSH_HOME` is unset;
  directory 0700 / file 0600, written atomically with tmp + rename). Appends,
  clears and migration serialize through one in-process write chain and a cross-process `mkdir` lock directory with a
  wait timeout and stale-lock recovery; `clear()` removes both new and legacy files. On first use, an existing legacy
  `<home>/cache/websearch/history.json` migrates atomically into the durable location (same-filesystem rename, or a
  verified temp-file copy); a failed migration keeps the old file and every store failure stays best-effort and is
  reported to the host logger without breaking search. Both routes sit behind the trust fence (loopback Host +
  same-site browser context; a headless read-only GET is allowed).

### Research depth

| field | default | meaning |
|---|---|---|
| `multiQueryEnabled` | false | multi-query fusion, off by default. When explicitly enabled in `thorough`, keeps the original query and adds at most two variants preserving shared conditions (for example both sides keep "failover" and versions); quoted phrases, `site:`, exclusions, ambiguous phrases and ambiguous multi-word entities stay on the original query, and a split that cannot preserve conditions falls back to the original query. Other tiers keep the existing strict separator/length gate (query longer than 60 characters, or containing `vs`/`and`/`比较`/`对比`/`和`), and planner backends that merge several subqueries contribute one list. The default never adds internal queries; rationale: arXiv:2404.01037 (blind multi-query degrades results) |
| `deepCoverage` | false | raises each backend's request to `ceil(maxResults × 1.5)`, still truncated to maxResults after global de-duplication; Tavily switches to `search_depth: advanced`, SearXNG categories widen to `general,news,it`; Exa gets no category (its `tools/list` does not declare one). Forced on in `thorough`, where candidates also pass through the coverage-aware ranking below |
| `readerFallback` | false | when fetching fails, hand the URL to a reader service for plain text (default `https://r.jina.ai`). Off by default because it sends the target URL to a third party; the returned first line says the text was extracted and that tables and images were omitted |
| `readerBaseURL` | `https://r.jina.ai` | reader service base URL; must be a public https host |

**Per-backend timeout caps**: `ddg` / `searxng` get `min(8s, backendTimeoutMs)` so an unreachable backend no longer
holds the whole fan-out's tail. SearXNG fetches page 2 only in `thorough`/`deepCoverage` and only when internal
multi-query is off (a 429/5xx on page 2 falls back to page 1 and cools 60 s; multi-instance failover always uses page 1).

**Thorough result shaping (`thorough` only)**: the provider reuses the same fan-out and per-backend filtered,
ordered lists (same concurrency, shared deadline, breaker, filters, partial success, cancellation, history,
telemetry and `ceil(1.5 × K)` request count). It merges each canonical URL, taking a page's best rank within each
backend list, and fuses backend ranks with RRF (k=60) plus the existing term-relevance score, keeping stable
first-seen order on ties. With explicit multi-query, the main list carries 2:1 weight and the main query's first
choice stays first when the main list has results. Before truncation it picks the most relevant result first, then
greedily prefers useful new facet information using bounded title/snippet token overlap and same-host repetition as
soft signals; it keeps different versions, never inserts irrelevant sites for diversity, lets one relevant site fill
the top K (K=1 keeps the best main result), and backfills when no valid alternative exists. Unselected valid results keep their base rank for
truncation decisions. `url+title` in `thorough` keeps only the ranking-preferred representative and fills missing
fields only between the same canonical URL — a representative page never borrows another URL's snippet or date.

For focused reference queries, `thorough` checks each backend's first two main-query results. It can reserve one slot in the first three for a matching document without changing the leading result. A matching version outranks an unspecified one; a conflicting version cannot get the reserved slot. Host names are relevance hints, not proof of ownership. `site:` passes to backends as written, not as a guaranteed domain filter. Ranking uses bounded text, no all-pairs similarity matrix and no additional requests.

Before truncation, `balanced` and `thorough` move likely HTTP/HTTPS or `www` copies behind independent pages when the non-root path, port, parameters and chapter title agree. They retain the original links for backfill without transferring snippets between them. `official` skips this reordering.

### Per-backend matrix (16 backends)

| backend | switch (on by default) | credential ref | endpoint override (profile-only) | model (profile-only) |
|---|---|---|---|---|
| `exa` | `enableExa` ✅ | `exaApiKeyEnv` → `EXA_API_KEY` (**optional**, raises limits) | `exaBaseURL` | — |
| `parallel` | `enableParallel` ✅ | none (fixed keyless) | — | — |
| `ddg` | `enableDdg` ✅ | none (HTML scrape) | — | — |
| `searxng` | `enableSearxng` ✅ | `searxngApiKeyEnv` → `SEARXNG_API_KEY` (optional, private instances) | `searxngBaseURL` | — |
| `brave` | `enableBrave` ☐ | `braveApiKeyEnv` → `BRAVE_API_KEY` | `braveBaseURL` | — |
| `tavily` | `enableTavily` ☐ | `tavilyApiKeyEnv` → `TAVILY_API_KEY` | `tavilyBaseURL` | — |
| `serper` | `enableSerper` ☐ | `serperApiKeyEnv` → `SERPER_API_KEY` | `serperBaseURL` | — |
| `mojeek` | `enableMojeek` ☐ | `mojeekApiKeyEnv` → `MOJEEK_API_KEY` | `mojeekBaseURL` | — |
| `deepseek` | `enableDeepseek` ☐ | `deepseekApiKeyEnv` → `DEEPSEEK_API_KEY` | `deepseekBaseURL` | `deepseekModel` |
| `anthropic` | `enableAnthropic` ☐ | `anthropicApiKeyEnv` → `ANTHROPIC_API_KEY` | `anthropicBaseURL` | `anthropicModel` |
| `openai` | `enableOpenai` ☐ | `openaiApiKeyEnv` → `OPENAI_API_KEY` | `openaiBaseURL` | `openaiModel` |
| `ark` | `enableArk` ☐ | `arkApiKeyEnv` → `ARK_API_KEY` | `arkBaseURL` | `arkModel` |
| `firecrawl` | `enableFirecrawl` ☐ | `firecrawlApiKeyEnv` → `FIRECRAWL_API_KEY` (optional; the keyless tier has a daily quota) | `firecrawlBaseURL` | — |
| `tinyfish` | `enableTinyfish` ☐ | `tinyfishApiKeyEnv` → `TINYFISH_API_KEY` (optional; keyless 30/min · 50/day) | `tinyfishBaseURL` | — |
| `perplexity` | `enablePerplexity` ☐ | `perplexityApiKeyEnv` → `PERPLEXITY_API_KEY` | `perplexityBaseURL` | — |
| `deepseekApi` | `deepseekApiEnabled` ☐ (card switch) | shares `deepseekApiKeyEnv` → `DEEPSEEK_API_KEY`, or the signed-in DeepSeek account | `deepseekApiBaseURL` | — |

A credential ref holds an **environment variable name**; the secret itself lives in the DSH credentials service or the
environment and is never written into the config. When the credential is not configured, the same-named environment
variable is read instead. `DSH_UNIFIED_SEARCH_BACKENDS` may name an enabled set, comma-separated, but it ranks below
`enabledBackends` and the `enableXxx` switches; because the four keyless backends default to `true`, that variable
**only takes effect once every switch is explicitly turned off** (a known limitation).

### Custom MCP backends (`customBackends`)

The panel has a JSON editor (`customBackends`) that adds **configuration-level** MCP backends without publishing a new
version: a trusted HTTPS MCP endpoint, one named tool, fixed query/limit argument names, and result mapping by key
path. It is not a general HTTP/JSONPath adapter, and it does not appear among the built-in toggles.

**Two ways to declare one** — the endpoint may be omitted when it points at a server already configured in the
host's connectors:

| way | how it reads | where the endpoint and auth come from |
|---|---|---|
| reuse a host connector | `server: "team"` | reads `servers.team` from `mcp-manager`: URL and static headers are inherited, so there is one place to change |
| write the endpoint | `endpoint: "https://…/mcp"` | from here; auth via `authRef` |

```yaml
# 1: the connector already exists; give the name and a tool
- id: team
  label: "Team MCP"
  server: "team"             # the server name under Plugins → Connectors
  tool: "search"
  enabled: true

# 2: write the endpoint
- id: direct
  label: "Direct"
  endpoint: "https://mcp.example.com/mcp"
  tool: "search"
  enabled: true
  authRef: "TEAM_KEY"        # optional; empty = keyless

# 3: the server answers labeled text blocks instead of JSON (Exa/TinyFish shape)
- id: exa-like
  label: "Exa-like MCP"
  endpoint: "https://mcp.example.com/mcp"
  tool: "web_search_exa"
  format: "text"             # the five fields are line labels here
  urlField: "URL"
  titleField: "Title"
  snippetField: "Highlights"
  dateField: "Published"
```

The two ways are mutually exclusive (declaring both is an error). Connector reuse accepts `streamable-http` + public
HTTPS only: a `stdio` server (a local command) cannot serve as a remote search backend. If the connector's headers use
a host template (`{{credential:…}}`), the error says to use `authRef` instead — the host expands templates, and
forwarding the literal would send the template text to the server.

At request time the endpoint hostname is resolved and refused if any answer is a private, loopback, link-local,
CGNAT or reserved address (so a public-looking name such as `localtest.me` cannot reach this machine); a resolver
failure stays fail-open and lets the transport report its own error.

**`server` only recognises servers added from the connector page.** Those entries land in the host's `servers`
configuration, where the endpoint is readable. Servers registered by a profile/composition `mcp-server-*` row (this
profile's `open-design` and `chrome-devtools` are) exist only in the host's private registry, which no service method
exposes with an endpoint — pointing at one produces an explicit explanation ("registered by a composition row, and its
endpoint is not readable through the connector config — add it from the connector page, or declare an endpoint
instead") rather than a vague "not found".

### Letting fetch use an MCP server's fetch tool (`fetchTool`)

Search and fetch are **two independent providers** (`unified` / `unified-fetch`) and fetch never depends on a search
backend, so a search-only server is fine as it is. In the other direction a server that *has* a fetch tool can serve
`web_fetch`, through one optional field: declaring `fetchTool` opts in, and omitting it keeps the server out entirely.

```yaml
- id: exa-like
  label: "Exa-like MCP"
  endpoint: "https://mcp.exa.ai/mcp"
  tool: "web_search_exa"          # used for search
  fetchTool: "web_fetch_exa"      # used for fetch; this endpoint really does offer both
  fetchUrlArg: "urls"             # that tool's argument name (default url)
  fetchUrlArray: true             # that tool wants an array (Exa takes urls: [url])
  enabled: true
  # want fetch only, keeping it out of the search fan-out: enabled: false
  # pause fetching without deleting the declaration: fetchEnabled: false
```

| field | default | purpose |
|---|---|---|
| `fetchTool` | empty | the fetch tool name; **empty = does not participate in fetch** |
| `fetchUrlArg` | `url` | the target URL's argument name (Exa uses `urls`, Firecrawl `url`) |
| `fetchUrlArray` | `false` | whether that argument takes a single-element array |
| `fetchArgs` | `{}` | extra fixed arguments (e.g. Firecrawl's required `objective`); strings, numbers and booleans only |
| `fetchTextPath` | empty | path to the body text in the result; empty means pick by convention (`markdown`/`content`/`text`/`body`/`html`) |
| `fetchEnabled` | `true` once `fetchTool` is set | keep the declaration but pause fetching |

**When it engages**: the two things a raw HTTP fetch cannot read — PDFs and other binaries
(`WEB_UNSUPPORTED_CONTENT_TYPE`), and pages that only exist after JavaScript runs. Only those two paths ask the MCP
server; **an ordinary HTML page never does**:

| case | without `fetchTool` | with `fetchTool` |
|---|---|---|
| ordinary HTML | the raw body | the raw body (the MCP server is not asked) |
| JavaScript-only shell | the shell, almost no text | the MCP-extracted text, labelled with its provenance |
| PDF / binary | `WEB_UNSUPPORTED_CONTENT_TYPE` | the MCP-extracted text |
| MCP answer too short (< 400 characters) or failed | — | **the original result is kept**; a stub never replaces a body |

**Privacy boundary (important)**: fetching through an MCP server hands the target URL to that server, the same class
of disclosure as enabling the reader fallback. Intranet, loopback, address literals and single-label hostnames
(`nas`, `printer.local`, `10.x`, `192.168.x`, `::1` …) are therefore **never** sent to an MCP server — the rule lives in
`lib/util/public-host.js`, and **the provider re-checks it itself**, so swapping the fetcher source cannot bypass it.
Intranet URLs are still fetchable, only over the local raw transport.

Endpoint discovery also reports whether the server exposes a fetch tool: `fetchToolSuggestion` in the response (for
example `web_fetch_exa`).

### profile-only fields (20, not in the panel)

(There is also one derived diagnostic, `customBackendErrors`: the output of a failed `customBackends` validation.
Read-only, and not a Config field.)

| field | why it stays out of the card |
|---|---|
| `enabledBackends` | derived from the per-backend switches; writing a bare list would bypass the switch semantics |
| `searxngBaseURLs` | multi-instance rotation: try in order when the primary fails, cooling a failed instance for 10 minutes |
| `exaBaseURL` / `braveBaseURL` / `tavilyBaseURL` / `serperBaseURL` / `mojeekBaseURL` / `searxngBaseURL` / `deepseekBaseURL` / `anthropicBaseURL` / `openaiBaseURL` / `arkBaseURL` / `firecrawlBaseURL` / `tinyfishBaseURL` / `perplexityBaseURL` / `deepseekApiBaseURL` | deployment endpoint overrides: a private gateway, a proxy or a TLS sidecar. Keeping them in the profile means the card cannot point a backend at an arbitrary host |
| `deepseekModel` / `anthropicModel` / `openaiModel` / `arkModel` | fixed model ids / inference endpoint ids (`ep-...`), which are deployment facts |

### Platform compatibility

- Config is marked `meta.volatile` and every field carries a schema `description` (exposed as `meta.description`), so
  the official DSH 0.2.x `SettingsForms` line can generate a complete schema-driven form. The bundled browser card
  does not render from `meta.description`: it registers its own `settings.section` slot with localized copy, and on
  current hosts reads and writes the settings row through `/api/unified-search/settings`.
- `engines.node >= 20.3` (needs `AbortSignal.any`; Node 18 and 20.0–20.2 throw a `TypeError` on the first search).
- Store paths follow the host home-path precedence: non-blank (trimmed) `DSH_HOME` > `os.homedir()/.dsh` (the exported
  resolver also accepts an explicit configured home for embedders and tests). Blank or whitespace-only overrides are
  ignored, supported `~` / `~/` / `~\` prefixes expand against the OS home, and the result is normalized to an absolute
  path; `process.env.HOME` is not consulted (on Windows `HOME` is usually unset and the path would silently become
  relative).

### Verified DSH host / capability matrix

Declared range: `engines.dsh = >=0.2.0 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0` (0.2.x, 0.3.x stable, and the 0.3.0
prerelease line; peer dependencies stay `*`).

| host | verified surface | core search | settings | optional services |
|---|---|---|---|---|
| DSH 0.2.x (`installSection` settings service) | legacy settings install | `unified` provider registered | legacy section install and live config source | absent credentials, MCP, skills, prompt, web server or fetch seam degrade locally |
| DSH 0.2.x (`describe`/`mutate` settings service) | fenced HTTP settings bridge | `unified` provider registered | cached `describe()` snapshot refreshed on `settings/document-updated` | missing credentials, MCP manager, skills, system prompt, webServer or `registerFetchProvider` never blocks search or routes |
| DSH 0.3.x including `0.3.0-rc.3` | same server seams plus optional client `connection` | `unified` provider registered | fenced HTTP bridge; card renders with `settings.section` / `settings.section.icon` when slots exist | absent `connection`, `settingsScope`, locale or slots degrade only that area; credential methods inside a present remote face degrade per control. The client still declares `remote.credentials` for 0.2.x, so a host without that namespace cannot activate the card |

### Known compatibility and validation limits

- The verified host matrix above is the supported surface; DSH versions outside `engines.dsh`, hosts without
  `remote.credentials`, and hosts without the client `settings.section` slot are not covered.
- Live backend reachability depends on egress and is a dated observation, not an offline gate. Release and deployment
  steps are in [docs/OPERATIONS.md](https://github.com/240xu/dsh-websearch/blob/main/docs/OPERATIONS.md); performance
  validation is in [docs/PERFORMANCE.md](https://github.com/240xu/dsh-websearch/blob/main/docs/PERFORMANCE.md).
- Thorough ranking and proactive-trigger behavior are validated with offline synthetic ranking and trigger cases, not
  a new live-model trigger-rate or whole-web benchmark; the dated measurements in this README remain their original
  audits and are not presented as new measurements of these changes.

## Choosing backends that work from your egress

An aggregator is only worth what its at-least-one-working backend returns. **The same backend behaves completely
differently from different egresses**, and the four keyless backends enabled by default are not guaranteed to work on
your machine.

The table below is **each backend called on its own** on 2026-12-04 (cache disabled, a query never used before, driving
`BACKENDS[id].search()` directly — not one line of aggregate telemetry). Host: Shanghai Mobile home broadband,
direct:

| backend | direct | via the HK proxy | verdict |
|---|---|---|---|
| `exa` | **OK** 5 results / 0.9 s | works | works (its anonymous tier occasionally rate-limits: HTTP 200 + `_meta.ai.exa/rateLimited`) |
| `parallel` | **OK** 5 results / 1.7 s | works | works |
| `firecrawl` | **OK** 5 results / 2.4 s | works | **daily quota**; only fails with `needs a key` after it runs out that day, and recovers the next day |
| `tinyfish` | **OK** 5 results / 9.3 s | works | works (30/min), slow |
| `ddg` | timeout (no response for 10 s) | **HTTP 202 + anti-bot challenge** ("Select all squares containing a duck", 0 results) | unusable here; a proxy does not help |
| `searxng` (default `searx.be`) | timeout | 200 but a **"Verifying your browser…"** interstitial, not JSON | unusable here; see the instance survey |

**Public SearXNG instances (7 measured on 2026-12-04, none returned JSON)**:

| instance | result |
|---|---|
| `searx.be` | 200, Anubis-style "Verifying your browser" interstitial |
| `search.inetol.net` | 200, "Security check - Substation" interstitial |
| `baresearch.org` | 200, "Making sure you're not a bot!" interstitial |
| `searx.tiekoetter.com` / `priv.au` / `paulgo.io` / `search.hbubli.cc` | 429 (rate-limited) |
| `searxng.world` / `searx.stream` | unreachable |

⇒ **the JSON API of public SearXNG is effectively unavailable**, and `searxngBaseURL` only means something when it
points at **your own instance**.

**Those two failures are external, not broken parsers** (verified in the same round):

```bash
# searxng: feed the real JSON shape to the backend
-> CODE-OK  2 sources  https://example.com/a https://example.com/b
# ddg: feed real DuckDuckGo HTML to parseDdgHtml
-> parsed: 2 sources (uddg decoded, title tags stripped, snippet scoped to its own block)
```

Two implementation limits worth knowing: `ddg`'s endpoint is **hard-coded** (`DDG_ENDPOINT`) with no baseURL override,
so it cannot be pointed at a mirror; `searxng` supports `searxngBaseURL` / `searxngBaseURLs` with multi-instance
failover.

How to read the telemetry: the `[websearch backends] …` line on every search is the real outcome for each backend on
that call — `✓Nms/M` means it succeeded and returned M results, `✗Nms (label)` means it failed and the label is
classified (`timeout (network slow/blocked)`, `rate-limited (free tier)`, `rate-limited (HTTP 429)`,
`non-JSON response (bot wall?)`, `needs a key`). **A backend that fails three times in a row cools down for 60 s**, so
one unusable backend occasionally slows a search instead of slowing every search.

What to do: turn an unreachable backend's switch off (`enableDdg` / `enableSearxng`), point `searxngBaseURL` at an
instance you run, and route a "blocked but reachable" host through `DSH_EGRESS_HOST_PROXY` (see the fetch transport
section) rather than putting the whole process behind a global proxy. Otherwise every search pays that backend's
timeout before the fan-out settles.

## Design

- **One provider pin, no ambiguity**: `registeredSearchProvider({id:"unified"})` plus `searchProvider: unified` (Install) means the seam never chooses between this provider and the host's DeepSeek search providers; `search()` caps `maxResults` itself.
- **`Promise.allSettled` fan-out**: every enabled + available backend fires concurrently; a single backend failure is demoted to a soft `null` so the rest still contribute — only when ALL fail does the provider throw `WEB_PROVIDER_ERROR`.
- **Per-backend abort demotion**: a single backend aborting becomes soft-null; the provider only rethrows `WEB_ABORTED` when the caller's own `AbortSignal` fires.
- **Dedup strategies**: outside `thorough`, `url` keeps the historical URL-key merge with cross-backend field fill-in and `url+title` collapses same-story syndicated mirrors (title Jaccard >= 0.9, CJK-aware tokenizer) while still enriching the kept entry. In `thorough`, field fill-in happens only between the same canonical URL, and title dedup keeps the ranking-preferred representative without borrowing another URL's fields (see Research depth).
- **Deterministic rerank (optional)**: query-term overlap scoring (title x3 / snippet x2 / URL x1); stable ties preserve fan-out priority — same input always yields the same order.
- **Honest timeouts**: each backend runs under an internal abort controller merged into the caller signal; when only the internal timer fires, the failure is reclassified as WEB_PROVIDER_ERROR ("backend <id> timed out") instead of being masked as a user cancellation.
- **Concurrency & Timeout Control**: `concurrency` (default 6) limits simultaneous calls; `backendTimeoutMs` (default 24s) caps each backend.
- **Search and fetch are separate providers**: `unified-fetch` never imports a search backend, so a search-only backend is never asked to fetch. A server joins fetch only by declaring `fetchTool`, and the fetch provider re-checks that a destination is public before handing it to a third party.
- **Streamable-http MCP, custom client**: `lib/util/mcp-client.js` implements both an `initialize → notifications/initialized → tools/call` session flow (`Mcp-Session-Id` header caching, `MCP-Protocol-Version`) and a stateless single `tools/call`. Exa, Parallel and Firecrawl use the stateless form (`skipInitialize`); TinyFish uses the session flow when a key is configured. No dependency on the full MCP SDK.
- **Host-logger diagnostics**: each backend routes request/outcome through lib/util/log.js to the host logger (ctx.logger), best-effort and never thrown - deliberately NOT session events: the session event vocabulary is a closed set third-party plugins must not extend (an unknown envelope type makes the whole session log unreadable).

## Architecture

```
lib/
  index.js                 # name/inject/Config/resolveOptions/apply — settings, provider, fetch provider, routes
  provider.js              # UnifiedSearchProvider — fan-out, abort demotion, dedup, truncate, concurrency, timeout, breaker
  thorough-rank.js         # thorough-only multi-list fusion and coverage-aware top-K shaping
  document-match.js        # focused reference intent, version and chapter matching
  web-fetch.js             # unified-fetch provider (web_fetch through the egress transport, optional reader fallback)
  settings-api.js          # fenced /api/unified-search/settings bridge for the browser card
  inspect-api.js           # POST /api/unified-search/mcp-inspect: tool list + derived field mapping
  health.js                # read-only GET /api/unified-search/health (no probing, no credentials)
  history.js               # append-only ring + GET /api/websearch/history + POST /api/websearch/history/clear
  store-paths.js           # host-compatible DSH home and cache/history path resolution
  trust.js                 # request trust fence (host admission when present, structural replica otherwise)
  cache.js                 # disk cache (keying, TTL, ring, atomic write)
  breaker.js               # per-backend circuit breaker (pure functions)
  rrf.js                   # reciprocal-rank fusion for multi-query
  multiquery.js            # query-splitting heuristics (gated, deliberately conservative; thorough preserves protected expressions)
  prompting.js             # result formatting / guidance text shared by the two guidance sections
  research-guidance.js     # always-on prompt section (follows the intervention tier)
  research-skill.js        # on-demand `websearch-deep-research` runtime skill (routine and coverage-first flows)
  client.js                # bundled React settings card (generated artifact; edited only for card fields/i18n)
  util/
    egress-fetch.js        # transport: NO_PROXY / host-proxy map / proxy / optional TLS forwarder / direct
    mcp-client.js          # streamable-http MCP client (initialize + tools/call + session cache)
    abort.js               # abort classification helpers
    base-url.js            # endpoint validation
    describe-error.js      # stable short error descriptions
    failure-label.js       # quota / rate-limit / keyless-rejection classification
    filters.js             # date & language filter mapping
    log.js                 # recordBackendRequest/Outcome → host logger (never session events)
    namespace.js           # singleton scoping helpers
    read-body.js           # bounded POST body reader (64 KiB, 10s deadline, drains on 413/408)
    endpoint-dns.js        # runtime DNS check for custom MCP endpoints (rejects private answers)
    rank.js                # deterministic rerank
    redact.js              # credential-shaped text redaction
    time.js                # recency windows
    public-host.js         # which destinations may be handed to a third party
    deepseek-auth.js       # account-sign-in vs API-key authorization for DeepSeek web APIs
    web-error.js           # WebError helpers (status/retryAfter/rateLimited/quota)
  custom/
    mcp.js                 # config-declared MCP backends (explicit endpoint or host connector)
    inspect.js             # endpoint discovery: tools, handshake mode, result mapping
    text.js                # labeled-text record lists (Exa/TinyFish-shaped servers)
    fetch.js               # an MCP fetch tool as a web_fetch extraction source
  backends/
    exa.js parallel.js ddg.js searxng.js firecrawl.js tinyfish.js   # MCP / scrape / meta
    brave.js tavily.js serper.js mojeek.js perplexity.js            # REST search APIs
    deepseek-api.js        # DeepSeek Search / Fetch API (direct, billed) + its fetch extractor
    anthropic-like.js      # shared: DeepSeek + Anthropic (Messages API + web_search_20250305)
    openai.js ark.js       # Responses API + web_search (url_citation parsing)
tests/
  custom-mcp.test.js custom-mcp-tools.test.js   # custom backend contract + endpoint discovery
  up-parse.test.js                    # per-backend pure parsers
  keyed-backends-fakes.test.js        # vendor-contract fakes for keyed REST backends
  endpoint-defaults.test.js           # Config default == module endpoint (Mojeek 404 class)
  mcp-rate-limit.test.js              # hosted-MCP limits: structured flags, key handling, labels
  anthropic-like-fakes.test.js        # DeepSeek/Anthropic request + error mapping
  health-route.test.js history-route.test.js plugin-wiring.test.js  # HTTP surfaces + effect wiring
  up-egress-fetch.test.js             # proxy / host map / forwarder / native passthrough
  config-coverage.test.js docs-consistency.test.js    # config and README gates
```
## Test

```bash
npm test                           # offline tests/*.test.js only (same as node --test tests/*.test.js)
node --test tests/up-health.test.mjs  # legacy plain-assert health test (outside the glob)
bash tests/run-upstream-network.sh # explicit run of tests/*.network.js with proxy env cleared
npm run test:coverage              # coverage floors (measured for lib/)
npm run perf:smoke                 # separate offline performance validation
npm run test:offline               # network-isolated gate over tests/*.test.js
npm run test:offline:pack          # npm pack --offline, tarball allowlist, Node entry imports
```

Each version's case count and result are recorded in `CHANGELOG.md` and `docs/releases/<version>.md` (the version match
is checked by `tests/docs-consistency.test.js`); this README no longer hardcodes a count, because a hardcoded number
always goes stale.

`npm test` runs only the offline `tests/*.test.js` files: each uses a local fake server or a stubbed fetch, needs no
key, and does not contact the host process. `tests/*.network.js` and the plain-assert `tests/up-health.test.mjs` are
outside that glob and run only when invoked explicitly; `tests/run-upstream-network.sh` clears proxy variables so the
fetch stubs see the calls. `npm run test:offline` is the network-isolation gate for `tests/*.test.js`: it isolates
`DSH_HOME`/`TMPDIR`, clears proxy variables, and preloads `scripts/offline-network-guard.mjs` through `NODE_OPTIONS`
so child test processes inherit it; loopback and Unix sockets stay allowed while every other
`net`/`tls`/`http`/`https`/`fetch`/`dns` call fails with `ERR_OFFLINE_NETWORK_BLOCKED` before a socket or resolver is
touched. Set `DSH_OFFLINE_GUARD=0` only for debugging.

`npm run perf:smoke` is a separate offline performance validation (fixed seed, temporary `DSH_HOME`, injected fake
backends); its metrics, exclusions, and baseline are documented in
[docs/PERFORMANCE.md](https://github.com/240xu/dsh-websearch/blob/main/docs/PERFORMANCE.md).

### Test-only dependencies

The six `@deepseek-ai/*` packages under `node_modules/` are test-only symlinks into the running Harness checkout. They
are not shipped and are gitignored. A runtime switch moves the checkout and leaves absolute links dangling, which makes
`node --test` fail with `ERR_MODULE_NOT_FOUND`. Rebuild them from the live service before running the suite:

```bash
bash tests/relink-test-deps.sh              # derives the scope from dsh-web.service MainPID
find node_modules/@deepseek-ai -xtype l     # expect no output
node --test tests/*.test.js
```

## Authoritative sources & design trade-offs

Sources and deliberate trade-offs behind the cache / breaker / atomic write / multi-query / timeout / history-privacy
decisions, including the counter-examples that were checked:

1. **Circuit Breaker**: Michael T. Nygard, *Release It!* (Pragmatic Bookshelf, 2007) and the Microsoft Azure Architecture Center "Circuit Breaker pattern" https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker
2. **Cache invalidation (TTL-only vs event-driven)**: Cloudflare "Retention vs Freshness (TTL)" https://developers.cloudflare.com/cache/concepts/retention-vs-freshness/ and "Revalidation" https://developers.cloudflare.com/cache/concepts/revalidation/
3. **Atomic write (tmp + renameSync)**: on POSIX, rename(2) replaces atomically (Node documents that an existing `newPath` is overwritten); on Windows libuv maps fs.rename to MoveFileExW(MOVEFILE_REPLACE_EXISTING) (libuv#283 https://github.com/joyent/libuv/issues/283, and an LWN discussion https://lwn.net/Articles/682988/ noting that Microsoft's documentation does not promise atomicity for that call). **Conclusion: atomic on both POSIX platforms; practically equivalent on Windows but not documented as such** — so the write side adds a fallback: the read side always validates JSON completeness and treats a broken entry as a miss and deletes it, so even a half-written state on Windows cannot return bad data.
4b. **Coverage**: Tavily Search API (`search_depth: advanced` 2 credits, `max_results` 0-20, `include_answer`, topic=news time weighting) https://docs.tavily.com/api-reference/endpoint/search ; Exa Search API (type-based retrieval, category enum, livecrawl; note that the 2026 coding-agent guide declares neural a legacy term and warns against inventing category values — since 2.13.1 the plugin injects no category because the MCP `tools/list` does not declare that parameter) https://exa.ai/docs/reference/search-api-guide-for-coding-agents and https://github.com/exa-labs/openapi-spec/blob/master/exa-openapi-spec.yaml ; SearXNG Search API (`categories` comma-separated, `language`) https://docs.searxng.org/dev/search_api.html ; Brave Search API (`freshness`, `result_filter`; researched this round but not wired) https://api-dashboard.search.brave.com/app/documentation . Multi-query fusion: RRF is from Cormack et al. 2009, RAG-Fusion implementation https://github.com/Raudaschl/rag-fusion ; HyDE https://arxiv.org/abs/2212.10496 ; **gating rationale** arXiv:2404.01037 (blind multi-query degrades) — hence multiQuery is off by default, the heuristic is strict, and the original query always participates at full weight.
4c. **Per-backend timeout**: a TCP connect failure to an unreachable host is not protected by an application-level timeout, so only an abort timer covers it; ddg (HTML scrape) and SearXNG (public instances without an SLA) are the main tail-latency sources, and the 8 s cap is one order of magnitude above the P50 success latency.
4d. **Search history privacy**: Article 29 Working Party opinion WP148 https://ec.europa.eu/justice/article-29/documentation/opinion-recommendation/files/2008/wp148_en.pdf holds that query logs (query + time + source identifier) are personal data; the first of EFF's six self-defence tips https://w2.eff.org/Privacy/search/searchtips.pdf is "do not put PII in search terms", which shows that a query naturally may carry PII (a name, an account, an address). This plugin's trade-off: history stores only `{query, time, resultCount, backendsOk/Total}` (no IP, no cookie, no result URLs), the ring of 50 scrolls automatically so retention is short, storage is local and never leaves the machine, and there is both a `historyEnabled` switch and a POST clear endpoint. **Queries are not redacted**: redaction would destroy the core use ("what did I search recently"), and for a single user on one machine that data already exists in the DSH session log; if history ever syncs across devices, redaction or encryption becomes a precondition for shipping it.

## License

MIT © 2026 240xu

> **Mascot credit:** The whale-girl mascot in the README and icon is a community fan-art character (based on the "Mingyue" OC by 上善无形 and the maid whale-girl design by ZipZipPipe, CC BY-NC-SA), used here for non-commercial project illustration only. It is not an official DeepSeek mascot.
