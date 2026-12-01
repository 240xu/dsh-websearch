# 188 — why GitHub fetches failed, and per-host proxy routing (2.41.0)

Reported symptom: `web fetch failed: fetch failed` on GitHub URLs. Reproduced in this
session with `web_fetch` on a `raw.githubusercontent.com` URL, and the cause is the
network path, not the tool.

## Measurements (this host, 2026-12-01)

| Target | Direct | Via 172.30.66.1:1091 | Via 172.30.66.1:1081 |
|---|---|---|---|
| `github.com/` | 200 (2–10 s) | 200 (22 s) | — |
| `api.github.com` | 200 (0.6 s) | — | — |
| `raw.githubusercontent.com` | **TLS stall** (`curl` code 000 after 0.1 s) | **200 (3.9 s)** | 200 (2.8 s) |
| `gist.github.com` | **DNS returns 159.24.3.173 → 20 s timeout** | 302 (5 s) | timeout |
| `codeload.github.com` | 200 but 20 s (borderline) | — | — |

Diagnosis detail for the two broken hosts:

- `raw.githubusercontent.com` resolves to the correct Fastly addresses
  (185.199.108–111.133), and TCP 443 connects, but the TLS handshake never completes —
  the classic SNI-based block. No DNS fix can help.
- `gist.github.com` resolves to `159.24.3.173` and `2001::1`, which are not GitHub —
  DNS poisoning. The request therefore hangs until the 20 s timeout.

## Why the tool reported a bare "fetch failed"

The live instance runs `DSH_WEB_FETCH_PROVIDER=http`, i.e. the official fetch provider,
which uses Node's global `fetch`. That provider has no proxy support (no `proxy`
reference in `dsh-web/lib`), and the service deliberately runs without
`HTTP(S)_PROXY` (a previous drop-in removed them because the WARP exits jittered
between 1.2 s and 11 s). So the request goes direct, hits the blocked host, and undici
reports the unhelpful `TypeError: fetch failed`.

## Fix

The plugin's own fetch provider (`unified-fetch`) runs every request through
`lib/util/egress-fetch.js`, which already honoured the forwarder and the proxy
environment — but a **global** proxy is the wrong trade here (github.com is 22 s
proxied vs 2 s direct). So the transport now supports a per-host map:

```
DSH_EGRESS_HOST_PROXY="githubusercontent.com=http://172.30.66.1:1091,gist.github.com=http://172.30.66.1:1091,gist.githubusercontent.com=http://172.30.66.1:1091"
```

- entries are `host=proxyUrl`, comma separated;
- a bare name matches the host and its subdomains, so `githubusercontent.com` covers
  `raw.githubusercontent.com` and `objects.githubusercontent.com`;
- `NO_PROXY` still wins over the map (it is the explicit exclusion);
- the optional TLS forwarder does not override a host entry (the operator chose a
  route for that host explicitly).

Verified through the real fetch provider, with the map set:

```
200   100000B   1827ms  https://github.com/240xu/dsh-websearch
200     5241B   1102ms  https://api.github.com/repos/240xu/dsh-websearch
200    27677B   4528ms  https://raw.githubusercontent.com/.../README.md
200   100000B  12482ms  https://gist.github.com/
200      577B    648ms  https://example.com/
200   100000B   2157ms  https://registry.npmjs.org/@240xu%2fdsh-websearch
```

Control: the same `raw.githubusercontent.com` fetch without the map fails, reproducing
the reported error.

## Tests

`tests/up-egress-fetch.test.js` grows to 16: a listed host goes through its named
proxy while an unlisted one stays direct; a suffix entry matches subdomains; `NO_PROXY`
overrides the map.

## Deployment note

The live service needs both settings to benefit: `DSH_WEB_FETCH_PROVIDER=unified-fetch`
(otherwise web_fetch keeps using the official provider, which cannot proxy) and
`DSH_EGRESS_HOST_PROXY`. Both were added as a systemd drop-in; the value is
deployment-specific, which is why it is an environment variable next to the existing
`DSH_EGRESS_FORWARDER` rather than a settings-card field.

## What this does not fix

- Hosts that are blocked *and* absent from the map still fail; the map has to name them.
- `gist.github.com` answers in ~12 s through the proxy, so a fetch with a short client
  timeout may still give up.
- The dead forwarder endpoint (`DSH_EGRESS_FORWARDER=http://172.30.0.1:13070/fwd`, no
  listener) is probed and skipped, adding one refused connection on the first request.
