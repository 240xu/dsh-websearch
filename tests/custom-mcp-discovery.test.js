// tests/custom-mcp-discovery.test.js — host-connector reuse and endpoint discovery.
//
// A custom search backend used to demand eleven hand-typed fields, five of which
// describe the server's response rather than the operator's intent. These tests
// pin both replacements: a `server` reference resolved from the host's MCP
// connectors, and `mcp-inspect` deriving the tool list, the handshake mode and
// the mapping from the server itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCustomBackends,
  invalidEndpointReason,
  staticHeaders,
  createCustomMcpBackend,
} from "../lib/custom/mcp.js";
import { inferMapping, inferAnyMapping, findResultArray, inspectEndpoint, payloadOf } from "../lib/custom/inspect.js";
import { detectTextRecords, parseTextBlocks, textSourcesFromRecords } from "../lib/custom/text.js";
import { registerInspectRoute } from "../lib/inspect-api.js";
import { resolveHostMcpServer } from "../lib/index.js";

/* ---------------------------------------------------------------- */
/* host connector reuse                                              */
/* ---------------------------------------------------------------- */

/** A manager-shaped ctx: config.servers is a volatile accessor with .get(). */
function managerCtx(servers, { throws = false, listed = [] } = {}) {
  return {
    get(name) {
      if (name !== "mcpManager") return undefined;
      if (throws) throw new Error('cannot get property "connection.authentication" without inject');
      return { config: { servers: { get: () => servers } }, list: () => listed.map((n) => ({ name: n, configured: false })) };
    },
  };
}

test("a connector entry resolves to its url and static headers", () => {
  const ctx = managerCtx({
    team: { transport: "streamable-http", url: "https://mcp.example.com/mcp", headers: { "X-Api-Key": "abc" } },
  });
  assert.deepEqual(resolveHostMcpServer(ctx, "team"), {
    ok: true,
    url: "https://mcp.example.com/mcp",
    headers: { "X-Api-Key": "abc" },
  });
});

test("connector reuse rejects what cannot serve a remote backend", () => {
  const ctx = managerCtx({
    local: { transport: "stdio", command: "node", url: "" },
    insecure: { transport: "streamable-http", url: "http://mcp.example.com/mcp" },
    privateHost: { transport: "streamable-http", url: "https://127.0.0.1/mcp" },
    templated: { transport: "streamable-http", url: "https://mcp.example.com/mcp", headers: { Authorization: "{{credential:TEAM}}" } },
    noUrl: { transport: "streamable-http" },
  });
  const cases = [
    ["local", /stdio/],
    ["insecure", /HTTPS/],
    ["privateHost", /DNS hostname|private host/],
    ["templated", /host template/],
    ["noUrl", /no URL/],
    ["missing", /no host MCP connector named .*configured:/],
  ];
  for (const [name, pattern] of cases) {
    const outcome = resolveHostMcpServer(ctx, name);
    assert.equal(outcome.ok, false, `${name} must not resolve`);
    assert.match(String(outcome.error), pattern);
  }
});

test("an unreadable or absent connector service fails with a fixed message", () => {
  assert.match(String(resolveHostMcpServer(managerCtx({}, { throws: true }), "x").error),
    /not readable from this plugin/);
  assert.match(String(resolveHostMcpServer({ get: () => undefined }, "x").error),
    /no MCP connectors/);
});

test("a server-referencing declaration carries the inherited endpoint and headers", () => {
  const resolved = { ok: true, url: "https://mcp.example.com/mcp", headers: { "X-Api-Key": "abc" } };
  const { defs, errors } = normalizeCustomBackends([
    { id: "team", label: "Team", server: "team", tool: "search", enabled: true },
    { id: "both", label: "Both", server: "team", endpoint: "https://x.example/mcp", tool: "search" },
    { id: "gone", label: "Gone", server: "nope", tool: "search" },
  ], { resolveServer: (name) => (name === "team" ? resolved : { ok: false, error: `no host MCP connector named "${name}"` }) });

  assert.deepEqual(errors.map((e) => /both|gone/.exec(e)?.[0]).filter(Boolean).sort(), ["both", "gone"]);
  assert.equal(defs.length, 1);
  assert.equal(defs[0].endpoint, "https://mcp.example.com/mcp");
  assert.deepEqual(defs[0].headers, { "X-Api-Key": "abc" });
  assert.equal(defs[0].server, "team");
});

