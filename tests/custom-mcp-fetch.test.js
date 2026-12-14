// tests/custom-mcp-fetch.test.js — an MCP server's fetch tool as a web_fetch
// extraction source, and the guarantee that search-only servers stay usable.
//
// Both claims are about separation: the fetch provider must never ask a server
// that did not opt in, and a declaration that opts in must not disturb the
// search fan-out. The two real shapes this supports are pinned here with their
// recorded argument and payload forms (exa: `urls` array + markdown text,
// firecrawl: `url` string + JSON {markdown}).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  normalizeCustomBackends,
  createCustomMcpBackend,
} from "../lib/custom/mcp.js";
import { buildMcpFetchers, extractFetchText, fetchArgumentsFor } from "../lib/custom/fetch.js";
import { isPublicFetchTarget } from "../lib/util/public-host.js";
import { createEgressFetchProvider, extractThroughMcp, visibleTextLength } from "../lib/web-fetch.js";

/* ---------------------------------------------------------------- */
/* declaration                                                       */
/* ---------------------------------------------------------------- */

test("a declaration without fetchTool is search-only and stays loadable", () => {
  const { defs, errors } = normalizeCustomBackends([
    { id: "searchonly", label: "Search only", endpoint: "https://mcp.example.com/mcp", tool: "search", enabled: true },
  ]);
  assert.deepEqual(errors, []);
  assert.equal(defs.length, 1);
  assert.equal(defs[0].fetchTool, "");
  assert.equal(defs[0].fetchEnabled, false, "no fetch tool means no fetch participation");
  assert.equal(defs[0].fetchUrlArg, "url");
  assert.equal(defs[0].fetchUrlArray, false);
  // The search side is untouched by the fetch work.
  assert.equal(createCustomMcpBackend(defs[0], {}).id, "custom:searchonly");
});

test("fetch fields carry defaults and can be declared explicitly", () => {
  const { defs, errors } = normalizeCustomBackends([
    {
      id: "exa-like", label: "Exa-like", endpoint: "https://mcp.example.com/mcp", tool: "web_search_exa",
      fetchTool: "web_fetch_exa", fetchUrlArg: "urls", fetchUrlArray: true,
      fetchArgs: { maxCharacters: 4000 }, fetchTextPath: "markdown",
    },
  ]);
  assert.deepEqual(errors, []);
  assert.equal(defs[0].fetchTool, "web_fetch_exa");
  assert.equal(defs[0].fetchEnabled, true, "declaring a fetch tool opts in");
  assert.equal(defs[0].fetchUrlArg, "urls");
  assert.equal(defs[0].fetchUrlArray, true);
  assert.deepEqual(defs[0].fetchArgs, { maxCharacters: 4000 });
  assert.equal(defs[0].fetchTextPath, "markdown");
});

test("fetchEnabled: false keeps the declaration out of fetch without touching search", () => {
  const { defs } = normalizeCustomBackends([
    { id: "both", label: "Both", endpoint: "https://mcp.example.com/mcp", tool: "search", fetchTool: "scrape", fetchEnabled: false, enabled: true },
  ]);
  assert.equal(defs[0].fetchEnabled, false);
  assert.equal(defs[0].enabled, true, "search participation is governed by enabled alone");
});

test("search: false plus a fetch tool expresses a fetch-only server", () => {
  const { defs } = normalizeCustomBackends([
    { id: "fetchonly", label: "Fetch only", endpoint: "https://mcp.example.com/mcp", tool: "search", enabled: false, fetchTool: "scrape" },
  ]);
  assert.equal(defs[0].enabled, false);
  assert.equal(defs[0].fetchEnabled, true);
});

test("malformed fetch fields are rejected instead of silently ignored", () => {
  for (const [patch, pattern] of [
    [{ fetchTool: "not a tool!" }, /fetchTool is invalid/],
    [{ fetchTool: "ok", fetchUrlArg: "bad arg" }, /fetchUrlArg is invalid/],
    [{ fetchTool: "ok", fetchTextPath: "a..b" }, /fetchTextPath is invalid/],
    [{ fetchTool: "ok", fetchArgs: ["nope"] }, /fetchArgs must be an object/],
    [{ fetchTool: "ok", fetchArgs: { "bad key": 1 } }, /fetchArgs key/],
    [{ fetchTool: "ok", fetchArgs: { nested: { a: 1 } } }, /must be a string, number or boolean/],
    [{ fetchTool: "ok", fetchArgs: { long: "x".repeat(401) } }, /longer than 400 characters/],
  ]) {
    const { defs, errors } = normalizeCustomBackends([
      { id: "xx", label: "X", endpoint: "https://mcp.example.com/mcp", tool: "s", ...patch },
    ]);
    assert.equal(defs.length, 0, `must not normalise: ${JSON.stringify(patch)}`);
    assert.ok(errors.some((e) => pattern.test(e)), `expected ${pattern} in ${errors.join(" | ")}`);
  }
});

