// tests/lead-20261128-tiers.test.js — search intervention tiers, query-shaping
// safety, version-aware ranking, and cache separation between tiers.
// Run: node --test tests/lead-20261128-tiers.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveOptions } from "../lib/index.js";
import { shapeQuery } from "../lib/prompting.js";
import { tokenize, tokenSimilarity, dedupeSources } from "../lib/util/rank.js";
import { rrfFuse } from "../lib/rrf.js";
import { createUnifiedSearchProvider, getBackendBreaker, getLatestBackendHealth, shouldStartVariant, variantStarted } from "../lib/provider.js";
import { braveBackend } from "../lib/backends/brave.js";

const CTX = { get: () => undefined };

test("shapeQuery keeps quotes, operators and content words; strips only explicit requests", () => {
  assert.equal(shapeQuery('"exact phrase" site:example.com'), '"exact phrase" site:example.com');
  assert.equal(shapeQuery("「和平精英」灵敏度设置"), "「和平精英」灵敏度设置");
  assert.equal(shapeQuery("Google Search Console API"), "Google Search Console API");
  assert.equal(shapeQuery("Search Console"), "Search Console");
  assert.equal(shapeQuery("Find My iPhone"), "Find My iPhone");
  assert.equal(shapeQuery("findability testing"), "findability testing");
  assert.equal(shapeQuery("searching algorithms"), "searching algorithms");
  assert.equal(shapeQuery("please find site:github.com 240xu"), "find site:github.com 240xu");
  assert.equal(shapeQuery("请帮我查一下 DSH 0.2.2 的契约"), "DSH 0.2.2 的契约");
  assert.equal(shapeQuery("搜索引擎优化"), "搜索引擎优化");
  assert.equal(shapeQuery("search"), "");
  assert.equal(shapeQuery("搜索"), "");
});

test("a partial config still resolves the SearXNG key reference", () => {
  // Without the table entry a partial snapshot fell through to the DeepSeek
  // key and sent it as a Bearer token to a self-hosted SearXNG instance.
  const opts = resolveOptions(CTX, { searxngBaseURL: "https://searx.example" });
  assert.equal(opts.backends.searxng.apiKeyEnv, "SEARXNG_API_KEY");
});

test("a late-folding older success cannot erase a newer cooldown", async () => {
  getLatestBackendHealth().clear();
  const id = "race-" + Date.now();
  const backend = {
    id, available: () => true,
    async search(request) {
      if (String(request.query).includes("fail")) {
        throw new Error("HTTP 429 rate limited");
      }
      return { sources: [] };
    },
  };
  const slow = {
    available: () => true,
    async search() {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return { sources: [] };
    },
  };
  const options = () => ({
    ...resolveOptions(CTX, {}),
    enabledBackends: [id], backends: { [id]: {} },
    filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 2,
    backendTimeoutMs: 1000, language: "", recency: "any", cacheEnabled: false,
    breakerEnabled: true, breakerThreshold: 1, breakerCooldownMs: 60_000, historyEnabled: false,
  });
  const slowProvider = createUnifiedSearchProvider({
    ctx: {}, backends: { [id]: backend, slow },
    resolveOptions: () => ({ ...options(), enabledBackends: [id, "slow"], backends: { [id]: {}, slow: {} } }),
  });
  const failingProvider = createUnifiedSearchProvider({
    ctx: {}, backends: { [id]: backend },
    resolveOptions: () => ({ ...options(), enabledBackends: [id], backends: { [id]: {} } }),
  });
  const older = slowProvider.search({ query: "race older success", maxResults: 4 }, undefined);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await failingProvider.search({ query: "fail newer quota", maxResults: 4 }, undefined).catch(() => {});
  assert.ok(getBackendBreaker(id).cooledUntil > Date.now(), "the newer quota failure opens the breaker");
  await older;
  assert.ok(getBackendBreaker(id).cooledUntil > Date.now(),
    "the older success that folds late must not clear the newer cooldown");
});

test("tokenize keeps version digits so dedupe/rerank distinguish versions", () => {
  assert.ok(tokenize("GPT-4 pricing").has("4"));
  assert.ok(tokenize("nodejs24").has("nodejs24"));
  assert.ok(tokenSimilarity(tokenize("GPT-4 pricing"), tokenize("GPT-5 pricing")) < 0.9);
  const merged = dedupeSources([
    { url: "https://example.com/4", title: "GPT-4 pricing" },
    { url: "https://example.com/5", title: "GPT-5 pricing" },
  ], "url+title");
  assert.equal(merged.length, 2, "different versions must not merge as the same page");
});

test("RRF weights keep the original query ahead of repeated variant hits", () => {
  const A = { url: "https://a.example/answer" };
  const B = { url: "https://b.example/hub" };
  const lists = [
    [A, { url: "https://x1" }],
    [{ url: "https://x2" }, { url: "https://x3" }, { url: "https://x4" }, { url: "https://x5" }, B],
    [{ url: "https://y2" }, { url: "https://y3" }, { url: "https://y4" }, { url: "https://y5" }, B],
  ];
  const plain = rrfFuse(lists).fused;
  assert.equal(plain[0].url, B.url, "with equal weights, presence in two variants wins");
  const weighted = rrfFuse(lists, { weights: [2, 1, 1] }).fused;
  assert.equal(weighted[0].url, A.url, "the original query's rank-0 answer must win");
});

