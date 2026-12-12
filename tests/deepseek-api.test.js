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
  requestWindowDelayMs,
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
      // A name nothing in the environment defines: the test must not depend on
      // whether the machine running it happens to export DEEPSEEK_API_KEY.
      apiKeyEnv: "DSH_WEBSEARCH_TEST_UNSET_KEY",
    });
    assert.equal(auth.missing, true, `behaviour ${JSON.stringify(behaviour)} produced ${JSON.stringify(auth)}`);
    assert.match(String(auth.message), /DSH_WEBSEARCH_TEST_UNSET_KEY/);
  }
});

test("a host authorization error is reported instead of swapped for the API key", async () => {
  const failure = Object.assign(
    new Error("deepseek-auth: the account connection does not resolve: deployment missing"),
    { code: "UNRESOLVED_CONNECTION" },
  );
  await assert.rejects(
    () => authorizeDeepSeek(authCtx({ authorize: async () => { throw failure; } }), {
      url: "https://api.deepseek.com/v1/tools/search",
      apiKeyEnv: "DSH_WEBSEARCH_TEST_UNSET_KEY",
    }),
    (error) => {
      assert.equal(error, failure, "the host's actionable diagnostic must reach the caller");
      return true;
    },
  );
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

/**
 * A 200 response whose JSON body stalls after the first bytes until the
 * request signal aborts. Real fetch errors a body read this way, so the test
 * exercises the same path a sign-out or cancellation hits mid-body.
 * @param {{ signal?: AbortSignal }} init - fetch init supplied by the backend.
 * @returns {Response} a response that never finishes its JSON body on its own.
 */
function stallingJsonResponse(init) {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"results": ['));
      init.signal?.addEventListener("abort", () => {
        controller.error(new DOMException("The operation was aborted.", "AbortError"));
      }, { once: true });
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
}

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

test("a malformed search response is a provider failure, not an empty success", async () => {
  for (const body of [{}, { foo: "bar" }, { results: "not-an-array" }]) {
    await withStubbedFetch(
      () => jsonResponse(200, body),
      async () => {
        await assert.rejects(
          () => deepseekApiBackend.search({ query: "q", maxResults: 3 }, undefined, options(), {}),
          (error) => {
            assert.equal(error.code, "WEB_PROVIDER_ERROR");
            assert.match(String(error.message), /invalid response/i);
            return true;
          },
          `a 200 with ${JSON.stringify(body)} must not be read as "no results"`,
        );
      },
    );
  }
  assert.throws(() => parseDeepseekApiResult({}, 10), /invalid response/);
});

test("an account withdrawn while the body is read is a credential failure, not invalid JSON", async () => {
  const revoked = new AbortController();
  await withStubbedFetch(
    (url, init) => {
      const response = stallingJsonResponse(init);
      setTimeout(() => revoked.abort(), 5);
      return response;
    },
    async () => {
      await assert.rejects(
        () => deepseekApiBackend.search({ query: "q", maxResults: 3 }, undefined, options({
          deepseekAuthorize: async (request) => ({
            endpoint: request.url,
            headers: { authorization: "Bearer acct" },
            kind: "account",
            revoked: revoked.signal,
          }),
        }), {}),
        (error) => {
          assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
          assert.match(String(error.message), /withdrawn/i);
          assert.equal(/invalid JSON/.test(String(error.message)), false,
            "a sign-out mid-body must not be reported as a malformed response");
          return true;
        },
      );
    },
  );
});

test("a caller cancellation while the body is read stays a cancellation", async () => {
  const caller = new AbortController();
  await withStubbedFetch(
    (url, init) => {
      const response = stallingJsonResponse(init);
      setTimeout(() => caller.abort(), 5);
      return response;
    },
    async () => {
      await assert.rejects(
        () => deepseekApiBackend.search({ query: "q", maxResults: 3 }, caller.signal, options(), {}),
        (error) => {
          assert.equal(error.code, "WEB_ABORTED");
          return true;
        },
      );
    },
  );
});

test("an account withdrawn while the error body is read is a credential failure", async () => {
  const revoked = new AbortController();
  await withStubbedFetch(
    (url, init) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("{"));
          init.signal?.addEventListener("abort", () => {
            controller.error(new DOMException("The operation was aborted.", "AbortError"));
          }, { once: true });
        },
      });
      setTimeout(() => revoked.abort(), 5);
      return new Response(body, { status: 500, headers: { "content-type": "application/json" } });
    },
    async () => {
      await assert.rejects(
        () => deepseekApiBackend.search({ query: "q", maxResults: 3 }, undefined, options({
          deepseekAuthorize: async (request) => ({
            endpoint: request.url,
            headers: { authorization: "Bearer acct" },
            kind: "account",
            revoked: revoked.signal,
          }),
        }), {}),
        (error) => {
          assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
          assert.match(String(error.message), /withdrawn/i);
          return true;
        },
        "the status branch must not hide a sign-out that interrupted the error body",
      );
    },
  );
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

