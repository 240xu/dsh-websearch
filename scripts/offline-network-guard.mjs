/**
 * Offline network guard preload for the test suite.
 *
 * Load with `node --import <this file>` (the `test:offline` runner injects it
 * through NODE_OPTIONS so spawned test children inherit it). Only loopback
 * hosts (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`) and Unix domain
 * sockets are allowed. Any other outbound connection, HTTP(S) request, fetch,
 * or DNS lookup/resolution fails before a socket or resolver is touched, with
 * an Error whose code is `ERR_OFFLINE_NETWORK_BLOCKED`.
 *
 * Environment switches:
 *   DSH_OFFLINE_GUARD=0|false|off  disable the guard (debugging only)
 *   DSH_OFFLINE_GUARD_LOG=<path>   append one JSON line per blocked attempt
 *
 * @module scripts/offline-network-guard
 */

import fs from "node:fs";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net, { BlockList, isIP } from "node:net";
import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";

const STATE_KEY = Symbol.for("dsh.offline-network-guard");
const ERROR_CODE = "ERR_OFFLINE_NETWORK_BLOCKED";

/**
 * Whether DSH_OFFLINE_GUARD explicitly turns the guard off.
 * @returns {boolean}
 */
function guardDisabled() {
  const value = String(process.env.DSH_OFFLINE_GUARD ?? "").trim().toLowerCase();
  return value === "0" || value === "false" || value === "off";
}

/**
 * Remove IPv6 brackets, a trailing dot, and a single-colon port suffix.
 * @param {unknown} raw - hostname or authority value.
 * @returns {string} normalized lowercase host, without brackets or port.
 */
function normalizeHost(raw) {
  let value = String(raw ?? "").trim();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end !== -1) value = value.slice(1, end);
  } else if (value !== "" && isIP(value) === 0) {
    const colon = value.indexOf(":");
    if (colon !== -1 && colon === value.lastIndexOf(":")) value = value.slice(0, colon);
  }
  return value.toLowerCase().replace(/\.+$/, "");
}

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

/**
 * Whether a host name or IP literal is allowed by the offline guard.
 * @param {unknown} raw - hostname or IP.
 * @returns {boolean}
 */
function isLoopbackHost(raw) {
  const host = normalizeHost(raw);
  if (host === "") return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const family = isIP(host);
  if (family === 4) return LOOPBACK.check(host, "ipv4");
  if (family === 6) return LOOPBACK.check(host, "ipv6");
  return false;
}

/**
 * Whether a socket/request option object names a Unix domain socket or an
 * already-open file descriptor (no new network destination).
 * @param {Record<string, unknown>} options
 * @returns {boolean}
 */
function usesLocalTransport(options) {
  if (options === null || typeof options !== "object") return false;
  if (options.fd !== undefined && options.fd !== null) return true;
  const path = options.socketPath ?? options.path;
  return typeof path === "string" && path.length > 0;
}

/**
 * Record one blocked attempt for runner diagnostics.
 * @param {string} kind - API or operation label.
 * @param {string} target - destination that was refused.
 * @returns {void}
 */
