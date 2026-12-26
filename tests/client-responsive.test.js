// tests/client-responsive.test.js — responsive layout, touch input, and
// browser-fallback contracts for the settings card stylesheet.
//
// Complements client-visual.test.js: this file owns the narrow-container
// layout, coarse-pointer hit targets, motion/contrast media rules, and the
// graceful fallbacks for color-mix(), :has(), and container queries.
//
// Run: node --test tests/client-responsive.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { captureGlobals, withGlobal } from "./lib/client-fixtures.js";

const CLIENT = new URL("../lib/client.js", import.meta.url);
const PACKAGE = new URL("../package.json", import.meta.url);
const globals = captureGlobals("document");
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

/**
 * Parse the stylesheet into flat rules plus their enclosing at-rule contexts.
 * @param {string} css
 * @returns {{ selectors: string, declarations: string, contexts: string[] }[]}
 */
function parseRules(css) {
  const rules = [];
  let index = 0;
  const parse = (contexts) => {
    while (index < css.length) {
      while (index < css.length && /\s/.test(css[index])) index += 1;
      if (index >= css.length) return;
      if (css[index] === "}") {
        index += 1;
        return;
      }
      const start = index;
      while (index < css.length && css[index] !== "{" && css[index] !== "}") index += 1;
      const prelude = css.slice(start, index).trim();
      if (css[index] !== "{") {
        if (css[index] === "}") index += 1;
        return;
      }
      index += 1;
      if (prelude.startsWith("@")) {
        if (/^@(?:media|supports|container)\b/.test(prelude)) {
          parse([...contexts, prelude]);
        } else {
          let depth = 1;
          while (index < css.length && depth > 0) {
            if (css[index] === "{") depth += 1;
            else if (css[index] === "}") depth -= 1;
            index += 1;
          }
        }
        continue;
      }
      const bodyStart = index;
      let depth = 1;
      while (index < css.length && depth > 0) {
        if (css[index] === "{") depth += 1;
        else if (css[index] === "}") depth -= 1;
        if (depth > 0) index += 1;
      }
      rules.push({ selectors: prelude, declarations: css.slice(bodyStart, index), contexts });
      index += 1;
    }
  };
  parse([]);
  return rules;
}

/** Return the single top-level rule for an exact selector. */
function baseRule(css, selector) {
  const matches = parseRules(css).filter((rule) => rule.contexts.length === 0 && rule.selectors === selector);
  assert.equal(matches.length, 1, `expected exactly one top-level rule for ${selector}`);
  return matches[0];
}

/** Return declarations split on semicolons, trimmed and non-empty. */
function declarationsOf(rule) {
  return rule.declarations.split(";").map((part) => part.trim()).filter(Boolean);
}

