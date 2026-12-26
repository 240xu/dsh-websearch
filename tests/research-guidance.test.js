// tests/research-guidance.test.js — the tier-driven model-facing research playbook.
//
// The slider is a gear: `official` adds no guidance, `balanced` adds the
// ordinary research loop, `thorough` adds the deep research playbook (sub-
// questions, parallel subagents, MCP tools, citation checks). The setting
// only switches the whole section off; it never changes provider results and
// never enters the result cache key.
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

test("the gear maps to three distinct prompt texts", () => {
  assert.equal(guidanceText(true, "official"), "", "the lowest stop is the provider contract only");
  assert.equal(guidanceText(false, "balanced"), "", "the setting can silence every tier");
  assert.equal(guidanceText(true, "balanced"), STANDARD_GUIDANCE_TEXT);
  assert.equal(guidanceText(true, "thorough"), DEEP_GUIDANCE_TEXT);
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

test("the deep guidance routes to the skill and keeps a minimal fallback", () => {
  assert.match(DEEP_GUIDANCE_TEXT, /websearch-deep-research skill/u);
  assert.match(DEEP_GUIDANCE_TEXT, /effort-scaling rules/u);
  assert.match(DEEP_GUIDANCE_TEXT, /2–4 for a direct comparison/u);
  assert.match(DEEP_GUIDANCE_TEXT, /5–10 for complex work/u);
  assert.match(DEEP_GUIDANCE_TEXT, /never more than 20/u);
  assert.match(DEEP_GUIDANCE_TEXT, /MCP tools and resources/u);
  assert.match(DEEP_GUIDANCE_TEXT, /3–5 sub-questions/u, "fallback when the skill cannot load");
  assert.match(DEEP_GUIDANCE_TEXT, /citation/u);
  assert.match(DEEP_GUIDANCE_TEXT, /never guess a URL/u);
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
  assert.match(DEEP_GUIDANCE_TEXT, /at least one markdown link/);
});

test("the skill spells out the same citation rule", () => {
  assert.match(DEEP_RESEARCH_SKILL, /at least one markdown link/);
  assert.match(DEEP_RESEARCH_SKILL, /never construct or guess a URL/);
});
