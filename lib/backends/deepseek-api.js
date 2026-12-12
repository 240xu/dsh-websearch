/**
 * DeepSeek Search API backend.
 *
 * `POST {base}/search` with `{ query, count }` — one direct request, no
 * auxiliary model turn, so it is cheap in latency and costs per call. This is
 * the endpoint behind the host's `deepseek-search-api` provider; the plugin
 * exposes it as an aggregatable backend so DeepSeek's own index can sit in the
 * same fan-out as everything else instead of being replaced by it.
 *
 * Response: `{ results: [{ url, title, snippet, summary?, date }] }` where
 * `date` may be null. `snippet` is the short display excerpt and `summary` the
 * longer model-facing one, so both are carried through: the web seam has a field
 * for each and inventing one from the other would make the seam lie.
 *
 * The service is documented at five requests per second per account, so calls
 * queue under a shared window rather than fail: a fan-out must not turn a rate
 * limit into a backend error.
 *
 * @module lib/backends/deepseek-api
 */

import { WebError } from "@deepseek-ai/dsh-web";
import { webErrorFromResponse } from "../util/web-error.js";
import { throwIfSearchAborted, searchAborted, isAbortError } from "../util/abort.js";
import { egressFetch } from "../util/egress-fetch.js";
import { describeError } from "../util/describe-error.js";
import { authorizeDeepSeek, deepseekCredentialMissing } from "../util/deepseek-auth.js";
import { isPublicFetchTarget } from "../util/public-host.js";
import { invalidBaseURL } from "../util/base-url.js";

/** Route appended to the configured Search API base. */
export const DEEPSEEK_API_SEARCH_PATH = "/search";
/** Route appended to the same base for page retrieval. */
export const DEEPSEEK_API_FETCH_PATH = "/fetch";

/** Service default and hard ceiling for `count`. */
const DEFAULT_COUNT = 10;
const MAX_COUNT = 50;

/** Account-wide request budget the service documents. */
const REQUESTS_PER_SECOND = 5;

/** Start times of recent requests, oldest first. */
const starts = [];

/**
 * Delay before a request fits the window.
 * @param {number[]} starts - request start times, oldest first.
 * @param {number} nowMs
 * @param {number} [limit] - requests allowed per window.
 * @param {number} [windowMs]
 * @returns {number} 0 when a slot is free, else milliseconds to wait.
 */
export function requestWindowDelayMs(starts, nowMs, limit = REQUESTS_PER_SECOND, windowMs = 1000) {
  const inWindow = starts.filter((started) => nowMs - started < windowMs);
  if (inWindow.length < limit) return 0;
  return Math.max(1, windowMs - (nowMs - inWindow[0]));
}

/**
 * Wait until one more request fits the per-second window.
 * @param {AbortSignal|undefined} signal
 * @returns {Promise<void>}
 */
async function takeRequestSlot(signal) {
  for (;;) {
    throwIfSearchAborted(signal);
    const now = Date.now();
    while (starts.length > 0 && now - starts[0] >= 1000) starts.shift();
    const waitMs = requestWindowDelayMs(starts, now);
    if (waitMs === 0) { starts.push(now); return; }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener?.("abort", onAbort);
        resolve();
      }, waitMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(searchAborted(signal));
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });
    });
  }
}

/**
 * The failure of a request whose credential the host withdrew mid-flight —
 * an account sign-out. It ends the request and is reported as the provider's
 * own credential failure, never as the caller's cancellation.
 * @param {string} subject - capability name used in the message.
 * @returns {WebError}
 */
function credentialWithdrawn(subject) {
  const error = new WebError(
    `${subject}: the DeepSeek credential was withdrawn while the request was in flight (the account signed out); sign in again, or store an API key`,
    "WEB_PROVIDER_CREDENTIAL_MISSING",
  );
  // The fetch-extraction helper normally skips a failing source; this one must
  // end the fetch instead, so it is marked for the helper to re-throw.
  error.credentialWithdrawn = true;
  return error;
}

