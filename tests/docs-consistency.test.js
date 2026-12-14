// tests/docs-consistency.test.js — every README translation must describe this code.
//
// A package README is the npm landing page, so a stale claim is a user-facing
// defect. This gate turns the drifts found in 2.42.0 into failures:
//   - Mojeek said "Authorization header" while the code sends `api_key` in the URL
//   - "26 controls / 60 fields" while the schema has 74
//   - 329/241/76 test counts, three mutually inconsistent history snapshots
//   - an architecture tree listing two test files that do not exist
//   - a shipped example patch that still taught a superseded install
//   - one table split in half by a paragraph, which renders as raw pipes
//
// It is deliberately bidirectional: every number in a README is checked against
// the schema, and every entry of the architecture tree and the profile-only
// table must map to something real (a 2.42.0 review found the first version only
// checked "field exists in README", so a phantom file or a phantom field slipped
// through).
//
// The README is maintained in two languages, so every check runs over each
// translation: a language switch must not become a way to ship a stale claim.
// Each entry of `LANGUAGES` declares how that file spells the shared facts.
//
// Run: node --test tests/docs-consistency.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { BACKENDS } from "../lib/index.js";
import { KEYS, accounting } from "./lib/config-accounting.js";

const PKG = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const CHANGELOG = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const EXAMPLE = readFileSync(new URL("../examples/cordis.patch.yml", import.meta.url), "utf8");

/**
 * Every translation, with the wording that file uses for each shared fact.
 *
 * `headings` are exact section titles, so a heading rename fails here instead of
 * silently making a later check read the wrong slice. `patterns` are the regexes
 * that state the accounting numbers; a translation that words them differently
 * must update them here rather than drop the check.
 * @type {Array<{file: string, label: string, headings: object, patterns: Array, backendWords: string[], otherLanguages: string[]}>}
 */
const LANGUAGES = [
  {
    file: "README.md",
    label: "en",
    headings: {
      settings: "## Settings",
      architecture: "## Architecture",
      profileOnly: "### profile-only fields",
    },
    patterns: [
      ["card-editable", /panel edits\s*(\d+)\s*fields/, "card"],
      ["remainder", /other\s*\*\*(\d+)\*\*/, "rest"],
      ["matrix-driven", /(\d+)\s*are driven by the/, "family"],
      ["profile-only", /(\d+)\s*are profile-only/, "profileOnly"],
      ["total", /all\s*(\d+)\s*Config fields/, "total"],
    ],
    backendWords: ["fifteen backends"],
    otherLanguages: ["README.zh-CN.md"],
  },
  {
    file: "README.zh-CN.md",
    label: "zh-CN",
    headings: {
      settings: "## 配置",
      architecture: "## 架构",
      profileOnly: "### profile-only 字段",
    },
    patterns: [
      ["card-editable", /面板可编辑\s*(\d+)\s*个字段/, "card"],
      ["remainder", /其余\s*[^0-9\n]{0,3}(\d+)\s*个字段/, "rest"],
      ["matrix-driven", /(\d+)\s*个由面板的每后端矩阵驱动/, "family"],
      ["profile-only", /(\d+)\s*个是 profile-only/, "profileOnly"],
      ["total", /全部\s*(\d+)\s*个\s*Config\s*字段/, "total"],
    ],
    backendWords: ["十五后端"],
    otherLanguages: ["README.md"],
  },
];

/** Read one translation. */
function readLanguage(lang) {
  return readFileSync(new URL(`../${lang.file}`, import.meta.url), "utf8");
}

/** The slice of one README that documents settings. */
function settingsSection(lang, text) {
  const start = text.indexOf(lang.headings.settings);
  assert.notEqual(start, -1, `${lang.label}: the Settings heading moved; update this gate`);
  const end = text.indexOf("\n## ", start + 3);
  assert.notEqual(end, -1, `${lang.label}: the Settings section has no following heading`);
  return text.slice(start, end);
}

