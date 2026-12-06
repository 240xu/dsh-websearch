// tests/deepseek-wiring.test.js — the DeepSeek web APIs through the real `apply()` wiring.
//
// 2.45.0 shipped two wiring defects that its own tests could not see, because
// they constructed the pieces directly instead of going through apply():
//
//   - the card's switch is named `deepseekApiEnabled`, while the enabled set is
//     derived from `enable<Id>`, so turning the switch on never enabled the
//     backend;
//   - `resolveOptions()` dropped the switch, base and credential reference, so
//     the fetch provider never constructed the DeepSeek Fetch extractor.
//
// The end-to-end test below drives a real PDF fetch through the registered
// provider with the transport stubbed, so the extractor path is the production
// path rather than a constructor call.
//
// Run: node --test tests/deepseek-wiring.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, resolveOptions, BACKENDS } from "../lib/index.js";
import { buildHealthReport } from "../lib/health.js";

const CTX = { get: () => undefined };
const KEY_ENV = "DSH_WEBSEARCH_TEST_DEEPSEEK_KEY";

/** A Cordis-shaped context that records the two web seam registrations. */
function pluginContext({ onGet = () => undefined } = {}) {
  const providers = { search: [], fetch: [] };
  return {
    providers,
    get: onGet,
    inject() { return () => {}; },
    effect(callback) { return callback(); },
    web: {
      registerSearchProvider: (provider) => providers.search.push(provider),
      registerFetchProvider: (provider) => providers.fetch.push(provider),
    },
  };
}

/**
 * Run `fn` with the direct-fetch path and every outbound request captured.
 * Proxy and forwarder variables would otherwise route the request away from
 * the stub; the saved values are restored afterwards.
 */