/** Split a comma-separated selector list without breaking :has()/attribute commas. */
function splitSelectorList(selectors) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selectors.length; index += 1) {
    const char = selectors[index];
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(selectors.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(selectors.slice(start).trim());
  return parts.filter(Boolean);
}

/** Compare two [id, class, element] specificity tuples. */
function compareSpecificity(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/** Compute [id, class, element] specificity for one complex selector. */
function specificity(selector) {
  let ids = 0;
  let classes = 0;
  let elements = 0;
  let index = 0;
  const readIdentifier = () => {
    while (index < selector.length && /[a-zA-Z0-9_-]/.test(selector[index])) index += 1;
  };
  const readBalanced = (open, close) => {
    let depth = 0;
    const start = index;
    while (index < selector.length) {
      if (selector[index] === open) depth += 1;
      else if (selector[index] === close) {
        depth -= 1;
        if (depth === 0) {
          index += 1;
          return selector.slice(start + 1, index - 1);
        }
      }
      index += 1;
    }
    return selector.slice(start + 1);
  };
  while (index < selector.length) {
    const char = selector[index];
    if (/\s|>|\+|~/.test(char) || char === "*") {
      index += 1;
      continue;
    }
    if (char === "#") {
      ids += 1;
      index += 1;
      readIdentifier();
      continue;
    }
    if (char === ".") {
      classes += 1;
      index += 1;
      readIdentifier();
      continue;
    }
    if (char === "[") {
      classes += 1;
      readBalanced("[", "]");
      continue;
    }
    if (char === ":") {
      if (selector[index + 1] === ":") {
        elements += 1;
        index += 2;
        readIdentifier();
        if (selector[index] === "(") readBalanced("(", ")");
        continue;
      }
      index += 1;
      const nameStart = index;
      readIdentifier();
      const name = selector.slice(nameStart, index);
      if (selector[index] === "(") {
        const inner = readBalanced("(", ")");
        if (name === "where") {
          // :where() contributes no specificity.
        } else if (["is", "not", "has", "matches", "any"].includes(name)) {
          const innerMax = splitSelectorList(inner)
            .map((item) => specificity(item))
            .reduce((best, current) => (compareSpecificity(current, best) > 0 ? current : best), [0, 0, 0]);
          ids += innerMax[0];
          classes += innerMax[1];
          elements += innerMax[2];
        } else {
          classes += 1;
        }
      } else {
        classes += 1;
      }
      continue;
    }
    if (/[a-zA-Z]/.test(char)) {
      elements += 1;
      readIdentifier();
      continue;
    }
    index += 1;
  }
  return [ids, classes, elements];
}

test("the card is a shrinkable inline-size container with a single-column container fallback", () => {
  const css = captureCss();
  const card = baseRule(css, ".wsc-card").declarations;
  assert.match(card, /min-width:0/, "the card can shrink below its content width");
  assert.match(card, /max-width:100%/, "the card never exceeds its slot");
  assert.match(card, /box-sizing:border-box/);
  assert.match(card, /container-type:inline-size/, "the card exposes an inline-size query container");
  assert.match(card, /container-name:wsc-card/);
  assert.match(card, /overflow-wrap:anywhere/, "long unbroken text wraps inside the card");
  assert.match(card, /word-break:break-word/);
  const containerRules = parseRules(css).filter((rule) => rule.contexts.some((context) => /^@container\b/.test(context)));
  assert.ok(containerRules.length > 0, "a container query enhances the narrow layout");
  assert.ok(
    containerRules.some((rule) => rule.contexts.some((context) => /@container\s+wsc-card\b/.test(context))
      && /\.wsc-(?:grid|toggles)/.test(rule.selectors)
      && /grid-template-columns:minmax\(0,1fr\)/.test(rule.declarations)),
    "the narrow container query collapses the grids to one column",
  );
});

test("auto-fill grids fall back to fixed tracks and clamp tracks to the container", () => {
  const css = captureCss();
  const cases = [
    [".wsc-toggles", "210px", "repeat(auto-fill,minmax(210px,1fr))"],
    [".wsc-grid", "240px", "repeat(auto-fill,minmax(240px,1fr))"],
  ];
  for (const [selector, size, fallback] of cases) {
    const declarations = baseRule(css, selector).declarations;
    const fallbackIndex = declarations.indexOf(`grid-template-columns:${fallback}`);
    const safe = `grid-template-columns:repeat(auto-fill,minmax(min(100%,${size}),1fr))`;
    const safeIndex = declarations.indexOf(safe);
    assert.ok(fallbackIndex >= 0, `${selector} keeps the plain auto-fill fallback`);
    assert.ok(safeIndex > fallbackIndex, `${selector} adds the min(100%, ...) clamp after the fallback`);
    assert.match(declarations, /min-width:0/, `${selector} can shrink inside the card`);
  }
});

test("selects cap at the container width and long text wraps without stretching the card", () => {
  const css = captureCss();
  const select = baseRule(css, "select.wsc-input").declarations;
  assert.match(select, /max-width:240px/, "old browsers keep the capped select fallback");
  assert.match(select, /max-width:min\(100%,240px\)/, "selects never exceed their container");
  const controls = baseRule(css, ".wsc-input,.wsc-keyInput").declarations;
  assert.match(controls, /min-width:0/);
  assert.match(controls, /max-width:100%/);
  const json = baseRule(css, ".wsc-json").declarations;
  assert.match(json, /min-width:0/);
  assert.match(json, /max-width:100%/);
  assert.match(json, /overflow-wrap:anywhere/);
  assert.match(json, /word-break:break-word/);
  for (const selector of [
    ".wsc-hint", ".wsc-error", ".wsc-warn", ".wsc-description", ".wsc-stateText",
    ".wsc-keyMissing", ".wsc-strip", ".wsc-keyCard", ".wsc-customSurface",
    ".wsc-status", ".wsc-sliderLabel",
  ]) {
    const declarations = baseRule(css, selector).declarations;
    assert.match(declarations, /overflow-wrap:anywhere/, `${selector} wraps long words and URLs`);
    assert.match(declarations, /word-break:break-word/, `${selector} keeps the legacy break fallback`);
  }
});

test("sticky actions wrap in narrow containers and respect the bottom safe area", () => {
  const css = captureCss();
  const actions = baseRule(css, ".wsc-actions").declarations;
  assert.match(actions, /position:sticky/);
  assert.match(actions, /flex-wrap:wrap/);
  assert.match(actions, /min-width:0/);
  assert.match(actions, /max-width:100%/);
  assert.match(actions, /box-sizing:border-box/);
  assert.match(actions, /padding:10px 12px calc\(10px \+ env\(safe-area-inset-bottom,0px\)\)/);
  assert.match(actions, /box-shadow:var\(--dsw-elevation-panel,/);
});

test("coarse pointers get touch-sized targets without changing desktop density", () => {
  const css = captureCss();
  assert.match(baseRule(css, ".wsc-btn").declarations, /height:36px/, "desktop buttons keep their compact height");
  const coarse = parseRules(css).filter((rule) => rule.contexts.some((context) => /^@media\s*\(pointer:\s*coarse\)/.test(context)));
  assert.ok(coarse.length > 0, "a coarse-pointer media block exists");
  const declarationsFor = (selector) => {
    const matches = coarse.filter((rule) => rule.selectors === selector);
    assert.ok(matches.length > 0, `coarse media must style ${selector}`);
    return matches.map((rule) => rule.declarations).join(";");
  };
  assert.match(declarationsFor(".wsc-toggle"), /min-height:44px/);
  assert.match(declarationsFor(".wsc-btn"), /min-height:44px/);
  assert.match(declarationsFor(".wsc-btnCompact"), /min-height:40px/);
  assert.match(declarationsFor(".wsc-input"), /height:44px/);
  assert.match(declarationsFor(".wsc-keyInput"), /height:44px/);
  assert.match(declarationsFor(".wsc-sliderLabel"), /min-height:44px/);
  assert.match(declarationsFor(".wsc-sliderInput"), /height:44px/);
});

test("hover affordances only apply on hover-capable media", () => {
  const css = captureCss();
  const hoverRules = parseRules(css).filter((rule) => /:hover\b/.test(rule.selectors));
  assert.ok(hoverRules.length >= 6, `expected hover rules, found ${hoverRules.length}`);
  for (const rule of hoverRules) {
    assert.ok(
      rule.contexts.some((context) => /^@media\s*\(hover:\s*hover\)/.test(context)),
      `${rule.selectors} hover must sit inside @media (hover:hover)`,
    );
  }
});

test("reduced motion suppresses every animated transition in the card", () => {
  const css = captureCss();
  const rules = parseRules(css);
  const animated = new Set();
  for (const rule of rules) {
    if (rule.contexts.some((context) => /prefers-reduced-motion/.test(context))) continue;
    if (!/transition\s*:/.test(rule.declarations) || /transition\s*:\s*none/.test(rule.declarations)) continue;
    for (const selector of rule.selectors.split(",")) animated.add(selector.trim());
  }
  assert.deepEqual([...animated].sort(), [".wsc-sliderFill", ".wsc-sliderThumb", ".wsc-toggle"]);
  const reduced = rules.filter((rule) => rule.contexts.some((context) => /^@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(context)));
  assert.ok(reduced.length > 0, "a prefers-reduced-motion media block exists");
  const covered = new Set();
  for (const rule of reduced) {
    if (!/transition\s*:\s*none/.test(rule.declarations)) continue;
    for (const selector of rule.selectors.split(",")) covered.add(selector.trim());
  }
  for (const selector of [...animated, ".wsc-btn"]) {
    assert.ok(covered.has(selector), `reduced motion turns off transitions on ${selector}`);
  }
});

test("color-mix declarations keep a plain theme-token fallback first", () => {
  const css = captureCss();
  let colorMixCount = 0;
  for (const rule of parseRules(css)) {
    const declarations = declarationsOf(rule);
    for (let index = 0; index < declarations.length; index += 1) {
      const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(declarations[index]);
      if (match === null || !match[2].includes("color-mix(")) continue;
      colorMixCount += 1;
      const property = match[1];
      const prior = declarations.slice(0, index).reverse().find((declaration) =>
        new RegExp(`^${property}\\s*:`, "i").test(declaration));
      assert.ok(prior, `${rule.selectors}: ${property} with color-mix() needs an earlier plain declaration`);
      const fallback = prior.slice(prior.indexOf(":") + 1).trim();
      assert.doesNotMatch(fallback, /color-mix\(/, `${rule.selectors}: the fallback cannot use color-mix()`);
      assert.match(fallback, /var\(--dsw-alias-[a-z0-9-]+\)/, `${rule.selectors}: the fallback uses a theme token`);
      assert.doesNotMatch(fallback, /#[0-9a-f]{3,8}\b|\brgba?\(/i, `${rule.selectors}: the fallback is not a literal color`);
    }
  }
  assert.ok(colorMixCount >= 5, `expected the five color-mix() usages, found ${colorMixCount}`);
});

test(":has() focus and disabled enhancements have non-:has() fallbacks", () => {
  const css = captureCss();
  const rules = parseRules(css);
  const hasRules = rules.filter((rule) => /:has\(/.test(rule.selectors));
  assert.ok(hasRules.length >= 5, "the modern :has() enhancements remain");
  const fallbackRules = rules.filter((rule) =>
    rule.contexts.some((context) => /^@supports\s+not\s+selector\(:has\(\*\)\)/.test(context)));
  assert.ok(fallbackRules.length > 0, "@supports not selector(:has(*)) carries the fallbacks");
  const flat = fallbackRules.map((rule) => `${rule.selectors}{${rule.declarations}}`).join("\n");
  assert.match(flat, /\.wsc-toggle input:focus-visible\{[^}]*outline:/);
  assert.match(flat, /\.wsc-slider:focus-within\{[^}]*outline:/);
  assert.match(flat, /\.wsc-toggle input:disabled\{[^}]*opacity:/);
  assert.match(flat, /fieldset\[disabled\] \.wsc-slider\{[^}]*opacity:/);
  for (const rule of fallbackRules) {
    assert.doesNotMatch(rule.selectors, /:has\(/, "fallback selectors must not depend on :has()");
  }
});

test("forced-colors and increased-contrast modes keep controls visible with system colors", () => {
  const css = captureCss();
  const rules = parseRules(css);
  const forced = rules.filter((rule) => rule.contexts.some((context) => /^@media\s*\(forced-colors:\s*active\)/.test(context)));
  assert.ok(forced.length > 0, "a forced-colors media block exists");
  const forcedDeclarations = forced.map((rule) => rule.declarations).join(";");
  assert.match(forcedDeclarations, /\b(?:ButtonText|ButtonFace|Highlight|HighlightText|Canvas|CanvasText|LinkText|GrayText)\b/);
  assert.match(forcedDeclarations, /outline:/);
  assert.doesNotMatch(forcedDeclarations, /#[0-9a-f]{3,8}\b|\brgba?\(/i);
  const contrast = rules.filter((rule) => rule.contexts.some((context) => /^@media\s*\(prefers-contrast:\s*more\)/.test(context)));
  assert.ok(contrast.length > 0, "a prefers-contrast media block exists");
  for (const rule of contrast) {
    assert.doesNotMatch(rule.declarations, /#[0-9a-f]{3,8}\b|\brgba?\(/i);
  }
});

test("forced-colors focus outlines outrank the base focus-ring suppression", () => {
  const css = captureCss();
  const rules = parseRules(css);
  const order = new Map(rules.map((rule, index) => [rule, index]));
  const isForced = (rule) => rule.contexts.some((context) => /^@media\s*\(forced-colors:\s*active\)/.test(context));
  const forced = rules.filter(isForced);
  assert.ok(forced.length > 0, "a forced-colors media block exists");
  const requiredTargets = [
    ".wsc-toggle:has(input:focus-visible)",
    ".wsc-toggle input:focus-visible",
    ".wsc-toggle:focus-within",
    ".wsc-slider:has(.wsc-sliderInput:focus-visible)",
    ".wsc-slider:focus-within",
    ".wsc-btn:focus-visible",
    ".wsc-link:focus-visible",
    ".wsc-input:focus-visible",
    ".wsc-keyInput:focus-visible",
    ".wsc-sliderLabel:focus-visible",
  ];
  for (const target of requiredTargets) {
    const forcedMatches = forced.filter((rule) =>
      splitSelectorList(rule.selectors).includes(target)
      && declarationsOf(rule).some((declaration) => /^outline\s*:\s*2px\s+solid\s+Highlight$/i.test(declaration))
      && declarationsOf(rule).some((declaration) => /^outline-offset\s*:\s*2px$/i.test(declaration)));
    assert.ok(forcedMatches.length > 0, `forced-colors must give ${target} an explicit 2px solid Highlight outline`);
    const baseMatches = rules.filter((rule) => !isForced(rule)
      && splitSelectorList(rule.selectors).includes(target)
      && declarationsOf(rule).some((declaration) => /^outline\s*:/i.test(declaration)));
    for (const baseRule of baseMatches) {
      const baseSpecificity = specificity(splitSelectorList(baseRule.selectors).find((selector) => selector === target));
      const wins = forcedMatches.some((forcedRule) => {
        const forcedSpecificity = specificity(splitSelectorList(forcedRule.selectors).find((selector) => selector === target));
        const comparison = compareSpecificity(forcedSpecificity, baseSpecificity);
        return comparison > 0 || (comparison === 0 && order.get(forcedRule) > order.get(baseRule));
      });
      assert.ok(
        wins,
        `forced-colors outline for ${target} must beat ${baseRule.selectors} by specificity or source order`,
      );
    }
  }
});

test("responsive CSS keeps the no-literal-color and elevation discipline", () => {
  const css = captureCss();
  assert.ok(css.length > 0, "the stylesheet renders");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, "no literal #hex colors in the stylesheet");
  assert.doesNotMatch(css, /\brgba?\(/i, "no literal rgb()/rgba() colors in the stylesheet");
  const shadows = [...css.matchAll(/box-shadow\s*:\s*([^;}]+)/gi)].map((match) => match[1].trim());
  assert.ok(shadows.length >= 4, "elevation shadows remain");
  for (const shadow of shadows) {
    assert.doesNotMatch(shadow, /(?:#[0-9a-f]{3,8}\b|\brgba?\()/i, `box-shadow must not hardcode a color: ${shadow}`);
  }
  assert.ok(shadows.some((shadow) => shadow.startsWith("var(--dsw-elevation-soft,")));
  assert.ok(shadows.some((shadow) => shadow.startsWith("var(--dsw-elevation-panel,")));
});

test("the client stays on the shared Web bundle without platform branches", () => {
  const pkg = JSON.parse(readFileSync(PACKAGE, "utf8"));
  assert.equal(pkg.dsh?.client?.platform, "web");
  const src = readFileSync(CLIENT, "utf8");
  assert.doesNotMatch(src, /navigator\.(?:platform|userAgent)/);
  assert.doesNotMatch(src, /process\.platform/);
});
