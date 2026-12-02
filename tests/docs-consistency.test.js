// tests/docs-consistency.test.js — the README must describe this code.
//
// A package README is the npm landing page, so a stale claim is a user-facing
// defect. This gate turns the drifts found in 2.42.0 into failures:
//   - Mojeek said "Authorization header" while the code sends `api_key` in the URL
//   - "26 controls / 60 fields" while the schema has 74
//   - 329/241/76 test counts, three mutually inconsistent history snapshots
//   - an architecture tree listing two test files that do not exist
//   - a shipped example patch that still taught a superseded install
//
// It is deliberately bidirectional: every number in the README is checked
// against the schema, and every entry of the architecture tree and the
// profile-only table must map to something real (a 2.42.0 review found the
// first version only checked "field exists in README", so a phantom file or a
// phantom field slipped through).
//
// Run: node --test tests/docs-consistency.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { BACKENDS } from "../lib/index.js";
import { KEYS, accounting } from "./lib/config-accounting.js";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const PKG = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const CHANGELOG = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const EXAMPLE = readFileSync(new URL("../examples/cordis.patch.yml", import.meta.url), "utf8");

/** The README slice that documents settings; other sections must not be needed. */
function settingsSection() {
  const start = README.indexOf("## Settings | 配置");
  assert.notEqual(start, -1, "the README Settings heading moved; update this gate");
  const end = README.indexOf("\n## ", start + 3);
  assert.notEqual(end, -1, "the Settings section has no following heading");
  return README.slice(start, end);
}

/** The fenced architecture block (the `lib/` tree). */
function architectureBlock() {
  const start = README.indexOf("## Architecture | 架构");
  assert.notEqual(start, -1, "the README Architecture heading moved; update this gate");
  const fenceStart = README.indexOf("```", start);
  const fenceEnd = README.indexOf("```", fenceStart + 3);
  assert.notEqual(fenceStart, -1, "the Architecture section has no fenced tree");
  return README.slice(fenceStart + 3, fenceEnd);
}

test("every Config field is named in the Settings section", () => {
  const slice = settingsSection();
  const missing = KEYS.filter((key) => !slice.includes(key));
  assert.deepEqual(missing, [], `Config fields the README never names: ${missing.join(", ")}`);
});

test("the Settings section states every real accounting number", () => {
  const { total, card, family, profileOnly } = accounting();
  const slice = settingsSection();
  const patterns = [
    ["card-editable", /面板可编辑\s*(\d+)\s*个字段/, card.length],
    ["remainder", /其余\s*[^0-9\n]{0,3}(\d+)\s*个字段/, total - card.length],
    ["matrix-driven", /(\d+)\s*个由面板的每后端矩阵驱动/, family.length],
    ["profile-only", /(\d+)\s*个是 profile-only/, profileOnly.length],
    ["total", /全部\s*(\d+)\s*个\s*Config\s*字段/, total],
  ];
  for (const [name, re, expected] of patterns) {
    const hit = re.exec(slice);
    assert.notEqual(hit, null, `Settings must state the ${name} count`);
    assert.equal(Number(hit[1]), expected,
      `the README's ${name} number (${hit[1]}) disagrees with the schema (${expected})`);
  }
  assert.equal(card.length + family.length + profileOnly.length, total,
    "the three groups no longer add up; update the README groups");
});

test("the profile-only table lists exactly the profile-only Config fields", () => {
  const slice = settingsSection();
  const start = slice.indexOf("### profile-only 字段");
  assert.notEqual(start, -1, "the profile-only table moved; update this gate");
  const end = slice.indexOf("\n### ", start + 3);
  const table = slice.slice(start, end === -1 ? undefined : end);
  const listed = new Set();
  for (const line of table.split("\n")) {
    if (!line.trimStart().startsWith("|")) continue;
    for (const m of line.matchAll(/`([A-Za-z0-9]+)`/g)) listed.add(m[1]);
  }
  const { profileOnly } = accounting();
  const phantom = [...listed].filter((key) => !KEYS.includes(key));
  assert.deepEqual(phantom, [], `the profile-only table names non-Config fields: ${phantom.join(", ")}`);
  const missing = profileOnly.filter((key) => !listed.has(key));
  assert.deepEqual(missing, [], `profile-only fields missing from the table: ${missing.join(", ")}`);
  assert.equal(listed.size, profileOnly.length, "the table size disagrees with the schema");
});

test("the pinned install version matches package.json, CHANGELOG and the release note", () => {
  const version = PKG.version;
  const install = /dsh plugin --profile web add @240xu\/dsh-websearch@(\d+\.\d+\.\d+)/.exec(README);
  assert.notEqual(install, null, "the README install command must pin an exact version");
  assert.equal(install[1], version, "the README install example pins a different version than package.json");

  const firstChangelog = /^## (\d+\.\d+\.\d+)/m.exec(CHANGELOG);
  assert.notEqual(firstChangelog, null, "CHANGELOG has no version heading");
  assert.equal(firstChangelog[1], version, "the newest CHANGELOG heading is not this version");

  const note = new URL(`../docs/releases/${version}.md`, import.meta.url);
  assert.equal(existsSync(note), true, `docs/releases/${version}.md is missing`);
});

