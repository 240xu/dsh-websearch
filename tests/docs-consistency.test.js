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

test("every Config field is named in the Settings section", () => {
  const slice = settingsSection();
  const missing = KEYS.filter((key) => !slice.includes(key));
  assert.deepEqual(missing, [], `Config fields the README never names: ${missing.join(", ")}`);
});

test("the Settings section states the real card/profile-only numbers", () => {
  const { total, card, profileOnly } = accounting();
  const slice = settingsSection();
  // The wording is "面板可编辑 <N> 个字段 … 其余 <M+28> 个字段"; assert the two
  // numbers that exist so a schema change forces a README change.
  const editable = /面板可编辑\s*(\d+)\s*个字段/.exec(slice);
  assert.notEqual(editable, null, "Settings must state how many fields the card edits");
  assert.equal(Number(editable[1]), card.length, "the card-editable count changed without updating the README");

  const profile = /(\d+)\s*个是 profile-only/.exec(slice);
  assert.notEqual(profile, null, "Settings must state how many fields are profile-only");
  assert.equal(Number(profile[1]), profileOnly.length, "the profile-only count changed without updating the README");
  assert.equal(card.length + 28 + profileOnly.length, total,
    "the README's three groups no longer add up; update the per-backend family count");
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

test("the architecture tree lists exactly the lib modules on disk", () => {
  const start = README.indexOf("## Architecture | 架构");
  assert.notEqual(start, -1, "the README Architecture heading moved; update this gate");
  const fenceStart = README.indexOf("```", start);
  const fenceEnd = README.indexOf("```", fenceStart + 3);
  const block = README.slice(fenceStart + 3, fenceEnd);

  const onDisk = new Set(
    readdirSync(new URL("../lib/", import.meta.url), { recursive: true })
      .filter((name) => typeof name === "string" && name.endsWith(".js"))
      .map((name) => `lib/${name.replaceAll("\\", "/")}`),
  );
  // Two files are intentionally not listed: client.js is a generated bundle
  // documented on its own line, and research-skill is folded into the skill
  // prose. Everything else must appear.
  const listed = new Set(
    [...block.matchAll(/lib\/[A-Za-z0-9_./-]+\.js/g)].map((m) => m[0]),
  );
  // Backends are listed as bare names on one line; expand them from the registry.
  for (const id of Object.keys(BACKENDS)) {
    if (!/lib\/backends\//.test(block)) continue;
    const module = `lib/backends/${id}.js`;
    if (onDisk.has(module) && !listed.has(module) && !new RegExp(`${id}\\.js`).test(block)) {
      assert.fail(`${module} exists but is not named in the architecture tree`);
    }
  }

  const missing = [...onDisk].filter((file) => !listed.has(file) && !new RegExp(`/${file.split("/").pop().replace(".js", "")}\\.js`).test(block) && !new RegExp(`\\b${file.split("/").pop()}\\b`).test(block));
  assert.deepEqual(missing, [], `lib modules missing from the README tree: ${missing.join(", ")}`);

  const phantom = [...listed].filter((file) => !onDisk.has(file));
  assert.deepEqual(phantom, [], `the README tree lists files that do not exist: ${phantom.join(", ")}`);

  // The two files that used to be listed but never existed.
  assert.equal(/tests\/parse\.test\.js/.test(README), false, "README still cites a nonexistent tests/parse.test.js");
  assert.equal(/tests\/provider\.test\.js/.test(README), false, "README still cites a nonexistent tests/provider.test.js");
});

test("the README does not hardcode test counts", () => {
  // Every hardcoded "N/N pass" line went stale three times; the count now lives
  // in CHANGELOG + the release note for that version.
  assert.equal(/\b\d+\s*\/\s*\d+\s*(?:pass|通过)/i.test(README), false, "README reintroduced a hardcoded test count");
  assert.equal(/\b\d+\+? tests pass\b/i.test(README), false, "README reintroduced a hardcoded test count");
});

test("the README never claims Mojeek authenticates with a header", () => {
  // The vendor documents no Authorization header; the key rides in `api_key`.
  // A stale sentence asserted the opposite for a whole release cycle.
  // The stale sentence claimed the key moved to a header; the replacement says
  // the opposite. Match the claim, not any line that happens to name both.
  const claimsHeader = /Mojeek[^\n]{0,60}(改走|switched to|uses|sends)[^\n]{0,40}Authorization/i.test(README);
  assert.equal(claimsHeader, false, "README claims Mojeek sends an Authorization header");
  assert.match(README, /api_key/i, "README must name the api_key query parameter");
  const mojeekModule = readFileSync(new URL("../lib/backends/mojeek.js", import.meta.url), "utf8");
  assert.equal(/headers[\s\S]{0,120}Authorization/.test(mojeekModule), false);
  assert.match(mojeekModule, /searchParams\.set\("api_key"/);
});

test("the backend count in the README matches the registry", () => {
  const count = Object.keys(BACKENDS).length;
  const words = { 11: ["eleven", "十一"], 13: ["thirteen", "十三"], 15: ["fifteen", "十五"] };
  const [en, zh] = words[count] ?? [];
  if (en === undefined) {
    assert.fail(`README states a backend count in words; add ${count} to this table`);
  }
  assert.ok(README.includes(`${en} backends`), `README does not say "${en} backends" (${count} registered)`);
  assert.ok(README.includes(`${zh}后端`), `README does not say "${zh}后端" (${count} registered)`);
});

test("the shipped example patch documents overrides, not an install", () => {
  assert.equal(/github:/i.test(EXAMPLE), false, "the example still advertises a github: install");
  assert.equal(/v2\.0\.3/.test(EXAMPLE), false, "the example still carries a v2.0.3-era marker");
  assert.match(EXAMPLE, /searchProvider: unified/, "the example must restate the search seam");
  assert.match(EXAMPLE, /fetchProvider: unified-fetch/, "the example must restate the fetch seam");
});
