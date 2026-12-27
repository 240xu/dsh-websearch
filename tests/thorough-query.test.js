// tests/thorough-query.test.js — thorough-only multi-query variants preserve
// shared conditions, constraints, case and versions.
// Run: node --test tests/thorough-query.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveOptions } from "../lib/index.js";
import { createUnifiedSearchProvider } from "../lib/provider.js";
import { cacheKeyFor } from "../lib/cache.js";
import * as multiquery from "../lib/multiquery.js";

const CTX = { get: () => undefined };
const HOST_CAP = 10;

function providerOptions({ intervention = "thorough", multiQueryEnabled = true } = {}) {
  const base = resolveOptions(CTX, {
    intervention,
    numResults: HOST_CAP,
    resultTelemetry: false,
    multiQueryEnabled,
  });
  return {
    ...base,
    enabledBackends: ["fake"],
    backends: { fake: {} },
    filters: {},
    safeSearch: true,
    dedupStrategy: "url",
    concurrency: 2,
    backendTimeoutMs: 5000,
    language: "",
    recency: "any",
    cacheEnabled: false,
    breakerEnabled: false,
    historyEnabled: false,
  };
}

async function searchWith(opts, { query, handlesAllVariants = false, cache } = {}) {
  const calls = [];
  const backend = {
    id: "fake",
    ...(handlesAllVariants ? { handlesAllVariants: true } : {}),
    available: () => true,
    async search(request) {
      calls.push({
        query: request.query,
        searchPlan: request.searchPlan === undefined
          ? undefined
          : { objective: request.searchPlan.objective, queries: [...request.searchPlan.queries] },
      });
      return { sources: [{ url: `https://example.com/${calls.length}`, title: "t" }] };
    },
  };
  const provider = createUnifiedSearchProvider({
    ctx: {},
    cache,
    history: undefined,
    backends: { fake: backend },
    resolveOptions: () => ({ ...opts, cacheEnabled: cache !== undefined || opts.cacheEnabled }),
  });
  const result = await provider.search({ query, maxResults: HOST_CAP }, new AbortController().signal);
  return { calls, sent: calls.map((call) => call.query), result };
}

function cacheStore() {
  const store = new Map();
  return {
    store,
    get: (key) => store.get(key) ?? null,
    set: (key, value) => store.set(key, { value, age: 0 }),
  };
}

function legacyKeyFor(opts, query, mode) {
  const resultOptions = { ...opts.cacheKeyFields };
  for (const id of opts.enabledBackends ?? []) {
    for (const [key, value] of Object.entries(opts.backendCacheKeyFields?.[id] ?? {})) {
      resultOptions[`${id}.${key}`] = value;
    }
  }
  resultOptions.queryLanguage = /[\u4e00-\u9fff]/.test(query) ? "zh" : "en";
  resultOptions.hostMaxResults = HOST_CAP;
  return cacheKeyFor({
    query,
    filters: {},
    maxResults: HOST_CAP,
    backends: opts.enabledBackends,
    mode,
    resultOptions,
  });
}

test("shared comparison terms keep the shared tail on both entities", async () => {
  const q = "Redis 和 Valkey 集群故障转移";
  const { sent, calls } = await searchWith(providerOptions(), { query: q });
  assert.deepEqual(sent, [q, "Redis 集群故障转移", "Valkey 集群故障转移"]);
  assert.equal(calls.length, 3, "one backend call per variant, including the original");
});

test("C3 keeps shared conditions on both sides of the comparison", async () => {
  const q = "pnpm vs npm workspace 协议差异";
  const { sent } = await searchWith(providerOptions(), { query: q });
  assert.deepEqual(sent, [q, "pnpm workspace 协议差异", "npm workspace 协议差异"]);
});

test("C4 independent complete subtopics split without redistributing text", async () => {
  const q = "DSH 0.3 插件安装 和 Windows 签名";
  const { sent } = await searchWith(providerOptions(), { query: q });
  assert.deepEqual(sent, [q, "DSH 0.3 插件安装", "Windows 签名"]);
});

test("protected expressions run only the original query", async () => {
  const queries = [
    '"Redis" 和 "Valkey" 集群故障转移',
    "site:docs.k8s.example 存活探针 和 就绪探针",
    "Redis 和 Valkey 集群故障转移 -Redis",
    "research and development spending at Apple",
    "Apache Spark 和 Apache Flink 性能对比",
    "柔和光线和自然光",
    "性能对比 结果",
    "Redis vs Apache Kafka performance",
    "Linux 和 Windows 11 对比",
    "Redis vs Valkey 8.0 failover",
    "SITE:foo.org vs Foo licensing",
    "InTitle:Redis 和 Valkey 集群故障转移",
    "intext:Redis vs Valkey pricing",
    "allinanchor:Redis 和 Valkey 集群故障转移",
    "谷歌 和 微软云服务价格",
  ];
  for (const q of queries) {
    const { sent, calls } = await searchWith(providerOptions(), { query: q });
    assert.deepEqual(sent, [q], `${q}: must not derive variants`);
    assert.equal(calls.length, 1, `${q}: only one backend request`);
  }
});

