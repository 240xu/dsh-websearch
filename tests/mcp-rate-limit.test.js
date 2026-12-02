// tests/mcp-rate-limit.test.js — how hosted MCP backends report limits, and
// what the diagnostic line is allowed to claim.
//
// Exa's anonymous tier rejects with HTTP 200 + `result._meta["ai.exa/rateLimited"]`
// + `isError: true`, not with a 429 status. The old classifier only matched the
// prose, so the telemetry line printed "rate-limited (HTTP 429)" for a status
// that never happened. Firecrawl's keyless wall also changed wording.
//
// Run: node --test tests/mcp-rate-limit.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { exaBackend, exaRateLimited, EXA_ENDPOINT } from "../lib/backends/exa.js";
import { failureLabel, keylessRejected } from "../lib/util/failure-label.js";
import { RATE_LIMIT_CODE } from "../lib/util/web-error.js";

let original;
afterEach(() => { if (original) { globalThis.fetch = original; original = undefined; } });

/** Replace global fetch with one JSON-RPC responder and record the request. */
function stubFetch(respond, seen = []) {
  original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), headers: { ...(init?.headers ?? {}) } });
    return respond(url, init);
  };
  return seen;
}

const okHeaders = { "content-type": "application/json" };

function rateLimitedBody() {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    result: {
      _meta: { "ai.exa/rateLimited": true },
      content: [{ type: "text", text: "You've hit Exa's free MCP rate limit. Create a free Exa account to get your own usage allowance and rate limits." }],
      isError: true,
    },
  });
}

function resultsBody() {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    result: { content: [{ type: "text", text: "Title: T\nURL: https://a.example/1\nPublished: N/A\n" }] },
  });
}

test("exaRateLimited reads the structured flag, not the prose", () => {
  assert.equal(exaRateLimited({ _meta: { "ai.exa/rateLimited": true } }), true);
  assert.equal(exaRateLimited({ _meta: {}, isError: true }), false);
  assert.equal(exaRateLimited({ isError: true }), false);
  assert.equal(exaRateLimited(undefined), false);
  assert.equal(exaRateLimited({ _meta: { "ai.exa/rateLimited": "true" } }), false, "a string flag is not the documented boolean");
});

test("a free-tier limit becomes a routable rate-limit error, and names the configured credential", async () => {
  for (const [opts, expected] of [
    [{ apiKeyEnv: "EXA_API_KEY" }, /EXA_API_KEY/],
    [{}, /configure an Exa API key/],
  ]) {
    stubFetch(() => new Response(rateLimitedBody(), { status: 200, headers: okHeaders }));
    const outcome = [];
    await assert.rejects(
      () => exaBackend.search({ query: "x", maxResults: 5, filters: {} }, undefined, opts, {
        recordOutcome: (o) => outcome.push(o),
      }),
      (err) => {
        assert.equal(err.code, RATE_LIMIT_CODE);
        assert.equal(err.rateLimited, true);
        assert.match(String(err.message), expected,
          "the hint must name the credential the deployment actually uses");
        return true;
      },
    );
    assert.equal(outcome[0].status, "error");
  }
});

test("the label says 'free tier' when no HTTP 429 exists anywhere", async () => {
  stubFetch(() => new Response(rateLimitedBody(), { status: 200, headers: okHeaders }));
  let message = "";
  try {
    await exaBackend.search({ query: "x", maxResults: 5, filters: {} }, undefined, {}, {});
  } catch (err) {
    message = String(err.message);
  }
  assert.notEqual(message, "");
  const label = failureLabel("exa", message, { rateLimited: true });
  assert.equal(label, "rate-limited (free tier)");
  assert.equal(label.includes("429"), false, "never fabricate a status the server did not send");
});

test("an Exa API key rides in x-api-key and never in the URL or the request log", async () => {
  const seen = stubFetch(() => new Response(resultsBody(), { status: 200, headers: okHeaders }));
  const recorded = [];
  const out = await exaBackend.search(
    { query: "x", maxResults: 5, filters: {} },
    undefined,
    { resolveApiKey: async () => "exa-secret" },
    { recordRequest: (entry) => recorded.push(entry) },
  );
  assert.equal(seen[0].url, EXA_ENDPOINT);
  assert.equal(seen[0].url.includes("exa-secret"), false, "the key must not ride in the query string");
  assert.equal(seen[0].headers["x-api-key"], "exa-secret");
  assert.equal(JSON.stringify(recorded).includes("exa-secret"), false, "the key must not be recorded");
  assert.equal(out.sources.length, 1, "the documented result blocks still parse");
});

test("without a key the request stays keyless (zero-config path is unchanged)", async () => {
  const seen = stubFetch(() => new Response(resultsBody(), { status: 200, headers: okHeaders }));
  await exaBackend.search({ query: "x", maxResults: 5, filters: {} }, undefined, { resolveApiKey: async () => undefined }, {});
  assert.equal(seen[0].headers["x-api-key"], undefined);
  assert.equal(seen[0].url, EXA_ENDPOINT);
});

test("a real HTTP 429 keeps the HTTP 429 label and the retry hint", async () => {
  stubFetch(() => new Response("Too Many Requests", { status: 429, headers: { "retry-after": "30" } }));
  await assert.rejects(
    () => exaBackend.search({ query: "x", maxResults: 5, filters: {} }, undefined, {}, {}),
    (err) => {
      assert.equal(err.status, 429);
      assert.equal(err.rateLimited, true);
      assert.equal(err.retryAfter, "30");
      return true;
    },
  );
  assert.equal(failureLabel("exa", "MCP tools/call API error (HTTP 429): Too Many Requests", { status: 429 }), "rate-limited (HTTP 429)");
});

test("Firecrawl's current keyless wall and the older wording both count as needs-a-key", () => {
  const current = "firecrawl returned an MCP error: You've reached Firecrawl's daily limit without an account. Sign up free for 1,000 credits a month";
  assert.equal(keylessRejected(new Error(current)), true);
  assert.equal(keylessRejected(new Error("Anonymous keyless access is unavailable")), true);
  assert.equal(keylessRejected(new Error("keyless access is unavailable")), true);
  // Exa's free tier is a self-clearing limit, not a permanent permission wall:
  // classifying it as keyless-rejected would poison the "all backends need a key"
  // branch for a user who just has to wait.
  assert.equal(keylessRejected(new Error("You've hit Exa's free MCP rate limit. Create a free Exa account")), false);
});

test("a generic 'rate limit' message without a status does not print HTTP 429", () => {
  assert.equal(failureLabel("exa", "backend returned rate limit exceeded"), "rate-limited (free tier)");
  assert.equal(failureLabel("brave", "HTTP 429 rate limit"), "rate-limited (HTTP 429)");
  assert.equal(failureLabel("brave", "Too Many Requests"), "rate-limited (HTTP 429)");
});
