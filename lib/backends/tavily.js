/**
 * Tavily Search backend for dsh-websearch.
 * REST API: https://api.tavily.com/search
 * Auth: Bearer token or api_key in body
 * Free tier: 1,000 requests/month
 */

import { WebError } from "@deepseek-ai/dsh-web";
import { webErrorFromResponse } from "../util/web-error.js";
import { throwIfSearchAborted, searchAborted, isAbortError } from "../util/abort.js";
import { applyTavilyFilters, normalizeFilters } from "../util/filters.js";
import { egressFetch } from "../util/egress-fetch.js";
import { describeError } from "../util/describe-error.js";

export const TAVILY_ENDPOINT = "https://api.tavily.com/search";

/** @type {import("../provider.js").Backend} */
export const tavilyBackend = {
  id: "tavily",
  requiresCredential: true,

  available(options) {
    return typeof options?.resolveApiKey === "function";
  },

  async search(request, signal, options, hooks) {
    throwIfSearchAborted(signal);
    const backendOpts = options ?? {};

    const apiKey = await backendOpts.resolveApiKey?.();
    if (!apiKey) {
      throw new WebError("Tavily: API key not configured", "WEB_PROVIDER_CREDENTIAL_MISSING");
    }

    const baseURL = backendOpts.baseURL ?? TAVILY_ENDPOINT;
    const maxResults = Math.min(request.maxResults ?? 8, 20);
    // deepCoverage (provider sets request.deepCoverage) upgrades the depth:
    // advanced = highest relevance, multiple snippets per URL (2 API credits).
    // An explicit operator setting keeps precedence unless it was left basic.
    const searchDepth = request.deepCoverage === true && backendOpts.searchDepth !== "advanced"
      ? "advanced"
      : (backendOpts.searchDepth ?? "basic");

    const body = {
      query: request.query,
      max_results: maxResults,
      search_depth: searchDepth,
      include_answer: true,
      include_raw_content: false,
      // Without this Tavily omits `published_date` entirely (it is opt-in beta).
      include_published_date: true,
    };
    applyTavilyFilters(body, normalizeFilters(request.filters));

    hooks?.recordRequest?.({
      endpoint: baseURL,
      toolName: "tavily_search",
      body,
    });

    let response;
    try {
      response = await egressFetch(baseURL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Accept": "application/json",
          "User-Agent": "dsh-websearch/2.3",
        },
        body: JSON.stringify(body),
        redirect: "error",

        signal,
      });
    } catch (error) {
      if (signal?.aborted === true || isAbortError(error)) throw searchAborted(signal, error);
      throw new WebError(`Tavily request failed: ${describeError(error)}`, "WEB_PROVIDER_ERROR", { cause: error });
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "").then((tx) => tx.slice(0, 300));
      hooks?.recordOutcome?.({ status: "error", message: `HTTP ${response.status}: ${text}` });
      throw webErrorFromResponse(response, text, "Tavily");
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      throw new WebError("Tavily: invalid JSON response", "WEB_PROVIDER_ERROR", { cause: error });
    }

    const parsed = parseTavilyResult(data, request.maxResults ?? 8);
    const sources = parsed.sources;
    hooks?.recordOutcome?.({ status: "success", count: sources.length });
    return { sources, ...(parsed.content ? { content: parsed.content } : {}) };
  },
};

/**
 * Tavily returns `published_date` as an RFC 1123 string ("Tue, 11 Mar 2025
 * 17:00:00 GMT"); the seam declares ISO-8601, so normalize it and drop
 * unparseable values rather than passing vendor formatting through.
 *
 * @param {object} item - one entry of `results`.
 * @returns {string|undefined} ISO-8601 timestamp.
 */
function tavilyPublishedAt(item) {
  const raw = item?.published_date ?? item?.publishedAt;
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

/**
 * Parse Tavily API response.
 * @param {object} data
 * @param {number} maxResults
 */
export function parseTavilyResult(data, maxResults) {
  // Per the seam contract, a provider-generated answer belongs in result.content,
  // NOT as a fake source entry (sources must be citeable URLs).
  const answer = data?.answer && typeof data.answer === "string" && data.answer.length > 0
    ? data.answer.slice(0, 2000)
    : undefined;
  const sources = [];

  const results = data?.results ?? [];
  for (const item of results) {
    if (sources.length >= maxResults) break;
    if (!item?.url) continue;
    sources.push({
      url: item.url,
      ...(item.title ? { title: String(item.title).slice(0, 300) } : {}),
      ...(item.content ? { snippet: String(item.content).slice(0, 500) } : {}),
      ...(tavilyPublishedAt(item) !== undefined ? { publishedAt: tavilyPublishedAt(item) } : {}),
    });
  }
  return { sources, ...(answer ? { content: answer } : {}) };
}