test("resolveOptions maps balanced (default) to today's effective options", () => {
  const base = resolveOptions(CTX, {});
  assert.equal(base.intervention, "balanced");
  assert.equal(base.queryShaping, true);
  assert.equal(base.resultHeader, true);
  assert.equal(base.resultTelemetry, true);
  assert.equal(base.rerank, false);
  assert.equal(base.multiQueryEnabled, false);
  assert.equal(base.deepCoverage, false);
  assert.equal(base.numResults, 10);
  assert.equal(resolveOptions(CTX, { intervention: "bogus" }).intervention, "balanced");
});

test("resolveOptions official removes provider rewriting/presentation and defers the cap", () => {
  const o = resolveOptions(CTX, { intervention: "official", numResults: 3, rerank: true, multiQueryEnabled: true, deepCoverage: true });
  assert.equal(o.queryShaping, false);
  assert.equal(o.resultHeader, false);
  assert.equal(o.resultTelemetry, false);
  assert.equal(o.rerank, false);
  assert.equal(o.multiQueryEnabled, false);
  assert.equal(o.deepCoverage, false);
  assert.equal(o.numResults, undefined);
});

test("resolveOptions thorough forces rerank+coverage but not internal multi-query", () => {
  const o = resolveOptions(CTX, { intervention: "thorough" });
  assert.equal(o.rerank, true);
  assert.equal(o.deepCoverage, true);
  assert.equal(o.multiQueryEnabled, false, "the official tool owns multi-query; thorough must not multiply calls");
  assert.equal(o.queryShaping, true);
  assert.equal(o.resultHeader, true);
});

function tierProvider(tier, overrides = {}) {
  const calls = [];
  const cache = new Map();
  const options = resolveOptions(CTX, {
    intervention: tier,
    numResults: 3,
    resultTelemetry: true,
    ...overrides,
  });
  const provider = createUnifiedSearchProvider({
    ctx: {},
    history: undefined,
    cache: {
      get: (key) => cache.get(key),
      set: (key, value) => cache.set(key, { value, age: 0 }),
    },
    backends: {
      fake: {
        id: "fake",
        available: () => true,
        async search(request) {
          calls.push({ query: request.query, maxResults: request.maxResults });
          return { sources: [{ url: "https://example.com/" + calls.length, title: "t" }] };
        },
      },
    },
    resolveOptions: () => ({
      ...options,
      enabledBackends: ["fake"], backends: { fake: {} }, filters: {},
      safeSearch: true, dedupStrategy: "url", concurrency: 6,
      backendTimeoutMs: 30_000, language: "", recency: "any",
      cacheEnabled: true, breakerEnabled: false, historyEnabled: false,
    }),
  });
  return { provider, calls, cache, options };
}

test("official sends the raw query and the host cap; balanced shapes and presents", async () => {
  const raw = "please find Google Search Console API";
  const official = tierProvider("official");
  const officialResult = await official.provider.search({ query: raw, maxResults: 10 }, new AbortController().signal);
  assert.equal(official.calls[0].query, raw, "official must not rewrite the model's query");
  assert.equal(official.calls[0].maxResults, 10, "official follows the consumer's bound, not numResults=3");
  assert.equal(officialResult.content, undefined, "no provider-added header/telemetry");

  const balanced = tierProvider("balanced");
  const balancedResult = await balanced.provider.search({ query: raw, maxResults: 10 }, new AbortController().signal);
  assert.equal(balanced.calls[0].query, "find Google Search Console API");
  assert.equal(balanced.calls[0].maxResults, 3);
  assert.match(String(balancedResult.content), /^Web search results/);
  assert.match(String(balancedResult.content), /\[websearch backends\]/);
});

test("thorough widens per-backend requests by 1.5x but still respects the host cap", async () => {
  const thorough = tierProvider("thorough");
  await thorough.provider.search({ query: "vite build performance", maxResults: 10 }, new AbortController().signal);
  assert.equal(thorough.calls[0].maxResults, 5, "ceil(min(10, 3) * 1.5)");
});

test("tier and shaping options participate in the cache key", async () => {
  const first = tierProvider("official");
  await first.provider.search({ query: "please find X", maxResults: 10 }, new AbortController().signal);
  assert.equal(first.cache.size, 1);
  const [firstKey] = [...first.cache.keys()];
  // Reuse the same cache instance for a balanced search of the same raw query.
  const calls = [];
  const provider = createUnifiedSearchProvider({
    ctx: {}, history: undefined, cache: { get: (k) => first.cache.get(k), set: (k, v) => first.cache.set(k, { value: v, age: 0 }) },
    backends: { fake: { id: "fake", available: () => true, async search() { calls.push(1); return { sources: [{ url: "https://example.com/b" }] }; } } },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { intervention: "balanced", numResults: 3, resultTelemetry: true }),
      enabledBackends: ["fake"], backends: { fake: {} }, filters: {}, safeSearch: true,
      dedupStrategy: "url", concurrency: 6, backendTimeoutMs: 30_000, language: "",
      recency: "any", cacheEnabled: true, breakerEnabled: false, historyEnabled: false,
    }),
  });
  await provider.search({ query: "please find X", maxResults: 10 }, new AbortController().signal);
  assert.equal(calls.length, 1, "a different tier must not be served the other tier's cache entry");
  assert.equal([...first.cache.keys()].length, 2);
  assert.notEqual([...first.cache.keys()][1], firstKey);
});

