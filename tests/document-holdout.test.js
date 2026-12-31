import { test } from "node:test";
import assert from "node:assert/strict";
import { rankThorough } from "../lib/thorough-rank.js";

// Frozen separately from the eight captured queries. Give distractors enough
// lexical overlap to distinguish protecting a page from its ordinary score.
const exact = "https://docs.orbit.example/manual/v7.2/export";
const topic = "Orbit 7.2 export options API reference";
const page = (url, title = "Export", snippet = "") => ({ url, title, snippet });

test("one protected match: exact version before unknown, only from leading positions of the main lists", () => {
  const other = Array.from({ length: 6 }, (_, i) => page(`https://other${i}.test/article`, `${topic} ${i}`));
  const unversioned = page("https://docs.orbit.example/manual/export", "Export options");
  const target = page(exact);
  const rank = (first, k, extra = []) => rankThorough([
    { query: topic, lists: [first, other, other] }, ...extra,
  ], { query: topic, maxResults: k }).slice(0, k).map(s => s.url);
  assert.deepEqual(rank([unversioned, target], 1), [other[0].url]);
  assert.deepEqual(rank([unversioned, target], 2), [other[0].url, exact]);
  assert.ok(!rank([unversioned, target], 3).includes(unversioned.url));
  assert.ok(!rank([other[0], other[1], target], 3).includes(exact));
  assert.ok(!rank(other, 3, [{ query: "export", lists: [[target]] }]).includes(exact));
});

test("explicit site constraint and document representative survive same-title reposts", () => {
  const query = "site:manual.tools.example Orbit 7.2 export API";
  const target = page("https://manual.tools.example/docs/v7.2/export");
  const mirror = page("https://docs.orbit.example/docs/v7.2/export", "Export", query);
  const others = Array.from({ length: 6 }, (_, i) => page(`https://other${i}.test/article`, `${query} ${i}`));
  const lists = [[mirror, target], others, others];
  const top = rankThorough([{ query, lists }], { query, maxResults: 3, dedupStrategy: "url+title" }).slice(0, 3);
  assert.ok(top.some(s => s.url === target.url && !s.snippet));
  assert.ok(!top.some(s => s.url === mirror.url));
});

const cases = [
  [topic, page(exact), true],
  [topic, page("https://docs.orbit.example/manual/export"), true],
  [topic, page("https://docs.orbit.example/manual/v7.1/export"), false],
  [topic, page(exact, "Export — Orbit 6.2"), false],
  [topic, page("https://docs.orbit.example/manual/v7.2/import", "Import", topic), false],
  [topic, page("https://orbit.example/", "Export"), false],
  [topic, page("https://orbit.example/blog/v7.2/export"), false],
  [topic, page("https://orbit.example.fakesite.test/docs/export", "Export official docs"), false],
  [topic, page("https://mirror.example/docs/export", "Orbit official Export"), false],
  ["Orbit 7.2 export API vs Atlas export API", page(exact), false],
  ["Orbit 7.2 export API 故障排查", page(exact), false],
  ["Orbit export news", page(exact), false],
];
for (const [i, [query, candidate, promote]] of cases.entries()) {
  test(`independent document case ${i + 1}: ${query}, ${candidate.url}`, () => {
    const others = Array.from({ length: 6 }, (_, j) => page(`https://press${j}.example/story`, `${query} ${j}`));
    const lists = [[candidate, ...others], [...others]];
    for (const order of [lists, [...lists].reverse()]) {
      const result = rankThorough([{ query, lists: order }], { query, maxResults: 3 });
      assert.equal(result.slice(0, 3).some(s => s.url === candidate.url), promote);
      assert.notEqual(result[0].url, candidate.url, "preserve the leading result");
    }
  });
}

for (const [query, candidate] of [
  ["Orbit 7.2 export CLI options", page("https://docs.orbit.example/cli/v7.2/import", "Import")],
  ["site:docs.tools.example Orbit 7.2 export API", page("https://docs.tools.example/manual/v7.2/export", "Atlas export")],
]) {
  test(`neither document structure nor site replaces subject evidence: ${query}`, () => {
    const others = Array.from({ length: 6 }, (_, i) => page(`https://other${i}.test/story`, `${query} ${i}`));
    const result = rankThorough([{ query, lists: [[candidate, ...others], others] }], { query, maxResults: 3 });
    assert.ok(!result.slice(0, 3).some(s => s.url === candidate.url));
  });
}

test("a version alone, a site name alone or a different version in a parameter cannot reserve a result", () => {
  for (const [query, candidate] of [
    ["Orbit 7.2 export feedback", page(exact)],
    ["site:docs.orbit.example Orbit 7.2 export API", page("https://docs.orbit.example/manual/v7.2/import", "Orbit import")],
    [topic, page("https://docs.orbit.example/manual/export?version=6.1")],
    [topic, page("https://docs.orbit.example/manual/export#/v6.1/export")],
    [topic, page("https://v6.orbit.example/docs/export")],
    [topic, page("https://docs.orbit.example/manual/v6.1.0-beta/export")],
    [topic, page("https://docs.orbit.example/manual/export", "Export blog post")],
  ]) {
    const others = Array.from({ length: 6 }, (_, i) => page(`https://other${i}.test/story`, `${query} ${i}`));
    const result = rankThorough([{ query, lists: [[candidate, ...others], others] }], { query, maxResults: 3 });
    assert.ok(!result.slice(0, 3).some(s => s.url === candidate.url), `${query}: ${candidate.url}`);
  }
});
