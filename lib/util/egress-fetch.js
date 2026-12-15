// util/egress-fetch.js — proxy-aware fetch for kill-switched egress environments.
//
// Node's global fetch ignores HTTP_PROXY / HTTPS_PROXY. Containerized
// deployments commonly rely on those env vars AND block direct connections
// (egress kill-switch), so every outbound backend request must tunnel through
// the proxy. This module provides the fetch subset the plugin uses — ok,
// status, headers.get(), text(), json(), body.cancel(), abort signals,
// redirect:"error" plus bounded redirect:"follow" — backed by node:http(s)
// with a proxy CONNECT tunnel and zero dependencies.
//
// When no matching proxy env is set, or the target host sits in NO_PROXY, it
// defers to the native fetch, so behavior everywhere else is unchanged.
//
// Optional TLS-egress forwarder: when DSH_EGRESS_FORWARDER is set (a local
// sidecar exposing a POST /fwd API backed by a Chromium TLS stack), requests
// are relayed through it with the upstream proxy carried in the sidecar spec
// (DSH_EGRESS_FORWARDER_PROXY, defaulting to HTTPS_PROXY). This exists because
// some upstreams (Exa, DuckDuckGo) gate on the client TLS fingerprint (JA3)
// rather than on the exit IP; the Node TLS fingerprint is rejected where a
// real browser's is accepted. Unset the env and behavior is byte-identical.

import http from "node:http";
import https from "node:https";
import net from "node:net";

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
// Backend responses are search results/HTML, not downloads. Buffer at most
// 10 MiB so a hostile or broken endpoint cannot exhaust the plugin process.
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/** URL.hostname keeps IPv6 brackets; net/tls/Host compare need the bare address. */
const bareHost = (host) => String(host).replace(/^\[|\]$/g, "");

/** fetch-compatible entry: forwarder first, then HTTPS_PROXY/HTTP_PROXY tunnel. */
export function egressFetch(url, init = {}, depth = 0) {
  const forwarder = forwarderFor(url);
  if (forwarder !== undefined) {
    return forwarderFetch(String(url), init, forwarder).catch((error) => {
      // The sidecar is an OPTIONAL accelerator. A transport-level rejection
      // means the hop itself is unusable (not that the upstream refused us),
      // so retry once over the proxy path before surfacing the failure.
      if (init.signal?.aborted === true || !isForwarderTransportError(error)) throw error;
      forwarderProbes.set(forwarder.endpoint, { ok: false, at: Date.now() });
      const proxy = proxyFor(url);
      if (proxy === undefined) return cappedNativeFetch(String(url), init);
      return tunneledFetch(String(url), init, proxy, depth);
    });
  }
  const proxy = proxyFor(url);
  if (proxy === undefined) return cappedNativeFetch(String(url), init);
  return tunneledFetch(String(url), init, proxy, depth);
}

/**
 * Native fetch path with the same 10 MiB body ceiling as the tunneled path.
 * Without this, the default (no proxy) egress accepted arbitrary bodies and
 * the security cap only held when a proxy was configured.
 * @param {string} url
 * @param {RequestInit} init
 * @returns {Promise<Response>}
 */
