// Thorough-mode provider behavior: list-preserving fusion, metadata fill,
// caching, empty/cancel handling and host truncation.
//
// Run: node --test tests/thorough-provider.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveOptions } from "../lib/index.js";
import { createUnifiedSearchProvider } from "../lib/provider.js";

const CTX = { get: () => undefined };

function backend(id, search) {
  return { id, available: () => true, search };
}

function providerFor(backends, {
  intervention = "thorough",
  dedupStrategy = "url",
  cache,
  numResults = 10,
  multiQueryEnabled = false,
} = {}) {
  const ids = Object.keys(backends);
  const base = resolveOptions(CTX, {
    intervention,
    numResults,
    resultTelemetry: false,
    resultHeader: false,
    multiQueryEnabled: intervention === "thorough" && multiQueryEnabled,
  });
  return createUnifiedSearchProvider({
    ctx: {},
    history: undefined,
    cache,
    backends,
    resolveOptions: () => ({
      ...base,
      enabledBackends: ids,
      backends: Object.fromEntries(ids.map((id) => [id, {}])),
      filters: {},
      safeSearch: true,
      dedupStrategy,
      concurrency: 4,
      backendTimeoutMs: 5000,
      language: "",
      recency: "any",
      cacheEnabled: cache !== undefined,
      breakerEnabled: false,
      historyEnabled: false,
      resultHeader: false,
      resultTelemetry: false,
    }),
  });
}

const source = (url, title, snippet) => ({ url, title, snippet });

test("thorough ranks per-backend lists instead of a flattened merged list", async () => {
  const shared = source("https://shared.example/page", "alpha beta guide", "alpha beta details");
  const a1 = source("https://a.example/page", "alpha beta guide", "alpha beta details");
  const b2 = source("https://b.example/page", "alpha beta guide", "alpha beta details");
  const provider = providerFor({
    a: backend("a", async () => ({ sources: [{ ...a1 }, { ...shared }] })),
    b: backend("b", async () => ({ sources: [{ ...shared }, { ...b2 }] })),
  });
  const result = await provider.search({ query: "alpha beta", maxResults: 3 }, new AbortController().signal);
  assert.equal(result.sources[0].url, shared.url, "presence in both backend lists gives both rank votes");
  assert.equal(result.sources.length, 3);
});

test("title dedupe cannot copy cross-URL fields while same-URL fill still completes", async () => {
  const primary = source("https://one.example/story", "Alpha Beta Guide");
  const mirror = {
    url: "https://two.example/story",
    title: "Alpha Beta Guide",
    snippet: "mirror-only details",
    publishedAt: "2026-01-03",
  };
  const dedupeProvider = providerFor({
    a: backend("a", async () => ({ sources: [{ ...primary }] })),
    b: backend("b", async () => ({ sources: [{ ...mirror }] })),
  }, { dedupStrategy: "url+title" });
  const deduped = await dedupeProvider.search({ query: "alpha beta", maxResults: 2 }, new AbortController().signal);
  assert.equal(deduped.sources.length, 1);
  assert.equal(deduped.sources[0].url, primary.url, "the higher-ranked page is the representative");
  assert.equal(Object.hasOwn(deduped.sources[0], "snippet"), false, "mirror snippet is not donated");
  assert.equal(Object.hasOwn(deduped.sources[0], "publishedAt"), false, "mirror date is not donated");

  const first = source("https://same.example/page?utm_source=feed#frag", "Alpha Beta Guide");
  const second = {
    url: "https://same.example/page",
    title: "Alpha Beta Guide",
    snippet: "Alpha Beta details",
    publishedAt: "2026-01-03",
  };
  const fillProvider = providerFor({
    a: backend("a", async () => ({ sources: [{ ...first }] })),
    b: backend("b", async () => ({ sources: [{ ...second }] })),
  });
  const filled = await fillProvider.search({ query: "alpha beta", maxResults: 2 }, new AbortController().signal);
  assert.equal(filled.sources.length, 1);
  assert.equal(filled.sources[0].url, first.url, "same canonical URL keeps the first raw URL");
  assert.equal(filled.sources[0].snippet, "Alpha Beta details");
  assert.equal(filled.sources[0].publishedAt, "2026-01-03T00:00:00.000Z");
});

