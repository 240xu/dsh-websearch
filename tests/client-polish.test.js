// tests/client-polish.test.js — client accessibility, locale, and error-contract
// coverage added for the audit follow-up.
//
// Run: node --test tests/client-polish.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { captureGlobals, waitForCredentials, waitForReady, withGlobal } from "./lib/client-fixtures.js";

const CLIENT = new URL("../lib/client.js", import.meta.url);
const PKG = new URL("../package.json", import.meta.url);
const globals = captureGlobals("fetch", "document");
afterEach(() => globals.restore());

function loadModule(windowExtras = {}) {
  const src = readFileSync(CLIENT, "utf8");
  let captured;
  const listeners = new Map();
  const fakeWindow = {
    __ModuleLoader__: { load: (entry) => { captured = entry; } },
    addEventListener: (event, handler) => {
      const bucket = listeners.get(event) ?? [];
      bucket.push(handler);
      listeners.set(event, bucket);
    },
    removeEventListener: (event, handler) => {
      const bucket = listeners.get(event);
      if (bucket === undefined) return;
      listeners.set(event, bucket.filter((entry) => entry !== handler));
    },
    dispatchEvent: () => true,
    ...windowExtras,
  };
  // eslint-disable-next-line no-new-func
  new Function("window", "CustomEvent", src)(fakeWindow, class {});
  const module = captured.factory((name) => {
    if (name === "react/jsx-runtime") {
      return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol("Fragment") };
    }
    if (name === "react") {
      return {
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
    }
    throw new Error(`unexpected require: ${name}`);
  });
  return { module, window: fakeWindow, listeners };
}

/** Extract one dictionary object literal from the client source. */
function grabDictionary(src, name) {
  const start = src.indexOf("const " + name + " = {");
  assert.notEqual(start, -1, `${name} dictionary exists`);
  let depth = 0;
  let end = src.indexOf("{", start);
  for (; end < src.length; end += 1) {
    if (src[end] === "{") depth += 1;
    else if (src[end] === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  // eslint-disable-next-line no-new-func
  return new Function("return (" + src.slice(src.indexOf("{", start), end + 1) + ")")();
}

function makeT(dict) {
  return (key, params) => {
    let text = typeof dict[key] === "string" ? dict[key] : key;
    if (params !== undefined) {
      text = text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
    }
    return text;
  };
}

function defaultSettings() {
  return {
    ok: true,
    writable: true,
    value: {
      numResults: 8,
      enableExa: true,
      enableParallel: true,
      enableDdg: true,
      enableSearxng: true,
      intervention: "balanced",
      cacheEnabled: true,
      cacheTtl: 900,
      readerFallback: false,
    },
    base: {},
    user: {},
    revision: 1,
  };
}

function defaultRemote() {
  return {
    $on: () => () => {},
    credentials: {
      describe: async (refs) => {
        const list = Array.isArray(refs) ? refs : [refs];
        return {
          ok: true,
          value: Object.fromEntries(list.map((ref) => [ref, { configured: false, writable: true }])),
        };
      },
      set: async () => ({ ok: true }),
    },
  };
}

function bootCard(options = {}) {
  const { module, window, listeners } = loadModule(options.windowExtras);
  const sections = [];
  const registrations = [];
  const requests = [];
  const remote = options.remote ?? defaultRemote();
  const settings = options.settings ?? defaultSettings();
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const record = { method, url: String(url), body: init.body };
    requests.push(record);
    if (options.fetch) return options.fetch(record, init);
    if (method === "POST") {
      const reply = options.onWrite
        ? await options.onWrite(record, init)
        : { ok: true, writable: true, value: settings.value, base: settings.base, user: settings.user, revision: (settings.revision ?? 0) + 1 };
      return { ok: true, status: 200, json: async () => reply };
    }
    return { ok: true, status: 200, json: async () => settings };
  };
  const locale = options.locale ?? { register() {}, bind: () => (key, params) => makeT(options.localeDict ?? {})(key, params) };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale,
    get: (name) => {
      if (name === "connection") return options.connection;
      if (name === "remote") return remote;
      if (name === "settingsScope") return options.settingsScope;
      return undefined;
    },
    slots: {
      inject: (_name, fn) => { sections.push(fn?.()); },
      register: (desc, component) => {
        registrations.push({ ...desc, component });
        sections.push({ ...desc, component });
        return () => {};
      },
    },
    remote,
  };
  module.apply(ctx);
  const section = sections.find((entry) => entry && typeof entry.inject === "function");
  const props = section.inject();
  const store = props.hooks.unifiedSearchCard;
  return { module, window, listeners, ctx, props, store, component: section.component, requests, sections, registrations };
}

