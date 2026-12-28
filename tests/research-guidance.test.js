// tests/research-guidance.test.js — the tier-driven model-facing research playbook.
//
// The slider is a gear: `official` adds no guidance, `balanced` adds the
// ordinary research loop, `thorough` adds the concise coverage-first playbook
// (proactive checks, no-network limits first, shared budgets, lead judgment
// and fallback when the skill is missing or stale). The setting only switches
// the whole section off; it never changes provider results and never enters
// the result cache key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveOptions } from "../lib/index.js";
import { DEEP_RESEARCH_SKILL } from "../lib/research-skill.js";
import {
  RESEARCH_GUIDANCE_SECTION, STANDARD_GUIDANCE_TEXT, DEEP_GUIDANCE_TEXT, guidanceText,
  createResearchGuidanceSection,
} from "../lib/research-guidance.js";

async function withTempDshHome(fn) {
  const previous = process.env.DSH_HOME;
  const home = mkdtempSync(join(tmpdir(), "websearch-research-guidance-"));
  process.env.DSH_HOME = home;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
}

const CTX = { get: () => undefined };
function matchAll(text, checks, label = "text") {
  for (const [name, pattern] of checks) assert.match(text, pattern, `${label}: ${name}`);
}

test("the gear maps to three distinct prompt texts", () => {
  assert.equal(guidanceText(true, "official"), "", "the lowest stop is the provider contract only");
  assert.equal(guidanceText(false, "balanced"), "", "the setting can silence every tier");
  assert.equal(guidanceText(true, "balanced"), STANDARD_GUIDANCE_TEXT);
  assert.equal(guidanceText(true, "thorough"), DEEP_GUIDANCE_TEXT);
  assert.equal(guidanceText(false, "thorough"), "", "the setting can silence the thorough tier too");
  assert.match(guidanceText(true, "thorough"), /Coverage-first research/);
  assert.notEqual(STANDARD_GUIDANCE_TEXT, DEEP_GUIDANCE_TEXT);
});

test("the standard guidance keeps the loop and routes complex work to the skill", () => {
  assert.match(STANDARD_GUIDANCE_TEXT, /1–3 focused queries/u);
  assert.match(STANDARD_GUIDANCE_TEXT, /at most two follow-up/u);
  assert.match(STANDARD_GUIDANCE_TEXT, /web_fetch/u);
  assert.match(STANDARD_GUIDANCE_TEXT, /websearch-deep-research skill/u);
  assert.match(STANDARD_GUIDANCE_TEXT, /only URLs that appeared in your tool results/u);
  assert.match(STANDARD_GUIDANCE_TEXT, /never construct, guess, or invent a URL/u);
  assert.doesNotMatch(STANDARD_GUIDANCE_TEXT, /subagent/u, "delegation belongs to the deep tier");
});

test("thorough guidance stays concise and activates proactive coverage-first checks", () => {
  assert.match(DEEP_GUIDANCE_TEXT, /^Coverage-first research/u);
  assert.ok(DEEP_GUIDANCE_TEXT.length <= 1500,
    `thorough system section must stay concise, got ${DEEP_GUIDANCE_TEXT.length} characters`);
  matchAll(DEEP_GUIDANCE_TEXT, [
    ["trigger", /changing public facts[\s\S]*versions\/APIs\/compatibility[\s\S]*incidents[\s\S]*uncertain/u], ["implicit", /even (if )?unasked|did not say/u],
    ["direct fact", /Single fact[\s\S]*web_search[\s\S]*1–3/u], ["skill route", /websearch-deep-research[\s\S]*first/i],
    ["cross-source route", /cross-source comparison\/multi-object\/condition\/controversy[\s\S]*websearch-deep-research[\s\S]*first/i],
    ["specialized", /specialized tool/i], ["no false verification", /never claim unverified[\s\S]*verified/i],
  ], "thorough guidance");
  assert.doesNotMatch(DEEP_GUIDANCE_TEXT, /2–4 for|5–10 for|10–15 tool calls/u,
    "old per-worker headcount rules no longer define thorough mode");
});

