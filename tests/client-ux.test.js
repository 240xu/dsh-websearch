// tests/client-ux.test.js — accessibility and interaction contracts for the
// settings card: semantic groups, accessible names, ARIA references, status
// feedback, focus visibility, copy completeness, and non-regression of the
// read-only / optimistic-toggle behaviour.
//
// Run: node --test tests/client-ux.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { captureGlobals, waitForCredentials, waitForReady, waitForSnapshot, withGlobal } from "./lib/client-fixtures.js";

const CLIENT = new URL("../lib/client.js", import.meta.url);
const globals = captureGlobals("fetch", "document");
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

/** Settings payload with every group populated. */
function defaultSettings() {
  return {
    ok: true,
    writable: true,
    value: {
      numResults: 8,
      enableExa: true,
      enableBrave: true,
      intervention: "balanced",
      cacheEnabled: true,
      cacheTtl: 900,
      timeSensitiveCacheTtl: 300,
      readerFallback: false,
    },
    base: {},
    user: {},
    revision: 1,
  };
}

/** Credentials face that reports every reference as unset and writable. */
function defaultRemote() {
  return {
    $on: () => () => {},
    credentials: {
      describe: async (refs) => {
        const list = Array.isArray(refs) ? refs : [refs];
        return {
          ok: true,
          value: { credentials: Object.fromEntries(list.map((ref) => [ref, { configured: false, writable: true }])) },
        };
      },
      set: async () => ({ ok: true }),
    },
  };
}

/**
 * Boot one real controller through apply(), returning its slot props, store
 * and render component.
 * @param {object} [options]
 */
function bootCard(options = {}) {
  const module = loadModule();
  const sections = [];
  const requests = [];
  const remote = options.remote ?? defaultRemote();
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const record = { method, url: String(url), body: init.body };
    requests.push(record);
    if (options.fetch) return options.fetch(record, init);
    if (method === "POST") {
      const reply = options.onWrite
        ? await options.onWrite(record, init)
        : { ok: true, writable: true, value: (options.settings ?? defaultSettings()).value, base: {}, user: {}, revision: 2 };
      return { ok: true, status: 200, json: async () => reply };
    }
    return { ok: true, status: 200, json: async () => (options.settings ?? defaultSettings()) };
  };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: (name) => (name === "connection" ? options.connection : name === "remote" ? remote : undefined),
    slots: {
      inject: (_name, fn) => { sections.push(fn?.()); },
      register: (desc, component) => { sections.push({ ...desc, component }); return () => {}; },
    },
    remote,
  };
  module.apply(ctx);
  const section = sections.find((entry) => entry && typeof entry.inject === "function");
  const props = section.inject();
  const store = props.hooks.unifiedSearchCard;
  return { module, props, store, component: section.component, requests };
}

const KEY_T = (key) => key;

/** Expand the real component tree to host elements and record parent links. */
function render(component, props, t = KEY_T) {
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

/** Recursively collect rendered text from a node. */
function textOf(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node.type === "function") return textOf(node.type(node.props ?? {}));
  return textOf(node.props?.children);
}

/** True when `node` lives anywhere below `ancestor` in the rendered tree. */
function isDescendant(node, ancestor, parents) {
  let current = node;
  while (parents.has(current)) {
    current = parents.get(current);
    if (current === ancestor) return true;
  }
  return false;
}

/** Accessible name from aria-label, aria-labelledby, text, or a wrapping label. */
function accessibleName(node, nodes, parents) {
  const props = node.props ?? {};
  const ariaLabel = props["aria-label"];
  if (typeof ariaLabel === "string" && ariaLabel.trim() !== "") return ariaLabel.trim();
  const labelledBy = props["aria-labelledby"];
  if (typeof labelledBy === "string" && labelledBy.trim() !== "") {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => nodes.find((entry) => entry.props?.id === id))
      .filter(Boolean)
      .map(textOf)
      .join(" ")
      .trim();
    if (text !== "") return text;
  }
  if (node.type === "button" || node.type === "a") return textOf(node).trim();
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
    const labels = nodes.filter((entry) => entry.type === "label" && entry.props?.htmlFor === props.id);
    const text = labels.map(textOf).join(" ").trim();
    if (text !== "") return text;
  }
  return "";
}

