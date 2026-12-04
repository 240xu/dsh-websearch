// tests/deepseek-api.test.js — DeepSeek's own web APIs as aggregatable sources.
//
// Two things are worth pinning here. First, credentials: the host's
// `deepseekAuth` can release a signed-in account, which is the only way a
// deployment that never stored a key can reach these endpoints, so an absent or
// throwing service must degrade to the API key rather than fail the search.
// Second, the request and response shapes, which are cheap to get wrong: the
// Search API takes `count` and answers with `summary` alongside `snippet`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizeDeepSeek } from "../lib/util/deepseek-auth.js";
import {
  deepseekApiBackend,
  parseDeepseekApiResult,
  createDeepseekFetchExtractor,
  DEEPSEEK_API_SEARCH_PATH,
} from "../lib/backends/deepseek-api.js";

/* ---------------------------------------------------------------- */
/* authorization                                                     */
/* ---------------------------------------------------------------- */

/** A context whose `deepseekAuth` answers with the given behaviour. */
function authCtx(behaviour) {
  return {
    get(name) {
      if (name === "deepseekAuth") {
        if (behaviour === "absent") return undefined;
        if (behaviour === "throws") {
          return { authorize: () => { throw new Error('cannot get property "x" without inject'); } };
        }
        if (typeof behaviour === "object" && behaviour !== null && behaviour.getOnly === true) return {};
        return behaviour;
      }
      return undefined;
    },
  };
}

test("a signed-in account is used when the host auth service has one", async () => {
  const seen = [];
  const auth = await authorizeDeepSeek(authCtx({
    authorize: async (request) => {
      seen.push(request);
      return { kind: "account", endpoint: request.destination.url, headers: { authorization: "Bearer acct" } };
    },
  }), { url: "https://api.deepseek.com/v1/tools/search" });
  assert.equal(auth.kind, "account");
  assert.equal(auth.endpoint, "https://api.deepseek.com/v1/tools/search");
  assert.deepEqual(auth.headers, { authorization: "Bearer acct" });
  assert.deepEqual(seen[0].accepts, ["account", "api-key"], "the account and the key are both acceptable");
  assert.equal(seen[0].billing, "auto");
  assert.equal(seen[0].consumer, "dsh-websearch");
});

test("a throwing or absent auth service degrades to the API key, never to a failure", async () => {
  for (const behaviour of ["throws", "absent", { getOnly: true }]) {
    const auth = await authorizeDeepSeek(authCtx(behaviour), {
      url: "https://api.deepseek.com/v1/tools/search",
      apiKeyEnv: "DEEPSEEK_API_KEY",
    });
    // No key is configured in the test environment either, so the outcome must
    // still be a clean "missing" rather than a thrown service error.
    assert.equal(auth.missing, true, `behaviour ${JSON.stringify(behaviour)} produced ${JSON.stringify(auth)}`);
    assert.match(String(auth.message), /DEEPSEEK_API_KEY/);
  }
});

test("the API key is read from the launching environment when no service answers", async () => {
  process.env.DSH_WEBSEARCH_TEST_DEEPSEEK_KEY = "sk-env";
  try {
    const auth = await authorizeDeepSeek(authCtx("absent"), {
      url: "https://api.deepseek.com/v1/tools/search",
      apiKeyEnv: "DSH_WEBSEARCH_TEST_DEEPSEEK_KEY",
    });
    assert.equal(auth.kind, "api-key");
    assert.deepEqual(auth.headers, { authorization: "Bearer sk-env" });
    assert.equal(auth.endpoint, "https://api.deepseek.com/v1/tools/search");
  } finally {
    delete process.env.DSH_WEBSEARCH_TEST_DEEPSEEK_KEY;
  }
});

/* ---------------------------------------------------------------- */
/* the search backend                                                */
/* ---------------------------------------------------------------- */

/** Stub global fetch for one call. */
async function withStubbedFetch(handler, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

/** A real Response, because egressFetch reads the body as a stream. */
const jsonResponse = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json" },
});

function options(overrides = {}) {
  return {
    deepseekAuthorize: async (request) => ({
      endpoint: request.url,
      headers: { authorization: "Bearer test" },
      kind: "api-key",
    }),
    apiKeyEnv: "DEEPSEEK_API_KEY",
    ...overrides,
  };
}

test("the search request carries the query and a clamped count", async () => {
  await withStubbedFetch(
    () => jsonResponse(200, { results: [] }),
    async (calls) => {
      await deepseekApiBackend.search({ query: "hello", maxResults: 7 }, undefined, options(), {});
      const body = JSON.parse(calls[0].init.body);
      assert.deepEqual(body, { query: "hello", count: 7 });

      await deepseekApiBackend.search({ query: "hello", maxResults: 999 }, undefined, options(), {});
      assert.equal(JSON.parse(calls[1].init.body).count, 50, "the service caps count at 50");
    },
  );
  assert.equal(DEEPSEEK_API_SEARCH_PATH, "/search");
});

