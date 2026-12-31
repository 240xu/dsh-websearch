import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { searxngBackend } from "../lib/backends/searxng.js";
import { createUnifiedSearchProvider } from "../lib/provider.js";
import { resolveOptions } from "../lib/index.js";

test("SearXNG uses request > config > query script, without extra searches", async t => {
  const requests = [];
  const server = http.createServer((req, res) => {
    const params = new URL(req.url, "http://localhost").searchParams;
    requests.push([params.get("q"), params.get("language")]);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ results: [{ url: "https://test.example/", title: "test" }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const ctx = { get: () => undefined };
  const cases = [
    ["Vue 计算属性", "", undefined, "zh"], ["繁體中文", "", undefined, "zh"],
    ["English query", "", undefined, "en"], ["中文の説明", "", undefined, "en"],
    ["中文 한글", "", undefined, "en"], ["设置", "en", undefined, "en"],
    ["配置", "zh-CN", "fr", "fr"], ["help", "zh-CN", undefined, "zh-CN"],
  ];
  for (const [query, language, lang] of cases) {
    const opts = resolveOptions(ctx, { language, cacheEnabled: false, breakerEnabled: false });
    const provider = createUnifiedSearchProvider({
      ctx, backends: { searxng: searxngBackend },
      resolveOptions: () => ({ ...opts, enabledBackends: ["searxng"], backends: { searxng: { baseURL } } }),
    });
    await provider.search({ query, maxResults: 1, filters: lang ? { lang } : {} });
  }
  assert.deepEqual(requests, cases.map(([query, , , language]) => [query, language]));
});
