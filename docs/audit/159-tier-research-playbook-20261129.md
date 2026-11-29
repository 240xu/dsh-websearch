# 159 — the slider as a gear: tier-driven research playbook (2.19.0)

Baseline 2.18.0 (`0d62f9a`, 322 tests). Final **324/324**.

## Design intent

`intervention` is a gear, not a results-only knob. The lowest stop is
`official` (the plugin adds nothing beyond the provider contract); the middle
and top stops must escalate **both** what the provider does to results and what
the model is told to do while searching. 2.18.0 had the guidance as one
off-by-default text for every tier, which left the gear half-implemented.

Mapping after this change (`researchGuidance` defaults on and follows the tier;
an explicit `false` silences every tier):

| Tier | Provider result work | Model guidance |
|---|---|---|
| `official` | none (raw queries, no header/telemetry, host result bound) | none |
| `balanced` | query denoise, citation header, telemetry | standard research loop |
| `thorough` | + relevance rerank, 1.5× per-backend fetch, SearXNG page 2 | deep research playbook |

## Authoritative sources used for the texts

- Anthropic research **lead/subagent prompts** — query types (straightforward,
  depth-first, breadth-first), subagent counts (1 / 2–3 / 3–5 / 5–10, max 20),
  per-subagent research budget (simple <5 calls, medium ~5, hard ~10, multi-part
  up to 15, absolute max 20 calls / ~100 sources), short broad queries (<5
  words), parallel tool calls, no repeated identical queries, source-quality
  review (aggregators vs primary, speculation, unconfirmed reports).
  `https://github.com/anthropics/claude-cookbooks/blob/main/patterns/agents/prompts`
- Anthropic **deep researcher skill** — decompose into 3–5 sub-questions,
  targeted searches, read sources in full, synthesize by sub-question with
  inline citations, verify every citation against the primary source, close
  with confidence-and-gaps.
  `https://github.com/anthropics/skills/blob/main/skills/claude-api/shared/managed-agents-quickstarts/deep-researcher.md`
- Anthropic **web search tool docs** — `max_uses` semantics: 1–3 searches for
  single-fact queries, 10+ for comparative/multi-entity research, multiple
  rounds allowed.
  `https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool`
- **Exa MCP** (`web_search_exa`, `web_fetch_exa`, optional `agent_run`,
  `web_search_advanced_exa`) and its shipped search skill;
  **Firecrawl MCP** (`firecrawl_search`, `firecrawl_deep_research`,
  `firecrawl_extract`, crawler). These ground the instruction to use domain MCP
  tools (search, multi-URL fetch, crawler, extraction) alongside `web_search`.
  `https://github.com/exa-labs/exa-mcp-server` ·
  `https://docs.firecrawl.dev/mcp-server/tools`
- Host MCP surface used in the deep text: `mcp__<server>__*` tools plus
  `list_mcp_resources` / `read_mcp_resource`.

Local design lineage re-read: audit 125 (tier alignment with the official
provider contract), 147 (slider interaction design), 148/149 (implementation
and thorough-forced rerank).

## Implementation

- `lib/research-guidance.js`: two texts. `STANDARD_GUIDANCE_TEXT` (balanced:
  1–3 queries single fact, ≤10 queries comparison, ≤2 follow-up rounds, <6-word
  queries, no repeats, primary sources, `web_fetch` full text, cite URLs).
  `DEEP_GUIDANCE_TEXT` (thorough: classify request, 3–5 sub-questions,
  `subagent`/`subagent_fork` when available in one message, ≤10 subagents,
  ~10 calls/worker with 20 hard limit, full-text primary sources, domain MCP
  tools/resources alongside web_search, synthesize by sub-question, citation
  verification, confidence-and-gaps).
- `guidanceText(enabled, tier)` returns "" for `official` and for an explicit
  off. `createResearchGuidanceSection` now reads both setting and tier live.
- `lib/index.js`: `researchGuidance` default `true` (follows the gear), read
  through `current()` so a saved change applies at the next assembly;
  `resolveOptions` treats an omitted value as on and stays out of
  `cacheKeyFields`.
- `lib/client.js`: slider copy names the guidance each stop carries; the
  guidance select defaults to on and explains the three stops.
- Tests: tier→text mapping, standard-text content, deep-text content
  (subquestions / subagent / MCP / citations), live tier+setting switching,
  default-on and cache-key exclusion.

## Verification

- 324/324 tests, 10 consecutive runs; health 1/1; patch refresh 38/38 files
  byte-identical; loader composition unchanged.
- Live host effect still awaits the `dsh web` restart recorded in audit 157
  (running process predates 2.17.0).
