// tests/ark.test.js — 火山方舟 (Volcengine Ark) backend: registry, config
// surface, cache-key coverage, trust gate and delegation to the shared
// Responses transport. No live Ark call: the outbound request/response is
// exercised through a fake fetch (same pattern as lead-20261107-p0.test.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Config, resolveOptions } from "../lib/index.js";
import { arkBackend } from "../lib/backends/ark.js";
import { openaiBackend } from "../lib/backends/openai.js";
import { invalidBaseURL } from "../lib/util/base-url.js";
import { createUnifiedSearchProvider } from "../lib/provider.js";

const HERE = new URL(".", import.meta.url);
const CTX = { get: () => undefined };
const ARK_BASE = "https://ark.cn-beijing.volces.com/api/v3";
const ARK_MODEL = "doubao-seed-2.1-pro";

/** A /responses body in the shape the shared transport parses. */
const ARK_RESPONSE = {
  id: "resp_ark_1",
  model: ARK_MODEL,
  output: [
    { type: "web_search_call", id: "ws_1", status: "completed" },
    { type: "reasoning", id: "rs_1", summary: [] },
    {
      type: "message",
      role: "assistant",
      content: [{
        type: "output_text",
        text: "Volcengine docs describe Ark at length.",
        annotations: [
          { type: "url_citation", url: "https://www.volcengine.com/docs/82379", title: "Ark docs", start_index: 0, end_index: 10 },
          { type: "url_citation", url: "https://www.volcengine.com/docs/82379", title: "duplicate", start_index: 0, end_index: 10 },
          { type: "url_citation", url: "https://www.volcengine.com/product/ark", title: "Ark product", start_index: 11, end_index: 20 },
        ],
      }],
    },
  ],
};

/**
 * Run `fn` with global fetch replaced and proxy/forwarder env cleared, so
 * egressFetch() takes the direct-fetch path and every outbound request is
 * captured. Restores the environment and fetch afterwards.
 *
 * @param {(call: {url: string, headers: object, body: any}) => Promise<Response>} handler
 * @param {(calls: Array<{url: string, headers: object, body: any}>) => Promise<any>} fn
 * @returns {Promise<any>}
 */
async function withFakeFetch(handler, fn) {
  const saved = {};
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy", "DSH_EGRESS_FORWARDER"]) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const call = {
      url: String(url),
      headers: init.headers ?? {},
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    };
    calls.push(call);
    return handler(call);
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

const jsonResponse = (payload) => new Response(
  JSON.stringify(payload),
  { status: 200, headers: { "content-type": "application/json" } },
);

test("ark backend registers under id 'ark' and is key-gated", () => {
  assert.equal(arkBackend.id, "ark");
  assert.equal(arkBackend.requiresCredential, true);
  assert.equal(typeof arkBackend.search, "function");
});

test("ark availability mirrors the shared Responses transport", () => {
  // Missing credential → unavailable, exactly like the OpenAI backend.
  assert.equal(arkBackend.available({ baseURL: ARK_BASE }), false);
  // Credential resolver present + parseable base URL → available.
  assert.equal(
    arkBackend.available({ baseURL: ARK_BASE, resolveApiKey: async () => "ark-test" }),
    true,
  );
  // Unparseable base URL stays unavailable rather than throwing.
  assert.equal(arkBackend.available({ baseURL: "not a url", resolveApiKey: async () => "k" }), false);
  // Ark's own endpoint is pinned, so a resolvable key is enough without an
  // explicit baseURL (the shared transport alone would ask for one).
  assert.equal(arkBackend.available({ resolveApiKey: async () => "k" }), true);
  // Explicit options keep the transport's own answer.
  const explicit = { baseURL: ARK_BASE, resolveApiKey: async () => "k" };
  assert.equal(arkBackend.available(explicit), openaiBackend.available(explicit));
});

test("Config exposes the Ark surface with documented defaults", () => {
  const dict = Config.dict ?? {};
  assert.equal(dict.enableArk?.meta?.default, false);
  assert.equal(dict.arkApiKeyEnv?.meta?.default, "ARK_API_KEY");
  assert.equal(dict.arkBaseURL?.meta?.default, ARK_BASE);
  assert.equal(dict.arkModel?.meta?.default, ARK_MODEL);
  // Every new field must carry a description: the 0.2.0 settings form falls
  // back to the raw key name otherwise (see up-v281-form.test.js).
  for (const key of ["enableArk", "arkApiKeyEnv", "arkBaseURL", "arkModel"]) {
    assert.ok(String(dict[key]?.meta?.description ?? "").trim().length > 0, `${key} needs a description`);
  }
  // The credential reference renders as a key field, not free text.
  assert.equal(dict.arkApiKeyEnv?.meta?.role, "credential-ref");
});

