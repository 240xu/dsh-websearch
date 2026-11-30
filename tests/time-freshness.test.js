// tests/time-freshness.test.js — time-sensitive queries must not replay stale results.
//
// Audit 167 backlog T1: cacheKeyFor carried no time semantics and cacheTtl can
// be 24h, so "latest X" could be answered from yesterday's entry. The fix gives
// recency-intent queries their own freshness window: the window index enters
// the cache key, and a window of 0 bypasses the cache for them.
//
// Run: node --test tests/time-freshness.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { isTimeSensitiveQuery, freshnessBucketFor } from "../lib/util/time.js";
import { resolveOptions } from "../lib/index.js";
import { createUnifiedSearchProvider } from "../lib/provider.js";

const CTX = { get: () => undefined };

test("recency-intent queries are detected in English and Chinese", () => {
  for (const query of [
    "latest pnpm version",
    "what is the newest Node LTS",
    "current price of bitcoin",
    "today's weather in Shanghai",
    "pnpm version history",
    "最新 人民币 汇率",
    "目前 iPhone 价格",
    "今天的天气",
  ]) {
    assert.equal(isTimeSensitiveQuery(query), true, query);
  }
  for (const query of [
    "how to write a for loop",
    "node.js streams api",
    "rust ownership rules",
    "和平精英 灵敏度设置",
    "",
  ]) {
    assert.equal(isTimeSensitiveQuery(query), false, query);
  }
});

test("the freshness bucket advances with the window and yields null when disabled", () => {
  const window = 300_000;
  const a = freshnessBucketFor("latest x", 1_000_000, window);
  const b = freshnessBucketFor("latest x", 1_000_000 + window, window);
  const same = freshnessBucketFor("latest x", 1_000_000 + 10, window);
  assert.ok(a && b && same);
  assert.equal(same.bucket, a.bucket, "a query inside the window shares one bucket");
  assert.equal(b.bucket, a.bucket + 1, "the next window starts a new bucket");
  assert.equal(freshnessBucketFor("latest x", 1_000_000, 0), null, "0 disables the cache for these");
  assert.equal(freshnessBucketFor("rust ownership", 1_000_000, window), null, "ordinary queries are unaffected");
});

test("resolveOptions exposes the freshness window with the 300s default", () => {
  assert.equal(resolveOptions(CTX, {}).timeSensitiveCacheTtlS, 300);
  assert.equal(resolveOptions(CTX, { timeSensitiveCacheTtl: 60 }).timeSensitiveCacheTtlS, 60);
  assert.equal(resolveOptions(CTX, { timeSensitiveCacheTtl: 0 }).timeSensitiveCacheTtlS, 0);
  assert.equal("timeSensitiveCacheTtlS" in resolveOptions(CTX, {}).cacheKeyFields, false,
    "the window is a cache-control value, not a result-shaping one");
});

/** Provider wired to a recording cache; deterministic backends, no network. */
function providerWith(cache, overrides = {}) {
  return createUnifiedSearchProvider({
    ctx: {}, cache, history: undefined,
    backends: { b: { id: "b", available: () => true, async search() { return { sources: [{ url: "https://b.example/1", title: "b" }] }; } } },
    resolveOptions: () => ({
      ...resolveOptions(CTX, {}),
      enabledBackends: ["b"], backends: { b: {} }, filters: {},
      safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 1000,
      language: "", recency: "any", cacheEnabled: true, breakerEnabled: false, historyEnabled: false,
      ...overrides,
    }),
  });
}

/** Cache stub that records keys and always misses, so every search fans out. */
function recordingCache() {
  const keys = [];
  return {
    keys,
    get: (key) => { keys.push(key); return undefined; },
    set: () => {},
  };
}

