// custom/mcp.js — a config-declared MCP search backend.
//
// This is deliberately narrow: a trusted HTTPS MCP endpoint, one named tool,
// fixed query/limit argument names, and field mapping by key path. It does not
// accept arbitrary URLs per request, headers, expressions, or result HTML.

import { WebError } from "@deepseek-ai/dsh-web";
import { isUnknownToolError, mcpCall, mcpListTools, mcpText } from "../util/mcp-client.js";
import { invalidBaseURL } from "../util/base-url.js";
import { throwIfSearchAborted } from "../util/abort.js";
import { parseTextBlocks, textSourcesFromRecords } from "./text.js";

const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const TOOL_RE = /^[A-Za-z0-9_.-]{1,80}$/;
// JSON paths allow dots/brackets; labeled-text servers use human labels with
// spaces ("Source URL"), which the old character class rejected after inspect
// had just derived them.
const FIELD_RE = /^[A-Za-z0-9_.[\]-][A-Za-z0-9_.[\] -]{0,79}$/;
/** An MCP argument name: no dots or brackets, so it stays a single JSON key. */
const FETCH_ARG_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
/** A dotted path into a fetch payload. */
const FETCH_PATH_RE = /^[A-Za-z0-9_]{1,40}(\.[A-Za-z0-9_]{1,40}){0,3}$/;
/** Host template syntax (`{{credential:NAME}}`). Those values are expanded by
 * the MCP manager, not by this plugin, so forwarding them verbatim would send
 * the literal template to the server. */
const TEMPLATE_RE = /^\{\{[^}]*\}\}$/;

/**
 * Reject an endpoint this plugin will not call: not HTTPS, URL credentials or a
 * fragment, an IP literal, a private/loopback host, or a blocked base URL.
 * @param {string} endpoint - trimmed candidate.
 * @returns {string|undefined} a reason, or undefined when the endpoint is usable.
 */
export function invalidEndpointReason(endpoint) {
  let parsed;
  try { parsed = new URL(endpoint); } catch { return "endpoint is not a URL"; }
  if (parsed.protocol !== "https:") return "endpoint must be HTTPS";
  if (parsed.username !== "" || parsed.password !== "" || parsed.hash !== "") {
    return "endpoint must not contain credentials or a fragment";
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return "endpoint must use a DNS hostname";
  if (host.startsWith("::ffff:")) return "endpoint must not use an IPv4-mapped address";
  if (/^(localhost|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|::1|f[cd][0-9a-f]{2}:)/.test(host)) {
    return "endpoint must be public (private host rejected)";
  }
  return invalidBaseURL(endpoint);
}

/**
 * Validate the static headers inherited from a host MCP connector entry.
 * @param {unknown} raw - the entry's `headers` map.
 * @returns {{ headers: Record<string,string>|undefined, error?: string }}
 */
export function staticHeaders(raw) {
  if (raw === undefined || raw === null) return { headers: undefined };
  if (typeof raw !== "object" || Array.isArray(raw)) return { headers: undefined, error: "connector headers are not a map" };
  const headers = {};
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== "string") return { headers: undefined, error: `connector header ${name} is not a string` };
    if (TEMPLATE_RE.test(value.trim())) {
      return { headers: undefined, error: `connector header ${name} is a host template — use authRef for that credential instead` };
    }
    headers[name] = value;
  }
  return { headers: Object.keys(headers).length === 0 ? undefined : headers };
}

/**
 * Validate a custom backend declaration. Invalid entries are returned as
 * errors rather than silently becoming a different backend.
 * @param {unknown} raw
 * @param {{ resolveServer?: (name: string) => { ok: true, url: string, headers?: Record<string,string> } | { ok: false, error: string } }} [options]
 *   Host connector lookup for a `server`-referencing entry.
 * @returns {{ defs: object[], errors: string[] }}
 */