function recordBlocked(kind, target) {
  const state = globalThis[STATE_KEY];
  const entry = {
    kind,
    target,
    at: new Date().toISOString(),
    script: process.argv[1] ?? (process.argv[0] || null),
  };
  if (state && state.active) {
    const stack = new Error().stack;
    if (typeof stack === "string") {
      entry.stack = stack.split("\n").slice(2, 8).map((line) => line.trim());
    }
    state.blocked.push(entry);
    if (state.blocked.length > 100) state.blocked.splice(0, state.blocked.length - 100);
  }
  const logPath = process.env.DSH_OFFLINE_GUARD_LOG;
  if (typeof logPath === "string" && logPath !== "") {
    try {
      fs.appendFileSync(logPath, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
    } catch {
      // Logging is diagnostic only; it must never hide the blocked access.
    }
  }
}

/**
 * Build the rejection error and record the blocked destination.
 * @param {string} kind
 * @param {string} target
 * @returns {Error & { code: string }}
 */
function blockedError(kind, target) {
  recordBlocked(kind, target);
  const error = new Error(
    `offline network guard blocked ${kind} to ${target}; only loopback hosts and Unix sockets are allowed`,
  );
  error.code = ERROR_CODE;
  return error;
}

/**
 * Format a host/port for error messages.
 * @param {unknown} host
 * @param {unknown} port
 * @returns {string}
 */
function formatTarget(host, port) {
  const normalized = normalizeHost(host) || "localhost";
  const text = normalized.includes(":") ? `[${normalized}]` : normalized;
  return port !== undefined && port !== null && String(port) !== ""
    ? `${text}:${String(port)}`
    : text;
}

/**
 * Extract a connect destination from the overloaded net/tls argument forms.
 * Returns null when the call uses a Unix socket or an existing descriptor and
 * therefore cannot reach a remote host.
 * @param {unknown[]} args
 * @returns {{ host: unknown, port: unknown } | null}
 */
function connectTarget(args) {
  const first = args[0];
  if (first !== null && typeof first === "object") {
    if (usesLocalTransport(first)) return null;
    if (first.socket !== undefined && first.socket !== null) return null;
    const host = first.host ?? first.hostname ?? "localhost";
    return { host, port: first.port };
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return null;
  let host;
  let port;
  if (typeof first === "number" || typeof first === "string") port = Number(first);
  for (const arg of args.slice(1)) {
    if (typeof arg === "string") {
      if (!/^\d+$/.test(arg)) host = arg;
      continue;
    }
    if (arg !== null && typeof arg === "object" && !Array.isArray(arg)) {
      if (usesLocalTransport(arg)) return null;
      if (arg.socket !== undefined && arg.socket !== null) return null;
      if (arg.host !== undefined) host = arg.host;
      else if (arg.hostname !== undefined && host === undefined) host = arg.hostname;
      if (arg.port !== undefined) port = arg.port;
    }
  }
  return { host: host ?? "localhost", port };
}

/**
 * Extract the destination from the overloaded http(s).request/get arguments.
 * Returns null for a Unix socket request.
 * @param {unknown[]} args
 * @returns {{ host: unknown, port: unknown } | null}
 */
function httpTarget(args) {
  const first = args[0];
  let base = {};
  if (typeof first === "string" || first instanceof URL) {
    try {
      const parsed = first instanceof URL ? first : new URL(first);
      base = { hostname: parsed.hostname, port: parsed.port || undefined };
    } catch {
      base = {};
    }
  } else if (first !== null && typeof first === "object") {
    base = first;
  }
  const extra = args[1] !== null && typeof args[1] === "object" && !Array.isArray(args[1]) ? args[1] : null;
  const options = extra === null ? base : { ...base, ...extra };
  if (usingUnixSocket(options)) return null;
  const host = options.hostname ?? options.host ?? "localhost";
  return { host, port: options.port };
}

/**
 * @param {Record<string, unknown>} options
 * @returns {boolean}
 */
function usingUnixSocket(options) {
  if (options === null || typeof options !== "object") return false;
  const socketPath = options.socketPath;
  return typeof socketPath === "string" && socketPath.length > 0;
}

/**
 * Extract a URL string from a fetch input.
 * @param {unknown} input
 * @returns {string | null}
 */
function fetchUrl(input) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (input !== null && typeof input === "object" && typeof input.url === "string") return input.url;
  return null;
}

/**
 * Guard a URL-bearing operation (fetch/WebSocket/http2).
 * @param {string} kind
 * @param {string} rawUrl
 * @param {boolean} reject - return Promise.reject instead of throwing.
 * @returns {Promise<never> | undefined}
 */
function checkUrl(kind, rawUrl, reject) {
  let parsed;
  try {
    parsed = new URL(rawUrl, "http://localhost/");
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return undefined;
  }
  if (isLoopbackHost(parsed.hostname)) return undefined;
  const error = blockedError(kind, formatTarget(parsed.hostname, parsed.port));
  if (reject) return Promise.reject(error);
  throw error;
}

/**
 * Wrap a net/tls connect-style function.
 * @param {string} kind
 * @param {Function} original
 * @returns {Function}
 */
function wrapConnect(kind, original) {
  return function guardedConnect(...args) {
    const target = connectTarget(args);
    if (target !== null && !isLoopbackHost(target.host)) {
      throw blockedError(kind, formatTarget(target.host, target.port));
    }
    return original.apply(this, args);
  };
}

/**
 * Wrap an http(s).request/get function.
 * @param {string} kind
 * @param {Function} original
 * @returns {Function}
 */
function wrapHttp(kind, original) {
  return function guardedHttp(...args) {
    const target = httpTarget(args);
    if (target !== null && !isLoopbackHost(target.host)) {
      throw blockedError(kind, formatTarget(target.host, target.port));
    }
    return original.apply(this, args);
  };
}

/**
 * Wrap a callback-style DNS function.
 * @param {string} kind
 * @param {Function} original
 * @returns {Function}
 */
function wrapDnsCallback(kind, original) {
  return function guardedDnsCallback(...args) {
    const host = args[0];
    if (isLoopbackHost(host)) return original.apply(this, args);
    const error = blockedError(kind, formatTarget(host));
    const callback = args[args.length - 1];
    if (typeof callback === "function") {
      process.nextTick(() => callback(error));
      return undefined;
    }
    throw error;
  };
}

/**
 * Wrap a promise-based DNS function.
 * @param {string} kind
 * @param {Function} original
 * @returns {Function}
 */
function wrapDnsPromise(kind, original) {
  return function guardedDnsPromise(...args) {
    const host = args[0];
    if (isLoopbackHost(host)) return original.apply(this, args);
    return Promise.reject(blockedError(kind, formatTarget(host)));
  };
}

/**
 * Install the guard and patch Node's outbound network entry points.
 * @returns {void}
 */
function install() {
  const state = {
    active: true,
    code: ERROR_CODE,
    blocked: [],
    installedAt: new Date().toISOString(),
  };
  Object.defineProperty(globalThis, STATE_KEY, {
    value: state,
    configurable: true,
    enumerable: false,
    writable: false,
  });

  // net / tls connections (also covers http.Agent and proxy tunnels).
  net.connect = wrapConnect("net.connect", net.connect);
  net.createConnection = wrapConnect("net.createConnection", net.createConnection);
  const originalSocketConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedSocketConnect(...args) {
    const target = connectTarget(args);
    if (target !== null && !isLoopbackHost(target.host)) {
      throw blockedError("net.Socket.connect", formatTarget(target.host, target.port));
    }
    return originalSocketConnect.apply(this, args);
  };
  tls.connect = wrapConnect("tls.connect", tls.connect);

  // HTTP(S) clients.
  http.request = wrapHttp("http.request", http.request);
  http.get = wrapHttp("http.get", http.get);
  https.request = wrapHttp("https.request", https.request);
  https.get = wrapHttp("https.get", https.get);

  // Global fetch (native undici path).
  if (typeof globalThis.fetch === "function") {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = function guardedFetch(input, init) {
      const url = fetchUrl(input);
      if (url !== null) {
        const rejection = checkUrl("fetch", url, true);
        if (rejection !== undefined) return rejection;
      }
      return originalFetch.call(this, input, init);
    };
  }

  // WebSocket, when the runtime exposes it.
  if (typeof globalThis.WebSocket === "function") {
    const OriginalWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = new Proxy(OriginalWebSocket, {
      construct(target, args, newTarget) {
        checkUrl("WebSocket", String(args[0]), false);
        return Reflect.construct(target, args, newTarget);
      },
    });
  }

  // DNS lookup and resolution (callback + promise APIs and Resolver instances).
  dns.lookup = wrapDnsCallback("dns.lookup", dns.lookup);
  dns.lookupService = wrapDnsCallback("dns.lookupService", dns.lookupService);
  dnsPromises.lookup = wrapDnsPromise("dns.promises.lookup", dnsPromises.lookup);
  dnsPromises.lookupService = wrapDnsPromise("dns.promises.lookupService", dnsPromises.lookupService);
  for (const name of [
    "resolve", "resolve4", "resolve6", "resolveAny", "resolveCaa", "resolveCname",
    "resolveMx", "resolveNaptr", "resolveNs", "resolvePtr", "resolveSoa",
    "resolveSrv", "resolveTlsa", "resolveTxt", "reverse",
  ]) {
    if (typeof dns[name] === "function") dns[name] = wrapDnsCallback(`dns.${name}`, dns[name]);
    if (typeof dnsPromises[name] === "function") {
      dnsPromises[name] = wrapDnsPromise(`dns.promises.${name}`, dnsPromises[name]);
    }
  }
  for (const [label, ResolverClass, promiseStyle] of [
    ["dns.Resolver", dns.Resolver, false],
    ["dns.promises.Resolver", dnsPromises.Resolver, true],
  ]) {
    if (typeof ResolverClass !== "function") continue;
    const prototype = ResolverClass.prototype;
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (!/^resolve|^reverse/.test(name) || typeof prototype[name] !== "function") continue;
      prototype[name] = promiseStyle
        ? wrapDnsPromise(`${label}.${name}`, prototype[name])
        : wrapDnsCallback(`${label}.${name}`, prototype[name]);
    }
  }

  // Update ESM named-import bindings for the patched builtin modules.
  syncBuiltinESMExports();
}

if (globalThis[STATE_KEY] === undefined) {
  if (guardDisabled()) {
    Object.defineProperty(globalThis, STATE_KEY, {
      value: { active: false, code: ERROR_CODE, blocked: [], reason: "DSH_OFFLINE_GUARD disabled" },
      configurable: true,
      enumerable: false,
      writable: false,
    });
  } else {
    install();
  }
}
