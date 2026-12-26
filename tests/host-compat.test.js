// tests/host-compat.test.js — DSH 0.2.x / 0.3.x host capability compatibility.
//
// The server plugin supports two settings-service generations (legacy
// installSection and describe/mutate) and optional host services (credentials,
// mcpManager, skills, systemPrompt, webServer, fetch seam). Missing or
// rejecting optional capabilities must degrade locally: the core search
// provider, the settings bridge route, and the settings card must still load.
// Fixtures only: no live host, no network, no credentials.
//
// Run: node --test tests/host-compat.test.js

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const previousDshHome = process.env.DSH_HOME;
const dshHome = mkdtempSync(join(tmpdir(), "websearch-host-compat-"));
process.env.DSH_HOME = dshHome;
after(() => {
  if (previousDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousDshHome;
  rmSync(dshHome, { recursive: true, force: true });
});

const { apply, resolveOptions, resolveHostMcpServer } = await import("../lib/index.js");

const CONFIG = { enableExa: true, enableParallel: true, numResults: 5 };

/** Recording webServer stub with the duplicate-route behavior of the real one. */
function webServer() {
  const routes = new Map();
  return {
    routes,
    register(route) {
      if (routes.has(route.path)) throw new Error(`duplicate route ${route.path}`);
      routes.set(route.path, route);
      return () => { routes.delete(route.path); };
    },
  };
}

/** Minimal context with the two web seams every plugin test needs. */
function baseCtx(overrides = {}) {
  const providers = { search: [], fetch: [] };
  return {
    providers,
    effect(fn) { return fn(); },
    get() { return undefined; },
    inject() {},
    web: {
      registerSearchProvider: (provider) => providers.search.push(provider),
      registerFetchProvider: (provider) => providers.fetch.push(provider),
    },
    ...overrides,
  };
}

/** Drive one GET against a registered settings route handler. */
function getSettings(handler) {
  return new Promise((resolve) => {
    const res = {
      writableEnded: false,
      code: 0,
      payload: undefined,
      writeHead(code) { this.code = code; return this; },
      setHeader() { return this; },
      end(text) {
        try { this.payload = JSON.parse(text); } catch { this.payload = text; }
        this.writableEnded = true;
        resolve(this);
      },
    };
    handler({ method: "GET", url: "/api/unified-search/settings", headers: { host: "127.0.0.1:3080" } }, res);
  });
}

test("optional service probes that throw still leave the core search provider registered", async () => {
  let provider;
  const ctx = {
    effect(fn) { return fn(); },
    get() { throw new Error("cannot get property without inject"); },
    inject() { throw new Error("optional service unavailable"); },
    web: { registerSearchProvider: (registered) => { provider = registered; } },
  };
  assert.doesNotThrow(() => apply(ctx, {}));
  assert.equal(provider?.id, "unified");
  assert.equal(await provider.ready(), true, "readiness must not depend on optional services");
});

test("a minimal host without inject() still registers the core provider and resolves defaults", async () => {
  let provider;
  const ctx = {
    effect(fn) { return fn(); },
    web: { registerSearchProvider: (registered) => { provider = registered; } },
  };
  assert.doesNotThrow(() => apply(ctx, {}));
  assert.equal(provider?.id, "unified");
  assert.equal(await provider.ready(), true);
});

test("a 0.2.x settings service with installSection keeps the legacy install path", () => {
  let installed;
  const settings = {
    installSection(ctxArg, namespace, Config, config, options) {
      installed = { ctxArg, namespace, hasConfig: typeof Config === "function", config, options };
      options.setSource(() => ({ enabledBackends: ["exa"] }));
    },
  };
  let provider;
  const ctx = baseCtx({
    inject(deps, callback) {
      if (deps.includes("settings")) callback({ settings });
      return () => {};
    },
    web: {
      registerSearchProvider: (registered) => { provider = registered; },
      registerFetchProvider() {},
    },
  });
  apply(ctx, { enableParallel: true });
  assert.equal(installed.namespace, "unified-search");
  assert.equal(installed.hasConfig, true);
  assert.equal(installed.config.enableParallel, true);
  assert.equal(typeof installed.options.setSource, "function");
  assert.equal(provider.id, "unified");
  assert.equal(provider.available(), true, "setSource must replace the live config");
});

test("a throwing legacy installSection falls through to describe/mutate with a cached snapshot", async () => {
  let rowValue = { enableExa: true };
  let describes = 0;
  const listeners = new Map();
  const settings = {
    installSection() { throw new Error("legacy hook rejected"); },
    describe() {
      describes += 1;
      return [{ ns: "dsh-websearch", value: rowValue, base: {}, user: {} }];
    },
    mutate: async () => {},
  };
  let provider;
  const ctx = baseCtx({
    on(event, listener) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
    inject(deps, callback) {
      if (deps.includes("settings")) callback({ settings });
      return () => {};
    },
    web: {
      registerSearchProvider: (registered) => { provider = registered; },
      registerFetchProvider() {},
    },
  });
  assert.doesNotThrow(() => apply(ctx, {}));
  assert.ok(provider, "the provider registers even when the legacy settings hook rejects");
  assert.equal(await provider.ready(), true);
  assert.equal(describes, 1);
  for (let i = 0; i < 3; i += 1) {
    assert.equal(provider.available(), true);
    await provider.ready();
  }
  assert.equal(describes, 1, "the settings snapshot is cached across readiness probes");
  const listener = listeners.get("settings/document-updated");
  assert.equal(typeof listener, "function");
  rowValue = { enabledBackends: ["brave"], braveApiKeyEnv: "UNSET_HOST_COMPAT_BRAVE" };
  listener("dsh-websearch", 1);
  assert.equal(await provider.ready(), false, "an invalidation refreshes the cached row");
  assert.equal(describes, 2);
});

test("credential lookups fall back to the launch environment when optional services throw", async () => {
  const ENV = "DSH_HOST_COMPAT_BRAVE_KEY";
  const previous = process.env[ENV];
  process.env[ENV] = "env-brave-key";
  try {
    const throwingCtx = { get() { throw new Error('cannot get property "credentials" without inject'); } };
    const options = resolveOptions(throwingCtx, { enableBrave: true, braveApiKeyEnv: ENV });
    assert.equal(options.enabledBackends.includes("brave"), true);
    assert.equal(await options.backends.brave.resolveApiKey(), "env-brave-key");
    const storedRefs = [];
    const storedCtx = {
      get(name) {
        if (name === "credentials") {
          return {
            resolve: async (ref) => {
              storedRefs.push(ref);
              return { value: "stored-brave-key" };
            },
          };
        }
        return undefined;
      },
    };
    const stored = resolveOptions(storedCtx, { enableBrave: true, braveApiKeyEnv: ENV });
    assert.equal(await stored.backends.brave.resolveApiKey(), "stored-brave-key",
      "a working credentials service stays authoritative over the environment");
    assert.deepEqual(storedRefs, [ENV]);
    const brokenStoreCtx = {
      get(name) {
        if (name === "credentials") return { resolve: async () => { throw new Error("store unreadable"); } };
        return undefined;
      },
    };
    const brokenStore = resolveOptions(brokenStoreCtx, { enableBrave: true, braveApiKeyEnv: ENV });
    assert.equal(await brokenStore.backends.brave.resolveApiKey(), "env-brave-key",
      "a failing credential store degrades to the launching environment");
    const defaults = resolveOptions(throwingCtx, {});
    assert.ok(defaults.enabledBackends.includes("exa"), "default backends resolve without a working ctx.get");

    let provider;
    assert.doesNotThrow(() => apply(baseCtx({
      get() { throw new Error("without inject"); },
      web: {
        registerSearchProvider: (registered) => { provider = registered; },
        registerFetchProvider() {},
      },
    }), { enableBrave: true, braveApiKeyEnv: ENV }));
    assert.equal(await provider.ready(), true, "readiness resolves the key through the environment fallback");
  } finally {
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
  }
});

test("an unreadable MCP connector service degrades custom server-backend declarations", async () => {
  const warnings = [];
  let provider;
  const secret = "sk-live-MCP_SECRET_1234567890";
  const ctx = baseCtx({
    logger: { warn: (line) => warnings.push(String(line)) },
    get(name) {
      if (name === "mcpManager") throw new Error(`${secret} cannot get property "mcpManager" without inject`);
      return undefined;
    },
    web: {
      registerSearchProvider: (registered) => { provider = registered; },
      registerFetchProvider() {},
    },
  });
  const config = { customBackends: [{ id: "team", label: "Team", server: "team", tool: "search", enabled: true }] };
  assert.doesNotThrow(() => apply(ctx, config));
  assert.ok(provider);
  assert.equal(await provider.ready(), true);
  const options = resolveOptions(ctx, config);
  assert.ok(options.customBackendErrors.some((error) => /not readable from this plugin/.test(error)));
  assert.ok(warnings.some((line) => line.includes("[websearch:dsh-compat]") && line.includes("mcpManager")),
    `expected an mcpManager diagnostic, got ${JSON.stringify(warnings)}`);
  assert.ok(!warnings.join("\n").includes(secret), "raw host error text must never be logged");
});

test("throwing optional settings/skills/systemPrompt services do not block search or route registration", () => {
  const ws = webServer();
  const seen = { skillRegistrations: 0, promptSections: [] };
  const settings = {
    installSection() { throw new Error("legacy settings hook rejected"); },
    describe() { return [{ ns: "unified-search", value: { enableExa: true } }]; },
    mutate: async () => {},
  };
  let provider;
  const ctx = baseCtx({
    inject(deps, callback) {
      if (deps.includes("settings")) callback({ settings });
      if (deps.includes("skills")) {
        callback({ skills: { register() { seen.skillRegistrations += 1; throw new Error("skill registry rejected"); } } });
      }
      if (deps.includes("systemPrompt")) {
        callback({
          systemPrompt: {
            section(section) { seen.promptSections.push(section); throw new Error("prompt registry rejected"); },
            getSectionOrder: () => 2000,
          },
        });
      }
      if (deps.includes("webServer")) callback({ webServer: ws, effect: ctx.effect });
      return () => {};
    },
    web: {
      registerSearchProvider: (registered) => { provider = registered; },
      registerFetchProvider: () => { seen.fetch = true; },
    },
  });
  assert.doesNotThrow(() => apply(ctx, {}));
  assert.ok(provider, "search provider registered");
  assert.equal(seen.fetch, true, "fetch provider still registered");
  assert.equal(seen.skillRegistrations, 1, "the skill callback ran");
  assert.equal(seen.promptSections.length, 1, "the prompt callback ran");
  assert.equal(ws.routes.size, 5, "all routes including the settings bridge still register");
  assert.ok(ws.routes.has("/api/unified-search/settings"));
});

test("a systemPrompt host whose order lookup fails still receives a finite fallback order", () => {
  for (const getSectionOrder of [
    undefined,
    () => { throw new Error("unknown section order"); },
    () => undefined,
  ]) {
    let captured;
    const ctx = baseCtx({
      inject(deps, callback) {
        if (deps.includes("systemPrompt")) {
          callback({
            systemPrompt: {
              section: (section) => { captured = section; return () => {}; },
              ...(getSectionOrder === undefined ? {} : { getSectionOrder }),
            },
          });
        }
        return () => {};
      },
    });
    assert.doesNotThrow(() => apply(ctx, {}));
    assert.ok(captured, "the guidance section still registers");
    assert.equal(captured.order, 2050);
  }
});

test("a rejecting, throwing getter, or missing fetch seam keeps search and settings routes", () => {
  for (const mode of ["throws", "getter", "missing"]) {
    const ws = webServer();
    let provider;
    const web = { registerSearchProvider: (registered) => { provider = registered; } };
    if (mode === "throws") web.registerFetchProvider = () => { throw new Error("fetch seam rejected"); };
    if (mode === "getter") {
      Object.defineProperty(web, "registerFetchProvider", { get() { throw new Error("fetch seam unavailable"); } });
    }
    const ctx = baseCtx({
      inject(deps, callback) {
        if (deps.includes("webServer")) callback({ webServer: ws, effect: ctx.effect });
        return () => {};
      },
      web,
    });
    assert.doesNotThrow(() => apply(ctx, CONFIG), mode);
    assert.ok(provider, `${mode}: the search provider must register`);
    assert.equal(ws.routes.size, 5, `${mode}: settings/card routes must still register`);
  }
});

test("a malformed webServer capability does not throw out of apply", () => {
  for (const webCtx of [{}, { webServer: webServer() }]) {
    let provider;
    const ctx = baseCtx({
      inject(deps, callback) {
        if (deps.includes("webServer")) callback(webCtx);
        return () => {};
      },
      web: { registerSearchProvider: (registered) => { provider = registered; } },
    });
    assert.doesNotThrow(() => apply(ctx, {}));
    assert.ok(provider);
    if (webCtx.webServer !== undefined) {
      assert.equal(webCtx.webServer.routes.size, 5, "a webServer without an effect fiber still receives its routes");
    }
  }
});

test("the settings bridge serves the 0.3.x describe/mutate surface and reports settings-unavailable without it", async () => {
  const ws = webServer();
  const settings = {
    writable: true,
    describe: () => [{ ns: "dsh-websearch", value: { numResults: 7 }, base: {}, user: {}, revision: 3 }],
    mutate: async () => {},
  };
  let provider;
  const ctx = baseCtx({
    get(name) { return name === "connection" ? { admit: () => ({}) } : undefined; },
    inject(deps, callback) {
      if (deps.includes("settings")) callback({ settings });
      if (deps.includes("webServer")) callback({ webServer: ws, effect: (fn) => fn() });
      return () => {};
    },
    web: { registerSearchProvider: (registered) => { provider = registered; } },
  });
  apply(ctx, {});
  assert.ok(provider);
  const route = ws.routes.get("/api/unified-search/settings");
  assert.ok(route, "settings route registered");
  const response = await getSettings(route.handler);
  assert.equal(response.code, 200);
  assert.equal(response.payload.ok, true);
  assert.equal(response.payload.namespace, "dsh-websearch");
  assert.equal(response.payload.value.numResults, 7);

  const bareWs = webServer();
  const bareCtx = baseCtx({
    get(name) { return name === "connection" ? { admit: () => ({}) } : undefined; },
    inject(deps, callback) {
      if (deps.includes("webServer")) callback({ webServer: bareWs, effect: (fn) => fn() });
      return () => {};
    },
  });
  apply(bareCtx, {});
  const bareRoute = bareWs.routes.get("/api/unified-search/settings");
  assert.ok(bareRoute, "the settings route registers even without a settings service");
  const bareResponse = await getSettings(bareRoute.handler);
  assert.equal(bareResponse.code, 503);
  assert.equal(bareResponse.payload.ok, false);
  assert.equal(bareResponse.payload.reason, "settings-unavailable");
});

test("resolveOptions is reused while the live settings snapshot is unchanged", async () => {
  let configReads = 0;
  const config = new Proxy({ enableExa: true }, {
    get(target, prop) {
      if (typeof prop === "string" && prop.startsWith("enable")) configReads += 1;
      return target[prop];
    },
  });
  let provider;
  apply(baseCtx({
    web: { registerSearchProvider: (registered) => { provider = registered; } },
  }), config);
  provider.available();
  const afterFirst = configReads;
  assert.ok(afterFirst > 0);
  provider.available();
  await provider.ready();
  provider.available();
  assert.equal(configReads, afterFirst, "resolveOptions must be reused until the settings snapshot changes");
});

test("optional capability callback failures are logged without leaking error text", () => {
  const warnings = [];
  const secret = "sk-live-OPTIONAL_SECRET_1234567890";
  const ctx = baseCtx({
    logger: { warn: (line) => warnings.push(String(line)) },
    inject(deps, callback) {
      if (deps.includes("skills")) {
        callback({ skills: { register() { throw new Error(`${secret} skill registry rejected`); } } });
      }
      if (deps.includes("systemPrompt")) {
        callback({
          systemPrompt: {
            section() { throw new Error(`${secret} prompt registry rejected`); },
            getSectionOrder: () => 2000,
          },
        });
      }
      return () => {};
    },
  });
  assert.doesNotThrow(() => apply(ctx, {}));
  assert.ok(warnings.some((line) => line.includes("[websearch:dsh-compat]") && line.includes("skills")),
    `expected a skills diagnostic, got ${JSON.stringify(warnings)}`);
  assert.ok(warnings.some((line) => line.includes("systemPrompt")),
    `expected a systemPrompt diagnostic, got ${JSON.stringify(warnings)}`);
  assert.ok(!warnings.join("\n").includes(secret), "raw error text must never be logged");
});

test("fetch seam failures are logged to ctx.logger.warn without leaking error text", () => {
  for (const mode of ["throws", "getter"]) {
    const warnings = [];
    const ws = webServer();
    const secret = `sk-live-FETCH_SECRET_${mode}_1234567890`;
    let provider;
    const web = { registerSearchProvider: (registered) => { provider = registered; } };
    if (mode === "throws") {
      web.registerFetchProvider = () => { throw new Error(`${secret} fetch seam rejected`); };
    } else {
      Object.defineProperty(web, "registerFetchProvider", {
        get() { throw new Error(`${secret} fetch seam unavailable`); },
      });
    }
    const ctx = baseCtx({
      logger: { warn: (line) => warnings.push(String(line)) },
      inject(deps, callback) {
        if (deps.includes("webServer")) callback({ webServer: ws, effect: ctx.effect });
        return () => {};
      },
      web,
    });
    assert.doesNotThrow(() => apply(ctx, CONFIG), mode);
    assert.ok(provider, `${mode}: search provider registered`);
    assert.equal(ws.routes.size, 5, `${mode}: settings routes still registered`);
    assert.ok(warnings.some((line) => line.includes("[websearch:dsh-compat]") && line.includes("registerFetchProvider")),
      `${mode}: expected a fetch-seam diagnostic, got ${JSON.stringify(warnings)}`);
    assert.ok(!warnings.join("\n").includes(secret), `${mode}: raw error text must never be logged`);
  }
});

test("credential failures log through ctx.get('logger') and never echo credential values", async () => {
  const ENV = "DSH_LOG_COMPAT_BRAVE";
  const previous = process.env[ENV];
  process.env[ENV] = "env-secret-value-1234567890";
  try {
    const warnings = [];
    const secret = "sk-live-CRED_SECRET_1234567890";
    const logger = { warn: (line) => warnings.push(String(line)) };
    const ctx = {
      get(name) {
        if (name === "logger") return logger;
        if (name === "credentials") {
          return { resolve: async () => { throw new Error(`${secret} store unreadable`); } };
        }
        return undefined;
      },
    };
    const options = resolveOptions(ctx, { enableBrave: true, braveApiKeyEnv: ENV });
    assert.equal(await options.backends.brave.resolveApiKey(), "env-secret-value-1234567890");
    assert.ok(warnings.some((line) => line.includes("[websearch:dsh-compat]") && line.includes("credentials")),
      `expected a credentials diagnostic via ctx.get(logger), got ${JSON.stringify(warnings)}`);
    assert.ok(!warnings.join("\n").includes(secret), "raw error text must never be logged");
    assert.ok(!warnings.join("\n").includes("env-secret-value-1234567890"),
      "resolved credential values must never be logged");

    const lookupWarnings = [];
    const throwingCtx = {
      logger: { warn: (line) => lookupWarnings.push(String(line)) },
      get() { throw new Error(`${secret} cannot get property without inject`); },
    };
    const fallback = resolveOptions(throwingCtx, { enableBrave: true, braveApiKeyEnv: ENV });
    assert.equal(await fallback.backends.brave.resolveApiKey(), "env-secret-value-1234567890");
    assert.ok(lookupWarnings.some((line) => line.includes("credentials")),
      `expected a credentials lookup diagnostic, got ${JSON.stringify(lookupWarnings)}`);
    assert.ok(lookupWarnings.some((line) => line.includes("launchEnvironment")),
      `expected a launchEnvironment diagnostic, got ${JSON.stringify(lookupWarnings)}`);
    assert.ok(!lookupWarnings.join("\n").includes(secret), "raw error text must never be logged");
  } finally {
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
  }
});

test("settings and prompt fallback failures are reported to ctx.logger.warn", async () => {
  const warnings = [];
  const secret = "sk-live-SETTINGS_SECRET_1234567890";
  let section;
  let provider;
  const settings = {
    installSection() { throw new Error(`${secret} legacy hook rejected`); },
    describe() { throw new Error(`${secret} describe unavailable`); },
    mutate: async () => {},
  };
  const ctx = baseCtx({
    logger: { warn: (line) => warnings.push(String(line)) },
    on() { throw new Error(`${secret} events unavailable`); },
    inject(deps, callback) {
      if (deps.includes("settings")) callback({ settings });
      if (deps.includes("systemPrompt")) {
        callback({
          systemPrompt: {
            section: (registered) => { section = registered; return () => {}; },
            getSectionOrder() { throw new Error(`${secret} unknown order`); },
          },
        });
      }
      return () => {};
    },
    web: {
      registerSearchProvider: (registered) => { provider = registered; },
      registerFetchProvider() {},
    },
  });
  assert.doesNotThrow(() => apply(ctx, {}));
  assert.ok(provider);
  assert.equal(provider.available(), true, "fallback config keeps the provider usable");
  assert.ok(section);
  assert.equal(section.order, 2050);
  for (const phase of ["settings.installSection", "settings.describe", "settings/document-updated", "systemPrompt.getSectionOrder"]) {
    assert.ok(warnings.some((line) => line.includes(phase)),
      `expected ${phase} diagnostic, got ${JSON.stringify(warnings)}`);
  }
  assert.ok(!warnings.join("\n").includes(secret), "raw error text must never be logged");
});

test("a failing route connection lookup is diagnosed once without breaking the settings route", async () => {
  const warnings = [];
  const ws = webServer();
  const settings = {
    writable: true,
    describe: () => [{ ns: "dsh-websearch", value: { numResults: 7 }, base: {}, user: {}, revision: 1 }],
    mutate: async () => {},
  };
  const ctx = baseCtx({
    logger: { warn: (line) => warnings.push(String(line)) },
    get() { throw new Error("sk-live-CONN_SECRET_1234567890 connection isolated"); },
    inject(deps, callback) {
      if (deps.includes("settings")) callback({ settings });
      if (deps.includes("webServer")) callback({ webServer: ws, effect: (fn) => fn() });
      return () => {};
    },
  });
  apply(ctx, {});
  const route = ws.routes.get("/api/unified-search/settings");
  assert.ok(route);
  const first = await getSettings(route.handler);
  const second = await getSettings(route.handler);
  assert.equal(first.code, 200, "the structural fence keeps the route usable");
  assert.equal(second.code, 200);
  assert.equal(warnings.filter((line) => line.includes("connection")).length, 1, "one diagnostic per apply");
  assert.ok(!warnings.join("\n").includes("sk-live-CONN_SECRET"), "raw error text must never be logged");
});

test("the MCP connector list hint failure stays diagnostic-only", () => {
  const warnings = [];
  const secret = "sk-live-MCP_HINT_SECRET_1234567890";
  const ctx = baseCtx({
    logger: { warn: (line) => warnings.push(String(line)) },
    get(name) {
      if (name !== "mcpManager") return undefined;
      return {
        config: { servers: { get: () => ({ other: { transport: "streamable-http", url: "https://mcp.example.com/mcp" } }) } },
        list() { throw new Error(`${secret} list broken`); },
      };
    },
  });
  const outcome = resolveHostMcpServer(ctx, "missing");
  assert.equal(outcome.ok, false);
  assert.match(String(outcome.error), /configured: other/);
  assert.ok(warnings.some((line) => line.includes("[websearch:dsh-compat]") && line.includes("mcpManager")),
    `expected an mcpManager diagnostic, got ${JSON.stringify(warnings)}`);
  assert.ok(!warnings.join("\n").includes(secret), "raw error text must never be logged");
});

test("a missing or throwing logger never breaks the main flow and falls back to console.warn", async () => {
  const originalWarn = console.warn;
  const consoleLines = [];
  console.warn = (line) => { consoleLines.push(String(line)); };
  const ENV = "DSH_LOG_COMPAT_FALLBACK";
  const previous = process.env[ENV];
  process.env[ENV] = "env-fallback-secret-value";
  try {
    const secret = "sk-live-LOGGER_SECRET_1234567890";
    const brokenLogger = {
      logger: { warn() { throw new Error(`${secret} logger broken`); } },
      get(name) {
        if (name === "credentials") {
          return { resolve: async () => { throw new Error(`${secret} store unreadable`); } };
        }
        return undefined;
      },
    };
    const options = resolveOptions(brokenLogger, { enableBrave: true, braveApiKeyEnv: ENV });
    assert.equal(await options.backends.brave.resolveApiKey(), "env-fallback-secret-value");
    assert.ok(consoleLines.some((line) => line.includes("[websearch:dsh-compat]") && line.includes("credentials")),
      `expected a console fallback diagnostic, got ${JSON.stringify(consoleLines)}`);
    assert.ok(!consoleLines.join("\n").includes(secret), "raw error text must never be logged");
    assert.ok(!consoleLines.join("\n").includes("env-fallback-secret-value"),
      "resolved credential values must never be logged");

    const plainCtx = {
      get(name) {
        if (name === "credentials") {
          return { resolve: async () => { throw new Error(`${secret} store unreadable`); } };
        }
        return undefined;
      },
    };
    const plain = resolveOptions(plainCtx, { enableBrave: true, braveApiKeyEnv: ENV });
    assert.equal(await plain.backends.brave.resolveApiKey(), "env-fallback-secret-value");

    const ws = webServer();
    let provider;
    assert.doesNotThrow(() => apply(baseCtx({
      logger: { warn() { throw new Error("logger broken"); } },
      inject(deps, callback) {
        if (deps.includes("webServer")) callback({ webServer: ws, effect: (fn) => fn() });
        return () => {};
      },
      web: {
        registerSearchProvider: (registered) => { provider = registered; },
        registerFetchProvider: () => { throw new Error(`${secret} fetch rejected`); },
      },
    }), {}));
    assert.ok(provider);
    assert.equal(ws.routes.size, 5);
  } finally {
    console.warn = originalWarn;
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
  }
});

test("package.json declares engines.dsh, keeps peers open, and scopes coverage to lib", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.engines?.node, ">=20.3");
  assert.equal(pkg.engines?.dsh, ">=0.2.0 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0");
  for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
    if (name === "@deepseek-ai/dsh" || name.startsWith("@deepseek-ai/dsh-")) {
      assert.equal(range, "*", `${name} peer must stay open for prerelease hosts`);
    }
  }
  const coverage = pkg.scripts?.["test:coverage"] ?? "";
  assert.match(coverage, /--test-coverage-include='lib\/\*\*'/);
  assert.match(coverage, /--test-coverage-exclude='lib\/client\.js'/);
  assert.match(coverage, /--test-coverage-lines=90/);
  assert.match(coverage, /--test-coverage-branches=77/);
  assert.match(coverage, /--test-coverage-functions=82/);
});

test("both READMEs carry the verified DSH host and capability matrix", () => {
  for (const file of ["README.md", "README.zh-CN.md"]) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(text, /0\.2\.x/, `${file}: names the 0.2.x line`);
    assert.match(text, /0\.3\.x/, `${file}: names the 0.3.x line`);
    assert.match(text, /0\.3\.0-rc\.3/, `${file}: names the current 0.3 prerelease`);
    assert.match(text, /engines\.dsh/, `${file}: ties the matrix to engines.dsh`);
  }
});
