import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebError } from "@deepseek-ai/dsh-web";
import { CACHE_SEMANTICS_VERSION, createSearchCache } from "../lib/cache.js";
import { resolveOptions } from "../lib/index.js";
import { createUnifiedSearchProvider } from "../lib/provider.js";

const ok = { sources: [{ url: "https://one.example/" }] };
const other = { sources: [{ url: "https://two.example/" }] };
const fail = () => { throw new Error("HTTP 502 transient error"); };
let sequence = 0;

function setup(t, searches, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "websearch-coverage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { now: 1_800_000_000_000 };
  t.mock.method(Date, "now", () => clock.now);
  const ttl = options.cacheTtlS ?? 900;
  const cache = createSearchCache({ dir, ttlMs: ttl * 1000, maxEntries: 10 });
  const writes = t.mock.method(cache, "set");
  const calls = searches.map(() => 0);
  const ids = searches.map(() => `coverage${++sequence}`);
  const backends = Object.fromEntries(ids.map((id, i) => [id, {
    id, available: () => true, handlesAllVariants: searches[i].plan,
    search: async req => searches[i](++calls[i], req, clock),
  }]));
  const ctx = { get: () => undefined };
  const base = resolveOptions(ctx, { intervention: options.intervention ?? "balanced" });
  const provider = createUnifiedSearchProvider({ ctx, backends, cache, resolveOptions: () => ({
    ...base, enabledBackends: ids, backends: Object.fromEntries(ids.map(id => [id, {}])),
    cacheEnabled: true, breakerEnabled: false, resultHeader: false, backendTimeoutMs: 5000, ...options,
  }) });
  const search = async (seconds, signal) => {
    clock.now = 1_800_000_000_000 + seconds * 1000;
    const query = options.multiQueryEnabled ? "Redis 和 Valkey 集群故障转移" : "redis persistence";
    return provider.search({ query, maxResults: 8 }, signal);
  };
  return { calls, search, writeCount: () => writes.mock.callCount() };
}

test("pre-coverage cache records miss", () => assert.equal(CACHE_SEMANTICS_VERSION, 4));
for (const intervention of ["balanced", "thorough", "official"]) {
  test(`${intervention}: transient one-source result expires at 60s, then recovers`, async t => {
    const { calls, search } = setup(t, [() => ok, n => n === 1 ? fail() : other], { intervention });
    const first = await search(0);
    const hit = await search(59);
    assert.deepEqual(hit.sources, first.sources);
    assert.deepEqual(calls, [1, 1]);
    const recovered = await search(60);
    assert.equal(recovered.sources.length, 2);
    const healthyHit = await search(489);
    assert.deepEqual(calls, [2, 2]);
    if (intervention === "official") assert.equal(hit.content, undefined);
    else {
      assert.match(hit.content, /cache hit, age 59s.*partial coverage/);
      assert.doesNotMatch(hit.content, /502|transient error/);
      assert.doesNotMatch(healthyHit.content, /partial coverage/);
    }
  });
}

for (const [reason, peer] of [
  ["empty", () => ({ sources: [] })],
  ["missing credential", () => { throw new WebError("missing", "WEB_PROVIDER_CREDENTIAL_MISSING"); }],
  ["missing optional key", () => { throw Object.assign(new Error("missing"), { keylessRejected: true }); }],
]) {
  test(`${reason} alone does not shorten the healthy entry`, async t => {
    const { calls, search } = setup(t, [() => ok, peer]);
    await search(0);
    const hit = await search(489);
    assert.deepEqual(calls, [1, 1]);
    assert.doesNotMatch(hit.content, /partial coverage/);
  });
}

test("two contributing engines retain TTL with a partial-coverage note", async t => {
  const { calls, search } = setup(t, [() => ok, () => other, fail]);
  await search(0);
  const hit = await search(489);
  assert.deepEqual(calls, [1, 1, 1]);
  assert.match(hit.content, /partial coverage/);
});

test("invalid-only sources are not contributors; telemetry off hides cache notes", async t => {
  const { calls, search } = setup(t, [() => ok, () => ({ sources: [{ url: "https://?" }] }), fail], { resultTelemetry: false });
  await search(0);
  assert.equal((await search(55)).content, undefined);
  await search(60);
  assert.deepEqual(calls, [2, 2, 2]);
});

test("user TTL limits partial coverage", async t => {
  const { calls, search } = setup(t, [() => ok, fail], { cacheTtlS: 15 });
  await search(0);
  await search(15);
  assert.deepEqual(calls, [2, 2]);
});

test("early expiry never bypasses cooldown, even on a second short entry", async t => {
  const { calls, search } = setup(t, [() => ok, n => n === 1 ? fail() : other], {
    breakerEnabled: true, breakerThreshold: 1, breakerCooldownMs: 100_000,
  });
  await search(0);
  await search(60);
  assert.deepEqual(calls, [2, 1]);
  assert.match((await search(119)).content, /partial coverage/);
  assert.equal((await search(120)).sources.length, 2);
  assert.deepEqual(calls, [3, 2]);
});

const multi = { intervention: "thorough", multiQueryEnabled: true };
for (const failed of [1, 2]) {
  test(`variant ${failed} has no successful backend: return other answers without caching`, async t => {
    const { search, calls, writeCount } = setup(t, [n => n === failed ? fail() : ok], multi);
    const partial = await search(0);
    assert.equal(partial.sources.length, 1);
    assert.match(partial.content, /partial coverage/);
    assert.deepEqual(calls, [3]);
    assert.equal(writeCount(), 0);
  });
}

test("one failed facet is not hidden by that backend's other successes", async t => {
  const { search, calls } = setup(t, [() => ok, n => n === 2 ? fail() : other], multi);
  assert.match((await search(0)).content, /partial coverage/);
  assert.match((await search(59)).content, /partial coverage/);
  assert.doesNotMatch((await search(60)).content, /partial coverage/);
  assert.deepEqual(calls, [6, 6]);
});

for (const timedOut of [true, false]) {
  test(`only a fulfilled plan covers unstarted variants (timeout=${timedOut})`, async t => {
    const plan = Object.assign((n, req, clock) => {
      clock.now += 5000;
      if (timedOut) throw Object.assign(new Error("plan deadline"), { timedOut: true });
      return other;
    }, { plan: true });
    const { search, calls, writeCount } = setup(t, [() => ok, plan], multi);
    const result = await search(0);
    assert.deepEqual(calls, [1, 1]);
    assert.equal(writeCount(), timedOut ? 0 : 1);
    if (timedOut) assert.match(result.content, /2\/3 facets not run/);
    else assert.doesNotMatch(result.content, /facets not run/);
  });
}
