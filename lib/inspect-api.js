/**
 * Discover endpoint: resolve an MCP server's tool list and result mapping.
 *
 * A custom search backend needs an endpoint, a tool name, and five field paths
 * that describe the *server's* response. Asking the user to type those was the
 * main reason a custom backend stayed configured-but-wrong. This route answers
 * them from the server itself.
 *
 * `POST /api/unified-search/mcp-inspect`
 *   body `{ endpoint?, server?, authRef?, tool?, sampleQuery?, timeoutMs? }`
 *   -> 200 `{ ok, endpoint, tools, truncated, stateless, tool?, mapping?, count?, note?, error? }`
 *   -> 400 `{ ok: false, error }` for a malformed body
 *   -> 503 `{ ok: false, error: 'admission unavailable' }` when the host fence fails
 *
 * `server` names a server configured in the host's MCP connectors; the route
 * resolves it through `deps.resolveServer` (the same lookup the provider uses)
 * so a card editing the connector-reference form can discover without retyping
 * the URL. Nothing is written: the card applies the answer to the pending form,
 * so a probe cannot change
 * configuration on its own.
 *
 * Probe cost is bounded: one listing and at most one tool call, each under the
 * request's timeout, and the credential (when `authRef` is set) is resolved
 * here and never echoed back.
 *
 * @module lib/inspect-api.js
 */
import { rejectionFor, rejectionBody } from "./trust.js";
import { inspectEndpoint } from "./custom/inspect.js";
import { readRequestBody } from "./util/read-body.js";
import { sanitizeDiagnostic } from "./util/redact.js";

const INSPECT_PATH = "/api/unified-search/mcp-inspect";
const MAX_BODY_BYTES = 8 * 1024;

/**
 * Register the (exact) inspect route on the late-mounted webServer.
 * @param {{ register?: (route: { kind: string, path: string, handler: Function }) => void }} ws
 * @param {{
 *   getConnection?: () => unknown,
 *   resolveApiKey?: (ref: string) => Promise<string|undefined>,
 *   resolveServer?: (name: string) => { ok: true, url: string, headers?: Record<string,string> } | { ok: false, error: string },
 *   checkEndpoint?: (endpoint: string) => Promise<string|undefined>,
 *   inspect?: Function,
 * }} deps
 * @returns {Function[]} disposers
 */
export function registerInspectRoute(ws, deps = {}) {
  if (!ws || typeof ws.register !== "function") return [];
  const disposer = ws.register({
    kind: "exact",
    path: INSPECT_PATH,
    handler: guarded(deps, (req, res) => {
      const url = new URL(String(req.url ?? "/"), "http://localhost");
      if (url.pathname !== INSPECT_PATH) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      if (req.method === "POST") return inspect(req, res, deps);
      res.setHeader("allow", "POST");
      sendJson(res, 405, { ok: false, error: "method not allowed (POST)" });
    }),
  });
  return typeof disposer === "function" ? [disposer] : [];
}

function guarded(deps, handler) {
  return (req, res) => {
    const rejection = rejectionFor(req, typeof deps.getConnection === "function" ? deps.getConnection() : undefined);
    if (rejection !== undefined) {
      sendJson(res, rejection, rejectionBody(rejection));
      return;
    }
    Promise.resolve()
      .then(() => handler(req, res))
      .catch((err) => sendJson(res, Number.isInteger(err?.status) ? err.status : 500, { ok: false, error: sanitize(err) }));
  };
}

async function inspect(req, res, deps) {
  const text = await readRequestBody(req, { maxBytes: MAX_BODY_BYTES });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    sendJson(res, 400, { ok: false, error: "body must be a JSON object" });
    return;
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    sendJson(res, 400, { ok: false, error: "body must be a JSON object" });
    return;
  }
  const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
  const server = typeof body.server === "string" ? body.server.trim() : "";
  if (endpoint === "" && server === "") {
    sendJson(res, 400, { ok: false, error: "endpoint or server is required" });
    return;
  }
  if (endpoint !== "" && server !== "") {
    sendJson(res, 400, { ok: false, error: "use either endpoint or server, not both" });
    return;
  }
  let resolved;
  if (server !== "") {
    resolved = typeof deps.resolveServer === "function" ? deps.resolveServer(server) : undefined;
    if (resolved === undefined || resolved.ok !== true) {
      const fallback = `no host MCP connector named "${server}"`;
      const reason = typeof resolved?.error === "string" && resolved.error !== ""
        ? sanitizeDiagnostic(resolved.error, 300) || fallback
        : fallback;
      sendJson(res, 400, { ok: false, error: reason });
      return;
    }
  }
  const run = typeof deps.inspect === "function" ? deps.inspect : inspectEndpoint;
  const request = resolved === undefined
    ? body
    : { ...body, endpoint: resolved.url, server: { url: resolved.url, headers: resolved.headers } };
  const outcome = await run(request, {
    resolveApiKey: typeof deps.resolveApiKey === "function" ? deps.resolveApiKey : undefined,
    checkEndpoint: typeof deps.checkEndpoint === "function" ? deps.checkEndpoint : undefined,
  });
  // A probe outcome is data, not a transport failure: the card renders the
  // message and keeps the draft. 503 stays reserved for the fence.
  sendJson(res, 200, sanitizeOutcome(outcome));
}

/** Redact free-text diagnostics in a discovery outcome without touching mapping fields. */
function sanitizeOutcome(outcome) {
  if (outcome === null || typeof outcome !== "object" || Array.isArray(outcome)) return outcome;
  const safe = { ...outcome };
  // The card consumes mapping/tool/status only; a connector endpoint may
  // contain host-resolved query parameters and must not be echoed to the
  // browser.
  delete safe.endpoint;
  if (safe.error !== undefined && safe.error !== null) {
    const raw = safe.error instanceof Error
      ? safe.error.message
      : (typeof safe.error === "object" && typeof safe.error.message === "string" ? safe.error.message : safe.error);
    safe.error = sanitizeDiagnostic(raw, 300);
  }
  if (typeof safe.stage === "string") safe.stage = sanitizeDiagnostic(safe.stage, 40);
  if (typeof safe.note === "string") safe.note = sanitizeDiagnostic(safe.note, 300);
  return safe;
}

function sendJson(res, status, payload) {
  if (res.writableEnded === true) return;
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(payload));
}

/** Fixed-shape diagnostics only: never echo credentials or raw error details. */
function sanitize(err) {
  return sanitizeDiagnostic(err, 160);
}
