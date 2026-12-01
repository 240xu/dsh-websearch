/**
 * Mojeek backend for dsh-websearch.
 * REST API: https://api.mojeek.com/search (GET)
 * Auth: `api_key` query parameter — Mojeek documents no Authorization header, so
 *       the key necessarily travels in the URL. `recordRequest` therefore records
 *       the endpoint without its query string.
 * Docs: https://www.mojeek.com/support/api/search/request_parameters.html
 * Free tier: 1,000 requests/day
 */

import { WebError } from "@deepseek-ai/dsh-web";
import { webErrorFromResponse } from "../util/web-error.js";
import { throwIfSearchAborted, searchAborted, isAbortError } from "../util/abort.js";
import { egressFetch } from "../util/egress-fetch.js";
import { describeError } from "../util/describe-error.js";

export const MOJEEK_ENDPOINT = "https://api.mojeek.com/search";

/** @type {import("../provider.js").Backend} */
export const mojeekBackend = {
  id: "mojeek",
  requiresCredential: true,

  available(options) {
    return typeof options?.resolveApiKey === "function";
  },

  async search(request, signal, options, hooks) {
    throwIfSearchAborted(signal);
    const backendOpts = options ?? {};

    const apiKey = await backendOpts.resolveApiKey?.();
    if (!apiKey) {
      throw new WebError("Mojeek: API key not configured", "WEB_PROVIDER_CREDENTIAL_MISSING");
    }

    const baseURL = backendOpts.baseURL ?? MOJEEK_ENDPOINT;
    const count = Math.max(1, Math.min(request.maxResults ?? 8, 20));

    const url = new URL(baseURL);
    url.searchParams.set("q", request.query);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("t", String(count));
    url.searchParams.set("fmt", "json");
    // Without date=1 Mojeek omits `date`/`pdate` entirely; the seam's
    // publishedAt would then silently never be populated.
    url.searchParams.set("date", "1");
    const since = mojeekSince(request.filters?.recency);
    if (since !== undefined) url.searchParams.set("since", since);
    if (typeof request.filters?.lang === "string" && request.filters.lang !== "") {
      url.searchParams.set("lb", request.filters.lang.toUpperCase());
    }

    const headers = {
      "Accept": "application/json",
      "User-Agent": "dsh-websearch/2.3",
    };

    // The URL carries the credential: record only the endpoint, never the query.
    hooks?.recordRequest?.({
      endpoint: baseURL,
      toolName: "mojeek_search",
      body: { q: request.query, t: count },
    });

    let response;
    try {
      response = await egressFetch(url, {
        method: "GET",
        headers,
        redirect: "error",

        signal,
      });
    } catch (error) {
      if (signal?.aborted === true || isAbortError(error)) throw searchAborted(signal, error);
      throw new WebError("Mojeek request failed: " + describeError(error), "WEB_PROVIDER_ERROR", { cause: error });
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "").then((tx) => tx.slice(0, 300));
      hooks?.recordOutcome?.({ status: "error", message: "HTTP " + response.status + ": " + text });
      throw webErrorFromResponse(response, text, "Mojeek");
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      throw new WebError("Mojeek: invalid JSON response", "WEB_PROVIDER_ERROR", { cause: error });
    }

    if (data?.response?.status !== undefined && data.response.status !== "OK") {
      // A 200 body can still be a failure ("Access Denied: invalid key/password").
      throw new WebError("Mojeek API error: " + String(data.response.status).slice(0, 140), "WEB_PROVIDER_ERROR");
    }
    const sources = parseMojeekResult(data, request.maxResults ?? 8);
    hooks?.recordOutcome?.({ status: "success", count: sources.length });
    return { sources };
  },
};

/**
 * Parse Mojeek API response.
 * @param {object} data
 * @param {number} maxResults
 */
export function parseMojeekResult(data, maxResults) {
  const sources = [];
  const results = data?.response?.results ?? [];

  for (const item of results) {
    if (sources.length >= maxResults) break;
    if (!item?.url) continue;
    const publishedAt = mojeekPublishedAt(item);
    sources.push({
      url: item.url,
      ...(item.title ? { title: String(item.title).slice(0, 300) } : {}),
      ...(item.desc ? { snippet: String(item.desc).slice(0, 500) } : {}),
      ...(publishedAt !== undefined ? { publishedAt } : {}),
    });
  }

  return sources;
}

/** Mojeek returns the published date as a unix timestamp (`pdate`) and a
 * human-readable `date`; the seam wants ISO-8601, so convert rather than pass
 * either spelling through. */
function mojeekPublishedAt(item) {
  if (typeof item.pdate === "number" && Number.isFinite(item.pdate) && item.pdate > 0) {
    return new Date(item.pdate * 1000).toISOString();
  }
  if (typeof item.date === "string" && item.date !== "") {
    const parsed = new Date(item.date);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return undefined;
}

/** Mojeek's `since` accepts day|month|year|YYYYMMDD; a week is expressed as a date. */
function mojeekSince(recency) {
  if (recency === "day") return "day";
  if (recency === "month") return "month";
  if (recency === "year") return "year";
  if (recency === "week") {
    const from = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    return from.toISOString().slice(0, 10).replace(/-/g, "");
  }
  return undefined;
}