test("a plain endpoint declaration still validates like before", () => {
  const { defs } = normalizeCustomBackends([
    { id: "plain", label: "Plain", endpoint: "https://mcp.example.com/mcp", tool: "search", enabled: true },
  ]);
  assert.equal(defs.length, 1);
  assert.equal(defs[0].headers, undefined);
  assert.equal(defs[0].server, "");
  assert.equal(invalidEndpointReason("https://mcp.example.com/mcp"), undefined);
});

test("inherited headers reach the wire without replacing the credential", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { structuredContent: { results: [] } } }), {
      status: 200, headers: { "content-type": "application/json", "mcp-session-id": "s" },
    });
  };
  try {
    const backend = createCustomMcpBackend({
      id: "team", label: "Team", endpoint: "https://mcp.example.com/mcp", tool: "search",
      headers: { "X-Api-Key": "abc" }, authRef: "TEAM_KEY", stateless: true,
      queryArg: "query", limitArg: "max_results", resultsPath: "results",
      urlField: "url", titleField: "title", snippetField: "snippet", dateField: "date", timeoutMs: 5000,
      enabled: true,
    }, { resolveApiKey: async () => "secret" });
    await backend.search({ query: "q", maxResults: 3, filters: {} }, undefined, {}, {});
  } finally {
    globalThis.fetch = original;
  }
  const headers = calls[0].headers;
  assert.equal(headers["X-Api-Key"], "abc", "the connector header must be forwarded");
  assert.equal(headers.Authorization, "Bearer secret", "the credential wins over any inherited header");
});

/* ---------------------------------------------------------------- */
/* mapping inference                                                 */
/* ---------------------------------------------------------------- */

test("inference finds the result array wherever it sits", () => {
  const cases = [
    [{ results: [{ url: "https://a/1", title: "A" }] }, "results"],
    [{ data: { items: [{ link: "https://a/1", name: "A" }] } }, "data.items"],
    [{ web: { pages: [{ href: "https://a/1", headline: "A" }] } }, "web.pages"],
    [[{ url: "https://a/1" }], ""],
    [{ result: { _meta: { x: 1 }, content: [{ url: "https://a/1" }] } }, "result.content"],
  ];
  for (const [payload, path] of cases) {
    const found = findResultArray(payload);
    assert.equal(found?.path, path);
  }
});

test("an array without any http(s) url is not a result list", () => {
  assert.equal(findResultArray({ results: [{ link: "javascript:alert(1)", name: "bad" }] }), undefined);
  assert.equal(findResultArray({ results: [] }), undefined);
  assert.equal(findResultArray({ error: "nope" }), undefined);
});

test("inference names the fields the server actually uses", () => {
  const { mapping, count } = inferMapping({
    data: { items: [
      { link: "https://a.example/1", name: "A", text: "first", date: "2024-01-02" },
      { link: "https://a.example/2", name: "B", text: "second", date: "2024-02-03" },
      { link: "javascript:alert(1)", name: "bad" },
    ] },
  });
  assert.equal(mapping.resultsPath, "data.items");
  assert.equal(mapping.urlField, "link");
  assert.equal(mapping.titleField, "name");
  assert.equal(mapping.snippetField, "text");
  assert.equal(mapping.dateField, "date");
  assert.equal(count, 2, "items whose url is not http(s) do not count");
});

test("inference falls back to conventional keys instead of inventing paths", () => {
  const { mapping } = inferMapping({ results: [{ url: "https://a.example/1" }] });
  assert.equal(mapping.urlField, "url");
  assert.equal(mapping.titleField, "title");
  assert.equal(mapping.snippetField, "snippet");
  assert.equal(mapping.dateField, "date");
});