test("one multi-query search folds the breaker once per backend, not once per variant", async () => {
  getLatestBackendHealth().clear();
  const calls = [];
  const entries = [];
  const id = "multiq";
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: { record: (entry) => entries.push(entry) },
    backends: {
      [id]: {
        id, available: () => true,
        async search() { calls.push(1); throw new Error("upstream 503"); },
      },
    },
    resolveOptions: () => ({
      enabledBackends: [id], backends: { [id]: {} }, numResults: 8, filters: {},
      safeSearch: true, rerank: false, dedupStrategy: "url", cacheEnabled: false,
      resultTelemetry: true, breakerEnabled: true, breakerThreshold: 3,
      breakerCooldownMs: 60_000, multiQueryEnabled: true, deepCoverage: false,
      backendTimeoutMs: 30_000, language: "", recency: "any", resultHeader: true,
      historyEnabled: false,
    }),
  });
  await assert.rejects(provider.search(
    { query: "vite vs webpack build speed and config", maxResults: 8 },
    new AbortController().signal,
  ));
  assert.ok(calls.length >= 2, "the gate derives multiple variants");
  assert.equal(getBackendBreaker(id).failCount, 1, "one search counts once, not once per variant");
  assert.equal(getBackendBreaker(id).cooledUntil, 0, "one search must not trip the threshold");
  assert.equal(entries.at(-1)?.backendsTotal, 1, "history counts the backend once, not once per variant");
  getLatestBackendHealth().clear();
});

test("a backend that ignores its abort signal still obeys the per-backend timeout", async () => {
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: {
      hung: {
        id: "hung", available: () => true,
        search() { return new Promise(() => {}); },
      },
    },
    resolveOptions: () => ({
      ...resolveOptions(CTX, {}),
      enabledBackends: ["hung"], backends: { hung: {} }, filters: {},
      safeSearch: true, dedupStrategy: "url", concurrency: 2,
      backendTimeoutMs: 120, language: "", recency: "any",
      cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  // The hung promise never settles, so a passing rejection already proves the
  // race did not wait for it. A wall-clock assertion here is flaky under the
  // full suite's parallel load (observed >5s on a loaded host).
  await assert.rejects(
    provider.search({ query: "hang", maxResults: 5 }, new AbortController().signal),
    /(?:timed out|search budget exhausted) after 1?\d{2,3}ms/,
  );
});

test("URL dedupe preserves path case but ignores fragments and tracking params", () => {
  const merged = dedupeSources([
    { url: "https://Example.com/A?utm_source=x#frag" },
    { url: "https://example.com/a" },
    { url: "https://example.com/A" },
  ], "url");
  assert.equal(merged.length, 2, "different path case is a different resource");
  assert.equal(merged[0].url, "https://Example.com/A?utm_source=x#frag");
});

test("truncated is true only when the provider cut at the seam's host bound", async () => {
  const many = { id: "many", available: () => true, async search() { return { sources: Array.from({ length: 25 }, (_, i) => ({ url: `https://many.example/${i}` })) }; } };
  const make = () => createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined, backends: { many },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { numResults: 10 }), enabledBackends: ["many"], backends: { many: {} },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 2, backendTimeoutMs: 30_000,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  const userCut = await make().search({ query: "many", maxResults: 20 }, new AbortController().signal);
  assert.equal(userCut.sources.length, 10);
  assert.equal(userCut.truncated, false, "a numResults preference cut is not seam truncation");
  const hostCut = await make().search({ query: "many", maxResults: 10 }, new AbortController().signal);
  assert.equal(hostCut.sources.length, 10);
  assert.equal(hostCut.truncated, true, "cutting at the host bound is seam truncation");
});

test("a synchronously throwing backend does not create an unhandled rejection", async () => {
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: { boom: { id: "boom", available: () => true, search() { throw new Error("sync boom"); } } },
    resolveOptions: () => ({
      ...resolveOptions(CTX, {}), enabledBackends: ["boom"], backends: { boom: {} }, filters: {},
      safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 5000,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  await assert.rejects(provider.search({ query: "x", maxResults: 5 }, new AbortController().signal), /sync boom/);
});

test("domain filters normalize URLs/hosts and cap at 20", () => {
  const opts = resolveOptions(CTX, {
    includeDomains: "https://Example.com/path?q=1, Sub.Example.org, not_a_host!, 192.168.1.1, a..b",
    excludeDomains: "ads.example.net",
  });
  assert.deepEqual(opts.includeDomains, ["example.com", "sub.example.org"]);
  assert.deepEqual(opts.excludeDomains, ["ads.example.net"]);
  const many = resolveOptions(CTX, { includeDomains: Array.from({ length: 30 }, (_, i) => `d${i}.example`).join(",") });
  assert.equal(many.includeDomains.length, 20);
});

test("cache key distinguishes backend fan-out order", async () => {
  const { cacheKeyFor } = await import("../lib/cache.js");
  const base = { query: "q", filters: {}, maxResults: 5, mode: "single" };
  assert.notEqual(
    cacheKeyFor({ ...base, backends: ["exa", "ddg"] }),
    cacheKeyFor({ ...base, backends: ["ddg", "exa"] }),
    "reordering changes dedupe priority, so the key must change",
  );
  assert.notEqual(cacheKeyFor(base), cacheKeyFor({ ...base, version: 99 }), "a semantics bump invalidates old entries");
});

test("domain filters accept wildcard/FQDN/fullwidth input and fail loud when empty", () => {
  const opts = resolveOptions(CTX, { includeDomains: "*.Example.com, a.com，b.com, x.com." });
  assert.deepEqual(opts.includeDomains, ["example.com", "a.com", "b.com", "x.com"]);
  assert.equal(opts.domainFilterError, undefined);
  const idn = resolveOptions(CTX, { includeDomains: "пример.рф, https://*.arxiv.org/x" });
  assert.deepEqual(idn.includeDomains, ["xn--e1afmkfd.xn--p1ai", "arxiv.org"]);
  const noConsumer = resolveOptions(CTX, { includeDomains: "not_a_host!" });
  assert.equal(noConsumer.domainFilterError, undefined, "non-domain backends do not brick the search");
  const bad = resolveOptions(CTX, { enableOpenai: true, includeDomains: "not_a_host!" });
  assert.deepEqual(bad.includeDomains, []);
  assert.match(String(bad.domainFilterError), /no valid hostname/);
});

test("changing a domain filter cannot be served from the prior cache entry", async () => {
  const calls = [];
  const store = new Map();
  const cache = { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, { value: v, age: 0 }) };
  let includeDomains = [];
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache, history: undefined,
    backends: { fake: { id: "fake", available: () => true, async search() { calls.push(1); return { sources: [{ url: "https://none.example/1" }] }; } } },
    resolveOptions: () => {
      const base = resolveOptions(CTX, {});
      return {
        ...base, enabledBackends: ["fake"], backends: { fake: {} }, includeDomains,
        excludeDomains: [], filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1,
        backendTimeoutMs: 5000, language: "", recency: "any", cacheEnabled: true,
        breakerEnabled: false, historyEnabled: false,
        cacheKeyFields: { ...base.cacheKeyFields, includeDomains },
        backendCacheKeyFields: { fake: { apiKeyEnv: "FAKE_API_KEY", baseURL: undefined, model: "m", safeSearch: true, includeDomains, excludeDomains: [] } },
      };
    },
  });
  await provider.search({ query: "domain cache", maxResults: 5 }, new AbortController().signal);
  includeDomains = ["arxiv.org"];
  await provider.search({ query: "domain cache", maxResults: 5 }, new AbortController().signal);
  assert.equal(calls.length, 2, "the restricted search must miss the unfiltered entry");
  assert.equal(store.size, 2);
});