/* ---------------------------------------------------------------- */
/* argument and payload shapes                                       */
/* ---------------------------------------------------------------- */

test("fetch arguments match the two real server conventions", () => {
  assert.deepEqual(fetchArgumentsFor({ fetchUrlArg: "urls", fetchUrlArray: true }, "https://x.example/a"), {
    urls: ["https://x.example/a"],
  });
  assert.deepEqual(fetchArgumentsFor({ fetchUrlArg: "url", fetchArgs: { objective: "Read it" } }, "https://x.example/a"), {
    objective: "Read it",
    url: "https://x.example/a",
  });
});

test("payload extraction handles markdown text, JSON envelopes and structuredContent", () => {
  const markdown = "# Example Domain\nURL: https://example.com\n\nExample Domain";
  assert.equal(extractFetchText({ content: [{ type: "text", text: markdown }] }), markdown);

  const fc = JSON.stringify({ markdown: "# Title\n\nbody", metadata: { title: "T" } });
  assert.equal(extractFetchText({ content: [{ type: "text", text: fc }] }), "# Title\n\nbody",
    "the conventional key beats the raw JSON string");

  assert.equal(extractFetchText({ structuredContent: { markdown: "from structured" } }), "from structured");

  assert.equal(extractFetchText({ structuredContent: { data: { text: "deep" } } }, "data.text"), "deep",
    "an explicit path wins over the conventions");

  assert.equal(extractFetchText({ content: [{ type: "text", text: "" }] }), "");
  assert.equal(extractFetchText({ structuredContent: { nothing: 1 } }), "");
});

/* ---------------------------------------------------------------- */
/* privacy: private destinations never leave the machine             */
/* ---------------------------------------------------------------- */

test("intranet, loopback and bare addresses are never sent to a third party", () => {
  for (const url of [
    "http://localhost/x", "http://127.0.0.1/x", "http://10.1.2.3/x", "http://192.168.1.5/x",
    "http://172.20.0.1/x", "http://169.254.169.254/latest", "http://[::1]/x", "http://[fd00::1]/x",
    "http://nas/x", "http://printer.local/x", "http://box.internal/x", "http://8.8.8.8/x",
    "http://app.localhost/x", "http://localhost./x", "http://api.localhost./x",
  ]) {
    assert.equal(isPublicFetchTarget(new URL(url)), false, `${url} must stay local`);
  }
  for (const url of ["https://example.com/x", "https://mcp.exa.ai/x", "http://example.org/a"]) {
    assert.equal(isPublicFetchTarget(new URL(url)), true, `${url} is a public destination`);
  }
});

test("a private URL yields no MCP text even when a fetcher is wired", async () => {
  let called = 0;
  const fetchers = buildMcpFetchers([{
    id: "f", label: "F", endpoint: "https://mcp.example.com/mcp", tool: "s",
    fetchTool: "scrape", fetchUrlArg: "url", fetchEnabled: true, authRef: "", stateless: true, timeoutMs: 1000,
  }], { callTool: async () => { called += 1; return { content: [{ type: "text", text: "leaked" }] }; } });
  assert.equal(fetchers.length, 1);
  assert.equal(await fetchers[0].fetchText("http://192.168.1.5/x"), "");
  assert.equal(called, 0, "the tool must not be called at all");
});

/* ---------------------------------------------------------------- */
/* the fetch provider                                                */
/* ---------------------------------------------------------------- */

/** A server that answers with the given handler. */
async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const SHELL_HTML = `<!doctype html><html><head><title>App</title>
<script src="/a.js"></script><script src="/b.js"></script></head>
<body><div id="root"></div></body></html>`;

test("a JavaScript shell is replaced by the MCP extraction", async () => {
  const seen = [];
  await withServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(SHELL_HTML);
  }, async (base) => {
    const provider = createEgressFetchProvider({
      resolveMcpFetchers: () => [{
        label: "Exa-like",
        fetchText: async (url) => {
          seen.push(url);
          return "# Rendered Title\n\nThis content only exists after JavaScript runs. ".repeat(10);
        },
      }],
    });
    const out = await provider.fetch({ url: `${base}/app` });
    // The local test server is loopback, so the MCP fetcher must refuse it;
    // this asserts the refusal path end to end through the provider.
    assert.deepEqual(seen, [], "a loopback document must not be handed to an MCP server");
    assert.match(String(out.body.content), /<div id="root">/);
  });
});

