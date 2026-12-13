// tests/endpoint-defaults.test.js — the Config default and the backend module
// must name the same endpoint.
//
// The provider always hands each backend `baseURL: config[`${id}BaseURL`] ??
// DEFAULT_BASE_URLS[id]`, so a backend module's own endpoint constant is only a
// fallback for callers that pass no baseURL. A Config default pointing at an
// obsolete path therefore silently wins over the corrected module constant:
// Mojeek shipped `/v1/search` (404) while the module had already moved to
// `/search`. The fake-server tests never caught it because they pass the
// endpoint explicitly.
//
// Run: node --test tests/endpoint-defaults.test.js

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Config, DEFAULT_BASE_URLS, DEFAULT_KEY_ENV } from "../lib/index.js";
import { EXA_ENDPOINT } from "../lib/backends/exa.js";
import { PARALLEL_ENDPOINT } from "../lib/backends/parallel.js";
import { DDG_ENDPOINT } from "../lib/backends/ddg.js";
import { BRAVE_ENDPOINT } from "../lib/backends/brave.js";
import { TAVILY_ENDPOINT } from "../lib/backends/tavily.js";
import { SERPER_ENDPOINT } from "../lib/backends/serper.js";
import { MOJEEK_ENDPOINT } from "../lib/backends/mojeek.js";
import { FIRECRAWL_ENDPOINT } from "../lib/backends/firecrawl.js";
import { TINYFISH_ENDPOINT } from "../lib/backends/tinyfish.js";
import { PERPLEXITY_ENDPOINT } from "../lib/backends/perplexity.js";
import { DEEPSEEK_API_SEARCH_PATH, DEEPSEEK_API_FETCH_PATH } from "../lib/backends/deepseek-api.js";
import { mojeekBackend } from "../lib/backends/mojeek.js";

const SHAPE = Config.dict ?? Config._def.shape;
const configDefault = (id) => SHAPE[`${id}BaseURL`]?.meta?.default;
/** What the provider actually hands the backend: Config when present, else this table. */
const runtimeDefault = (id) => configDefault(id) ?? DEFAULT_BASE_URLS[id];

/** Backends that call one exact URL; the Config default must match it. */
const FIXED_ENDPOINTS = {
  exa: EXA_ENDPOINT,
  parallel: PARALLEL_ENDPOINT,
  ddg: DDG_ENDPOINT,
  brave: BRAVE_ENDPOINT,
  tavily: TAVILY_ENDPOINT,
  serper: SERPER_ENDPOINT,
  mojeek: MOJEEK_ENDPOINT,
  firecrawl: FIRECRAWL_ENDPOINT,
  tinyfish: TINYFISH_ENDPOINT,
  perplexity: PERPLEXITY_ENDPOINT,
};

/**
 * Backends that append a route to the configured base.
 * `file` names the module that does the concatenation, because the endpoint gate
 * greps it for the template literal rather than trusting the table alone.
 */
const PATH_APPENDED = {
  deepseek: { suffix: "/messages", file: "anthropic-like" },
  anthropic: { suffix: "/messages", file: "anthropic-like" },
  openai: { suffix: "/responses", file: "openai" },
  ark: { suffix: "/responses", file: "openai" },
  deepseekApi: { suffix: "/search", file: "deepseek-api" },
};

test("every backend resolves to a usable endpoint URL", () => {
  for (const id of [...Object.keys(FIXED_ENDPOINTS), ...Object.keys(PATH_APPENDED)]) {
    const value = runtimeDefault(id);
    assert.equal(typeof value, "string", `${id} resolves to no endpoint`);
    assert.ok(URL.canParse(value), `${id} endpoint is not a URL: ${value}`);
    if (configDefault(id) !== undefined) {
      assert.equal(configDefault(id), DEFAULT_BASE_URLS[id],
        `${id}BaseURL default disagrees with DEFAULT_BASE_URLS (one of them is stale)`);
    }
  }
});

