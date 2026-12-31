import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveOptions } from "../lib/index.js";
import { createUnifiedSearchProvider } from "../lib/provider.js";

// Public parsed lists, not raw responses. Six questions have only one list.
const pool = JSON.parse(readFileSync(new URL("./fixtures/document-pool.json", import.meta.url), "utf8"));
const targets = {
  P1: ["docs.python.org", /\/(?:release\/3\.11\.\d+|3\.11)\/library\/tomllib\.html$/],
  P2: ["postgresql.org", /^\/docs\/15\/sql-merge\.html$/],
  P3: ["nodejs.org", /^\/(?:download\/)?(?:release\/)?(?:docs\/)?(?:latest-iron|(?:latest-)?v?20(?:\.[0-9x]+)*)(?:\/docs)?\/api\/test\.html$/],
  P4: ["docs.npmjs.com", /^\/cli\/v10\/commands\/npm-ci\/?$/],
  P5: ["vuejs.org", /^\/guide\/essentials\/computed\/?$/],
  P6: ["developer.mozilla.org", /\/web\/api\/abortsignal\/timeout_static\/?$/i],
  P7: ["docs.djangoproject.com", /\/5\.2\/ref\/models\/querysets\/?$/],
  P8: ["go.dev", /^\/doc\/go1\.22\/?$/],
};

function matches(id, { url }) {
  const [domain, path] = targets[id];
  const u = new URL(url);
  return (u.hostname === domain || u.hostname.endsWith(`.${domain}`)) && path.test(u.pathname.replace(/\/{2,}/g, "/"));
}

async function replay({ query, batches }, intervention, cap) {
  const ctx = { get: () => undefined };
  const base = resolveOptions(ctx, {
    intervention, numResults: 8, multiQueryEnabled: false,
    cacheEnabled: false, historyEnabled: false, breakerEnabled: false,
  });
  const requests = [];
  const backends = Object.fromEntries(batches.map(({ id, sources }) => [id, {
    id, available: () => true,
    async search(request) {
      requests.push([id, request.query, request.maxResults]);
      return { sources: structuredClone(sources.slice(0, cap ?? request.maxResults)) };
    },
  }]));
  const enabledBackends = Object.keys(backends);
  const provider = createUnifiedSearchProvider({
    ctx, backends, resolveOptions: () => ({
      ...base, enabledBackends, backends: Object.fromEntries(enabledBackends.map(id => [id, {}])),
    }),
  });
  const result = await provider.search({ query, maxResults: 8 }, new AbortController().signal);
  assert.deepEqual(requests, enabledBackends.map(id => [id, query, intervention === "balanced" ? 8 : 12]));
  return result.sources;
}

for (const intervention of ["balanced", "thorough"]) {
  test(`${intervention}: exact document visibility on captured backend lists`, async t => {
    assert.equal(pool.flatMap(c => c.batches.flatMap(b => b.sources)).length, 104);
    for (const cap of [8, 12, undefined]) {
      const ranks = [];
      for (const c of pool) {
        const sources = await replay(c, intervention, cap);
        ranks.push(sources.findIndex(s => matches(c.id, s)) + 1);
      }
      t.diagnostic(`cap=${cap ?? "native"}: P1–P8 ${ranks.join(",")} (0 = missing)`);
      if (cap !== undefined) continue;
      assert.equal(ranks.filter(r => r > 0 && r <= 8).length, 8, `top 8: ${ranks}`);
      assert.ok(ranks.filter(r => r <= 3).length >= (intervention === "balanced" ? 8 : 7), `top 3: ${ranks}`);
      if (intervention === "thorough") {
        assert.equal(ranks[2], 1, "Node.js");
        assert.ok(ranks[6] <= 3, "Django");
      }
    }
  });
}