test("the release note and CHANGELOG agree on the test count", () => {
  // A 2.42.0 review found the release note saying 494/494 in its header and
  // 485 twice in its body. The gate cannot know the true total from inside a
  // test run, but it can require the two "authoritative" documents to at least
  // agree with each other, which is the failure that actually shipped.
  const version = PKG.version;
  const latest = CHANGELOG.slice(0, CHANGELOG.indexOf("\n## ", CHANGELOG.indexOf("## ") + 1));
  const notePath = new URL(`../docs/releases/${version}.md`, import.meta.url);
  if (!existsSync(notePath)) return;
  const note = readFileSync(notePath, "utf8");
  // The release note states the current count in its header and body; the
  // CHANGELOG entry states it as the target of a `A → B` arrow. History
  // quoted in either document (e.g. "the header said 494/494") must not count.
  const noteCounts = [];
  for (const m of note.matchAll(/(\d{3,})\s*\/\s*\1/g)) noteCounts.push(Number(m[1]));
  // Only an arrow that follows count wording is a test total; prose like
  // "→ 503 `admission unavailable`" is an HTTP status, not a suite size.
  for (const m of note.matchAll(/(?:用例|测试|tests?|specs?)[^\n]{0,12}→\s*\**?(\d{3,})/gi)) noteCounts.push(Number(m[1]));
  const changelogCounts = [...latest.matchAll(/(?:用例|测试|tests?|specs?)[^\n]{0,12}→\s*\**?(\d{3,})/gi)].map((m) => Number(m[1]));
  const distinct = new Set([...noteCounts, ...changelogCounts].filter((n) => n >= 200));
  assert.ok(distinct.size <= 1, `documents disagree on the test count: ${[...distinct].join(", ")}`);
});

test("the architecture tree matches the lib/ files on disk in both directions", () => {
  const block = architectureBlock();
  const onDisk = new Set(
    readdirSync(new URL("../lib/", import.meta.url), { recursive: true })
      .filter((name) => typeof name === "string" && name.endsWith(".js"))
      .map((name) => `lib/${name.replaceAll("\\", "/")}`),
  );

  // The tree is indented: a line ending in `/` opens a directory for the
  // deeper lines, and a file line may name several modules after a comment.
  const listed = new Set();
  /** indentation -> directory prefix */
  const dirs = new Map();
  for (const raw of block.split("\n")) {
    const indent = raw.match(/^\s*/)[0].length;
    const text = raw.trim().replace(/#.*/, "").trim();
    if (text === "") continue;
    if (text.endsWith("/")) {
      let parent = "";
      for (const [depth, prefix] of dirs) if (depth < indent) parent = prefix;
      dirs.set(indent, `${parent}${text}`);
      continue;
    }
    if (text === "tests/") break;
    let prefix = "";
    for (const [depth, candidate] of dirs) if (depth < indent && candidate.length >= prefix.length) prefix = candidate;
    for (const token of text.split(/\s+/)) {
      if (!token.endsWith(".js")) continue;
      const path = `${prefix}${token}`;
      if (path.startsWith("lib/")) listed.add(path);
    }
  }

  const phantom = [...listed].filter((path) => !onDisk.has(path));
  assert.deepEqual(phantom, [], `the README tree lists files that do not exist: ${phantom.join(", ")}`);
  const missing = [...onDisk].filter((path) => !listed.has(path));
  assert.deepEqual(missing, [], `lib modules missing from the README tree: ${missing.join(", ")}`);

  assert.equal(/tests\/parse\.test\.js/.test(README), false, "README still cites a nonexistent tests/parse.test.js");
  assert.equal(/tests\/provider\.test\.js/.test(README), false, "README still cites a nonexistent tests/provider.test.js");
});

test("the README does not hardcode test counts", () => {
  assert.equal(/\b\d+\s*\/\s*\d+\s*(?:pass|通过)/i.test(README), false, "README reintroduced a hardcoded test count");
  assert.equal(/\b\d+\+? tests pass\b/i.test(README), false, "README reintroduced a hardcoded test count");
});

test("the README never claims Mojeek authenticates with a header", () => {
  const claimsHeader = /Mojeek[^\n]{0,60}(改走|switched to|uses|sends)[^\n]{0,40}Authorization/i.test(README);
  assert.equal(claimsHeader, false, "README claims Mojeek sends an Authorization header");
  assert.match(README, /api_key/i, "README must name the api_key query parameter");
  const mojeekModule = readFileSync(new URL("../lib/backends/mojeek.js", import.meta.url), "utf8");
  assert.equal(/headers[\s\S]{0,120}Authorization/.test(mojeekModule), false);
  assert.match(mojeekModule, /searchParams\.set\("api_key"/);
});

test("the backend count matches in README and package.json", () => {
  const count = Object.keys(BACKENDS).length;
  const words = { 11: ["eleven", "十一"], 13: ["thirteen", "十三"], 15: ["fifteen", "十五"] };
  const [en, zh] = words[count] ?? [];
  if (en === undefined) assert.fail(`add ${count} to this word table`);
  assert.ok(README.includes(`${en} backends`), `README does not say "${en} backends" (${count} registered)`);
  assert.ok(README.includes(`${zh}后端`), `README does not say "${zh}后端" (${count} registered)`);
  // The npm landing page one-liner is the first thing a user reads.
  assert.ok(PKG.description.includes(`${count} backends`), `package.json description does not say "${count} backends"`);
  assert.ok(PKG.description.includes(`${count} 后端`), `package.json description does not say "${count} 后端"`);
});

test("the shipped example patch documents overrides, not an install", () => {
  assert.equal(/github:/i.test(EXAMPLE), false, "the example still advertises a github: install");
  assert.equal(/v2\.0\.3/.test(EXAMPLE), false, "the example still carries a v2.0.3-era marker");
  assert.match(EXAMPLE, /searchProvider: unified/, "the example must restate the search seam");
  assert.match(EXAMPLE, /fetchProvider: unified-fetch/, "the example must restate the fetch seam");
});