test("inference refuses arrays it cannot read back", () => {
  // A path through another array cannot be traversed by readField; reporting
  // it made inspect promise a count the saved backend never produced.
  const nested = { groups: [{ hits: [{ url: "https://a.example/1" }, { url: "https://b.example/2" }] }] };
  assert.equal(findResultArray(nested), undefined);
  assert.equal(inferMapping(nested), undefined);
  // Object-nested arrays remain readable and keep working.
  const readable = inferMapping({ data: { items: [{ url: "https://a.example/1" }] } });
  assert.equal(readable.mapping.resultsPath, "data.items");
});

test("payloadOf prefers structuredContent, then JSON, then the raw text", () => {
  assert.deepEqual(payloadOf({ structuredContent: { results: [{ url: "https://a/1" }] } }), { results: [{ url: "https://a/1" }] });
  assert.deepEqual(payloadOf({ content: [{ type: "text", text: "{\"results\":[]}" }] }), { results: [] });
  // A labeled-text server has no JSON at all; handing back the text lets the
  // text detector read it instead of reporting "no mapping".
  assert.equal(payloadOf({ content: [{ type: "text", text: "Title: A\nURL: https://a/1" }] }), "Title: A\nURL: https://a/1");
  assert.equal(payloadOf({ content: [] }), undefined);
});

/* ---------------------------------------------------------------- */
/* endpoint discovery                                                */
/* ---------------------------------------------------------------- */

/** A stub transport: listing and calling, each returning the configured answer. */
function stubTransports({ listAnswers = [], callResult } = {}) {
  const attempts = [];
  return {
    attempts,
    listTools: async (_url, _headers, _signal, options) => {
      attempts.push(options?.skipInitialize === true ? "stateless" : "session");
      const answer = listAnswers[attempts.length - 1];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    callTool: async () => callResult,
  };
}

test("discovery prefers the stateless spelling and reports which mode worked", async () => {
  const transports = stubTransports({
    listAnswers: [["web_search_exa"]],
    callResult: { structuredContent: { result: { content: [{ url: "https://a.example/1", title: "A" }] } } },
  });
  const outcome = await inspectEndpoint(
    { endpoint: "https://mcp.example.com/mcp" },
    { ...transports, signal: AbortSignal.timeout(2000) },
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.stateless, true);
  assert.equal(outcome.tool, "web_search_exa", "a search-shaped tool is picked without asking");
  assert.equal(outcome.mapping.resultsPath, "result.content");
  assert.equal(outcome.count, 1);
  assert.deepEqual(transports.attempts, ["stateless"]);
});

test("a session-only server is retried once and remembered as stateful", async () => {
  const transports = stubTransports({
    listAnswers: [new Error("session required"), ["search"]],
    callResult: { structuredContent: { results: [{ url: "https://a.example/1" }] } },
  });
  const outcome = await inspectEndpoint({ endpoint: "https://mcp.example.com/mcp" }, { ...transports, signal: AbortSignal.timeout(2000) });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.stateless, false);
  assert.deepEqual(transports.attempts, ["stateless", "session"]);
});

test("discovery answers 'pick a tool' instead of guessing among several", async () => {
  const transports = stubTransports({ listAnswers: [["alpha", "beta"]] });
  const outcome = await inspectEndpoint({ endpoint: "https://mcp.example.com/mcp" }, { ...transports, signal: AbortSignal.timeout(2000) });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.tool, undefined);
  assert.match(outcome.note, /pick one of the advertised tools/);
  assert.equal(transports.attempts.length, 1, "no sample call without a tool");
});

test("a requested tool the server does not advertise is reported, not called", async () => {
  let called = 0;
  const outcome = await inspectEndpoint(
    { endpoint: "https://mcp.example.com/mcp", tool: "ghost" },
    {
      listTools: async () => ["search"],
      callTool: async () => { called += 1; return {}; },
      signal: AbortSignal.timeout(2000),
    },
  );
  assert.equal(outcome.ok, true);
  assert.equal(called, 0);
  assert.match(outcome.note, /does not advertise tool "ghost"/);
});

test("discovery rejects an unusable endpoint before touching the network", async () => {
  let touched = 0;
  for (const endpoint of ["http://mcp.example.com/mcp", "https://127.0.0.1/mcp", "https://mcp.example.com/mcp#x"]) {
    const outcome = await inspectEndpoint({ endpoint }, { listTools: async () => { touched += 1; return []; } });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.stage, "endpoint");
  }
  assert.equal(touched, 0);
});