/** @type {import("../provider.js").Backend} */
export const deepseekApiBackend = {
  id: "deepseekApi",
  requiresCredential: true,

  available(options) {
    // Whether a credential exists is answered per search: the account sign-in
    // lives in another service, so a local check would only see the key.
    return options !== undefined && options !== null;
  },

  async search(request, signal, options, hooks) {
    throwIfSearchAborted(signal);
    const backendOpts = options ?? {};
    const baseURL = typeof backendOpts.baseURL === "string" && backendOpts.baseURL !== ""
      ? backendOpts.baseURL
      : "https://api.deepseek.com/v1/tools";
    if (typeof backendOpts.deepseekAuthorize !== "function") {
      // Only reachable outside the provider; resolveOptions always supplies it.
      throw new WebError(
        "DeepSeek Search API needs the provider's DeepSeek authorization callback",
        "WEB_PROVIDER_CREDENTIAL_MISSING",
      );
    }
    const auth = await backendOpts.deepseekAuthorize({
      url: `${baseURL.replace(/\/+$/, "")}${DEEPSEEK_API_SEARCH_PATH}`,
      apiKeyEnv: backendOpts.apiKeyEnv,
      signal,
    });
    if (auth === undefined || auth.missing === true) {
      throw deepseekCredentialMissing("DeepSeek Search API", auth?.message ?? "no DeepSeek credential is available");
    }
    const revoked = auth.revoked;
    if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Search API");
    // One signal for every step of this request: a sign-out must end the queue
    // wait, the HTTP call and the body read, not just the next attempt.
    const requestSignal = revoked === undefined
      ? signal
      : AbortSignal.any([signal, revoked].filter((candidate) => candidate !== undefined));

    const count = Math.min(Math.max(Number(request.maxResults) || DEFAULT_COUNT, 1), MAX_COUNT);
    const body = { query: request.query, count };
    hooks?.recordRequest?.({
      endpoint: auth.endpoint,
      toolName: "deepseek_search_api",
      body,
      authKind: auth.kind,
    });

    try {
      await takeRequestSlot(requestSignal);
    } catch (error) {
      if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Search API");
      throw error;
    }

    let response;
    try {
      response = await egressFetch(auth.endpoint, {
        method: "POST",
        headers: {
          ...auth.headers,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: requestSignal,
      });
    } catch (error) {
      if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Search API");
      if (signal?.aborted === true || isAbortError(error)) throw searchAborted(signal, error);
      throw new WebError("DeepSeek Search API request failed: " + describeError(error), "WEB_PROVIDER_ERROR", { cause: error });
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "").then((tx) => tx.slice(0, 300));
      // Reading the error body can itself be interrupted, and `.catch(() => "")`
      // would hide that: surface the interruption before reporting the status.
      if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Search API");
      if (signal?.aborted === true) throw searchAborted(signal);
      hooks?.recordOutcome?.({ status: "error", message: `HTTP ${response.status}: ${text}` });
      if (response.status === 401) {
        // Invalidate the exact credential so no later request resends it; the
        // report stays about the endpoint's rejection, not about the storage.
        try { await auth.reject?.(); } catch { /* reports the rejection below */ }
        throw new WebError(
          "DeepSeek Search API rejected the credential (HTTP 401). Sign in again, or store a valid DEEPSEEK_API_KEY.",
          "WEB_PROVIDER_CREDENTIAL_MISSING",
        );
      }
      throw webErrorFromResponse(response, text, "DeepSeek Search API");
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      // The body read is the one step that runs after the headers arrived, so
      // a sign-out here looks like a transport abort. Classify it before the
      // generic "invalid JSON" branch.
      if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Search API");
      if (signal?.aborted === true || isAbortError(error)) throw searchAborted(signal, error);
      throw new WebError("DeepSeek Search API: invalid JSON response", "WEB_PROVIDER_ERROR", { cause: error });
    }
    if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Search API");
    throwIfSearchAborted(signal);

    const sources = parseDeepseekApiResult(data, count);
    hooks?.recordOutcome?.({ status: "success", count: sources.length });
    return { sources };
  },
};

/**
 * Map the Search API response onto the web seam's sources.
 * @param {object} data - parsed response body.
 * @param {number} maxResults
 * @returns {Array<{url:string,title?:string,snippet?:string,summary?:string,publishedAt?:string}>}
 */
