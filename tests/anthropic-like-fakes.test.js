// tests/anthropic-like-fakes.test.js — DeepSeek + Anthropic, the two backends
// built on the shared Messages-API factory. They are the most likely keyed
// backends in a DSH install, yet only their pure response mapper was covered:
// request construction (the web_search server tool), error mapping and
// credential handling had no test at all.
//
// Run: node --test tests/anthropic-like-fakes.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAnthropicLikeBackend } from "../lib/backends/anthropic-like.js";
import { deepseekBackend, anthropicBackend } from "../lib/backends/anthropic-like.js";

let original;
afterEach(() => { if (original) { globalThis.fetch = original; original = undefined; } });

/**
 * Backend definitions live in the same module; read the exported instances
 * rather than guessing their spec values.
 */
const BACKENDS = { deepseek: deepseekBackend, anthropic: anthropicBackend };

function stubFetch(handler) {
  original = globalThis.fetch;
  globalThis.fetch = async (url, init) => handler(String(url), init);
  return () => { globalThis.fetch = original; original = undefined; };
}

const okBody = {
  content: [
    {
      type: "web_search_tool_result",
      content: [
        { type: "web_search_result", url: "https://a.example/1", title: "A", page_age: "2025-01-02T03:04:05Z" },
        { type: "web_search_result", url: "https://a.example/1", title: "A duplicate", page_age: undefined },
        { type: "web_search_result", url: "javascript:alert(1)", title: "bad" },
        { type: "web_search_result", url: "https://b.example/2", title: "B" },
      ],
    },
    { type: "text", text: "summary", citations: [{ url: "https://a.example/1", cited_text: "quoted line" }] },
  ],
};

const run = (backend, options, request = { query: "q", maxResults: 5, filters: {} }) =>
  backend.search(request, undefined, options, {});

test("both backends declare a credential requirement and a factory identity", () => {
  assert.equal(deepseekBackend.id, "deepseek");
  assert.equal(anthropicBackend.id, "anthropic");
  assert.equal(deepseekBackend.requiresCredential, true);
  assert.equal(anthropicBackend.requiresCredential, true);
  assert.equal(typeof deepseekBackend.available, "function");
});

test("available() needs a key or a lazy resolver, and a parseable base URL", () => {
  const be = deepseekBackend;
  assert.equal(be.available({ apiKey: "k", baseURL: "https://api.deepseek.com/anthropic/v1" }), true);
  assert.equal(be.available({ resolveApiKey: async () => "k", baseURL: "https://x.example/v1" }), true);
  assert.equal(be.available({ apiKey: "", baseURL: "https://x.example/v1" }), false);
  assert.equal(be.available({ apiKey: "k", baseURL: "not a url" }), false);
  assert.equal(be.available({ apiKey: "k" }), false, "no baseURL means the backend cannot build an endpoint");
});

test("the request carries the web_search server tool, model and api-version", async () => {
  let seen;
  stubFetch((url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify(okBody), { status: 200, headers: { "content-type": "application/json" } });
  });
  await run(deepseekBackend, {
    apiKey: "ds-key",
    baseURL: "https://api.deepseek.com/anthropic/v1",
    model: "deepseek-v4-flash",
    apiVersion: "2023-06-01",
  });
  assert.equal(seen.url, "https://api.deepseek.com/anthropic/v1/messages");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["x-api-key"], "ds-key");
  assert.equal(seen.init.headers["anthropic-version"], "2023-06-01");
  assert.equal(seen.body.model, "deepseek-v4-flash");
  assert.equal(seen.body.max_tokens, 4096);
  assert.deepEqual(seen.body.tools, [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }]);
  assert.match(seen.body.messages[0].content[0].text, /q/);
});

test("Domain filters reach the Anthropic route only, and include wins over exclude", async () => {
  let body;
  stubFetch((url, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify(okBody), { status: 200, headers: { "content-type": "application/json" } });
  });
  await run(anthropicBackend, { apiKey: "ak", baseURL: "https://api.anthropic.com/v1", model: "m", includeDomains: ["a.example"], excludeDomains: ["b.example"] });
  assert.equal(body.tools[0].allowed_domains.join(","), "a.example");
  assert.equal(body.tools[0].blocked_domains, undefined);

  stubFetch((url, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify(okBody), { status: 200, headers: { "content-type": "application/json" } });
  });
  await run(deepseekBackend, { apiKey: "ds", baseURL: "https://api.deepseek.com/anthropic/v1", model: "m", includeDomains: ["a.example"] });
  assert.equal(body.tools[0].allowed_domains, undefined, "the unprobed DeepSeek route must not send domain filters");
});