test("a fixed-endpoint default (Config or table) equals the module's documented endpoint", () => {
  for (const [id, endpoint] of Object.entries(FIXED_ENDPOINTS)) {
    assert.equal(
      runtimeDefault(id),
      endpoint,
      `${id} resolves to a different endpoint than the module constant; the Config default wins at runtime`,
    );
  }
});

test("a path-appended Config default is the prefix the module concatenates", () => {
  for (const [id, { suffix, file }] of Object.entries(PATH_APPENDED)) {
    const base = runtimeDefault(id);
    assert.equal(base.endsWith("/"), false, `${id}BaseURL default must not end with a slash (module strips one)`);
    const source = readFileSync(new URL(`../lib/backends/${file}.js`, import.meta.url), "utf8");
    // The declared suffix must be the literal the module appends. The earlier
    // version of this check only looked for *a* template literal, so a table
    // entry the module never builds (e.g. "/regressed-route") passed.
    assert.ok(
      source.includes(`"${suffix}"`) || source.includes(`${suffix}\``),
      `${id}: ${file}.js never builds the declared route ${suffix}`,
    );
  }
});

test("the DeepSeek route constants equal the documented API paths", () => {
  assert.equal(DEEPSEEK_API_SEARCH_PATH, "/search", "the Search route is part of the API contract");
  assert.equal(DEEPSEEK_API_FETCH_PATH, "/fetch", "the Fetch route is part of the API contract");
  const source = readFileSync(new URL("../lib/backends/deepseek-api.js", import.meta.url), "utf8");
  assert.ok(source.includes("${DEEPSEEK_API_SEARCH_PATH}"), "the Search request must build its route from the constant");
  assert.ok(source.includes("${DEEPSEEK_API_FETCH_PATH}"), "the Fetch request must build its route from the constant");
});

test("the key-env table and the Config field defaults agree", () => {
  for (const [id, envName] of Object.entries(DEFAULT_KEY_ENV)) {
    const field = SHAPE[`${id}ApiKeyEnv`];
    assert.notEqual(field, undefined, `${id}ApiKeyEnv is missing from Config; DEFAULT_KEY_ENV's ${envName} is unreachable`);
    assert.equal(field.meta?.default, envName, `${id}ApiKeyEnv default disagrees with DEFAULT_KEY_ENV`);
  }
});

// The behavioural half: with the Config default (no explicit baseURL) the
// request must go to the documented endpoint, not to a stale module fallback.
test("Mojeek with no explicit baseURL calls /search and carries no credential in the URL log", async () => {
  const saved = {
    proxy: process.env.HTTP_PROXY,
    https: process.env.HTTPS_PROXY,
    no: process.env.NO_PROXY,
    forwarder: process.env.DSH_EGRESS_FORWARDER,
  };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "DSH_EGRESS_FORWARDER"]) delete process.env[key];
  const realFetch = globalThis.fetch;
  const seen = [];
  const recorded = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ response: { status: "OK" }, results: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    await mojeekBackend.search(
      { query: "rust ownership", maxResults: 3, filters: {} },
      undefined,
      { resolveApiKey: async () => "test-key", baseURL: runtimeDefault("mojeek") },
      { recordRequest: (entry) => recorded.push(entry) },
    );
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries({ HTTP_PROXY: saved.proxy, HTTPS_PROXY: saved.https, NO_PROXY: saved.no, DSH_EGRESS_FORWARDER: saved.forwarder })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const requested = new URL(seen[0]);
  assert.equal(requested.origin + requested.pathname, MOJEEK_ENDPOINT);
  assert.equal(requested.searchParams.get("api_key"), "test-key");
  assert.equal(recorded[0].endpoint, MOJEEK_ENDPOINT, "the recorded endpoint keeps no query");
  assert.equal(JSON.stringify(recorded[0]).includes("test-key"), false, "the credential never reaches the record");
});
