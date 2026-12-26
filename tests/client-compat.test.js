// tests/client-compat.test.js — bootstrap compatibility across DSH host lines.
//
// The settings card must keep loading on hosts that omit the client
// `connection` service, a slot declaration, `settingsScope`, locale, or a
// credentials face. These tests boot the real client bundle with fixtures only
// (no DSH runtime, no network) and assert that missing optional services
// degrade locally instead of aborting apply().
//
// Run: node --test tests/client-compat.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { captureGlobals, waitForCredentials, waitForReady } from "./lib/client-fixtures.js";

const CLIENT = new URL("../lib/client.js", import.meta.url);
const globals = captureGlobals("fetch");
afterEach(() => globals.restore());

/** Boot the module factory with a stubbed window and the two react faces. */
function loadModule() {
  const src = readFileSync(CLIENT, "utf8");
  let captured;
  const fakeWindow = {
    __ModuleLoader__: { load: (entry) => { captured = entry; } },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
  };
  // eslint-disable-next-line no-new-func
  new Function("window", "CustomEvent", src)(fakeWindow, class {});
  return captured.factory((name) => {
    if (name === "react/jsx-runtime") {
      return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol("Fragment") };
    }
    if (name === "react") return {
      createElement: (type, props) => ({ type, props }),
      useEffect: (fn) => { fn(); },
      useRef: (initial) => ({ current: initial }),
      useState: (initial) => {
        const cell = { value: initial };
        return [cell.value, (next) => {
          cell.value = typeof next === "function" ? next(cell.value) : next;
        }];
      },
    };
    throw new Error(`unexpected require: ${name}`);
  });
}

/** Fresh settings payload for the routes bridge GET. */
function settingsReply() {
  return {
    ok: true, writable: true,
    value: { numResults: 8, enableBrave: true, enableExa: true },
    base: {}, user: {}, revision: 1,
  };
}

/**
 * Boot one module through apply(), capturing slot registrations and requests.
 * @param {object} ctx client context
 */
function bootClient(ctx) {
  const module = loadModule();
  const registrations = [];
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    requests.push({ method, url: String(url), body: init.body });
    return { ok: true, status: 200, json: async () => settingsReply() };
  };
  const concrete = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    remote: { $on: () => () => {} },
    slots: {
      inject: (_name, fn) => { registrations.push(fn?.()); },
      register: (desc, component) => { registrations.push({ ...desc, component }); return () => {}; },
    },
    ...ctx,
  };
  module.apply(concrete);
  const section = registrations.find((entry) => entry && entry.name === "settings.section" && typeof entry.inject === "function");
  return { module, concrete, registrations, requests, section };
}

/** Host props the settings shell would pass to the section component. */
function sectionProps(section) {
  const injected = section.inject();
  const props = { ...injected, t: (key) => key };
  props.useUnifiedSearchCard = () => injected.hooks.unifiedSearchCard.getSnapshot();
  return { props, store: injected.hooks.unifiedSearchCard };
}

/** Walk the element tree the section renders into flat nodes. */
function flatten(component, props) {
  const nodes = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    nodes.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(props));
  return nodes;
}

test("client inject drops the hard connection requirement and keeps remote.credentials", () => {
  const module = loadModule();
  assert.equal(typeof module.apply, "function");
  assert.deepEqual(module.inject, ["slots", "locale", "remote", "remote.credentials"]);
  assert.equal(module.inject.includes("connection"), false, "0.3.x hosts may not expose a client connection service");
  assert.equal(module.inject.includes("remote.credentials"), true, "0.2.x requires the remote.credentials declaration");
});

test("missing connection and throwing ctx.get still register the settings section", async () => {
  const registrations = [];
  const ctx = {
    get(name) {
      if (name === "connection" || name === "remote") throw new Error(`cannot get property "${name}" without inject`);
      return undefined;
    },
    slots: {
      inject: (_name, fn) => { registrations.push(fn?.()); },
      register: (desc, component) => { registrations.push({ ...desc, component }); return () => {}; },
    },
  };
  const booted = bootClient(ctx);
  const section = registrations.find((entry) => entry && entry.name === "settings.section" && typeof entry.inject === "function");
  assert.ok(section, "the settings section must still register");
  const { store } = sectionProps(section);
  await waitForReady(store);
  assert.equal(store.getSnapshot().ready, true);
  assert.equal(store.getSnapshot().value.numResults, 8);
  assert.ok(booted.requests.length >= 1, "the routes bridge loaded the settings");
  assert.ok((store.getSnapshot().readErrors ?? []).length > 0, "credential state degrades to the existing read-error hint");
});

test("a malformed settingsScope falls back to the fenced settings routes bridge", async () => {
  const registrations = [];
  let fetches = 0;
  const module = loadModule();
  globalThis.fetch = async () => {
    fetches += 1;
    return { ok: true, status: 200, json: async () => settingsReply() };
  };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: (name) => (name === "settingsScope" ? { bind: () => undefined } : undefined),
    remote: { $on: () => () => {} },
    slots: {
      inject: (_name, fn) => { registrations.push(fn?.()); },
      register: (desc, component) => { registrations.push({ ...desc, component }); return () => {}; },
    },
  };
  assert.doesNotThrow(() => module.apply(ctx));
  const section = registrations.find((entry) => entry && entry.name === "settings.section" && typeof entry.inject === "function");
  assert.ok(section, "the section still registers with the fallback bridge");
  const { store } = sectionProps(section);
  await waitForReady(store);
  assert.equal(store.getSnapshot().ready, true);
  assert.ok(fetches >= 1, "the HTTP bridge loaded the settings");
});

