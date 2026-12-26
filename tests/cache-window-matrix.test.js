// tests/cache-window-matrix.test.js — cacheTtl × freshness window, as a matrix.
//
// Audit 181 widened the recency detector; the separate question is what the two
// TTL settings do to each other. The invariants below are the ones a user relies on:
//   - `cacheTtl: 0` is "no-store": no reads and no writes, for any query;
//   - a recency query with a zero window bypasses the cache entirely;
//   - an ordinary entry lives until cacheTtl and then misses;
//   - a recency entry lives until its window rolls, whichever comes first;
//   - no configuration replays an entry older than min(cacheTtl, window) for a
//     recency query.
//
// Run: node --test tests/cache-window-matrix.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createUnifiedSearchProvider } from "../lib/provider.js";
import { readFileSync } from "node:fs";
import { createSearchCache } from "../lib/cache.js";
import { createHistoryStore } from "../lib/history.js";
import { resolveOptions } from "../lib/index.js";
import { resolveStorePaths } from "../lib/store-paths.js";

const CTX = { get: () => undefined };
const realNow = Date.now;
const bases = new Map();
const dirs = [];
afterEach(() => {
  Date.now = realNow;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * The real disk cache (it owns the TTL rule) with access recording on top.
 * @param {number} ttlS - entry lifetime in seconds, as the settings provide it.
 * @returns {{ cache: object, reads: string[], writes: string[] }} instrumented cache.
 */
function recordingCache(ttlS) {
  const dir = mkdtempSync(path.join(tmpdir(), "wsc-matrix-"));
  dirs.push(dir);
  const inner = createSearchCache({ dir, ttlMs: () => ttlS * 1000, maxEntries: 20 });
  const reads = [];
  const writes = [];
  return {
    reads, writes,
    cache: {
      get: (key) => { reads.push(key); return inner.get(key); },
      set: (key, value) => { writes.push(key); return inner.set(key, value); },
    },
  };
}

/** Provider over one fake backend, with a stubbed clock. */
function providerWith(cache, overrides = {}, history = undefined) {
  let calls = 0;
  const provider = createUnifiedSearchProvider({
    ctx: {}, cache, history,
    backends: {
      b: { id: "b", available: () => true, async search() { calls += 1; return { sources: [{ url: `https://b.example/${calls}`, title: "b", snippet: "s" }] }; } },
    },
    resolveOptions: () => ({
      ...resolveOptions(CTX, {}),
      enabledBackends: ["b"], backends: { b: {} }, filters: {},
      safeSearch: true, dedupStrategy: "url", concurrency: 1, backendTimeoutMs: 1000,
      language: "", recency: "any", cacheEnabled: true, breakerEnabled: false, historyEnabled: false,
      cacheTtlS: 900, timeSensitiveCacheTtlS: 300,
      ...overrides,
    }),
  });
  return { provider, calls: () => calls };
}

/**
 * Run `fn` at a fake wall clock, restoring the real one afterwards.
 *
 * The base is aligned to the freshness window: `t=0` must sit exactly on a bucket
 * boundary, otherwise a query at `t=0` and another at `t=120s` can straddle one and
 * the "same window is served from cache" case becomes a false failure.
 *
 * @param {number} ms - milliseconds after the aligned base.
 * @param {() => Promise<unknown>} fn - work to run at that instant.
 * @param {number} [windowMs] - freshness window the clock must align to.
 */
async function at(ms, fn, windowMs = 300_000) {
  if (!bases.has(windowMs)) bases.set(windowMs, Math.ceil(realNow() / windowMs) * windowMs);
  const base = bases.get(windowMs);
  Date.now = () => base + ms;
  try { return await fn(); } finally { Date.now = realNow; }
}

const search = (provider, query) => provider.search({ query, maxResults: 3 }, new AbortController().signal);

test("cacheTtl: 0 is no-store for ordinary and recency queries alike", async () => {
  for (const query of ["rust ownership rules", "latest pnpm version"]) {
    const { cache, reads, writes } = recordingCache(0);
    const { provider, calls } = providerWith(cache, { cacheTtlS: 0 });
    await at(0, () => search(provider, query));
    await at(1000, () => search(provider, query));
    assert.equal(calls(), 2, `${query}: nothing may be replayed when the TTL is 0`);
    assert.equal(writes.length, 0, `${query}: a zero TTL must not write an entry`);
    assert.equal(reads.length, 0, `${query}: a zero TTL must not even probe the cache`);
  }
});

test("a zero recency window bypasses the cache only for recency queries", async () => {
  const { cache } = recordingCache(900);
  const { provider, calls } = providerWith(cache, { timeSensitiveCacheTtlS: 0 });
  await at(0, () => search(provider, "latest pnpm version"));
  await at(1000, () => search(provider, "latest pnpm version"));
  assert.equal(calls(), 2, "recency queries are never cached with a zero window");
  await at(2000, () => search(provider, "rust ownership rules"));
  await at(3000, () => search(provider, "rust ownership rules"));
  assert.equal(calls(), 3, "ordinary queries still use the cache");
});

test("an ordinary entry lives until cacheTtl and then misses", async () => {
  const { cache } = recordingCache(60);
  const { provider, calls } = providerWith(cache, { cacheTtlS: 60 });
  await at(0, () => search(provider, "rust ownership rules"));
  await at(30_000, () => search(provider, "rust ownership rules"));
  assert.equal(calls(), 1, "inside the TTL the entry is served");
  await at(61_000, () => search(provider, "rust ownership rules"));
  assert.equal(calls(), 2, "past the TTL it is not");
});

test("a recency entry never outlives its window, even with a 24h cacheTtl", async () => {
  const { cache } = recordingCache(86_400);
  const { provider, calls } = providerWith(cache, { cacheTtlS: 86_400, timeSensitiveCacheTtlS: 300 });
  await at(0, () => search(provider, "latest pnpm version"), 300_000);
  await at(120_000, () => search(provider, "latest pnpm version"), 300_000);
  assert.equal(calls(), 1, "the same window is served from cache");
  await at(301_000, () => search(provider, "latest pnpm version"), 300_000);
  assert.equal(calls(), 2, "the next window must re-query even though the TTL is a day");
});

test("cacheTtl: 0 stops the result cache, not the search history", async () => {
  // "No-store" is a promise about cached results. The history file is a separate
  // diagnostic store with its own switch (`historyEnabled`), so the two must be
  // asserted separately instead of being implied from one another.
  const home = mkdtempSync(path.join(tmpdir(), "wsc-hist-"));
  dirs.push(home);
  const paths = resolveStorePaths({ DSH_HOME: home }, home);
  const cache = createSearchCache({ dir: paths.cacheDir, ttlMs: 0, maxEntries: 10 });
  const historyStore = createHistoryStore({
    dir: paths.historyDir,
    legacyFile: path.join(paths.cacheRoot, "history.json"),
  });
  const pendingWrites = [];
  const history = {
    record: (entry) => {
      const pending = historyStore.record(entry);
      pendingWrites.push(pending);
      return pending;
    },
  };
  const { provider, calls } = providerWith(cache, { cacheTtlS: 0, historyEnabled: true }, history);
  await at(0, () => search(provider, "rust ownership rules"));
  await at(1000, () => search(provider, "rust ownership rules"));
  await Promise.all(pendingWrites);
  assert.equal(calls(), 2, "the result cache is bypassed");
  assert.equal(existsSync(paths.cacheRoot), false, "and writes nothing under the cache root");
  const recorded = readFileSync(paths.historyFile, "utf8");
  assert.equal(recorded.match(/rust ownership rules/g).length, 2, "history still records each search");
});

test("a short cacheTtl bounds a long recency window", async () => {
  // window 3600s, cacheTtl 60s: the entry expires before the window rolls.
  const { cache } = recordingCache(60);
  const { provider, calls } = providerWith(cache, { cacheTtlS: 60, timeSensitiveCacheTtlS: 3600 });
  await at(0, () => search(provider, "latest pnpm version"), 3_600_000);
  await at(30_000, () => search(provider, "latest pnpm version"), 3_600_000);
  assert.equal(calls(), 1);
  await at(61_000, () => search(provider, "latest pnpm version"), 3_600_000);
  assert.equal(calls(), 2, "the shorter of the two bounds wins");
});
