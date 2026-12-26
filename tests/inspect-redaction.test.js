// tests/inspect-redaction.test.js — endpoint discovery must never return raw
// upstream error bodies, echoed credentials, or internal paths to the browser.
//
// Fixtures only: stub MCP transports and a fake inspect route handler.
//
// Run: node --test tests/inspect-redaction.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectEndpoint } from "../lib/custom/inspect.js";
import { registerInspectRoute } from "../lib/inspect-api.js";
import { webErrorFromResponse } from "../lib/util/web-error.js";

const SECRET = "sk-live-SECRET1234567890";

test("inspect result redacts echoed tokens from listing failures", async () => {
  let attempts = 0;
  const outcome = await inspectEndpoint(
    { endpoint: "https://mcp.example.com/mcp" },
    {
      listTools: async () => {
        attempts += 1;
        const body = JSON.stringify({
          error: `Incorrect API key provided: ${SECRET}`,
          authorization: `Bearer ${SECRET}`,
        });
        throw webErrorFromResponse({ status: 401, headers: new Headers() }, body, "MCP tools/list");
      },
      signal: AbortSignal.timeout(2000),
    },
  );
  assert.equal(attempts, 2, "both handshake modes are attempted");
  assert.equal(outcome.ok, false);
  assert.equal(outcome.stage, "list");
  const serialized = JSON.stringify(outcome);
  assert.equal(serialized.includes(SECRET), false, "the echoed credential must not reach the caller");
  assert.match(outcome.error, /401|redacted|MCP/i, "a safe diagnostic remains");
});

test("inspect result redacts echoed tokens and internal paths from sample-call failures", async () => {
  const outcome = await inspectEndpoint(
    { endpoint: "https://mcp.example.com/mcp" },
    {
      listTools: async () => ["search"],
      callTool: async () => {
        const body = `Authorization: Bearer ${SECRET} rejected at /home/deploy/secret/config`;
        throw webErrorFromResponse({ status: 403, headers: new Headers() }, body, "MCP tools/call");
      },
      signal: AbortSignal.timeout(2000),
    },
  );
  assert.equal(outcome.ok, true, "the existing success-with-stage contract is preserved");
  assert.equal(outcome.stage, "call");
  const serialized = JSON.stringify(outcome);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(serialized.includes("/home/deploy"), false, "internal paths are scrubbed");
  assert.match(outcome.error, /403|redacted|MCP/i);
});

function routeHarness(deps) {
  let handler;
  registerInspectRoute({ register(route) { handler = route.handler; return () => {}; } }, {
    getConnection: () => ({ admit: () => ({}) }),
    ...deps,
  });
  return { handler };
}

function makeReq(body = { endpoint: "https://mcp.example.com/mcp" }) {
  const listeners = {};
  const req = {
    method: "POST",
    url: "/api/unified-search/mcp-inspect",
    headers: { host: "127.0.0.1:3080", "content-type": "application/json" },
    on(event, fn) { (listeners[event] ??= []).push(fn); return req; },
    removeListener() { return req; },
    removeAllListeners() { return req; },
    resume() { return req; },
    emit() {
      for (const fn of listeners.data ?? []) fn(Buffer.from(JSON.stringify(body)));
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
    end(text) {
      this.payload = text === undefined ? undefined : JSON.parse(text);
      this.writableEnded = true;
      return this;
    },
  };
}

async function callRoute(handler, body) {
  const req = makeReq(body);
  const res = makeRes();
  handler(req, res);
  await new Promise(setImmediate);
  req.emit();
  for (let i = 0; i < 50 && !res.writableEnded; i++) await new Promise(setImmediate);
  return res;
}

test("the inspect HTTP response redacts secrets in returned outcome errors", async () => {
  const { handler } = routeHarness({
    inspect: async () => ({
      ok: false,
      stage: "list",
      error: `upstream echoed ${SECRET} from /home/user/.dsh/profiles/web/cordis.patch.yml`,
    }),
  });
  const res = await callRoute(handler);
  assert.equal(res.code, 200, "a probe outcome stays a 200 transport response");
  assert.equal(res.payload.ok, false);
  assert.equal(res.payload.stage, "list");
  const serialized = JSON.stringify(res.payload);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(serialized.includes("/home/user"), false, "internal paths are scrubbed");
  assert.match(res.payload.error, /\[redacted\]/);
});

test("the inspect HTTP response redacts secrets in thrown transport errors", async () => {
  const { handler } = routeHarness({
    inspect: async () => {
      throw Object.assign(new Error(`boom ${SECRET} at /opt/dsh/config.yml`), { status: 502 });
    },
  });
  const res = await callRoute(handler);
  assert.equal(res.code, 502);
  const serialized = JSON.stringify(res.payload);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(serialized.includes("/opt/dsh"), false, "internal paths are scrubbed");
  assert.match(res.payload.error, /\[redacted\]/);
});

test("connector-resolution errors are redacted before they reach the response", async () => {
  const { handler } = routeHarness({
    resolveServer: () => ({ ok: false, error: `lookup failed with ${SECRET} at /home/user/connectors.json` }),
    inspect: async () => ({ ok: true }),
  });
  const res = await callRoute(handler, { server: "team" });
  assert.equal(res.code, 400);
  const serialized = JSON.stringify(res.payload);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(serialized.includes("/home/user"), false);
});

test("a resolved connector endpoint with query parameters is not echoed to the browser", async () => {
  const { handler } = routeHarness({
    resolveServer: () => ({
      ok: true,
      url: `https://mcp.example.com/mcp?token=${SECRET}`,
      headers: {},
    }),
    inspect: async (request) => ({
      ok: true,
      endpoint: request.endpoint,
      tools: ["search"],
    }),
  });
  const res = await callRoute(handler, { server: "team" });
  assert.equal(res.code, 200);
  assert.equal(res.payload.ok, true);
  assert.deepEqual(res.payload.tools, ["search"]);
  const serialized = JSON.stringify(res.payload);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(serialized.includes("token="), false);
  assert.equal("endpoint" in res.payload, false);
});