test("a missing credential is reported without listing anything", async () => {
  let touched = 0;
  const outcome = await inspectEndpoint(
    { endpoint: "https://mcp.example.com/mcp", authRef: "TEAM_KEY" },
    { resolveApiKey: async () => undefined, listTools: async () => { touched += 1; return []; } },
  );
  assert.equal(outcome.ok, false);
  assert.equal(outcome.stage, "credential");
  assert.equal(touched, 0);
});

test("staticHeaders rejects templates and non-string values", () => {
  assert.deepEqual(staticHeaders({ "X-Key": "v" }).headers, { "X-Key": "v" });
  assert.equal(staticHeaders({ Authorization: "{{credential:TEAM}}" }).error, "connector header Authorization is a host template — use authRef for that credential instead");
  assert.equal(staticHeaders({ "X-Key": 5 }).error, "connector header X-Key is not a string");
  assert.equal(staticHeaders(undefined).headers, undefined);
  assert.equal(staticHeaders([]).error, "connector headers are not a map");
});

/* ---------------------------------------------------------------- */
/* the route                                                         */
/* ---------------------------------------------------------------- */

function routeHarness(deps) {
  let handler;
  const routes = [];
  registerInspectRoute({
    register(route) { handler = route.handler; routes.push(route); return () => {}; },
  }, { getConnection: () => ({ admit: () => ({}) }), ...deps });
  return { routes, handler };
}

function makeReq(body, { headers = {}, method = "POST" } = {}) {
  const listeners = {};
  const req = {
    method,
    url: "/api/unified-search/mcp-inspect",
    headers: { host: "127.0.0.1:3080", "content-type": "application/json", ...headers },
    on(event, fn) { (listeners[event] ??= []).push(fn); return req; },
    removeListener() { return req; },
    removeAllListeners() { return req; },
    resume() { return req; },
    emit() {
      if (typeof body === "string") {
        for (const fn of listeners.data ?? []) fn(Buffer.from(body));
      }
      for (const fn of listeners.end ?? []) fn();
    },
  };
  return req;
}

function makeRes() {
  return {
    writableEnded: false,
    code: 0,
    payload: undefined,
    writeHead(code) { this.code = code; return this; },
    setHeader() { return this; },
    end(text) { this.payload = text === undefined ? undefined : JSON.parse(text); this.writableEnded = true; return this; },
  };
}

async function callRoute(handler, body, options) {
  const req = makeReq(body, options);
  const res = makeRes();
  handler(req, res);
  await new Promise(setImmediate);
  req.emit();
  for (let i = 0; i < 50 && !res.writableEnded; i++) await new Promise(setImmediate);
  return res;
}

test("the inspect route answers a discovery result over HTTP", async () => {
  const { routes, handler } = routeHarness({
    inspect: async () => ({
      ok: true, endpoint: "https://mcp.example.com/mcp", tools: ["search"], truncated: false,
      stateless: true, tool: "search", mapping: { resultsPath: "results", urlField: "url", titleField: "title", snippetField: "snippet", dateField: "date" }, count: 2,
    }),
  });
  assert.deepEqual(routes.map((r) => r.path), ["/api/unified-search/mcp-inspect"]);
  const res = await callRoute(handler, JSON.stringify({ endpoint: "https://mcp.example.com/mcp" }));
  assert.equal(res.code, 200);
  assert.equal(res.payload.ok, true);
  assert.equal(res.payload.tool, "search");
});

test("the inspect route rejects a malformed body without probing", async () => {
  let probed = 0;
  const { handler } = routeHarness({ inspect: async () => { probed += 1; return { ok: true }; } });
  for (const body of ["not json", "[]", "null", JSON.stringify({})]) {
    const res = await callRoute(handler, body);
    assert.equal(res.code, 400);
    assert.match(String(res.payload.error), /JSON object|endpoint or server is required/);
  }
  assert.equal(probed, 0);
});