/** Every aria-describedby / aria-labelledby token must name a rendered id. */
function assertReferencesResolve(nodes, label) {
  const ids = new Set();
  for (const node of nodes) {
    const id = node.props?.id;
    if (typeof id === "string" && id !== "") {
      assert.equal(ids.has(id), false, `${label}: duplicate id "${id}"`);
      ids.add(id);
    }
  }
  for (const node of nodes) {
    for (const attr of ["aria-describedby", "aria-labelledby"]) {
      const raw = node.props?.[attr];
      if (raw === undefined || raw === null || raw === "") continue;
      const value = Array.isArray(raw) ? raw.join(" ") : String(raw);
      for (const id of value.split(/\s+/).filter(Boolean)) {
        assert.ok(ids.has(id), `${label}: ${String(node.type)} ${attr} references missing id "${id}"`);
      }
    }
  }
}

/** Capture the plugin stylesheet injected at module load. */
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

/** Parse flat CSS rules; rules nested inside @media are kept by selector. */
function parseRules(css) {
  const rules = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1].trim();
    if (selectors.startsWith("@")) continue;
    rules.push({ selectors, declarations: match[2] });
  }
  return rules;
}

/** Declarations from every rule whose selector list contains `selector`. */
function declarationsFor(rules, selector) {
  return rules
    .filter((rule) => rule.selectors.split(",").map((part) => part.trim()).includes(selector))
    .map((rule) => rule.declarations)
    .join(";");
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

test("main settings groups are labelled sections with stable unique heading ids", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const { nodes, parents } = render(component, props);
  const headings = nodes.filter((node) => typeof node.type === "string" && /^h[1-6]$/.test(node.type));
  assert.ok(headings.length >= 9, "the card keeps every group heading");
  const headingIds = new Set();
  for (const heading of headings) {
    const id = heading.props?.id;
    assert.ok(typeof id === "string" && id.length > 0, "every heading has a stable id");
    assert.equal(headingIds.has(id), false, `heading id "${id}" is unique`);
    headingIds.add(id);
    assert.equal(heading.type, "h4", "headings keep the card's h4 level");
  }
  const expected = new Map([
    ["wsc-heading-free", "groupFree"],
    ["wsc-heading-keyed", "groupKeyed"],
    ["wsc-heading-metered", "groupMetered"],
    ["wsc-heading-custom", "customTitle"],
    ["wsc-heading-intervention", "interventionLabel"],
    ["wsc-heading-globals", "globalsTitle"],
    ["wsc-heading-shaping", "shapingTitle"],
    ["wsc-heading-advanced", "advancedTitle"],
    ["wsc-heading-optional", "optionalTitle"],
  ]);
  assert.equal(headingIds.size, expected.size, "every group heading is covered exactly once");
  for (const [id, copyKey] of expected) {
    const heading = nodes.find((node) => node.props?.id === id);
    assert.ok(heading, `heading #${id} exists`);
    assert.equal(textOf(heading), copyKey);
    const section = nodes.find((node) => node.type === "section"
      && String(node.props?.["aria-labelledby"] ?? "").split(/\s+/).includes(id));
    assert.ok(section, `a section is labelled by #${id}`);
    assert.equal(isDescendant(heading, section, parents), true, `#${id} labels its own section`);
  }
});

