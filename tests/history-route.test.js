// tests/history-route.test.js — the append-only search history and its routes.
//
// Both routes share the trust fence with the kernel's /api routes; the clear
// route is serialised behind the same write chain as record() so a pending
// append cannot resurrect an entry after a clear.
//
// Run: node --test tests/history-route.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHistoryStore,
  registerHistoryRoutes,
  toBackendObservability,
  HISTORY_MAX_ENTRIES,
} from "../lib/history.js";
import { resolveStorePaths } from "../lib/store-paths.js";

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function store(options = {}) {
  const home = mkdtempSync(join(tmpdir(), "dsh-history-"));
  dirs.push(home);
  const paths = resolveStorePaths({ DSH_HOME: home }, home);
  return {
    home,
    paths,
    dir: paths.historyDir,
    store: createHistoryStore({
      dir: paths.historyDir,
      legacyFile: join(paths.cacheRoot, "history.json"),
      ...options,
    }),
  };
}

function req({ method = "GET", host = "127.0.0.1:3080", headers = {} } = {}) {
  return {
    method, url: "/api/websearch/history", headers: { host, ...headers },
    resumeCalls: 0,
    resume() { this.resumeCalls += 1; return this; },
  };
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

function webServer() {
  const registered = [];
  return {
    registered,
    register(route) { registered.push(route); return () => { registered.splice(registered.indexOf(route), 1); }; },
  };
}

test("record keeps the newest first and caps the ring", async () => {
  const { store: s } = store({ maxEntries: 3 });
  for (const query of ["a", "b", "c", "d"]) await s.record({ query, resultCount: 1, backendsOk: 1, backendsTotal: 2, time: 1 });
  assert.deepEqual(s.list().map((e) => e.query), ["d", "c", "b"]);
  assert.equal(s.list().length, 3);
});

test("concurrent records do not lose updates", async () => {
  const { store: s } = store({ maxEntries: 50 });
  await Promise.all(Array.from({ length: 12 }, (_, i) => s.record({ query: `q${i}`, resultCount: 0, backendsOk: 0, backendsTotal: 1, time: i })));
  assert.equal(s.list().length, 12);
  assert.equal(s.list().every((e) => typeof e.query === "string"), true);
});

test("a pending append cannot resurrect an entry after clear", async () => {
  const { store: s } = store();
  const pending = s.record({ query: "late", resultCount: 0, backendsOk: 0, backendsTotal: 1, time: 1 });
  await s.clear();
  await pending;
  assert.deepEqual(s.list(), []);
});

test("the stored file exists and the payload is minimal", async () => {
  const { dir, store: s } = store();
  await s.record({ query: "secret-query", resultCount: 2, backendsOk: 1, backendsTotal: 2, time: 5 });
  const file = join(dir, "history.json");
  assert.equal(existsSync(file), true);
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(raw[0]).sort(), ["backendsOk", "backendsTotal", "query", "resultCount", "time"]);
});

test("the stored history file is owner-only on POSIX", {
  skip: process.platform === "win32" ? "Windows does not enforce POSIX file mode bits" : false,
}, async () => {
  const { dir, store: s } = store();
  await s.record({ query: "secret-query", resultCount: 2, backendsOk: 1, backendsTotal: 2, time: 5 });
  const file = join(dir, "history.json");
  assert.equal(existsSync(file), true);
  assert.equal(statSync(file).mode & 0o077, 0, "history must not be group/world readable");
});

test("toBackendObservability projects health without error strings", () => {
  const health = new Map([
    ["exa", { ok: true, at: 10, ms: 12, lastOkAt: 10 }],
    ["brave", { ok: false, at: 20, ms: 30, error: "secret sk-live-ABC", failCount: 2, cooledUntil: 0 }],
  ]);
  const out = toBackendObservability(health, 100);
  const exa = out.find((b) => b.id === "exa");
  assert.equal(exa.ok, true);
  assert.equal(exa.ms, 12);
  const brave = out.find((b) => b.id === "brave");
  assert.equal(brave.ok, false);
  assert.equal(brave.failCount, 2);
  assert.equal(JSON.stringify(out).includes("sk-live-ABC"), false, "observability carries no error text");
});

test("GET returns entries + backend observability; other methods are rejected", () => {
  const ws = webServer();
  registerHistoryRoutes(ws, {
    getStore: () => ({ list: () => [{ query: "q", time: 1 }], clear: () => Promise.resolve() }),
    getBackendHealth: () => new Map([["exa", { ok: true, at: 1, ms: 2 }]]),
    getConnection: () => ({ admit: () => ({}) }),
  });
  const getRoute = ws.registered.find((r) => r.path === "/api/websearch/history");
  assert.notEqual(getRoute, undefined);
  const ok = res();
  getRoute.handler(req(), ok);
  assert.equal(ok.code, 200);
  assert.equal(ok.payload.ok, true);
  assert.deepEqual(ok.payload.entries, [{ query: "q", time: 1 }]);
  assert.equal(ok.payload.backends[0].id, "exa");
  assert.equal(ok.headers["cache-control"], "no-store", "history payload must not be cached");
  const post = res();
  getRoute.handler(req({ method: "POST" }), post);
  assert.equal(post.code, 405);
  assert.equal(post.headers.allow, "GET, HEAD", "405 must name the allowed methods");
});

