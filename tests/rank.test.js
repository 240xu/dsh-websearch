// tests/rank.test.js — IDF-weighted, stopword-suppressed rerank (audit 166 R1).
//
// Run: node --test tests/rank.test.js

import { test } from "node:test";
import assert from "node:assert/strict";


// --- IDF weighting + stopword suppression (audit 166 R1) -------------------
//
// Unweighted scoring let a title made of the query's function words outrank
// the real answer: "what is the latest stable version of pnpm" ranked a
// stopword-only title first and pnpm's own install page last.

import { rerankSources } from "../lib/util/rank.js";

test("rerank: function words do not outrank a real match", () => {
  const ranked = rerankSources([
    { url: "https://pnpm.io/installation", title: "pnpm installation and version" },
    { url: "https://example.com/best", title: "What is the best package manager in 2026" },
    { url: "https://example.com/the", title: "Is the what of the latest" },
  ], "what is the latest stable version of pnpm").map((s) => s.url);
  assert.equal(ranked[0], "https://pnpm.io/installation",
    "the page that actually matches pnpm/version must rank first");
  assert.ok(ranked.indexOf("https://example.com/the") > 0,
    "a title built from the query's stopwords must not rank first");
});

test("rerank: discriminative tokens beat tokens shared by every candidate", () => {
  const ranked = rerankSources([
    { url: "https://a.example/1", title: "Changelog for the release" },
    { url: "https://b.example/2", title: "Release notes: version 4.2.0" },
  ], "release 4.2.0").map((s) => s.url);
  assert.equal(ranked[0], "https://b.example/2",
    "the version token is unique to one candidate and must decide the order");
});

test("rerank: a query of only stopwords keeps the fan-out order", () => {
  const input = [
    { url: "https://a.example/1", title: "alpha" },
    { url: "https://b.example/2", title: "beta" },
  ];
  assert.deepEqual(rerankSources(input, "what is the").map((s) => s.url),
    input.map((s) => s.url));
});

test("rerank: CJK queries still order by char overlap", () => {
  const ranked = rerankSources([
    { url: "https://a.example/1", title: "和平精英 灵敏度设置" },
    { url: "https://b.example/2", title: "什么是和平精英" },
  ], "和平精英 灵敏度").map((s) => s.url);
  assert.equal(ranked[0], "https://a.example/1");
});

test("rerank: determinism holds across repeated runs", () => {
  const docs = [
    { url: "https://a.example/1", title: "Node.js LTS schedule" },
    { url: "https://b.example/2", title: "Node.js release calendar" },
    { url: "https://c.example/3", title: "unrelated page" },
  ];
  const once = rerankSources(docs, "node lts schedule").map((s) => s.url);
  const twice = rerankSources(docs, "node lts schedule").map((s) => s.url);
  assert.deepEqual(once, twice);
});