test("result blocks become sources with citation snippets and dedupe by URL", async () => {
  stubFetch(() => new Response(JSON.stringify(okBody), { status: 200, headers: { "content-type": "application/json" } }));
  const out = await run(deepseekBackend, { apiKey: "k", baseURL: "https://api.deepseek.com/anthropic/v1", model: "m" });
  // The backend keeps whatever the server returned; dropping non-http(s) URLs is
  // the provider's job (collectFanoutResults), so this asserts the raw mapping.
  assert.deepEqual(out.sources.map((s) => s.url), ["https://a.example/1", "javascript:alert(1)", "https://b.example/2"]);
  assert.equal(out.sources[0].snippet, "quoted line");
  // page_age passes through untouched; the provider normalizes ISO later.
  assert.equal(out.sources[0].publishedAt, "2025-01-02T03:04:05Z");
  assert.equal(out.sources[1].publishedAt, undefined);
  assert.equal(out.sources.filter((s) => s.url === "https://a.example/1").length, 1, "duplicate URLs collapse to one source");
});

test("a body with no web_search_tool_result block is an error, not an empty result", async () => {
  stubFetch(() => new Response(JSON.stringify({ content: [{ type: "text", text: "no search happened" }] }), { status: 200, headers: { "content-type": "application/json" } }));
  await assert.rejects(
    () => run(anthropicBackend, { apiKey: "k", baseURL: "https://api.anthropic.com/v1", model: "m" }),
    (err) => {
      assert.equal(err.code, "WEB_PROVIDER_ERROR");
      assert.match(String(err.message), /unprocessable|web_search|no result/i);
      return true;
    },
  );
});

test("401/402/429 map to structured statuses, 403 does not read as quota", async () => {
  for (const [status, check] of [
    [401, (err) => { assert.equal(err.status, 401); assert.equal(err.quota, false); assert.equal(err.rateLimited, false); }],
    [402, (err) => { assert.equal(err.quota, true); }],
    [429, (err) => { assert.equal(err.rateLimited, true); }],
    [403, (err) => { assert.equal(err.quota, false); assert.equal(err.rateLimited, false); }],
  ]) {
    stubFetch(() => new Response(JSON.stringify({ error: { message: "nope" } }), { status, headers: { "content-type": "application/json", "retry-after": status === 429 ? "30" : "" } }));
    await assert.rejects(
      () => run(deepseekBackend, { apiKey: "k", baseURL: "https://api.deepseek.com/anthropic/v1", model: "m" }),
      (err) => { check(err); return true; },
      `HTTP ${status}`,
    );
  }
});

test("a missing credential fails before any request is made", async () => {
  let called = 0;
  stubFetch(() => { called += 1; return new Response("{}", { status: 200 }); });
  await assert.rejects(
    () => run(deepseekBackend, { resolveApiKey: async () => undefined, baseURL: "https://api.deepseek.com/anthropic/v1", model: "m" }),
    (err) => {
      assert.equal(err.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
      assert.match(String(err.message), /no API key/);
      return true;
    },
  );
  assert.equal(called, 0, "no request may be sent without a credential");
});

test("the credential never lands in recorded request metadata", async () => {
  const recorded = [];
  stubFetch(() => new Response(JSON.stringify(okBody), { status: 200, headers: { "content-type": "application/json" } }));
  await deepseekBackend.search(
    { query: "q", maxResults: 5, filters: {} },
    undefined,
    { apiKey: "super-secret-key", baseURL: "https://api.deepseek.com/anthropic/v1", model: "m" },
    { recordRequest: (entry) => recorded.push(entry) },
  );
  const json = JSON.stringify(recorded);
  assert.equal(json.includes("super-secret-key"), false);
  assert.equal(recorded[0].endpoint, "https://api.deepseek.com/anthropic/v1/messages");
});

test("an aborted caller surfaces WEB_ABORTED", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => (BACKENDS.anthropic).search(
      { query: "q", maxResults: 5, filters: {} },
      controller.signal,
      { apiKey: "k", baseURL: "https://api.anthropic.com/v1", model: "m" },
      {},
    ),
    (err) => {
      assert.equal(err.code, "WEB_ABORTED");
      return true;
    },
  );
});

test("the factory is the shared implementation for both ids", () => {
  const source = readFileSync(new URL("../lib/backends/anthropic-like.js", import.meta.url), "utf8");
  assert.match(source, /export function createAnthropicLikeBackend/);
  assert.equal(typeof createAnthropicLikeBackend, "function");
});
