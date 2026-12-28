// Thorough-mode fusion and coverage ranking (pure module).
//
// Run: node --test tests/thorough-rank.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { rankThorough } from "../lib/thorough-rank.js";
import { cases, scoreCase } from "./fixtures/thorough-cases.js";
import { canonicalUrlKey, tokenize, tokenSimilarity } from "../lib/util/rank.js";

const source = (url, title, snippet) => ({ url, title, snippet });

function idsOf(c, sources) {
  return sources.map((s) => c.ids[canonicalUrlKey(s.url)]);
}

function rankCase(c, options = {}) {
  return rankThorough(c.variants, {
    query: c.query,
    maxResults: c.k,
    dedupStrategy: "url",
    ...options,
  });
}

test("C1: primary pick stays first and the Valkey facet enters top K", () => {
  const c = cases.find((x) => x.id === "C1");
  const ranked = rankCase(c);
  const ids = idsOf(c, ranked);
  assert.equal(ids[0], "m0", "primary query top pick remains first");
  assert.ok(ids.slice(0, c.k).some((id) => id.startsWith("b")), "top K includes a Valkey result");
  const metrics = scoreCase(c, ranked);
  assert.equal(metrics.coverage, 1);
  assert.equal(metrics.ndcg, 1);
  assert.equal(ranked.length, 36, "rankThorough returns all deduped candidates untruncated");
});

test("C2: near-repost pages are soft-demoted and both specs stay in top K", () => {
  const c = cases.find((x) => x.id === "C2");
  const ranked = rankCase(c);
  const top = idsOf(c, ranked).slice(0, c.k);
  assert.ok(["s1", "s2"].every((id) => top.includes(id)), "both official specs enter top 4");
  const repostCount = top.filter((id) => id.startsWith("r")).length;
  assert.ok(repostCount <= 2, `at most two reposts in top 4, got ${top.join(",")}`);
  const metrics = scoreCase(c, ranked);
  assert.equal(metrics.coverage, 1);
  assert.ok(ranked.length === 6, "soft demotion keeps reposts in the untruncated result");
  assert.equal(idsOf(c, ranked).filter((id) => id.startsWith("r")).length, 4);
});

test("C3: irrelevant home page stays out of top 3 while both workspace facets enter", () => {
  const c = cases.find((x) => x.id === "C3");
  const ranked = rankCase(c);
  const ids = idsOf(c, ranked);
  const top = ids.slice(0, c.k);
  assert.equal(top[0], "cmp", "primary comparison result remains first");
  assert.ok(top.includes("pnpm-ws") && top.includes("npm-ws"), "pnpm and npm workspace details both enter");
  assert.ok(!top.includes("pnpm-home"), "generic home page is not selected for coverage");
  assert.equal(scoreCase(c, ranked).coverage, 1);
  assert.equal(ranked.length, 4, "home page stays in the untruncated tail");
});

test("C4: Windows signing facet enters top 3 after the primary pick", () => {
  const c = cases.find((x) => x.id === "C4");
  const ranked = rankCase(c);
  const top = idsOf(c, ranked).slice(0, c.k);
  assert.equal(top[0], "i0", "primary query top pick remains first");
  assert.ok(top.includes("s0"), "Windows signing result enters top 3");
  assert.equal(scoreCase(c, ranked).coverage, 1);
});

test("C5: versions stay distinct and keep their order under url+title", () => {
  const c = cases.find((x) => x.id === "C5");
  const ranked = rankCase(c, { dedupStrategy: "url+title" });
  assert.deepEqual(idsOf(c, ranked), ["v24", "v22", "v20"]);
  assert.equal(ranked.length, 3);
  assert.equal(scoreCase(c, ranked).coverage, 1);
});

test("C6: same-site chapters may fill top K without an artificial domain cap", () => {
  const c = cases.find((x) => x.id === "C6");
  const ranked = rankCase(c);
  const top = idsOf(c, ranked).slice(0, c.k);
  assert.deepEqual(new Set(top), new Set(["c1", "c2", "c3", "c4"]));
  assert.ok(!top.includes("u"), "unrelated cooking page is not selected");
  assert.equal(scoreCase(c, ranked).coverage, 1);
  assert.ok(idsOf(c, ranked).includes("u"), "unrelated candidate remains in the untruncated tail");
});

