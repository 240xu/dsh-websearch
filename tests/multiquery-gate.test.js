// tests/multiquery-gate.test.js — conjunction splits need substantive sides.
//
// Audit 166 Q2: "research and development spending at Apple" was split at
// "and", producing a bare "research" variant that carries no subject and only
// dilutes the rank fusion. A conjunction now requires every side to stand
// alone; comparison separators ("vs" / 对比) still split single words because
// "pnpm vs npm" is two real subjects.
//
// Run: node --test tests/multiquery-gate.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveSubQueries, isComplexQuery } from "../lib/multiquery.js";

test("a compound joined by 'and' stays one query", () => {
  const query = "research and development spending at Apple";
  assert.equal(isComplexQuery(query), true, "the gate may still call it complex");
  assert.deepEqual(deriveSubQueries(query), [query],
    "no variant may be the bare fragment 'research'");
});

test("a comparison still splits into its two subjects", () => {
  assert.deepEqual(deriveSubQueries("pnpm vs npm"), ["pnpm vs npm", "pnpm", "npm"]);
  assert.deepEqual(deriveSubQueries("Rust 比较 Go"), ["Rust 比较 Go", "Rust", "Go"]);
});

test("a mixed comparison with a trailing qualifier splits and keeps the qualifier", () => {
  const variants = deriveSubQueries("React 和 Vue 性能对比");
  assert.equal(variants[0], "React 和 Vue 性能对比", "the original is always first");
  assert.ok(variants.includes("React"));
  assert.ok(variants.some((v) => v.startsWith("Vue")), "the qualifier rides its own side");
});

test("entity text is never rewritten", () => {
  const query = "和平精英 灵敏度设置";
  assert.deepEqual(deriveSubQueries(query), [query], "no separator, no split");
  const cjk = deriveSubQueries("柔和光线和自然光");
  assert.deepEqual(cjk, ["柔和光线和自然光"], "a bare 和 inside words must not split");
});

test("long queries still derive at most three variants", () => {
  const query = "compare the pricing and the latency and the ecosystem of the three major frontend frameworks in 2026";
  const variants = deriveSubQueries(query);
  assert.ok(variants.length <= 3, `expected <= 3, got ${variants.length}`);
  assert.equal(variants[0], query);
});
