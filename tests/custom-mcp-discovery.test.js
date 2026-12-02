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
import { inferMapping, findResultArray, inspectEndpoint, payloadOf } from "../lib/custom/inspect.js";
import { registerInspectRoute } from "../lib/inspect-api.js";
import { resolveHostMcpServer } from "../lib/index.js";

/* ---------------------------------------------------------------- */
/* host connector reuse                                              */
/* ---------------------------------------------------------------- */

/** A manager-shaped ctx: config.servers is a volatile accessor with .get(). */
function managerCtx(servers, { throws = false } = {}) {
  return {
    get(name) {
      if (name !== "mcpManager") return undefined;
      if (throws) throw new Error('cannot get property "connection.authentication" without inject');
      return { config: { servers: { get: () => servers } } };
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
    ["missing", /no host MCP connector named/],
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

test("payloadOf reads structuredContent before JSON text", () => {
  assert.deepEqual(payloadOf({ structuredContent: { results: [{ url: "https://a/1" }] } }), { results: [{ url: "https://a/1" }] });
  assert.deepEqual(payloadOf({ content: [{ type: "text", text: "{\"results\":[]}" }] }), { results: [] });
  assert.equal(payloadOf({ content: [{ type: "text", text: "not json" }] }), undefined);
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