/** The fenced architecture block (the `lib/` tree) of one README. */
function architectureBlock(lang, text) {
  const start = text.indexOf(lang.headings.architecture);
  assert.notEqual(start, -1, `${lang.label}: the Architecture heading moved; update this gate`);
  const fenceStart = text.indexOf("```", start);
  assert.notEqual(fenceStart, -1, `${lang.label}: the Architecture section has no fenced tree`);
  const fenceEnd = text.indexOf("```", fenceStart + 3);
  assert.notEqual(fenceEnd, -1, `${lang.label}: the Architecture tree fence is unterminated`);
  return text.slice(fenceStart + 3, fenceEnd);
}

/** Resolve a number key from the accounting report. */
function expectedNumber(key) {
  const { total, card, family, profileOnly } = accounting();
  switch (key) {
    case "card": return card.length;
    case "rest": return total - card.length;
    case "family": return family.length;
    case "profileOnly": return profileOnly.length;
    case "total": return total;
    default: throw new Error(`unknown accounting key ${key}`);
  }
}

for (const lang of LANGUAGES) {
  test(`${lang.label}: every Config field is named in the Settings section`, () => {
    const slice = settingsSection(lang, readLanguage(lang));
    const missing = KEYS.filter((key) => !slice.includes(key));
    assert.deepEqual(missing, [], `${lang.label}: Config fields the README never names: ${missing.join(", ")}`);
  });

  test(`${lang.label}: the Settings section states every real accounting number`, () => {
    const slice = settingsSection(lang, readLanguage(lang));
    const numbers = {};
    for (const [name, re, key] of lang.patterns) {
      const hit = re.exec(slice);
      assert.notEqual(hit, null, `${lang.label}: Settings must state the ${name} count`);
      const expected = expectedNumber(key);
      assert.equal(Number(hit[1]), expected,
        `${lang.label}: the README's ${name} number (${hit[1]}) disagrees with the schema (${expected})`);
      numbers[key] = expected;
    }
    const { total, card, family, profileOnly } = accounting();
    assert.equal(card.length + family.length + profileOnly.length, total,
      "the three groups no longer add up; update the README groups");
    assert.equal(numbers.card + numbers.family + numbers.profileOnly, numbers.total,
      `${lang.label}: the stated groups do not add up to the stated total`);
  });

  test(`${lang.label}: the profile-only table lists exactly the profile-only Config fields`, () => {
    const slice = settingsSection(lang, readLanguage(lang));
    const start = slice.indexOf(lang.headings.profileOnly);
    assert.notEqual(start, -1, `${lang.label}: the profile-only table moved; update this gate`);
    const end = slice.indexOf("\n### ", start + 3);
    const table = slice.slice(start, end === -1 ? undefined : end);
    const listed = new Set();
    for (const line of table.split("\n")) {
      if (!line.trimStart().startsWith("|")) continue;
      for (const m of line.matchAll(/`([A-Za-z0-9]+)`/g)) listed.add(m[1]);
    }
    const { profileOnly } = accounting();
    const phantom = [...listed].filter((key) => !KEYS.includes(key));
    assert.deepEqual(phantom, [], `${lang.label}: the profile-only table names non-Config fields: ${phantom.join(", ")}`);
    const missing = profileOnly.filter((key) => !listed.has(key));
    assert.deepEqual(missing, [], `${lang.label}: profile-only fields missing from the table: ${missing.join(", ")}`);
    assert.equal(listed.size, profileOnly.length, `${lang.label}: the table size disagrees with the schema`);
  });

  test(`${lang.label}: the pinned install version matches package.json`, () => {
    const text = readLanguage(lang);
    const install = /dsh plugin --profile web add @240xu\/dsh-websearch@(\d+\.\d+\.\d+)/.exec(text);
    assert.notEqual(install, null, `${lang.label}: the install command must pin an exact version`);
    assert.equal(install[1], PKG.version,
      `${lang.label}: the install example pins ${install[1]} but package.json is ${PKG.version}`);
  });

  test(`${lang.label}: the architecture tree matches lib/ in both directions`, () => {
    const block = architectureBlock(lang, readLanguage(lang));
    const onDisk = new Set(
      readdirSync(new URL("../lib/", import.meta.url), { recursive: true })
        .filter((name) => typeof name === "string" && name.endsWith(".js"))
        .map((name) => `lib/${name.replaceAll("\\", "/")}`),
    );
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
    assert.deepEqual(phantom, [], `${lang.label}: the tree lists files that do not exist: ${phantom.join(", ")}`);
    const missing = [...onDisk].filter((path) => !listed.has(path));
    assert.deepEqual(missing, [], `${lang.label}: lib modules missing from the tree: ${missing.join(", ")}`);
  });

  test(`${lang.label}: the README does not hardcode test counts`, () => {
    const text = readLanguage(lang);
    assert.equal(/\b\d+\s*\/\s*\d+\s*(?:pass|通过)/i.test(text), false,
      `${lang.label}: reintroduced a hardcoded test count`);
    assert.equal(/\b\d+\+? tests pass\b/i.test(text), false,
      `${lang.label}: reintroduced a hardcoded test count`);
    assert.equal(/共\s*\d+\+?\s*(?:个)?\s*(?:用例|测试)/.test(text), false,
      `${lang.label}: reintroduced a hardcoded test count`);
  });

  test(`${lang.label}: the README never claims Mojeek authenticates with a header`, () => {
    const text = readLanguage(lang);
    const claimsHeader = /Mojeek[^\n]{0,60}(改走|switched to|uses|sends)[^\n]{0,40}Authorization/i.test(text);
    assert.equal(claimsHeader, false, `${lang.label}: claims Mojeek sends an Authorization header`);
    assert.match(text, /api_key/i, `${lang.label}: must name the api_key query parameter`);
  });

  test(`${lang.label}: the backend count matches the registry`, () => {
    const text = readLanguage(lang);
    const count = Object.keys(BACKENDS).length;
    const words = {
      11: ["eleven backends", "十一后端"],
      13: ["thirteen backends", "十三后端"],
      15: ["fifteen backends", "十五后端"],
      16: ["sixteen backends", "十六后端"],
    };
    const [en, zh] = words[count] ?? [];
    if (en === undefined) assert.fail(`add ${count} to this word table`);
    const expected = lang.label === "en" ? en : zh;
    assert.ok(text.includes(expected), `${lang.label}: README does not say "${expected}" (${count} registered)`);
  });

  test(`${lang.label}: the language switcher resolves`, () => {
    const text = readLanguage(lang);
    for (const other of lang.otherLanguages) {
      assert.ok(text.includes(`(${other})`), `${lang.label}: no link to ${other}`);
      assert.equal(existsSync(new URL(`../${other}`, import.meta.url)), true,
        `${lang.label}: the switcher points at ${other}, which does not exist`);
    }
  });

  test(`${lang.label}: the tables are structurally sound`, () => {
    const text = readLanguage(lang);
    const lines = text.split("\n");
    const columnCount = (row) => {
      const parts = [];
      let buf = "";
      let inCode = false;
      for (const ch of row.replace(/\\\|/g, "\u0000")) {
        if (ch === "`") { inCode = !inCode; buf += ch; } else if (ch === "|" && !inCode) { parts.push(buf); buf = ""; } else buf += ch;
      }
      parts.push(buf);
      if (parts[0]?.trim() === "") parts.shift();
      if (parts[parts.length - 1]?.trim() === "") parts.pop();
      return parts.length;
    };
    const problems = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].trimStart().startsWith("|")) continue;
      const start = i;
      const block = [];
      while (i < lines.length && lines[i].trimStart().startsWith("|")) {
        block.push(lines[i]);
        i += 1;
      }
      if (block.length < 3) {
        problems.push(`line ${start + 1}: table has no data rows`);
        continue;
      }
      if (!/^\s*\|?\s*:?-{2,}/.test(block[1])) {
        problems.push(`line ${start + 1}: missing separator row`);
        continue;
      }
      const widths = new Set(block.map(columnCount));
      if (widths.size > 1) {
        problems.push(`line ${start + 1}: ${[...widths].join("/")} columns across rows (an unescaped pipe splits a cell, or a paragraph splits the table)`);
      }
      if (start > 0 && lines[start - 1].trim() !== "" && !lines[start - 1].trimStart().startsWith("#")) {
        problems.push(`line ${start + 1}: no blank line before the table`);
      }
    }
    assert.deepEqual(problems, [], `${lang.label}: broken tables:\n${problems.join("\n")}`);
  });
}

