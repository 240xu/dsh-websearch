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

for (const intervention of ["balanced", "thorough", "official"]) {
  test(`${intervention}: title deduplication respects versions and application routes`, async () => {
    for (const [a, b] of [
      ["#/v2/auth", "#/v3/auth"], ["#!/auth", "#!/about"], ["#/login", ""],
      ["docs/1.24/help", "docs/1.26/help"], ["v1.2.3/help", "v1.3.2/help"],
      ["v1.2.3-beta.1/help", "v1.2.3-beta.2/help"],
      ["docs/latest-v20.x/api/test.html", "docs/latest-v22.x/api/test.html"],
      ["docs/2024a/time", "docs/2024b/time"], ["manual?version=1", "manual?version=2"],
    ]) {
      const sources = [source(`https://d.example/${a}`, "Manual"), source(`https://d.example/${b}`, "Manual", "second")];
      const provider = providerFor({ a: backend("a", async () => ({ sources })) }, { intervention, dedupStrategy: "url+title" });
      const result = await provider.search({ query: "manual", maxResults: 2 });
      assert.equal(result.sources.length, 2, `${a}, ${b}`);
      assert.equal(result.sources.find(s => s.url === sources[0].url).snippet, undefined);
    }
    const sources = [source("https://v6.db.example/docs/usage", "Usage"), source("https://v7.db.example/docs/usage", "Usage")];
    const provider = providerFor({ a: backend("a", async () => ({ sources })) }, { intervention, dedupStrategy: "url+title" });
    assert.equal((await provider.search({ query: "usage", maxResults: 2 })).sources.length, 2);
  });
}

for (const intervention of ["balanced", "thorough"]) {
  for (const dedupStrategy of ["url", "url+title"]) {
    test(`${intervention} ${dedupStrategy}: aliases backfill but do not displace an independent chapter`, async () => {
      const sources = [
        source("https://www.db.test/docs/16/filters?utm_source=r", "Row filters"),
        source("http://db.test/docs/16/filters", "Row filters", "mirror detail"),
        source("https://db.test/docs/16/filters", "Database: Row filters"),
        source("https://independent.example/usage", "Replication"),
      ];
      const provider = providerFor({ a: backend("a", async () => ({ sources })) }, { intervention, dedupStrategy });
      const search = maxResults => provider.search({ query: "row filters", maxResults });
      const top = await search(2);
      assert.equal(top.sources[1].url, sources[3].url);
      assert.equal(top.truncated, true);
      const full = await search(4);
      assert.equal(full.sources.length, 4);
      assert.equal(full.sources.find(s => s.url === sources[0].url).snippet, undefined);
      assert.equal(full.truncated, false);
    });
  }
}

test("alias deferral cannot displace a protected document with a distinct title version", async () => {
  const query = "Orbit 7.2 export API";
  const unknown = source("http://docs.orbit.example/manual/export", "Export", query);
  const exact = source("https://docs.orbit.example/manual/export", "Export — Orbit 7.2");
  const others = Array.from({ length: 6 }, (_, i) => source(`https://other${i}.test/story`, `${query} ${i}`));
  for (const dedupStrategy of ["url", "url+title"]) {
    const provider = providerFor({
      a: backend("a", async () => ({ sources: [unknown, exact, ...others] })),
      b: backend("b", async () => ({ sources: [unknown, ...others] })),
    }, { dedupStrategy });
    const result = await provider.search({ query, maxResults: 3 });
    assert.equal(result.sources[0].url, unknown.url);
    assert.ok(result.sources.some(s => s.url === exact.url), dedupStrategy);
  }
});

test("official ordering is unchanged; balanced requires non-root, same port, path, parameters and title evidence", async () => {
  const urls = ["https://db.test/", "https://www.db.test/", "https://db.test/doc?x=1", "http://db.test/doc?x=2",
    "https://db.test:8080/doc?x=1", "https://db.test/Doc?x=1", "https://www.db.test/doc?x=1", "https://third.test/foo"];
  for (const intervention of ["official", "balanced"]) {
    const sources = urls.map((url, i) => source(url, i === 6 && intervention === "balanced" ? "Different" : "Guide"));
    const provider = providerFor({ a: backend("a", async () => ({ sources })) }, { intervention });
    const result = await provider.search({ query: "guide", maxResults: 8 });
    assert.deepEqual(result.sources.map(s => s.url), urls);
  }
});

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
