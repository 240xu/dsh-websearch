Test-only self-signed certificate for `tests/up-egress-fetch.test.js`.

- CN/SAN: `example.test`, validity limited to the test fixture.
- Never trusted by the product or a browser; the test sets
  `NODE_TLS_REJECT_UNAUTHORIZED=0` only around the local CONNECT tunnel.
- Not published: `tests/` is outside the npm `files` whitelist.