test("results map url, title, snippet, summary and a null date", () => {
  const sources = parseDeepseekApiResult({
    results: [
      { url: "https://a.example/1", title: "A", snippet: "short", summary: "longer", date: "2026-01-02" },
      { url: "https://b.example/2", title: "B", snippet: "s", summary: undefined, date: null },
      { url: "not-a-url", title: "bad" },
    ],
  }, 10);
  assert.equal(sources.length, 2);
  assert.equal(sources[0].summary, "longer");
  assert.equal(sources[0].publishedAt, "2026-01-02");
  assert.equal("publishedAt" in sources[1], false, "a null date is not a date");
  assert.equal("summary" in sources[1], false, "an absent summary stays absent");
});

test("a 401 invalidates the credential and reports it as a credential problem", async () => {
  let rejected = 0;
  await withStubbedFetch(
    () => jsonResponse(401, { error: { message: "Authentication Fails (missing key)" } }),
    async () => {
      await assert.rejects(
        () => deepseekApiBackend.search({ query: "q", maxResults: 3 }, undefined, options({
          deepseekAuthorize: async (request) => ({
            endpoint: request.url,
            headers: { authorization: "Bearer bad" },
            kind: "api-key",
            reject: async () => { rejected += 1; },
          }),
        }), {}),
        (error) => {
          assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
          assert.match(String(error.message), /401/);
          return true;
        },
      );
    },
  );
  assert.equal(rejected, 1, "the rejected credential must not be resent by a later request");
});

test("a missing credential is reported before any request is made", async () => {
  await withStubbedFetch(
    () => jsonResponse(200, { results: [] }),
    async (calls) => {
      await assert.rejects(
        () => deepseekApiBackend.search({ query: "q", maxResults: 3 }, undefined, options({
          deepseekAuthorize: async () => ({ missing: true, message: "no credential; sign in or store DEEPSEEK_API_KEY" }),
        }), {}),
        (error) => {
          assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
          assert.match(String(error.message), /sign in or store DEEPSEEK_API_KEY/);
          return true;
        },
      );
      assert.equal(calls.length, 0, "no request without a credential");
    },
  );
});

test("without the provider callback the backend refuses rather than guessing", async () => {
  await assert.rejects(
    () => deepseekApiBackend.search({ query: "q", maxResults: 3 }, undefined, { apiKeyEnv: "X" }, {}),
    (error) => {
      assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
      return true;
    },
  );
});

test("calls queue under the documented five-per-second budget", async () => {
  const started = Date.now();
  await withStubbedFetch(
    () => jsonResponse(200, { results: [] }),
    async () => {
      for (let i = 0; i < 6; i += 1) {
        await deepseekApiBackend.search({ query: `q${i}`, maxResults: 1 }, undefined, options(), {});
      }
    },
  );
  // Six calls need a second window: the sixth cannot start before 1 s of the
  // first has passed. Generous bound so a loaded machine does not flake.
  assert.ok(Date.now() - started >= 700, "the sixth call must wait for the window");
});

/* ---------------------------------------------------------------- */
/* the fetch extractor                                               */
/* ---------------------------------------------------------------- */

test("the fetch extractor posts the URL and returns the Markdown", async () => {
  process.env.DSH_WEBSEARCH_TEST_KEY_3 = "sk-fetch";
  try {
    await withStubbedFetch(
      () => jsonResponse(200, { content: "# Title\n\nbody" }),
      async (calls) => {
        const extractor = createDeepseekFetchExtractor({ get: () => undefined }, {
          baseURL: "https://api.deepseek.com/v1/tools",
          apiKeyEnv: "DSH_WEBSEARCH_TEST_KEY_3",
        });
        const text = await extractor.fetchText("https://example.com/doc");
        assert.equal(text, "# Title\n\nbody");
        assert.equal(calls[0].url, "https://api.deepseek.com/v1/tools/fetch");
        assert.deepEqual(JSON.parse(calls[0].init.body), { url: "https://example.com/doc" });
        assert.equal(calls[0].init.headers.authorization, "Bearer sk-fetch");
      },
    );
  } finally {
    delete process.env.DSH_WEBSEARCH_TEST_KEY_3;
  }
});

test("the fetch extractor refuses private destinations and never fails the fetch", async () => {
  const extractor = createDeepseekFetchExtractor({ get: () => undefined }, {});
  await withStubbedFetch(
    () => jsonResponse(500, { error: "boom" }),
    async (calls) => {
      assert.equal(await extractor.fetchText("http://192.168.1.10/x"), "");
      assert.equal(calls.length, 0, "an intranet URL must not leave the machine");
      assert.equal(await extractor.fetchText("not a url"), "");

      // A configured key makes the request happen; a 500 must yield text-free.
      process.env.DSH_WEBSEARCH_TEST_KEY_2 = "sk";
      try {
        const keyed = createDeepseekFetchExtractor({ get: () => undefined }, { apiKeyEnv: "DSH_WEBSEARCH_TEST_KEY_2" });
        assert.equal(await keyed.fetchText("https://example.com/x"), "");
        assert.equal(calls.length, 1);
      } finally {
        delete process.env.DSH_WEBSEARCH_TEST_KEY_2;
      }
    },
  );
});