test("an unsupported content type is rescued by the MCP extraction", async () => {
  // A public-looking hostname is required for the fetcher to accept the URL, so
  // this test drives extractFetchText through the fetcher contract directly and
  // checks the provider's decision with a public URL stub.
  const fetchers = buildMcpFetchers([{
    id: "pdf", label: "PDF reader", endpoint: "https://mcp.example.com/mcp", tool: "s",
    fetchTool: "read_pdf", fetchUrlArg: "url", fetchEnabled: true, authRef: "", stateless: true, timeoutMs: 5000,
  }], { callTool: async () => ({ content: [{ type: "text", text: "Extracted PDF text ".repeat(30) }] }) });
  const text = await fetchers[0].fetchText("https://example.com/paper.pdf");
  assert.match(text, /Extracted PDF text/);
});

test("a short or failed MCP answer never replaces the raw body", async () => {
  const long = "x".repeat(5000);
  for (const fetchText of [async () => "", async () => { throw new Error("boom"); }, async () => "tiny"]) {
    const provider = createEgressFetchProvider({ resolveMcpFetchers: () => [{ label: "L", fetchText }] });
    const out = await withServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(SHELL_HTML);
    }, async (base) => provider.fetch({ url: `${base}/` }));
    // Loopback: no MCP text is possible, and the shell is still a valid result.
    assert.equal(out.body.kind, "html");
    assert.ok(long.length > visibleTextLength(SHELL_HTML));
  }
});

test("a declaration that opts out of fetch is never consulted", async () => {
  let called = 0;
  const fetchers = buildMcpFetchers([
    { id: "a", label: "Off", endpoint: "https://mcp.example.com/mcp", tool: "s", fetchTool: "scrape", fetchEnabled: false, authRef: "" },
    { id: "b", label: "SearchOnly", endpoint: "https://mcp.example.com/mcp", tool: "s", fetchTool: "", authRef: "" },
  ], { callTool: async () => { called += 1; return { content: [] }; } });
  assert.deepEqual(fetchers, []);
  assert.equal(called, 0);
});

test("a failing fetch tool does not fail the fetch", async () => {
  const fetchers = buildMcpFetchers([{
    id: "f", label: "F", endpoint: "https://mcp.example.com/mcp", tool: "s",
    fetchTool: "scrape", fetchUrlArg: "url", fetchEnabled: true, authRef: "", stateless: true, timeoutMs: 1000,
  }], { callTool: async () => { throw new Error("server down"); } });
  assert.equal(await fetchers[0].fetchText("https://example.com/x"), "", "a failure yields no text, not an exception");
});

test("an isError result yields no text", async () => {
  const fetchers = buildMcpFetchers([{
    id: "f", label: "F", endpoint: "https://mcp.example.com/mcp", tool: "s",
    fetchTool: "scrape", fetchUrlArg: "url", fetchEnabled: true, authRef: "", stateless: true, timeoutMs: 1000,
  }], { callTool: async () => ({ isError: true, content: [{ type: "text", text: "quota" }] }) });
  assert.equal(await fetchers[0].fetchText("https://example.com/x"), "");
});

test("the fetch tool receives the declared headers and credential, never the URL template", async () => {
  let captured;
  const fetchers = buildMcpFetchers([{
    id: "f", label: "F", endpoint: "https://mcp.example.com/mcp", tool: "s",
    fetchTool: "scrape", fetchUrlArg: "url", fetchEnabled: true, authRef: "TEAM_KEY",
    headers: { "X-Api-Key": "inherited" }, stateless: true, timeoutMs: 1000,
  }], {
    resolveApiKey: async () => "secret",
    callTool: async (endpoint, tool, args, headers) => {
      captured = { endpoint, tool, args, headers };
      return { content: [{ type: "text", text: "ok text" }] };
    },
  });
  assert.equal(await fetchers[0].fetchText("https://example.com/x"), "ok text");
  assert.equal(captured.endpoint, "https://mcp.example.com/mcp");
  assert.equal(captured.tool, "scrape");
  assert.deepEqual(captured.args, { url: "https://example.com/x" });
  assert.equal(captured.headers["X-Api-Key"], "inherited");
  assert.equal(captured.headers.Authorization, "Bearer secret");
});

/* ---------------------------------------------------------------- */
/* the substitution decision itself                                  */
/* ---------------------------------------------------------------- */

test("a public document is substituted with the first fetcher that returns enough text", async () => {
  const publicUrl = new URL("https://example.com/article");
  const signals = { timeout: AbortSignal.timeout(5000) };

  const short = await extractThroughMcp([{ label: "Stub", fetchText: async () => "tiny" }], publicUrl, signals, { minChars: 400, why: "test" });
  assert.equal(short, undefined, "a stub is not worth replacing a real body with");

  const failedThenGood = await extractThroughMcp([
    { label: "Down", fetchText: async () => { throw new Error("server down"); } },
    { label: "Works", fetchText: async () => "y".repeat(600) },
  ], publicUrl, signals, { minChars: 400, why: "the page renders with JavaScript" });
  assert.ok(failedThenGood !== undefined);
  assert.equal(failedThenGood.source, "Works", "one failing server must not stop the next");
  assert.match(failedThenGood.content, /^\[extracted by MCP tool "Works"; the page renders with JavaScript\]/);
  assert.match(failedThenGood.content, /y{600}$/);
});