function render(component, props, t) {
  const hostProps = { ...props, t };
  hostProps.useUnifiedSearchCard = () => props.hooks.unifiedSearchCard.getSnapshot();
  const nodes = [];
  const parents = new WeakMap();
  const walk = (node, parent = null) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((child) => walk(child, parent)); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {}), parent); return; }
    nodes.push(node);
    if (parent !== null) parents.set(node, parent);
    walk(node.props?.children ?? [], node);
  };
  walk(component(hostProps));
  return { nodes, parents };
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node.type === "function") return textOf(node.type(node.props ?? {}));
  return textOf(node.props?.children);
}

function accessibleName(node, nodes, parents) {
  const props = node.props ?? {};
  const ariaLabel = props["aria-label"];
  if (typeof ariaLabel === "string" && ariaLabel.trim() !== "") return ariaLabel.trim();
  if (node.type === "input" || node.type === "select" || node.type === "textarea") {
    let current = node;
    while (parents.has(current)) {
      const parent = parents.get(current);
      if (parent?.type === "label") {
        const text = textOf(parent).trim();
        if (text !== "") return text;
      }
      current = parent;
    }
  }
  return textOf(node).trim();
}

function captureCss() {
  const styles = [];
  withGlobal("document", {
    querySelector: () => null,
    createElement: () => ({ dataset: {}, textContent: "" }),
    head: { appendChild: (tag) => styles.push(tag) },
  }, () => {
    loadModule();
  });
  return styles[0]?.textContent ?? "";
}

function parseRules(css) {
  const rules = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1].trim();
    if (selectors.startsWith("@")) continue;
    rules.push({ selectors, declarations: match[2] });
  }
  return rules;
}

function declarationsFor(rules, selector) {
  return rules
    .filter((rule) => rule.selectors.split(",").map((part) => part.trim()).includes(selector))
    .map((rule) => rule.declarations)
    .join(";");
}

const SOURCE = readFileSync(CLIENT, "utf8");
const ZH = grabDictionary(SOURCE, "zh");
const EN = grabDictionary(SOURCE, "en");