export function normalizeCustomBackends(raw, options = {}) {
  const defs = [];
  const errors = [];
  if (raw === undefined || raw === null) return { defs, errors };
  if (!Array.isArray(raw)) return { defs, errors: ["customBackends must be an array"] };
  const seen = new Set();
  if (raw.length > 8) {
    errors.push(`only the first 8 custom backends are used; ${raw.length - 8} ignored`);
  }
  for (const item of raw.slice(0, 8)) {
    if (item === null || typeof item !== "object") { errors.push("custom backend must be an object"); continue; }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const label = typeof item.label === "string" ? item.label.trim() : "";
    let endpoint = typeof item.endpoint === "string" ? item.endpoint.trim() : "";
    const server = typeof item.server === "string" ? item.server.trim() : "";
    let headers;
    const tool = typeof item.tool === "string" ? item.tool.trim() : "";
    if (!ID_RE.test(id)) { errors.push(`custom backend id "${id}" is invalid`); continue; }
    if (seen.has(id)) { errors.push(`custom backend id "${id}" is duplicated`); continue; }
    seen.add(id);
    if (label.length === 0 || label.length > 80) { errors.push(`custom backend "${id}" needs a label (1-80 chars)`); continue; }
    if (!TOOL_RE.test(tool)) { errors.push(`custom backend "${id}" needs a tool name`); continue; }
    if (server !== "" && endpoint !== "") {
      errors.push(`custom backend "${id}" declares both server and endpoint — keep one`);
      continue;
    }
    if (server !== "") {
      const resolved = typeof options.resolveServer === "function" ? options.resolveServer(server) : undefined;
      if (resolved === undefined || resolved.ok !== true) {
        errors.push(`custom backend "${id}": ${resolved?.error ?? `no host MCP connector named "${server}"`}`);
        continue;
      }
      endpoint = resolved.url;
      headers = resolved.headers;
    } else {
      const reason = invalidEndpointReason(endpoint);
      if (reason !== undefined) { errors.push(`custom backend "${id}": ${reason}`); continue; }
    }
    const authRef = typeof item.authRef === "string" ? item.authRef.trim() : "";
    if (authRef !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(authRef)) {
      errors.push(`custom backend "${id}" authRef must be an env-style reference`); continue;
    }
    const queryArg = typeof item.queryArg === "string" && item.queryArg.trim() !== "" ? item.queryArg.trim() : "query";
    const limitArg = typeof item.limitArg === "string" && item.limitArg.trim() !== "" ? item.limitArg.trim() : "max_results";
    const resultsPath = typeof item.resultsPath === "string" ? item.resultsPath.trim() : "results";
    const fields = {};
    for (const [key, fallback] of [["urlField", "url"], ["titleField", "title"], ["snippetField", "snippet"], ["dateField", "date"]]) {
      const value = typeof item[key] === "string" && item[key].trim() !== "" ? item[key].trim() : fallback;
      if (!FIELD_RE.test(value)) { errors.push(`custom backend "${id}" ${key} is invalid`); continue; }
      fields[key] = value;
    }
    if (Object.keys(fields).length !== 4) continue;
    const timeoutMs = Number(item.timeoutMs);
    // `text` reads one record per labeled block; anything else is the JSON
    // envelope the plugin has always accepted.
    const format = item.format === "text" ? "text" : "json";
    // Fetch participation is opt-in per declaration: a server that only
    // searches simply omits fetchTool and never enters the fetch path.
    const fetchTool = typeof item.fetchTool === "string" ? item.fetchTool.trim() : "";
    if (fetchTool !== "" && !TOOL_RE.test(fetchTool)) {
      errors.push(`custom backend "${id}" fetchTool is invalid`);
      continue;
    }
    const fetchUrlArg = typeof item.fetchUrlArg === "string" && item.fetchUrlArg.trim() !== ""
      ? item.fetchUrlArg.trim() : "url";
    if (fetchTool !== "" && !FETCH_ARG_RE.test(fetchUrlArg)) {
      errors.push(`custom backend "${id}" fetchUrlArg is invalid`);
      continue;
    }
    const fetchTextPath = typeof item.fetchTextPath === "string" ? item.fetchTextPath.trim() : "";
    if (fetchTextPath !== "" && !FETCH_PATH_RE.test(fetchTextPath)) {
      errors.push(`custom backend "${id}" fetchTextPath is invalid`);
      continue;
    }
    const fetchArgs = {};
    if (item.fetchArgs !== undefined && item.fetchArgs !== null) {
      if (typeof item.fetchArgs !== "object" || Array.isArray(item.fetchArgs)) {
        errors.push(`custom backend "${id}" fetchArgs must be an object`);
        continue;
      }
      const keys = Object.keys(item.fetchArgs);
      if (keys.length > 12) {
        errors.push(`custom backend "${id}" fetchArgs has more than 12 keys`);
        continue;
      }
      let bad = false;
      for (const key of keys) {
        if (!FETCH_ARG_RE.test(key)) { errors.push(`custom backend "${id}" fetchArgs key "${key}" is invalid`); bad = true; break; }
        const value = item.fetchArgs[key];
        const kind = typeof value;
        if (kind !== "string" && kind !== "number" && kind !== "boolean") {
          errors.push(`custom backend "${id}" fetchArgs.${key} must be a string, number or boolean`);
          bad = true;
          break;
        }
        if (kind === "string" && value.length > 400) {
          errors.push(`custom backend "${id}" fetchArgs.${key} is longer than 400 characters`);
          bad = true;
          break;
        }
        fetchArgs[key] = value;
      }
      if (bad) continue;
    }
    defs.push({
      id, label, endpoint, tool, authRef, server,
      ...(headers === undefined ? {} : { headers }),
      enabled: item.enabled === true,
      stateless: item.stateless === true,
      queryArg, limitArg, resultsPath, format,
      fetchTool, fetchUrlArg, fetchUrlArray: item.fetchUrlArray === true,
      fetchTextPath, fetchArgs,
      // A declared fetch tool participates unless explicitly disabled; search
      // participation stays governed by `enabled`, so a fetch-only server is
      // expressible as `enabled: false` plus a fetchTool.
      fetchEnabled: fetchTool !== "" && item.fetchEnabled !== false,
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(Math.max(timeoutMs, 500), 60_000) : 15_000,
      ...fields,
    });
  }
  return { defs, errors };
}