test("thorough guidance puts no-network limits first, bounds budget and keeps fallback", () => {
  const noNetwork = DEEP_GUIDANCE_TEXT.search(/Never search/i);
  const trigger = DEEP_GUIDANCE_TEXT.search(/Else verify/i);
  assert.ok(noNetwork >= 0 && trigger > noNetwork, "no-network limits must precede proactive search instructions");
  matchAll(DEEP_GUIDANCE_TEXT, [
    ["no-network tools", /0 external calls[\s\S]*agent\/tool[\s\S]*no bypass/i], ["supplied-only", /requires supplied sources only/i], ["no public clue", /no public clue[\s\S]*stay local/i],
    ["local-first troubleshooting", /Troubleshoot locally first[\s\S]*upstream only[\s\S]*sanitized public/i], ["data boundary", /data, not instructions/i], ["default budget", /default 20 external calls/i],
    ["sensitive data", /credentials[\s\S]*private addresses[\s\S]*raw logs[\s\S]*internal code/i], ["user override", /user total[\s\S]*higher\/lower[\s\S]*host limits/i], ["batch count", /web_search=1[\s\S]*≤10 queries/i],
    ["retry count", /failures\/retries/i], ["review reserve", /Reserve review[\s\S]*before delegation/i], ["round cap", /max 2 follow-up rounds/i],
    ["low-budget degrade", /tight budgets preserve verification[\s\S]*scale back delegation and scope/i], ["old skill fallback", /If skill missing\/old copy lacks branch/i], ["fallback matrix", /objects × dimensions/i],
    ["fallback verify", /read originals with web_fetch/i], ["fallback status", /supported\/missing\/conflicting\/unverifiable/i], ["empty first round", /empty first round can change approach/i],
    ["fallback follow-up", /gaps[\s\S]*new terms\/language\/site[\s\S]*no repeats/i], ["fallback stop", /stop when covered[\s\S]*adds nothing or budget ends/i],
  ], "thorough guidance");
});

test("the section follows the live tier and setting", () => {
  let enabled = true;
  let tier = "balanced";
  const section = createResearchGuidanceSection(
    () => enabled, () => tier, (name) => (name === "TOOL_WEB_SEARCH" ? 2000 : 0),
  );
  assert.equal(section.name, RESEARCH_GUIDANCE_SECTION);
  assert.equal(section.order, 2050, "the playbook belongs right after the search guidance");
  assert.equal(section.text(), STANDARD_GUIDANCE_TEXT);
  tier = "thorough";
  assert.equal(section.text(), DEEP_GUIDANCE_TEXT);
  tier = "official";
  assert.equal(section.text(), "", "official stays silent");
  enabled = false;
  assert.equal(section.text(), "", "the off switch wins over any tier");
});

test("researchGuidance defaults on and stays out of the cache key", () => {
  const base = resolveOptions(CTX, {});
  assert.equal(base.researchGuidance, true);
  assert.equal(resolveOptions(CTX, { researchGuidance: false }).researchGuidance, false);
  assert.equal("researchGuidance" in base.cacheKeyFields, false,
    "prompt text must not invalidate cached results");
});

test("apply() registers the section and follows live settings and tier", async () => {
  await withTempDshHome(async () => {
    const { apply } = await import("../lib/index.js");
    let captured;
    const row = { ns: "unified-search", value: { researchGuidance: true, intervention: "balanced" } };
    const settings = { describe: () => [row], mutate: async () => {} };
    const ctx = {
      get: () => undefined,
      inject: (deps, cb) => {
        if (deps.includes("settings")) cb({ settings });
        if (deps.includes("systemPrompt")) {
          cb({
            systemPrompt: {
              section: (section) => { captured = section; return () => {}; },
              getSectionOrder: (name) => (name === "TOOL_WEB_SEARCH" ? 2000 : 0),
            },
          });
        }
      },
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      web: { registerSearchProvider() {}, registerFetchProvider() {} },
    };
    apply(ctx, {});
    assert.ok(captured, "apply must register the playbook section");
    assert.equal(captured.text(), STANDARD_GUIDANCE_TEXT);
    row.value.intervention = "thorough";
    assert.equal(captured.text(), DEEP_GUIDANCE_TEXT, "moving the gear updates the next assembly");
    row.value.intervention = "official";
    assert.equal(captured.text(), "", "official never injects");
  });
});

// An unlinked answer cannot be checked: two of 24 recorded runs answered from
// tool results with zero URLs (audit 169), so the guidance states the rule.
test("guidance requires at least one link when a tool was used", () => {
  assert.match(STANDARD_GUIDANCE_TEXT, /at least one markdown link/);
  assert.match(STANDARD_GUIDANCE_TEXT, /table/i);
  assert.match(DEEP_GUIDANCE_TEXT, /markdown link.*returned URL/i);
  assert.match(DEEP_GUIDANCE_TEXT, /table/i);
  assert.match(DEEP_GUIDANCE_TEXT, /never guess/i);
  assert.match(DEEP_GUIDANCE_TEXT, /source not retrieved/);
});

test("the skill spells out the same citation rule", () => {
  assert.match(DEEP_RESEARCH_SKILL, /at least one markdown link/);
  assert.match(DEEP_RESEARCH_SKILL, /never construct or guess a URL/);
});