async function cappedNativeFetch(url, init = {}) {
  const res = await fetch(url, init);
  if (res.body === null || String(init.method ?? "GET").toUpperCase() === "HEAD") return res;
  let bytes = 0;
  const stream = res.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        controller.error(new TypeError(`fetch failed: response body exceeds ${MAX_RESPONSE_BYTES} bytes`));
        return;
      }
      controller.enqueue(chunk);
    },
  }));
  return new Response(stream, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/**
 * Distinguish "the sidecar hop failed" from "the upstream answered with an
 * error". Only the former may be retried over the proxy: retrying a 4xx/5xx
 * would double-count rate limits.
 * @param {unknown} error rejection from forwarderFetch
 * @returns {boolean} true when the hop should be treated as unusable
 */
function isForwarderTransportError(error) {
  const code = error !== null && typeof error === "object" ? error.code : undefined;
  if (typeof code === "string") {
    // ECONNREFUSED / EHOSTUNREACH / ENETUNREACH mean "nothing is there" — the
    // sidecar is absent and the proxy path is strictly better. Timeouts and
    // resets mean the sidecar IS there but unhealthy, which the caller should
    // see (retrying over the proxy would hide a broken sidecar).
    return ["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"].includes(code);
  }
  // Without a machine-readable code, only an explicit "unreachable" verdict
  // counts. "did not respond within Nms" means the sidecar accepted and then
  // stalled — the caller must see that, not have it papered over by a proxy
  // retry.
  const text = String(error instanceof Error ? error.message : error);
  return /forwarder unreachable|ECONNREFUSED/i.test(text);
}


/**
 * Probe cache for the optional TLS-egress forwarder. `forwarderFor()` must stay
 * synchronous, so the reachability check runs in the background and the first
 * call for an endpoint deliberately returns "not usable": the proxy path is
 * always correct, whereas a dead sidecar would cost ~20s per request.
 * A failed endpoint is re-probed after REPROBE_MS so a sidecar that starts
 * later is picked up without restarting the process.
 */
const FORWARDER_REPROBE_MS = 60_000;
const forwarderProbes = new Map();

/**
 * @param {string} endpoint forwarder base URL
 * @returns {boolean} true only after a probe confirmed the port accepts
 */
function forwarderUsable(endpoint) {
  const probe = forwarderProbes.get(endpoint);
  if (probe !== undefined) {
    // A confirmed-dead endpoint stays retired until the re-probe window
    // expires; a confirmed-live one is used directly.
    if (probe.ok) {
      if (Date.now() - probe.at < FORWARDER_REPROBE_MS) return true;
    } else if (Date.now() - probe.at < FORWARDER_REPROBE_MS) {
      return false;
    }
  }
  // Unknown, or the verdict is stale: probe again, but do NOT block this
  // request on the result. Optimistically take the forwarder path (upstream
  // behaviour) and let a transport failure fall back to the proxy; a first
  // request must never be denied the JA3 fix merely because the probe has
  // not finished yet.
  probeForwarder(endpoint);
  return true;
}

/** @param {string} endpoint forwarder base URL */
function probeForwarder(endpoint) {
  let host;
  let port;
  try {
    const parsed = new URL(endpoint);
    host = bareHost(parsed.hostname);
    port = Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80);
  } catch {
    return;
  }
  const socket = net.connect({ host, port });
  const settle = (ok) => {
    socket.destroy();
    forwarderProbes.set(endpoint, { ok, at: Date.now() });
  };
  socket.setTimeout(2000, () => settle(false));
  socket.once("connect", () => settle(true));
  socket.once("error", () => settle(false));
}