test("every form control and link exposes an accessible name", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const { nodes, parents } = render(component, props);
  const controls = nodes.filter((node) => ["input", "select", "textarea", "button", "a"].includes(node.type));
  assert.ok(controls.length >= 25, "the full card renders its controls");
  const missing = controls
    .filter((node) => accessibleName(node, nodes, parents) === "")
    .map((node) => `${node.type}#${node.props?.id ?? "(no id)"}`);
  assert.deepEqual(missing, [], "every interactive control needs a discernible name");
  const checkboxes = nodes.filter((node) => node.type === "input" && node.props?.type === "checkbox");
  assert.ok(checkboxes.length >= 10, "backend switches render as checkboxes");
  for (const checkbox of checkboxes) {
    assert.notEqual(accessibleName(checkbox, nodes, parents), "", "backend switches are named by their labels");
  }
});

test("aria-describedby and aria-labelledby always resolve across card states", async () => {
  const cases = [];

  // Default ready card.
  {
    const { props, component } = bootCard();
    await waitForReady(props.hooks.unifiedSearchCard);
    cases.push(["default", render(component, props).nodes]);
  }
  // User-level and base-level enabledBackends overrides.
  for (const source of ["user", "base"]) {
    const settings = defaultSettings();
    settings.value.enabledBackends = ["brave"];
    settings[source] = { enabledBackends: ["brave"] };
    const { props, component } = bootCard({ settings });
    await waitForReady(props.hooks.unifiedSearchCard);
    cases.push([`${source} override`, render(component, props).nodes]);
  }
  // Official and thorough tier hints.
  for (const tier of ["official", "thorough"]) {
    const settings = defaultSettings();
    settings.value.intervention = tier;
    const { props, component } = bootCard({ settings });
    await waitForReady(props.hooks.unifiedSearchCard);
    cases.push([`${tier} tier`, render(component, props).nodes]);
  }
  // Validation failure, key failure and toggle failure.
  {
    const { props, component } = bootCard();
    await waitForReady(props.hooks.unifiedSearchCard);
    props.edit("numResults", "999");
    await props.save();
    cases.push(["invalid field", render(component, props).nodes]);
  }
  {
    const { props, component } = bootCard({
      remote: {
        $on: () => () => {},
        credentials: {
          describe: async (refs) => {
            const list = Array.isArray(refs) ? refs : [refs];
            return { ok: true, value: { credentials: Object.fromEntries(list.map((ref) => [ref, { configured: false, writable: true }])) } };
          },
          set: async () => ({ ok: false, error: { message: "rejected" } }),
        },
      },
    });
    await waitForCredentials(props.hooks.unifiedSearchCard);
    props.editKey("BRAVE_API_KEY", "sk-bad");
    await props.save();
    cases.push(["key failure", render(component, props).nodes]);
  }
  {
    const settings = defaultSettings();
    settings.value.enableBrave = false;
    const { props, component } = bootCard({
      settings,
      onWrite: async () => ({ ok: false, error: "write failed" }),
    });
    await waitForReady(props.hooks.unifiedSearchCard);
    await props.setToggle("brave", true);
    cases.push(["toggle failure", render(component, props).nodes]);
  }
  // Read-only, credential read failure, refresh failure and unavailable.
  {
    const settings = defaultSettings();
    settings.writable = false;
    const { props, component } = bootCard({ settings });
    await waitForReady(props.hooks.unifiedSearchCard);
    cases.push(["read-only", render(component, props).nodes]);
  }
  {
    const { props, component } = bootCard({
      remote: {
        $on: () => () => {},
        credentials: { describe: async () => ({ ok: false }) },
      },
    });
    await waitForSnapshot(props.hooks.unifiedSearchCard, (snapshot) => snapshot.ready === true && (snapshot.readErrors ?? []).length > 0);
    cases.push(["credential read failure", render(component, props).nodes]);
  }
  {
    const { props, component } = bootCard();
    await waitForReady(props.hooks.unifiedSearchCard);
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ ok: false, reason: "busy" }) });
    await props.retry();
    cases.push(["refresh failure", render(component, props).nodes]);
  }
  {
    const { props, component } = bootCard({
      fetch: async () => ({ ok: true, status: 503, json: async () => ({ ok: false, writable: false, reason: "settings-unavailable" }) }),
    });
    await waitForReady(props.hooks.unifiedSearchCard);
    cases.push(["unavailable", render(component, props).nodes]);
  }

  for (const [label, nodes] of cases) assertReferencesResolve(nodes, label);
});

