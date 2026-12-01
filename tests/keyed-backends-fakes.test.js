// tests/keyed-backends-fakes.test.js — the keyed backends against local fake APIs.
//
// These backends have never been called against the real services (no keys on this
// host), so their request and response shapes were only pinned by unit tests of the
// parse functions. This file drives the whole `search()` path against a local HTTP
// server: what goes on the wire (method, path, query, auth, body) and what a
// documented-shaped payload turns into, plus how a 429/402 maps onto the breaker's
// retry and quota fields.
//
// Run: node --test tests/keyed-backends-fakes.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  braveBackend, BRAVE_ENDPOINT,
} from "../lib/backends/brave.js";
import { serperBackend, SERPER_ENDPOINT } from "../lib/backends/serper.js";
import { tavilyBackend, TAVILY_ENDPOINT } from "../lib/backends/tavily.js";
import { mojeekBackend, MOJEEK_ENDPOINT } from "../lib/backends/mojeek.js";
import { perplexityBackend, PERPLEXITY_ENDPOINT } from "../lib/backends/perplexity.js";

const servers = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});

/**
 * Start a one-route fake API and record what arrived.
 *
 * @param {(req: http.IncomingMessage, body: string) => {status?: number, headers?: object, body: object|string}} reply
 *   what to answer; receives the parsed request.
 * @returns {Promise<{url: string, calls: object[]}>} the base URL and the recorded calls.
 */
async function fakeApi(reply, options = {}) {
  const calls = [];
  const expectedPath = options.path;
  const server = http.createServer((req, res) => {
    if (expectedPath !== undefined && req.url.split("?")[0] !== expectedPath) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"error":"wrong path"}');
      return;
    }
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const call = { method: req.method, url: req.url, headers: req.headers, body };
      calls.push(call);
      const answer = reply(call);
      const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
      res.writeHead(answer.status ?? 200, { "content-type": "application/json", ...(answer.headers ?? {}) });
      res.end(text);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${server.address().port}${options.path ?? "/search"}`, calls };
}

test("the default endpoints are the documented ones", () => {
  assert.equal(BRAVE_ENDPOINT, "https://api.search.brave.com/res/v1/web/search");
  assert.equal(SERPER_ENDPOINT, "https://google.serper.dev/search");
  assert.equal(TAVILY_ENDPOINT, "https://api.tavily.com/search");
  assert.equal(MOJEEK_ENDPOINT, "https://api.mojeek.com/search");
  assert.equal(PERPLEXITY_ENDPOINT, "https://api.perplexity.ai/search");
});

const options = (url) => ({ resolveApiKey: async () => "test-key", baseURL: url });
const run = (backend, url, request = {}) => backend.search(
  { query: "rust ownership", maxResults: 5, filters: {}, ...request },
  undefined,
  options(url),
  {},
);

test("brave: GET with q + X-Subscription-Token, parses web.results", async () => {
  const api = await fakeApi(() => ({
    body: {
      web: {
        results: [
          { url: "https://doc.rust-lang.org/book/", title: "The Book", description: "learn rust", age: "2024-03-01T00:00:00" },
          { url: "https://example.org/a", title: "A", description: "b", age: "3 days ago" },
          { title: "no url" },
        ],
      },
    },
  }));
  const result = await run(braveBackend, api.url);
  const [call] = api.calls;
  assert.equal(call.method, "GET");
  assert.match(call.url, /[?&]q=rust\+ownership|q=rust%20ownership/);
  assert.equal(call.headers["x-subscription-token"], "test-key");
  assert.deepEqual(result.sources.map((s) => s.url), ["https://doc.rust-lang.org/book/", "https://example.org/a"]);
  assert.equal(result.sources[0].snippet, "learn rust");
  assert.equal(result.sources[0].publishedAt, "2024-03-01T00:00:00", "an ISO age becomes publishedAt");
  assert.equal("publishedAt" in result.sources[1], false, "human-text age is not a date");
});

test("serper: POST google.serper.dev shape with X-API-KEY and organic+news", async () => {
  const api = await fakeApi((call) => {
    const body = JSON.parse(call.body);
    assert.equal(body.q, "rust ownership");
    assert.equal(body.num, 5);
    return {
      body: {
        organic: [{ link: "https://a.example/1", title: "A1", snippet: "s1" }, { link: "https://a.example/2", title: "A2" }],
        news: [{ link: "https://news.example/1", title: "N1" }],
      },
    };
  });
  const result = await run(serperBackend, api.url);
  assert.equal(api.calls[0].method, "POST");
  assert.equal(api.calls[0].headers["x-api-key"], "test-key");
  assert.deepEqual(result.sources.map((s) => s.url), ["https://a.example/1", "https://a.example/2", "https://news.example/1"]);
});

test("tavily: POST with Bearer auth and api_key, answer stays in content; slices snippet", async () => {
  const api = await fakeApi((call) => {
    const body = JSON.parse(call.body);
    assert.equal(body.query, "rust ownership");
    assert.equal(body.include_published_date, true, "the date field is opt-in");
    return {
      body: {
        answer: "Rust ownership is ...",
        results: [{
          url: "https://t.example/1",
          title: "T",
          content: "x".repeat(800),
          published_date: "Tue, 11 Mar 2025 17:00:00 GMT",
        }],
      },
    };
  });
  const result = await run(tavilyBackend, api.url);
  assert.equal(api.calls[0].headers.authorization, "Bearer test-key");
  assert.equal(result.content, "Rust ownership is ...", "the generated answer is content, not a fake source");
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].snippet.length, 500, "snippets are bounded");
  assert.equal(result.sources[0].publishedAt, "2025-03-11T17:00:00.000Z", "RFC 1123 from the vendor becomes ISO-8601");
});

test("mojeek: GET with api_key + t + date=1, pdate becomes ISO, the key is never recorded", async () => {
  // Mojeek documents `api_key` as a query parameter (no Authorization header), so
  // the key is necessarily in the URL — which is exactly why recordRequest must
  // not receive it.
  const api = await fakeApi(() => ({
    body: {
      response: {
        status: "OK",
        results: [
          { url: "https://m.example/1", title: "M", desc: "d", pdate: 1683244800, date: "Tue May 05 00:00:00 2023" },
          { url: "https://m.example/2", title: "N", desc: "e" },
        ],
      },
    },
  }), { path: "/search" });
  const recorded = [];
  const result = await mojeekBackend.search(
    { query: "rust ownership", maxResults: 5, filters: {} },
    undefined,
    options(api.url),
    { recordRequest: (entry) => recorded.push(entry) },
  );
  const [call] = api.calls;
  assert.equal(call.method, "GET");
  assert.equal(call.headers.authorization, undefined, "no Authorization header: the vendor does not accept one");
  const url = new URL(`http://127.0.0.1${call.url}`);
  assert.equal(url.searchParams.get("api_key"), "test-key");
  assert.equal(url.searchParams.get("t"), "5", "the vendor's result-count parameter is `t`");
  assert.equal(url.searchParams.get("date"), "1", "date=1 is required for the date fields to appear");
  assert.equal(url.searchParams.get("fmt"), "json");
  assert.equal(result.sources[0].publishedAt, "2023-05-05T00:00:00.000Z", "pdate is converted to ISO-8601");
  assert.equal("publishedAt" in result.sources[1], false, "no date means no publishedAt");
  assert.equal(JSON.stringify(recorded[0]).includes("test-key"), false, "the recorded endpoint carries no credential");
});