/** Read a dotted key path without evaluating expressions. */
export function readField(value, path) {
  if (path === "") return value;
  let current = value;
  for (const part of String(path).split(".").slice(0, 8)) {
    if (current === null || current === undefined || (typeof current !== "object" && !Array.isArray(current))) return undefined;
    if (!Object.hasOwn(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

/**
 * Map one MCP result to the web seam's source records. The result must expose
 * a JSON object/array (structuredContent or JSON text) with a results array.
 * @param {object} result
 * @param {object} def
 * @param {number} maxResults
 * @returns {Array<{url:string,title?:string,snippet?:string,publishedAt?:string}>}
 */
export function customSourcesFromResult(result, def, maxResults) {
  if (def.format === "text") {
    const text = mcpText(result, "\n\n---\n\n");
    if (typeof text !== "string" || text === "") return [];
    return textSourcesFromRecords(parseTextBlocks(text), def, maxResults);
  }
  let data = result?.structuredContent;
  if (data === undefined) {
    try { data = JSON.parse(mcpText(result) || "{}"); } catch { data = undefined; }
  }
  const list = def.resultsPath === "" ? data : readField(data, def.resultsPath);
  if (!Array.isArray(list)) return [];
  const sources = [];
  for (const item of list) {
    if (sources.length >= maxResults) break;
    if (item === null || typeof item !== "object") continue;
    const url = readField(item, def.urlField);
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) continue;
    const title = readField(item, def.titleField);
    const snippet = readField(item, def.snippetField);
    const date = readField(item, def.dateField);
    sources.push({
      url,
      ...(typeof title === "string" && title.trim() !== "" ? { title: title.trim().slice(0, 300) } : {}),
      ...(typeof snippet === "string" && snippet.trim() !== "" ? { snippet: snippet.trim().slice(0, 800) } : {}),
      ...(typeof date === "string" && date.trim() !== "" ? { publishedAt: date.trim() } : {}),
    });
  }
  return sources;
}

/** Probed tool lists, keyed by endpoint + credential ref; a typo should cost one
 * probe, not one per search. */
const TOOL_CACHE = new Map();
const TOOL_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * Format a probed tool list for an error message.
 * @param {string[]} names - server-advertised tool names.
 * @returns {string} "available tools: a, b, c" or "" when the list is empty.
 */
export function describeAvailableTools(names) {
  const shown = names.slice(0, 8);
  if (shown.length === 0) return "";
  const more = names.length > shown.length ? ` (+${names.length - shown.length} more)` : "";
  return `available tools: ${shown.join(", ")}${more}`;
}

/**
 * Look up the tool names a custom endpoint advertises, with a short cache.
 * Never throws: a probe failure must not replace the original error.
 * @param {object} def - normalized custom backend.
 * @param {string|undefined} apiKey
 * @param {AbortSignal} signal
 * @param {object} options - carries the `listTools` injection point.
 * @returns {Promise<string>} formatted hint, or "" when nothing was learned.
 */
async function probeToolNames(def, apiKey, signal, options) {
  const key = `${def.endpoint}\u0000${def.authRef}`;
  const cached = TOOL_CACHE.get(key);
  if (cached !== undefined && Date.now() - cached.at < TOOL_CACHE_TTL_MS) return describeAvailableTools(cached.names);
  const listTools = typeof options.listTools === "function" ? options.listTools : mcpListTools;
  try {
    const extraHeaders = {
      ...(def.headers ?? {}),
      ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}),
    };
    const names = await listTools(def.endpoint, extraHeaders, signal, {
      skipInitialize: def.stateless,
      deadlineMs: def.timeoutMs,
    });
    TOOL_CACHE.set(key, { at: Date.now(), names });
    return describeAvailableTools(names);
  } catch {
    // The probe is best-effort advice; the original failure stays the message.
    return "";
  }
}

/**
 * Build one provider backend from a normalized custom declaration.
 * @param {object} def
 * @param {object} options
 * @param {() => Promise<string|undefined>} [options.resolveApiKey]
 * @param {typeof mcpListTools} [options.listTools] - injection point for tests.
 * @param {(endpoint: string) => Promise<string|undefined>} [options.checkEndpoint]
 *   runtime DNS guard; production wires the shared resolver check.
 * @returns {object}
 */
export function createCustomMcpBackend(def, options = {}) {
  const id = `custom:${def.id}`;
  const requiresKey = def.authRef !== "";
  const resolveApiKey = () => options.resolveApiKey?.();
  return {
    id,
    requiresCredential: requiresKey,
    requiresKey,
    resolveApiKey,
    custom: true,
    available() {
      return typeof def.endpoint === "string" && typeof def.tool === "string";
    },
    async search(request, signal, backendOpts, hooks) {
      throwIfSearchAborted(signal);
      if (typeof options.checkEndpoint === "function") {
        const endpointReason = await options.checkEndpoint(def.endpoint);
        if (endpointReason !== undefined) {
          throw new WebError(`Custom backend ${def.label}: ${endpointReason}`, "WEB_PROVIDER_ERROR");
        }
      }
      const apiKey = requiresKey ? await options.resolveApiKey?.() : undefined;
      if (requiresKey && !apiKey) {
        throw new WebError(`Custom backend ${def.label}: credential ${def.authRef} is not configured`, "WEB_PROVIDER_CREDENTIAL_MISSING");
      }
      const args = { [def.queryArg]: request.query };
      const limit = Math.max(1, Math.min(Number(request.maxResults) || 8, 100));
      if (def.limitArg !== "") args[def.limitArg] = limit;
      hooks?.recordRequest?.({ endpoint: def.endpoint, toolName: def.tool, body: args });
      const extraHeaders = {
        ...(def.headers ?? {}),
        ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}),
      };
      let result;
      try {
        result = await mcpCall(def.endpoint, def.tool, args, extraHeaders, signal, {
          skipInitialize: def.stateless,
          deadlineMs: def.timeoutMs,
        });
      } catch (error) {
        const detail = String(error?.message ?? "request failed");
        // A mistyped tool name is a configuration error the caller can fix, but
        // only if the message says what the server actually exposes. The MCP
        // layer already wraps this in a WebError, so the probe must run before
        // the typed error is re-thrown.
        if (isUnknownToolError(detail)) {
          const hint = await probeToolNames(def, apiKey, signal, options);
          throw new WebError(
            `Custom backend ${def.label}: ${detail}${hint === "" ? "" : ` — ${hint}`}`,
            "WEB_PROVIDER_ERROR",
            { cause: error },
          );
        }
        if (error instanceof WebError) throw error;
        throw new WebError(`Custom backend ${def.label}: ${detail}`, "WEB_PROVIDER_ERROR", { cause: error });
      }
      if (result?.isError === true) {
        const detail = mcpText(result).slice(0, 300);
        const hint = isUnknownToolError(detail)
          ? await probeToolNames(def, apiKey, signal, options)
          : "";
        throw new WebError(
          `Custom backend ${def.label}: ${detail}${hint === "" ? "" : ` — ${hint}`}`,
          "WEB_PROVIDER_ERROR",
        );
      }
      const sources = customSourcesFromResult(result, def, limit);
      hooks?.recordOutcome?.({ status: "success", count: sources.length });
      return { sources };
    },
  };
}
