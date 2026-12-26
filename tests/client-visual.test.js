// tests/client-visual.test.js — stylesheet and rendered-markup contracts for
// the settings card's visual hierarchy.
//
// Complements client-behavior.test.js: this file owns elevation fallbacks,
// theme-token discipline, and the rule that presentation lives in classes
// instead of inline JSX styles.
//
// Run: node --test tests/client-visual.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { captureGlobals, waitForReady, withGlobal } from "./lib/client-fixtures.js";

const CLIENT = new URL("../lib/client.js", import.meta.url);
const globals = captureGlobals("fetch", "document");
afterEach(() => globals.restore());

// Shadow tokens defined by dsh-client-ui-theme (gradient-shadow-text.css).
const HOST_ELEVATION_TOKENS = new Set([
  "--dsw-elevation-stroke",
  "--dsw-elevation-stroke-color",
  "--dsw-elevation-soft",
  "--dsw-elevation-panel",
  "--dsw-elevation-prominent",
  "--dsw-shadow-lv1",
  "--dsw-shadow-lv1-blur",
  "--dsw-shadow-lv2",
  "--dsw-shadow-lv3",
]);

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

/** Load the module once with a document stub and return the injected CSS. */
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

/** Parse flat CSS rules; rules nested inside @media still match by selector. */
function parseRules(css) {
  const rules = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1].trim();
    if (selectors.startsWith("@")) continue;
    rules.push({ selectors, declarations: match[2] });
  }
  return rules;
}

/** Return the declaration body for a selector that appears exactly once. */
function ruleFor(css, selector) {
  const matches = parseRules(css).filter((rule) => rule.selectors === selector);
  assert.equal(matches.length, 1, `expected exactly one rule for ${selector}`);
  return matches[0].declarations;
}

/** Collect every var() call with its top-level fallback value. */
function varCalls(css) {
  const calls = [];
  let index = 0;
  while ((index = css.indexOf("var(", index)) !== -1) {
    let depth = 0;
    let end = index + 4;
    for (; end < css.length; end++) {
      if (css[end] === "(") depth += 1;
      else if (css[end] === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
    }
    const body = css.slice(index + 4, end);
    let comma = -1;
    depth = 0;
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "(") depth += 1;
      else if (body[i] === ")") depth -= 1;
      else if (body[i] === "," && depth === 0) { comma = i; break; }
    }
    calls.push({
      name: (comma === -1 ? body : body.slice(0, comma)).trim(),
      fallback: comma === -1 ? undefined : body.slice(comma + 1).trim(),
    });
    index += 4;
  }
  return calls;
}

/** Boot one real controller through apply(), returning props and renderer. */
function bootCard(options = {}) {
  const module = loadModule();
  const sections = [];
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => (options.settings ?? {
      ok: true,
      writable: true,
      value: { numResults: 8, enableBrave: true, enableExa: true, intervention: "balanced" },
      base: {},
      user: {},
      revision: 1,
    }),
  });
  const remote = options.remote ?? {
    $on: () => () => {},
    credentials: {
      describe: async (refs) => {
        const list = Array.isArray(refs) ? refs : [refs];
        return {
          ok: true,
          value: Object.fromEntries(list.map((ref) => [ref, { configured: false, writable: true }])),
        };
      },
    },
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
  return { props, component: section.component };
}

/** Expand the real component tree to host elements for inspection. */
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