test("the custom backend editor links its hint and errors to the textarea", async () => {
  {
    const { props, component } = bootCard();
    await waitForReady(props.hooks.unifiedSearchCard);
    props.edit("customBackends", "{ not json");
    await props.save();
    const { nodes } = render(component, props);
    const editor = nodes.find((node) => node.type === "textarea" && node.props?.id === "wsc-customBackends");
    assert.ok(editor, "the custom backend editor renders");
    assert.equal(String(editor.props["aria-invalid"]), "true");
    const describedBy = String(editor.props["aria-describedby"] ?? "").split(/\s+/).filter(Boolean);
    assert.ok(describedBy.includes("wsc-custom-hint"), "textarea points at its visible hint");
    assert.ok(describedBy.includes("wsc-custom-invalid-error"), "textarea points at its invalid JSON error");
    assert.ok(nodes.some((node) => node.props?.id === "wsc-custom-hint"), "the hint id renders");
    assert.ok(nodes.some((node) => node.props?.id === "wsc-custom-invalid-error"), "the error id renders");
  }
  {
    const settings = defaultSettings();
    settings.value.customBackends = [];
    settings.diagnostics = {
      customBackends: ['custom backend "acme" endpoint must be HTTPS'],
      domains: "includeDomains exceeds 20",
    };
    const { props, component } = bootCard({ settings });
    await waitForReady(props.hooks.unifiedSearchCard);
    const { nodes } = render(component, props);
    assertReferencesResolve(nodes, "custom backend diagnostics");
    const editor = nodes.find((node) => node.type === "textarea" && node.props?.id === "wsc-customBackends");
    assert.ok(editor);
    const describedBy = String(editor.props["aria-describedby"] ?? "").split(/\s+/).filter(Boolean);
    for (const id of ["wsc-custom-entry-error-0", "wsc-domains-error", "wsc-custom-hint", "wsc-custom-schema-hint"]) {
      assert.ok(describedBy.includes(id), `textarea is described by ${id}`);
      assert.ok(nodes.some((node) => node.props?.id === id), `${id} renders`);
    }
  }
});

test("loading is a busy live status and the ready card is not a live region", async () => {
  {
    const { props, component } = bootCard({ fetch: () => new Promise(() => {}) });
    const { nodes } = render(component, props);
    const loading = nodes.find((node) => node.props?.role === "status" && textOf(node).includes("loading"));
    assert.ok(loading, "the loading state is a live status");
    assert.equal(String(loading.props["aria-live"]), "polite");
    assert.equal(String(loading.props["aria-busy"]), "true");
  }
  {
    const { props, component } = bootCard();
    await waitForReady(props.hooks.unifiedSearchCard);
    const { nodes } = render(component, props);
    const card = nodes.find((node) => String(node.props?.className ?? "").split(/\s+/).includes("wsc-card"));
    assert.ok(card);
    assert.notEqual(card.props?.role, "status");
    assert.equal(card.props?.["aria-live"], undefined, "the whole card must not be a live region");
    assert.equal(card.props?.["aria-busy"], undefined);
  }
});

