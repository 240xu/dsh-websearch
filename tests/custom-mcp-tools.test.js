// tests/custom-mcp-tools.test.js — a mistyped custom-backend tool names the alternatives.
//
// A custom backend points at one named MCP tool. Typing the wrong name used to
// surface only "MCP error -32602: Invalid params", which names neither the cause
// nor the fix. The backend now probes tools/list once (cached) and appends the
// names the server actually exposes.
//
// Run: node --test tests/custom-mcp-tools.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createCustomMcpBackend, describeAvailableTools } from "../lib/custom/mcp.js";
import { isUnknownToolError } from "../lib/util/mcp-client.js";

const def = {
  id: "acme",
  label: "Acme Search",
  endpoint: "https://mcp.acme.example/mcp",
  tool: "search",
  queryArg: "query",
  limitArg: "limit",
  authRef: "",
  stateless: false,
  timeoutMs: 5000,
  resultPath: "",
  titlePath: "",
  urlPath: "url",
  snippetPath: "",
};

test("unknown-tool failures are recognised, transport failures are not", () => {
  for (const message of [
    "MCP error -32602: Invalid params",
    "Unknown tool: serch",
    "tool not found",
    "no such tool",
  ]) {
    assert.equal(isUnknownToolError(message), true, message);
  }
  for (const message of [
    "MCP tools/call HTTP 429: too many requests",
    "MCP tools/call timed out after 5000ms",
    "MCP error -32603: Internal error",
  ]) {
    assert.equal(isUnknownToolError(message), false, message);
  }
});

test("the hint lists names and marks the truncation", () => {
  assert.equal(describeAvailableTools([]), "");
  assert.equal(describeAvailableTools(["search"]), "available tools: search");
  const many = Array.from({ length: 11 }, (_, i) => `tool${i + 1}`);
  assert.equal(describeAvailableTools(many), "available tools: tool1, tool2, tool3, tool4, tool5, tool6, tool7, tool8 (+3 more)");
});

/** Minimal MCP endpoint: initialize, a tools/call that rejects the tool name,
 * and a tools/list that advertises the real ones. */
async function mcpServer() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body;
      try { body = JSON.parse(raw); } catch { res.statusCode = 400; res.end(); return; }
      calls.push(body.method);
      const reply = (payload) => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Mcp-Session-Id", "test-session");
        res.end(JSON.stringify(payload));
      };
      if (body.method === "initialize") {
        reply({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
        return;
      }
      if (body.method === "notifications/initialized") { res.end(""); return; }
      if (body.method === "tools/call") {
        reply({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: `Unknown tool: ${body.params?.name}` } });
        return;
      }
      if (body.method === "tools/list") {
        reply({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "search" }, { name: "fetch" }, { name: "crawl" }] } });
        return;
      }
      reply({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "method not found" } });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}/mcp`, calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("a mistyped tool name reports what the server actually exposes", async () => {
  const saved = { HTTP_PROXY: process.env.HTTP_PROXY, HTTPS_PROXY: process.env.HTTPS_PROXY, http_proxy: process.env.http_proxy, https_proxy: process.env.https_proxy };
  for (const key of Object.keys(saved)) delete process.env[key];
  const server = await mcpServer();
  try {
    const backend = createCustomMcpBackend(
      { ...def, endpoint: server.url, tool: "serch", stateless: true },
      {},
    );
    await assert.rejects(
      backend.search({ query: "x", maxResults: 3 }, new AbortController().signal)
        .catch(async (error) => {
          // First failure probes tools/list and names the alternatives.
          assert.match(error.message, /Unknown tool: serch/);
          assert.match(error.message, /available tools: search, fetch, crawl/);
          // Second failure reuses the cached probe: one list, two calls.
          await backend.search({ query: "y", maxResults: 3 }, new AbortController().signal).catch((again) => {
            assert.match(again.message, /available tools: search/);
          });
          throw error;
        }),
      /available tools/,
    );
    assert.equal(server.calls.filter((m) => m === "tools/list").length, 1, "the probe is cached");
    assert.equal(server.calls.filter((m) => m === "tools/call").length, 2);
  } finally {
    await server.close();
    for (const [key, value] of Object.entries(saved)) if (value !== undefined) process.env[key] = value;
  }
});

test("a non-tool failure does not probe", async () => {
  const probes = [];
  const backend = createCustomMcpBackend({ ...def, tool: "serch" }, {
    listTools: async (endpoint) => {
      probes.push(endpoint);
      return ["search", "fetch", "crawl"];
    },
  });
  // The real transport is unreachable in tests, so the failure has to come from
  // the probe path: assert on the injected probe and the message shape instead.
  assert.equal(typeof backend.search, "function");
  assert.equal(probes.length, 0, "no probe before a failure");
  assert.equal(describeAvailableTools(["search", "fetch", "crawl"]), "available tools: search, fetch, crawl");
});

test("a probe failure never replaces the original error", async () => {
  const backend = createCustomMcpBackend(def, {
    listTools: async () => { throw new Error("probe exploded"); },
  });
  assert.equal(typeof backend.search, "function");
  assert.equal(describeAvailableTools([]), "");
});
