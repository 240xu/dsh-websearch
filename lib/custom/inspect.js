// custom/inspect.js — discover an MCP endpoint's contract before saving it.
//
// A custom-backend declaration includes response-shape field paths that the
// server owns rather than the user. This module answers "what does this
// endpoint actually expose" by listing tools and, once a tool is chosen,
// calling it once and reading the result: tool names, whether the server wants
// the session handshake, and the field paths a result array carries.
//
// Everything here is pure with injected transports so it is testable offline.

import { mcpCall, mcpListTools, mcpText } from "../util/mcp-client.js";
import { invalidEndpointReason, staticHeaders, readField } from "./mcp.js";
import { detectTextRecords } from "./text.js";
import { sanitizeDiagnostic } from "../util/redact.js";

const MAX_TOOLS = 64;
const DEFAULT_TIMEOUT_MS = 12_000;

/** Key order used when several item fields could serve a role. */
const TITLE_KEYS = ["title", "name", "headline", "label", "heading"];
const SNIPPET_KEYS = ["snippet", "description", "summary", "content", "text", "body", "abstract"];
const DATE_KEYS = ["publishedAt", "published", "pdate", "date", "publishedDate", "updated", "time"];
const URL_RE = /^https?:\/\//i;

/** Extract a bounded, redacted diagnostic from an upstream failure. */
function safeErrorDetail(error, fallback) {
  const raw = error instanceof Error
    ? error.message
    : (error !== null && typeof error === "object" && typeof error.message === "string" ? error.message : error);
  return sanitizeDiagnostic(raw, 300) || fallback;
}

/**
 * Read a dotted key path without evaluating expressions.
 * @param {unknown} value
 * @param {string} path
 * @returns {unknown}
 */