test("a host without slots still applies and subscribes without throwing", () => {
  const subscriptions = [];
  const ctx = {
    get: () => undefined,
    remote: { $on: (event) => { subscriptions.push(event); return () => {}; } },
    slots: undefined,
  };
  const booted = bootClient(ctx);
  assert.ok(subscriptions.includes("credentials/reference-updated"), "the card still listens for credential updates");
  assert.ok(subscriptions.includes("settings/document-updated"), "the card still listens for settings updates");
  assert.equal(booted.registrations.length, 0, "no slot ledger means no registrations, not a throw");
});

test("an unavailable settings.section.icon slot keeps the settings section registered", () => {
  const registrations = [];
  const ctx = {
    get: () => undefined,
    remote: { $on: () => () => {} },
    slots: {
      inject(name, fn) {
        if (name === "settings.section.icon") throw new Error("unknown slot");
        return fn?.();
      },
      register(desc, component) { registrations.push({ ...desc, component }); return () => {}; },
    },
  };
  const module = loadModule();
  assert.doesNotThrow(() => module.apply(ctx));
  assert.ok(registrations.some((entry) => entry.name === "settings.section"), "the section must register before the optional icon fails");
  assert.equal(registrations.some((entry) => entry.name === "settings.section.icon"), false);
});

test("a host without locale still registers the settings section with a label fallback", () => {
  const registrations = [];
  const module = loadModule();
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    get: () => undefined,
    remote: { $on: () => () => {} },
    slots: {
      inject: (_name, fn) => { registrations.push(fn?.()); },
      register: (desc, component) => { registrations.push({ ...desc, component }); return () => {}; },
    },
  };
  assert.doesNotThrow(() => module.apply(ctx));
  const section = registrations.find((entry) => entry && entry.name === "settings.section" && typeof entry.inject === "function");
  assert.ok(section);
  assert.equal(typeof section.label, "function");
  assert.equal(section.label(), "nav");
});

test("a throwing legacy connection credentials getter degrades only the credential area", async () => {
  const registrations = [];
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => settingsReply() });
  const connection = {};
  Object.defineProperty(connection, "api", { get() { throw new Error("connection api unavailable"); } });
  const module = loadModule();
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: (name) => (name === "connection" ? connection : undefined),
    remote: { $on: () => () => {} },
    slots: {
      inject: (_name, fn) => { registrations.push(fn?.()); },
      register: (desc, component) => { registrations.push({ ...desc, component }); return () => {}; },
    },
  };
  assert.doesNotThrow(() => module.apply(ctx));
  const section = registrations.find((entry) => entry && entry.name === "settings.section" && typeof entry.inject === "function");
  assert.ok(section);
  const { props, store } = sectionProps(section);
  await waitForReady(store);
  const snap = store.getSnapshot();
  assert.ok((snap.readErrors ?? []).length > 0, "the existing read-error hint remains");
  assert.ok(snap.readErrors.every((err) => err.reason === "credential/service-unavailable"),
    "a missing credentials face is classified as unavailable");
  props.editKey("BRAVE_API_KEY", "sk-test");
  await props.save();
  assert.ok((store.getSnapshot().failedKeys ?? []).some((failure) => failure.ref === "BRAVE_API_KEY"));
  const nodes = flatten(section.component, props);
  assert.ok(nodes.some((node) => node.props?.children === "credentialsReadFailed"),
    "the card keeps rendering the existing credential hint");
});

test("a host without the connection service keeps remote.credentials reads and writes working", async () => {
  let writes = 0;
  const remote = {
    $on: () => () => {},
    credentials: {
      describe: async (refs) => {
        const list = Array.isArray(refs) ? refs : [refs];
        return {
          ok: true,
          value: {
            credentials: Object.fromEntries(list.map((ref) => [ref, { configured: ref === "BRAVE_API_KEY", writable: true }])),
          },
        };
      },
      set: async () => { writes += 1; return { ok: true }; },
    },
  };
  const booted = bootClient({
    get: (name) => (name === "remote" ? remote : undefined),
    remote,
  });
  const section = booted.registrations.find((entry) => entry && entry.name === "settings.section" && typeof entry.inject === "function");
  assert.ok(section);
  const { props, store } = sectionProps(section);
  await waitForCredentials(store);
  assert.equal(store.getSnapshot().keyState.BRAVE_API_KEY?.configured, true);
  assert.equal((store.getSnapshot().readErrors ?? []).length, 0);
  props.editKey("BRAVE_API_KEY", "sk-remote");
  await props.save();
  assert.equal(writes, 1, "the remote credentials face still receives saves");
  assert.equal(store.getSnapshot().keyState.BRAVE_API_KEY?.configured, true);
});
