// tests/plugin-wiring.test.js — the webServer route wiring in apply().
//
// All three routes (health / history / settings) are acquired inside ONE
// ctx.effect, and a failure part-way through rolls the acquired ones back:
// WebServer.register throws on a duplicate (kind, path), so a leaked route
// would make every later plugin reload fail.
//
// Run: node --test tests/plugin-wiring.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../lib/index.js";

/** Minimal Cordis-shaped context: inject/effect/get plus the two web seams. */
function context({ failOnRoute = Infinity } = {}) {
  const effects = [];
  const routes = [];
  const injections = [];
  const providers = { search: [], fetch: [] };
  let registrations = 0;
  const webServer = {
    register(route) {
      registrations += 1;
      if (registrations === failOnRoute) throw new Error(`duplicate route ${route.path}`);
      routes.push(route);
      return () => { routes.splice(routes.indexOf(route), 1); };
    },
  };
  const ctx = {
    routes,
    effects,
    injections,
    providers,
    get(name) {
      if (name === "connection") return { admit: () => ({}) };
      return undefined;
    },
    inject(deps, callback) {
      injections.push(deps);
      if (deps.includes("webServer")) callback({ webServer, effect: ctx.effect });
      return () => {};
    },
    effect(callback) {
      const disposer = callback();
      effects.push(disposer);
      return () => {};
    },
    web: {
      registerSearchProvider: (provider) => providers.search.push(provider),
      registerFetchProvider: (provider) => providers.fetch.push(provider),
    },
  };
  return ctx;
}

const CONFIG = { enableExa: true, enableParallel: true, numResults: 5 };

test("apply registers one search provider and one fetch provider", () => {
  const ctx = context();
  apply(ctx, CONFIG);
  assert.equal(ctx.providers.search.length, 1);
  assert.equal(ctx.providers.fetch.length, 1);
  assert.equal(ctx.providers.search[0].id, "unified");
  assert.equal(ctx.providers.fetch[0].id, "unified-fetch");
});

test("all five routes are acquired inside one effect", () => {
  const ctx = context();
  apply(ctx, CONFIG);
  // settings + skills + systemPrompt + webServer injections; only the webServer
  // one registers routes, and it must hand exactly one disposer to the fiber.
  assert.deepEqual(ctx.routes.map((r) => r.path).sort(), [
    "/api/unified-search/health",
    "/api/unified-search/inspect",
    "/api/unified-search/settings",
    "/api/websearch/history",
    "/api/websearch/history/clear",
  ].map((path) => path.replace("/inspect", "/mcp-inspect")));
  assert.equal(ctx.effects.length, 1, "all five routes must share one effect disposer");
  assert.equal(typeof ctx.effects[0], "function");
});

test("the effect disposer removes every route it registered", () => {
  const ctx = context();
  apply(ctx, CONFIG);
  assert.equal(ctx.routes.length, 5);
  ctx.effects[0]();
  assert.deepEqual(ctx.routes, [], "a disposer that misses a route leaks it across reloads");
});

test("a failure part-way through the registration rolls back the acquired routes", () => {
  // Second registration throws: the first must be released before the error
  // escapes the effect, otherwise the effect exits without a disposer.
  const ctx = context({ failOnRoute: 2 });
  assert.throws(() => apply(ctx, CONFIG), (err) => {
    assert.match(String(err?.message), /duplicate route/);
    return true;
  });
  assert.deepEqual(ctx.routes, [], "the route acquired before the failure must not survive");
});

test("a composition without a webServer still loads the providers", () => {
  const ctx = context();
  ctx.inject = (deps, callback) => {
    ctx.injections.push(deps);
    if (!deps.includes("webServer")) return () => {};
    return () => {};
  };
  apply(ctx, CONFIG);
  assert.equal(ctx.providers.search.length, 1);
  assert.equal(ctx.providers.fetch.length, 1);
  assert.equal(ctx.routes.length, 0);
});

test("history store failures are reported to the host logger without breaking routes", () => {
  const savedHome = process.env.DSH_HOME;
  const home = mkdtempSync(join(tmpdir(), "dsh-wiring-store-"));
  try {
    process.env.DSH_HOME = home;
    mkdirSync(join(home, "cache", "websearch"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "cache", "websearch", "history.json"), "{broken", "utf8");
    const warnings = [];
    const ctx = context();
    ctx.logger = { warn: (line) => warnings.push(line), debug() {} };
    apply(ctx, CONFIG);
    const getRoute = ctx.routes.find((r) => r.path === "/api/websearch/history");
    assert.notEqual(getRoute, undefined);
    const res = {
      code: 0,
      payload: null,
      headers: {},
      writeHead(code, headers) { this.code = code; Object.assign(this.headers, headers ?? {}); },
      setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
      end(text) { this.payload = JSON.parse(text); },
    };
    getRoute.handler({ method: "GET", url: "/api/websearch/history", headers: { host: "127.0.0.1:3080" } }, res);
    assert.equal(res.code, 200, "a broken history store must not break the history route");
    assert.deepEqual(res.payload.entries, []);
    assert.ok(
      warnings.some((line) => line.includes("[websearch:history]") && line.includes("migration")),
      `expected a history migration diagnostic, got ${JSON.stringify(warnings)}`,
    );
  } finally {
    if (savedHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  }
});
