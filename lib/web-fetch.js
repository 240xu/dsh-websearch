// web-fetch.js — an anonymous HTTP(S) `WebFetchProvider` over the plugin's
// egress transport (`util/egress-fetch.js`), registered with
// `ctx.web.registerFetchProvider`.
//
// The official `http` provider already covers a direct undici fetch. This
// provider exists for deployments where every outbound request must go through
// an HTTP(S) proxy or the optional TLS-egress forwarder: it follows the same
// URL/redirect/size/content-type policy, but its transport is the one the
// plugin already hardens (proxy CONNECT, streaming caps, abort cleanup).
//
// Two optional extraction sources extend it, both opt-in and both used only
// when the raw fetch cannot produce usable text: `resolveExtractors` (an
// operator-declared MCP server's fetch tool, or the DeepSeek Fetch API) and
// `resolveReader` (the third-party reader). Search and fetch stay separate
// providers: a server takes part in fetch only by declaring a `fetchTool`.

import { WebError } from "@deepseek-ai/dsh-web";
import { egressFetch } from "./util/egress-fetch.js";
import { invalidBaseURL } from "./util/base-url.js";
import { isPublicFetchTarget } from "./util/public-host.js";

/** Stable id this provider registers under. */
export const EGRESS_FETCH_PROVIDER_ID = "unified-fetch";

/** Maximum accepted request URL length (parity with the official policy). */
const MAX_URL_LENGTH = 2048;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_RESPONSE_BYTES = 5_000_000;

const DEFAULTS = {
  maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
  // Optional text-extraction fallback for formats this fetcher cannot decode
  // (PDF and other binaries). Off by default: enabling it sends the target URL
  // to a third-party reader service.
  readerEnabled: false,
  readerBaseURL: "https://r.jina.ai",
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
  // but link-local/metadata destinations are never a search result. URL
  // canonicalization hides two spellings: IPv4-mapped IPv6 literals become
  // `::ffff:a9fe:a9fe`, and FQDN spellings keep a trailing dot.
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  const canonical = mappedIPv4(host) ?? host;
  if (/^(169\.254\.\d{1,3}\.\d{1,3}|fe[89ab][0-9a-f]:|metadata\.google\.internal|instance-data)$/.test(canonical)) {
    throw new WebError(`link-local destination ${host} is blocked`, "WEB_BLOCKED_URL");
  }
  return url;
}

/**
 * Decode an IPv4-mapped IPv6 host (`::ffff:169.254.169.254`) to its IPv4
 * spelling. WHATWG URL canonicalizes the dotted tail to hex groups, so both
 * spellings must be accepted here.
 * @param {string} host - lower-case host without brackets.
 * @returns {string|undefined} dotted IPv4, or undefined when not mapped.
 */