test("the inspect route is POST-only and fenced", async () => {
  const { handler } = routeHarness({ inspect: async () => ({ ok: true }) });
  const getRes = await callRoute(handler, undefined, { method: "GET" });
  assert.equal(getRes.code, 405);

  // Structural fence: a non-loopback Host without a host-service verdict.
  const noService = routeHarness({ inspect: async () => ({ ok: true }), getConnection: () => undefined });
  const fenced = await callRoute(noService.handler, JSON.stringify({ endpoint: "https://mcp.example.com/mcp" }), {
    headers: { host: "evil.example" },
  });
  assert.equal(fenced.code, 403);
  assert.deepEqual(fenced.payload, { ok: false, error: "untrusted request" });
});

test("the inspect route resolves a connector name instead of demanding a URL", async () => {
  let seen;
  const { handler } = routeHarness({
    resolveServer: (name) => (name === "team"
      ? { ok: true, url: "https://mcp.example.com/mcp", headers: { "X-Api-Key": "abc" } }
      : { ok: false, error: `no host MCP connector named "${name}"` }),
    inspect: async (request) => { seen = request; return { ok: true, endpoint: request.endpoint, tools: [] }; },
  });
  const ok = await callRoute(handler, JSON.stringify({ server: "team" }));
  assert.equal(ok.code, 200);
  assert.equal(seen.endpoint, "https://mcp.example.com/mcp");
  assert.deepEqual(seen.server, { url: "https://mcp.example.com/mcp", headers: { "X-Api-Key": "abc" } });

  const unknown = await callRoute(handler, JSON.stringify({ server: "nope" }));
  assert.equal(unknown.code, 400);
  assert.match(String(unknown.payload.error), /no host MCP connector named/);

  const both = await callRoute(handler, JSON.stringify({ server: "team", endpoint: "https://mcp.example.com/mcp" }));
  assert.equal(both.code, 400);
  assert.match(String(both.payload.error), /not both/);
});

/* ---------------------------------------------------------------- */
/* labeled-text servers (Exa, TinyFish and friends)                  */
/* ---------------------------------------------------------------- */

test("a labeled-text record list is detected and mapped by label", () => {
  // The exact shape mcp.exa.ai returns from web_search_exa: markdown blocks, not JSON.
  const text = [
    "Title: DeepSeek Harness | Explore the limits of intelligence",
    "URL: https://www.deepseek.com/en/harness/",
    "Published: N/A",
    "Author: N/A",
    "Highlights:",
    "  - Everyday tasks, coding, or your own harness.",
    "  - More text here.",
    "",
    "---",
    "",
    "Title: Second result",
    "URL: https://example.com/2",
    "Published: 2025-01-02",
    "Highlights:",
    "  - A second point.",
  ].join("\n");
  const detected = detectTextRecords(text);
  assert.equal(detected.records.length, 2);
  assert.equal(detected.count, 2);
  assert.deepEqual(detected.mapping, {
    format: "text", resultsPath: "", urlField: "URL", titleField: "Title",
    snippetField: "Highlights", dateField: "Published",
  });
  const sources = textSourcesFromRecords(detected.records, detected.mapping, 5);
  assert.equal(sources.length, 2);
  assert.equal(sources[0].title, "DeepSeek Harness | Explore the limits of intelligence");
  assert.equal(sources[0].snippet, "Everyday tasks, coding, or your own harness.");
  assert.equal(sources[0].publishedAt, undefined, "N/A is not a date");
  assert.equal(sources[1].publishedAt, "2025-01-02");
});

test("prose without a URL-bearing label is not mistaken for a record list", () => {
  assert.equal(detectTextRecords("Just a paragraph.\n\n---\n\nAnother paragraph."), undefined);
  assert.equal(detectTextRecords(""), undefined);
  assert.equal(detectTextRecords("Title: nothing here\nAuthor: nobody"), undefined);
});

test("inferAnyMapping covers both families with one shape", () => {
  const json = inferAnyMapping({ results: [{ url: "https://a/1", title: "A" }] });
  assert.equal(json.mapping.resultsPath, "results");
  assert.equal(json.mapping.format, undefined, "a JSON mapping keeps the schema default");

  const text = inferAnyMapping("Title: T\nURL: https://a/1\nHighlights:\n  - s");
  assert.equal(text.mapping.format, "text");
  assert.equal(text.mapping.urlField, "URL");
  assert.equal(text.count, 1);

  assert.equal(inferAnyMapping("nope"), undefined);
});