export function parseDeepseekApiResult(data, maxResults) {
  // The service always answers with an object whose `results` is an array.
  // Accepting anything else as an empty result would report a broken or
  // rewritten API as "no matches", and the caller cannot tell the difference.
  if (data === null || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.results)) {
    throw new WebError("DeepSeek Search API: invalid response body", "WEB_PROVIDER_ERROR");
  }
  const results = data.results;
  const sources = [];
  for (const item of results) {
    if (sources.length >= maxResults) break;
    if (typeof item?.url !== "string" || !/^https?:\/\//i.test(item.url)) continue;
    const source = { url: item.url };
    if (typeof item.title === "string" && item.title !== "") source.title = item.title.slice(0, 300);
    if (typeof item.snippet === "string" && item.snippet !== "") source.snippet = item.snippet.slice(0, 800);
    if (typeof item.summary === "string" && item.summary !== "") source.summary = item.summary.slice(0, 4000);
    if (typeof item.date === "string" && item.date !== "") source.publishedAt = item.date;
    sources.push(source);
  }
  return sources;
}


/**
 * Build a web_fetch extraction source backed by the DeepSeek Fetch API.
 *
 * The Fetch API returns page Markdown for one URL (`{ content }`). It is the
 * same family and the same credential as the Search API, so one switch covers
 * both, and it plugs into the extraction hook the fetch provider already has for
 * documents a raw HTTP fetch cannot read.
 *
 * Private destinations are refused here for the same reason the MCP fetchers
 * refuse them: the URL would leave this machine. The provider re-checks it too.
 *
 * @param {object} ctx - plugin context.
 * @param {{ baseURL?: string, apiKeyEnv?: string }} options
 * @returns {{ id: string, label: string, fetchText: (url: string, signal?: AbortSignal) => Promise<string> }}
 */
export function createDeepseekFetchExtractor(ctx, options = {}) {
  const baseURL = typeof options.baseURL === "string" && options.baseURL !== ""
    ? options.baseURL
    : "https://api.deepseek.com/v1/tools";
  const invalidBase = invalidBaseURL(baseURL);
  return {
    id: "deepseek-fetch-api",
    label: "DeepSeek Fetch API",
    // The extraction header says where the text came from; this API is not an
    // MCP server, and the model must not be told that it is.
    provenance: "the DeepSeek Fetch API",
    async fetchText(url, signal) {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return "";
      }
      if (!isPublicFetchTarget(parsed)) return "";
      // The request carries a credential, so an operator-supplied base must
      // pass the same trust gate as every backend endpoint.
      if (invalidBase !== undefined) {
        throw new WebError(`DeepSeek Fetch API base URL is invalid: ${invalidBase}`, "WEB_PROVIDER_ERROR");
      }
      if (signal?.aborted === true) throw signal.reason;
      const auth = await authorizeDeepSeek(ctx, {
        url: `${baseURL.replace(/\/+$/, "")}${DEEPSEEK_API_FETCH_PATH}`,
        apiKeyEnv: options.apiKeyEnv,
        signal,
      });
      if (auth === undefined || auth.missing === true) return "";
      const revoked = auth.revoked;
      if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Fetch API");
      const requestSignal = revoked === undefined
        ? signal
        : AbortSignal.any([signal, revoked].filter((candidate) => candidate !== undefined));
      let response;
      try {
        response = await egressFetch(auth.endpoint, {
          method: "POST",
          headers: { ...auth.headers, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ url }),
          redirect: "error",
          signal: requestSignal,
        });
      } catch (error) {
        if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Fetch API");
        // A caller cancellation or timeout must reach the fetch provider as
        // such; a source that merely failed is not worth failing the fetch over.
        if (signal?.aborted === true) throw error;
        return "";
      }
      if (!response.ok) {
        if (response.status === 401) { try { await auth.reject?.(); } catch { /* reported by the next call */ } }
        return "";
      }
      let data;
      if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Fetch API");
      try {
        data = await response.json();
      } catch (error) {
        if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Fetch API");
        if (signal?.aborted === true) throw error;
        return "";
      }
      if (revoked?.aborted === true) throw credentialWithdrawn("DeepSeek Fetch API");
      return typeof data?.content === "string" ? data.content : "";
    },
  };
}
