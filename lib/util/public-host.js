/**
 * May this URL be handed to a third party?
 *
 * The raw fetcher deliberately reaches intranet and loopback hosts. Anything
 * that leaves the machine — the reader service, an MCP server's fetch tool —
 * must not, because a third party would learn those hostnames exist and would
 * be asked to reach addresses only this machine can use. The rule is shared by
 * every such hand-off so the invariant cannot be lost by adding a new one.
 *
 * @module lib/util/public-host
 */

/** Hostnames and address literals that never leave this machine. */
const PRIVATE_HOST_RE = /^(localhost|127(\.\d{1,3}){3}|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|169\.254(\.\d{1,3}){2}|0\.0\.0\.0|::1|fd[0-9a-f]{2}:|fe[89ab][0-9a-f]:)/;
const PRIVATE_SUFFIX_RE = /\.(local|internal|intranet|lan|home|corp|localdomain|home\.arpa)$/i;

/**
 * True only for a public, dotted DNS name served over http(s).
 *
 * A bare address literal is rejected even when it is public: a third party
 * gains nothing from it that it would not gain from the name, and rejecting
 * every literal keeps the rule simple enough to reason about.
 *
 * @param {URL} url - parsed target URL.
 * @returns {boolean}
 */
export function isPublicFetchTarget(url) {
  if (!(url instanceof URL)) return false;
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  if (host === "" || !host.includes(".")) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (PRIVATE_HOST_RE.test(host) || PRIVATE_SUFFIX_RE.test(host)) return false;
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return false;
  return true;
}