test("budget-starved healthy backends are not cooled by the breaker", async () => {
  getLatestBackendHealth().clear();
  const realNow = Date.now;
  let shift = 0;
  Date.now = () => realNow() + shift;
  try {
    const a = { id: "a", available: () => true, search() { shift = 70; return { sources: [{ url: "https://a.example/1" }] }; } };
    const b = { id: "b", available: () => true, search() { return new Promise(() => {}); } };
    const provider = createUnifiedSearchProvider({
      ctx: {}, cache: undefined, history: undefined,
      backends: { a, b },
      resolveOptions: () => ({
        ...resolveOptions(CTX, {}), enabledBackends: ["a", "b"], backends: { a: {}, b: {} }, filters: {},
        safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 80,
        language: "", recency: "any", cacheEnabled: false, breakerEnabled: true,
        breakerThreshold: 3, breakerCooldownMs: 60_000, historyEnabled: false,
      }),
    });
    for (let i = 0; i < 3; i += 1) {
      shift = 0;
      await provider.search({ query: "budget", maxResults: 5 }, new AbortController().signal);
    }
    assert.equal(getBackendBreaker("b").failCount, 0, "a backend cut by the shared budget is not an outage");
  } finally {
    Date.now = realNow;
  }
});


test("a backend that can merge facets receives one plan and is skipped for later variants", async () => {
  const planCalls = [];
  const plainCalls = [];
  const backend = (id, handles, bucket) => ({
    id, handlesAllVariants: handles, available: () => true,
    async search(request) { bucket.push(request.searchPlan ?? request.query); return { sources: [{ url: `https://${id}.example/1` }] }; },
  });
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: {
      plan: backend("plan", true, planCalls),
      plain: backend("plain", false, plainCalls),
    },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { multiQueryEnabled: true }), enabledBackends: ["plan", "plain"],
      backends: { plan: {}, plain: {} }, filters: {}, safeSearch: true, dedupStrategy: "url",
      concurrency: 2, backendTimeoutMs: 5000, language: "", recency: "any",
      cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  const out = await provider.search({ query: "cats and dogs vs ferrets and birds", maxResults: 10 }, new AbortController().signal);
  assert.equal(planCalls.length, 1, "the plan backend runs once, not once per variant");
  assert.ok(out.sources.some((source) => source.url === "https://plan.example/1"), "the plan result enters the fused list");
  assert.ok(Array.isArray(planCalls[0]?.queries) && planCalls[0].queries.length > 1, "all facets travel in one plan");
  assert.ok(plainCalls.length > 1, "backends that cannot merge facets still run per variant");
});

