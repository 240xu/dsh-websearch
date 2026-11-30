// web-fetch.js — an anonymous HTTP(S) `WebFetchProvider` over the plugin's
// egress transport (`util/egress-fetch.js`), registered with
// `ctx.web.registerFetchProvider`.
//
// The official `http` provider already covers a direct undici fetch. This
// provider exists for deployments where every outbound request must go through
// an HTTP(S) proxy or the optional TLS-egress forwarder: it follows the same
// URL/redirect/size/content-type policy, but its transport is the one the
// plugin already hardens (proxy CONNECT, streaming caps, abort cleanup).

import { WebError } from "@deepseek-ai/dsh-web";
import { egressFetch } from "./util/egress-fetch.js";

/** Stable id this provider registers under. */
export const EGRESS_FETCH_PROVIDER_ID = "unified-fetch";

/** Maximum accepted request URL length (parity with the official policy). */
const MAX_URL_LENGTH = 2048;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

const DEFAULTS = {
  maxResponseBytes: 5_000_000,
  maxBodyChars: 100_000,
  timeoutMs: 30_000,
  maxRedirects: 5,
  userAgent: "deepseek-harness/0.2 (+https://github.com/240xu/dsh-websearch)",
};

/** Parse and validate a fetch URL; never resolves DNS or opens a socket. */
export function validateFetchUrl(input) {
  if (typeof input !== "string" || input.length > MAX_URL_LENGTH) {
    throw new WebError(`invalid URL: ${String(input).slice(0, 80)}`, "WEB_INVALID_URL");
  }
  let url;
  try {
    url = new URL(input);
  } catch (error) {
    throw new WebError(`invalid URL: ${input.slice(0, 80)}`, "WEB_INVALID_URL", { cause: error });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new WebError(`unsupported URL scheme "${url.protocol}" (only http and https are allowed)`, "WEB_INVALID_URL");
  }
  if (url.username !== "" || url.password !== "") {
    throw new WebError("credentials in URLs are not allowed", "WEB_BLOCKED_URL");
  }
  // Intranet and loopback stay reachable (the picker description promises it),
  // but link-local/metadata destinations are never a search result.
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (/^(169\.254\.\d{1,3}\.\d{1,3}|fe[89ab][0-9a-f]:|metadata\.google\.internal|instance-data)$/.test(host)) {
    throw new WebError(`link-local destination ${host} is blocked`, "WEB_BLOCKED_URL");
  }
  return url;
}

/** Two URLs are same-origin when scheme, hostname, and port match. */
export function isSameOrigin(a, b) {
  return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port;
}

/** Classify Content-Type into the seam's decodable body kinds, or undefined. */
export function classifyContentType(contentType) {
  const mime = String(contentType ?? "").replace(/;.*$/s, "").trim().toLowerCase();
  if (mime === "text/html" || mime === "application/xhtml+xml") return "html";
  if (mime.startsWith("text/")) return "text";
  if (mime === "application/json" || mime === "application/xml" || mime.endsWith("+json") || mime.endsWith("+xml")) return "text";
  return undefined;
}

/**
 * Human-facing advice for a content type the text-only fetcher cannot decode.
 * The bare MIME string left callers with "unsupported content type
 * application/pdf" and no next step; name the format and point at the HTML
 * alternative, which is what the caller can actually act on.
 * @param {string|undefined|null} contentType - raw Content-Type header.
 * @returns {string} one clause naming the format and the alternative.
 */
export function unsupportedContentHint(contentType) {
  const mime = String(contentType ?? "").replace(/;.*$/s, "").trim().toLowerCase();
  if (mime === "application/pdf" || mime.endsWith("+pdf")) {
    return "web_fetch returns text only; look for an HTML version of the same page (blog post, changelog, release notes) or fetch a documentation page instead of the PDF";
  }
  if (mime.startsWith("image/") || mime.startsWith("audio/") || mime.startsWith("video/")) {
    return "web_fetch returns text only; describe what you need in words and search for it instead of fetching the media file";
  }
  if (mime === "application/zip" || mime === "application/gzip" || mime === "application/x-tar" || mime === "application/octet-stream") {
    return "web_fetch returns text only; this URL is a download, not a document — fetch the page that describes or links it";
  }
  return "web_fetch returns text only (HTML, plain text, JSON, XML); the URL points at a binary or unknown format";
}

/** Extract the lower-cased charset parameter, or undefined when absent. */
export function parseCharset(contentType) {
  const match = /;\s*charset\s*=\s*"?([^";]+)"?/i.exec(String(contentType ?? ""));
  return match?.[1]?.trim().toLowerCase();
}

/** Build the provider's body decoder, defaulting to UTF-8. */
function decoderFor(contentType) {
  const charset = parseCharset(contentType);
  try {
    return new TextDecoder(charset ?? "utf-8");
  } catch (error) {
    throw new WebError(`unsupported charset "${charset}"`, "WEB_UNSUPPORTED_CONTENT_TYPE", { cause: error });
  }
}