test("enabling only Ark yields exactly the Ark backend with its own defaults", () => {
  const opts = resolveOptions(CTX, { enableArk: true });
  assert.deepEqual(opts.enabledBackends, ["ark"]);
  const ark = opts.backends.ark;
  assert.equal(ark.apiKeyEnv, "ARK_API_KEY");
  assert.equal(ark.baseURL, ARK_BASE);
  assert.equal(ark.model, ARK_MODEL);
  assert.equal(ark.requiresKey, true);
  assert.equal(ark.optionalKey, false);
  // A registered id survives the registry filter; an unknown one does not.
  assert.deepEqual(
    resolveOptions(CTX, { enabledBackends: ["ark", "bogus"] }).enabledBackends,
    ["ark"],
  );
});

test("Ark config overrides reach the resolved backend options", () => {
  const opts = resolveOptions(CTX, {
    enableArk: true,
    arkBaseURL: "https://ark.cn-beijing.volces.com/api/plan/v3",
    arkModel: "doubao-seed-2.0-lite",
    arkApiKeyEnv: "MY_ARK_KEY",
  });
  assert.deepEqual(opts.enabledBackends, ["ark"]);
  assert.equal(opts.backends.ark.baseURL, "https://ark.cn-beijing.volces.com/api/plan/v3");
  assert.equal(opts.backends.ark.model, "doubao-seed-2.0-lite");
  assert.equal(opts.backends.ark.apiKeyEnv, "MY_ARK_KEY");
});

test("Ark endpoint/model/key-ref are part of the per-backend cache key", () => {
  const base = { enableArk: true };
  const one = resolveOptions(CTX, { ...base, arkBaseURL: "https://ark-proxy.example/v3", arkModel: "m1" });
  assert.equal(one.backendCacheKeyFields.ark.baseURL, "https://ark-proxy.example/v3");
  assert.equal(one.backendCacheKeyFields.ark.model, "m1");
  assert.equal(one.backendCacheKeyFields.ark.apiKeyEnv, "ARK_API_KEY");
  // A different endpoint or model must not serve another one's cached rows.
  const otherUrl = resolveOptions(CTX, { ...base, arkBaseURL: "https://other.example/v3", arkModel: "m1" });
  const otherModel = resolveOptions(CTX, { ...base, arkBaseURL: "https://ark-proxy.example/v3", arkModel: "m2" });
  assert.notDeepEqual(one.backendCacheKeyFields.ark, otherUrl.backendCacheKeyFields.ark);
  assert.notDeepEqual(one.backendCacheKeyFields.ark, otherModel.backendCacheKeyFields.ark);
});

test("Ark domain filters fail loudly like the other Responses backends", () => {
  const bad = resolveOptions(CTX, { enableArk: true, includeDomains: "not_a_host!" });
  assert.match(String(bad.domainFilterError), /no valid hostname/);
  const good = resolveOptions(CTX, { enableArk: true, includeDomains: "example.com" });
  assert.equal(good.domainFilterError, undefined);
});

test("the default Ark endpoint passes the baseURL trust gate; plain http does not", () => {
  assert.equal(invalidBaseURL(ARK_BASE), undefined);
  assert.equal(invalidBaseURL("https://ark.cn-beijing.volces.com/api/plan/v3"), undefined);
  assert.match(String(invalidBaseURL("http://ark.cn-beijing.volces.com/api/v3")), /https required/);
});

test("a plain-http Ark baseURL is rejected before any request is issued", async () => {
  const provider = createUnifiedSearchProvider({
    ctx: {},
    cache: undefined,
    history: undefined,
    backends: { ark: arkBackend },
    resolveOptions: () => resolveOptions(CTX, {
      enableArk: true,
      arkBaseURL: "http://ark.cn-beijing.volces.com/api/v3",
      backendTimeoutMs: 5000,
    }),
  });
  await assert.rejects(
    () => provider.search({ query: "q", maxResults: 3 }, undefined),
    /invalid baseURL/,
  );
});

