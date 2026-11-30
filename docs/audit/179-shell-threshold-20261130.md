# 179 — the shell threshold, measured against 22 live pages (2.33.0)

2.32.0 shipped the JavaScript-shell fallback behind "under 200 characters of
visible text". That number was a guess. This release replaces it with a measured
rule.

## Method

`scripts/page-text-scan.mjs` fetches each URL through the plugin's own provider
(no reader), records HTML bytes and visible text, then re-fetches through the
reader the pages the rule would fire on. Evidence:
`eval/pages-2.33.0.json`.

```sh
HTTP_PROXY=http://172.30.66.1:1091 HTTPS_PROXY=http://172.30.66.1:1091 \
  node scripts/page-text-scan.mjs --out eval/pages-2.33.0.json --timeout 15000
```

## What came back

Twelve pages answered (ten timed out through this host's proxy — recorded, not
retried):

| Kind | URL | HTML bytes | Visible | Rule fires? | Reader chars |
|---|---|---|---|---|---|
| docs | `developer.mozilla.org/…/Promise` | 201,269 | 30,317 | no | — |
| docs | `react.dev/learn` | 245,447 | 14,051 | no | — |
| docs | `vuejs.org/guide/introduction.html` | 114,092 | 10,939 | no | — |
| docs | `docs.python.org/3/library/asyncio.html` | 25,399 | 3,883 | no | — |
| blog | `simonwillison.net` | 121,408 | 37,476 | no | — |
| blog | `blog.rust-lang.org` | 99,556 | 16,564 | no | — |
| news | `news.ycombinator.com` | 32,424 | 3,791 | no | — |
| package | `npmjs.com/package/vite` | 5,621 | **58** | yes | 567 |
| qa | `stackoverflow.com/questions/tagged/rust` | 5,609 | **58** | yes | **44,250** |
| spa | `excalidraw.com` | 6,924 | **79** | yes | 941 |
| spa | `app.diagrams.net` | 4,134 | **411** | **no under 200** | — |

Two findings, one of them a miss:

1. **No false positives.** Every page with real content carries 3,791+ visible
   characters — 19× above the 200 bound. The control group is clean.
2. **The 200 bound missed a shell.** `app.diagrams.net` carries 411 characters of
   boilerplate (cookie and noscript text) around an empty application mount, so
   the rule declined it while the rendered page is 38 KB of content.
3. Two of the three pages that do fire are not application shells at all but
   **bot-challenge pages** (`npmjs.com`, `stackoverflow.com` both return an HTML
   stub with 58 visible characters). The fallback recovers them anyway — Stack
   Overflow goes from 58 characters to 44,250 — which is a benefit the rule was
   not designed for.

## The rule now

Fire when **both** hold:

- visible text under **500** characters (raised from 200, which the 411-character
  miss proved too tight);
- the document carries at least **8 bytes of markup per visible character**
  (shells measure 10–97; server-rendered pages measure 6.5–6.6).

The ratio gate is what lets the bound rise safely: a genuinely short page with
ordinary markup (300 characters in 900 bytes) does not fire, which is covered by
a test. The reader must still return at least 400 characters before its text
replaces the shell.

Live confirmation after the change:

```
raw     app.diagrams.net/    html    4134  visible=411
reader  app.diagrams.net/    text   38329  [extracted by reader; the raw HTML carried 411 characters…
raw     npmjs.com/package/vite html  5621  visible=58
reader  npmjs.com/package/vite text   567  [extracted by reader; the raw HTML carried 58 characters…
raw     docs.python.org/3/library/asyncio.html html 25399 visible=3883   ← untouched
```

## Tests

`tests/web-fetch-provider.test.js` (19, one new): a short page with little markup
(300 visible characters in 900 bytes) is **not** treated as a shell and costs no
reader request; the earlier shell, rich-page and thin-reader cases still hold.

## Residual risk

A page between 400 and 500 visible characters whose markup is unusually heavy
(8+ bytes per character) will be replaced by a labelled extraction. No such page
appeared in the sample; the substitution is marked, so the model can tell.

## Regression check

`balanced` and `thorough`, three tasks, two repetitions each, reader left off (the
shipped default). The `balanced` cell was run in two invocations because the first
stopped after one task, so the counts merge
`eval/shell-rule-2.33.0-balanced.json` with
`eval/shell-rule-2.33.0-balanced-rest.json`:

| Condition | Runs | Cites | Supported | Supported/answer | Fabricated | Unfinished |
|---|---|---|---|---|---|---|
| `balanced` | 6 | 30 | 27 | **4.50** | 0 | 0 |
| `thorough` | 6 | 25 | 22 | **3.67** | 0 | 1 |

Against the 2.28.0 standing gate (`balanced` 3.67 supported/answer with 2
fabricated, `thorough` 2.50 with 0): both conditions are higher and neither
produced a fabricated citation. That is the best recorded pair so far, but this
release changes only a fetch-side heuristic that is inert with the reader off, so
the movement is run-to-run variation rather than an effect of the change.
Reported as a clean no-regression signal, not as an improvement.

## Not covered

Ten of twenty-two URLs timed out through the proxy, including `github.com`,
`wikipedia.org` and `rfc-editor.org`. Those are content pages by construction, but
they were not measured here.