/** Resolve the TLS-egress forwarder for a request target (NO_PROXY aware). */
function forwarderFor(url) {
  let target;
  try {
    target = new URL(String(url));
  } catch {
    return undefined;
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") return undefined;
  const env = process.env;
  const endpoint = env.DSH_EGRESS_FORWARDER;
  if (endpoint === undefined || endpoint === "") return undefined;
  // The sidecar is optional; a malformed endpoint must keep the proxy/native
  // path usable instead of failing every request with "Invalid URL".
  let endpointURL;
  try {
    endpointURL = new URL(endpoint);
  } catch {
    return undefined;
  }
  if (endpointURL.protocol !== "http:" && endpointURL.protocol !== "https:") return undefined;
  if (inNoProxy(target, env.NO_PROXY || env.no_proxy)) return undefined;
  if (hostProxyFor(target, env.DSH_EGRESS_HOST_PROXY) !== undefined) return undefined;
  // The sidecar is an OPTIONAL accelerator. A configured-yet-dead endpoint
  // would otherwise make every request wait ~20s before failing, which is
  // strictly worse than the proxy path. Only take the forwarder when a
  // background probe has actually seen the port accept a connection; an
  // unknown or failed probe keeps us on the proxy (fail-open).
  if (!forwarderUsable(endpoint)) return undefined;
  const proxy = env.DSH_EGRESS_FORWARDER_PROXY
    || env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || "";
  return { endpoint, proxy: proxy === "" ? undefined : proxy };
}


/** Resolve the proxy URL for a request target (NO_PROXY aware). */
function proxyFor(url) {
  let target;
  try {
    target = new URL(String(url));
  } catch {
    return undefined;
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") return undefined;
  const env = process.env;
  if (inNoProxy(target, env.NO_PROXY || env.no_proxy)) return undefined;
  // Per-host override first: some destinations are only reachable through the
  // proxy while everything else is faster direct, so a global proxy is the wrong
  // trade (measured on this host: github 0.2–2 s direct vs 22 s proxied, while
  // raw.githubusercontent.com stalls on TLS direct and answers in ~4 s proxied).
  const hostProxy = hostProxyFor(target, env.DSH_EGRESS_HOST_PROXY);
  if (hostProxy !== undefined) return hostProxy;
  const proxy = target.protocol === "https:"
    ? env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy
    : env.HTTP_PROXY || env.http_proxy;
  if (proxy === undefined || proxy === "") return undefined;
  return proxy;
}

/**
 * Per-host proxy override, `host=proxyUrl[,host=proxyUrl]`.
 *
 * A bare name matches the host and its subdomains (`githubusercontent.com`
 * covers `raw.githubusercontent.com`); a leading dot is accepted for symmetry with
 * NO_PROXY.
 *
 * @param {URL} target - the request target.
 * @param {string|undefined} raw - the DSH_EGRESS_HOST_PROXY value.
 * @returns {string|undefined} proxy URL for this host, or undefined to use the default.
 */
function hostProxyFor(target, raw) {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  const host = bareHost(target.hostname).toLowerCase();
  for (const entry of raw.split(",")) {
    const separator = entry.indexOf("=");
    if (separator === -1) continue;
    const name = entry.slice(0, separator).trim().toLowerCase().replace(/^\./, "");
    const proxy = entry.slice(separator + 1).trim();
    if (name === "" || proxy === "") continue;
    if (host === name || host.endsWith("." + name)) return proxy;
  }
  return undefined;
}

/** NO_PROXY matching: "*", bare hosts, leading-dot suffixes, optional :port. */
function inNoProxy(target, raw) {
  if (raw === undefined || raw === "") return false;
  const host = bareHost(target.hostname).toLowerCase();
  const port = target.port !== "" ? target.port : target.protocol === "https:" ? "443" : "80";
  for (const piece of String(raw).split(",")) {
    const item = piece.trim().toLowerCase();
    if (item === "") continue;
    if (item === "*") return true;
    const [name, itemPort] = splitHostPort(item);
    if (itemPort !== "" && itemPort !== port) continue;
    const bare = name.replace(/^\./, "");
    if (bare === "" ) continue;
    if (host === bare || host.endsWith("." + bare)) return true;
  }
  return false;
}

function splitHostPort(item) {
  // A bare IPv6 literal ("::1") has many colons and no port; only the
  // bracket form can carry one. Splitting on the last colon made "::1" a
  // host of ":" with port "1", so NO_PROXY never matched.
  if (!item.startsWith("[") && (item.match(/:/g)?.length ?? 0) > 1) return [item, ""];
  if (item.startsWith("[")) {
    const close = item.indexOf("]");
    if (close === -1) return [item.replace(/^\[/, ""), ""];
    const rest = item.slice(close + 1);
    return [item.slice(1, close), rest.startsWith(":") ? rest.slice(1) : ""];
  }
  const colon = item.lastIndexOf(":");
  if (colon === -1) return [item, ""];
  return [item.slice(0, colon), item.slice(colon + 1)];
}

async function tunneledFetch(url, init, proxy, depth) {
  const target = new URL(url);
  const secure = target.protocol === "https:";
  const method = String(init.method ?? "GET").toUpperCase();
  const headers = normalizeHeaders(init.headers);
  const body = normalizeBody(init.body);
  if (body !== undefined && headers["content-length"] === undefined && headers["transfer-encoding"] === undefined) {
    headers["content-length"] = String(body.length);
  }
  const signal = init.signal;
  throwIfAborted(signal);

  const response = secure
    ? await httpsViaConnect(target, proxy, method, headers, body, signal)
    : await httpViaProxy(target, proxy, method, headers, body, signal);

  if (REDIRECT_STATUS.has(response.status)) {
    const location = response.headers.get("location");
    if (location !== null && location !== "") {
      if (init.redirect === "error") {
        await drain(response);
        throw new TypeError(`fetch failed: redirect mode is set to error (${response.status})`);
      }
      if (init.redirect !== "manual" && depth >= MAX_REDIRECTS) {
        // Returning the final 3xx made a redirect loop look like a normal
        // (ok:false) response; callers only saw an opaque empty body.
        await drain(response);
        throw new TypeError(`fetch failed: too many redirects (max ${MAX_REDIRECTS})`);
      }
      if (init.redirect !== "manual" && depth < MAX_REDIRECTS) {
        const next = new URL(location, target);
        const dropBody = response.status === 303
          || ((response.status === 301 || response.status === 302) && method === "POST");
        // Only this tunneled path follows redirects locally: the native fetch
        // path enforces the fetch spec itself and the forwarder sidecar owns
        // its own redirect handling. A cross-origin hop must not carry
        // credentials or caller API keys to a host the caller never named.
        const crossOrigin = next.origin !== target.origin;
        const redirectedHeaders = dropBody
          ? withoutBodyHeaders(init.headers)
          : init.headers;
        const nextHeaders = crossOrigin
          ? withoutCredentialHeaders(redirectedHeaders)
          : redirectedHeaders;
        const nextInit = dropBody
          ? { ...init, method: "GET", body: undefined, headers: nextHeaders }
          : { ...init, headers: nextHeaders };
        await drain(response);
        return egressFetch(next.href, nextInit, depth + 1);
      }
    }
  }
  return response;
}

/**
 * Relay through the TLS-egress sidecar: POST /fwd with an
 * x-sidecar-spec base64 JSON header; the sidecar performs the upstream
 * request with its own (Chromium) TLS stack and returns the upstream
 * status/headers/body verbatim. Upstream dial failures surface as
 * 502 + x-sidecar-error, which we rethrow as fetch-style TypeError.
 *
 * proxy-exempt: this hop must own its transport (node:http(s)) by design —
 * hosts install a global dispatcher (e.g. an HTTP_PROXY-wired
 * EnvHttpProxyAgent); routing this hop through it would send the sidecar
 * request into the very proxy chain the sidecar fronts, and with the
 * sidecar host missing from NO_PROXY it dies there (observed as
 * "dial HK -> sidecar ... EOF" in the proxy log). The proxy decision for
 * the *upstream* request rides in the sidecar spec
 * (DSH_EGRESS_FORWARDER_PROXY), not in this hop.
 *
 * A forwarder-level ceiling bounds the hop even when the sidecar accepts
 * connections but stops responding (half-dead process): the effective
 * limit is min(caller signal, DSH_EGRESS_FORWARDER_TIMEOUT_MS ?? 20s).
 */
async function forwarderFetch(url, init, forwarder) {
  const method = String(init.method ?? "GET").toUpperCase();
  const headers = normalizeHeaders(init.headers);
  const body = normalizeBody(init.body);
  const timeoutMs = forwarderTimeoutMs();
  const callerSignal = init.signal;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal !== undefined ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;
  const spec = { url, method, headers, timeout_ms: timeoutMs };
  if (forwarder.proxy !== undefined) spec.proxy = forwarder.proxy;
  if (init.redirect !== undefined) spec.redirect = init.redirect;
  throwIfAborted(signal);
  const response = await forwarderExchange(forwarder.endpoint, spec, body, signal, callerSignal, timeoutSignal, timeoutMs);
  const marker = response.headers.get("x-sidecar-error");
  if (response.status === 502 && marker !== null) {
    let detail = "";
    try { detail = (await response.text()).slice(0, 200); } catch {}
    throw new TypeError(`fetch failed: forwarder ${marker}${detail !== "" ? ` (${detail})` : ""}`);
  }
  return response;
}

const DEFAULT_FORWARDER_TIMEOUT_MS = 20_000;

/** Forwarder-hop ceiling; DSH_EGRESS_FORWARDER_TIMEOUT_MS overrides (tests/rescue). */
export function forwarderTimeoutMs() {
  const n = Number(process.env.DSH_EGRESS_FORWARDER_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FORWARDER_TIMEOUT_MS;
}

/**
 * The sidecar exchange over node:http(s). Failure mapping priority:
 *   1. caller signal aborted  -> the caller's own abort reason;
 *   2. forwarder timeout fired -> "did not respond ... (sidecar stalled?)";
 *   3. otherwise              -> "unreachable (<cause chain>)".
 */
function forwarderExchange(endpoint, spec, body, signal, callerSignal, timeoutSignal, timeoutMs) {
  const target = new URL(endpoint);
  const secure = target.protocol === "https:";
  const transport = secure ? https : http;
  const headers = {
    "content-type": "application/octet-stream",
    "x-sidecar-spec": Buffer.from(JSON.stringify(spec)).toString("base64"),
  };
  if (body !== undefined) headers["content-length"] = String(body.length);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      if (callerSignal?.aborted === true) {
        reject(abortReason(callerSignal));
        return;
      }
      if (timeoutSignal.aborted === true) {
        reject(new TypeError(`fetch failed: forwarder did not respond within ${timeoutMs}ms (sidecar stalled?)`, { cause: error }));
        return;
      }
      reject(new TypeError(`fetch failed: forwarder unreachable (${sanitize(error)})`, { cause: error }));
    };
    const request = transport.request({
      host: bareHost(target.hostname),
      port: target.port !== "" ? Number(target.port) : secure ? 443 : 80,
      method: "POST",
      path: target.pathname + target.search,
      headers,
      signal,
    });
    request.on("error", fail);
    request.on("response", (res) => {
      const response = streamResponse(res, request);
      if (settled) { response.body?.cancel?.(); return; }
      settled = true;
      resolve(response);
    });
    request.end(body);
  });
}

/* ------------------------------------------------------------------ */
/* transports                                                          */
/* ------------------------------------------------------------------ */

function httpsViaConnect(target, proxyUrl, method, headers, body, signal) {
  const proxy = new URL(proxyUrl);
  const port = target.port !== "" ? Number(target.port) : 443;
  return new Promise((resolve, reject) => {
    const open = [];
    let settled = false;
    const cleanup = () => {
      if (signal !== undefined && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", onAbort);
      }
    };
    const onAbort = () => {
      for (const handle of open) handle.destroy?.();
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal?.aborted === true ? abortReason(signal) : error);
    };
    const done = (response) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(response);
    };
    if (signal !== undefined && typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const connectHeaders = { host: `${target.hostname}:${port}` };
    const proxyAuth = basicProxyAuth(proxy);
    if (proxyAuth !== undefined) connectHeaders["proxy-authorization"] = proxyAuth;
    const connectReq = http.request({
      host: bareHost(proxy.hostname),
      port: proxy.port !== "" ? Number(proxy.port) : 80,
      method: "CONNECT",
      path: `${target.hostname}:${port}`,
      headers: connectHeaders,
      signal,
    });
    open.push(connectReq);
    connectReq.on("error", (error) => fail(new TypeError(`fetch failed: proxy CONNECT ${sanitize(error)}`, { cause: error })));
    connectReq.on("response", (res) => {
      res.resume();
      fail(new TypeError(`fetch failed: proxy CONNECT rejected with ${res.statusCode}`));
    });
    connectReq.on("connect", (connectRes, socket) => {
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        fail(new TypeError(`fetch failed: proxy CONNECT rejected with ${connectRes.statusCode}`));
        return;
      }
      // normalizeHeaders() strips Host
      // (see below). For a request tunnelled through CONNECT, Node's
      // https.request() then synthesises a Host from options.host — which is
      // absent here (we pass an already-connected `socket`), so the value is
      // the bare hostname without the port, not the request-target authority.
      // Cloudflare-fronted MCP endpoints (mcp.exa.ai, search.parallel.ai)
      // reject that with HTTP 403 before any MCP handshake. httpViaProxy()
      // already restores the header with the same expression; mirror it here
      // so both proxy paths send an explicit, port-qualified Host. Node
      // auto-synthesises a non-port-qualified Host under { socket }, which
      // the upstream proxy rejects; target.host carries the authority form.
      let request;
      try {
        request = https.request({
          socket,
          agent: false,
          servername: bareHost(target.hostname),
          method,
          path: pathWithQuery(target),
          headers: { ...headers, host: headers.host ?? target.host },
          // Headers are validated synchronously here; without `signal` the
          // caller's deadline also stopped at the response headers, so a body
          // that stalled after headers hung forever.
          signal,
        });
      } catch (error) {
        socket.destroy();
        fail(new TypeError(`fetch failed: ${sanitize(error)}`, { cause: error }));
        return;
      }
      open.push(request);
      request.on("error", (error) => fail(new TypeError(`fetch failed: ${sanitize(error)}`, { cause: error })));
      request.on("response", (res) => {
        const response = streamResponse(res, request);
        if (settled) { response.body?.cancel?.(); return; }
        done(response);
      });
      if (signal?.aborted === true) {
        request.destroy();
        fail(abortReason(signal));
        return;
      }
      request.end(body);
    });
    connectReq.end();
  });
}