test("C7: K=1 keeps the primary rank signal instead of exact-title repost match", () => {
  const c = cases.find((x) => x.id === "C7");
  const ranked = rankCase(c);
  assert.equal(idsOf(c, ranked)[0], "official");
  assert.equal(scoreCase(c, ranked).ndcg, 1);
  assert.equal(ranked.length, 3, "K=1 does not truncate the pure module's result");
});

test("C8: an empty/failed backend list contributes no invented results", () => {
  const c = cases.find((x) => x.id === "C8");
  const [batch, retry] = c.variants[0].lists[0];
  const ranked = rankThorough(
    [{ query: c.query, lists: [[{ ...batch }, { ...retry }], []] }],
    { query: c.query, maxResults: c.k, dedupStrategy: "url" },
  );
  assert.deepEqual(ranked.map((s) => s.url), [batch.url, retry.url]);
  assert.equal(ranked.length, 2, "fewer than K results are returned without padding");
  assert.equal(scoreCase(c, ranked).coverage, 1);
});

test("empty or missing primary variant degrades to the available derived results", () => {
  const derived = source("https://derived.example/a", "alpha beta", "alpha beta answer");
  const ranked = rankThorough(
    [
      { query: "alpha beta", lists: [[], []] },
      { query: "alpha", lists: [[{ ...derived }]] },
    ],
    { query: "alpha beta", maxResults: 2, dedupStrategy: "url" },
  );
  assert.deepEqual(ranked.map((s) => s.url), [derived.url]);
  assert.deepEqual(
    rankThorough([{ query: "derived", lists: [[{ ...derived }]] }], {
      query: "missing primary query",
      maxResults: 2,
    }).map((s) => s.url),
    [derived.url],
    "a missing primary variant also degrades to available derived results",
  );
  assert.deepEqual(
    rankThorough([{ query: "alpha beta", lists: [[], []] }], { query: "alpha beta", maxResults: 2 }),
    [],
    "no candidates means an empty list, not placeholders",
  );
});

test("main variant is identified by query, not by array position", () => {
  const q = "alpha beta";
  const primary = source("https://primary.example/1", "alpha beta guide", "alpha beta answer");
  const derived = source("https://derived.example/1", "alpha beta guide", "alpha beta answer");
  const ranked = rankThorough(
    [
      { query: "derived facet", lists: [[{ ...derived }]] },
      { query: q, lists: [[{ ...primary }]] },
    ],
    { query: q, maxResults: 2, dedupStrategy: "url" },
  );
  assert.equal(ranked[0].url, primary.url);
});

test("primary query pick stays first even when derived lists have stronger support", () => {
  const q = "gamma delta";
  const weakPrimary = source("https://primary.example/weak", "gamma delta note", "brief");
  const strong = source("https://derived.example/strong", "gamma delta detailed guide", "gamma delta full answer");
  const ranked = rankThorough(
    [
      { query: q, lists: [[{ ...weakPrimary }]] },
      { query: "gamma", lists: [[{ ...strong }], [{ ...strong }]] },
      { query: "delta", lists: [[{ ...strong }]] },
    ],
    { query: q, maxResults: 2, dedupStrategy: "url" },
  );
  assert.equal(ranked[0].url, weakPrimary.url, "primary variant's top pick is retained");
  assert.ok(ranked.some((s) => s.url === strong.url));
});

test("multi-variant 2:1 weighting favors primary support at equal text relevance", () => {
  const q = "alpha beta";
  const primary = source("https://primary.example/a", "alpha beta guide", "alpha beta answer");
  const derived = source("https://derived.example/b", "alpha beta guide", "alpha beta answer");
  const ranked = rankThorough(
    [
      { query: q, lists: [[{ ...primary }]] },
      { query: "alpha", lists: [[{ ...derived }]] },
    ],
    { query: q, maxResults: 2, dedupStrategy: "url" },
  );
  assert.equal(ranked[0].url, primary.url);
});

