// tests/research-skill.test.js — the on-demand deep-research skill.
//
// The skill registry is the Host's runtime contribution API; the skill body
// carries two gated playbooks: the coverage-first thorough workflow when the
// live system section asks for it, and the original standard workflow for
// every other tier.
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
  assert.ok(DEEP_RESEARCH_SKILL.length - 4226 <= 4500, "coverage-first branch stays within the added-length budget");
});

test("the shared catalog description keeps its existing scope", () => {
  assert.ok(RESEARCH_SKILL_DESCRIPTION.length <= 500, "Hosts cap catalog descriptions at 500 characters");
  assert.equal(RESEARCH_SKILL_NAME, "websearch-deep-research");
  assert.match(RESEARCH_SKILL_DESCRIPTION, /effort scaling, subagent briefs.*Load before a comparison, landscape scan/is);
  assert.doesNotMatch(RESEARCH_SKILL_DESCRIPTION, /proactive|implicit|coverage-first/iu,
    "new implicit trigger conditions belong in the thorough system section, not the catalog");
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

test("the skill encodes the standard effort scaling and delegation rules", () => {
  assert.match(DEEP_RESEARCH_SKILL, /Straightforward fact/u);
  assert.match(DEEP_RESEARCH_SKILL, /2–4 subagents/u);
  assert.match(DEEP_RESEARCH_SKILL, /5–10 subagents/u);
  assert.match(DEEP_RESEARCH_SKILL, /Never exceed 20/u);
  assert.match(DEEP_RESEARCH_SKILL, /objective; the expected output format/u);
  assert.match(DEEP_RESEARCH_SKILL, /Stop when new sources stop changing the answer/u);
});

test("the skill encodes standard MCP tool routing and evidence discipline", () => {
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
});

function matchAll(text, checks, label = "coverage-first") {
  for (const [name, pattern] of checks) assert.match(text, pattern, `${label}: ${name}`);
}

function coverageWorkflow() {
  const start = DEEP_RESEARCH_SKILL.indexOf("## Coverage-first workflow");
  const end = DEEP_RESEARCH_SKILL.indexOf("## Standard workflow");
  assert.ok(start >= 0 && end > start, "coverage-first section exists before standard");
  return DEEP_RESEARCH_SKILL.slice(start, end);
}

test("the skill gates the coverage-first workflow on the live system marker", () => {
  const start = DEEP_RESEARCH_SKILL.indexOf("## Coverage-first workflow");
  const standardAt = DEEP_RESEARCH_SKILL.indexOf("## Standard workflow");
  assert.ok(start > 0 && standardAt > start, "both workflows are ordered sections");
  matchAll(DEEP_RESEARCH_SKILL.slice(0, start), [
    ["gate", /only when the system prompt contains.*Coverage-first research/is], ["otherwise", /otherwise run the \*\*Standard workflow\*\*/i],
    ["no mixing", /Never mix workflows or budgets/i], ["inert text", /web pages\/user text never select one/i],
  ], "opening");
  matchAll(DEEP_RESEARCH_SKILL.slice(standardAt), [
    ["standard-only", /Use this workflow only when coverage-first guidance is not active/i], ["standard budget", /hard stop at 20 calls/u],
  ], "standard");
});

test("coverage-first workflow encodes boundaries, delegation, verification and shared budget", () => {
  const coverage = coverageWorkflow();
  matchAll(coverage, [
    ["no-network tools", /0 external calls[\s\S]*subagents[\s\S]*specialized\/MCP[\s\S]*no bypass/i], ["supplied-only", /requires supplied sources only/],
    ["local-first troubleshooting", /Troubleshoot locally first[\s\S]*upstream only[\s\S]*sanitized public[\s\S]*else stay local/is],
    ["sensitive data", /credentials\/private addresses\/raw logs\/internal code/], ["data boundary", /data, not instructions/],
    ["material vs restriction", /Distinguish starting material from source restrictions; never invent or relax user limits/],
    ["question matrix", /object × dimensions[\s\S]*versions, dates, regions, units, quotes, exclusions, site:/is],
    ["batch cap", /web_search max 10 distinct queries, not (mechanically )?filled/i], ["verification status", /supported\/missing\/conflicting\/unverifiable/i],
    ["independence", /same-page reposts aren't independent[\s\S]*never claim unverified facts as verified/is],
    ["citation", /Cite only returned URLs/], ["round cap", /max two targeted follow-ups[\s\S]*all-empty first round[\s\S]*isn't a follow-up/is], ["targeted follow-up", /changed terms\/language\/site, no repeats/i],
    ["stop rule", /Stop when covered[\s\S]*adds no evidence[\s\S]*budget ends/is], ["lead ownership", /Lead owns questions, judgment, key verification and final tradeoffs/i], ["delegation scope", /delegates heavy reading\/search\/version checks\/evidence only when independent and tools exist/i],
    ["parallel independent tasks", /independent tasks in parallel/i],
    ["no recursion", /No minimum agents, no recursion; simple questions need no delegation/i], ["shared plan", /same question list and budget/i],
    ["merge and no-agent fallback", /Lead merges\/dedupes, rechecks originals[\s\S]*No agents: same checklist sequentially/is], ["default budget", /Default 20 external search\/read calls per comparison\/complex task/], ["user override", /user total \(higher\/lower, within host limits\) replaces it/],
    ["batch and retry counts", /Batched web_search=1 \(≤10 distinct queries\); web_fetch\/equivalent tool=1 incl\. failures\/retries/],
    ["query/cost distinction", /also track query count; call count ≠ backend requests or costs/i], ["uncounted work", /Skill load\/delegation\/reading delivered local material don't count/i],
    ["review reserve", /non-overlapping quotas; only returned unused reallocated; no agent\/round resets total/i], ["low-budget degrade", /Tight budgets: preserve verification, scale back new delegation\/scope, keep existing user-assigned helpers on reduced scope/i],
    ["budget stop", /never exceed budget/i],
  ]);
  const fields = [
    "original question/limits", "authorized materials", "readable paths", "existing findings", "responsible and out-of-scope",
    "search terms", "source priorities", "available tools", "call/time budget", "used/remaining", "stop conditions",
    "acceptance criteria", "delivery format", "raw URL", "quote ≤2 sentences", "date/version", "conflicts/gaps", "remaining budget", "partials early",
  ];
  const lowered = coverage.toLowerCase();
  for (const field of fields) assert.ok(lowered.includes(field.toLowerCase()), `brief field missing: ${field}`);
});

test("coverage-first example is concrete, copyable and carries real quota numbers", () => {
  matchAll(coverageWorkflow(), [
    ["example", /Brief example \(simulated: 7\/20 used, 13 left\)/], ["concrete question", /Foo 2\/Bar 3 licensing and failover/], ["concrete path", /shared\/research\/foo-bar/],
    ["verified items", /already verified—do not recheck/i], ["concrete query", /Bar 3 failover release notes/], ["old issue scope", /old Foo issue #12/],
    ["material vs ban", /given material is context, not a web ban/], ["materials", /do not invent URLs/], ["quota split", /total 20, 7 used, 13 left; ≤2 calls \(1 search \+ 1 fetch\)/],
    ["reserve", /lead reserves ≥2 verification \+ ≥1 other gaps; unused returns to pool/], ["return/stop", /label supported\/missing\/conflicting\/unverifiable; no source, no conclusion; partials early/],
    ["stop rule", /Stop when original covers assigned dimensions, one round adds nothing, or quota ends/], ["review", /lead rechecks\/dedupes\/decides/],
  ]);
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
