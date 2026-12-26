// tests/research-skill.test.js — the on-demand deep-research skill.
//
// The skill registry is the Host's runtime contribution API; the skill body
// carries the playbook distilled from Anthropic's multi-agent research
// guidance and the mature MCP search surfaces, so the always-on prompt section
// can stay short.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  RESEARCH_SKILL_NAME, RESEARCH_SKILL_DESCRIPTION, RESEARCH_SKILL_WHEN_TO_USE,
  DEEP_RESEARCH_SKILL, registerResearchSkill,
} from "../lib/research-skill.js";

async function withTempDshHome(fn) {
  const previous = process.env.DSH_HOME;
  const home = mkdtempSync(join(tmpdir(), "websearch-research-skill-"));
  process.env.DSH_HOME = home;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
}

test("the skill registers with routing metadata and a loadable body", () => {
  const registrations = [];
  const disposer = registerResearchSkill({ register: (skill) => { registrations.push(skill); return () => {}; } });
  assert.equal(registrations.length, 1);
  assert.equal(typeof disposer, "function", "the registry owns disposal");
  const [skill] = registrations;
  assert.equal(skill.name, RESEARCH_SKILL_NAME);
  assert.equal(skill.source, "runtime");
  assert.match(skill.name, /^[a-z0-9]+(-[a-z0-9]+)*$/u, "skill names are kebab-case");
  assert.equal(skill.description, RESEARCH_SKILL_DESCRIPTION);
  assert.equal(skill.whenToUse, RESEARCH_SKILL_WHEN_TO_USE);
  assert.ok(skill.content.length > 2000, "the body carries the real playbook");
});

test("DSH loads the advertised research skill until it is unregistered", {
  skip: !process.env.DSH_INSTALL_DIR && "requires a DSH installation",
}, async () => {
  const host = createRequire(join(process.env.DSH_INSTALL_DIR, "package.json"));
  const { SkillRegistry } = await import(pathToFileURL(host.resolve("@deepseek-ai/dsh-skill")));
  const { Context } = await import(pathToFileURL(host.resolve("@deepseek-ai/cordis")));
  const registry = new SkillRegistry(new Context());
  const dispose = registerResearchSkill(registry);
  try {
    const [summary] = await registry.list();
    assert.equal(summary.name, RESEARCH_SKILL_NAME);
    const loaded = await registry.get(summary.name);
    assert.equal(loaded.content, DEEP_RESEARCH_SKILL);
    assert.equal(loaded.source, "runtime");
  } finally {
    await dispose();
  }
  assert.equal(await registry.get(RESEARCH_SKILL_NAME), undefined);
});

test("the skill encodes effort scaling and delegation rules", () => {
  assert.match(DEEP_RESEARCH_SKILL, /Straightforward fact/u);
  assert.match(DEEP_RESEARCH_SKILL, /2–4 subagents/u);
  assert.match(DEEP_RESEARCH_SKILL, /5–10 subagents/u);
  assert.match(DEEP_RESEARCH_SKILL, /Never exceed 20/u);
  assert.match(DEEP_RESEARCH_SKILL, /objective; the expected output format/u);
  assert.match(DEEP_RESEARCH_SKILL, /Stop when new sources stop changing the answer/u);
});

test("the skill encodes MCP tool routing and evidence discipline", () => {
  assert.match(DEEP_RESEARCH_SKILL, /Prefer specialized tools over generic ones/u);
  assert.match(DEEP_RESEARCH_SKILL, /mcp__<server>__\*/u);
  assert.match(DEEP_RESEARCH_SKILL, /tavily_search/u);
  assert.match(DEEP_RESEARCH_SKILL, /perplexity_search/u);
  assert.match(DEEP_RESEARCH_SKILL, /web_search_exa/u);
  assert.match(DEEP_RESEARCH_SKILL, /firecrawl_search/u);
  assert.match(DEEP_RESEARCH_SKILL, /list_mcp_resources/u);
  assert.match(DEEP_RESEARCH_SKILL, /citation pass/u);
  assert.match(DEEP_RESEARCH_SKILL, /never construct or guess a URL/u);
  assert.match(DEEP_RESEARCH_SKILL, /confidence-and-gaps/u);
  assert.match(DEEP_RESEARCH_SKILL, /hard stop at 20 calls/u);
});

test("apply() registers the skill through ctx.skills", async () => {
  await withTempDshHome(async () => {
    const { apply } = await import("../lib/index.js");
    const skills = [];
    const ctx = {
      get: () => undefined,
      inject: (deps, cb) => {
        if (deps.includes("skills")) cb({ skills: { register: (skill) => { skills.push(skill); return () => {}; } } });
      },
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      web: { registerSearchProvider() {}, registerFetchProvider() {} },
    };
    apply(ctx, {});
    assert.equal(skills.length, 1, "the deep-research skill must be in the catalog");
    assert.equal(skills[0].name, RESEARCH_SKILL_NAME);
  });
});

test("a Host without a skill registry still loads the plugin", async () => {
  await withTempDshHome(async () => {
    const { apply } = await import("../lib/index.js");
    const ctx = {
      get: () => undefined,
      inject: () => {},
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      web: { registerSearchProvider() {}, registerFetchProvider() {} },
    };
    apply(ctx, {});
  });
});