test("merged plan backend contributes only the list it actually returned", () => {
  const q = "batch retry";
  const a = source("https://collector.example/a", "batch retry config", "batch processor retry config");
  const b = source("https://collector.example/b", "batch retry tuning", "batch retry tuning guide");
  const ranked = rankThorough(
    [
      { query: q, lists: [[{ ...a }, { ...b }]] },
      { query: "batch", lists: [[]] },
      { query: "retry", lists: [[]] },
    ],
    { query: q, maxResults: 3, dedupStrategy: "url" },
  );
  assert.deepEqual(ranked.map((s) => s.url), [a.url, b.url]);
});

test("same-list duplicate pages contribute one vote, distinct lists accumulate", () => {
  const q = "beta";
  const repeated = source("https://repeat.example/a", "alpha", "alpha only");
  const match = source("https://match.example/b", "beta", "beta answer");
  const oneVote = rankThorough(
    [{ query: q, lists: [[{ ...repeated }, { ...repeated }, { ...repeated }], [{ ...match }]] }],
    { query: q, maxResults: 2, dedupStrategy: "url" },
  );
  assert.equal(oneVote[0].url, match.url, "duplicates in one list do not outvote a relevant match");

  const a = source("https://a.example/1", "beta guide", "beta answer");
  const b = source("https://b.example/1", "beta guide", "beta answer");
  const twoVotes = rankThorough(
    [{ query: q, lists: [[{ ...b }, { ...a }], [{ ...a }]] }],
    { query: q, maxResults: 2, dedupStrategy: "url" },
  );
  assert.equal(twoVotes[0].url, a.url, "the same page in two backend lists gets both votes");
});

test("field fill is limited to the same canonical URL and preserves the raw URL", () => {
  const ranked = rankThorough(
    [{
      query: "alpha",
      lists: [[
        { url: "https://A.EXAMPLE/p/1?utm_source=feed#frag", title: "First title" },
        { url: "https://a.example/p/1", title: "Second title", snippet: "Filled snippet", publishedAt: "2026-01-02" },
      ]],
    }],
    { query: "alpha", maxResults: 2, dedupStrategy: "url" },
  );
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].url, "https://A.EXAMPLE/p/1?utm_source=feed#frag");
  assert.equal(ranked[0].title, "First title");
  assert.equal(ranked[0].snippet, "Filled snippet");
  assert.equal(ranked[0].publishedAt, "2026-01-02");
});

test("title dedupe drops cross-URL mirrors without copying their content", () => {
  const primary = { url: "https://one.example/story", title: "Same Story Headline About Servers" };
  const mirror = {
    url: "https://two.example/story",
    title: "Same Story Headline About Servers",
    snippet: "Mirror-only snippet",
    publishedAt: "2026-01-03",
  };
  const urlOnly = rankThorough(
    [{ query: "server story", lists: [[{ ...primary }, { ...mirror }]] }],
    { query: "server story", maxResults: 2, dedupStrategy: "url" },
  );
  assert.equal(urlOnly.length, 2, "url strategy keeps different URLs separate");
  assert.equal(urlOnly[0].snippet, undefined);

  const titleDedup = rankThorough(
    [{ query: "server story", lists: [[{ ...primary }, { ...mirror }]] }],
    { query: "server story", maxResults: 2, dedupStrategy: "url+title" },
  );
  assert.equal(titleDedup.length, 1);
  assert.equal(titleDedup[0].url, primary.url, "higher-ranked page is the representative");
  assert.equal(titleDedup[0].snippet, undefined, "representative does not receive mirror snippet");
  assert.equal(titleDedup[0].publishedAt, undefined, "representative does not receive mirror date");
});

