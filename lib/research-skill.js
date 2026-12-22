// research-skill.js — the on-demand deep-research playbook shipped as a skill.
//
// The always-on prompt section stays short and points here; this body is what
// the `skill` tool loads when the model actually starts a research task. Rules
// are distilled from:
//   - Anthropic "How we built our multi-agent research system": orchestrator/
//     worker split, effort-scaling rules (1 agent 3–10 calls for a fact,
//     2–4 subagents 10–15 calls each for comparisons, >10 for complex work),
//     complete subagent briefs (objective, output format, tools/sources,
//     boundaries), tool-selection heuristics, a citation pass before delivery.
//     https://www.anthropic.com/research/multi-agent-research-system
//   - Anthropic research lead/subagent prompts and the deep-researcher skill
//     (query budget, broad short queries, full-text reading, primary-source
//     citations, confidence-and-gaps).
//   - Mature MCP search surfaces: Exa (web_search_exa, web_fetch_exa,
//     web_search_advanced_exa, agent_run), Tavily (tavily_search, extract,
//     crawl, map, research), Perplexity (perplexity_search, context, ask,
//     research, reason), Firecrawl (search, scrape, deep_research, extract),
//     Jina reader — and the rule to prefer specialized tools over generic ones.

/** Skill name lowered in the catalog. */
export const RESEARCH_SKILL_NAME = "websearch-deep-research";

/** Routing description shown by discovery. */
export const RESEARCH_SKILL_DESCRIPTION =
  "Multi-step web research with dsh-websearch: effort scaling, subagent briefs, "
  + "query tactics, MCP tool routing, citation verification, and confidence/gaps reporting. "
  + "Load before a comparison, landscape scan, or any question needing several independent sources.";

/** Extra routing guidance. */
export const RESEARCH_SKILL_WHEN_TO_USE =
  "Comparisons across entities, market or literature scans, 'investigate/deep dive' requests, "
  + "or any answer that needs multiple independent sources. Skip for a single fact lookup.";

/** The skill body, loaded only when the model calls `skill`. */
export const DEEP_RESEARCH_SKILL = `# Deep research playbook

Use this skill for multi-step web research: comparisons across entities, landscape or literature scans, “investigate / 调研” requests, or any question whose answer needs several independent sources. Skip it for a single lookup.

## 1. Choose the effort level

Match spend to the question; over-spending is the most common failure.

- **Straightforward fact**: answer directly. One \`web_search\` with 1–3 queries, at most 3 follow-ups.
- **Direct comparison**: 2–4 subagents, one entity or facet each, about 10–15 tool calls per worker.
- **Complex or open-ended research**: decompose into 3–5 sub-questions, 5–10 subagents with clearly divided responsibilities. Never exceed 20 subagents, and prefer fewer, broader workers over many narrow ones.

Stop when new sources stop changing the answer. Report the budget if you hit it.

## 2. Plan, and keep the plan visible

State the question, the sub-questions, and what evidence would settle each one; revise the plan as findings arrive. Record the plan in your reply so it survives context pressure.

## 3. Delegate with complete briefs

Every subagent brief carries: the objective; the expected output format (bullet findings plus citations); preferred sources and tools (official docs, repositories, changelogs, specifications, papers, domain MCP tools); clear boundaries on what not to cover; and the requirement to cite a URL for every non-obvious claim. Vague briefs make workers duplicate each other or leave gaps.

## 4. Route tools deliberately

Inspect the available tool list first and match each tool to the job. Prefer specialized tools over generic ones.

- \`web_search\`: discovery. It accepts 1–10 queries in one call and merges them; batch related queries instead of issuing one call per word.
- \`web_fetch\`: read the full text of the strongest primary sources; never cite a key number from a snippet alone.
- MCP tools (\`mcp__<server>__*\`): prefer the specialized surface for the task, for example \`tavily_search\` / \`tavily_extract\` / \`tavily_crawl\` / \`tavily_map\` / \`tavily_research\`, \`perplexity_search\` / \`perplexity_research\`, \`web_search_exa\` / \`web_fetch_exa\` / \`web_search_advanced_exa\` / \`agent_run\`, \`firecrawl_search\` / \`firecrawl_deep_research\` / \`firecrawl_extract\`, or a Jina reader tool.
- MCP resources: \`list_mcp_resources\` and \`read_mcp_resource\` for internal documents the public web does not have.

Do not spend a generic search on data only a specialized tool can return (site trees, multi-URL extraction, internal docs).

## 5. Search tactics

Start broad (2–5 words), then narrow once you see the vocabulary. If results are sparse, broaden or switch tools; if noisy, add \`site:\`, version, date, or "official docs" qualifiers. Never repeat an identical query; follow leads across sources, and record dates and versions.

## 6. Evidence discipline

Prefer primary sources: official documentation, source repositories, changelogs, specifications, peer-reviewed papers. Flag speculation, marketing language and unconfirmed reports; keep the URL and date for every important fact. When sources disagree, report both and explain which is more credible.

## 7. Synthesize, then verify citations

Answer first; organize by sub-question; cite inline for every non-obvious claim; close with a confidence-and-gaps section naming thin coverage and unresolved conflicts. Before delivering, run a citation pass: cite only URLs that appeared verbatim in your tool results or that you fetched yourself, never construct or guess a URL, and copy each one character for character from the tool output rather than recalling a "canonical" form An answer that used a tool must contain at least one markdown link to a returned URL — for tables, link inside the cell or list sources underneath; an unlinked answer cannot be verified; replace blog posts and aggregators with the primary source behind them; and name any claim that has no grounded source. When it helps, delegate this pass to one worker dedicated to citation checking.

## 8. Budgets

Per worker: about 10 search/tool calls, hard stop at 20 calls or roughly 100 sources. Global: stop gathering once the sub-questions are covered. Do not keep searching for diminishing returns.
`;

/**
 * Register the skill through the Host's runtime skill registry.
 * @param {object} skills - the `ctx.skills` service.
 * @returns {(() => void) | undefined} the registry's disposer.
 */
export function registerResearchSkill(skills) {
  if (typeof skills?.register !== "function") return undefined;
  return skills.register({
    name: RESEARCH_SKILL_NAME,
    source: "runtime",
    description: RESEARCH_SKILL_DESCRIPTION,
    whenToUse: RESEARCH_SKILL_WHEN_TO_USE,
    content: DEEP_RESEARCH_SKILL,
  });
}
