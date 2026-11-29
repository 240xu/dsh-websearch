// research-guidance.js — the tier-driven model-facing research playbook.
//
// A provider cannot change how the model searches: `web_search` reaches
// `ctx.web` only after the model already wrote the queries. The only lever at
// this layer is prompt text, so this module contributes one system-prompt
// section through the Host's own `ctx.systemPrompt` API (the same mechanism
// `dsh-tool-web` uses for its search guidance).
//
// The text follows the intervention tier, which is the product's gear:
// `official` stays silent (the lowest stop does nothing beyond the provider
// contract), `balanced` gets short search strategy, `thorough` gets a deep
// research playbook. The playbook's rules are distilled from:
//   - Anthropic research lead/subagent prompts (query types, subagent counts,
//     per-worker tool budgets, source-quality review)
//     https://github.com/anthropics/claude-cookbooks/blob/main/patterns/agents/prompts
//   - Anthropic "deep researcher" skill (3–5 sub-questions, read sources in
//     full, citation check, confidence-and-gaps)
//     https://github.com/anthropics/skills/blob/main/skills/claude-api/shared/managed-agents-quickstarts/deep-researcher.md
//   - Anthropic web search tool docs (`max_uses`: 1–3 single-fact, 10+
//     comparative/multi-entity)
//     https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool
//   - Exa / Firecrawl MCP tool surfaces (search, multi-URL fetch, crawler,
//     deep research) and their skills
//     https://github.com/exa-labs/exa-mcp-server  https://docs.firecrawl.dev/mcp-server/tools

/** System-prompt section name; one plugin owns one name. */
export const RESEARCH_GUIDANCE_SECTION = "websearch:research";

/**
 * `balanced` tier: the ordinary research loop for a single agent. Kept short
 * because it is assembled into every request while enabled.
 */
export const STANDARD_GUIDANCE_TEXT =
  "Research strategy: for a factual question run one web_search with 1–3 focused queries; for a comparison or "
  + "multi-entity question send up to 10 queries in one call (the tool merges them), then run at most two "
  + "follow-up rounds on gaps. Keep queries short and specific (under six words), and never repeat a query whose "
  + "results you already have. Prefer primary sources; use web_fetch to read the most promising results in full "
  + "before relying on a snippet. Cite the URL for every fact you take from a result.";

/**
 * `thorough` tier: the gear that actually makes the agent behave like a
 * research lead. Condensed from Anthropic's lead + subagent research prompts,
 * its deep-researcher skill, and mature MCP search servers.
 */
export const DEEP_GUIDANCE_TEXT =
  "Deep research strategy: classify the request first — straightforward (answer directly with 1–3 searches), "
  + "depth-first (one topic needing several perspectives), or breadth-first (independent sub-questions). For "
  + "depth-first or breadth-first, decompose it into 3–5 sub-questions (or one per entity in a comparison), then "
  + "start subagent or subagent_fork delegations (when those tools are available) in one assistant message, one self-contained brief per "
  + "sub-question; keep the total at or below 10 and prefer fewer, broader subagents over many narrow ones. "
  + "Within each brief: run short broad queries (under six words), stay within about 10 web_search calls and 20 "
  + "at the absolute limit, fetch the strongest primary sources in full with web_fetch instead of trusting "
  + "snippets, and report concise findings with inline citations plus any conflicting evidence. When MCP tools or "
  + "resources are available for the domain (mcp__<server>__* search/crawler tools, or list_mcp_resources and "
  + "read_mcp_resource for documents), use them alongside web_search rather than replacing it. Finally, "
  + "synthesize by sub-question, verify every citation against the primary source (replacing blog posts and "
  + "aggregators), and close with a confidence-and-gaps note wherever sources disagreed or coverage was thin.";

/**
 * Pick the tier's text. `official` never gets a playbook: that stop means the
 * plugin adds nothing beyond the provider contract.
 * @param {boolean} enabled - live `researchGuidance` setting.
 * @param {"official"|"balanced"|"thorough"} tier - live `intervention` tier.
 * @returns {string} the section text, or "" to keep the section silent.
 */
export function guidanceText(enabled, tier) {
  if (enabled !== true || tier === "official") return "";
  if (tier === "thorough") return DEEP_GUIDANCE_TEXT;
  return STANDARD_GUIDANCE_TEXT;
}

/**
 * Build the section contribution.
 * @param {() => boolean} enabled - reads the live setting at assembly time.
 * @param {() => string} tier - reads the live intervention tier at assembly time.
 * @param {(name: string) => number} sectionOrder - the Host's order resolver.
 * @returns {{name: string, order: number, text: () => string}}
 */
export function createResearchGuidanceSection(enabled, tier, sectionOrder) {
  return {
    name: RESEARCH_GUIDANCE_SECTION,
    order: sectionOrder("TOOL_WEB_SEARCH") + 50,
    text: () => guidanceText(enabled(), tier()),
  };
}