test("saving marks the card busy and keeps the Save button focusable; success announces Saved", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const settings = defaultSettings();
  const { props, store, component } = bootCard({
    settings,
    onWrite: async () => {
      await gate;
      return {
        ok: true,
        writable: true,
        value: { ...settings.value, numResults: 4 },
        base: {},
        user: {},
        revision: 2,
      };
    },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "4");
  const saving = props.save();
  assert.equal(store.getSnapshot().saving, true);

  let { nodes } = render(component, props);
  let card = nodes.find((node) => String(node.props?.className ?? "").split(/\s+/).includes("wsc-card"));
  assert.equal(String(card.props["aria-busy"]), "true", "saving marks the card as busy");
  let saveButton = nodes.find((node) => node.type === "button" && textOf(node) === "saving");
  assert.ok(saveButton, "the Save button shows the saving label");
  assert.notEqual(saveButton.props.disabled, true, "saving must not disable the focused button");
  assert.equal(String(saveButton.props["aria-disabled"]), "true");
  assert.equal(store.getSnapshot().focusRequest, 0);

  release();
  await saving;
  assert.equal(store.getSnapshot().saving, false);
  ({ nodes } = render(component, props));
  card = nodes.find((node) => String(node.props?.className ?? "").split(/\s+/).includes("wsc-card"));
  assert.equal(card.props["aria-busy"], undefined, "busy clears after the save settles");
  saveButton = nodes.find((node) => node.type === "button" && textOf(node) === "save");
  assert.ok(saveButton, "the Save button returns to its idle label");
  assert.notEqual(saveButton.props.disabled, true, "the Save button stays focusable after save");
  assert.equal(saveButton.props["aria-disabled"], undefined);
  const live = nodes.find((node) => node.props?.role === "status" && textOf(node).includes("savedOk"));
  assert.ok(live, "the saved acknowledgement is announced in the status region");
});

test("a failed save announces the error and focuses the first invalid field", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "999");
  await props.save();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.failed, true);
  assert.ok(snapshot.failedFields.includes("numResults"));
  assert.equal(snapshot.focusRequest, 1);

  let selector;
  let focused = 0;
  const nodes = withGlobal("document", {
    querySelector: (value) => {
      selector = value;
      return { focus: () => { focused += 1; } };
    },
  }, () => render(component, props).nodes);
  assert.equal(selector, '.wsc-input[aria-invalid="true"]');
  assert.equal(focused, 1, "the invalid field receives focus once");
  const invalid = nodes.find((node) => node.type === "input" && node.props?.id === "wsc-numResults");
  assert.equal(String(invalid.props["aria-invalid"]), "true");
  const live = nodes.find((node) => node.props?.role === "status" && textOf(node).includes("saveFailed"));
  assert.ok(live, "the save failure is announced");

  props.edit("numResults", "7");
  assert.equal(store.getSnapshot().focusRequest, 1, "editing must not steal focus again");
});

test("invalid select controls carry aria-invalid so failed-save focus can reach them", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("researchGuidance", "yes");
  await props.save();
  const { nodes } = render(component, props);
  const select = nodes.find((node) => node.type === "select" && node.props?.id === "wsc-researchGuidance");
  assert.ok(select);
  assert.equal(String(select.props["aria-invalid"]), "true");
});

test("drafts, toggle failures, and credential read failures keep clear status semantics", async () => {
  {
    const { props, component } = bootCard();
    await waitForReady(props.hooks.unifiedSearchCard);
    props.edit("numResults", "9");
    const { nodes } = render(component, props);
    const hint = nodes.find((node) => node.type === "p" && textOf(node).includes("unsavedHint"));
    assert.ok(hint, "the unsaved hint renders");
    assert.equal(hint.props?.role, "status");
  }
  {
    const settings = defaultSettings();
    settings.value.enableBrave = false;
    const { props, component } = bootCard({
      settings,
      onWrite: async () => ({ ok: false, error: "write failed" }),
    });
    await waitForReady(props.hooks.unifiedSearchCard);
    await props.setToggle("brave", true);
    const { nodes } = render(component, props);
    const error = nodes.find((node) => node.props?.id === "wsc-toggle-error-brave");
    assert.ok(error, "the inline toggle error keeps its id");
    const checkbox = nodes.find((node) => node.type === "input" && node.props?.id === "wsc-backend-brave");
    assert.ok(String(checkbox.props["aria-describedby"] ?? "").split(/\s+/).includes("wsc-toggle-error-brave"));
    const announced = nodes.filter((node) => node.props?.role === "status" && textOf(node).includes("toggleFailed"));
    assert.equal(announced.length, 1, "toggle failure is announced once, not by both the row and the summary");
  }
  {
    const { props, component } = bootCard({
      remote: {
        $on: () => () => {},
        credentials: { describe: async () => ({ ok: false }) },
      },
    });
    await waitForSnapshot(props.hooks.unifiedSearchCard, (snapshot) => snapshot.ready === true && (snapshot.readErrors ?? []).length > 0);
    const { nodes } = render(component, props);
    const live = nodes.find((node) => node.props?.role === "status" && textOf(node).includes("credentialsReadFailed"));
    assert.ok(live, "credential read failures are announced");
    assert.ok(nodes.some((node) => node.type === "button" && textOf(node) === "retryCredentials"), "the retry action stays reachable");
  }
});