/**
 * Create the anonymous proxy/forwarder-aware fetch provider.
 * @param {Partial<typeof DEFAULTS>} [overrides]
 * @returns {import("@deepseek-ai/dsh-web").WebFetchProvider}
 */
export function createEgressFetchProvider(overrides = {}) {
  const limits = { ...DEFAULTS, ...overrides };
  return {
    id: EGRESS_FETCH_PROVIDER_ID,
    title: "dsh-websearch · fetch",
    description: {
      en: "From the dsh-websearch plugin: free, and uses the plugin's egress transport (HTTP(S) proxy or the optional TLS forwarder). Can reach intranet and local addresses; does not support pages that need JavaScript or sign-in, or PDFs.",
      zh: "来自 dsh-websearch 插件：免费，走本插件的出网通道（HTTP(S) 代理或可选 TLS forwarder）。可访问内网与本机；不支持需要 JavaScript、登录的页面，也不支持 PDF。",
    },

    available() {
      return true;
    },

    async fetch(request, signal) {
      if (signal?.aborted === true) throw new WebError("web fetch aborted", "WEB_ABORTED");
      const timeout = AbortSignal.timeout(limits.timeoutMs);
      const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
      let current = validateFetchUrl(request?.url);
      for (let hops = 0; ; hops += 1) {
        let response;
        try {
          response = await egressFetch(current, {
            method: "GET",
            headers: {
              "user-agent": limits.userAgent,
              accept: "text/html,application/xhtml+xml,text/*;q=0.9,application/json;q=0.8",
            },
            redirect: "manual",
            signal: combined,
          });
        } catch (error) {
          throw translateFetchFailure(error, signal, timeout);
        }

        if (REDIRECT_STATUS.has(response.status)) {
          if (hops >= limits.maxRedirects) {
            await response.body?.cancel?.();
            throw new WebError(`exceeded the maximum of ${limits.maxRedirects} redirects`, "WEB_REDIRECT_BLOCKED");
          }
          const location = response.headers.get("location");
          if (location === null) {
            await response.body?.cancel?.();
            throw new WebError(`redirect response (HTTP ${response.status}) without a Location header`, "WEB_PROVIDER_ERROR");
          }
          let target;
          try {
            target = validateFetchUrl(new URL(location, current).toString());
          } catch (error) {
            await response.body?.cancel?.();
            throw error;
          }
          if (!isSameOrigin(target, current)) {
            await response.body?.cancel?.();
            throw new WebError(
              `cross-origin redirect to ${target.origin} is not followed automatically; retry against that URL directly`,
              "WEB_REDIRECT_BLOCKED",
            );
          }
          await response.body?.cancel?.();
          current = target;
          continue;
        }

        return readBody(response, current, limits, { caller: signal, timeout });
      }
    },
  };
}

/** Translate transport failures into stable seam error codes. */
function translateFetchFailure(error, callerSignal, timeoutSignal) {
  if (callerSignal?.aborted === true) return new WebError("web fetch aborted", "WEB_ABORTED", { cause: error });
  if (timeoutSignal.aborted === true) {
    return new WebError("web fetch timed out", "WEB_FETCH_TIMEOUT", { cause: error });
  }
  return new WebError(`web fetch failed: ${error?.message ?? String(error)}`, "WEB_PROVIDER_ERROR", { cause: error });
}

/** Read, byte-cap, classify, and decode the response body. */
async function readBody(response, finalUrl, limits, signals) {
  const kind = classifyContentType(response.headers.get("content-type"));
  if (kind === undefined) {
    await response.body?.cancel?.();
    const rawType = response.headers.get("content-type");
    throw new WebError(
      `unsupported content type "${String(rawType ?? "unknown").replace(/;.*$/s, "")}" — ${unsupportedContentHint(rawType)}`,
      "WEB_UNSUPPORTED_CONTENT_TYPE",
    );
  }
  const decoder = decoderFor(response.headers.get("content-type"));
  if (response.body === null) {
    return { url: finalUrl.toString(), statusCode: response.status, body: { kind, content: "" }, truncated: false };
  }

  const reader = response.body.getReader();
  let bytes = 0;
  let text = "";
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signals.caller?.aborted === true) throw new WebError("web fetch aborted", "WEB_ABORTED");
      if (signals.timeout.aborted === true) throw new WebError("web fetch timed out", "WEB_FETCH_TIMEOUT");
      bytes += value.byteLength;
      if (bytes > limits.maxResponseBytes) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof WebError) throw error;
    if (signals.caller?.aborted === true) throw new WebError("web fetch aborted", "WEB_ABORTED", { cause: error });
    if (signals.timeout.aborted === true) throw new WebError("web fetch timed out", "WEB_FETCH_TIMEOUT", { cause: error });
    throw new WebError(`web fetch body read failed: ${error?.message ?? String(error)}`, "WEB_PROVIDER_ERROR", { cause: error });
  } finally {
    reader.releaseLock?.();
  }
  text += decoder.decode();
  if (text.length > limits.maxBodyChars) {
    text = text.slice(0, limits.maxBodyChars);
    truncated = true;
  }
  return { url: finalUrl.toString(), statusCode: response.status, body: { kind, content: text }, truncated };
}