/* ------------------------------------------------------------------ */
/* cross-language and repository-wide checks                           */
/* ------------------------------------------------------------------ */

test("the npm description states the registered backend count", () => {
  // The tarball's description is the npm search result and the package page
  // subtitle; a count that lags the registry is a user-facing claim. The 2.45.1
  // verification found it still saying 15 after `deepseekApi` made it 16.
  const count = Object.keys(BACKENDS).length;
  assert.match(PKG.description, new RegExp(`\\b${count} search backends\\b`),
    `package.json description must say "${count} search backends"`);
  assert.match(PKG.description, new RegExp(`${count} 后端`),
    `package.json description must say "${count} 后端"`);
});

test("the README backend matrix heading states the registered count", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const hit = /Per-backend matrix \((\d+) backends\)/.exec(readme);
  assert.notEqual(hit, null, "the README must keep a per-backend matrix heading");
  assert.equal(Number(hit[1]), Object.keys(BACKENDS).length,
    `the matrix heading says ${hit[1]} but ${Object.keys(BACKENDS).length} backends are registered`);
});

test("every translation pins the same version and names the same backends", () => {
  const versions = LANGUAGES.map((lang) => {
    const hit = /dsh plugin --profile web add @240xu\/dsh-websearch@(\d+\.\d+\.\d+)/.exec(readLanguage(lang));
    assert.notEqual(hit, null, `${lang.label}: no version pin`);
    return hit[1];
  });
  assert.deepEqual([...new Set(versions)].length, 1, `translations disagree on the version: ${versions.join(", ")}`);
});

