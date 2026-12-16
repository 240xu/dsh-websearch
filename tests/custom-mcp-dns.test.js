// tests/custom-mcp-dns.test.js — runtime DNS guard for config-declared custom MCP endpoints.
//
// The static endpoint check rejects IP literals and private hostnames, but a
// public-looking name such as localtest.me can still resolve to loopback. Each
// request path that sends the endpoint out asks a resolver first and refuses
// private answers; resolver failures stay fail-open so proxy-only DNS setups
// are not blocked when the local resolver cannot answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrivateAddress, endpointDnsReason } from "../lib/util/endpoint-dns.js";
import { normalizeCustomBackends, createCustomMcpBackend } from "../lib/custom/mcp.js";
import { buildMcpFetchers } from "../lib/custom/fetch.js";
import { inspectEndpoint } from "../lib/custom/inspect.js";

test("private address classification covers loopback, private, link-local and mapped IPv6", () => {
  for (const address of [
    "127.0.0.1", "10.2.3.4", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1",
    "::ffff:10.0.0.1", "fe80::1", "fc00::1", "fd12::1",
  ]) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
    assert.equal(isPrivateAddress(address), false, address);
  }
  assert.equal(isPrivateAddress("not-an-address"), false);
});

test("a hostname that resolves to a private address is rejected", async () => {
  const reason = await endpointDnsReason("https://localtest.me/mcp", {
    resolveHost: async () => [{ address: "127.0.0.1", family: 4 }],
  });
  assert.match(String(reason), /private|local/i);
  assert.equal(
    await endpointDnsReason("https://mcp.example.com/mcp", {
      resolveHost: async () => [{ address: "93.184.216.34", family: 4 }],
    }),
    undefined,
  );
  assert.equal(
    await endpointDnsReason("https://mcp.example.com/mcp", {
      resolveHost: async () => { const error = new Error("no such host"); error.code = "ENOTFOUND"; throw error; },
    }),
    undefined,
    "an unresolvable name stays fail-open",
  );
  assert.match(String(await endpointDnsReason("https://localhost/mcp", {})), /local|private/i);
  assert.match(String(await endpointDnsReason("https://127.0.0.1/mcp", {})), /private|local/i);
  assert.equal(await endpointDnsReason("not a url", {}), undefined);
  assert.equal(await endpointDnsReason("https://8.8.8.8/mcp", {}), undefined);
  assert.match(
    String(await endpointDnsReason("https://mcp.example.com/mcp", {
      resolveHost: async () => ({ address: "10.0.0.5", family: 4 }),
    })),
    /private|local/i,
    "a single resolver answer is accepted",
  );
  assert.equal(
    await endpointDnsReason("https://mcp.example.com/mcp", {
      resolveHost: () => new Promise(() => {}),
      timeoutMs: 10,
    }),
    undefined,
    "a stalled resolver times out fail-open",
  );
  assert.equal(
    await endpointDnsReason("https://mcp.example.com/mcp", { timeoutMs: 50 }),
    undefined,
    "the default resolver path stays fail-open for an unresolvable name",
  );
});

test("a custom MCP backend refuses an endpoint whose DNS resolves to loopback", async () => {
  const { defs, errors } = normalizeCustomBackends([{
    id: "team", label: "Team", endpoint: "https://mcp.example.com/mcp", tool: "search", enabled: true,
  }]);
  assert.deepEqual(errors, []);
  const checked = [];
  const backend = createCustomMcpBackend(defs[0], {
    checkEndpoint: async (endpoint) => {
      checked.push(endpoint);
      return "endpoint host resolves to a private or local address";
    },
  });
  await assert.rejects(
    backend.search({ query: "q", maxResults: 3 }, new AbortController().signal),
    (error) => error.code === "WEB_PROVIDER_ERROR" && /private or local address/.test(error.message),
  );
  assert.deepEqual(checked, ["https://mcp.example.com/mcp"]);
});

test("an MCP fetch extractor skips an endpoint that resolves privately", async () => {
  const { defs, errors } = normalizeCustomBackends([{
    id: "team", label: "Team", endpoint: "https://mcp.example.com/mcp",
    tool: "search", fetchTool: "fetch_page",
  }]);
  assert.deepEqual(errors, []);
  let called = 0;
  const [fetcher] = buildMcpFetchers(defs, {
    checkEndpoint: async () => "endpoint host resolves to a private or local address",
    callTool: async () => { called += 1; return {}; },
  });
  assert.equal(await fetcher.fetchText("https://example.com/page", new AbortController().signal), "");
  assert.equal(called, 0, "the private endpoint must not be contacted");
});

test("endpoint discovery refuses a privately resolving endpoint before listing tools", async () => {
  let touched = 0;
  const outcome = await inspectEndpoint({ endpoint: "https://mcp.example.com/mcp" }, {
    checkEndpoint: async () => "endpoint host resolves to a private or local address",
    listTools: async () => { touched += 1; return ["search"]; },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.stage, "endpoint");
  assert.match(String(outcome.error), /private or local address/);
  assert.equal(touched, 0, "no tool listing against a private endpoint");
});