test("thorough cache replays the ranked result and stays isolated from balanced", async () => {
  const calls = [];
  const shared = source("https://shared.example/page", "alpha beta guide", "alpha beta details");
  const a1 = source("https://a.example/page", "alpha beta guide", "alpha beta details");
  const b2 = source("https://b.example/page", "alpha beta guide", "alpha beta details");
  const backends = {
    a: backend("a", async () => { calls.push("a"); return { sources: [{ ...a1 }, { ...shared }] }; }),
    b: backend("b", async () => { calls.push("b"); return { sources: [{ ...shared }, { ...b2 }] }; }),
  };
  const store = new Map();
  const cache = {
    get: (key) => store.get(key) ?? null,
    set: (key, value) => store.set(key, { value, age: 0 }),
  };
  const balanced = providerFor(backends, { intervention: "balanced", cache });
  const thorough = providerFor(backends, { intervention: "thorough", cache });

  const balancedOut = await balanced.search({ query: "alpha beta", maxResults: 3 }, new AbortController().signal);
  assert.equal(balancedOut.sources[0].url, a1.url, "balanced keeps the legacy fan-out order");
  assert.equal(calls.length, 2);

  const first = await thorough.search({ query: "alpha beta", maxResults: 3 }, new AbortController().signal);
  assert.equal(calls.length, 4, "thorough does not reuse the balanced cache entry");
  assert.equal(first.sources[0].url, shared.url);
  assert.equal(store.size, 2, "balanced and thorough write separate cache keys");

  const hit = await thorough.search({ query: "alpha beta", maxResults: 3 }, new AbortController().signal);
  assert.equal(calls.length, 4, "thorough cache hit performs no backend calls");
  assert.deepEqual(hit.sources, first.sources);
});

test("thorough empty results and an empty main variant do not fail or fabricate sources", async () => {
  const emptyProvider = providerFor({
    a: backend("a", async () => ({ sources: [] })),
    b: backend("b", async () => ({ sources: [] })),
  });
  const empty = await emptyProvider.search({ query: "alpha beta", maxResults: 3 }, new AbortController().signal);
  assert.deepEqual(empty.sources, []);
  assert.equal(empty.truncated, false);

  const derived = source("https://valkey.example/failover", "Valkey 集群故障转移", "Valkey 集群故障转移步骤");
  let call = 0;
  const multi = providerFor({
    a: backend("a", async () => {
      call += 1;
      return { sources: call === 1 ? [] : [{ ...derived }] };
    }),
  }, { multiQueryEnabled: true });
  const out = await multi.search({ query: "Redis 和 Valkey 集群故障转移", maxResults: 3 }, new AbortController().signal);
  assert.deepEqual(out.sources.map((entry) => entry.url), [derived.url], "derived results survive an empty main list");
});

test("thorough provider rejects caller cancellation without returning partial results", async () => {
  let calls = 0;
  let controller;
  const provider = providerFor({
    a: backend("a", async () => {
      calls += 1;
      controller.abort();
      return { sources: [{ url: "https://a.example/1", title: "alpha beta" }] };
    }),
  });
  controller = new AbortController();
  await assert.rejects(
    provider.search({ query: "alpha beta", maxResults: 3 }, controller.signal),
    (error) => error?.code === "WEB_ABORTED",
  );
  assert.equal(calls, 1);
});

test("thorough truncation uses the uncut rank length at the host cap", async () => {
  const sources = Array.from({ length: 12 }, (_, index) => ({
    url: `https://many.example/${index}`,
    title: `alpha beta ${index}`,
    snippet: "alpha beta",
  }));
  const provider = providerFor({
    a: backend("a", async () => ({ sources: sources.map((entry) => ({ ...entry })) })),
  }, { numResults: 10 });
  const userCut = await provider.search({ query: "alpha beta", maxResults: 20 }, new AbortController().signal);
  assert.equal(userCut.sources.length, 10);
  assert.equal(userCut.truncated, false, "a numResults preference cut is not seam truncation");
  const hostCut = await provider.search({ query: "alpha beta", maxResults: 10 }, new AbortController().signal);
  assert.equal(hostCut.sources.length, 10);
  assert.equal(hostCut.truncated, true, "the untruncated rank list exceeds the host bound");
});