test("every backend with a note exposes its note as a referenced sr-only description", async () => {
  for (const [locale, dict] of [["zh", ZH], ["en", EN]]) {
    const { props, component } = bootCard({ localeDict: dict });
    await waitForReady(props.hooks.unifiedSearchCard);
    const { nodes, parents } = render(component, props, makeT(dict));
    const checkboxes = nodes.filter((node) => node.type === "input" && node.props?.type === "checkbox");
    assert.equal(checkboxes.length, 15, `${locale}: all built-in backend switches render`);
    let described = 0;
    for (const checkbox of checkboxes) {
      let label;
      let current = checkbox;
      while (parents.has(current)) {
        current = parents.get(current);
        if (current?.type === "label") { label = current; break; }
      }
      assert.ok(label, `${locale}: checkbox ${checkbox.props?.id} has a label`);
      const title = label.props?.title;
      if (title === undefined) continue;
      described += 1;
      assert.ok(Object.values(dict).includes(title), `${locale}: title uses the dictionary note`);
      const name = accessibleName(checkbox, nodes, parents);
      assert.ok(name.length > 0, `${locale}: ${checkbox.props?.id} has an accessible name`);
      assert.equal(typeof checkbox.props.name, "string", `${locale}: ${checkbox.props?.id} exposes a name`);
      assert.ok(checkbox.props.name.length > 0, `${locale}: ${checkbox.props?.id} name is not empty`);
      assert.equal(typeof checkbox.props["aria-label"], "string", `${locale}: ${checkbox.props?.id} has an aria-label`);
      assert.ok(checkbox.props["aria-label"].trim().length > 0, `${locale}: ${checkbox.props?.id} aria-label is not empty`);
      const ids = String(checkbox.props["aria-describedby"] ?? "").split(/\s+/).filter(Boolean);
      assert.ok(ids.length > 0, `${locale}: ${checkbox.props?.id} is described by its note`);
      const noteNode = ids
        .map((id) => nodes.find((node) => node.props?.id === id))
        .find((node) => node !== undefined && /\bwsc-srOnly\b/.test(String(node.props?.className ?? "")));
      assert.ok(noteNode, `${locale}: ${checkbox.props?.id} references a rendered sr-only note`);
      assert.equal(textOf(noteNode).trim(), title, `${locale}: the note text matches the title annotation`);
    }
    assert.ok(described >= 7, `${locale}: every noted backend is described (got ${described})`);
  }

  const css = captureCss();
  const rules = parseRules(css);
  const srOnly = declarationsFor(rules, ".wsc-srOnly");
  assert.notEqual(srOnly, "", "the sr-only class is styled");
  assert.match(srOnly, /position:absolute/);
  assert.match(srOnly, /width:1px/);
  assert.match(srOnly, /height:1px/);
  assert.match(srOnly, /overflow:hidden/);
  assert.match(srOnly, /clip:rect\(0,0,0,0\)/);
  assert.doesNotMatch(srOnly, /(?:#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\()/i, "sr-only uses no literal color");
});

test("open-settings hint and credential failure copy are localized in both locales", async () => {
  for (const key of ["openSettingsHint", "keyWriteRejected", "keyServiceUnavailable", "keyEnvShadowed", "keyPermissionDenied", "keyRateLimited"]) {
    assert.equal(typeof ZH[key], "string", `zh.${key} exists`);
    assert.equal(typeof EN[key], "string", `en.${key} exists`);
    assert.ok(ZH[key].trim().length > 0);
    assert.ok(EN[key].trim().length > 0);
    assert.doesNotMatch(EN[key], /[\u4e00-\u9fff]/, `en.${key} has no Chinese text`);
  }
  assert.match(ZH.openSettingsHint, /统一搜索设置/);
  assert.doesNotMatch(EN.openSettingsHint, /[\u4e00-\u9fff]/);

  for (const [locale, dict] of [["zh", ZH], ["en", EN]]) {
    const toasts = [];
    const { window, listeners } = bootCard({
      localeDict: dict,
      windowExtras: {
        __dshDevkit: {
          toast: (text, options) => { toasts.push({ text, options }); },
        },
      },
    });
    const handlers = listeners.get("dsh-websearch:open-settings") ?? [];
    assert.equal(handlers.length, 1, `${locale}: the open-settings listener is installed`);
    handlers[0]();
    assert.equal(toasts.length, 1, `${locale}: the listener shows a toast`);
    assert.equal(toasts[0].text, dict.openSettingsHint, `${locale}: toast uses the localized hint`);
    assert.equal(window.__dshWebsearchSettingsReady, true);
  }

  for (const [locale, dict] of [["zh", ZH], ["en", EN]]) {
    const remote = {
      $on: () => () => {},
      credentials: {
        describe: async () => ({ ok: true, value: { BRAVE_API_KEY: { configured: false, writable: true } } }),
        set: async () => ({ ok: false, error: { message: "sk-live-secret rejected" } }),
      },
    };
    const { props, store, component } = bootCard({ remote, localeDict: dict });
    await waitForCredentials(store);
    props.editKey("BRAVE_API_KEY", "sk-live-secret");
    await props.save();
    const snap = store.getSnapshot();
    const failure = (snap.failedKeys ?? []).find((entry) => entry.ref === "BRAVE_API_KEY");
    assert.equal(failure?.reason, "write-rejected", `${locale}: the fallback is the stable code`);
    const { nodes } = render(component, props, makeT(dict));
    const error = nodes.find((node) => node.props?.id === "wsc-key-error-BRAVE_API_KEY");
    assert.ok(error, `${locale}: the key error renders`);
    const message = textOf(error);
    assert.ok(message.includes(dict.keyFailed), `${locale}: error keeps the localized prefix`);
    assert.ok(message.includes(dict.keyWriteRejected), `${locale}: fallback reason is localized`);
    assert.ok(!message.includes("write rejected") || locale === "en", `${locale}: no raw English fallback in Chinese UI`);
    assert.ok(!message.includes("sk-live-secret"), `${locale}: no secret leaks into the error`);
  }
});

test("a credential save confirms by re-reading instead of optimistically marking configured", async () => {
  const calls = [];
  let configured = false;
  const remote = {
    $on: () => () => {},
    credentials: {
      describe: async (refs) => {
        const ref = Array.isArray(refs) ? refs[0] : refs;
        calls.push("describe");
        return { ok: true, value: { [ref]: { configured, writable: true } } };
      },
      set: async () => {
        calls.push("set");
        return { ok: true };
      },
    },
  };
  const { props, store } = bootCard({ remote });
  await waitForCredentials(store);
  props.editKey("BRAVE_API_KEY", "sk-new");
  await props.save();
  assert.deepEqual(calls.slice(-2), ["set", "describe"], "the write is followed by a fresh read");
  assert.equal(store.getSnapshot().keyState.BRAVE_API_KEY.configured, false,
    "a successful write alone must not paint the key as configured");
  assert.equal(store.getSnapshot().stagedCount, 0, "the write still consumes the draft");
});

test("a post-write credential read failure stays unknown and keeps the read-error hint", async () => {
  let wrote = false;
  const remote = {
    $on: () => () => {},
    credentials: {
      describe: async () => {
        if (!wrote) return { ok: true, value: { BRAVE_API_KEY: { configured: false, writable: true } } };
        return { ok: false, error: { code: "gateway/internal", message: "boom /home/secret" } };
      },
      set: async () => { wrote = true; return { ok: true }; },
    },
  };
  const { props, store, component } = bootCard({ remote });
  await waitForCredentials(store);
  props.editKey("BRAVE_API_KEY", "sk-test");
  await props.save();
  const snap = store.getSnapshot();
  assert.notEqual(snap.keyState.BRAVE_API_KEY?.configured, true, "a failed confirmation is not configured");
  assert.equal(snap.keyState.BRAVE_API_KEY?.configured, undefined, "a failed confirmation stays unknown");
  assert.ok(snap.readErrors.some((entry) => entry.ref === "BRAVE_API_KEY"), "the read failure is recorded");
  assert.ok(!JSON.stringify(snap.readErrors).includes("/home/secret"), "raw host text is never stored");
  const { nodes } = render(component, props, makeT(EN));
  const badges = nodes.filter((node) =>
    node.type === "span" && node.props.className === "wsc-badge" && node.props.children === EN.keyReadFailedBadge
  );
  assert.equal(badges.length, 1, "the failed confirmation shows the read-failed badge for that key");
});

test("a confirmed credential read marks the key configured and clears the read error", async () => {
  let configured = false;
  const calls = [];
  const remote = {
    $on: () => () => {},
    credentials: {
      describe: async () => {
        calls.push("describe");
        return { ok: true, value: { BRAVE_API_KEY: { configured, writable: true } } };
      },
      set: async () => { calls.push("set"); configured = true; return { ok: true }; },
    },
  };
  const { props, store } = bootCard({ remote });
  await waitForCredentials(store);
  props.editKey("BRAVE_API_KEY", "sk-good");
  await props.save();
  assert.deepEqual(calls.slice(-2), ["set", "describe"], "the write is confirmed by a fresh read");
  const snap = store.getSnapshot();
  assert.equal(snap.keyState.BRAVE_API_KEY.configured, true);
  assert.equal(snap.readErrors.some((entry) => entry.ref === "BRAVE_API_KEY"), false);
});

test("settings write errors preserve structured code and field without message regex", async () => {
  const cases = [
    {
      name: "nested error object",
      payload: { ok: false, error: { code: "SETTINGS_INVALID_FIELD", field: "cacheTtl", message: "host detail" } },
      edit: ["cacheTtl", "930"],
      field: "cacheTtl",
    },
    {
      name: "top-level code and field",
      payload: { ok: false, code: "SETTINGS_INVALID_FIELD", field: "numResults", error: "host detail" },
      edit: ["numResults", "9"],
      field: "numResults",
    },
  ];
  for (const testCase of cases) {
    let gets = 0;
    const { props, store } = bootCard({
      fetch: async (record) => {
        if (record.method !== "POST") {
          gets += 1;
          return { ok: true, status: 200, json: async () => defaultSettings() };
        }
        return { ok: false, status: 400, json: async () => testCase.payload };
      },
    });
    await waitForReady(props.hooks.unifiedSearchCard);
    props.edit(testCase.edit[0], testCase.edit[1]);
    await props.save();
    const snap = store.getSnapshot();
    assert.deepEqual(snap.failedFields, [testCase.field], testCase.name);
    assert.equal(snap.failed, true, testCase.name);
    assert.equal(snap.conflict, false, testCase.name);
    assert.equal(gets, 1, `${testCase.name}: a field error does not reload`);
  }
});

test("settings conflict classification prefers structured code over message text", async () => {
  {
    let gets = 0;
    const { props, store } = bootCard({
      fetch: async (record) => {
        if (record.method !== "POST") {
          gets += 1;
          return { ok: true, status: 200, json: async () => defaultSettings() };
        }
        return { ok: false, status: 400, json: async () => ({ ok: false, code: "SETTINGS_CONFLICT", error: "changed" }) };
      },
    });
    await waitForReady(props.hooks.unifiedSearchCard);
    props.edit("numResults", "9");
    await props.save();
    const snap = store.getSnapshot();
    assert.equal(snap.conflict, true, "the code classifies the conflict even on a non-409 status");
    assert.ok(gets >= 2, "a conflict reloads the settings revision");
  }
  {
    const { props, store } = bootCard({
      fetch: async (record) => {
        if (record.method !== "POST") return { ok: true, status: 200, json: async () => defaultSettings() };
        return {
          ok: false,
          status: 400,
          json: async () => ({ ok: false, code: "SETTINGS_INVALID_FIELD", field: "numResults", error: "mentions SETTINGS_CONFLICT in prose" }),
        };
      },
    });
    await waitForReady(props.hooks.unifiedSearchCard);
    props.edit("numResults", "9");
    await props.save();
    const snap = store.getSnapshot();
    assert.equal(snap.conflict, false, "a structured non-conflict code is not reclassified by message text");
    assert.deepEqual(snap.failedFields, ["numResults"]);
  }
});

test("field parsing from the message is only the legacy fallback when no structured code exists", async () => {
  const { props, store } = bootCard({
    fetch: async (record) => {
      if (record.method !== "POST") return { ok: true, status: 200, json: async () => defaultSettings() };
      return {
        ok: false,
        status: 400,
        json: async () => ({ ok: false, code: "SETTINGS_FAILED", error: 'invalid value for "cacheTtl"' }),
      };
    },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("cacheTtl", "930");
  await props.save();
  const snap = store.getSnapshot();
  assert.equal(snap.failed, true);
  assert.deepEqual(snap.failedFields, [], "a structured code suppresses the message regex");
});

test("legacy settings errors without code or field still map the named field", async () => {
  const { props, store } = bootCard({
    fetch: async (record) => {
      if (record.method !== "POST") return { ok: true, status: 200, json: async () => defaultSettings() };
      return { ok: false, status: 400, json: async () => ({ ok: false, error: 'invalid value for "cacheTtl"' }) };
    },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("cacheTtl", "930");
  await props.save();
  assert.deepEqual(store.getSnapshot().failedFields, ["cacheTtl"]);
});

test("toggle conflict classification uses the structured code, not a message match", async () => {
  const settings = defaultSettings();
  settings.value.enableBrave = false;
  {
    const { props, store } = bootCard({
      settings,
      onWrite: () => ({ ok: false, code: "SETTINGS_CONFLICT", error: "changed" }),
    });
    await waitForReady(props.hooks.unifiedSearchCard);
    await props.setToggle("brave", true);
    assert.equal(store.getSnapshot().toggleConflict, true);
  }
  {
    const { props, store } = bootCard({
      settings,
      onWrite: () => ({ ok: false, code: "SETTINGS_FAILED", error: "prose mentions SETTINGS_CONFLICT" }),
    });
    await waitForReady(props.hooks.unifiedSearchCard);
    await props.setToggle("brave", true);
    assert.equal(store.getSnapshot().toggleFailed, true);
    assert.equal(store.getSnapshot().toggleConflict, false, "a non-conflict code is not overridden by message text");
  }
});

test("credential write failures preserve a safe structured code and field", async () => {
  for (const testCase of [
    { code: "credential/rejected", field: "value", expectedCode: "credential/rejected", expectedField: "value" },
    { code: "../etc/passwd", field: "../../field", expectedCode: "write-rejected", expectedField: undefined },
  ]) {
    const remote = {
      $on: () => () => {},
      credentials: {
        describe: async () => ({ ok: true, value: { BRAVE_API_KEY: { configured: false, writable: true } } }),
        set: async () => ({
          ok: false,
          error: { code: testCase.code, field: testCase.field, message: "sk-secret /home/secret" },
        }),
      },
    };
    const { props, store } = bootCard({ remote });
    await waitForCredentials(store);
    props.editKey("BRAVE_API_KEY", "sk-secret");
    await props.save();
    const snap = store.getSnapshot();
    const failure = (snap.failedKeys ?? []).find((entry) => entry.ref === "BRAVE_API_KEY");
    assert.ok(failure, "the failure is reported");
    assert.equal(failure.reason, testCase.expectedCode);
    assert.equal(failure.field, testCase.expectedField);
    assert.ok(!JSON.stringify(snap.failedKeys).includes("sk-secret"));
    assert.ok(!JSON.stringify(snap.failedKeys).includes("/home/secret"));
  }
});

test("package manifest inject lists only host packages that provide the used services", () => {
  const pkg = JSON.parse(readFileSync(PKG, "utf8"));
  assert.equal(pkg.dsh?.client?.platform, "web");
  assert.deepEqual(pkg.dsh?.client?.inject, [
    "@deepseek-ai/dsh-client-locale",
    "@deepseek-ai/dsh-client-ui-settings",
    "@deepseek-ai/dsh-api-remotes",
  ]);
  assert.equal(pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-runtime"), false);
  assert.equal(pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-connection"), false);
});

test("client BACKENDS entries no longer carry unused mixed-language labels", () => {
  const start = SOURCE.indexOf("const BACKENDS = [");
  const end = SOURCE.indexOf("];", start);
  assert.ok(start >= 0 && end > start, "the BACKENDS table exists");
  assert.doesNotMatch(SOURCE.slice(start, end), /\blabel\s*:/);
});