test("cache-hit history counts whitelisted sources, not pre-filter entries", async () => {
  const seen = [];
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: { get: () => ({ value: { sources: [{ url: "https://ok.example/1" }, { url: "javascript:alert(1)" }], backendsOk: 1, backendsTotal: 1 }, age: 3 }) },
    history: { record: (row) => seen.push(row) },
    backends: { fake: { id: "fake", available: () => true, async search() { return { sources: [] }; } } },
    resolveOptions: () => ({
      ...resolveOptions(CTX, {}), enabledBackends: ["fake"], backends: { fake: {} }, filters: {},
      safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 5000,
      language: "", recency: "any", cacheEnabled: true, breakerEnabled: false, historyEnabled: true,
    }),
  });
  const out = await provider.search({ query: "cache count", maxResults: 5 }, new AbortController().signal);
  assert.equal(out.sources.length, 1);
  assert.equal(seen.at(-1).resultCount, 1);
});

test("a failed plan backend is retried per variant instead of disappearing", async () => {
  let calls = 0;
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: {
      plan: { id: "plan", handlesAllVariants: true, available: () => true, async search() {
        calls += 1;
        if (calls === 1) throw new Error("primary plan failed");
        return { sources: [{ url: "https://plan.example/1" }] };
      } },
    },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { multiQueryEnabled: true }), enabledBackends: ["plan"], backends: { plan: {} },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 5000,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  const out = await provider.search({ query: "cats and dogs vs ferrets and birds", maxResults: 10 }, new AbortController().signal);
  assert.ok(calls > 1, "later variants retry the plan backend");
  assert.equal(out.sources[0]?.url, "https://plan.example/1");
});

test("a successful plan call is not reported as skipped facets", async () => {
  let calls = 0;
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: {
      plan: { id: "plan", handlesAllVariants: true, available: () => true, async search() {
        calls += 1;
        return { sources: [{ url: "https://plan.example/1" }] };
      } },
    },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { multiQueryEnabled: true }), enabledBackends: ["plan"], backends: { plan: {} },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 5000,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  const out = await provider.search(
    { query: "cats and dogs vs ferrets and birds", maxResults: 10 },
    new AbortController().signal,
  );
  assert.equal(calls, 1, "the plan call serves every facet");
  assert.doesNotMatch(out.content ?? "", /facets not run/,
    "a complete plan must not claim the budget skipped facets");
});

test("a timed-out plan backend is not retried per variant", async () => {
  let calls = 0;
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: {
      plan: { id: "plan", handlesAllVariants: true, available: () => true, async search(request, signal) {
        calls += 1;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); }, { once: true });
        });
        return { sources: [{ url: "https://plan.example/1" }] };
      } },
    },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { multiQueryEnabled: true }), enabledBackends: ["plan"], backends: { plan: {} },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 600,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  await provider.search({ query: "cats and dogs vs ferrets and birds", maxResults: 10 }, new AbortController().signal).catch(() => {});
  assert.equal(calls, 1, "the hung planned call is not repeated for later facets");
});

test("multi-query keeps the configured backend timeout instead of dividing it", async () => {
  let calls = 0;
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: {
      slow: { id: "slow", available: () => true, async search() {
        calls += 1;
        await new Promise((r) => setTimeout(r, 300));
        return { sources: [{ url: `https://slow.example/${calls}` }] };
      } },
    },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { multiQueryEnabled: true }), enabledBackends: ["slow"], backends: { slow: {} },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 900,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  const out = await provider.search({ query: "cats and dogs vs ferrets and birds", maxResults: 10 }, new AbortController().signal);
  assert.ok(out.sources.length >= 1, "a backend inside its configured timeout returns results");
  assert.doesNotMatch(String(out.content ?? ""), /all attempted backends failed/);
});

test("a 2s budget still runs three fast facets", async () => {
  let calls = 0;
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: { fast: { id: "fast", available: () => true, async search() {
      calls += 1;
      return { sources: [{ url: `https://fast.example/${calls}` }] };
    } } },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { multiQueryEnabled: true }), enabledBackends: ["fast"], backends: { fast: {} },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 2000,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  const out = await provider.search({ query: "cats and dogs vs ferrets and birds", maxResults: 10 }, new AbortController().signal);
  assert.equal(calls, 3, "three fast facets fit inside 2s");
  assert.ok(out.sources.length >= 1);
});

test("a starved multi-query run reports the skipped facets and is not cached", async () => {
  let calls = 0;
  let slow = true;
  const realNow = Date.now;
  let shift = 0;
  Date.now = () => realNow() + shift;
  try {
    const cacheStore = new Map();
    const cache = {
      get: (key) => cacheStore.has(key) ? { value: cacheStore.get(key), age: 1 } : null,
      set: (key, value) => cacheStore.set(key, value),
    };
    const provider = createUnifiedSearchProvider({
      ctx: {}, cache, history: undefined,
      backends: { b: { id: "b", available: () => true, async search() {
        calls += 1;
        if (slow) shift = 1000; // make the first facet consume most of the 1500ms budget
        return { sources: [{ url: `https://b.example/${calls}` }] };
      } } },
      resolveOptions: () => ({
        ...resolveOptions(CTX, { multiQueryEnabled: true }), enabledBackends: ["b"], backends: { b: {} },
        filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 1500,
        language: "", recency: "any", cacheEnabled: true, breakerEnabled: false, historyEnabled: false,
      }),
    });
    const first = await provider.search({ query: "cats and dogs vs ferrets and birds", maxResults: 10 }, new AbortController().signal);
    assert.match(String(first.content ?? ""), /multiQuery: 2\/3 facets not run/);
    assert.equal(cacheStore.size, 0, "a truncated facet run is never written to the cache");
    const firstCalls = calls;
    slow = false;
    await provider.search({ query: "cats and dogs vs ferrets and birds", maxResults: 10 }, new AbortController().signal);
    assert.ok(calls > firstCalls, "a truncated facet run is not served from the cache");
  } finally {
    Date.now = realNow;
  }
});