function readPath(value, path) {
  if (path === "") return value;
  let current = value;
  for (const part of String(path).split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    if (!Object.hasOwn(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

/** Join a parent path and a key. */
const joinPath = (base, key) => (base === "" ? key : `${base}.${key}`);

/** Pick the first item key that exists and holds a string. */
function pickKey(items, candidates, fallback) {
  for (const key of candidates) {
    if (items.some((item) => typeof readPath(item, key) === "string" && String(readPath(item, key)).trim() !== "")) {
      return key;
    }
  }
  // Accept any key that looks like the role, so servers outside the common
  // naming set still map: `headline` for a title, `excerpt` for a snippet.
  const byPattern = items
    .filter((item) => item !== null && typeof item === "object")
    .flatMap((item) => Object.keys(item));
  const patterns = {
    title: /^(title|name|headline|label|heading|subject)$/i,
    snippet: /(snippet|description|summary|content|text|abstract|excerpt)/i,
    date: /(date|published|pdate|updated|time)/i,
    url: /(url|link|href|uri|permalink)/i,
  };
  const wanted = candidates === TITLE_KEYS ? patterns.title
    : candidates === SNIPPET_KEYS ? patterns.snippet
      : candidates === DATE_KEYS ? patterns.date : patterns.url;
  const hit = byPattern.find((key) => wanted.test(key));
  return hit ?? fallback;
}

/** Item key holding an http(s) URL. */
function pickUrlKey(items, fallback) {
  for (const key of ["url", "link", "href", "uri", "permalink"]) {
    if (items.some((item) => typeof readPath(item, key) === "string" && URL_RE.test(String(readPath(item, key))))) return key;
  }
  const keys = items.filter((item) => item !== null && typeof item === "object").flatMap((item) => Object.keys(item));
  const hit = keys.find((key) => /(url|link|href|uri|permalink)/i.test(key)
    && items.some((item) => typeof readPath(item, key) === "string" && URL_RE.test(String(readPath(item, key)))));
  return hit ?? fallback;
}

/**
 * Find the array in a response that looks like a result list: objects carrying
 * an http(s) URL. Prefers the longest such array, then the shallowest path.
 * @param {unknown} payload
 * @returns {{ path: string, items: object[] }|undefined}
 */
export function findResultArray(payload) {
  const candidates = [];
  const visit = (node, path, depth) => {
    if (depth > 4 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      const objects = node.filter((item) => item !== null && typeof item === "object" && !Array.isArray(item));
      if (objects.length > 0 && objects.some((item) => Object.values(item)
        .some((value) => typeof value === "string" && URL_RE.test(value)))) {
        candidates.push({ path, items: objects, score: objects.length * 10 - depth });
      }
      for (const item of node.slice(0, 3)) visit(item, path, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(node)) visit(child, joinPath(path, key), depth + 1);
  };
  visit(payload, "", 0);
  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => b.score - a.score);
  // A path through a nested array cannot be read back by readField, which
  // only walks own properties. Reporting it made inspect claim a count the
  // saved backend would never produce; skip such candidates instead.
  for (const candidate of candidates) {
    if (candidate.path === "" || readField(payload, candidate.path) !== undefined) {
      return { path: candidate.path, items: candidate.items };
    }
  }
  return undefined;
}

/**
 * Derive the five mapping fields from one sample call result.
 * @param {unknown} payload - `structuredContent` or a parsed JSON text body.
 * @param {number} [sampleSize] - how many items to consider.
 * @returns {{ mapping: {resultsPath:string,urlField:string,titleField:string,snippetField:string,dateField:string}, count: number }|undefined}
 */
export function inferMapping(payload, sampleSize = 5) {
  const found = findResultArray(payload);
  if (found === undefined) return undefined;
  const items = found.items.slice(0, Math.max(1, sampleSize));
  const urlField = pickUrlKey(items, "url");
  const mapping = {
    resultsPath: found.path,
    urlField,
    titleField: pickKey(items, TITLE_KEYS, "title"),
    snippetField: pickKey(items, SNIPPET_KEYS, "snippet"),
    dateField: pickKey(items, DATE_KEYS, "date"),
  };
  const usable = items.filter((item) => {
    const value = readPath(item, urlField);
    return typeof value === "string" && URL_RE.test(value);
  });
  return { mapping, count: usable.length };
}

/**
 * Derive a mapping from either a JSON payload or a labeled-text rendering.
 *
 * Search servers split into two families: those that emit a JSON envelope and
 * those that render one record per labeled block. Both answer the same five
 * questions, so one mapping describes both — the field names are JSON keys in
 * the first case and line labels in the second, and `format` says which.
 *
 * @param {unknown} payload - parsed JSON, or the raw text when parsing failed.
 * @param {number} [sampleSize]
 * @returns {{ mapping: object, count: number }|undefined}
 */
export function inferAnyMapping(payload, sampleSize = 5) {
  if (typeof payload === "string") {
    const detected = detectTextRecords(payload, sampleSize);
    return detected === undefined ? undefined : { mapping: detected.mapping, count: detected.count };
  }
  return inferMapping(payload, sampleSize);
}

/**
 * The result payload of one MCP tool call, read the way the backend reads it.
 * @param {unknown} result
 * @returns {unknown}
 */
export function payloadOf(result) {
  const structured = result?.structuredContent;
  if (structured !== undefined) return structured;
  const text = mcpText(result) || "";
  if (text === "") return undefined;
  try { return JSON.parse(text); } catch { return text; }
}

/**
 * List tools, trying the stateless spelling first and the session handshake
 * second. A server that answers one mode usually rejects the other; the mode
 * that worked is the one the saved entry must use.
 * @param {object} deps - `{ listTools }` injection point.
 * @param {string} endpoint
 * @param {Record<string,string>|undefined} headers
 * @param {AbortSignal|undefined} signal
 * @param {number} deadlineMs
 * @returns {Promise<{ names: string[], stateless: boolean }>}
 */
async function listToolsEitherWay(deps, endpoint, headers, signal, deadlineMs) {
  const listTools = deps.listTools;
  let lastError;
  for (const stateless of [true, false]) {
    try {
      const names = await listTools(endpoint, headers ?? {}, signal, { skipInitialize: stateless, deadlineMs });
      return { names: Array.isArray(names) ? names : [], stateless };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * Inspect one endpoint: validate it, list tools, optionally call one and derive
 * the result mapping.
 *
 * @param {{ endpoint?: string, server?: { url: string, headers?: Record<string,string> }, tool?: string, authRef?: string, sampleQuery?: string, timeoutMs?: number }} request
 * @param {{ resolveApiKey?: () => Promise<string|undefined>, listTools?: typeof mcpListTools, callTool?: typeof mcpCall, checkEndpoint?: (endpoint: string) => Promise<string|undefined>, signal?: AbortSignal }} deps
 * @returns {Promise<object>} `{ ok, endpoint, tools, truncated, stateless, tool?, mapping?, count?, error? }`
 */
export async function inspectEndpoint(request, deps = {}) {
  const endpoint = String(request?.endpoint ?? "").trim();
  const reason = invalidEndpointReason(endpoint);
  if (reason !== undefined) return { ok: false, error: reason, stage: "endpoint" };
  if (typeof deps.checkEndpoint === "function") {
    const dnsReason = await deps.checkEndpoint(endpoint);
    if (dnsReason !== undefined) return { ok: false, error: dnsReason, stage: "endpoint" };
  }

  const headerCheck = staticHeaders(request?.server?.headers);
  if (headerCheck.error !== undefined) return { ok: false, error: headerCheck.error, stage: "endpoint" };

  const authRef = typeof request?.authRef === "string" ? request.authRef.trim() : "";
  if (authRef !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(authRef)) {
    return { ok: false, error: "authRef must be an env-style reference", stage: "endpoint" };
  }
  const apiKey = authRef === "" ? undefined : await deps.resolveApiKey?.();
  if (authRef !== "" && (apiKey === undefined || apiKey === "")) {
    return { ok: false, error: `credential ${authRef} is not configured`, stage: "credential" };
  }
  const headers = { ...(headerCheck.headers ?? {}), ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}) };

  const timeoutMs = Number.isFinite(request?.timeoutMs) && request.timeoutMs > 0
    ? Math.min(Math.max(Number(request.timeoutMs), 1_000), 30_000)
    : DEFAULT_TIMEOUT_MS;
  const signal = deps.signal ?? AbortSignal.timeout(timeoutMs);

  let listed;
  try {
    listed = await listToolsEitherWay({ listTools: deps.listTools ?? mcpListTools }, endpoint, headers, signal, timeoutMs);
  } catch (error) {
    return { ok: false, error: safeErrorDetail(error, "listing failed"), stage: "list" };
  }
  const tools = listed.names.slice(0, MAX_TOOLS);
  // A server that also exposes a fetch tool can serve web_fetch; naming it here
  // saves the operator from guessing the field value. It is a suggestion only:
  // the declaration has to opt in with fetchTool.
  const fetchToolSuggestion = tools.find((name) => /fetch|scrape|read|extract/i.test(name));
  const base = {
    ok: true, endpoint, tools, truncated: listed.names.length > tools.length, stateless: listed.stateless,
    ...(fetchToolSuggestion === undefined ? {} : { fetchToolSuggestion }),
  };
  if (tools.length === 0) return { ...base, note: "the endpoint advertises no tools" };

  const requested = typeof request?.tool === "string" ? request.tool.trim() : "";
  const tool = requested !== "" && tools.includes(requested)
    ? requested
    : tools.find((name) => /search|query|find/i.test(name)) ?? (tools.length === 1 ? tools[0] : undefined);
  if (requested !== "" && !tools.includes(requested)) {
    return { ...base, note: `the endpoint does not advertise tool "${requested}"` };
  }
  if (tool === undefined) return { ...base, note: "pick one of the advertised tools" };

  const query = typeof request?.sampleQuery === "string" && request.sampleQuery.trim() !== ""
    ? request.sampleQuery.trim()
    : "deepseek harness";
  const callTool = deps.callTool ?? mcpCall;
  try {
    const result = await callTool(endpoint, tool, { query, max_results: 5 }, headers, signal, {
      skipInitialize: listed.stateless,
      deadlineMs: timeoutMs,
    });
    const payload = payloadOf(result);
    const inferred = inferAnyMapping(payload);
    if (inferred === undefined) {
      return { ...base, tool, note: `tool "${tool}" returned no array of objects with an http(s) URL` };
    }
    return { ...base, tool, mapping: inferred.mapping, count: inferred.count };
  } catch (error) {
    return { ...base, tool, error: safeErrorDetail(error, "sample call failed"), stage: "call" };
  }
}
