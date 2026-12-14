// tests/health-route.test.js — the read-only health surface.
//
// The route is registered on the late-mounted webServer and shares the trust
// fence with the kernel's own /api routes. Two behaviours matter beyond the
// JSON body: it must never probe a backend (quota safety) and it must never
// echo credential material.
//
// Run: node --test tests/health-route.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHealthReport, registerHealthRoute } from "../lib/health.js";

const BACKENDS = {
  exa: { id: "exa", requiresCredential: false },
  brave: { id: "brave", requiresCredential: true },
  firecrawl: { id: "firecrawl", requiresCredential: false },
};

const OPTS = {
  enabledBackends: ["exa", "brave", "custom:team"],
  numResults: 8,
  backends: {
    exa: { requiresKey: false },
    brave: { requiresKey: true, optionalKey: false, metered: false },
    firecrawl: { requiresKey: false, optionalKey: true, metered: true },
  },
};

function healthMap(entries = {}) {
  return new Map(Object.entries(entries));
}

function report(entries, opts = OPTS, backends = BACKENDS) {
  return buildHealthReport({
    resolveOptions: () => opts,
    backends,
    getBackendHealth: () => healthMap(entries),
  });
}

/** Minimal IncomingMessage stand-in for the fence and method checks. */
function req({ method = "GET", host = "127.0.0.1:3080", headers = {} } = {}) {
  return { method, url: "/api/unified-search/health", headers: { host, ...headers } };
}

function res() {
  return {
    writableEnded: false,
    code: 0,
    payload: null,
    headers: {},
    writeHead(code, headers) { this.code = code; Object.assign(this.headers, headers ?? {}); return this; },
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
    end(text) {
      try { this.payload = JSON.parse(text); } catch { this.payload = text; }
      this.writableEnded = true;
      return this;
    },
  };
}

/** webServer stub that records registrations and can be made to fail. */
function webServer({ failOnCall } = {}) {
  const registered = [];
  return {
    registered,
    register(route) {
      if (registered.length + 1 === failOnCall) throw new Error("duplicate route");
      registered.push(route);
      return () => { registered.splice(registered.indexOf(route), 1); };
    },
  };
}

test("the report counts enabled/keyless backends and exposes breaker classification", () => {
  const body = report({
    exa: { ok: true, at: 1000, ms: 12, count: 5, lastOkAt: 1000 },
    brave: { ok: false, at: 1100, ms: 40, error: "brave API error (HTTP 402)", rateLimited: true, failCount: 2, cooledUntil: 0 },
    firecrawl: { ok: false, at: 1200, ms: 30, error: "needs a key", keylessRejected: true },
  });
  assert.equal(body.ok, true);
  assert.equal(body.enabled, 2, "exa + brave are enabled; custom:team is not in the registry");
  assert.equal(body.keyless, 1, "only exa is keyless among enabled backends");
  assert.equal(body.requestedMaxResults, 8);
  const exa = body.backends.find((b) => b.id === "exa");
  assert.equal(exa.reachable, true);
  assert.equal(exa.lastOk, 1000);
  const brave = body.backends.find((b) => b.id === "brave");
  assert.equal(brave.rateLimited, true);
  assert.equal(brave.reachable, false);
  assert.equal(brave.lastError, "brave API error (HTTP 402)");
  assert.equal(brave.cooledUntilMs, null, "a zero cooldown is not reported as cooling");
  const firecrawl = body.backends.find((b) => b.id === "firecrawl");
  assert.equal(firecrawl.keylessRejected, true);
  assert.equal(firecrawl.metered, true);
  assert.equal(firecrawl.optionalKey, true);
});

test("a never-probed backend reports null rather than a guessed state", () => {
  const body = report({});
  for (const entry of body.backends) {
    assert.equal(entry.reachable, null);
    assert.equal(entry.lastOk, null);
    assert.equal(entry.lastError, null);
  }
});