function mappedIPv4(host) {
  if (!host.startsWith("::ffff:")) return undefined;
  const tail = host.slice(7);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(tail)) return tail;
  const parts = tail.split(":");
  if (parts.length !== 2 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return undefined;
  const value = (parseInt(parts[0], 16) * 0x10000 + parseInt(parts[1], 16)) >>> 0;
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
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
 * Ask a reader service for the text of a document this fetcher cannot decode.
 *
 * The reader receives only the target URL and returns plain text; nothing about
 * the caller, the query, or the credentials is forwarded. A failure here is
 * reported as advice on the original error, never as a second failure the caller
 * has to disentangle.
 *
 * @param {string} targetUrl - already validated http(s) URL.
 * @param {string} baseURL - reader base, e.g. https://r.jina.ai
 * @param {AbortSignal} signal - caller + timeout signal.
 * @param {object} limits - provider limits (maxResponseBytes, maxBodyChars, timeout, userAgent).
 * @returns {Promise<{ text: string, truncated: boolean }>} extracted text, capped by bytes and chars.
 */
export async function readThroughProxy(targetUrl, baseURL, signal, limits) {
  const readerURL = `${String(baseURL).replace(/\/+$/, "")}/${targetUrl}`;
  const response = await egressFetch(readerURL, {
    method: "GET",
    headers: { "user-agent": limits.userAgent, accept: "text/plain" },
    // A reader redirect would make the plugin fetch a destination the caller
    // never validated (including loopback/metadata), so redirects are refused
    // instead of followed.
    redirect: "manual",
    signal,
  });
  if (REDIRECT_STATUS.has(response.status)) {
    await response.body?.cancel?.();
    throw new WebError(`reader redirected (HTTP ${response.status}); refusing to follow`, "WEB_PROVIDER_ERROR");
  }
  if (!response.ok) {
    await response.body?.cancel?.();
    throw new WebError(`reader returned HTTP ${response.status}`, "WEB_PROVIDER_ERROR");
  }
  const maxBytes = Number.isFinite(limits.maxResponseBytes) && limits.maxResponseBytes >= 0
    ? limits.maxResponseBytes
    : DEFAULT_MAX_RESPONSE_BYTES;
  return readResponseText(response, maxBytes, limits.maxBodyChars);
}

/**
 * Read a plain-text reader response under the same byte ceiling as the direct
 * fetch path, then apply the character cap. A response over the byte ceiling
 * is cancelled immediately instead of being buffered whole.
 *
 * @param {Response} response - successful reader response.
 * @param {number} maxBytes - maximum decoded bytes to keep.
 * @param {number} maxChars - maximum characters to keep (may be undefined).
 * @returns {Promise<{ text: string, truncated: boolean }>}
 */
async function readResponseText(response, maxBytes, maxChars) {
  const limitChars = Number.isFinite(maxChars) ? Math.max(0, maxChars) : Number.POSITIVE_INFINITY;
  if (response.body === null || response.body === undefined) {
    return { text: "", truncated: false };
  }
  let text;
  let truncated = false;
  if (typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        const remaining = maxBytes - bytes;
        if (chunk.length > remaining) {
          if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
          bytes = maxBytes;
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        bytes += chunk.length;
        chunks.push(chunk);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock?.();
    }
    text = new TextDecoder().decode(Buffer.concat(chunks));
  } else {
    text = await response.text();
  }
  if (text.length > limitChars) {
    text = text.slice(0, limitChars);
    truncated = true;
  }
  return { text, truncated };
}

/**
 * May this target URL be handed to the configured reader?
 *
 * A private target may only be sent when the reader itself is local; sending
 * it to a public reader would tell a third party that the hostname/intranet
 * URL exists. MCP extraction enforces the same rule via isPublicFetchTarget.
 * @param {URL} target - already validated document URL.
 * @param {string} baseURL - reader base URL.
 * @returns {boolean}
 */
function readerMaySeeTarget(target, baseURL) {
  if (isPublicFetchTarget(target)) return true;
  try {
    return !isPublicFetchTarget(new URL(baseURL));
  } catch {
    return false;
  }
}

/**
 * Create the anonymous proxy/forwarder-aware fetch provider.
 * @param {Partial<typeof DEFAULTS>} [overrides]
 * @returns {import("@deepseek-ai/dsh-web").WebFetchProvider}
 */
export function createEgressFetchProvider(overrides = {}) {
  const limits = { ...DEFAULTS, ...overrides };
  // Reader settings come from live provider options (`resolveReader`) so a
  // settings change applies to the next fetch without recreating the provider.
  // Extraction sources come from live provider options too, so adding or editing
  // one applies to the next fetch without recreating the provider. The hook was
  // introduced for MCP fetch tools; DeepSeek's Fetch API produces the same shape
  // and is appended by the caller, so the name no longer says MCP.
  const externalExtractors = (request) => {
    const hook = typeof limits.resolveExtractors === "function"
      ? limits.resolveExtractors
      : limits.resolveMcpFetchers;   // pre-2.45 spelling
    if (typeof hook !== "function") return [];
    try {
      const live = hook(request);
      return Array.isArray(live) ? live.filter((f) => f !== null && typeof f === "object" && typeof f.fetchText === "function") : [];
    } catch {
      return [];
    }
  };
  const readerOptions = (request) => {
    if (typeof limits.resolveReader !== "function") return undefined;
    try {
      const live = limits.resolveReader(request);
      return live && typeof live === "object" ? live : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    id: EGRESS_FETCH_PROVIDER_ID,
    title: "dsh-websearch · fetch",
    description: {
      en: "From the dsh-websearch plugin: free, and uses the plugin's egress transport (HTTP(S) proxy or the optional TLS forwarder). Can reach intranet and local addresses; does not run JavaScript or sign in. PDF, binary formats and JavaScript-rendered shells fail or return almost no text unless the optional reader fallback is enabled.",
      zh: "来自 dsh-websearch 插件：免费，走本插件的出网通道（HTTP(S) 代理或可选 TLS forwarder）。可访问内网与本机；不执行 JavaScript、不处理登录。PDF、二进制格式与 JS 渲染的空壳页默认失败或几乎无正文，开启 reader 兜底后可取纯文本。",
    },

    available() {
      return true;
    },

    async fetch(request, signal) {
      if (signal?.aborted === true) throw new WebError("web fetch aborted", "WEB_ABORTED");
      const reader = readerOptions(request);
      const readerEnabled = reader === undefined ? limits.readerEnabled === true : reader.enabled === true;
      const readerBase = reader?.baseURL ?? limits.readerBaseURL;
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
            if (error instanceof WebError) throw error;
            throw new WebError("redirect response has an invalid Location header", "WEB_PROVIDER_ERROR", { cause: error });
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

        return readBody(response, current, limits, {
          caller: signal,
          timeout,
          reader: { enabled: readerEnabled, baseURL: readerBase },
          mcp: externalExtractors(request),
        });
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

/**
 * Visible text carried by an HTML document, with script/style bodies and tags
 * removed. A page rendered entirely by JavaScript ships a large document and
 * almost no text, which is what this measures.
 * @param {string} html - decoded document.
 * @returns {number} length of the whitespace-collapsed visible text.
 */
export function visibleTextLength(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}

/**
 * Below this much visible text, markup-to-text ratio decides: see SHELL_MARKUP_RATIO.
 * A sample of 22 live pages put every content page at 3,791+ visible characters
 * and every shell at 411 or below, so this bound has a wide margin.
 */
const SHELL_TEXT_THRESHOLD = 500;
/**
 * Markup bytes per visible character. Shells run 10–97 (6,924 bytes of markup
 * for 79 characters); server-rendered pages run 6.5–6.6. Requiring both a low
 * text count and an imbalanced document keeps short-but-real pages out.
 */
const SHELL_MARKUP_RATIO = 8;
/** A reader answer shorter than this is not worth substituting for the shell. */
const READER_MIN_CHARS = 400;


/**
 * Ask the declared MCP fetch tools for the text of one document.
 *
 * Used only when the raw fetch cannot produce usable text. Each fetcher already
 * refuses private destinations, so an intranet URL simply yields nothing here
 * and stays with the raw fetcher. A short answer is rejected when `minChars`
 * says so: keeping a JavaScript shell is better than replacing it with a stub
 * that happens to be 80 characters long.
 *
 * @param {Array<{label: string, fetchText: Function}>} fetchers
 * @param {URL} url - final document URL.
 * @param {{caller?: AbortSignal, timeout: AbortSignal}} signals
 * @param {{minChars: number, why: string, maxChars?: number}} policy
 * @returns {Promise<{content: string, source: string, truncated: boolean}|undefined>}
 */
export async function extractThroughMcp(fetchers, url, signals, policy) {
  if (!Array.isArray(fetchers) || fetchers.length === 0) return undefined;
  // The provider owns this decision, not the fetcher factory: a private
  // destination must stay local no matter where the fetchers came from.
  if (!isPublicFetchTarget(url)) return undefined;
  const aborted = extractionAbortError(signals);
  if (aborted !== undefined) throw aborted;
  const rpcSignal = AbortSignal.any([signals.caller, signals.timeout].filter((sig) => sig !== undefined));
  for (const fetcher of fetchers) {
    let text;
    try {
      text = await fetcher.fetchText(url.toString(), rpcSignal);
    } catch (error) {
      const stop = extractionAbortError(signals, error);
      if (stop !== undefined) throw stop;
      // A sign-out is not a failing server: the request carrying that
      // credential must end and report the provider's own failure.
      if (error?.credentialWithdrawn === true) throw error;
      // One server failing must not stop the next, and must not fail the fetch.
      continue;
    }
    // A fetcher may resolve its text after the caller or the timeout gave up;
    // returning it would report a cancelled fetch as a success.
    const stop = extractionAbortError(signals);
    if (stop !== undefined) throw stop;
    if (typeof text !== "string" || text.trim().length < policy.minChars) continue;
    const who = typeof fetcher.provenance === "string" && fetcher.provenance !== ""
      ? fetcher.provenance
      : `MCP tool "${String(fetcher.label ?? "unknown")}"`;
    const extracted = cappedExtraction(`[extracted by ${who}; ${policy.why}]`, text, policy.maxChars);
    return {
      source: String(fetcher.label ?? "an MCP fetch tool"),
      content: extracted.content,
      truncated: extracted.truncated,
    };
  }
  return undefined;
}

/**
 * Join an extraction label and its text under the provider's body cap.
 *
 * The label is part of the returned body, so it counts against `maxBodyChars`
 * like any other text. Capping the text alone would let every fallback
 * overshoot the cap by the label's length.
 *
 * @param {string} label - provenance header placed before the text.
 * @param {string} text - extracted body.
 * @param {number} [maxChars] - cap; a non-finite value means uncapped.
 * @returns {{content: string, truncated: boolean}}
 */
function cappedExtraction(label, text, maxChars) {
  const limit = Number.isFinite(maxChars) ? Math.max(0, maxChars) : Number.POSITIVE_INFINITY;
  const content = `${label}\n${text}`;
  return content.length > limit
    ? { content: content.slice(0, limit), truncated: true }
    : { content, truncated: false };
}

/**
 * The seam failure for a cancellation or timeout that interrupted extraction.
 * @param {{caller?: AbortSignal, timeout?: AbortSignal}} signals
 * @param {unknown} [cause]
 * @returns {WebError|undefined}
 */
function extractionAbortError(signals, cause) {
  const options = cause === undefined ? undefined : { cause };
  if (signals?.caller?.aborted === true) return new WebError("web fetch aborted", "WEB_ABORTED", options);
  if (signals?.timeout?.aborted === true) return new WebError("web fetch timed out", "WEB_FETCH_TIMEOUT", options);
  return undefined;
}

/** Read, byte-cap, classify, and decode the response body. */
async function readBody(response, finalUrl, limits, signals) {
  const readerEnabled = signals.reader?.enabled === true;
  const readerBase = signals.reader?.baseURL;
  const kind = classifyContentType(response.headers.get("content-type"));
  if (kind === undefined) {
    const rawType = response.headers.get("content-type");
    const mediaType = String(rawType ?? "unknown").replace(/;.*$/s, "");
    if (readerEnabled === true || (signals.mcp ?? []).length > 0) {
      // Both extraction sources get the URL, not the already-open body; cancel
      // it first so the connection is released before a second request starts.
      await response.body?.cancel?.();
      const viaMcp = await extractThroughMcp(signals.mcp, finalUrl, signals, {
        minChars: 1,
        maxChars: limits.maxBodyChars,
        why: `the response was ${mediaType}, which this fetcher cannot decode; layout, tables and images are omitted`,
      });
      if (viaMcp !== undefined) {
        return {
          url: finalUrl.toString(),
          statusCode: response.status,
          body: { kind: "text", content: viaMcp.content },
          truncated: viaMcp.truncated,
        };
      }
      if (readerEnabled !== true) {
        throw new WebError(
          `unsupported content type "${mediaType}" — ${unsupportedContentHint(rawType)} (no MCP fetch tool returned text either)`,
          "WEB_UNSUPPORTED_CONTENT_TYPE",
        );
      }
      const base = String(readerBase ?? "");
      if (invalidBaseURL(base) !== undefined) {
        throw new WebError(`reader base URL is invalid: ${invalidBaseURL(base)}`, "WEB_PROVIDER_ERROR");
      }
      if (!readerMaySeeTarget(finalUrl, base)) {
        throw new WebError(
          `unsupported content type "${mediaType}" — ${unsupportedContentHint(rawType)} (a private destination is not sent to a public reader)`,
          "WEB_UNSUPPORTED_CONTENT_TYPE",
        );
      }
      try {
        const readerSignal = AbortSignal.any([signals.caller, signals.timeout].filter((sig) => sig !== undefined));
        const extracted = await readThroughProxy(finalUrl.toString(), base, readerSignal, limits);
        const capped = cappedExtraction(
          `[extracted by reader from ${mediaType}; layout, tables and images are omitted]`,
          extracted.text,
          limits.maxBodyChars,
        );
        return {
          url: finalUrl.toString(),
          statusCode: response.status,
          body: { kind: "text", content: capped.content },
          truncated: capped.truncated || extracted.truncated,
        };
      } catch (error) {
        const stop = extractionAbortError(signals, error);
        if (stop !== undefined) throw stop;
        throw new WebError(
          `unsupported content type "${mediaType}" — ${unsupportedContentHint(rawType)} (reader fallback also failed: ${String(error?.message ?? error).slice(0, 160)})`,
          "WEB_UNSUPPORTED_CONTENT_TYPE",
          { cause: error },
        );
      }
    }
    await response.body?.cancel?.();
    throw new WebError(
      `unsupported content type "${mediaType}" — ${unsupportedContentHint(rawType)}`,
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
  // A JavaScript-rendered page decodes as HTML but carries no text. With the
  // reader enabled, ask it for the rendered text instead of returning a shell
  // the model cannot use. Only swap when the reader is clearly richer.
  const visible = kind === "html" ? visibleTextLength(text) : 0;
  const looksLikeShell = kind === "html"
    && visible < SHELL_TEXT_THRESHOLD
    && text.length >= visible * SHELL_MARKUP_RATIO;
  if (looksLikeShell) {
    const viaMcp = await extractThroughMcp(signals.mcp, finalUrl, signals, {
      minChars: READER_MIN_CHARS,
      maxChars: limits.maxBodyChars,
      why: `the raw HTML carried ${visible} characters of text because the page renders with JavaScript`,
    });
    if (viaMcp !== undefined) {
      return {
        url: finalUrl.toString(),
        statusCode: response.status,
        body: { kind: "text", content: viaMcp.content },
        truncated: viaMcp.truncated,
      };
    }
  }
  if (readerEnabled && looksLikeShell && readerMaySeeTarget(finalUrl, String(readerBase ?? ""))) {
    const base = String(readerBase ?? "");
    if (invalidBaseURL(base) === undefined) {
      try {
        const readerSignal = AbortSignal.any([signals.caller, signals.timeout].filter((sig) => sig !== undefined));
        const extracted = await readThroughProxy(finalUrl.toString(), base, readerSignal, limits);
        if (extracted.text.length >= READER_MIN_CHARS) {
          const capped = cappedExtraction(
            `[extracted by reader; the raw HTML carried ${visible} characters of text because the page renders with JavaScript]`,
            extracted.text,
            limits.maxBodyChars,
          );
          return {
            url: finalUrl.toString(),
            statusCode: response.status,
            body: { kind: "text", content: capped.content },
            truncated: capped.truncated || extracted.truncated,
          };
        }
      } catch (error) {
        const stop = extractionAbortError(signals, error);
        if (stop !== undefined) throw stop;
        // The shell is still a valid result; a failed fallback must not turn a
        // successful fetch into an error.
      }
    }
  }
  return { url: finalUrl.toString(), statusCode: response.status, body: { kind, content: text }, truncated };
}