test("an already-withdrawn credential fails before a request is made", async () => {
  const revoked = new AbortController();
  revoked.abort();
  await withStubbedFetch(
    () => jsonResponse(200, { results: [] }),
    async (calls) => {
      await assert.rejects(
        () => deepseekApiBackend.search({ query: "q", maxResults: 3 }, undefined, options({
          deepseekAuthorize: async (request) => ({
            endpoint: request.url,
            headers: { authorization: "Bearer acct" },
            kind: "account",
            revoked: revoked.signal,
          }),
        }), {}),
        (error) => {
          assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
          assert.match(String(error.message), /withdrawn/i);
          return true;
        },
      );
      assert.equal(calls.length, 0, "a withdrawn credential must not authorize a request");
    },
  );
});

test("a credential withdrawn mid-flight ends the request as a provider failure", async () => {
  const revoked = new AbortController();
  await withStubbedFetch(
    (url, init) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(jsonResponse(200, { results: [] })), 50);
      init.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("The operation was aborted.", "AbortError"));
      }, { once: true });
      setTimeout(() => revoked.abort(), 5);
    }),
    async () => {
      await assert.rejects(
        () => deepseekApiBackend.search({ query: "q", maxResults: 3 }, undefined, options({
          deepseekAuthorize: async (request) => ({
            endpoint: request.url,
            headers: { authorization: "Bearer acct" },
            kind: "account",
            revoked: revoked.signal,
          }),
        }), {}),
        (error) => {
          assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
          assert.equal(error.code === "WEB_ABORTED", false, "a withdrawn credential is not a caller cancellation");
          assert.match(String(error.message), /withdrawn|sign in again/i);
          return true;
        },
      );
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

test("the documented five-per-second window is a sliding one second", () => {
  const now = 10_000;
  assert.equal(requestWindowDelayMs([], now), 0, "an idle window admits immediately");
  assert.equal(requestWindowDelayMs([now - 100, now - 200, now - 300, now - 400], now), 0,
    "four recent requests still leave a slot");
  assert.equal(requestWindowDelayMs([now - 100, now - 200, now - 300, now - 400, now - 500], now), 900,
    "the sixth request waits for the oldest of five to age out");
  assert.equal(requestWindowDelayMs([now - 1500, now - 600, now - 500, now - 400, now - 300, now - 200], now), 400,
    "a request older than the window is already gone");
});

test("six sequential calls all complete under the queue", async () => {
  await withStubbedFetch(
    () => jsonResponse(200, { results: [] }),
    async () => {
      for (let i = 0; i < 6; i += 1) {
        await deepseekApiBackend.search({ query: `q${i}`, maxResults: 1 }, undefined, options(), {});
      }
    },
  );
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

test("the fetch extractor refuses an invalid base URL before sending the credential", async () => {
  process.env.DSH_WEBSEARCH_TEST_KEY_4 = "sk-fetch";
  try {
    const extractor = createDeepseekFetchExtractor({ get: () => undefined }, {
      // Plain HTTP to a public host is not an allowed base for a credential.
      baseURL: "http://public.example/v1/tools",
      apiKeyEnv: "DSH_WEBSEARCH_TEST_KEY_4",
    });
    await withStubbedFetch(
      () => jsonResponse(200, { content: "should not happen" }),
      async (calls) => {
        await assert.rejects(
          () => extractor.fetchText("https://example.com/x"),
          (error) => {
            assert.match(String(error.message), /base URL is invalid/i);
            return true;
          },
        );
        assert.equal(calls.length, 0, "the credential must not be sent to an invalid base");
      },
    );
  } finally {
    delete process.env.DSH_WEBSEARCH_TEST_KEY_4;
  }
});

test("the fetch extractor reports a withdrawn account instead of returning empty", async () => {
  const revoked = new AbortController();
  revoked.abort();
  const extractor = createDeepseekFetchExtractor({
    get: (name) => (name === "deepseekAuth" ? {
      authorize: async () => ({
        endpoint: "https://api.deepseek.com/v1/tools/fetch",
        headers: { authorization: "Bearer acct" },
        kind: "account",
        revoked: revoked.signal,
      }),
    } : undefined),
  }, {});
  await assert.rejects(
    () => extractor.fetchText("https://example.com/x"),
    (error) => {
      assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
      assert.match(String(error.message), /withdrawn/i);
      return true;
    },
    "a withdrawn credential must surface, not degrade the fetch to the raw body",
  );
});

test("the fetch extractor reports an account withdrawn mid-flight", async () => {
  const revoked = new AbortController();
  const extractor = createDeepseekFetchExtractor({
    get: (name) => (name === "deepseekAuth" ? {
      authorize: async () => ({
        endpoint: "https://api.deepseek.com/v1/tools/fetch",
        headers: { authorization: "Bearer acct" },
        kind: "account",
        revoked: revoked.signal,
      }),
    } : undefined),
  }, {});
  await withStubbedFetch(
    (url, init) => new Promise((resolve, reject) => {
      init.signal?.addEventListener("abort", () => {
        reject(new DOMException("The operation was aborted.", "AbortError"));
      }, { once: true });
      setTimeout(() => revoked.abort(), 5);
    }),
    async () => {
      await assert.rejects(
        () => extractor.fetchText("https://example.com/x", new AbortController().signal),
        (error) => {
          assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
          assert.match(String(error.message), /withdrawn/i);
          return true;
        },
      );
    },
  );
});

test("the fetch extractor reports an account withdrawn while the body is read", async () => {
  const revoked = new AbortController();
  const extractor = createDeepseekFetchExtractor({
    get: (name) => (name === "deepseekAuth" ? {
      authorize: async () => ({
        endpoint: "https://api.deepseek.com/v1/tools/fetch",
        headers: { authorization: "Bearer acct" },
        kind: "account",
        revoked: revoked.signal,
      }),
    } : undefined),
  }, {});
  await withStubbedFetch(
    (url, init) => {
      const response = stallingJsonResponse(init);
      setTimeout(() => revoked.abort(), 5);
      return response;
    },
    async () => {
      await assert.rejects(
        () => extractor.fetchText("https://example.com/x", new AbortController().signal),
        (error) => {
          assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
          assert.match(String(error.message), /withdrawn/i);
          return true;
        },
      );
    },
  );
});

test("a cancelled fetch stops the extraction request instead of reporting late text", async () => {
  process.env.DSH_WEBSEARCH_TEST_KEY_5 = "sk-fetch";
  const cancelled = new AbortController();
  try {
    const extractor = createDeepseekFetchExtractor({ get: () => undefined }, {
      apiKeyEnv: "DSH_WEBSEARCH_TEST_KEY_5",
    });
    await withStubbedFetch(
      (url, init) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(jsonResponse(200, { content: "late body" })), 50);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("The operation was aborted.", "AbortError"));
        }, { once: true });
        setTimeout(() => cancelled.abort(), 5);
      }),
      async () => {
        await assert.rejects(
          () => extractor.fetchText("https://example.com/x", cancelled.signal),
          (error) => {
            assert.equal(error?.name, "AbortError");
            return true;
          },
        );
      },
    );
  } finally {
    delete process.env.DSH_WEBSEARCH_TEST_KEY_5;
  }
});
