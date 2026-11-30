# 173 — a mistyped custom-backend tool now names the alternatives (2.28.0)

Baseline 2.27.0 (`d66749b`, 366 tests). Final **371/371**.

## The defect

`customBackends[].tool` is a free-form name the user types into a profile. Typing
it wrong produced:

```
WEB_PROVIDER_ERROR: MCP error -32602: Invalid params
```

That names neither the cause nor the fix. The declaration validator
(`normalizeCustomBackends`) checks the *shape* of the tool name — `[A-Za-z0-9_.-]`,
1–80 chars — but shape cannot tell whether the server has a tool by that name; only
the server knows.

## The change

Two additions, no new configuration:

1. **`mcpListTools`** in `lib/util/mcp-client.js` — a `tools/list` call over the
   same transport, session and credential handling as `tools/call`.
2. **`isUnknownToolError`** — recognises the ways servers report a missing tool
   (`-32602`, "Unknown tool", "tool not found", "no such tool", "unrecognized
   tool", "invalid tool"). It is checked on both the thrown error and an
   `isError` tool result.

When the predicate matches, the custom backend probes the tool list and appends
`— available tools: search, fetch, crawl (+3 more)` (first eight names) to the
error. Design choices:

- **Probe only on failure**, never on the happy path: a working search costs
  nothing extra.
- **Cache the probe** per endpoint + credential ref for 10 minutes, so a typo
  costs one extra request, not one per search. The cache also stores a failed
  probe's absence by simply not caching — a repeated failure retries, which is
  right because the user may have just fixed the server.
- **The probe never replaces the original error.** A probe failure returns "" and
  the original message stands; the hint is advice, not a precondition.
- The probe must run **before** the typed `WebError` is re-thrown. The first
  implementation re-threw early and silently never probed — caught by the
  integration test, not by review.

## Tests

`tests/custom-mcp-tools.test.js` (5):

- the predicate splits tool-name failures from transport failures (429, timeout,
  internal error stay unprobed);
- the hint formats and marks truncation;
- a real local MCP endpoint (initialize + `tools/call` error + `tools/list`)
  returns the alternative names, and two failures produce **one** `tools/list`
  and two `tools/call` requests — the cache assertion;
- a non-tool failure issues no probe;
- a throwing probe leaves the original error untouched.

The integration test clears `HTTP_PROXY`/`HTTPS_PROXY` for its own scope and
restores them, because `egressFetch` otherwise tunnels localhost through the
proxy.

## Not covered

- The probe reports names only, not argument schemas. A wrong *argument* name
  still fails with the server's own message; mapping schemas would need a
  separate opt-in surface.
- Servers that answer `tools/list` with a paged cursor return the first page only.
