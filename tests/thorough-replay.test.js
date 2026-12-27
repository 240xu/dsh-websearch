// Trusted replay evaluation for thorough ranking fixtures (C1-C10).
//
// Run: node --test tests/thorough-replay.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { cases, scoreCase } from "./fixtures/thorough-cases.js";
import { createUnifiedSearchProvider } from "../lib/provider.js";
import { resolveOptions } from "../lib/index.js";
import { canonicalUrlKey, dedupeSources, rerankSources } from "../lib/util/rank.js";
import { rrfFuse } from "../lib/rrf.js";

const CTX = { get: () => undefined };

const BASELINE_ORDERS = {
  C1: ["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7"],
  C2: ["s1", "r3", "r1", "r2"],
  C3: ["cmp", "pnpm-home", "npm-ws"],
  C4: ["i0", "i1", "i2"],
  C5: ["v24", "v22", "v20"],
  C6: ["c1", "c2", "c3", "c4"],
  C7: ["repost"],
  C8: ["batch", "retry"],
  C9: ["k2", "k1", "k3"],
  C10: ["official"],
};

const BASELINE_GROUP_AVERAGES = {
  A: {
    coverage: 0.6458333333333333,
    ndcg: 0.7796139335025317,
    duplicateShare: 0.21875,
    irrelevantShare: 0.041666666666666664,
  },
  B: {
    coverage: 1,
    ndcg: 1,
    duplicateShare: 0,
    irrelevantShare: 0,
  },
};

function candidateSources(c) {
  const seen = new Map();
  for (const variant of c.variants) {
    for (const list of variant.lists) {
      for (const source of list) {
        const key = canonicalUrlKey(source.url);
        if (!seen.has(key)) seen.set(key, source);
      }
    }
  }
  return [...seen.values()];
}

function idealRanking(c) {
  return candidateSources(c)
    .map((source) => ({ source, relevance: c.judgments[canonicalUrlKey(source.url)] ?? 0 }))
    .sort((a, b) => b.relevance - a.relevance)
    .map(({ source }) => source);
}

function idsFor(c, sources) {
  return sources.map((source) => {
    const id = c.ids[canonicalUrlKey(source.url)];
    assert.ok(id, `${c.id}: every source has a frozen id`);
    return id;
  });
}

/** Rank-major rotation matching collectFanoutResults in lib/provider.js. */
function rotateFanout(lists) {
  const perBackend = (lists ?? []).map((list) => (list ?? []).filter(
    (source) => source && typeof source.url === "string" && /^https?:\/\//i.test(source.url),
  ));
  const collected = [];
  const longest = perBackend.reduce((count, list) => Math.max(count, list.length), 0);
  for (let rank = 0; rank < longest; rank += 1) {
    for (const list of perBackend) {
      if (list[rank] !== undefined) collected.push(list[rank]);
    }
  }
  return collected;
}

function replayOldCase(c, dedupStrategy = "url") {
  const orderedVariants = c.variants.map((variant) => {
    const collected = rotateFanout(variant.lists);
    const deduped = dedupeSources(collected, dedupStrategy);
    return { query: variant.query, ordered: rerankSources(deduped, variant.query) };
  }).filter((variant) => variant.ordered.length > 0);
  if (c.variants.length > 1) {
    const fused = rrfFuse(orderedVariants.map((variant) => variant.ordered), {
      weights: orderedVariants.map((variant) => (variant.query === c.query ? 2 : 1)),
    }).fused;
    return dedupeSources(fused, dedupStrategy);
  }
  return orderedVariants[0]?.ordered ?? [];
}

function averageMetrics(cs) {
  const metrics = cs.map((c) => scoreCase(c, replayOldCase(c)));
  const averageField = (field) => {
    const values = metrics.map((entry) => entry[field]).filter((value) => typeof value === "number");
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  };
  return {
    coverage: averageField("coverage"),
    ndcg: averageField("ndcg"),
    duplicateShare: averageField("duplicateShare"),
    irrelevantShare: averageField("irrelevantShare"),
  };
}

test("ideal ranking and empty answers", () => {
  for (const c of cases) {
    const ideal = idealRanking(c);
    assert.equal(scoreCase(c, ideal).ndcg, 1, `${c.id}: ideal ranking has nDCG 1`);
    const empty = scoreCase(c, []);
    assert.equal(empty.coverage, 0, `${c.id}: empty answer covers no target`);
    assert.equal(empty.duplicateShare, null, `${c.id}: empty duplicate share is not applicable`);
    assert.equal(empty.irrelevantShare, null, `${c.id}: empty irrelevant share is not applicable`);
  }
});

test("scoring counts canonical URLs once", () => {
  const c = cases.find((entry) => entry.id === "C2");
  const sources = c.variants[0].lists[0];
  const byId = new Map(sources.map((source) => [c.ids[canonicalUrlKey(source.url)], source]));
  const r1 = byId.get("r1");
  const r2 = byId.get("r2");
  const s1 = byId.get("s1");
  const s2 = byId.get("s2");
  assert.ok(r1 && r2 && s1 && s2, "C2: all four positive sources exist");
  const duplicate = {
    ...r1,
    url: `${r1.url}?utm_source=dup#fragment`,
  };
  const baseline = scoreCase(c, [r1, s1, r2, s2]);
  const withDuplicate = scoreCase(c, [r1, duplicate, s1, r2, s2]);
  assert.equal(baseline.coverage, 1, "C2: the four-item positive sample covers both specs");
  assert.equal(withDuplicate.coverage, 1, "C2: a duplicate alias does not displace a covered spec");
  assert.deepEqual(
    withDuplicate,
    baseline,
    "C2: a tracking/fragment URL duplicate does not change any scored metric",
  );
});