test("custom backends appear with the same redacted telemetry", () => {
  const opts = {
    ...OPTS,
    enabledBackends: ["custom:team"],
    backends: { ...OPTS.backends, "custom:team": {} },
    // buildHealthReport reads declared custom backends from the resolved options.
    customBackends: [{ id: "team", authRef: "", enabled: true }],
  };
  const body = buildHealthReport({
    resolveOptions: () => opts,
    backends: BACKENDS,
    getBackendHealth: () => healthMap({
      "custom:team": { ok: false, at: 10, error: "custom backend Team: credential TEAM_KEY is not configured", credentialMissing: true },
    }),
  });
  const entry = body.backends.find((b) => b.id === "custom:team");
  assert.equal(entry.custom, true);
  assert.equal(entry.keyless, true, "an empty authRef is a keyless custom backend");
  assert.equal(entry.credentialMissing, true);
  assert.equal(entry.enabled, true);
});

test("a credential-shaped error is truncated and never returned verbatim", () => {
  const body = report({
    brave: {
      ok: false, at: 5, ms: 9,
      error: "brave API error (HTTP 401): key sk-live-ABCDEFGHIJKLMNOP1234567890 rejected, please rotate sk-live-ABCDEFGHIJKLMNOP1234567890",
    },
  });
  const entry = body.backends.find((b) => b.id === "brave");
  assert.ok(entry.lastError.length <= 120);
  assert.equal(entry.lastError.includes("sk-live-ABCDEFGHIJKLMNOP1234567890"), false);
});

test("the route answers GET with the report and rejects other methods with 405", () => {
  const ws = webServer();
  registerHealthRoute(ws, {
    resolveOptions: () => OPTS,
    backends: BACKENDS,
    getBackendHealth: () => healthMap({}),
    getConnection: () => ({ admit: () => ({}) }),
  });
  assert.equal(ws.registered[0].path, "/api/unified-search/health");
  const get = res();
  ws.registered[0].handler(req(), get);
  assert.equal(get.code, 200);
  assert.equal(get.payload.ok, true);
  assert.equal(get.headers["cache-control"], "no-store", "health payload must not be cached");
  const post = res();
  ws.registered[0].handler(req({ method: "POST" }), post);
  assert.equal(post.code, 405);
  assert.equal(post.payload.ok, false);
  assert.equal(post.headers.allow, "GET, HEAD", "405 must name the allowed method");
});

test("the host admission fence decides the status when it rejects", () => {
  const ws = webServer();
  registerHealthRoute(ws, {
    resolveOptions: () => OPTS,
    backends: BACKENDS,
    getBackendHealth: () => healthMap({}),
    getConnection: () => ({ admit: () => ({ rejection: 401 }) }),
  });
  const denied = res();
  ws.registered[0].handler(req(), denied);
  assert.equal(denied.code, 401);
  assert.equal(denied.payload.ok, false);
});

test("a non-loopback Host is rejected by the structural fence", () => {
  const ws = webServer();
  registerHealthRoute(ws, {
    resolveOptions: () => OPTS,
    backends: BACKENDS,
    getBackendHealth: () => healthMap({}),
    getConnection: () => undefined,
  });
  const denied = res();
  ws.registered[0].handler(req({ host: "evil.example:3080" }), denied);
  assert.ok(denied.code >= 400 && denied.code < 500, `expected a 4xx, got ${denied.code}`);
});

test("a report failure becomes a 500 rather than an unhandled throw", () => {
  const ws = webServer();
  registerHealthRoute(ws, {
    resolveOptions: () => { throw new Error("options unavailable"); },
    backends: BACKENDS,
    getBackendHealth: () => healthMap({}),
    getConnection: () => ({ admit: () => ({}) }),
  });
  const failed = res();
  ws.registered[0].handler(req(), failed);
  assert.equal(failed.code, 500);
  assert.equal(failed.payload.ok, false);
  assert.match(String(failed.payload.error), /options unavailable/);
});

test("a composition without webServer registers nothing", () => {
  assert.deepEqual(registerHealthRoute(undefined, {}), []);
  assert.deepEqual(registerHealthRoute({}, {}), []);
});

test("building a report probes nothing", () => {
  let touched = 0;
  const backend = {
    id: "exa",
    available: () => { touched += 1; return true; },
    search: async () => { touched += 1; throw new Error("probed"); },
  };
  const body = buildHealthReport({
    resolveOptions: () => ({ ...OPTS, backends: { exa: { requiresKey: false } } }),
    backends: { exa: backend },
    getBackendHealth: () => healthMap({}),
  });
  assert.equal(touched, 0, "the health surface must never probe a backend");
  assert.equal(body.backends.length, 1);
});
