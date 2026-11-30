# 178 — JavaScript-rendered pages returned a shell; the reader now fills it (2.32.0)

Baseline 2.31.0 (`ce079ba`, 383 tests). Final **387/387**.

## The gap

`web_fetch` decodes HTML but does not run JavaScript, which is correct and cheap.
The failure mode that produced was silent rather than loud: a single-page app
answers `200 text/html` with a document full of markup and **almost no text**, so
the fetch succeeds and hands the model an unusable shell.

Measured against live pages through this host's egress proxy:

| URL | HTML bytes | Visible text |
|---|---|---|
| `https://excalidraw.com/` | 6,924 | **79** |
| `https://app.diagrams.net/` | 4,134 | 431 |
| `https://www.figma.com/` | — | timeout (proxy) |
| `https://linear.app/` | — | timeout (proxy) |
| `https://tailwindcss.com/docs/installation` | — | timeout (proxy) |

Six thousand bytes of markup and seventy-nine characters of text is a shell: no
error, no hint, nothing the model can cite.

## The change

The existing reader fallback (2.29.0) covered binary formats. It now also covers
the shell case, with two guards that keep it from firing on good pages:

1. **Only when the HTML carries under 200 characters of visible text** — scripts
   and styles are stripped before counting (`visibleTextLength`). A page with
   real content is never sent to a third party.
2. **Only when the reader returns at least 400 characters** — a thin answer is
   not an improvement, so the original shell is returned instead.

The substituted text is labelled:
`[extracted by reader; the raw HTML carried 79 characters of text because the page renders with JavaScript]`.
A reader failure is swallowed: a successful fetch never becomes an error because
the optional fallback failed.

Live check on the clearest case: `excalidraw.com` raw 6,924-byte HTML (79 visible
characters) → reader text of 941 characters with the marker.

## Tests

`tests/web-fetch-provider.test.js` (18, four new):

- a shell is replaced by the reader's rendered text (kind becomes `text`);
- a text-rich page **is not** sent to the reader (asserts zero reader hits);
- a reader answering fewer than 400 characters leaves the shell in place;
- `visibleTextLength` ignores script and style bodies.

## Regression check

Fetch behaviour is model-visible, so the standing-gate protocol applies. Two
conditions × three tasks × two repetitions with the reader **off** (the default),
i.e. the shipped configuration:

`eval/shell-2.32.0-balanced.json`, `eval/shell-2.32.0-thorough.json`:

| Condition | Runs | Cites | Supported | Supported/answer | Fabricated | Unfinished |
|---|---|---|---|---|---|---|
| `balanced` | 6 | 32 | 22 | 3.67 | 2 | 1 |
| `thorough` | 6 | 19 | 11 | 1.83 | 2 | 2 |

This run was **degraded, not clean**: four of twelve runs hit the 120 s run
timeout and answered with the abort text (one `balanced`, two `thorough`, plus a
zero-citation `balanced` run that still finished). The upstream gateway was slow
through this window — the same pages that answered in 40 s earlier took 80–120 s.

Against the 2.28.0 gate (`balanced` 3.67 supported/answer, 2 fabricated;
`thorough` 2.50, 0 fabricated) the numbers are: `balanced` identical on
supported/answer and identical on fabricated; `thorough` lower on both. With two
unfinished runs in `thorough` and a 120 s timeout doing the deciding, this cannot
separate the fetch change from the upstream slowdown. It is recorded as
inconclusive rather than as a regression or a pass.

The unit tests are the load-bearing evidence for this release: the four new cases
pin the shell-detection and substitution behaviour deterministically, including
that a text-rich page costs no second request.

## Settings

The existing `readerFallback` toggle now covers both cases; its description and
the card hint say so. No new Config field, so the coverage gate is unchanged.

## Not covered

- Paywalled or signed-in pages: the reader fetches as an anonymous client.
- Pages whose shell exceeds 200 characters of boilerplate text (cookie banners,
  noscript warnings) stay classified as content. `app.diagrams.net` at 431
  characters is one such page: it is not sent to the reader even though the
  rendered page is far richer.
- The threshold is a heuristic constant, not a setting: tuning it per deployment
  is not worth another field.
