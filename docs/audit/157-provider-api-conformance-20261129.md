# 157 — provider picker identity and official-seam takeover (2.17.0)

Baseline 2.16.1 (`9bbb046`, 307 tests). Final **316/316**.

## Identity in the picker

The official settings page shows `title` + localized `description` for any
registered provider, and for non-official ids appends the Host's
“请在该插件自己的设置中配置”. A generic title (“Unified Search”) therefore
looked like a host feature rather than a plugin. Both providers now name the
plugin:

| seam | id | title |
|---|---|---|
| search | `unified` | `dsh-websearch` |
| fetch | `unified-fetch` | `dsh-websearch · fetch` |

Descriptions keep the required English entry and a Chinese translation, and
state what the provider does and what it cannot do (no JavaScript/sign-in/PDF
for fetch; aggregation semantics for search).

## Official-seam takeover

Installing the bundle composes one `- id: web` patch row that sets both
selection keys through the Host's own provider-selection config:

```yaml
- id: web
  name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: unified
    fetchProvider: unified-fetch
```

That is the documented path (`web` Config `searchProvider` / `fetchProvider`,
env equivalents `DSH_WEB_SEARCH_PROVIDER` / `DSH_WEB_FETCH_PROVIDER`): the
built-in `web_search` and `web_fetch` tools then run through this plugin without
touching the host's tool code. Loader patches replace a row's `config` object
wholesale, so both keys are restated; a later user layer can still override
either value (for example back to `http` or `deepseek-fetch-api`).

## New fetch provider (`lib/web-fetch.js`)

`ctx.web.registerFetchProvider(createEgressFetchProvider())` — registered only
when the host exposes that seam (older hosts skip it). It follows the official
`WebFetchProvider` contract:

- `id`/`title`/`description`, cheap local `available()` (always true), and
  `fetch(request, signal)`.
- URL validation: http(s) only, no credentials, ≤2048 chars, link-local and
  metadata hosts blocked (intranet/loopback stay reachable, as the description
  states).
- Same-origin redirects only, bounded hops, `WEB_REDIRECT_BLOCKED` crossing
  origins; missing `Location` is a provider error.
- Content types `html`/`text` only, charset decoding, 5 MB bytes / 100k chars,
  `truncated` when capped; non-2xx is a result with `statusCode`, not a throw.
- Transport is `util/egress-fetch.js`, so HTTP(S) proxy tunnels, the optional
  TLS forwarder, streaming caps and abort cleanup apply; caller abort and
  timeout map to `WEB_ABORTED` / `WEB_FETCH_TIMEOUT`.

Search-provider conformance in the same pass: `ready(llmProvider)` now accepts
the seam's route argument (credentials are deployment-wide, so the answer does
not depend on it), and the provider title/description identify the plugin.

## Verification

- 9 new fetch-provider tests: picker contract, URL/classification policy,
  200 html, non-2xx result, same-origin redirect, cross-origin refusal,
  unsupported content type, char cap, abort/timeout codes.
- Bundle-patch test asserts the row pins both ids.
- Search-provider test asserts the picker title names the plugin.
- Not verified live: the running `dsh web` process predates this build; it
  keeps its `DSH_WEB_FETCH_PROVIDER=http` environment pin until restarted.
- Host compatibility: a Host that exposes no fetch seam also has no
  `fetchProvider` config key. Deployments older than that seam should omit the
  `fetchProvider` line from the bundle patch (search takeover still applies),
  because an unknown config key is a loud load failure rather than a skip.
