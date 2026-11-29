// tests/research-guidance.test.js — the optional model-facing research playbook.
//
// A provider cannot change how the model searches; the only lever is a
// system-prompt section. This pins: off by default, empty text while off,
// live toggling without remounting, ordering right after the search guidance,
// and that the toggle never enters the result cache key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveOptions } from "../lib/index.js";
import {
  RESEARCH_GUIDANCE_SECTION, RESEARCH_GUIDANCE_TEXT, createResearchGuidanceSection,
} from "../lib/research-guidance.js";

const CTX = { get: () => undefined };

test("the section is silent while disabled and speaks when enabled", () => {
  let enabled = false;
  const section = createResearchGuidanceSection(
    () => enabled,
    (name) => (name === "TOOL_WEB_SEARCH" ? 2000 : 0),
  );
  assert.equal(section.name, RESEARCH_GUIDANCE_SECTION);
  assert.equal(section.order, 2050, "the playbook belongs right after the search guidance");
  assert.equal(section.text(), "");
  enabled = true;
  assert.equal(section.text(), RESEARCH_GUIDANCE_TEXT);
});

test("the playbook names the strategy levers the model actually has", () => {
  assert.match(RESEARCH_GUIDANCE_TEXT, /one web_search call/u);
  assert.match(RESEARCH_GUIDANCE_TEXT, /follow-up rounds/u);
  assert.match(RESEARCH_GUIDANCE_TEXT, /subagent or subagent_fork/u);
  assert.match(RESEARCH_GUIDANCE_TEXT, /self-contained brief/u);
  assert.doesNotMatch(RESEARCH_GUIDANCE_TEXT, /untrusted data/u,
    "the host search guidance already owns the trust notice");
});

test("researchGuidance defaults off and stays out of the cache key", () => {
  const base = resolveOptions(CTX, {});
  assert.equal(base.researchGuidance, false);
  assert.equal(resolveOptions(CTX, { researchGuidance: true }).researchGuidance, true);
  assert.equal("researchGuidance" in base.cacheKeyFields, false,
    "prompt text must not invalidate cached results");
});

test("apply() registers the section through ctx.systemPrompt and follows live settings", async () => {
  process.env.DSH_HOME = process.env.DSH_HOME ?? "/tmp";
  const { apply } = await import("../lib/index.js");
  let captured;
  const row = { ns: "unified-search", value: { researchGuidance: false } };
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
  assert.equal(captured.text(), "", "off by default");
  row.value.researchGuidance = true;
  assert.equal(captured.text(), RESEARCH_GUIDANCE_TEXT,
    "a saved setting must change the next assembly without remounting");
});
