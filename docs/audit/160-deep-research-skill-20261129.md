# 160 — deep research as an on-demand skill (2.20.0)

Baseline 2.19.0 (`5150833`, 324 tests). Final **329/329**.

## Research pass

The 2.19.0 playbook was one always-on paragraph. A second pass over the
authoritative material showed that the strongest rules are too long for every
request, while the Host's skill registry is exactly the on-demand channel:
keep a short prompt pointer, ship the full playbook as a skill.

Sources consulted in this round:

| Source | Rules taken |
|---|---|
| Anthropic, *How we built our multi-agent research system* ([link](https://www.anthropic.com/research/multi-agent-research-system)) | Orchestrator/worker split; effort scaling: **1 agent / 3–10 calls** for a fact, **2–4 subagents / 10–15 calls each** for direct comparisons, **>10 subagents** for complex research (cap total, prefer fewer); every brief needs objective, output format, tools/sources, boundaries; explicit tool heuristics (inspect tools first, prefer specialized over generic); a **CitationAgent** pass after synthesis; early failure modes: spawning 50 subagents for simple queries, endless searching for nonexistent sources |
| Anthropic research lead/subagent prompts ([link](https://github.com/anthropics/claude-cookbooks/blob/main/patterns/agents/prompts)) | Query-type triage (straightforward / depth-first / breadth-first); short broad queries, broaden when sparse, never repeat identical queries; per-worker budgets (simple <5, medium ~5, hard ~10, multi-part ≤15, hard cap 20 calls / ~100 sources); source-quality review |
| Anthropic deep-researcher skill ([link](https://github.com/anthropics/skills/blob/main/skills/claude-api/shared/managed-agents-quickstarts/deep-researcher.md)) | 3–5 sub-questions; read sources in full; synthesize by sub-question; citation verification replacing aggregators with primary sources; confidence-and-gaps close |
| Anthropic web search docs ([link](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)) | `max_uses` scale: 1–3 searches for single facts, 10+ for comparisons/multi-entity |
| Mature MCP search surfaces: Tavily (`tavily_search`, `tavily_extract`, `tavily_crawl`, `tavily_map`, `tavily_research`), Perplexity (`perplexity_search`, `perplexity_context`, `perplexity_ask`, `perplexity_research`, `perplexity_reason`), Exa (`web_search_exa`, `web_fetch_exa`, `web_search_advanced_exa`, `agent_run`), Firecrawl (`firecrawl_search`, `firecrawl_deep_research`, `firecrawl_extract`), Jina reader | Tool routing: specialized MCP tools (site crawl, multi-URL extract, deep research) before generic search; MCP resources for internal docs |

## Implementation

- `lib/research-skill.js`: skill name `websearch-deep-research`, routing
  description and `whenToUse`, plus the body: effort scaling, plan-keeping, the
  subagent brief template, tool routing (including DSH specifics: `web_search`
  batches 1–10 queries, `web_fetch` for full text, `mcp__<server>__*`,
  `list_mcp_resources`/`read_mcp_resource`), query tactics, evidence
  discipline, citation pass, budgets, confidence/gaps.
- The plugin registers the skill through the Host's runtime skill API in
  `ctx.inject(["skills"], …)`, so it appears in the catalog (model- and
  user-invocable) and is loaded only when `skill` is called. A Host without a
  skill registry still loads the plugin.
- `lib/research-guidance.js`: the always-on section is now short. `balanced`
  keeps the single-fact loop and points comparisons/multi-part questions at
  the skill; `thorough` points at the skill and keeps a minimal fallback
  (3–5 sub-questions, parallel briefs, citation check) so the gear still works
  if the skill cannot be loaded. `official` remains silent.
- Settings copy explains the skill pointer; README documents the catalog
  entry and the effort-scaling rules.
- Tests: skill metadata/registration, body rules (effort scaling, briefs,
  MCP routing, budgets), registration through `ctx.skills`, loadability on a
  Host without the registry, and the shorter guidance texts.

## Verification

- 329/329 tests, 10 consecutive runs; health 1/1; patch refresh 38/38 files
  byte-identical; loader composition unchanged.
- Live host effect still awaits the `dsh web` restart recorded in audit 157.