test("rendered CSS uses host elevation tokens with old-theme fallbacks and no literal colors", () => {
  const css = captureCss();
  assert.ok(css.length > 0, "the stylesheet renders");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, "no literal #hex colors in the stylesheet");
  assert.doesNotMatch(css, /\brgba?\(/i, "no literal rgb()/rgba() colors in the stylesheet");
  const shadows = [...css.matchAll(/box-shadow\s*:\s*([^;}]+)/gi)].map((match) => match[1].trim());
  assert.ok(shadows.length >= 4, "the hierarchy uses box-shadow elevation");
  for (const shadow of shadows) {
    assert.doesNotMatch(shadow, /(?:#[0-9a-f]{3,8}\b|\brgba?\()/i, `box-shadow must not hardcode a color: ${shadow}`);
  }
  const calls = varCalls(css).filter(({ name }) => /^--dsw-(?:elevation|shadow)-/.test(name));
  assert.ok(calls.length > 0, "the stylesheet consumes host elevation tokens");
  for (const { name, fallback } of calls) {
    assert.ok(HOST_ELEVATION_TOKENS.has(name), `${name} must be defined by the DSH theme`);
    assert.ok(fallback !== undefined && fallback.length > 0, `${name} must have an old-theme fallback`);
  }
  const names = new Set(calls.map(({ name }) => name));
  assert.ok(names.has("--dsw-elevation-soft"), "group surfaces use the soft elevation token");
  assert.ok(names.has("--dsw-elevation-panel"), "the sticky action bar uses the panel elevation token");
});

test("group surfaces and the sticky action bar carry the elevation hierarchy", () => {
  const css = captureCss();
  const soft = /box-shadow:var\(--dsw-elevation-soft,/;
  const panel = /box-shadow:var\(--dsw-elevation-panel,/;
  for (const selector of [".wsc-strip", ".wsc-keyCard", ".wsc-customSurface"]) {
    const body = ruleFor(css, selector);
    assert.match(body, soft, `${selector} uses the soft elevation`);
    assert.match(body, /(?:^|;)border:0(?:;|$)/, `${selector} draws its stroke inside elevation, not as a border`);
    assert.doesNotMatch(body, /border(?:-top|-bottom|-left|-right)?\s*:\s*[^;}]*--dsw-alias-border/, `${selector} must not pair a neutral border with elevation`);
  }
  const actions = ruleFor(css, ".wsc-actions");
  assert.match(actions, panel, "the sticky action bar uses the panel elevation");
  assert.match(actions, /position:sticky/);
  assert.match(actions, /flex-wrap:wrap/);
  assert.match(actions, /padding:10px 12px/, "the action bar padding is unified");
  assert.doesNotMatch(actions, /border(?:-top|-bottom|-left|-right)?\s*:\s*[^;}]*--dsw-alias-border/);
  const staticActions = ruleFor(css, ".wsc-actions.wsc-actionsStatic");
  assert.match(staticActions, /position:static/);
  assert.match(staticActions, /box-shadow:none/);
  for (const selector of [".wsc-description", ".wsc-stateText", ".wsc-muted", ".wsc-keyMissing"]) {
    const body = ruleFor(css, selector);
    assert.match(body, /color:var\(--dsw-alias-label-secondary\)/, `${selector} uses the secondary label token`);
    assert.doesNotMatch(body, /opacity:/, `${selector} must not dim text with opacity`);
  }
});

test("cards, fields, and the action bar render the expected visual classes", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "9");
  const nodes = flatten(component, props);
  const classes = nodes.map(classList);
  for (const expected of ["wsc-strip", "wsc-keyCard", "wsc-customSurface", "wsc-actions", "wsc-field", "wsc-fieldset"]) {
    assert.ok(classes.some((list) => list.includes(expected)), `the rendered card carries .${expected}`);
  }
  assert.ok(classes.some((list) => list.includes("wsc-keyMissing")), "an enabled keyed backend still shows its missing-key hint");
  for (const node of nodes) {
    if (node.props?.style === undefined) continue;
    for (const key of Object.keys(node.props.style)) {
      assert.match(key, /^--wsc-/, `${String(node.type)} inline style key ${key} must be a component-local custom property`);
    }
  }
});

test("JSX keeps presentation in classes, not inline visual styles", () => {
  const src = readFileSync(CLIENT, "utf8");
  const inline = [...src.matchAll(/style:\s*\{([^}]*)\}/g)].map((match) => match[1].trim());
  for (const body of inline) {
    assert.match(body, /^"--wsc-[a-z-]+":/, `inline styles must only pass component-local custom properties: ${body}`);
  }
});

test("typography, field rhythm, and focus rings follow the DSH visual rules", () => {
  const css = captureCss();
  const weights = [...css.matchAll(/font-weight:(\d+)/g)].map((match) => Number(match[1]));
  assert.ok(weights.length >= 3, "the stylesheet sets explicit text weights");
  for (const weight of weights) {
    assert.ok(weight >= 100 && weight <= 500, `font weight ${weight} exceeds the 500 ceiling`);
  }
  const fieldset = ruleFor(css, ".wsc-fieldset");
  assert.match(fieldset, /display:flex/);
  assert.match(fieldset, /flex-direction:column/);
  assert.match(fieldset, /gap:8px/);
  const field = ruleFor(css, ".wsc-field");
  assert.match(field, /display:flex/);
  assert.match(field, /flex-direction:column/);
  assert.match(field, /gap:4px/);
  for (const selector of [".wsc-toggle:has(input:focus-visible)", ".wsc-btn:focus-visible"]) {
    assert.match(ruleFor(css, selector), /box-shadow:0 0 0 2px var\(--dsw-focus-ring-color,var\(--dsw-alias-state-business-primary\)\)/);
  }
  assert.match(ruleFor(css, ".wsc-slider:has(.wsc-sliderInput:focus-visible)"), /--dsw-focus-ring-color,var\(--dsw-alias-state-business-primary\)/);
  const shadowRules = [...new Set(parseRules(css)
    .filter((rule) => /box-shadow\s*:/.test(rule.declarations))
    .map((rule) => rule.selectors))].sort();
  assert.deepEqual(shadowRules, [
    ".wsc-actions",
    ".wsc-actions.wsc-actionsStatic",
    ".wsc-btn:focus-visible",
    ".wsc-customSurface",
    ".wsc-keyCard",
    ".wsc-sliderThumb",
    ".wsc-strip",
    ".wsc-toggle:has(input:focus-visible)",
  ], "shadows are reserved for elevation surfaces, focus rings, and the slider thumb");
});