test("a missing key is a health diagnosis, not a breaker failure", async () => {
  getLatestBackendHealth().clear();
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: { brave: braveBackend },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { enableBrave: true }), enabledBackends: ["brave"],
      backends: { brave: { ...resolveOptions(CTX, { enableBrave: true }).backends.brave, resolveApiKey: async () => undefined } },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 5000,
      breakerThreshold: 2, breakerCooldownMs: 60_000, breakerEnabled: true,
      language: "", recency: "any", cacheEnabled: false, historyEnabled: false,
    }),
  });
  for (let i = 0; i < 3; i += 1) {
    await provider.search({ query: "missing key", maxResults: 5 }, new AbortController().signal).catch(() => {});
  }
  const health = getLatestBackendHealth().get("brave");
  assert.equal(health.credentialMissing, true);
  assert.equal(getBackendBreaker("brave").failCount, 0);
  assert.equal(getBackendBreaker("brave").cooledUntil, 0);
});

test("an empty starved multi-query result still reports the skipped facets", async () => {
  const realNow = Date.now;
  let shift = 0;
  Date.now = () => realNow() + shift;
  try {
    const provider = createUnifiedSearchProvider({
      ctx: {}, cache: undefined, history: undefined,
      backends: { empty: { id: "empty", available: () => true, async search() {
        shift = 1000;
        return { sources: [] };
      } } },
      resolveOptions: () => ({
        ...resolveOptions(CTX, { multiQueryEnabled: true }), enabledBackends: ["empty"], backends: { empty: {} },
        filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 1500,
        language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
      }),
    });
    const out = await provider.search({ query: "cats and dogs vs ferrets and birds", maxResults: 10 }, new AbortController().signal);
    assert.equal(out.sources.length, 0);
    assert.match(String(out.content ?? ""), /multiQuery: 2\/3 facets not run/);
  } finally {
    Date.now = realNow;
  }
});






test("shouldStartVariant runs variant 1 on any remaining budget but floors later ones", () => {
  assert.equal(shouldStartVariant(0, 999, 1000), true, "a 1 ms clock tick must not skip the whole search");
  assert.equal(shouldStartVariant(0, 49, 1000), false, "a 1 ms slice would only produce timeout noise");
  assert.equal(shouldStartVariant(0, 50, 1000), true);
  assert.equal(shouldStartVariant(0, 0, 1000), false);
  assert.equal(shouldStartVariant(1, 999, 1000), false);
  assert.equal(shouldStartVariant(1, 1000, 1000), true);
});

test("variantStarted counts a variant only when a backend actually started", () => {
  assert.equal(variantStarted([{ skipped: true }, { skipped: true }]), false);
  assert.equal(variantStarted([{ skipped: true }, { ok: false, error: "429" }]), true);
  assert.equal(variantStarted([{ ok: true }]), true);
});

