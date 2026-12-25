#!/usr/bin/env node
// scripts/perf-smoke.mjs — repeatable offline hot-path validation.
//
// Measures the local hot paths users pay on every settings read, cached search,
// history append, and backend fan-out; prints absolute timings plus structural
// upper-bound checks. It never contacts a network service, reads user data, or
// needs credentials: all inputs are fixed and all state lives under one private
// temporary DSH_HOME that is removed before exit.
//
// Run: node scripts/perf-smoke.mjs [--json] [--out <file>]

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const SEED = 20261225;
const SAMPLE_COUNT = 5;

/** Fixed-step PRNG so every run builds the same provider workload. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (value, digits = 4) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

function summarize(rawSamplesMs, iterationsPerSample) {
  const sorted = [...rawSamplesMs].sort((a, b) => a - b);
  const total = rawSamplesMs.reduce((sum, value) => sum + value, 0);
  const mean = total / rawSamplesMs.length;
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return {
    samples: rawSamplesMs.length,
    iterationsPerSample,
    totalIterations: iterationsPerSample * rawSamplesMs.length,
    rawSamplesMs: rawSamplesMs.map((value) => round(value, 3)),
    totalMs: round(total, 3),
    meanMs: round(mean, 4),
    medianMs: round(median, 4),
    minMs: round(sorted[0], 4),
    maxMs: round(sorted[sorted.length - 1], 4),
    meanPerOpMs: round(mean / iterationsPerSample, 6),
  };
}

function measureSync(iterationsPerSample, sampleCount, fn) {
  const raw = [];
  for (let s = 0; s < sampleCount; s += 1) {
    const start = performance.now();
    fn(s);
    raw.push(performance.now() - start);
  }
  return summarize(raw, iterationsPerSample);
}

async function measureAsync(iterationsPerSample, sampleCount, fn) {
  const raw = [];
  for (let s = 0; s < sampleCount; s += 1) {
    const start = performance.now();
    await fn(s);
    raw.push(performance.now() - start);
  }
  return summarize(raw, iterationsPerSample);
}

function parseArgs(argv) {
  const options = { json: false, out: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--out") options.out = argv[++i];
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function gitRevision() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

const OPTIONS = parseArgs(process.argv.slice(2));

if (OPTIONS.help) {
  console.log("Usage: node scripts/perf-smoke.mjs [--json] [--out <file>]");
  console.log("Runs offline hot-path measurements; exits non-zero if a structural check fails.");
  process.exit(0);
}

const previousDshHome = process.env.DSH_HOME;
const tempHome = mkdtempSync(path.join(os.tmpdir(), "dsh-websearch-perf-"));
process.env.DSH_HOME = tempHome;

function freshDir(prefix) {
  return mkdtempSync(path.join(tempHome, `${prefix}-`));
}

const HEALTH = { clear() {} };

async function main() {
  // Import only after DSH_HOME points at the private temporary root.
  const { apply, resolveOptions, BACKENDS } = await import("../lib/index.js");
  const { createUnifiedSearchProvider, getLatestBackendHealth } = await import("../lib/provider.js");
  const { createSearchCache } = await import("../lib/cache.js");
  const { createHistoryStore, createHistoryLock } = await import("../lib/history.js");
  const { resolveStorePaths } = await import("../lib/store-paths.js");
  HEALTH.clear = () => getLatestBackendHealth().clear();

  const report = {
    schema: "dsh-websearch/perf-smoke@1",
    ok: true,
    generatedAt: new Date().toISOString(),
    environment: {
      packageVersion: PKG.version,
      revision: gitRevision(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuCount: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? "unknown",
      seed: SEED,
      sampleCount: SAMPLE_COUNT,
    },
  };

  report.settings = await measureSettings({ apply, resolveOptions });
  report.cache = measureCache({ createSearchCache });
  report.history = await measureHistory({ createHistoryStore, createHistoryLock, resolveStorePaths });
  report.provider = await measureProvider({ createUnifiedSearchProvider });
  report.client = measureClientBundle({ BACKENDS });

  return report;
}

async function measureSettings({ apply, resolveOptions }) {
  let rowValue = { enableExa: true, numResults: 10 };
  let describeCalls = 0;
  const listeners = new Map();
  const settings = {
    describe() {
      describeCalls += 1;
      return [{ ns: "dsh-websearch", value: rowValue }];
    },
    mutate: async () => {},
  };
  let provider;
  const ctx = {
    get: () => undefined,
    on(event, listener) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
    inject(deps, callback) {
      if (deps.includes("settings")) callback({ settings });
      return () => {};
    },
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    web: { registerSearchProvider: (registered) => { provider = registered; } },
  };

  apply(ctx, { enableExa: true });
  assert.ok(provider, "provider must register");
  assert.equal(await provider.ready(), true, "first ready() must resolve the keyless exa backend");
  const describeCallsAfterFirstReady = describeCalls;
  assert.equal(describeCallsAfterFirstReady, 1, "first readiness check populates the snapshot with one describe()");

  for (let i = 0; i < 100; i += 1) {
    assert.equal(provider.available(), true);
    assert.equal(await provider.ready(), true);
  }
  assert.equal(describeCalls, 1, "warm-up reads reuse the cached snapshot");

  const available = measureSync(1000, SAMPLE_COUNT, () => {
    for (let i = 0; i < 1000; i += 1) assert.equal(provider.available(), true);
  });
  const describeCallsAfterAvailableReads = describeCalls;
  assert.equal(describeCalls, 1, "5000 synchronous available() reads reuse the cached snapshot");

  const ready = await measureAsync(1000, 3, async () => {
    for (let i = 0; i < 1000; i += 1) assert.equal(await provider.ready(), true);
  });
  const describeCallsAfterReadyReads = describeCalls;
  assert.equal(describeCalls, 1, "3000 async ready() reads reuse the cached snapshot");

  const onSettingsUpdate = listeners.get("settings/document-updated");
  assert.equal(typeof onSettingsUpdate, "function", "current() must subscribe to settings changes");
  onSettingsUpdate("another-plugin", 1);
  assert.equal(await provider.ready(), true);
  const describeCallsAfterUnrelatedEvent = describeCalls;
  assert.equal(describeCallsAfterUnrelatedEvent, 1, "an unrelated plugin's settings update must not reload our row");

  rowValue = { enableExa: true, numResults: 11 };
  onSettingsUpdate("dsh-websearch", 1);
  assert.equal(await provider.ready(), true);
  const describeCallsAfterOwnUpdate = describeCalls;
  assert.equal(describeCallsAfterOwnUpdate, 2, "our own settings update refreshes the snapshot exactly once");

  for (let i = 0; i < 1000; i += 1) assert.equal(provider.available(), true);
  const describeCallsAfterPostInvalidationReads = describeCalls;
  assert.equal(describeCalls, 2, "reads after invalidation reuse the refreshed snapshot");

  const config = { enableExa: true, numResults: 10 };
  for (let i = 0; i < 100; i += 1) resolveOptions(ctx, config);
  let lastOptions;
  const resolveOptionsTiming = measureSync(1000, 3, () => {
    for (let i = 0; i < 1000; i += 1) lastOptions = resolveOptions(ctx, config);
  });
  assert.equal(lastOptions?.enabledBackends?.includes("exa"), true, "resolveOptions returns the selected backend");
  assert.equal(typeof lastOptions?.backends?.exa?.resolveApiKey, "function");

  return {
    describeCalls: {
      afterFirstReady: describeCallsAfterFirstReady,
      after5000AvailableReads: describeCallsAfterAvailableReads,
      after3000ReadyReads: describeCallsAfterReadyReads,
      afterUnrelatedSettingsEvent: describeCallsAfterUnrelatedEvent,
      afterOwnSettingsUpdate: describeCallsAfterOwnUpdate,
      afterPostInvalidationReads: describeCallsAfterPostInvalidationReads,
    },
    available1000: available,
    ready1000: ready,
    resolveOptions1000: resolveOptionsTiming,
    checks: {
      snapshotCached: true,
      unrelatedInvalidationIgnored: true,
      ownInvalidationApplied: true,
      resolveOptionsReusable: true,
    },
  };
}

function measureCache({ createSearchCache }) {
  const WRITES = 20;
  const MAX_ENTRIES = 8;
  const DEFAULT_CAP = 200;
  const TTL_MS = 60_000;
  const BASE_NOW = 1_700_000_000_000;
  const valueFor = (i) => ({
    sources: [{ url: `https://perf.example.test/cache/${i}`, title: `Perf ${i}`, snippet: `seed ${SEED} item ${i}` }],
    content: `deterministic cached content ${i}`,
  });

  const writeRaw = [];
  const writeUnderCapRaw = [];
  const entriesAfterWrite = [];
  const entriesAfterWriteUnderCap = [];
  const hitRaw = [];
  const expireRaw = [];
  let hitCount = 0;
  let expireCount = 0;

  // Warm up module JIT with a discarded cache before collecting raw samples.
  {
    const warm = createSearchCache({ dir: freshDir("cache-warm"), ttlMs: TTL_MS, maxEntries: MAX_ENTRIES });
    for (let i = 0; i < WRITES; i += 1) warm.set(`warm-${i}`, valueFor(i), BASE_NOW + i);
    warm.get(`warm-${WRITES - 1}`, BASE_NOW + 1000);
  }

  for (let sample = 0; sample < SAMPLE_COUNT; sample += 1) {
    const underCapDir = freshDir("cache-under-cap");
    const underCap = createSearchCache({ dir: underCapDir, ttlMs: TTL_MS, maxEntries: DEFAULT_CAP });
    const underCapStart = performance.now();
    for (let i = 0; i < WRITES; i += 1) underCap.set(`perf-key-${i}`, valueFor(i), BASE_NOW + i);
    writeUnderCapRaw.push(performance.now() - underCapStart);
    const underCapFiles = readdirSync(underCapDir).filter((name) => name.endsWith(".json") && !name.includes(".tmp"));
    entriesAfterWriteUnderCap.push(underCapFiles.length);
    assert.equal(underCapFiles.length, WRITES, "under the default cap every write is retained");

    const dir = freshDir("cache-write");
    const cache = createSearchCache({ dir, ttlMs: TTL_MS, maxEntries: MAX_ENTRIES });
    const start = performance.now();
    for (let i = 0; i < WRITES; i += 1) cache.set(`perf-key-${i}`, valueFor(i), BASE_NOW + i);
    writeRaw.push(performance.now() - start);

    const files = readdirSync(dir).filter((name) => name.endsWith(".json") && !name.includes(".tmp"));
    entriesAfterWrite.push(files.length);
    assert.ok(files.length <= MAX_ENTRIES, `cache directory must stay within the ${MAX_ENTRIES}-entry cap, saw ${files.length}`);
    assert.ok(files.length < WRITES, "eviction must remove entries when the cap is exceeded");
    assert.notEqual(cache.get(`perf-key-${WRITES - 1}`, BASE_NOW + 1000), null, "the newest entry survives eviction");
    assert.equal(cache.get("perf-key-0", BASE_NOW + 1000), null, "the oldest entry is evicted");

    const hitStart = performance.now();
    for (let i = 0; i < 500; i += 1) {
      const hit = cache.get(`perf-key-${WRITES - 1}`, BASE_NOW + 1000);
      if (hit?.value?.content === `deterministic cached content ${WRITES - 1}`) hitCount += 1;
    }
    hitRaw.push(performance.now() - hitStart);

    cache.set("expired-key", valueFor(99), BASE_NOW);
    const expireStart = performance.now();
    for (let i = 0; i < 500; i += 1) {
      if (cache.get("expired-key", BASE_NOW + TTL_MS + 1000) === null) expireCount += 1;
    }
    expireRaw.push(performance.now() - expireStart);
  }

  assert.equal(hitCount, 500 * SAMPLE_COUNT, "all in-TTL lookups return the stored value");
  assert.equal(expireCount, 500 * SAMPLE_COUNT, "all lookups past the TTL miss");

  return {
    workload: {
      writes: WRITES,
      maxEntries: MAX_ENTRIES,
      defaultCap: DEFAULT_CAP,
      ttlMs: TTL_MS,
      hitReadsPerSample: 500,
      expiredReadsPerSample: 500,
    },
    write20UnderCap: summarize(writeUnderCapRaw, WRITES),
    entriesAfterWriteUnderCap: {
      samples: entriesAfterWriteUnderCap,
      min: Math.min(...entriesAfterWriteUnderCap),
      max: Math.max(...entriesAfterWriteUnderCap),
    },
    entriesAfterWrite: {
      samples: entriesAfterWrite,
      min: Math.min(...entriesAfterWrite),
      max: Math.max(...entriesAfterWrite),
    },
    write20: summarize(writeRaw, WRITES),
    hit500: summarize(hitRaw, 500),
    expiredMiss500: summarize(expireRaw, 500),
    checks: {
      withinCap: true,
      evictedOldest: true,
      hitReturnsValue: true,
      expiredMisses: true,
    },
  };
}

async function measureHistory({ createHistoryStore, createHistoryLock, resolveStorePaths }) {
  const COUNT = 50;
  const entries = Array.from({ length: COUNT }, (_, i) => ({
    query: `perf query ${String(i).padStart(2, "0")} seed=${SEED}`,
    time: 1_700_000_000_000 + i,
    resultCount: 5,
    backendsOk: 3,
    backendsTotal: 4,
  }));

  let recordRaw = [];
  let listRaw = [];
  let migrationRaw = [];
  let lockRaw = [];

  // Warm up JIT with a discarded history store before collecting raw samples.
  {
    const warmStore = createHistoryStore({ dir: freshDir("history-warm") });
    for (const entry of entries.slice(0, 10)) await warmStore.record(entry);
    warmStore.list();
  }

  for (let sample = 0; sample < 3; sample += 1) {
    const dir = freshDir("history-record");
    const store = createHistoryStore({ dir });
    const start = performance.now();
    for (const entry of entries) await store.record(entry);
    recordRaw.push(performance.now() - start);
    const listed = store.list();
    assert.equal(listed.length, COUNT, "50 writes produce 50 readable history entries");
    assert.equal(listed[0].query, entries[COUNT - 1].query, "history is newest-first");
    assert.equal(listed[COUNT - 1].query, entries[0].query, "history keeps the oldest entry within the cap");
  }

  const listStore = createHistoryStore({ dir: freshDir("history-list") });
  for (const entry of entries) await listStore.record(entry);
  const listStart = performance.now();
  for (let i = 0; i < 50; i += 1) {
    const listed = listStore.list();
    if (listed.length !== COUNT) throw new Error("history list lost entries");
  }
  listRaw.push(performance.now() - listStart);
  // A few more synthetic samples for a stable median without heavy disk churn.
  for (let sample = 1; sample < SAMPLE_COUNT; sample += 1) {
    const start = performance.now();
    for (let i = 0; i < 50; i += 1) listStore.list();
    listRaw.push(performance.now() - start);
  }

  for (let sample = 0; sample < SAMPLE_COUNT; sample += 1) {
    const home = freshDir("history-migrate");
    const paths = resolveStorePaths({ DSH_HOME: home }, home);
    mkdirSync(paths.cacheRoot, { recursive: true, mode: 0o700 });
    const legacyFile = path.join(paths.cacheRoot, "history.json");
    writeFileSync(legacyFile, JSON.stringify(entries, null, 2), { encoding: "utf8", mode: 0o600 });
    const errors = [];
    const store = createHistoryStore({
      dir: paths.historyDir,
      legacyFile,
      onError: (phase, err) => errors.push(`${phase}: ${String(err?.message ?? err)}`),
    });
    const start = performance.now();
    const listed = store.list();
    migrationRaw.push(performance.now() - start);
    assert.deepEqual(errors, [], "normal legacy migration reports no errors");
    assert.equal(listed.length, COUNT, "migration preserves all 50 entries");
    assert.equal(existsSync(legacyFile), false, "the legacy file is moved out of the old location");
    assert.equal(existsSync(paths.historyFile), true, "the durable history file is created");
  }

  const lock = createHistoryLock(path.join(freshDir("history-lock"), ".history.lock"));
  for (let i = 0; i < 10; i += 1) {
    const token = lock.tryAcquire();
    lock.release(token);
  }
  for (let sample = 0; sample < SAMPLE_COUNT; sample += 1) {
    const start = performance.now();
    for (let i = 0; i < 100; i += 1) {
      const token = lock.tryAcquire();
      assert.equal(typeof token, "string", "tryAcquire returns an owner token");
      lock.release(token);
    }
    lockRaw.push(performance.now() - start);
  }

  return {
    workload: { entries: COUNT, recordSamples: 3, listCallsPerSample: 50, lockCyclesPerSample: 100 },
    record50: summarize(recordRaw, COUNT),
    list50x50: summarize(listRaw, 50),
    migrate50: summarize(migrationRaw, 1),
    lockCycle100: summarize(lockRaw, 100),
    checks: {
      writesReadBack: true,
      cappedAt50: true,
      newestFirst: true,
      migrationPreservesEntries: true,
      lockAcquireRelease: true,
    },
  };
}

function buildSources(backendIndex, maxResults) {
  const sources = [];
  for (let j = 0; j < maxResults; j += 1) {
    const id = (backendIndex * 7 + j * 3) % 32;
    const tracking = j % 2 === 0 ? `?utm_source=backend-${backendIndex}` : "";
    const titleCore = id % 4 === 0
      ? "Rust ownership rules explained"
      : id % 4 === 1
        ? "Ownership and borrowing in Rust"
        : id % 4 === 2
          ? "Rust memory safety guide"
          : "Borrow checker notes";
    sources.push({
      url: `https://perf.example.test/article/${id}${tracking}`,
      title: `${titleCore} [${backendIndex}-${j}]`,
      snippet: `Deterministic snippet about rust ownership rules for item ${id}.`,
    });
  }
  return sources;
}

async function measureProvider({ createUnifiedSearchProvider }) {
  const BACKEND_COUNT = 16;
  const MAX_RESULTS = 8;
  const QUERY = "rust ownership rules";
  const SAMPLES = 12;

  function scenario(rerank) {
    const calls = new Array(BACKEND_COUNT).fill(0);
    const ids = Array.from({ length: BACKEND_COUNT }, (_, i) => `fake${String(i).padStart(2, "0")}`);
    const backends = Object.fromEntries(ids.map((id, i) => [id, {
      id,
      available: () => true,
      async search(request, signal) {
        calls[i] += 1;
        if (signal?.aborted) {
          const err = new Error("aborted");
          err.name = "AbortError";
          throw err;
        }
        await Promise.resolve();
        return { sources: buildSources(i, Number(request.maxResults) || MAX_RESULTS) };
      },
    }]));
    const options = {
      enabledBackends: ids,
      backends: Object.fromEntries(ids.map((id) => [id, { requiresKey: false }])),
      numResults: MAX_RESULTS,
      filters: {},
      safeSearch: true,
      rerank,
      dedupStrategy: "url",
      cacheEnabled: false,
      resultTelemetry: true,
      resultHeader: true,
      breakerEnabled: false,
      multiQueryEnabled: false,
      deepCoverage: false,
      backendTimeoutMs: 30_000,
      concurrency: 6,
      language: "",
      recency: "any",
      queryShaping: false,
      historyEnabled: false,
    };
    const provider = createUnifiedSearchProvider({
      ctx: {},
      resolveOptions: () => options,
      backends,
      cache: undefined,
      history: undefined,
    });
    return { provider, calls };
  }

  async function run(rerank) {
    const { provider, calls } = scenario(rerank);
    const signal = new AbortController().signal;
    for (let warm = 0; warm < 2; warm += 1) {
      await provider.search({ query: QUERY, maxResults: MAX_RESULTS }, signal);
    }
    const raw = [];
    let firstOrder = [];
    for (let s = 0; s < SAMPLES; s += 1) {
      const start = performance.now();
      const result = await provider.search({ query: QUERY, maxResults: MAX_RESULTS }, signal);
      raw.push(performance.now() - start);
      assert.equal(result.sources.length, MAX_RESULTS, "fan-out fills maxResults from the unique pool");
      const paths = result.sources.map((source) => new URL(source.url).pathname);
      assert.equal(new Set(paths).size, paths.length, "dedupe keeps every URL unique");
      assert.equal(result.sources.every((source) => /^https?:\/\//.test(source.url) && source.title && source.snippet), true);
      if (s === 0) firstOrder = paths;
    }
    assert.equal(calls.every((count) => count === 2 + SAMPLES), true, "each backend is called once per search");
    return { timing: summarize(raw, 1), firstOrder };
  }

  HEALTH.clear();
  const dedupeOnly = await run(false);
  HEALTH.clear();
  const dedupeRerank = await run(true);
  HEALTH.clear();

  assert.notDeepEqual(
    dedupeOnly.firstOrder,
    dedupeRerank.firstOrder,
    "rerank changes the order of the deterministic result set",
  );

  return {
    workload: { backends: BACKEND_COUNT, maxResults: MAX_RESULTS, concurrency: 6, samples: SAMPLES, query: QUERY },
    fanoutDedupe: dedupeOnly.timing,
    fanoutDedupeRerank: dedupeRerank.timing,
    checks: {
      allBackendsCalled: true,
      dedupedUrlsUnique: true,
      resultCapRespected: true,
      rerankChangesOrder: true,
      noNetwork: true,
    },
  };
}

function measureClientBundle({ BACKENDS }) {
  const clientPath = path.join(ROOT, "lib", "client.js");
  const clientBuffer = readFileSync(clientPath);
  const clientText = clientBuffer.toString("utf8");
  const cssStart = clientText.indexOf("const css = `");
  assert.ok(cssStart >= 0, "client bundle must carry the card stylesheet");
  const cssBegin = cssStart + "const css = `".length;
  const cssEnd = clientText.indexOf("`;", cssBegin);
  assert.ok(cssEnd > cssBegin, "card stylesheet must be terminated");
  const cssText = clientText.slice(cssBegin, cssEnd);

  const backendStart = clientText.indexOf("const BACKENDS = [");
  const switchStart = clientText.indexOf("const SWITCH_BACKENDS = [");
  assert.ok(backendStart >= 0 && switchStart > backendStart, "client bundle must list its backend rows");
  const backendBlock = clientText.slice(backendStart, switchStart);
  const switchBlock = clientText.slice(switchStart, clientText.indexOf("];", switchStart));
  const cardBackendRows = (backendBlock.match(/\{\s*id:\s*"/g) ?? []).length
    + (switchBlock.match(/\{\s*id:\s*"/g) ?? []).length;

  const clientBytes = clientBuffer.length;
  const clientGzipBytes = gzipSync(clientBuffer).length;
  const cssBytes = Buffer.byteLength(cssText, "utf8");
  const serverBackendCount = Object.keys(BACKENDS).length;

  assert.equal(cardBackendRows, serverBackendCount, "client card rows and server registry must agree");
  assert.ok(cssText.includes(".wsc-card"), "card stylesheet must contain the card root selector");
  assert.ok(clientBytes > 0 && clientBytes <= 512 * 1024, "client bundle must stay under the 512 KiB structural cap");

  return {
    clientBundle: {
      bytes: clientBytes,
      gzipBytes: clientGzipBytes,
      lines: clientText.split("\n").length,
      maxBytes: 512 * 1024,
    },
    card: {
      cssBytes,
      backendRows: cardBackendRows,
      serverBackendCount,
      hasCardRootSelector: true,
    },
    checks: {
      bundleUnderCap: true,
      cardRowsMatchRegistry: true,
      stylesheetPresent: true,
    },
  };
}

function printSummary(report) {
  const line = (label, timing) =>
    `  ${label}: mean ${timing.meanMs}ms / ${timing.iterationsPerSample} ops (${timing.meanPerOpMs}ms each), `
    + `min ${timing.minMs}ms, max ${timing.maxMs}ms, raw [${timing.rawSamplesMs.join(", ")}]`;
  const env = report.environment;
  const out = [];
  out.push(`dsh-websearch perf-smoke (offline)  v${env.packageVersion} @ ${env.revision}`);
  out.push(`  ${env.node} ${env.platform}/${env.arch}, ${env.cpuCount} CPUs (${env.cpuModel}), seed ${env.seed}`);
  out.push("");
  out.push(`[settings] PASS`);
  out.push(`  describe() calls: firstReady=${report.settings.describeCalls.afterFirstReady}, `
    + `after5000Available=${report.settings.describeCalls.after5000AvailableReads}, `
    + `after3000Ready=${report.settings.describeCalls.after3000ReadyReads}, `
    + `afterUnrelatedEvent=${report.settings.describeCalls.afterUnrelatedSettingsEvent}, `
    + `afterOwnUpdate=${report.settings.describeCalls.afterOwnSettingsUpdate}, `
    + `afterPostInvalidation=${report.settings.describeCalls.afterPostInvalidationReads}`);
  out.push(line("available() x1000", report.settings.available1000));
  out.push(line("ready() x1000", report.settings.ready1000));
  out.push(line("resolveOptions() x1000", report.settings.resolveOptions1000));
  out.push("");
  out.push(`[cache] PASS`);
  out.push(`  entries after ${report.cache.workload.writes} writes under cap ${report.cache.workload.defaultCap}: `
    + `min=${report.cache.entriesAfterWriteUnderCap.min}, max=${report.cache.entriesAfterWriteUnderCap.max}`);
  out.push(line("write x20 (under cap)", report.cache.write20UnderCap));
  out.push(`  entries after ${report.cache.workload.writes} writes (cap ${report.cache.workload.maxEntries}): `
    + `min=${report.cache.entriesAfterWrite.min}, max=${report.cache.entriesAfterWrite.max} (raw [${report.cache.entriesAfterWrite.samples.join(", ")}])`);
  out.push(line("write x20 (evicting)", report.cache.write20));
  out.push(line("hit x500", report.cache.hit500));
  out.push(line("expired miss x500", report.cache.expiredMiss500));
  out.push("");
  out.push(`[history] PASS`);
  out.push(`  entries=${report.history.workload.entries}, record samples=${report.history.workload.recordSamples}`);
  out.push(line("record x50", report.history.record50));
  out.push(line("list x50 (on 50 entries)", report.history.list50x50));
  out.push(line("migration of 50 entries", report.history.migrate50));
  out.push(line("lock acquire/release x100", report.history.lockCycle100));
  out.push("");
  out.push(`[provider fan-out] PASS`);
  out.push(`  backends=${report.provider.workload.backends}, maxResults=${report.provider.workload.maxResults}, `
    + `concurrency=${report.provider.workload.concurrency}, samples=${report.provider.workload.samples}`);
  out.push(line("fan-out + dedupe", report.provider.fanoutDedupe));
  out.push(line("fan-out + dedupe + rerank", report.provider.fanoutDedupeRerank));
  out.push("");
  out.push(`[client bundle] PASS`);
  out.push(`  client.js: ${report.client.clientBundle.bytes} bytes (${report.client.clientBundle.gzipBytes} gzip), `
    + `${report.client.clientBundle.lines} lines, cap ${report.client.clientBundle.maxBytes}`);
  out.push(`  card stylesheet: ${report.client.card.cssBytes} bytes, ${report.client.card.backendRows} backend rows `
    + `(server registry ${report.client.card.serverBackendCount})`);
  out.push("");
  out.push("All structural checks passed. Network/model latency is excluded; timings are absolute local samples.");
  return out.join("\n");
}

let report;
try {
  report = await main();
  if (OPTIONS.out) {
    writeFileSync(OPTIONS.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  if (OPTIONS.json) console.log(JSON.stringify(report, null, 2));
  else console.log(printSummary(report));
} catch (err) {
  console.error(`perf-smoke failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  HEALTH.clear();
  if (previousDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousDshHome;
  rmSync(tempHome, { recursive: true, force: true });
}