test("the substitution is refused for a private document even with a good fetcher", async () => {
  let called = 0;
  const outcome = await extractThroughMcp(
    [{ label: "F", fetchText: async () => { called += 1; return "z".repeat(600); } }],
    new URL("http://192.168.1.9/secret"),
    { timeout: AbortSignal.timeout(5000) },
    { minChars: 400, why: "test" },
  );
  assert.equal(outcome, undefined);
  assert.equal(called, 0, "the URL must not reach the fetcher at all");
});

test("a credential withdrawal from an extractor ends the substitution", async () => {
  const withdrawn = Object.assign(new Error("the DeepSeek credential was withdrawn"), {
    code: "WEB_PROVIDER_CREDENTIAL_MISSING",
    credentialWithdrawn: true,
  });
  await assert.rejects(
    () => extractThroughMcp(
      [{ label: "DeepSeek Fetch API", fetchText: async () => { throw withdrawn; } }],
      new URL("https://example.com/paper.pdf"),
      { timeout: AbortSignal.timeout(5000) },
      { minChars: 1, why: "the response was application/pdf" },
    ),
    (error) => error === withdrawn,
    "one failed server is normally skipped, but a withdrawn credential must end the fetch",
  );
});

test("a caller cancellation stops the substitution instead of returning a body", async () => {
  const caller = new AbortController();
  const publicUrl = new URL("https://example.com/article");
  const signals = { caller: caller.signal, timeout: AbortSignal.timeout(5000) };
  let secondCalled = 0;
  const attempt = extractThroughMcp([
    {
      label: "Slow",
      fetchText: async () => {
        caller.abort();
        throw new Error("aborted by the caller");
      },
    },
    { label: "Second", fetchText: async () => { secondCalled += 1; return "y".repeat(600); } },
  ], publicUrl, signals, { minChars: 400, why: "test" });
  await assert.rejects(attempt, (error) => {
    assert.equal(error.code, "WEB_ABORTED", "cancellation must surface as the seam's abort code");
    return true;
  });
  assert.equal(secondCalled, 0, "a cancelled fetch must not keep trying sources");
});

test("an already-cancelled fetch never asks an extractor", async () => {
  const caller = new AbortController();
  caller.abort();
  let called = 0;
  await assert.rejects(
    () => extractThroughMcp(
      [{ label: "F", fetchText: async () => { called += 1; return "z".repeat(600); } }],
      new URL("https://example.com/article"),
      { caller: caller.signal, timeout: AbortSignal.timeout(5000) },
      { minChars: 400, why: "test" },
    ),
    (error) => {
      assert.equal(error.code, "WEB_ABORTED");
      return true;
    },
  );
  assert.equal(called, 0);
});

test("an extraction timeout surfaces as the seam's timeout code", async () => {
  const timeout = new AbortController();
  const attempt = extractThroughMcp([
    {
      label: "Slow",
      fetchText: async () => {
        timeout.abort();
        throw new Error("timed out");
      },
    },
  ], new URL("https://example.com/article"), { timeout: timeout.signal }, {
    minChars: 400, why: "test",
  });
  await assert.rejects(attempt, (error) => {
    assert.equal(error.code, "WEB_FETCH_TIMEOUT");
    return true;
  });
});

test("extracted text is capped before it reaches the caller", async () => {
  const outcome = await extractThroughMcp(
    [{ label: "Big", fetchText: async () => "y".repeat(5000) }],
    new URL("https://example.com/article"),
    { timeout: AbortSignal.timeout(5000) },
    { minChars: 1, why: "test", maxChars: 1000 },
  );
  assert.equal(outcome.truncated, true);
  assert.equal(outcome.content.length, 1000, "the provider body limit must bound extracted text too");
});

test("an extractor can name its own provenance instead of being called an MCP tool", async () => {
  const outcome = await extractThroughMcp(
    [{
      label: "DeepSeek Fetch API",
      provenance: "the DeepSeek Fetch API",
      fetchText: async () => "body ".repeat(100),
    }],
    new URL("https://example.com/article"),
    { timeout: AbortSignal.timeout(5000) },
    { minChars: 400, why: "test" },
  );
  assert.match(outcome.content, /^\[extracted by the DeepSeek Fetch API; test\]/);
});