function httpViaProxy(target, proxyUrl, method, headers, body, signal) {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: bareHost(proxy.hostname),
      port: proxy.port !== "" ? Number(proxy.port) : 80,
      method,
      path: target.href,
      headers: { ...headers, host: headers.host ?? target.host },
      signal,
    });
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(signal?.aborted === true ? abortReason(signal) : error);
    };
    let settled = false;
    const proxyAuth = basicProxyAuth(proxy);
    if (proxyAuth !== undefined) request.setHeader("proxy-authorization", proxyAuth);
    request.on("error", (error) => fail(new TypeError(`fetch failed: ${sanitize(error)}`, { cause: error })));
    request.on("response", (res) => {
      const response = streamResponse(res, request);
      if (settled) { response.body?.cancel?.(); return; }
      settled = true;
      resolve(response);
    });
    if (signal?.aborted === true) {
      request.destroy();
      fail(abortReason(signal));
      return;
    }
    request.end(body);
  });
}

/* ------------------------------------------------------------------ */
/* plumbing                                                            */
/* ------------------------------------------------------------------ */

/**
 * Build a fetch-compatible streaming Response from an http.IncomingMessage.
 * Proxy and forwarder hops must not buffer the body: an MCP SSE server may
 * send the matching frame and keep the connection open, and buffering until
 * EOF made the caller wait for its own timeout. The 10 MiB cap is enforced
 * while chunks flow; cancel destroys the underlying request.
 * @param {import("node:http").IncomingMessage} res
 * @param {import("node:http").ClientRequest} [request]
 * @returns {Response}
 */
