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
  "Research strategy: for a single fact run one web_search with 1–3 focused queries and at most two follow-up "
  + "rounds; for a comparison or multi-part question, load the websearch-deep-research skill with the skill tool "
  + "and follow it. Start with a short, broad query (2-5 words), look at what comes back, then narrow with "
  + "names, versions or site: filters; a long over-specific query on the first attempt usually returns "
  + "nothing. Prefer primary sources, read the most promising results in "
  + "full with web_fetch before relying on a snippet. Cite the URL for every fact you take from a result, and cite "
  + "only URLs that appeared in your tool results; never construct, guess, or invent a URL. If your answer used a "
  + "tool it must contain at least one markdown link to a returned URL: put the link next to the claim, and for a "
  + "table either link inside the cell or list the sources under it. Copy each URL character for character from the "
  + "tool output — never rebuild one from memory, and never swap in a \"canonical\" or \"older\" form of a URL you "
  + "did not receive. When an item has no URL in your results, say \"source not retrieved\" for that item instead of "
  + "attaching a plausible link.";

/**
 * `thorough` tier: the gear that actually makes the agent behave like a
 * research lead. Condensed from Anthropic's lead + subagent research prompts,
 * its deep-researcher skill, and mature MCP search servers.
 */
export const DEEP_GUIDANCE_TEXT =
  "Deep research: load the websearch-deep-research skill before starting; it carries the effort-scaling rules "
  + "(1 worker for a fact, 2–4 for a direct comparison, 5–10 for complex work, never more than 20), the subagent "
  + "brief template, tool routing (specialized MCP tools and resources before generic search), search tactics, "
  + "the citation pass, and the confidence-and-gaps report. If the skill cannot be loaded, decompose into 3–5 "
  + "sub-questions, delegate independent ones in parallel with complete briefs, and verify every citation against "
  + "the primary source. Cite only URLs that appeared in tool results; never guess a URL. An answer that used a "
  + "tool must carry at least one markdown link to a returned URL, including under tables — an unlinked answer "
  + "cannot be checked. Copy URLs character for character from the tool output; a plausible-looking URL you did not "
  + "receive counts as invented, and a list item without a source should say so rather than borrow one.";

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