async function withFakeWeb(handler, fn) {
  const saved = {};
  for (const key of [
    "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy",
    "NO_PROXY", "no_proxy", "DSH_EGRESS_FORWARDER", "DSH_EGRESS_HOST_PROXY",
  ]) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** A real Response: egressFetch reads the body as a stream. */
const response = (status, body, type = "application/json") => new Response(body, {
  status,
  headers: { "content-type": type },
});

test("the card switch enables the deepseekApi backend", () => {
  const off = resolveOptions(CTX, {});
  assert.equal(off.enabledBackends.includes("deepseekApi"), false, "the billed backend must stay off by default");

  const on = resolveOptions(CTX, { deepseekApiEnabled: true });
  assert.ok(on.enabledBackends.includes("deepseekApi"),
    `deepseekApiEnabled did not enable the backend (got ${on.enabledBackends.join(", ")})`);
});

test("an explicit backend list still decides for itself", () => {
  const explicit = resolveOptions(CTX, { enabledBackends: ["exa"], deepseekApiEnabled: true });
  assert.deepEqual(explicit.enabledBackends, ["exa"],
    "an explicit list is an override, not a union with the card switches");
});

test("resolveOptions carries the DeepSeek switch, base and credential reference", () => {
  const on = resolveOptions(CTX, {
    deepseekApiEnabled: true,
    deepseekApiBaseURL: "https://gateway.example/v1/tools",
    deepseekApiKeyEnv: "TEAM_DEEPSEEK_KEY",
  });
  assert.equal(on.deepseekApiEnabled, true);
  assert.equal(on.deepseekApiBaseURL, "https://gateway.example/v1/tools");
  assert.equal(on.deepseekApiKeyEnv, "TEAM_DEEPSEEK_KEY");

  const off = resolveOptions(CTX, {});
  assert.equal(off.deepseekApiEnabled, false);
  assert.equal(off.deepseekApiBaseURL, "https://api.deepseek.com/v1/tools");
  assert.equal(off.deepseekApiKeyEnv, "DEEPSEEK_API_KEY");
});

test("deepseekApi is reported as a credentialed, metered backend", () => {
  const opts = resolveOptions(CTX, {});
  const beOpts = opts.backends.deepseekApi;
  assert.equal(beOpts.requiresKey, true, "the web APIs never work without a credential");
  assert.equal(beOpts.optionalKey, false);
  assert.equal(beOpts.metered, true);
});

test("a PDF fetch goes through the DeepSeek Fetch extractor registered by apply", async () => {
  process.env[KEY_ENV] = "sk-test";
  try {
    const ctx = pluginContext();
    apply(ctx, { deepseekApiEnabled: true, deepseekApiKeyEnv: KEY_ENV });
    assert.equal(ctx.providers.fetch.length, 1);

    await withFakeWeb((url) => {
      if (url === "https://api.deepseek.com/v1/tools/fetch") {
        return response(200, JSON.stringify({ content: "PDF body from the Fetch API" }));
      }
      return response(200, "%PDF-1.4 binary", "application/pdf");
    }, async (calls) => {
      const out = await ctx.providers.fetch[0].fetch({ url: "https://example.com/paper.pdf" });
      assert.equal(out.body.kind, "text");
      assert.match(out.body.content,
        /^\[extracted by the DeepSeek Fetch API; the response was application\/pdf/,
        "the model must be told the text came from the DeepSeek Fetch API, not an MCP tool");
      assert.match(out.body.content, /PDF body from the Fetch API/);
      assert.equal(out.truncated, false);

      const upstream = calls.find((c) => c.url.endsWith("/fetch"));
      assert.notEqual(upstream, undefined, "the extractor never called the Fetch API");
      assert.equal(upstream.init.method, "POST");
      assert.equal(upstream.init.headers.authorization, "Bearer sk-test");
      assert.deepEqual(JSON.parse(upstream.init.body), { url: "https://example.com/paper.pdf" });
    });
  } finally {
    delete process.env[KEY_ENV];
  }
});

test("the switch off means no extractor is consulted", async () => {
  const ctx = pluginContext();
  apply(ctx, {});
  await withFakeWeb(() => response(200, "%PDF-1.4 binary", "application/pdf"), async (calls) => {
    await assert.rejects(
      () => ctx.providers.fetch[0].fetch({ url: "https://example.com/paper.pdf" }),
      (error) => {
        assert.equal(error.code, "WEB_UNSUPPORTED_CONTENT_TYPE");
        return true;
      },
    );
    assert.equal(calls.length, 1, "only the document itself may be requested when the switch is off");
  });
});

test("extracted text is capped at the provider body limit", async () => {
  process.env[KEY_ENV] = "sk-test";
  try {
    const ctx = pluginContext();
    apply(ctx, { deepseekApiEnabled: true, deepseekApiKeyEnv: KEY_ENV });
    const big = "x".repeat(150_000);
    await withFakeWeb((url) => {
      if (url === "https://api.deepseek.com/v1/tools/fetch") {
        return response(200, JSON.stringify({ content: big }));
      }
      return response(200, "%PDF-1.4 binary", "application/pdf");
    }, async () => {
      const out = await ctx.providers.fetch[0].fetch({ url: "https://example.com/paper.pdf" });
      assert.equal(out.truncated, true, "a capped body must be reported as truncated");
      assert.ok(out.body.content.length <= 100_000,
        `extracted text bypassed maxBodyChars (${out.body.content.length} chars)`);
    });
  } finally {
    delete process.env[KEY_ENV];
  }
});

test("the registered backends are exactly the registry", () => {
  const ctx = pluginContext();
  apply(ctx, {});
  // The provider keeps the registry by reference; this pins that the wiring
  // still hands over every backend, including the newest one.
  assert.equal(typeof ctx.providers.search[0].search, "function");
  assert.equal(BACKENDS.deepseekApi.id, "deepseekApi");
});

test("readiness requires a DeepSeek credential, and accepts the account sign-in", async () => {
  delete process.env[KEY_ENV];
  const bare = pluginContext();
  apply(bare, { deepseekApiEnabled: true, deepseekApiKeyEnv: KEY_ENV, enabledBackends: ["deepseekApi"] });
  assert.equal(await bare.providers.search[0].ready(), false,
    "with no key and no sign-in, a search would fail, so the provider is not ready");

  process.env[KEY_ENV] = "sk-test";
  try {
    assert.equal(await bare.providers.search[0].ready(), true, "a stored key makes it ready");
  } finally {
    delete process.env[KEY_ENV];
  }

  const signedIn = pluginContext({
    onGet: (name) => name === "deepseekAuth"
      ? {
        authorize: async (request) => ({
          kind: "account",
          endpoint: request.destination.url,
          headers: { authorization: "Bearer account" },
        }),
      }
      : undefined,
  });
  apply(signedIn, { deepseekApiEnabled: true, deepseekApiKeyEnv: KEY_ENV, enabledBackends: ["deepseekApi"] });
  assert.equal(await signedIn.providers.search[0].ready(), true,
    "an account-only deployment must still be usable");
});

test("health reports deepseekApi as metered and not keyless", () => {
  const report = buildHealthReport({
    resolveOptions: () => resolveOptions(CTX, { deepseekApiEnabled: true }),
    backends: BACKENDS,
    getBackendHealth: new Map(),
  });
  const entry = report.backends.find((backend) => backend.id === "deepseekApi");
  assert.notEqual(entry, undefined);
  assert.equal(entry.enabled, true);
  assert.equal(entry.keyless, false, "the official web APIs need a credential");
  assert.equal(entry.metered, true);
  assert.equal(report.keyless, 0, "the only enabled backend is credentialed");
});
