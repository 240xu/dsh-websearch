# 185 — the trust fence and the keyed wire shapes (2.39.0)

Baseline 2.38.0 (`51f6f39`, 402 tests). Final **423/423**.

> **Correction (2.40.0):** the review in audit 186 found that Mojeek was broken four
> ways and Tavily lost its publish date, that the fence failed open on array headers and
> unexpected `admit` shapes, that `connectionAdmissionView` was dead code, and that bare
> `::1` was not accepted. See audit 187 for the fixes.

## Why this round exists

A per-file coverage run over the suite (`node --test --experimental-test-coverage
tests/*.test.js`) put the whole tree at 82.12% of lines but named two weak spots:

| File | Lines before | What it is |
|---|---|---|
| `lib/trust.js` | 52.97% | the request fence in front of the plugin's HTTP routes |
| `lib/backends/{serper,tavily,brave}.js` | 51.6 / 43.6 / ~70% | keyed search backends |

The fence is the only thing between a loopback caller and the settings route (the
plugin's registered prefix is longer than the kernel's `/api`, and dispatch is
longest-prefix-wins, so the host's own admission check never runs). 53% coverage of
that file is the worst kind of gap: the checks that pass say nothing about the ones
that do not.

## `lib/trust.js` — 53% → 100% lines, 98.84% branches

`tests/trust-fence.test.js` (12) pins, with the real module rather than a replica:

- a plain loopback request passes, and four loopback spellings are accepted;
- a non-loopback `Host`, a `Host` that merely *ends* with a loopback address, and a
  missing `Host` are all rejected — the DNS-rebinding case;
- `Sec-Fetch-Site: cross-site` is rejected even from a loopback page;
- `Origin` must match scheme + host + port (five near-misses covered), `Referer`
  follows the same rule;
- the desktop relay `dsh-app://app` Referer is accepted **only** when no browser
  marker is present, and custom-protocol lookalikes are rejected;
- a mounted `connection` service decides — and when it admits, its answer is final
  (it is the kernel's fence *plus* the browser-auth cookie; re-deriving a weaker
  answer below it would only make the app and the plugin disagree);
- a throwing service is `503`, never a bypass; the pre-0.1.7 `requestRejection`
  spelling is mapped onto the same envelope;
- the admission view follows a service published after load, and wraps a bare
  legacy status instead of reading it as "allow";
- the rejection diagnostic receives fixed fields only, and a throwing logger cannot
  turn a rejection into an allow;
- `isLoopbackHost` accepts the three loopback names and refuses `0.0.0.0`, `::`,
  RFC1918 and named hosts — that is the decision that stops the forward listener
  from binding a routable interface.

Two of my first assertions were wrong and the code was right; both are recorded as
comments rather than worked around: (1) a mounted Host that admits is authoritative,
so the replica does not run below it; (2) the admission view returns `{rejection}`
envelopes, which is why `rejectionFor` unwraps them.

## Keyed backends against local fake APIs

These five backends have never been called against the real services (no keys on
this host), so their wire shape was only pinned through the parse functions alone.
`tests/keyed-backends-fakes.test.js` (9) drives the whole `search()` path against a
local HTTP server and asserts what a documented-shaped payload becomes:

- **brave** — `GET` with `q`, `X-Subscription-Token`, `web.results`, and the rule
  that Brave's human-text `age` ("3 days ago") must not become `publishedAt` while an
  ISO date does;
- **serper** — `POST` with `X-API-KEY`, body `{q, num}`, `organic` **and** `news`
  merged in order;
- **tavily** — Bearer header, `answer` stays in `content` (a generated answer is not
  a citeable source) and snippets are bounded to 500;
- **mojeek** — `GET` with a Bearer header and **no key anywhere in the URL**;
- **perplexity** — `POST` with `{query, max_results}` and non-http URLs dropped;
- error mapping — 429 carries `rateLimited` + `retryAfter` (breaker input), 402 is
  `QUOTA`, and 403 is deliberately **not** quota so a bad key cannot cool a backend;
- a missing credential fails before any dial;
- **the request log never carries the credential** — `recordRequest` feeds the
  settings page's telemetry, so it is asserted across all five backends that the
  serialized entry cannot contain the key.

No product defect surfaced: the fence and the five backends behaved as documented.
This release is the evidence that they do, and the guard against the next refactor.

## Backlog re-checked (all already implemented)

The items I had listed as outstanding were verified against the code rather than
carried forward:

| Item | Reality |
|---|---|
| no-store (`cacheTtl: 0`) | fixed in 2.37.0, matrix test `tests/cache-window-matrix.test.js` |
| `allowPrivate` for self-hosted backends | not needed: `lib/util/base-url.js` already allows loopback and RFC1918 over plain HTTP, and blocks link-local/metadata; `tests/base-url.test.js` pins it |
| forwarder `502` + `x-sidecar-error` | implemented in `lib/util/egress-fetch.js` and pinned by `tests/up-egress-fetch.test.js` (14 tests) |
| live custom MCP server | covered by the local MCP HTTP server in the custom-backend tests |

## One unexplained failure

While writing this audit a single full-suite run reported `pass 422 / fail 1` and the
failing test's output did not survive the pipe that filtered it. It has not reproduced
in **38 subsequent full-suite runs** (10 default concurrency, 8 with
`--test-concurrency=1`, 20 with per-run logs kept) nor in 25 runs of the two new files.
Recorded here rather than rounded off: the flake is real until it is either reproduced
or explained, and the next occurrence should keep the unfiltered output.

## Not covered

- No live calls to Brave/Serper/Tavily/Mojeek/Perplexity: there are no keys on this
  host. The fake servers encode each vendor's documented request and response shape;
  if a vendor changes that shape, these tests will not notice.
- `lib/health.js` (73%) and `lib/history.js` (77%) remain the next-lowest files;
  both are diagnostic surfaces rather than request paths.