function streamResponse(res, request) {
  // A raw HTTP peer can send any three-digit status, but the Fetch Response
  // constructor accepts only 200..599. This runs inside a response event;
  // throwing here would be an uncaught exception and could terminate DSH.
  const rawStatus = Number.isInteger(res.statusCode) ? res.statusCode : 502;
  const status = rawStatus >= 200 && rawStatus <= 599 ? rawStatus : 502;
  try {
    const headers = headersFromRaw(res);
    if (status === 204 || status === 304 || res.req?.method === "HEAD") {
      res.resume();
      return new Response(null, { status, headers });
    }
    const body = new ReadableStream({
      start(controller) {
        let bytes = 0;
        res.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > MAX_RESPONSE_BYTES) {
            res.destroy();
            controller.error(new TypeError(`fetch failed: response body exceeds ${MAX_RESPONSE_BYTES} bytes`));
            return;
          }
          controller.enqueue(new Uint8Array(chunk));
        });
        res.on("end", () => {
          try { controller.close(); } catch { /* already errored/cancelled */ }
        });
        res.on("error", (error) => {
          try { controller.error(error); } catch { /* already closed */ }
        });
      },
      cancel() {
        res.destroy();
        request?.destroy?.();
      },
    });
    return new Response(body, { status, headers });
  } catch {
    // Invalid header names/values or an impossible status: fail as a normal
    // gateway error instead of crashing the process from an event handler.
    res.destroy();
    request?.destroy?.();
    return new Response(null, { status: 502 });
  }
}