test("primary pick is kept before url+title dedupe and does not borrow mirror fields", () => {
  const query = "Redis vs Valkey cluster changes";
  const primary = { url: "https://primary.example/doc", title: "Redis High Availability" };
  const mirror = {
    url: "https://mirror.example/doc",
    title: primary.title,
    snippet: "Mirror-only summary",
    publishedAt: "2026-01-03",
  };
  const ranked = rankThorough(
    [
      { query, lists: [[{ ...primary }]] },
      { query: "Redis", lists: [[{ ...mirror }], [{ ...mirror }], [{ ...mirror }]] },
    ],
    { query, dedupStrategy: "url+title", maxResults: 1 },
  );
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].url, primary.url, "primary pick wins title dedupe");
  assert.equal(ranked[0].snippet, undefined, "mirror snippet is not copied");
  assert.equal(ranked[0].publishedAt, undefined, "mirror date is not copied");
});

test("title dedupe preserves different versions even at high title similarity", () => {
  const shared = "HTTP proxy configuration guide for local development and production deployment environments";
  const ranked = rankThorough(
    [{
      query: "node proxy configuration",
      lists: [[
        source("https://node.example/24", `Node.js 24 ${shared}`, "version 24 details"),
        source("https://node.example/22", `Node.js 22 ${shared}`, "version 22 details"),
      ]],
    }],
    { query: "node proxy configuration", maxResults: 2, dedupStrategy: "url+title" },
  );
  assert.equal(ranked.length, 2, "version numbers keep titles distinct");
  assert.deepEqual(ranked.map((s) => s.url).sort(), [
    "https://node.example/22",
    "https://node.example/24",
  ]);
});

test("title dedupe keeps version tokens with letters distinct", () => {
  const query = "node proxy 配置";
  const title = (version) =>
    `Node.js ${version} HTTP client proxy setup configuration and compatibility for development production networking reference documentation on Windows Linux macOS transport security environment settings for international systems advanced guide to service deployment server request headers troubleshooting proxy connections timeout examples`;
  for (const versions of [["v24", "v22"], ["2024a", "2024b"], ["24", "22"]]) {
    const pages = versions.map((version) => source(`https://docs.example/${version}`, title(version)));
    const ranked = rankThorough(
      [{ query, lists: [pages] }],
      { query, maxResults: 2, dedupStrategy: "url+title" },
    );
    assert.deepEqual(
      ranked.map((s) => s.url),
      versions.map((version) => `https://docs.example/${version}`),
      `different versions stay distinct: ${versions.join(" vs ")}`,
    );
  }
});

test("title dedupe still merges mirrors sharing the same version token", () => {
  const shared = "HTTP proxy configuration guide for local development and production deployment";
  for (const version of ["v24", "2024a", "24"]) {
    const first = source(`https://one.example/${version}`, `Node.js ${version} ${shared} environments`, "first");
    const mirror = source(`https://two.example/${version}`, `Node.js ${version} ${shared}`, "mirror");
    const ranked = rankThorough(
      [{ query: "node proxy configuration", lists: [[first, mirror]] }],
      { query: "node proxy configuration", maxResults: 2, dedupStrategy: "url+title" },
    );
    assert.equal(ranked.length, 1, `same-version mirrors merge: ${version}`);
    assert.equal(ranked[0].url, first.url, "higher-ranked page remains representative");
  }
});

test("invalid and non-http URLs are dropped before fusion", () => {
  const valid = source("https://valid.example/page", "alpha answer", "alpha");
  const ranked = rankThorough(
    [{
      query: "alpha",
      lists: [[
        null,
        { title: "missing url", snippet: "alpha" },
        { url: "javascript:alert(1)", title: "alpha", snippet: "alpha" },
        { url: "data:text/plain,alpha", title: "alpha", snippet: "alpha" },
        { url: "ftp://files.example/a", title: "alpha", snippet: "alpha" },
        { url: "not a url", title: "alpha", snippet: "alpha" },
        { ...valid },
      ]],
    }],
    { query: "alpha", maxResults: 2, dedupStrategy: "url" },
  );
  assert.deepEqual(ranked.map((s) => s.url), [valid.url]);
  assert.deepEqual(
    rankThorough([{ query: "alpha", lists: [[{ url: "javascript:x" }]] }], { query: "alpha" }),
    [],
  );
});