test("an invalid baseURL is reported as a configuration error, not budget exhaustion", async () => {
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: { bad: { id: "bad", available: () => true, async search() { return { sources: [] }; } } },
    resolveOptions: () => ({
      ...resolveOptions(CTX, {}), enabledBackends: ["bad"], backends: { bad: { baseURL: "http://example.com/api" } },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 1000,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  await assert.rejects(
    provider.search({ query: "bad url", maxResults: 5 }, new AbortController().signal),
    /invalid baseURL/,
  );
});

test("a deadline spent before the first variant throws the budget error", async () => {
  const realNow = Date.now;
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: { b: { id: "b", available: () => true, async search() { return { sources: [{ url: "https://b.example/1" }] }; } } },
    resolveOptions: () => ({
      ...resolveOptions(CTX, {}), enabledBackends: ["b"], backends: { b: {} }, filters: {},
      safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 1000,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  let calls = 0;
  Date.now = () => realNow() + (calls++ < 2 ? 0 : 10_000);
  try {
    await assert.rejects(
      provider.search({ query: "late", maxResults: 5 }, new AbortController().signal),
      /budget exhausted before any backend/,
    );
  } finally {
    Date.now = realNow;
  }
});

test("a deadline spent between admission and first start is not a 0-of-N failure", async () => {
  const realNow = Date.now;
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: { b: { id: "b", available: () => true, async search() { return { sources: [{ url: "https://b.example/1" }] }; } } },
    resolveOptions: () => ({
      ...resolveOptions(CTX, {}), enabledBackends: ["b"], backends: { b: {} }, filters: {},
      safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 1000,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  let calls = 0;
  Date.now = () => realNow() + (calls++ < 3 ? 0 : 10_000);
  try {
    await assert.rejects(
      provider.search({ query: "late", maxResults: 5 }, new AbortController().signal),
      /budget exhausted before any backend/,
    );
  } finally {
    Date.now = realNow;
  }
});

test("a hung backend that starts late still reaches the breaker", async () => {
  getLatestBackendHealth().clear();
  const id = "late-hang-" + Date.now();
  const slow = {
    id: "slow-peer", available: () => true,
    async search() {
      // One tick is enough to make the peer resolve first; a real 20 ms
      // delay made the hang's remaining budget depend on machine load, so
      // the timeout was sometimes classified as budget clipping.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { sources: [{ url: "https://slow.example/1" }] };
    },
  };
  const hang = { id, available: () => true, search: () => new Promise(() => {}) };
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: { [slow.id]: slow, [id]: hang },
    resolveOptions: () => ({
      ...resolveOptions(CTX, {}), enabledBackends: [slow.id, id], backends: { [slow.id]: {}, [id]: {} },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 400,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: true,
      breakerThreshold: 3, breakerCooldownMs: 60_000, historyEnabled: false,
    }),
  });
  for (let i = 0; i < 3; i += 1) {
    await provider.search({ query: "late hang " + i, maxResults: 5 }, new AbortController().signal);
  }
  assert.equal(getBackendBreaker(id).failCount, 3, "a late start must not hide a real timeout");
});

test("multi-query fusion folds canonical URLs before the result cap", async () => {
  let calls = 0;
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: {
      fake: {
        id: "fake", available: () => true,
        async search() {
          calls += 1;
          return { sources: calls === 1
            ? [{ url: "https://EXAMPLE.com/story?utm_source=feed", title: "Same story" }]
            : [{ url: "https://example.com/story", title: "Same story" }] };
        },
      },
    },
    resolveOptions: () => ({
      ...resolveOptions(CTX, { multiQueryEnabled: true }), enabledBackends: ["fake"], backends: { fake: {} },
      filters: {}, safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 5000,
      language: "", recency: "any", cacheEnabled: false, breakerEnabled: false, historyEnabled: false,
    }),
  });
  const out = await provider.search({ query: "cats and dogs vs ferrets and birds", maxResults: 10 }, new AbortController().signal);
  assert.equal(out.sources.length, 1, "the same page must not occupy two result slots");
});

test("official overrides the whole documented set, including multi-query and deep coverage", () => {
  const o = resolveOptions(CTX, {
    intervention: "official", multiQueryEnabled: true, deepCoverage: true,
    rerank: true, numResults: 42, resultHeader: true, resultTelemetry: true,
  });
  assert.equal(o.queryShaping, false);
  assert.equal(o.numResults, undefined);
  assert.equal(o.rerank, false);
  assert.equal(o.resultHeader, false);
  assert.equal(o.resultTelemetry, false);
  assert.equal(o.multiQueryEnabled, false, "official must not multiply provider calls");
  assert.equal(o.deepCoverage, false);
});

test("the registered provider carries picker metadata", () => {
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined, backends: {},
    resolveOptions: () => resolveOptions(CTX, {}),
  });
  assert.equal(provider.id, "unified");
  assert.equal(provider.title, "dsh-websearch", "the picker title names the plugin, not a generic feature");
  assert.equal(typeof provider.description?.en, "string");
  assert.equal(typeof provider.description?.zh, "string");
});

test("resolveOptions classifies every option as result-affecting or explicitly not", () => {
  const opts = resolveOptions(CTX, {});
  const nonResult = new Set([
    "enabledBackends", "cacheEnabled", "cacheTtlS", "breakerEnabled",
    "breakerThreshold", "breakerCooldownMs", "historyEnabled", "domainFilterError",
    "filters", "cacheKeyFields", "backendCacheKeyFields", "backends", "ctx",
    "customBackends", "customBackendErrors",
    // Cache freshness window for time-sensitive queries (audit 167 backlog T1).
    "timeSensitiveCacheTtlS",
    // Fetch-provider reader fallback: affects web_fetch, which is not cached.
    "readerFallback", "readerBaseURL",
    // Fetch-provider extraction source: affects web_fetch, which is not cached.
    "deepseekApiEnabled", "deepseekApiBaseURL", "deepseekApiKeyEnv",
    // Model-facing prompt text: not part of the search result.
    "researchGuidance",
  ]);
  for (const key of Object.keys(opts)) {
    assert.ok(Object.hasOwn(opts.cacheKeyFields, key) || nonResult.has(key), `${key} is unclassified`);
    if (Object.hasOwn(opts.cacheKeyFields, key)) {
      assert.deepEqual(opts.cacheKeyFields[key], opts[key], `${key} cache field drifted from the value`);
    }
  }
  for (const [id, fields] of Object.entries(opts.backendCacheKeyFields)) {
    assert.ok(opts.backends[id], `${id} cache fields have no backend`);
    for (const key of Object.keys(fields)) {
      assert.ok(Object.hasOwn(opts.backends[id], key), `${id}.${key} missing`);
      assert.deepEqual(fields[key], opts.backends[id][key], `${id}.${key} drifted`);
    }
    // Callbacks and labels describe how to reach a backend, not what it returns;
    // `deepseekAuthorize` resolves an account sign-in or API key at call time.
    const beNonResult = new Set([
      "label", "requiresKey", "optionalKey", "metered", "resolveApiKey", "deepseekAuthorize", "credentialAvailable",
    ]);
    for (const key of Object.keys(opts.backends[id])) {
      assert.ok(Object.hasOwn(fields, key) || beNonResult.has(key), `${id}.${key} is unclassified`);
    }
  }
  assert.equal(opts.cacheKeyFields.concurrency, opts.concurrency, "concurrency changes the shared-deadline result set");
});