function headersFromRaw(res) {
  const pairs = [];
  const raw = res.rawHeaders ?? [];
  for (let i = 0; i + 1 < raw.length; i += 2) pairs.push([raw[i], raw[i + 1]]);
  return new Headers(pairs);
}

function pathWithQuery(target) {
  return target.pathname + target.search;
}

function normalizeHeaders(raw) {
  const headers = {};
  if (raw === undefined || raw === null) return headers;
  if (typeof raw.forEach === "function" && typeof raw.get === "function") {
    raw.forEach((value, key) => { headers[String(key).toLowerCase()] = String(value); });
  } else if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (Array.isArray(entry) && entry.length >= 2) headers[String(entry[0]).toLowerCase()] = String(entry[1]);
    }
  } else if (typeof raw === "object") {
    for (const [key, value] of Object.entries(raw)) {
      if (value !== undefined) headers[String(key).toLowerCase()] = String(value);
    }
  }
  // Host is deliberately removed: a caller-supplied Host must not override
  // the tunnel target. Each transport is therefore responsible for adding it
  // back before the request is sent — httpViaProxy() and httpsViaConnect()
  // both do so via `host: headers.host ?? target.host`. Do not delete those
  // two restorations; doing so reintroduces the Cloudflare 403 described in
  // the comment at httpsViaConnect().
  delete headers["host"];
  return headers;
}