test("stable ties preserve rank-major first-seen order", () => {
  const q = "alpha";
  const a1 = source("https://a.example/1", "alpha guide", "alpha");
  const a2 = source("https://a.example/2", "alpha guide", "alpha");
  const b1 = source("https://b.example/1", "alpha guide", "alpha");
  const b2 = source("https://b.example/2", "alpha guide", "alpha");
  const ranked = rankThorough(
    [{ query: q, lists: [[{ ...a1 }, { ...a2 }], [{ ...b1 }, { ...b2 }]] }],
    { query: q, maxResults: 4, dedupStrategy: "url" },
  );
  assert.deepEqual(ranked.map((s) => s.url), [a1.url, b1.url, a2.url, b2.url]);
  const repeat = rankThorough(
    [{ query: q, lists: [[{ ...a1 }, { ...a2 }], [{ ...b1 }, { ...b2 }]] }],
    { query: q, maxResults: 4, dedupStrategy: "url" },
  );
  assert.deepEqual(repeat, ranked, "identical inputs replay identically");
});

test("K limits diversity selection but returns the full base-ranked tail", () => {
  const q = "alpha";
  const docs = [
    source("https://one.example/1", "alpha guide", "alpha answer"),
    source("https://two.example/2", "alpha notes", "alpha notes"),
    source("https://three.example/3", "alpha manual", "alpha manual"),
    source("https://four.example/4", "alpha page", "alpha page"),
  ];
  const topOne = rankThorough(
    [{ query: q, lists: [docs.map((d) => ({ ...d }))] }],
    { query: q, maxResults: 1, dedupStrategy: "url" },
  );
  assert.equal(topOne.length, 4, "pure module does not truncate to maxResults");
  assert.equal(topOne[0].url, docs[0].url);
  assert.deepEqual(
    topOne.slice(1).map((s) => s.url),
    docs.slice(1).map((d) => d.url),
    "the tail remains in base rank order after K",
  );
  const topTwo = rankThorough(
    [{ query: q, lists: [docs.map((d) => ({ ...d }))] }],
    { query: q, maxResults: 2, dedupStrategy: "url" },
  );
  assert.equal(topTwo.length, 4);
  assert.deepEqual(new Set(topTwo.map((s) => s.url)), new Set(docs.map((d) => d.url)));
});

test("coverage selection does not insert an unrelated derived candidate into top K", () => {
  const q = "redis failover";
  const a = source("https://redis.example/a", "redis failover guide", "redis failover steps");
  const b = source("https://redis.example/b", "redis failover tuning", "redis failover tuning");
  const irrelevant = source("https://cooking.example/recipe", "weekend cooking guide", "baking and dinner recipes");
  const ranked = rankThorough(
    [
      { query: q, lists: [[{ ...a }, { ...b }]] },
      { query: "redis", lists: [[{ ...irrelevant }]] },
    ],
    { query: q, maxResults: 2, dedupStrategy: "url" },
  );
  const top = ranked.slice(0, 2).map((s) => s.url);
  assert.ok(!top.includes(irrelevant.url));
  assert.ok(ranked.some((s) => s.url === irrelevant.url), "provided candidate stays in the tail");
});

test("a lone Han-character hit is not evidence and cannot displace a relevant result", () => {
  const query = "Redis 集群故障转移";
  const make = (id, title) => ({ url: `https://${id}.example/`, title });
  const main = make("main", "Redis 集群故障");
  const relevant = make("rel", "Redis 集群故障处理");
  const irrelevant = make("irr", "转账操作指南");
  const ranked = rankThorough(
    [
      { query, lists: [[{ ...main }]] },
      { query: "Redis", lists: [[{ ...relevant }, { ...irrelevant }]] },
    ],
    { query, maxResults: 2, dedupStrategy: "url" },
  );
  assert.deepEqual(
    ranked.slice(0, 2).map((s) => s.url),
    [main.url, relevant.url],
    "relevant result stays ahead of a lone-character coincidence",
  );
  assert.ok(ranked.some((s) => s.url === irrelevant.url), "irrelevant candidate stays available in the tail");

  const backfill = rankThorough(
    [
      { query, lists: [[{ ...main }]] },
      { query: "Redis", lists: [[{ ...irrelevant }]] },
    ],
    { query, maxResults: 2, dedupStrategy: "url" },
  );
  assert.deepEqual(
    backfill.map((s) => s.url),
    [main.url, irrelevant.url],
    "the candidate backfills when no relevant alternative exists",
  );
});