test("labels stay out of source fields and groups stay frozen", () => {
  assert.deepEqual(cases.map((c) => c.id), [
    "C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9", "C10",
  ]);
  assert.deepEqual(cases.filter((c) => c.group === "A").map((c) => c.id), [
    "C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8",
  ]);
  assert.deepEqual(cases.filter((c) => c.group === "B").map((c) => c.id), [
    "C9", "C10",
  ]);
  for (const c of cases) {
    for (const variant of c.variants) {
      for (const list of variant.lists) {
        for (const source of list) {
          assert.deepEqual(Object.keys(source).sort(), ["snippet", "title", "url"], `${c.id}: ordinary source fields`);
          assert.match(new URL(source.url).hostname, /\.example$/, `${c.id}: synthetic .example URL`);
          assert.ok(c.ids[canonicalUrlKey(source.url)], `${c.id}: source id is stored separately`);
          assert.ok(Object.hasOwn(c.judgments, canonicalUrlKey(source.url)), `${c.id}: source judgment is stored separately`);
        }
      }
    }
  }
  const c2 = cases.find((c) => c.id === "C2");
  for (const id of ["r1", "r2", "r3", "r4"]) {
    const url = Object.keys(c2.ids).find((key) => c2.ids[key] === id);
    assert.equal(c2.judgments[url], 1, `${id}: repost keeps nonzero relevance`);
    assert.equal(c2.clusters[url], "R", `${id}: repost cluster is separate metadata`);
  }
});

test("baseline rankings are frozen from the old replay flow", () => {
  for (const c of cases) {
    const topIds = idsFor(c, replayOldCase(c)).slice(0, c.k);
    assert.deepEqual(topIds, BASELINE_ORDERS[c.id], `${c.id}: frozen old order`);
  }
  const c1 = cases.find((c) => c.id === "C1");
  const ids = idsFor(c1, replayOldCase(c1));
  assert.deepEqual(ids.slice(0, 8), [
    "m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7",
  ]);
});

test("version dedupe keeps all three titles and reranks v24 first", () => {
  const c5 = cases.find((c) => c.id === "C5");
  const kept = dedupeSources(c5.variants[0].lists[0], "url+title");
  assert.equal(kept.length, 3, "C5: version numbers keep the titles distinct");
  assert.deepEqual(
    idsFor(c5, rerankSources(kept, c5.query)),
    ["v24", "v22", "v20"],
    "C5: version rerank order",
  );
});

test("baseline group averages are frozen and held-out cases stay separate", () => {
  const development = cases.filter((c) => c.group === "A");
  const heldOut = cases.filter((c) => c.group === "B");
  for (const [group, cs] of [["A", development], ["B", heldOut]]) {
    const actual = averageMetrics(cs);
    for (const field of ["coverage", "ndcg", "duplicateShare", "irrelevantShare"]) {
      assert.ok(
        Math.abs(actual[field] - BASELINE_GROUP_AVERAGES[group][field]) < 1e-12,
        `${group}.${field}: ${actual[field]} != ${BASELINE_GROUP_AVERAGES[group][field]}`,
      );
    }
  }
});

async function replayWithOldProvider(c) {
  const backendCount = Math.max(1, ...c.variants.map((variant) => variant.lists.length));
  const backendIds = Array.from({ length: backendCount }, (_, index) => `fixture-${c.id}-${index}`);
  const variantsByQuery = new Map(c.variants.map((variant) => [variant.query, variant]));
  const backends = {};
  for (let index = 0; index < backendCount; index += 1) {
    const id = backendIds[index];
    backends[id] = {
      id,
      available: () => true,
      async search(request) {
        const variant = variantsByQuery.get(request.query);
        const list = variant?.lists?.[index] ?? [];
        return { sources: list.map((source) => ({ ...source })) };
      },
    };
  }
  const base = resolveOptions(CTX, {
    intervention: "balanced",
    numResults: c.k,
    multiQueryEnabled: c.multiQuery === true,
    rerank: true,
    deepCoverage: true,
  });
  const provider = createUnifiedSearchProvider({
    ctx: {},
    history: undefined,
    cache: undefined,
    backends,
    resolveOptions: () => ({
      ...base,
      enabledBackends: backendIds,
      backends: Object.fromEntries(backendIds.map((id) => [id, {}])),
      filters: {},
      safeSearch: true,
      dedupStrategy: "url",
      concurrency: 6,
      backendTimeoutMs: 30_000,
      language: "",
      recency: "any",
      cacheEnabled: false,
      breakerEnabled: false,
      historyEnabled: false,
      resultHeader: false,
      resultTelemetry: false,
    }),
  });
  const result = await provider.search(
    { query: c.query, maxResults: c.k },
    new AbortController().signal,
  );
  return idsFor(c, result.sources.slice(0, c.k));
}

// Baseline-only comparison: balanced with explicit rerank/deepCoverage proves
// the old provider really produced the frozen orders without requiring later
// thorough-only ranking changes to preserve the old thorough implementation.
test("baseline-only: old provider balanced replay matches frozen baseline orders", async () => {
  for (const c of cases) {
    const expected = idsFor(c, replayOldCase(c)).slice(0, c.k);
    assert.deepEqual(
      await replayWithOldProvider(c),
      expected,
      `${c.id}: old provider replay matches the pure-function baseline`,
    );
  }
});
