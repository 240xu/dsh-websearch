/**
 * Fenced settings bridge for the browser settings card.
 *
 * The card needs three things from the host: the resolved value of every
 * field, the revision that guards concurrent saves, and a way to write path
 * ops back into the same profile entry the provider reads. On the 0.2.x
 * settings line there is no `settingsScope` client service and the settings
 * shell renders client slot sections only — so this module servers that data
 * over the plugin's own HTTP surface instead.
 *
 * Data flow: the host keeps plugin config in its `settings` service
 * (`SettingsForms.describe` / `mutate`, keyed by the profile entry id). This
 * route is a thin bridge to it: writes land in the volatile config entry the
 * provider resolves from on the next call, so there is no second store and no
 * out-of-band state. Mutations are validated against the plugin's own schema
 * here because the host only checks the volatile path, not the value shape.
 *
 * Both routes sit behind the host connection admission fence (the same
 * decision the kernel applies to its own `/api` routes, including the browser
 * auth cookie), so a LAN or tunnel page holding a valid session can save
 * settings, and nothing weaker than the app can.
 *
 *   GET  /api/unified-search/settings -> { ok, namespace, writable, revision,
 *                                          value, base, user, reason? }
 *   POST /api/unified-search/settings -> { ok } + fresh payload on success,
 *                                        409 { ok:false, code:'SETTINGS_CONFLICT' },
 *                                        400 { ok:false, code, field?, error },
 *                                        503 settings service unavailable.
 *
 * Writes are restricted to the fields the settings card renders. Profile-only
 * fields (endpoint/model overrides, `searxngBaseURLs`, `enabledBackends`) stay
 * out of the browser write surface; `enabledBackends` is accepted only for the
 * `unset` op that clears the override. Every error response carries a stable
 * `code` and, when one field is implicated, `field`:
 *   SETTINGS_INVALID_REQUEST, SETTINGS_INVALID_OP, SETTINGS_UNKNOWN_FIELD,
 *   SETTINGS_FIELD_NOT_ALLOWED, SETTINGS_INVALID_VALUE, SETTINGS_INVALID_REVISION,
 *   SETTINGS_CONFLICT, SETTINGS_READ_ONLY, SETTINGS_UNAVAILABLE,
 *   SETTINGS_WRITE_FAILED.
 *
 * Headless / CI profiles never mount `webServer`, so registration is skipped
 * and nothing here runs.
 *
 * @module lib/settings-api.js
 */
import { rejectionFor, rejectionBody } from "./trust.js";
import { findPluginRow } from "./util/namespace.js";
import { readRequestBody } from "./util/read-body.js";
import { sanitizeDiagnostic } from "./util/redact.js";

const SETTINGS_PATH = "/api/unified-search/settings";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_OPS = 64;

/**
 * Config fields the settings card can write: the 28 card controls plus the 15
 * per-backend enable toggles. Deployment endpoint/model/key-env overrides stay
 * profile-only; `enabledBackends` is unset-only below.
 */
export const CARD_EDITABLE_FIELDS = Object.freeze([
  // Global and model-facing controls.
  "intervention", "numResults", "concurrency", "backendTimeoutMs", "researchGuidance",
  "recency", "language", "safeSearch", "includeDomains", "excludeDomains",
  "dedupStrategy", "rerank", "resultTelemetry", "resultHeader",
  "cacheEnabled", "cacheTtl", "readerFallback", "readerBaseURL",
  "timeSensitiveCacheTtl", "breakerEnabled", "breakerThreshold", "breakerCooldownMs",
  "historyEnabled", "multiQueryEnabled", "deepCoverage", "deepseekApiEnabled",
  "tavilySearchDepth", "customBackends",
  // Per-backend switches (setToggle writes enable<Capitalized id>).
  "enableExa", "enableParallel", "enableDdg", "enableSearxng", "enableBrave",
  "enableTavily", "enableSerper", "enableMojeek", "enableDeepseek",
  "enableAnthropic", "enableOpenai", "enableArk", "enableFirecrawl",
  "enableTinyfish", "enablePerplexity",
]);
const CARD_EDITABLE = new Set(CARD_EDITABLE_FIELDS);
const UNSET_ONLY_FIELDS = new Set(["enabledBackends"]);
const STABLE_WRITE_CODES = new Set([
  "SETTINGS_INVALID_OP",
  "SETTINGS_UNKNOWN_FIELD",
  "SETTINGS_FIELD_NOT_ALLOWED",
  "SETTINGS_INVALID_VALUE",
]);