test("mojeek: a 200 body with an error status is a failure, not an empty result", async () => {
  const api = await fakeApi(() => ({
    body: { response: { status: "Access Denied: invalid key/password" } },
  }), { path: "/search" });
  await assert.rejects(run(mojeekBackend, api.url), (error) => {
    assert.equal(error.code, "WEB_PROVIDER_ERROR");
    assert.match(error.message, /Access Denied/);
    return true;
  });
});

test("perplexity: POST with query + max_results, non-http URLs are dropped", async () => {
  const api = await fakeApi((call) => {
    const body = JSON.parse(call.body);
    assert.equal(body.query, "rust ownership");
    assert.equal(typeof body.max_results, "number");
    return {
      body: {
        results: [
          { url: "https://p.example/1", title: "P", snippet: "s", date: "2024-06-06" },
          { url: "javascript:alert(1)" },
          { url: "ftp://p.example/x" },
        ],
      },
    };
  });
  const result = await run(perplexityBackend, api.url);
  assert.equal(api.calls[0].headers.authorization, "Bearer test-key");
  assert.deepEqual(result.sources.map((s) => s.url), ["https://p.example/1"]);
});

test("a 429 carries rateLimited + retryAfter so the breaker can cool the backend", async () => {
  const api = await fakeApi(() => ({ status: 429, headers: { "retry-after": "30" }, body: { error: "slow down" } }));
  await assert.rejects(run(serperBackend, api.url), (error) => {
    assert.equal(error.code, "RATE_LIMIT");
    assert.equal(error.status, 429);
    assert.equal(error.rateLimited, true);
    assert.equal(error.retryAfter, "30");
    return true;
  });
});

test("a 402 is a quota signal; a 403 is not (a bad key must not read as quota)", async () => {
  const quota = await fakeApi(() => ({ status: 402, body: { error: "pay" } }));
  await assert.rejects(run(braveBackend, quota.url), (error) => {
    assert.equal(error.code, "QUOTA");
    assert.equal(error.quota, true);
    return true;
  });
  const forbidden = await fakeApi(() => ({ status: 403, body: { error: "invalid key" } }));
  await assert.rejects(run(braveBackend, forbidden.url), (error) => {
    assert.equal(error.code, "WEB_PROVIDER_ERROR");
    assert.equal(error.quota, false);
    assert.equal(error.status, 403);
    return true;
  });
});

test("the request log never carries the credential", async () => {
  // `recordRequest` feeds the settings page's per-backend telemetry, so anything it
  // receives is displayed and persisted. Auth belongs in a header, never the payload.
  const cases = [
    [braveBackend, { body: { web: { results: [] } } }],
    [serperBackend, { body: { organic: [] } }],
    [tavilyBackend, { body: { results: [] } }],
    [mojeekBackend, { body: { response: { results: [] } } }],
    [perplexityBackend, { body: { results: [] } }],
  ];
  for (const [backend, answer] of cases) {
    const api = await fakeApi(() => answer);
    const recorded = [];
    await backend.search(
      { query: "rust ownership", maxResults: 3, filters: {} },
      undefined,
      options(api.url),
      { recordRequest: (entry) => recorded.push(entry) },
    );
    assert.equal(recorded.length, 1, `${backend.id} records exactly one request`);
    const serialized = JSON.stringify(recorded[0]);
    assert.equal(serialized.includes("test-key"), false, `${backend.id} must not record the credential`);
  }
});

test("a missing credential fails before any request is made", async () => {
  let dialed = 0;
  const api = await fakeApi(() => { dialed += 1; return { body: {} }; });
  await assert.rejects(
    serperBackend.search({ query: "x", maxResults: 3, filters: {} }, undefined, { baseURL: api.url }, {}),
    (error) => error.code === "WEB_PROVIDER_CREDENTIAL_MISSING",
  );
  assert.equal(dialed, 0, "no credential means no network call");
});
