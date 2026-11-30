# 175 — optional reader fallback for PDF and binary pages (2.29.0)

Baseline 2.28.0 (`86c51b8`, 371 tests). Final **375/375**.

## The gap

`web_fetch` decodes HTML, plain text, JSON and XML. Anything else fails:

```
WEB_UNSUPPORTED_CONTENT_TYPE: unsupported content type "application/pdf" — web_fetch returns text only;
look for an HTML version of the same page …
```

The hint (2.27.0) made the failure actionable, but research reading is full of
PDFs — release notes, whitepapers, standards, security advisories. Every one of
them was a hard stop for the agent.

## The change

An **opt-in** text-extraction fallback:

| Setting | Default | Meaning |
|---|---|---|
| `readerFallback` | `false` | when a page cannot be decoded, ask a reader service for plain text |
| `readerBaseURL` | `https://r.jina.ai` | reader base; must pass the same `invalidBaseURL` trust gate as every other endpoint |

Off by default because enabling it sends the **target URL** to a third party.
That is a deployment decision, not something a plugin should make silently.

Flow: unsupported content type → cancel the open body → validate the reader base
→ `GET {base}/{target}` → return `body.kind: "text"`. The text is prefixed with
`[extracted by reader from application/pdf; layout, tables and images are
omitted]` so the model can tell extraction from the page itself, and it is capped
by the same `maxBodyChars` as any other fetch.

Failure handling:

- reader returns non-2xx or throws → the **original** unsupported-content error
  stands, with `(reader fallback also failed: …)` appended. The caller never has
  to reconcile two errors.
- reader base fails the trust gate → `WEB_PROVIDER_ERROR: reader base URL is
  invalid: …`. Failing loud beats silently behaving as if the setting were off.
- the fallback is read per request through `resolveReader`, so toggling the
  setting applies on the next fetch without restarting the plugin.

## Tests

`tests/web-fetch-provider.test.js` (14, four new) with one local server serving
both the PDF and the extraction route:

- enabled → returns `kind: "text"`, carries the extraction marker and the body;
- default and disabled → still `WEB_UNSUPPORTED_CONTENT_TYPE`;
- reader 503 → original error retained, fallback named;
- `http://reader.example` base → rejected by the trust gate.

Live check against the real service (egress proxy, dummy PDF):

```
OK 200 text "[extracted by reader from application/pdf; layout, tables and images are omitted]
Title: dummy.pdf
URL Source: https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf"
```

The public `r.jina.ai` endpoint answered without a key. That is a vendor
convenience, not a contract: users who depend on the fallback should point
`readerBaseURL` at a service they control.

## Regression check

The fallback is off by default, so the model-facing path should be unchanged. Two
conditions, three tasks, two repetitions each, reader left off
(`eval/regress-2.29.0-balanced.json`, `eval/regress-2.29.0-thorough.json`):

| Condition | supported/answer | fabricated | zero-citation | hosts |
|---|---|---|---|---|
| `balanced` | 4.67 (gate: 3.67) | 0 (gate: 2) | 0 | 8.3 |
| `thorough` | 3.00 (gate: 2.50) | 1 (gate: 0) | 0 | 11.5 |

Both conditions moved inside the run-to-run spread measured across the earlier
gates, and the fabricated count moved in both directions (0→1, 2→0), so this is
noise rather than a regression. Recorded as such, not as an improvement.

## Settings surface

Both fields are in the card's Advanced section (`PDF/二进制页面兜底` and
`reader 服务地址`), the reader URL disabled until the toggle is on. The coverage
gate learned one exception: `readerBaseURL` matches the `<id>BaseURL` family by
shape but configures the fetch reader, not a search backend.

## Not covered

- Only the URL is sent, never the query or credentials — but a private or
  authenticated PDF is still fetched by the reader as an anonymous client, so
  paywalled and signed-in documents do not work.
- Extraction quality is the reader's; tables usually flatten and images are lost,
  which the prefix warns about.
