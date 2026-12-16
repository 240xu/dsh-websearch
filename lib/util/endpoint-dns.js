/**
 * Runtime DNS guard for config-declared custom MCP endpoints.
 *
 * The static endpoint check rejects IP literals and private hostnames, but a
 * public-looking name such as localtest.me can still resolve to loopback. A
 * check at request time resolves the name and refuses any private address.
 * Resolution failures stay fail-open: deployments that rely on a proxy for DNS
 * must not be blocked when the local resolver cannot answer, and the transport
 * still fails on its own when the endpoint is unreachable.
 *
 * @module lib/util/endpoint-dns
 */

import { BlockList, isIP } from "node:net";
import { lookup } from "node:dns/promises";

const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4], ["255.255.255.255", 32],
]) {
  BLOCKED.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
  ["2001:db8::", 32], ["64:ff9b::", 96], ["2002::", 16],
]) {
  BLOCKED.addSubnet(network, prefix, "ipv6");
}

const LOOKUP_TIMEOUT_MS = 1500;

/**
 * Whether an IP address belongs to a loopback, private, link-local, CGNAT,
 * documentation, multicast, or reserved range. IPv4-mapped IPv6 is handled by
 * the block list's own mapping.
 *
 * @param {string} address - IPv4 or IPv6 literal.
 * @returns {boolean}
 */
export function isPrivateAddress(address) {
  if (typeof address !== "string") return false;
  const family = isIP(address);
  if (family === 4) return BLOCKED.check(address, "ipv4");
  if (family === 6) return BLOCKED.check(address, "ipv6");
  return false;
}

/** Default resolver: all addresses for a hostname. */
function defaultResolveHost(host) {
  return lookup(host, { all: true });
}

/** Bound the resolver so a stalled DNS server cannot hold a search open. */
function withTimeout(promise, timeoutMs) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve([]), timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }),
  ]);
}

/**
 * Reject a custom endpoint whose hostname resolves to a private or local
 * address. Static validation stays in `invalidEndpointReason`; this check only
 * adds the DNS answer. A resolver error, an empty answer, or a timeout returns
 * undefined (fail-open).
 *
 * @param {string} endpoint - candidate endpoint URL.
 * @param {{ resolveHost?: (host: string) => Promise<Array<{ address: string, family?: number }> | { address: string, family?: number }>, timeoutMs?: number }} [options]
 * @returns {Promise<string|undefined>} a reason, or undefined when allowed.
 */
export async function endpointDnsReason(endpoint, options = {}) {
  let parsed;
  try {
    parsed = new URL(String(endpoint));
  } catch {
    return undefined;
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  if (host === "") return undefined;
  if (host === "localhost" || host.endsWith(".localhost")) {
    return "endpoint host is local (loopback)";
  }
  if (isIP(host) !== 0) {
    return isPrivateAddress(host) ? "endpoint host is a private or local address" : undefined;
  }
  const resolveHost = typeof options.resolveHost === "function" ? options.resolveHost : defaultResolveHost;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : LOOKUP_TIMEOUT_MS;
  let records;
  try {
    records = await withTimeout(resolveHost(host), timeoutMs);
  } catch {
    return undefined;
  }
  const list = Array.isArray(records) ? records : records !== null && typeof records === "object" ? [records] : [];
  for (const record of list) {
    const address = typeof record === "string" ? record : record?.address;
    if (isPrivateAddress(address)) {
      return "endpoint host resolves to a private or local address";
    }
  }
  return undefined;
}