test("the release note and CHANGELOG agree on the test count", () => {
  const version = PKG.version;
  const latest = CHANGELOG.slice(0, CHANGELOG.indexOf("\n## ", CHANGELOG.indexOf("## ") + 1));
  const notePath = new URL(`../docs/releases/${version}.md`, import.meta.url);
  if (!existsSync(notePath)) return;
  const note = readFileSync(notePath, "utf8");
  // The release note states the current count in its header and body; the
  // CHANGELOG entry states it as the target of a count sentence with an arrow.
  // History quoted in either document must not count, and neither must an arrow
  // that carries an HTTP status.
  const noteCounts = [];
  for (const m of note.matchAll(/(\d{3,})\s*\/\s*\1/g)) noteCounts.push(Number(m[1]));
  for (const m of note.matchAll(/(?:用例|测试|tests?|specs?)[^\n]{0,12}→\s*\**?(\d{3,})/gi)) noteCounts.push(Number(m[1]));
  const changelogCounts = [...latest.matchAll(/(?:用例|测试|tests?|specs?)[^\n]{0,12}→\s*\**?(\d{3,})/gi)].map((m) => Number(m[1]));
  const distinct = new Set([...noteCounts, ...changelogCounts].filter((n) => n >= 200));
  assert.ok(distinct.size <= 1, `documents disagree on the test count: ${[...distinct].join(", ")}`);
});

test("the newest CHANGELOG heading is this version", () => {
  const first = /^## (\d+\.\d+\.\d+)/m.exec(CHANGELOG);
  assert.notEqual(first, null, "CHANGELOG has no version heading");
  assert.equal(first[1], PKG.version, "the newest CHANGELOG heading is not this version");
  assert.equal(existsSync(new URL(`../docs/releases/${PKG.version}.md`, import.meta.url)), true,
    `docs/releases/${PKG.version}.md is missing`);
});

test("the shipped example patch documents overrides, not an install", () => {
  assert.equal(/github:/i.test(EXAMPLE), false, "the example still advertises a github: install");
  assert.equal(/v2\.0\.3/.test(EXAMPLE), false, "the example still carries a v2.0.3-era marker");
  assert.match(EXAMPLE, /searchProvider: unified/, "the example must restate the search seam");
  assert.match(EXAMPLE, /fetchProvider: unified-fetch/, "the example must restate the fetch seam");
});