test("discovery reads a labeled-text tool through the real payload path", async () => {
  const text = "Title: A\nURL: https://a.example/1\nHighlights:\n  - point";
  const outcome = await inspectEndpoint(
    { endpoint: "https://mcp.example.com/mcp" },
    {
      listTools: async () => ["web_search_exa"],
      callTool: async () => ({ content: [{ type: "text", text }] }),
      signal: AbortSignal.timeout(2000),
    },
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.tool, "web_search_exa");
  assert.equal(outcome.mapping.format, "text");
  assert.equal(outcome.mapping.urlField, "URL");
  assert.equal(outcome.count, 1);
});

test("a custom backend declared as text parses the same blocks at search time", async () => {
  const original = globalThis.fetch;
  const text = "Title: A\nURL: https://a.example/1\nPublished: 2025-03-04\nHighlights:\n  - point one\n\n---\n\nTitle: B\nURL: https://b.example/2\nHighlights:\n  - point two";
  globalThis.fetch = async () => new Response(JSON.stringify({
    jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text }] },
  }), { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "s" } });
  try {
    const backend = createCustomMcpBackend({
      id: "exa-like", label: "Exa-like", endpoint: "https://mcp.example.com/mcp", tool: "search",
      format: "text", stateless: true, authRef: "",
      queryArg: "query", limitArg: "max_results", resultsPath: "",
      urlField: "URL", titleField: "Title", snippetField: "Highlights", dateField: "Published", timeoutMs: 5000,
      enabled: true,
    }, {});
    const { sources } = await backend.search({ query: "q", maxResults: 5, filters: {} }, undefined, {}, {});
    assert.equal(sources.length, 2);
    assert.equal(sources[0].url, "https://a.example/1");
    assert.equal(sources[0].publishedAt, "2025-03-04");
    assert.equal(sources[1].snippet, "point two");
  } finally {
    globalThis.fetch = original;
  }
});

test("a composition-registered connector is explained, not reported missing", () => {
  // This profile contributes open-design and chrome-devtools as `mcp-server-*`
  // rows. They appear in the connector list but never in `config.servers`, so a
  // plain "not found" would look like a typo when the name is visibly correct.
  const ctx = managerCtx({}, { listed: ["open-design", "chrome-devtools"] });
  const outcome = resolveHostMcpServer(ctx, "open-design");
  assert.equal(outcome.ok, false);
  assert.match(String(outcome.error), /registered by a composition row/);
  assert.match(String(outcome.error), /declare an endpoint instead/);

  assert.match(String(resolveHostMcpServer(ctx, "ghost").error), /no connector has been added/);

  const some = managerCtx({ team: { transport: "streamable-http", url: "https://mcp.example.com/mcp" } });
  assert.match(String(resolveHostMcpServer(some, "other").error), /configured: team/);
});

test("discovery suggests a fetch tool when the server exposes one", async () => {
  const transports = stubTransports({
    listAnswers: [["web_search_exa", "web_fetch_exa"]],
    callResult: { structuredContent: { result: { content: [{ url: "https://a.example/1", title: "A" }] } } },
  });
  const outcome = await inspectEndpoint(
    { endpoint: "https://mcp.example.com/mcp" },
    { ...transports, signal: AbortSignal.timeout(2000) },
  );
  assert.equal(outcome.tool, "web_search_exa");
  assert.equal(outcome.fetchToolSuggestion, "web_fetch_exa", "the fetch tool is named so it need not be guessed");

  const searchOnly = await inspectEndpoint(
    { endpoint: "https://mcp.example.com/mcp" },
    { ...stubTransports({ listAnswers: [["search"]], callResult: { structuredContent: { results: [] } } }), signal: AbortSignal.timeout(2000) },
  );
  assert.equal("fetchToolSuggestion" in searchOnly, false, "no fetch tool means no suggestion");
});