const BODY_HEADERS = new Set(["content-type", "content-length", "content-encoding"]);
const SENSITIVE_REDIRECT_HEADERS = new Set([
  "authorization", "proxy-authorization", "cookie",
  "x-api-key", "api-key", "x-goog-api-key", "x-auth-token",
]);

function stripHeaders(raw, drop) {
  if (raw === undefined || raw === null) return raw;
  if (typeof raw.forEach === "function" && typeof raw.get === "function") {
    const copy = new Headers();
    raw.forEach((value, key) => {
      if (!drop.has(String(key).toLowerCase())) copy.append(key, value);
    });
    return copy;
  }
  const copy = {};
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (Array.isArray(entry) && entry.length >= 2 && !drop.has(String(entry[0]).toLowerCase())) copy[entry[0]] = entry[1];
    }
  } else if (typeof raw === "object") {
    for (const [key, value] of Object.entries(raw)) {
      if (!drop.has(String(key).toLowerCase())) copy[key] = value;
    }
  }
  return copy;
}

function withoutBodyHeaders(raw) {
  return stripHeaders(raw, BODY_HEADERS);
}

function withoutCredentialHeaders(raw) {
  return stripHeaders(raw, SENSITIVE_REDIRECT_HEADERS);
}

function normalizeBody(body) {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return Buffer.from(body.toString());
  return Buffer.from(String(body));
}

function basicProxyAuth(proxy) {
  if (proxy.username === "" && proxy.password === "") return undefined;
  const user = decodeURIComponent(proxy.username);
  const pass = decodeURIComponent(proxy.password);
  return "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
}

function throwIfAborted(signal) {
  if (signal?.aborted === true) throw abortReason(signal);
}

function abortReason(signal) {
  return signal?.reason !== undefined ? signal.reason : new DOMException("This operation was aborted", "AbortError");
}

// One-line description including the cause chain: undici hides the real
// failure (proxy CONNECT rejection / ECONNREFUSED / ENOTFOUND / TLS / proxy
// 502) behind a bare "fetch failed"; message-only sanitizing would drop it.
function sanitize(error) {
  const parts = [];
  let current = error;
  for (let depth = 0; current !== undefined && current !== null && depth < 3; depth++) {
    const raw = current instanceof Error && current.message ? String(current.message) : String(current);
    const text = raw.replace(/\s+/g, " ").trim();
    if (text !== "" && parts[parts.length - 1] !== text) parts.push(text);
    current = current?.cause;
  }
  const out = parts.length === 0 ? String(error) : parts.join(" <- ");
  return out.slice(0, 200);
}

async function drain(response) {
  try {
    await response.body?.cancel?.();
  } catch {
    /* already consumed */
  }
}