test("single-list duplicates do not change tie order and still fill fields", () => {
  const query = "alpha";
  const a = source("https://a.example/", "alpha guide", "alpha");
  const b = source("https://b.example/", "alpha guide", "alpha");
  const c = source("https://c.example/", "alpha guide", "alpha");
  const d = source("https://d.example/", "alpha guide", "alpha");
  const withDuplicate = rankThorough(
    [{ query, lists: [[{ ...a }, { ...a }, { ...d }], [{ ...b }, { ...c }]] }],
    { query, maxResults: 1, dedupStrategy: "url" },
  );
  const withoutDuplicate = rankThorough(
    [{ query, lists: [[{ ...a }, { ...d }], [{ ...b }, { ...c }]] }],
    { query, maxResults: 1, dedupStrategy: "url" },
  );
  assert.deepEqual(
    withDuplicate.map((s) => s.url),
    withoutDuplicate.map((s) => s.url),
    "duplicate list entries do not shift rank-major first-seen order",
  );

  const filled = rankThorough(
    [{
      query,
      lists: [[
        { url: "https://a.example/", title: "alpha guide" },
        { url: "https://a.example/", title: "alpha guide", snippet: "Filled via duplicate", publishedAt: "2026-01-02" },
      ]],
    }],
    { query, maxResults: 1, dedupStrategy: "url" },
  );
  assert.equal(filled.length, 1);
  assert.equal(filled[0].snippet, "Filled via duplicate");
  assert.equal(filled[0].publishedAt, "2026-01-02");
});

test("text similarity work is bounded by truncating long fields", () => {
  const prefix = `${"x".repeat(150)} ${"y".repeat(150)} ${"z".repeat(150)}`;
  const tailA = Array.from({ length: 30 }, (_, i) => `alpha${i}`).join(" ");
  const tailB = Array.from({ length: 30 }, (_, i) => `beta${i}`).join(" ");
  const ranked = rankThorough(
    [{
      query: "shared heading",
      lists: [[
        source("https://one.example/a", `${prefix} ${tailA}`, "same snippet"),
        source("https://two.example/b", `${prefix} ${tailB}`, "same snippet"),
      ]],
    }],
    { query: "shared heading", maxResults: 2, dedupStrategy: "url+title" },
  );
  assert.equal(ranked.length, 1, "tails beyond the text bound do not defeat title dedupe");
  assert.ok(tokenSimilarity(tokenize(`${prefix} ${tailA}`), tokenize(`${prefix} ${tailB}`)) < 0.9);
});

test("rerank work is bounded while returned source text stays complete", () => {
  const prefix = "alpha ".repeat(70);
  const snippetPrefix = "snippet ".repeat(60);
  const filler = "filler ".repeat(2000);
  const first = {
    url: "https://first.example/a",
    title: `${prefix}other ${filler}`,
    snippet: `${snippetPrefix}other ${filler}`,
  };
  const second = {
    url: "https://second.example/b",
    title: `${prefix}needle ${filler}`,
    snippet: `${snippetPrefix}pin ${filler}`,
  };
  const ranked = rankThorough(
    [{
      query: "needle pin",
      lists: [[{ ...first }], [{ ...second }]],
    }],
    { query: "needle pin", maxResults: 1, dedupStrategy: "url" },
  );
  assert.equal(ranked[0].url, first.url, "tokens beyond the text bound do not affect lexical rank");
  const returned = ranked.find((s) => s.url === second.url);
  assert.equal(returned.title, second.title, "full original title is returned");
  assert.equal(returned.snippet, second.snippet, "full original snippet is returned");
});
