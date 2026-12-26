// tests/client-compact-ui.test.js — compact keyless/metered grids, short
// visible backend names, and annotation-style parenthetical details.
//
// Run: node --test tests/client-compact-ui.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { captureGlobals, waitForReady, withGlobal } from "./lib/client-fixtures.js";

const CLIENT = new URL("../lib/client.js", import.meta.url);
const globals = captureGlobals("fetch", "document");
afterEach(() => globals.restore());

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
      useState: (initial) => [initial, () => {}],
    };
    throw new Error(`unexpected require: ${name}`);
  });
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

function bootCard() {
  const module = loadModule();
  const sections = [];
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      writable: true,
      value: { numResults: 8, enableExa: true, enableParallel: true, enableDdg: true, enableSearxng: true, intervention: "balanced" },
      base: {},
      user: {},
      revision: 1,
    }),
  });
  const remote = {
    $on: () => () => {},
    credentials: {
      describe: async (refs) => ({
        ok: true,
        value: Object.fromEntries((Array.isArray(refs) ? refs : [refs]).map((ref) => [ref, { configured: false, writable: true }])),
      }),
    },
  };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: (name) => (name === "remote" ? remote : undefined),
    slots: {
      inject: (_name, fn) => { sections.push(fn?.()); },
      register: (desc, component) => { sections.push({ ...desc, component }); return () => {}; },
    },
    remote,
  };
  module.apply(ctx);
  const section = sections.find((entry) => entry && typeof entry.inject === "function");
  return { props: section.inject(), component: section.component };
}

function flatten(component, props) {
  const hostProps = { ...props, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => props.hooks.unifiedSearchCard.getSnapshot();
  const nodes = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    nodes.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  return nodes;
}

function classList(node) {
  return typeof node.props?.className === "string" ? node.props.className.split(/\s+/) : [];
}

test("keyless and metered toggles use compact four/two-column grids", () => {
  const css = captureCss();
  assert.match(css, /\.wsc-togglesFree\{[^}]*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/,
    "the four keyless backends render in one compact row of four");
  assert.match(css, /\.wsc-togglesMetered\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/,
    "the two metered backends share one row of two");
  assert.match(css, /\.wsc-togglesFree \.wsc-toggle,\.wsc-togglesMetered \.wsc-toggle\{[^}]*padding:/,
    "compact rows use tighter toggle padding");
  const narrow = css.match(/@container wsc-card \(max-width: 420px\)\{([^}]*\{[^}]*\}[^}]*)\}/);
  assert.notEqual(narrow, null, "the narrow container query stays present");
  assert.doesNotMatch(narrow[1], /\.wsc-togglesFree\{[^}]*minmax\(0,1fr\)/,
    "narrow containers keep the four-column keyless row instead of collapsing it");
  assert.match(css, /@container wsc-card \(max-width: 340px\)\{\.wsc-togglesFree\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/,
    "very narrow phones fall back to a readable two-column keyless row");
});

test("keyless and metered grids carry the compact density classes", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  const grids = nodes.filter((node) => classList(node).includes("wsc-toggles"));
  assert.equal(grids.length, 2, "keyless and metered each have a toggle grid");
  assert.ok(grids.some((node) => classList(node).includes("wsc-togglesFree")), "keyless grid has the compact class");
  assert.ok(grids.some((node) => classList(node).includes("wsc-togglesMetered")), "metered grid has the compact class");
});

test("backend labels are short and parenthetical details become tooltip annotations", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  const labels = nodes.filter((node) => node.type === "label" && classList(node).includes("wsc-toggle"));
  const titles = labels.map((node) => node.props?.title).filter(Boolean);
  for (const key of [
    "backendExaNote",
    "backendParallelNote",
    "backendDdgNote",
    "backendSearxngNote",
    "backendFirecrawlNote",
    "backendTinyfishNote",
    "backendTavilyNote",
  ]) {
    assert.ok(titles.includes(key), `missing annotation for ${key}`);
  }
  const src = readFileSync(CLIENT, "utf8");
  for (const m of src.matchAll(/^\s*(backend[A-Z][A-Za-z]+|groupFree|groupMetered):\s*"([^"]*)"/gm)) {
    assert.equal(/[（(]/.test(m[2]), false, `${m[1]} must keep its visible label free of parenthetical detail`);
  }
});

test("group headings show the parenthetical detail as a muted same-line note", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  for (const [headingId, headingKey, noteKey] of [
    ["wsc-heading-free", "groupFree", "groupFreeNote"],
    ["wsc-heading-metered", "groupMetered", "groupMeteredNote"],
  ]) {
    const heading = nodes.find((node) => node.type === "h4" && node.props?.id === headingId);
    assert.equal(heading?.props?.children, headingKey);
    const note = nodes.find((node) => node.type === "span" && classList(node).includes("wsc-headingNote") && node.props?.children === noteKey);
    assert.notEqual(note, undefined, `${noteKey} renders as a heading note`);
  }
});