/**
 * Register the (exact) settings route on the late-mounted webServer.
 * @param {{ register?: (route: { kind: string, path: string, handler: Function }) => void }} ws
 * @param {{ getSettings: () => unknown, getConfig: () => unknown, getConnection?: () => unknown }} deps
 */
export function registerSettingsRoutes(ws, deps) {
  if (!ws || typeof ws.register !== "function") return [];
  const disposer = ws.register({
    kind: "exact",
    path: SETTINGS_PATH,
    handler: guarded(deps, (req, res) => {
      const url = new URL(String(req.url ?? "/"), "http://localhost");
      if (url.pathname !== SETTINGS_PATH) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      if (req.method === "GET" || req.method === "HEAD") {
        const payload = describe(deps);
        sendJson(res, payload.ok ? 200 : 503, payload);
        return;
      }
      if (req.method === "POST") {
        // Return the promise so guarded()'s catch handles write() failures
        // instead of leaving an unhandled rejection with no response.
        return write(req, res, deps);
      }
      res.setHeader("allow", "GET, HEAD, POST");
      sendJson(res, 405, { ok: false, error: "method not allowed (GET/POST)" });
    }),
  });
  return typeof disposer === "function" ? [disposer] : [];
}

/* ------------------------------------------------------------------ */
/* handlers                                                            */
/* ------------------------------------------------------------------ */

function guarded(deps, handler) {
  return (req, res) => {
    const connection = typeof deps.getConnection === "function" ? deps.getConnection() : undefined;
    const rejection = rejectionFor(req, connection);
    if (rejection !== undefined) {
      sendJson(res, rejection, rejectionBody(rejection));
      return;
    }
    // Without the host connection service there is no browser-auth verdict;
    // structural loopback checks alone must not authorize a state change.
    if (req.method === "POST" && (connection === undefined || connection === null)) {
      sendJson(res, 503, { ok: false, error: "settings writes require the host connection service" });
      return;
    }
    Promise.resolve()
      .then(() => handler(req, res))
      .catch((err) => {
        const status = err && Number.isInteger(err.status) ? err.status : 500;
        sendJson(res, status, errorPayload("SETTINGS_WRITE_FAILED", undefined, sanitize(err)));
      });
  };
}

/** Read the plugin's volatile form snapshot from the host settings service.
 * `revision` counts value changes, not write requests: setting a field to its
 * current value returns 200 without advancing it. Pass the returned revision
 * as expectedRevision on the next write for optimistic-concurrency checks. */
function describe(deps) {
  const settings = typeof deps.getSettings === "function" ? deps.getSettings() : undefined;
  if (settings === undefined || settings === null || typeof settings.describe !== "function") {
    return { ok: false, writable: false, reason: "settings-unavailable" };
  }
  let descriptors;
  try {
    descriptors = settings.describe();
  } catch {
    return { ok: false, writable: false, reason: "settings-unavailable" };
  }
  const view = findNamespace(descriptors);
  if (view === undefined) return { ok: false, writable: false, reason: "namespace-not-found" };
  let diagnostics;
  if (typeof deps.getDiagnostics === "function") {
    try {
      const live = deps.getDiagnostics();
      if (live !== undefined && live !== null && typeof live === "object") diagnostics = live;
    } catch {
      // Diagnostics are advisory; a failure must not hide the settings form.
    }
  }
  return {
    ok: true,
    namespace: view.ns,
    // A read-only seam must render the card read-only; the old hardcoded true
    // let controls stay editable and only failed after a write attempt.
    writable: settings.writable !== false,
    applies: view.applies,
    revision: view.revision,
    value: view.value,
    base: view.base,
    user: view.user,
    ...(diagnostics === undefined ? {} : { diagnostics }),
  };
}

/**
 * Locate the plugin's settings row. Delegates to the shared resolver so the
 * HTTP bridge and the provider resolve the same namespace in the same way.
 * @param {unknown} descriptors - `settings.describe()` output.
 * @returns {object|undefined} the matching row.
 */