test("read-only state announces itself and disables controls without hiding them", async () => {
  const writable = bootCard();
  await waitForReady(writable.store);
  const writableNodes = render(writable.component, writable.props).nodes;
  const settings = defaultSettings();
  settings.writable = false;
  const readOnly = bootCard({ settings });
  await waitForReady(readOnly.store);
  const { nodes } = render(readOnly.component, readOnly.props);
  const fieldsets = nodes.filter((node) => node.type === "fieldset");
  assert.equal(fieldsets.length, 1);
  assert.equal(fieldsets[0].props.disabled, true, "read-only still disables the controls through the fieldset");
  const warning = nodes.find((node) => node.type === "p" && textOf(node).includes("readOnlyScope"));
  assert.ok(warning, "the read-only explanation stays visible");
  assert.equal(warning.props?.id, "wsc-read-only-scope");
  assert.equal(warning.props?.role, "status");
  assert.ok(String(fieldsets[0].props["aria-describedby"] ?? "").split(/\s+/).includes("wsc-read-only-scope"));
  assert.ok(String(fieldsets[0].props["aria-label"] ?? "").length > 0, "the form fieldset has a name");
  const save = nodes.find((node) => node.type === "button" && textOf(node) === "save");
  assert.equal(save.props.disabled, true, "a read-only scope cannot save");
  const countControls = (list) => list.filter((node) => ["input", "select", "textarea", "button", "a"].includes(node.type)).length;
  assert.equal(countControls(nodes), countControls(writableNodes), "read-only keeps the same controls rendered, not hidden");
  assert.equal(nodes.some((node) => node.props?.hidden === true), false);
});