test("versions, English and unspaced mixed-script comparisons are preserved", async () => {
  const cases = [
    ["Node.js 24 vs Node.js 22 performance", ["Node.js 24 performance", "Node.js 22 performance"]],
    ["Redis vs Valkey cluster failover", ["Redis cluster failover", "Valkey cluster failover"]],
    ["Redis和Valkey集群故障转移", ["Redis集群故障转移", "Valkey集群故障转移"]],
    ["Redis和Valkey集群故障转移对比", ["Redis集群故障转移对比", "Valkey集群故障转移对比"]],
    ["Redis 7.2 和 Valkey 8.0 集群故障转移", ["Redis 7.2 集群故障转移", "Valkey 8.0 集群故障转移"]],
    ["Redis 与 Valkey 集群故障转移", ["Redis 集群故障转移", "Valkey 集群故障转移"]],
    ["Redis versus Valkey failover", ["Redis failover", "Valkey failover"]],
    ["华为 和 小米 手机对比", ["华为 手机对比", "小米 手机对比"]],
    ["微信 和 WhatsApp 差异", ["微信 差异", "WhatsApp 差异"]],
  ];
  for (const [q, expectedVariants] of cases) {
    const { sent } = await searchWith(providerOptions(), { query: q });
    assert.deepEqual(sent, [q, ...expectedVariants], q);
  }
});

test("thorough multi-query is opt-in: default off sends only the original", async () => {
  const q = "Redis 和 Valkey 集群故障转移";
  const defaultThorough = await searchWith(providerOptions({ multiQueryEnabled: false }), { query: q });
  assert.deepEqual(defaultThorough.sent, [q]);
  assert.equal(defaultThorough.calls.length, 1, "no extra backend call without explicit multi-query");
});

test("balanced keeps the old deriveSubQueries variants", async () => {
  const c1 = "Redis 和 Valkey 集群故障转移";
  const balancedC1 = await searchWith(providerOptions({ intervention: "balanced" }), { query: c1 });
  assert.deepEqual(balancedC1.sent, [c1, "Redis", "Valkey 集群故障转移"]);

  const c3 = "pnpm vs npm workspace 协议差异";
  const balancedC3 = await searchWith(providerOptions({ intervention: "balanced" }), { query: c3 });
  assert.deepEqual(balancedC3.sent, [c3, "pnpm", "npm workspace 协议差异"]);
});

test("a plan-only backend receives one merged request with the thorough variants", async () => {
  const q = "Redis 和 Valkey 集群故障转移";
  const { calls, sent } = await searchWith(providerOptions(), { query: q, handlesAllVariants: true });
  assert.equal(calls.length, 1, "the plan-capable backend is called once");
  assert.deepEqual(sent, [q]);
  assert.deepEqual(calls[0].searchPlan, {
    objective: q,
    queries: [q, "Redis 集群故障转移", "Valkey 集群故障转移"],
  });
});

test("thorough cache keys carry their own version marker and other tiers keep theirs", async () => {
  const q = "Redis 和 Valkey 集群故障转移";

  // Non-thorough cache keys keep their historical mode strings.
  const balancedOpts = providerOptions({ intervention: "balanced", multiQueryEnabled: false });
  const balancedCache = cacheStore();
  const balanced = await searchWith(balancedOpts, { query: q, cache: balancedCache });
  assert.equal(balanced.calls.length, 1);
  assert.deepEqual([...balancedCache.store.keys()], [legacyKeyFor(balancedOpts, q, "single")]);

  // A stale entry under the pre-marker thorough key must not be served.
  for (const [multiQueryEnabled, oldMode, expectedCalls] of [
    [true, "multi+coverage", 3],
    [false, "single+coverage", 1],
  ]) {
    const opts = providerOptions({ intervention: "thorough", multiQueryEnabled });
    const oldKey = legacyKeyFor(opts, q, oldMode);
    const stale = { url: "https://stale.example/old", title: "stale" };
    const cache = cacheStore();
    cache.store.set(oldKey, {
      value: { sources: [stale], backendsOk: 1, backendsTotal: 1 },
      age: 0,
    });

    const first = await searchWith(opts, { query: q, cache });
    assert.equal(first.calls.length, expectedCalls, "legacy thorough cache entry must miss");
    assert.ok(!first.result.sources.some((source) => source.url === stale.url));
    assert.equal(cache.store.size, 2, "the result is stored under the versioned thorough key");

    const wrote = await searchWith(opts, { query: q, cache });
    assert.equal(wrote.calls.length, 0, "the versioned thorough key is still cacheable");
    assert.deepEqual(wrote.result.sources, first.result.sources, "a cache hit returns the first sources");
  }
});

test("deriveThoroughQueries has the public shape and bounds", () => {
  assert.equal(typeof multiquery.deriveThoroughQueries, "function");
  const derive = multiquery.deriveThoroughQueries;
  assert.deepEqual(derive(""), []);
  assert.deepEqual(derive("   "), []);
  assert.deepEqual(derive("Redis 持久化"), ["Redis 持久化"]);
  const q = "Redis 和 Valkey 集群故障转移";
  const variants = derive(q);
  assert.equal(variants[0], q, "the original query is always first");
  assert.ok(variants.length <= multiquery.MAX_SUB_QUERIES, "at most three variants");
  assert.equal(new Set(variants).size, variants.length, "variants are unique");
});
