// custom/fetch.js — an MCP server's fetch tool as a web_fetch extraction source.
//
// The search side and the fetch side of this plugin are independent providers,
// and a server that only searches must stay usable. So a server participates in
// fetch only when its declaration names a `fetchTool`; no field, no
// participation. That keeps "search-only" servers first class instead of making
// them fail a capability check.
//
// Two real shapes motivate the adapter:
//   exa        web_fetch_exa      args { urls: [url] }        -> markdown text
//   firecrawl  firecrawl_scrape   args { url, objective }     -> JSON {markdown}
// Hence: the URL argument name and whether it takes an array are configurable,
// and the text is taken from a configured path or the conventional keys.
//
// The target URL leaves this machine whenever an MCP fetcher runs, exactly as
// the Jina reader does. Intranet, loopback and single-label hosts are therefore
// never handed to an MCP server: the raw fetcher reaches them, and a third party
// must not learn they exist. The rule lives in util/public-host so the fetch
// provider can enforce it too, whichever fetchers it is given.

import { mcpCall, mcpText } from "../util/mcp-client.js";
import { readField } from "./mcp.js";
import { isPublicFetchTarget } from "../util/public-host.js";

/** Payload keys that conventionally hold extracted document text. */
const TEXT_KEYS = ["markdown", "content", "text", "body", "html"];

/**
 * Read extracted text out of one MCP tool result.
 *
 * `fetchTextPath` wins when configured. Without it, an object payload is read
 * through the conventional keys and anything else is taken as text, because the
 * two known servers disagree: one answers markdown, the other JSON.
 *
 * @param {unknown} result - raw MCP tool result.
 * @param {string} [fetchTextPath] - dotted path to the text.
 * @returns {string} extracted text, empty when nothing usable was returned.
 */
export function extractFetchText(result, fetchTextPath) {
  const structured = result?.structuredContent;
  const raw = mcpText(result);
  const candidates = [];
  if (structured !== undefined) candidates.push(structured);
  if (typeof raw === "string" && raw.trim() !== "") {
    try {
      candidates.push(JSON.parse(raw));
    } catch {
      candidates.push(raw);
    }
  }
  for (const payload of candidates) {
    if (typeof payload === "string") {
      if (fetchTextPath === undefined || fetchTextPath === "") return payload;
      continue;
    }
    if (payload === null || typeof payload !== "object") continue;
    if (typeof fetchTextPath === "string" && fetchTextPath !== "") {
      const picked = readField(payload, fetchTextPath);
      if (typeof picked === "string" && picked.trim() !== "") return picked;
      continue;
    }
    for (const key of TEXT_KEYS) {
      const value = readField(payload, key);
      if (typeof value === "string" && value.trim() !== "") return value;
    }
  }
  return "";
}

/**
 * Build the fetch arguments for one declaration.
 * @param {object} def - normalized custom backend carrying the `fetch*` fields.
 * @param {string} url - target URL (already validated).
 * @returns {object}
 */
export function fetchArgumentsFor(def, url) {
  const args = { ...(def.fetchArgs ?? {}) };
  args[def.fetchUrlArg ?? "url"] = def.fetchUrlArray === true ? [url] : url;
  return args;
}

/**
 * Build one fetcher per declaration that opted into fetch.
 *
 * @param {object[]} defs - normalized custom backends.
 * @param {{
 *   resolveApiKey?: (def: object) => Promise<string|undefined>,
 *   callTool?: typeof mcpCall,
 *   checkEndpoint?: (endpoint: string) => Promise<string|undefined>,
 *   signal?: AbortSignal,
 * }} [deps]
 * @returns {Array<{ label: string, fetchText: (url: string, signal?: AbortSignal) => Promise<string> }>}
 */
export function buildMcpFetchers(defs, deps = {}) {
  const callTool = deps.callTool ?? mcpCall;
  const fetchers = [];
  for (const def of defs ?? []) {
    const tool = typeof def?.fetchTool === "string" ? def.fetchTool : "";
    if (tool === "") continue;
    if (def.fetchEnabled === false) continue;
    const label = def.label ?? def.id;
    fetchers.push({
      id: `custom:${def.id}`,
      label,
      // Named in the extraction header so the model knows the text came from
      // this declaration's MCP tool rather than from this machine's raw fetch.
      provenance: `MCP tool "${label}"`,
      async fetchText(url, signal) {
        let parsed;
        try {
          parsed = new URL(url);
        } catch {
          return "";
        }
        // A private destination never reaches a third party.
        if (!isPublicFetchTarget(parsed)) return "";
        if (typeof deps.checkEndpoint === "function") {
          const endpointReason = await deps.checkEndpoint(def.endpoint);
          if (endpointReason !== undefined) return "";
        }
        const apiKey = typeof deps.resolveApiKey === "function" ? await deps.resolveApiKey(def) : undefined;
        if (def.authRef !== "" && (apiKey === undefined || apiKey === "")) return "";
        const headers = {
          ...(def.headers ?? {}),
          ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}),
        };
        let result;
        try {
          result = await callTool(def.endpoint, tool, fetchArgumentsFor(def, url), headers, signal, {
            skipInitialize: def.stateless === true,
            deadlineMs: def.timeoutMs,
          });
        } catch (error) {
          // A cancelled or timed-out fetch is the caller's decision to stop,
          // not a server that failed: it must end the whole extraction.
          if (signal?.aborted === true) throw error;
          // A failed extraction is not a failed fetch: the raw body is still a
          // valid result, so the caller decides whether to keep it.
          return "";
        }
        if (result?.isError === true) return "";
        return extractFetchText(result, def.fetchTextPath);
      },
    });
  }
  return fetchers;
}
