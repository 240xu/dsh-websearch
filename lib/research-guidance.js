// research-guidance.js — the optional model-facing research playbook.
//
// A provider cannot change how the model searches: `web_search` reaches
// `ctx.web` only after the model already wrote the queries. The only lever at
// this layer is prompt text, so this module contributes one system-prompt
// section through the Host's own `ctx.systemPrompt` API (the same mechanism
// `dsh-tool-web` uses for its search guidance). It stays silent unless the
// `researchGuidance` setting is enabled.

/** System-prompt section name; one plugin owns one name. */
export const RESEARCH_GUIDANCE_SECTION = "websearch:research";

/**
 * The playbook text. It must stay short: this section is assembled into every
 * request while enabled, and repeating the Host's trust/citation guidance would
 * spend context on rules the model already has.
 */
export const RESEARCH_GUIDANCE_TEXT =
  "Research strategy: when a request needs current information, decompose broad questions into 2–4 specific "
  + "sub-queries and send them together in one web_search call; the tool merges their results. Run at most two "
  + "follow-up rounds on gaps, and never repeat a query whose results you already have. For independent "
  + "sub-topics (comparisons, multiple entities, literature scans), start subagent or subagent_fork delegations "
  + "in the same assistant message, each with a self-contained brief, then collect their answers before reporting.";

/**
 * Build the section contribution.
 * @param {() => boolean} enabled - reads the live setting at assembly time, so
 *   toggling it takes effect without remounting the plugin.
 * @param {(name: string) => number} sectionOrder - the Host's order resolver.
 * @returns {{name: string, order: number, text: () => string}}
 */
export function createResearchGuidanceSection(enabled, sectionOrder) {
  return {
    name: RESEARCH_GUIDANCE_SECTION,
    order: sectionOrder("TOOL_WEB_SEARCH") + 50,
    text: () => (enabled() === true ? RESEARCH_GUIDANCE_TEXT : ""),
  };
}