test("a time-sensitive query keys on its window; a later window misses", async () => {
  const realNow = Date.now;
  const cache = recordingCache();
  const provider = providerWith(cache);
  try {
    Date.now = () => 1_000_000;
    await provider.search({ query: "latest pnpm version", maxResults: 3 }, new AbortController().signal);
    Date.now = () => 1_000_000 + 10_000;
    await provider.search({ query: "latest pnpm version", maxResults: 3 }, new AbortController().signal);
    Date.now = () => 1_000_000 + 400_000; // next 300s window
    await provider.search({ query: "latest pnpm version", maxResults: 3 }, new AbortController().signal);
    assert.equal(cache.keys.length, 3);
    assert.equal(cache.keys[0], cache.keys[1], "same window shares one key");
    assert.notEqual(cache.keys[1], cache.keys[2], "the next window must not replay the older answer");
  } finally {
    Date.now = realNow;
  }
});

test("an ordinary query keeps one stable key across windows", async () => {
  const realNow = Date.now;
  const cache = recordingCache();
  const provider = providerWith(cache);
  try {
    Date.now = () => 1_000_000;
    await provider.search({ query: "rust ownership rules", maxResults: 3 }, new AbortController().signal);
    Date.now = () => 1_000_000 + 400_000;
    await provider.search({ query: "rust ownership rules", maxResults: 3 }, new AbortController().signal);
    assert.equal(cache.keys.length, 2);
    assert.equal(cache.keys[0], cache.keys[1], "normal queries keep the existing cache behaviour");
  } finally {
    Date.now = realNow;
  }
});

test("a zero window bypasses the cache for time-sensitive queries only", async () => {
  const cache = recordingCache();
  const provider = providerWith(cache, { timeSensitiveCacheTtlS: 0 });
  await provider.search({ query: "latest pnpm version", maxResults: 3 }, new AbortController().signal);
  assert.equal(cache.keys.length, 0, "no read, no write for recency queries when disabled");
  await provider.search({ query: "rust ownership rules", maxResults: 3 }, new AbortController().signal);
  assert.equal(cache.keys.length, 1, "ordinary queries still use the cache");
});

// --- detector coverage (audit 181) ------------------------------------------
//
// The keyword list is deliberately fixed; the risk is a false negative, because
// that replays a stale answer for a full cache TTL. These phrasings were missed
// before the list was widened.
test("recency intent covers question forms, recency adjectives and schedules", () => {
  const timeSensitive = [
    "what is the Node LTS version now",
    "when does Node 25 come out",
    "upcoming Chrome release schedule",
    "recent Node security advisories",
    "just released pnpm 10",
    "trending repos this week",
    "who won the game last night",
    "as of today what is the LTS",
    "Node.js 版本时间表",
    "上次发布是什么时候",
    "React 19 发布计划",
    "Python 最新版本",
  ];
  for (const query of timeSensitive) {
    assert.equal(isTimeSensitiveQuery(query), true, `${query} asks for current state`);
  }
  const ordinary = [
    "how to install pnpm",
    "Promise.all semantics",
    "vite config example",
    "React useEffect cleanup pattern",
    "typescript satisfies operator",
    "postgres index types",
    "如何配置 nginx 反向代理",
    "什么是事件循环",
    "how do I know if a port is open",
  ];
  for (const query of ordinary) {
    assert.equal(isTimeSensitiveQuery(query), false, `${query} does not expire`);
  }
});

test("question-form queries reach the freshness path instead of the generic cache", async () => {
  // With a zero window a *detected* query never touches the cache. These phrasings
  // were not detected before, so they would have been cached for the full TTL.
  for (const query of ["when does Node 25 come out", "upcoming Chrome release schedule", "Node.js 版本时间表"]) {
    const cache = recordingCache();
    const provider = providerWith(cache, { timeSensitiveCacheTtlS: 0 });
    await provider.search({ query, maxResults: 3 }, new AbortController().signal);
    assert.equal(cache.keys.length, 0, `${query} must bypass the cache when the window is 0`);
  }
});