function findNamespace(descriptors) {
  return findPluginRow(descriptors);
}

async function write(req, res, deps) {
  const type = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!type.includes("application/json")) {
    sendJson(res, 400, errorPayload("SETTINGS_INVALID_REQUEST", undefined, "content-type must be application/json"));
    return;
  }
  let body;
  try {
    body = JSON.parse(await readRequestBody(req, { maxBytes: MAX_BODY_BYTES }));
  } catch (err) {
    sendJson(res, err && Number.isInteger(err.status) ? err.status : 400, errorPayload(
      "SETTINGS_INVALID_REQUEST", undefined, sanitize(err) || "request body is not valid JSON",
    ));
    return;
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    sendJson(res, 400, errorPayload("SETTINGS_INVALID_REQUEST", undefined, "request body must be a JSON object"));
    return;
  }
  const wanted = Array.isArray(body.ops) ? body.ops : undefined;
  if (wanted === undefined || wanted.length === 0 || wanted.length > MAX_OPS) {
    sendJson(res, 400, errorPayload(
      "SETTINGS_INVALID_REQUEST", undefined, `ops must be a non-empty array of at most ${MAX_OPS} entries`,
    ));
    return;
  }
  const settings = typeof deps.getSettings === "function" ? deps.getSettings() : undefined;
  if (settings === undefined || settings === null || typeof settings.mutate !== "function") {
    sendJson(res, 503, errorPayload("SETTINGS_UNAVAILABLE", undefined, "settings service unavailable"));
    return;
  }
  if (settings.writable === false) {
    sendJson(res, 403, errorPayload("SETTINGS_READ_ONLY", undefined, "settings provider is read-only"));
    return;
  }
  const config = typeof deps.getConfig === "function" ? deps.getConfig() : undefined;
  const fields = config !== undefined && config !== null && config.dict !== undefined && config.dict !== null
    ? config.dict
    : {};
  const view = findNamespace(safeDescribe(settings));
  if (view === undefined) {
    sendJson(res, 503, errorPayload("SETTINGS_UNAVAILABLE", undefined, "settings namespace unavailable"));
    return;
  }
  if (body.expectedRevision !== undefined && !Number.isInteger(body.expectedRevision)) {
    sendJson(res, 400, errorPayload("SETTINGS_INVALID_REVISION", undefined, "expectedRevision must be an integer"));
    return;
  }
  const expected = body.expectedRevision;
  // Report a stale revision before field validation: otherwise a caller that
  // both lost a race and sent a bad value sees a misleading 400 and retries
  // forever. The host mutate() still performs the authoritative CAS below,
  // so a revision that changes between here and there remains covered.
  if (expected !== undefined && Number.isInteger(view.revision) && expected !== view.revision) {
    sendJson(res, 409, errorPayload("SETTINGS_CONFLICT", undefined, "settings changed elsewhere; reload and retry"));
    return;
  }
  const ops = [];
  for (const raw of wanted) {
    const parsed = validateOp(raw, fields);
    if (parsed !== null && typeof parsed === "object" && parsed.ok === false) {
      sendJson(res, 400, parsed);
      return;
    }
    ops.push(parsed);
  }
  try {
    await settings.mutate(view.ns, ops, expected);
  } catch (err) {
    const failure = classifyMutateError(err);
    sendJson(res, failure.status, failure.payload);
    return;
  }
  const payload = describe(deps);
  sendJson(res, payload.ok ? 200 : 503, payload);
}

/**
 * Shape-check one path op against the live schema. The host validates only
 * that the path is inside the volatile subtree; a wrong-typed value would be
 * written into the profile patch and break the entry's next reload, so the
 * value must be validated here.
 * @returns {object} the op to forward, or a structured error payload
 */