test("clear fails closed when the host connection service is absent", async () => {
  const ws = webServer();
  let cleared = 0;
  registerHistoryRoutes(ws, {
    getStore: () => ({ list: () => [], clear: () => { cleared += 1; return Promise.resolve(); } }),
    getBackendHealth: () => new Map(),
    getConnection: () => undefined,
  });
  const clearRoute = ws.registered.find((r) => r.path === "/api/websearch/history/clear");
  const r = res();
  clearRoute.handler(req({ method: "POST" }), r);
  assert.equal(r.code, 503);
  assert.equal(cleared, 0, "the store must not be cleared without host authentication");
  assert.equal(r.headers["cache-control"], "no-store");
});

test("clear drains an unread POST body", async () => {
  const ws = webServer();
  registerHistoryRoutes(ws, {
    getStore: () => ({ list: () => [], clear: () => Promise.resolve() }),
    getBackendHealth: () => new Map(),
    getConnection: () => ({ admit: () => ({}) }),
  });
  const clearRoute = ws.registered.find((r) => r.path === "/api/websearch/history/clear");
  const request = req({ method: "POST" });
  const r = res();
  clearRoute.handler(request, r);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(r.code, 200);
  assert.equal(request.resumeCalls, 1, "the unread body must be released");
});

test("clear answers only POST and reports a failed clear as 500", async () => {
  const ws = webServer();
  let clears = 0;
  registerHistoryRoutes(ws, {
    getStore: () => {
      clears += 1;
      return clears === 1
        ? { list: () => [], clear: () => Promise.resolve() }
        : { list: () => [], clear: () => Promise.reject(new Error("disk full")) };
    },
    getBackendHealth: () => new Map(),
    getConnection: () => ({ admit: () => ({}) }),
  });
  const clearRoute = ws.registered.find((r) => r.path === "/api/websearch/history/clear");
  const get = res();
  clearRoute.handler(req({ method: "GET" }), get);
  assert.equal(get.code, 405);
  const ok = res();
  clearRoute.handler(req({ method: "POST" }), ok);
  await new Promise((r) => setImmediate(r));
  assert.equal(ok.code, 200);
  assert.equal(ok.payload.cleared, true);
  const failed = res();
  clearRoute.handler(req({ method: "POST" }), failed);
  await new Promise((r) => setImmediate(r));
  assert.equal(failed.code, 500);
  assert.equal(failed.payload.ok, false);
});

test("the routes sit behind the host admission fence", () => {
  const ws = webServer();
  registerHistoryRoutes(ws, {
    getStore: () => ({ list: () => [], clear: () => Promise.resolve() }),
    getBackendHealth: () => new Map(),
    getConnection: () => ({ admit: () => ({ rejection: 401 }) }),
  });
  const denied = res();
  ws.registered[0].handler(req(), denied);
  assert.equal(denied.code, 401);
});

test("a non-loopback Host is rejected without the connection service", () => {
  const ws = webServer();
  registerHistoryRoutes(ws, {
    getStore: () => ({ list: () => [], clear: () => Promise.resolve() }),
    getBackendHealth: () => new Map(),
    getConnection: () => undefined,
  });
  const denied = res();
  ws.registered[0].handler(req({ host: "evil.example:3080" }), denied);
  assert.ok(denied.code >= 400 && denied.code < 500, `expected a 4xx, got ${denied.code}`);
});

test("a failed second registration rolls the first route back", () => {
  const disposed = [];
  let calls = 0;
  const ws = {
    register() {
      calls += 1;
      if (calls === 2) throw new Error("duplicate path");
      return () => disposed.push("first");
    },
  };
  assert.throws(
    () => registerHistoryRoutes(ws, { getStore: () => ({ list: () => [], clear: () => Promise.resolve() }), getBackendHealth: () => new Map(), getConnection: () => ({ admit: () => ({}) }) }),
    /duplicate path/,
  );
  assert.deepEqual(disposed, ["first"], "the route acquired before the failure must be released");
});

test("a composition without webServer registers nothing", () => {
  assert.deepEqual(registerHistoryRoutes(undefined, {}), []);
  assert.deepEqual(registerHistoryRoutes({}, {}), []);
});

test("the ring cap is the documented constant", () => {
  assert.equal(HISTORY_MAX_ENTRIES, 50);
});
