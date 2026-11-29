# 156 — provider picker findings; bundle patch drops fetchProvider (2.16.1)

Baseline 2.16.0 (`7a1959e`, 305 tests). Final **307/307**.

## What the Settings → Plugins page is

`@deepseek-ai/dsh-client-ui-settings-web-search` registers a Plugins detail
page (slot `plugins.item`, id `web-search`) that edits three settings
namespaces: `web` (`searchProvider` / `fetchProvider`), `web-deepseek-api`
(Search/Fetch API count and billing), `web-search-deepseek` (legacy Messages
search). Provider menus read the Host's `web/listProviders` (Remote), list the
official ids first in a fixed order, then registration order, and show each
provider's `title` and localized `description`. For any provider whose id is
not official the page appends the host copy “请在该插件自己的设置中配置”
(`pluginProviderHint`), which is why our card's provider renders with that hint.

Selection semantics (`dsh-web`): a configured id wins; an unregistered id throws
`WEB_PROVIDER_CONFIGURED_MISSING`; no id configured → model-route provider
(`deepseek-official` for DeepSeek routes, `deepseek-search-api` otherwise) →
exactly one usable → otherwise `WEB_PROVIDER_AMBIGUOUS`. Choosing “自动选择”
clears the override. `DSH_WEB_SEARCH_PROVIDER` / `DSH_WEB_FETCH_PROVIDER` feed
the same fields, but **the page renders settings state only**, so an
environment-pinned selection is shown as “自动选择”.

## Finding: bundle patch replaced the whole `web` config

Loader patches replace an entry's `config` object wholesale
(`@deepseek-ai/cordis-plugin-include/src/patch.ts` `applyPatches`: last writer
wins per top-level key). Our bundle patch wrote only `searchProvider: unified`,
so the base bundle's `fetchProvider: http`
(`@deepseek-ai/dsh-base/cordis.patch.yml`) was dropped. With `http` and
`deepseek-fetch-api` both registered and “usable”, an unconfigured fetch
selection resolves to `WEB_PROVIDER_AMBIGUOUS` and `web_fetch` fails. This host
masked it with a systemd drop-in setting `DSH_WEB_FETCH_PROVIDER=http`
(2026-11-06), which is why the picker screenshot shows “自动选择” although
`web_fetch` works. Audit 24 already recorded the root cause; the package never
carried the fix.

## Fix

- `cordis.patch.yml` now restates `fetchProvider: http` next to
  `searchProvider: unified`, preserving the base composition.
- `examples/cordis.patch.yml` and the README install snippet now include both
  keys, with the override rule and how to opt into the DeepSeek Fetch API from
  a later patch layer.
- `tests/bundle-patch.test.js` asserts the `web` row override carries exactly
  `searchProvider` + `fetchProvider` and that the inserted plugin row adds no
  config override.
- Executed composition check: parsed the shipped patch with the loader's own
  YAML reader (`loadOptionalPatches`), applied it with
  `cordis-plugin-include` `applyEntryPatches` over a base `web` row, and printed
  `{"searchProvider":"unified","fetchProvider":"http"}`.

## Not changed

- The fetch provider itself: `http` is the official anonymous fetcher and is
  proxy-aware through `dsh-http-proxy`'s global undici dispatcher; this host has
  no DeepSeek credential, so `deepseek-fetch-api` is not the intended default.
- Adding a fetch provider to this plugin (JS/PDF pages would need a paid reader
  and a new trust boundary) remains a separate product decision.
