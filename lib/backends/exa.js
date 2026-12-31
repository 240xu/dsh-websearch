// exa.js — Exa search backend (streamable-http MCP, keyless by default).
// Exa's MCP server is at https://mcp.exa.ai/mcp. It exposes:
//   - web_search_exa   { query, numResults }  -> searching
//   - web_fetch_exa    { urls, maxCharacters } -> page content (not used here)
// Responses come back as text/event-stream where the JSON envelope holds
// result.content[0].text as human-readable blocks of "Title:/URL:/Published:
// .../Highlights: .../  ..." separated by "\n\n---\n\n"; we split into source objects.
// Exa is keyless, but the anonymous tier is rate limited per client IP. An Exa
// API key raises the ceiling and is accepted as `x-api-key` (the highest-priority
// form upstream documents) or `?exaApiKey=`; the header keeps it out of URLs.

import { mcpCall, mcpText } from "../util/mcp-client.js";
import { WebError } from "@deepseek-ai/dsh-web";
import { describeError } from "../util/describe-error.js";
import { RATE_LIMIT_CODE } from "../util/web-error.js";

export const EXA_ENDPOINT = "https://mcp.exa.ai/mcp";
const EXA_TOOL = "web_search_exa";

/**
 * Exa reports its anonymous-tier limit as an HTTP 200 body carrying
 * `result._meta["ai.exa/rateLimited"] = true` plus `isError: true`. The prose
 * message is the fallback signal only: it changes wording between releases.
 *
 * @param {unknown} result - `tools/call` result envelope.
 * @returns {boolean} true when the server flagged the free-tier limit.
 */
export function exaRateLimited(result) {
  const meta = result?._meta;
  if (meta === null || typeof meta !== "object") return false;
  return meta["ai.exa/rateLimited"] === true;
}

export const exaBackend = {
  id: "exa",
  requiresCredential: false,

  available() {
    return true; // keyless endpoint
  },

  async search(request, signal, options, hooks = {}) {
    const backendOpts = options ?? {};
    const baseURL = backendOpts.baseURL ?? EXA_ENDPOINT;
    const apiKey = await backendOpts.resolveApiKey?.();
    const headers = typeof apiKey === "string" && apiKey.length > 0 ? { "x-api-key": apiKey } : {};
    const args = {
      query: request.query,
      numResults: Math.max(1, Math.min(Number(request.maxResults) || 10, 100)),
      ...(request.searchPlan?.objective ? { objective: String(request.searchPlan.objective).slice(0, 400) } : {}),
    };
    // The credential never lands in recorded request metadata.
    hooks.recordRequest?.({
      endpoint: baseURL,
      toolName: EXA_TOOL,
      body: args,
      headers: {},
    });

    let result;
    try {
      // The public Exa MCP endpoint is stateless; the official provider sends
      // a single tools/call with no initialize round-trip.
      result = await mcpCall(baseURL, EXA_TOOL, args, headers, signal, { skipInitialize: true });
    } catch (err) {
      if (err instanceof WebError) throw err;
      throw new WebError(
        `exa search failed: ${describeError(err)}`,
        "WEB_PROVIDER_ERROR",
        { cause: err },
      );
    }

    if (exaRateLimited(result)) {
      // Structured flag first: the label must not claim an HTTP 429 that never
      // happened, and the breaker may cool this backend like any other limit.
      const keyHint = backendOpts.apiKeyEnv
        ? `or configure ${backendOpts.apiKeyEnv}`
        : "or configure an Exa API key";
      const message = `Exa free-tier rate limit (wait for the window to reset, ${keyHint})`;
      hooks.recordOutcome?.({ status: "error", message });
      // HarnessError only consumes `cause`; attach the routable flag afterwards.
      const err = new WebError(message, RATE_LIMIT_CODE);
      err.rateLimited = true;
      throw err;
    }

    if (result?.isError === true) {
      const message = mcpText(result) || "unknown";
      hooks.recordOutcome?.({ status: "error", message });
      throw new WebError(`exa returned an MCP error: ${message}`, "WEB_PROVIDER_ERROR");
    }

    const sources = parseExaResult(result, Math.max(1, Math.min(Number(request.maxResults) || 10, 100)));
    hooks.recordOutcome?.({ status: "ok", count: sources.length });

    return { sources, content: undefined, truncated: false };
  },
};

export function parseExaResult(result, maxResults) {
  const text = mcpText(result, "\n\n---\n\n");
  if (typeof text !== "string" || text.length === 0) return [];
  const blocks = text.replace(/\r\n/g, "\n").split("\n\n---\n\n");
  const sources = [];
  for (const block of blocks) {
    const url = matchField(block, /^URL:[ \t]*(.+)$/m);
    if (!url) continue;
    const source = { url: url.trim() };
    const title = matchField(block, /^Title:[ \t]*(.+)$/m);
    if (title) source.title = title.trim();
    const published = matchField(block, /^Published:[ \t]*(.+)$/m);
    if (published) source.publishedAt = published.trim();
    const snippet = firstPassage(block, "Highlights", title) ?? firstPassage(block, "Text", title);
    if (snippet) source.snippet = snippet.slice(0, 800);
    sources.push(source);
    if (sources.length >= maxResults) break;
  }
  return sources;
}

function matchField(block, re) {
  const m = re.exec(block);
  return m ? m[1].trim() : undefined;
}

/** Keep one passage from this field only, even when a later list looks useful. */
function firstPassage(block, field, title) {
  const start = new RegExp(`^${field}:`, "m").exec(block);
  if (!start) return undefined;
  const lines = [];
  for (const raw of block.slice(start.index + start[0].length).split("\n")) {
    if (/^(?:Title|URL|Author|Published|Text|Highlights):/.test(raw)) break;
    const line = raw.trim();
    const bullet = /^(?:[-*+•]|\d+[.)])(?:\s+|$)/.exec(line);
    const value = line.slice(bullet?.[0].length ?? 0).trim();
    const skip = !value || value.replace(/\*\*/g, "") === title || /^#{1,6}\s/.test(value)
      || /^(?:home|menu|首页|目录)\s*[|›»>]/i.test(value)
      || !value.replace(/\[[^\[\]\n]*\]\([^()]*\)/g, "").replace(/[|›»\s]/g, "");
    if (lines.length && (skip || bullet)) break;
    if (skip) continue;
    if (bullet) return value;
    lines.push(value);
  }
  return lines.length ? lines.join("\n") : undefined;
}

export default exaBackend;