test("provider flattens every per-backend cache field into the key", async () => {
  const base = resolveOptions(CTX, {});
  for (const [field, next] of [
    ["model", "m2"], ["searchDepth", "advanced"], ["safeSearch", false],
    ["apiKeyEnv", "OTHER_KEY"], ["baseURLs", ["https://b.example"]],
  ]) {
    let calls = 0;
    const backend = { id: "fake", available: () => true, async search() {
      calls += 1;
      return { sources: [{ url: `https://example.com/${calls}` }] };
    } };
    const fields = {
      apiKeyEnv: "FAKE_KEY", baseURL: "https://a.example", model: "m1",
      searchDepth: "basic", safeSearch: true, includeDomains: [], excludeDomains: [],
    };
    const mk = () => ({
      ...base, enabledBackends: ["fake"], backends: { fake: {} },
      cacheEnabled: true, historyEnabled: false, breakerEnabled: false,
      cacheKeyFields: { ...base.cacheKeyFields }, backendCacheKeyFields: { fake: { ...fields } },
    });
    let opts = mk();
    const cache = new Map();
    const provider = createUnifiedSearchProvider({
      ctx: {}, cache: { get: (k) => cache.get(k) ?? null, set: (k, v) => cache.set(k, { value: v, age: 0 }) },
      history: undefined, backends: { fake: backend }, resolveOptions: () => opts,
    });
    await provider.search({ query: "cache fields", maxResults: 2 }, new AbortController().signal);
    opts = mk();
    opts.backendCacheKeyFields.fake[field] = next;
    await provider.search({ query: "cache fields", maxResults: 2 }, new AbortController().signal);
    assert.equal(calls, 2, `changing backend ${field} must miss the cache`);
  }
});

test("changing concurrency invalidates the cache because it changes the started set", async () => {
  const base = resolveOptions(CTX, {});
  let calls = 0;
  const backend = { id: "fake", available: () => true, async search() {
    calls += 1;
    return { sources: [{ url: `https://example.com/${calls}` }] };
  } };
  const mk = (concurrency) => ({
    ...base, enabledBackends: ["fake"], backends: { fake: {} }, concurrency,
    cacheEnabled: true, historyEnabled: false, breakerEnabled: false,
    cacheKeyFields: { ...base.cacheKeyFields, concurrency },
    backendCacheKeyFields: { fake: { apiKeyEnv: "FAKE_KEY", baseURL: "https://a.example", model: "m1", safeSearch: true, includeDomains: [], excludeDomains: [] } },
  });
  let opts = mk(6);
  const cache = new Map();
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: { get: (k) => cache.get(k) ?? null, set: (k, v) => cache.set(k, { value: v, age: 0 }) },
    history: undefined, backends: { fake: backend }, resolveOptions: () => opts,
  });
  await provider.search({ query: "concurrency cache", maxResults: 2 }, new AbortController().signal);
  opts = mk(1);
  await provider.search({ query: "concurrency cache", maxResults: 2 }, new AbortController().signal);
  assert.equal(calls, 2);
});

test("provider ready() reflects a resolvable key, not just availability", async () => {
  const base = resolveOptions(CTX, {});
  const backend = (id, requiresKey) => ({ id, available: () => true, async search() { return { sources: [] }; } });
  const make = (ids, key) => createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined,
    backends: { keyed: backend("keyed", true), free: backend("free", false) },
    resolveOptions: () => ({
      ...base, enabledBackends: ids, backends: {
        keyed: { requiresKey: true, resolveApiKey: key },
        free: { requiresKey: false },
      },
    }),
  });
  assert.equal(await make(["keyed"], async () => undefined).ready(), false);
  assert.equal(await make(["keyed"], async () => "k").ready(), true);
  assert.equal(await make(["keyed", "free"], async () => undefined).ready(), true);
  assert.equal(await make(["keyed"], async () => { throw new Error("no store"); }).ready(), false);
});

test("publishedAt is normalized to ISO on the fresh result path", async () => {
  const base = resolveOptions(CTX, {});
  const backend = { id: "fake", available: () => true, async search() { return { sources: [
    { url: "https://example.com/a", publishedAt: "2024-01-02" },
    { url: "https://example.com/b", publishedAt: "2 days ago" },
  ] }; } };
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache: undefined, history: undefined, backends: { fake: backend },
    resolveOptions: () => ({ ...base, enabledBackends: ["fake"], backends: { fake: {} }, cacheEnabled: false, historyEnabled: false, breakerEnabled: false }),
  });
  const out = await provider.search({ query: "dates", maxResults: 5 }, new AbortController().signal);
  assert.equal(out.sources[0].publishedAt, "2024-01-02T00:00:00.000Z");
  assert.equal(Object.hasOwn(out.sources[1], "publishedAt"), false, "a relative age is not ISO");
});