function validateOp(raw, fields) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return errorPayload("SETTINGS_INVALID_OP", undefined, "ops entries must be objects");
  }
  const op = raw.op === "set" || raw.op === "unset" ? raw.op : undefined;
  if (op === undefined) return errorPayload("SETTINGS_INVALID_OP", undefined, "unsupported op (expected set|unset)");
  const path = Array.isArray(raw.path) ? raw.path : undefined;
  if (path === undefined || path.length !== 1 || typeof path[0] !== "string" || path[0] === "") {
    return errorPayload("SETTINGS_INVALID_OP", undefined, "path must be a one-element array holding a field name");
  }
  const field = path[0];
  if (UNSET_ONLY_FIELDS.has(field) && op === "unset") return { op, path: [field] };
  if (!Object.hasOwn(fields, field)) return errorPayload("SETTINGS_UNKNOWN_FIELD", field, `unknown settings field "${field}"`);
  if (!CARD_EDITABLE.has(field)) {
    return errorPayload("SETTINGS_FIELD_NOT_ALLOWED", field, `field "${field}" is not editable from the settings card`);
  }
  if (op === "unset") return { op, path: [field] };
  if (!Object.hasOwn(raw, "value")) {
    return errorPayload("SETTINGS_INVALID_OP", field, `op "set" on "${field}" requires a value`);
  }
  const schema = fields[field];
  if (typeof schema !== "function") return errorPayload("SETTINGS_INVALID_VALUE", field, `field "${field}" is not writable`);
  let checked;
  try {
    checked = schema(raw.value);
  } catch {
    return errorPayload("SETTINGS_INVALID_VALUE", field, `invalid value for "${field}"`);
  }
  return { op, path: [field], value: checked };
}

function isConflict(err) {
  if (err === null || err === undefined) return false;
  if (typeof err === "object") {
    if (err.code === "SETTINGS_CONFLICT") return true;
    if (err.name === "SettingsConflictError") return true;
  }
  const message = typeof err === "object" && "message" in err ? String(err.message) : String(err);
  return /SETTINGS_CONFLICT/.test(message);
}

function isValidationError(err) {
  if (err === null || typeof err !== "object") return false;
  if (err.name === "ValidationError") return true;
  if (typeof err.code === "string" && err.code !== "SETTINGS_CONFLICT") {
    if (STABLE_WRITE_CODES.has(err.code)) return true;
    if (/^(?:SETTINGS_)?(?:INVALID|VALIDATION|FIELD)/i.test(err.code)) return true;
  }
  return false;
}

function errorField(err) {
  if (err === null || typeof err !== "object") return undefined;
  if (typeof err.field === "string" && err.field.length > 0 && err.field.length <= 120) return err.field;
  const rawPath = Array.isArray(err.options?.path) ? err.options.path
    : Array.isArray(err.path) ? err.path
      : typeof err.path === "string" ? [err.path] : undefined;
  if (rawPath !== undefined && rawPath.length > 0) {
    const joined = rawPath.map((part) => String(part)).join(".");
    if (joined.length > 0 && joined.length <= 160) return joined;
  }
  const message = typeof err.message === "string" ? err.message : "";
  const named = /(?:invalid value for|unknown settings field|Config field) "([^"]+)"/.exec(message);
  return named?.[1];
}

function classifyMutateError(err) {
  if (isConflict(err)) {
    return {
      status: 409,
      payload: errorPayload("SETTINGS_CONFLICT", undefined, "settings changed elsewhere; reload and retry"),
    };
  }
  const field = errorField(err);
  const message = err === null || err === undefined ? "" : (err instanceof Error ? err.message : String(err));
  const validation = isValidationError(err) || field !== undefined
    || /invalid value for|unknown settings field/i.test(message);
  if (validation) {
    const code = typeof err?.code === "string" && STABLE_WRITE_CODES.has(err.code)
      ? err.code
      : "SETTINGS_INVALID_VALUE";
    return { status: 400, payload: errorPayload(code, field, sanitize(err) || "settings write failed") };
  }
  return { status: 400, payload: errorPayload("SETTINGS_WRITE_FAILED", field, sanitize(err) || "settings write failed") };
}

function errorPayload(code, field, error) {
  return { ok: false, code, ...(field === undefined ? {} : { field }), error };
}

function safeDescribe(settings) {
  try {
    return settings.describe();
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ */
/* plumbing                                                            */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload) {
  if (res.writableEnded === true) return;
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(payload));
}

/** Fixed-shape diagnostics only: never echo header text or raw error details. */
function sanitize(err) {
  // Mutate errors can carry the profile path or an upstream key. The card is
  // authenticated, but it still must not display either.
  return sanitizeDiagnostic(err, 160);
}