test("ark issues the Responses request through the shared transport", async () => {
  const result = await withFakeFetch(
    () => Promise.resolve(jsonResponse(ARK_RESPONSE)),
    async (calls) => {
      const hooks = { recordRequest: () => {}, recordOutcome: () => {} };
      const out = await arkBackend.search(
        { query: "方舟联网搜索", maxResults: 3 },
        undefined,
        { apiKey: "ark-test-key", baseURL: ARK_BASE, model: ARK_MODEL },
        hooks,
      );
      assert.equal(calls.length, 1, "one POST to the Responses endpoint");
      assert.equal(calls[0].url, ARK_BASE + "/responses");
      assert.equal(calls[0].headers.Authorization, "Bearer ark-test-key");
      assert.equal(calls[0].headers["Content-Type"], "application/json");
      assert.deepEqual(calls[0].body, {
        model: ARK_MODEL,
        tools: [{ type: "web_search" }],
        input: "方舟联网搜索",
      });
      return out;
    },
  );
  assert.deepEqual(result.sources, [
    { url: "https://www.volcengine.com/docs/82379", title: "Ark docs", snippet: "Volcengine" },
    { url: "https://www.volcengine.com/product/ark", title: "Ark product", snippet: "docs desc" },
  ], "url_citation annotations become deduped sources");
  assert.equal(result.content, undefined);
  assert.equal(result.truncated, false);
});

test("Ark config overrides reach the outbound request", async () => {
  await withFakeFetch(
    () => Promise.resolve(jsonResponse(ARK_RESPONSE)),
    async (calls) => {
      await arkBackend.search(
        { query: "q", maxResults: 2 },
        undefined,
        {
          resolveApiKey: async () => "ark-plan-key",
          baseURL: "https://ark.cn-beijing.volces.com/api/plan/v3",
          model: "doubao-seed-2.0-lite",
        },
        {},
      );
      assert.equal(calls[0].url, "https://ark.cn-beijing.volces.com/api/plan/v3/responses");
      assert.equal(calls[0].body.model, "doubao-seed-2.0-lite");
      assert.equal(calls[0].headers.Authorization, "Bearer ark-plan-key");
    },
  );
});

test("ark pins its own endpoint/model when options omit them", async () => {
  // The shared transport defaults an absent baseURL to OpenAI; the Ark wrapper
  // must never let that happen, or an Ark key would be sent to api.openai.com.
  await withFakeFetch(
    () => Promise.resolve(jsonResponse(ARK_RESPONSE)),
    async (calls) => {
      await arkBackend.search(
        { query: "q", maxResults: 2 },
        undefined,
        { resolveApiKey: async () => "ark-test-key" },
        {},
      );
      assert.equal(calls[0].url, ARK_BASE + "/responses");
      assert.ok(!calls[0].url.includes("api.openai.com"), "must not fall back to the OpenAI endpoint");
      assert.equal(calls[0].body.model, ARK_MODEL);
    },
  );
});

test("ark delegates its search call to the shared Responses transport", async () => {
  const original = openaiBackend.search;
  const seen = [];
  openaiBackend.search = async (request, signal, options, hooks) => {
    seen.push({ request, signal, options, hooks });
    return { sources: [{ url: "https://example.com/", title: "Example" }], truncated: false };
  };
  try {
    const request = { query: "volcengine ark", maxResults: 3 };
    const hooks = { recordRequest: () => {} };
    const result = await arkBackend.search(
      request,
      undefined,
      { apiKey: "ark-test", baseURL: ARK_BASE, model: ARK_MODEL },
      hooks,
    );
    assert.equal(seen.length, 1, "delegates exactly once");
    assert.equal(seen[0].request, request, "request passes through untouched");
    assert.equal(seen[0].hooks, hooks, "hooks pass through untouched");
    assert.equal(seen[0].options.apiKey, "ark-test");
    assert.equal(seen[0].options.baseURL, ARK_BASE);
    assert.equal(seen[0].options.model, ARK_MODEL);
    assert.equal(result.sources.length, 1);
  } finally {
    openaiBackend.search = original;
  }
});

test("the Settings card declares Ark's key field and console link", () => {
  // The client-behavior suite counts the Ark card and its toggle behaviourally;
  // this pins the two per-backend lookups a count cannot: the credential ref
  // the card reads/writes and the console shortcut.
  const src = readFileSync(new URL("../lib/client.js", HERE), "utf8");
  assert.match(src, /\{ id: "ark", keyEnv: "ARK_API_KEY", label: "[^"]+" \}/u);
  assert.match(src, /ark: "https:\/\/console\.volcengine\.com\/ark\/region:ark\+cn-beijing\/apiKey"/u);
  assert.equal((src.match(/^\s*backendArk:/gmu) ?? []).length, 2, "backendArk must be defined in zh and en");
});