test("backend toggles stay optimistic and roll back on failure", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const settings = defaultSettings();
  settings.value.enableBrave = false;
  const { props, store, component } = bootCard({
    settings,
    onWrite: async () => {
      await gate;
      return {
        ok: true,
        writable: true,
        value: { ...settings.value, enableBrave: true },
        base: {},
        user: {},
        revision: 2,
      };
    },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  const pending = props.setToggle("brave", true);
  assert.equal(store.getSnapshot().value.enableBrave, true, "the click paints before the reply");
  let checkbox = render(component, props).nodes.find((node) => node.type === "input" && node.props?.id === "wsc-backend-brave");
  assert.equal(checkbox.props.checked, true);
  release();
  await pending;
  assert.equal(store.getSnapshot().value.enableBrave, true);
  assert.equal(store.getSnapshot().toggleFailed, false);

  const failingSettings = defaultSettings();
  failingSettings.value.enableBrave = false;
  const failing = bootCard({
    settings: failingSettings,
    onWrite: async () => ({ ok: false, error: "write failed" }),
  });
  await waitForReady(failing.store);
  const fail = failing.props.setToggle("brave", true);
  assert.equal(failing.store.getSnapshot().value.enableBrave, true, "optimistic before the failure");
  await fail;
  const snapshot = failing.store.getSnapshot();
  assert.equal(snapshot.value.enableBrave, false, "a rejected write restores the host value");
  assert.equal(snapshot.toggleFailed, true);
  assert.equal(snapshot.toggleErrorId, "brave");
  const renderedNodes = render(failing.component, failing.props).nodes;
  checkbox = renderedNodes.find((node) => node.type === "input" && node.props?.id === "wsc-backend-brave");
  assert.equal(checkbox.props.checked, false);
});

test("interactive controls get token-based focus-visible rings without literal colors", () => {
  const css = captureCss();
  assert.ok(css.length > 0, "the stylesheet renders");
  const rules = parseRules(css);
  for (const selector of [".wsc-input:focus-visible", ".wsc-keyInput:focus-visible", ".wsc-link:focus-visible"]) {
    const declarations = declarationsFor(rules, selector);
    assert.notEqual(declarations, "", `${selector} rule exists`);
    assert.match(
      declarations,
      /outline:var\(--dsw-focus-ring-width\) solid var\(--dsw-focus-ring-color,var\(--dsw-alias-state-business-primary\)\)/,
      `${selector} uses the host focus ring tokens`,
    );
    assert.doesNotMatch(declarations, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, `${selector} avoids literal colors`);
  }
  for (const selector of [
    ".wsc-toggle:has(input:focus-visible)",
    ".wsc-btn:focus-visible",
    ".wsc-slider:has(.wsc-sliderInput:focus-visible)",
  ]) {
    const declarations = declarationsFor(rules, selector);
    assert.notEqual(declarations, "", `${selector} rule exists`);
    assert.match(declarations, /--dsw-focus-ring-color/);
    assert.match(declarations, /--dsw-alias-state-business-primary/);
    assert.doesNotMatch(declarations, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
  }
  assert.ok(
    css.indexOf(".wsc-input:focus-visible") > css.indexOf(".wsc-input:focus,"),
    "the focus-visible rule overrides the base :focus outline reset",
  );
  assert.match(declarationsFor(rules, ".wsc-toggle input:focus-visible"), /outline:none/);
  assert.match(declarationsFor(rules, ".wsc-toggle:has(input:focus-visible)"), /--dsw-focus-ring-color/);
});

test("zh and en dictionaries stay complete and cover every rendered key", async () => {
  const src = readFileSync(CLIENT, "utf8");
  const zh = grabDictionary(src, "zh");
  const en = grabDictionary(src, "en");
  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  assert.deepEqual(zhKeys, enKeys, "zh and en define the same keys");
  assert.ok(zhKeys.length >= 140, "no dictionary key was dropped");
  const placeholders = (value) => [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort().join(",");
  for (const key of zhKeys) {
    assert.equal(typeof zh[key], "string", `zh[${key}] is a string`);
    assert.equal(typeof en[key], "string", `en[${key}] is a string`);
    assert.ok(zh[key].trim().length > 0, `zh[${key}] is not empty`);
    assert.ok(en[key].trim().length > 0, `en[${key}] is not empty`);
    assert.equal(placeholders(zh[key]), placeholders(en[key]), `placeholders match for ${key}`);
    assert.doesNotMatch(en[key], /[\u4e00-\u9fff]/, `en[${key}] has no untranslated Chinese`);
  }
  const used = [...new Set([...src.matchAll(/\bt\("([A-Za-z0-9_]+)"\)/g)].map((match) => match[1]))];
  for (const key of used) {
    assert.ok(key in zh, `zh dictionary has static key ${key}`);
    assert.ok(key in en, `en dictionary has static key ${key}`);
  }
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const renderedKeys = new Set();
  render(component, props, (key) => { renderedKeys.add(key); return key; });
  for (const key of renderedKeys) {
    assert.ok(key in zh, `zh dictionary has rendered key ${key}`);
    assert.ok(key in en, `en dictionary has rendered key ${key}`);
  }
  for (const key of [
    "loading", "saving", "savedOk", "saveFailed", "savePartial", "conflictHint",
    "readOnlyScope", "unsavedHint", "toggleFailed", "keyReadFailed",
    "credentialsReadFailed", "invalidFields", "unavailable", "discard",
  ]) {
    assert.ok(key in zh && key in en, `state copy key ${key} is translated`);
  }
});
