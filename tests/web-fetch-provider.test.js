// tests/web-fetch-provider.test.js — the plugin's ctx.web fetch provider.
//
// The provider follows the official WebFetchProvider contract: cheap local
// `available()`, same-origin redirects only, html/text decoding, size and
// char caps, and a non-2xx response as a result rather than a throw.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  EGRESS_FETCH_PROVIDER_ID, createEgressFetchProvider, validateFetchUrl, isSameOrigin, classifyContentType,
  unsupportedContentHint, visibleTextLength,
} from "../lib/web-fetch.js";

const ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "DSH_EGRESS_FORWARDER"];
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
let server;

function restoreEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(saved)) if (value !== undefined) process.env[key] = value;
}

async function start(handler) {
  server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  // The egress transport honours proxy env; a local server must bypass it.
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.NO_PROXY = "127.0.0.1,localhost,::1";
  process.env.no_proxy = process.env.NO_PROXY;
  return port;
}

afterEach(async () => {
  if (server !== undefined) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    server = undefined;
  }
  restoreEnv();
});

const provider = () => createEgressFetchProvider({ timeoutMs: 2000 });

test("the provider conforms to the WebFetchProvider picker contract", () => {
  const p = provider();
  assert.equal(p.id, EGRESS_FETCH_PROVIDER_ID);
  assert.equal(typeof p.title, "string");
  assert.ok(p.title.includes("dsh-websearch"), "the title must name the plugin");
  assert.equal(typeof p.description.en, "string");
  assert.equal(typeof p.description.zh, "string");
  assert.equal(p.available(), true, "anonymous fetch is always locally usable");
  assert.equal(typeof p.fetch, "function");
});

test("URL validation and content classification match the official policy", () => {
  assert.equal(validateFetchUrl("https://example.com/a").hostname, "example.com");
  assert.throws(() => validateFetchUrl("ftp://example.com"), /unsupported URL scheme/);
  assert.throws(() => validateFetchUrl("https://user:pass@example.com"), /credentials in URLs/);
  assert.throws(() => validateFetchUrl("https://example.com/" + "a".repeat(2100)), /invalid URL/);
  assert.throws(() => validateFetchUrl("http://169.254.169.254/latest/meta-data"), /link-local destination/);
  assert.throws(() => validateFetchUrl("http://[::ffff:169.254.169.254]/latest/meta-data"), /link-local destination/);
  assert.throws(() => validateFetchUrl("http://metadata.google.internal./computeMetadata"), /link-local destination/);
  assert.equal(classifyContentType("text/html; charset=utf-8"), "html");
  assert.equal(classifyContentType("application/json"), "text");
  assert.equal(classifyContentType("application/pdf"), undefined);
  const a = new URL("https://example.com/a");
  assert.equal(isSameOrigin(a, new URL("https://example.com/b")), true);
  assert.equal(isSameOrigin(a, new URL("https://other.example/b")), false);
});

test("a 200 html response is decoded and reported", async () => {
  const port = await start((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<p>hello</p>");
  });
  const out = await provider().fetch({ url: `http://127.0.0.1:${port}/ok` }, new AbortController().signal);
  assert.equal(out.statusCode, 200);
  assert.equal(out.url, `http://127.0.0.1:${port}/ok`);
  assert.deepEqual(out.body, { kind: "html", content: "<p>hello</p>" });
  assert.equal(out.truncated, false);
});

test("a non-2xx response is a result, not a throw", async () => {
  const port = await start((req, res) => {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("missing");
  });
  const out = await provider().fetch({ url: `http://127.0.0.1:${port}/missing` }, new AbortController().signal);
  assert.equal(out.statusCode, 404);
  assert.equal(out.body.content, "missing");
});

test("a same-origin redirect is followed and the final URL reported", async () => {
  const port = await start((req, res) => {
    if (req.url === "/go") {
      res.writeHead(302, { location: "/ok" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("final");
  });
  const out = await provider().fetch({ url: `http://127.0.0.1:${port}/go` }, new AbortController().signal);
  assert.equal(out.statusCode, 200);
  assert.equal(out.body.content, "final");
  assert.equal(out.url, `http://127.0.0.1:${port}/ok`);
});

test("a cross-origin redirect is refused", async () => {
  const port = await start((req, res) => {
    res.writeHead(302, { location: "http://127.0.0.1:9/other" });
    res.end();
  });
  await assert.rejects(
    provider().fetch({ url: `http://127.0.0.1:${port}/go` }, new AbortController().signal),
    /cross-origin redirect/,
  );
});

test("an unsupported content type is refused before reading", async () => {
  const port = await start((req, res) => {
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("%PDF-1.4");
  });
  await assert.rejects(
    provider().fetch({ url: `http://127.0.0.1:${port}/doc.pdf` }, new AbortController().signal),
    /unsupported content type/,
  );
});

test("the character cap truncates the decoded body", async () => {
  const port = await start((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("x".repeat(200));
  });
  const out = createEgressFetchProvider({ maxBodyChars: 20 }).fetch(
    { url: `http://127.0.0.1:${port}/long` }, new AbortController().signal,
  );
  const result = await out;
  assert.equal(result.body.content.length, 20);
  assert.equal(result.truncated, true);
});

test("a caller abort and a provider timeout use the seam's codes", async () => {
  const port = await start(() => { /* never answer */ });
  const controller = new AbortController();
  const pending = createEgressFetchProvider({ timeoutMs: 5000 }).fetch(
    { url: `http://127.0.0.1:${port}/slow` }, controller.signal,
  );
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending, /web fetch aborted/);

  await assert.rejects(
    createEgressFetchProvider({ timeoutMs: 60 }).fetch(
      { url: `http://127.0.0.1:${port}/slow` }, new AbortController().signal,
    ),
    /web fetch timed out/,
  );
});

// A bare MIME string left the caller with no next step: "unsupported content
// type application/pdf" says what failed, not what to do. The message now names
// the format and the alternative the caller can act on.
test("an unsupported content type names the format and the next step", () => {
  for (const [header, expect] of [
    ["application/pdf; qs=0.001", /HTML version/],
    ["application/pdf", /HTML version/],
    ["image/png", /returns text only/],
    ["application/octet-stream", /download, not a document/],
    ["application/vnd.ms-excel", /binary or unknown format/],
  ]) {
    const hint = unsupportedContentHint(header);
    assert.match(hint, expect, header);
    assert.doesNotMatch(hint, /qs=|charset=/, "the media-type parameters are stripped before the hint");
  }
});

// --- reader fallback (PDF and other undecodable formats) ---------------------
//
// web_fetch cannot decode PDFs. With `readerFallback` enabled it asks a reader
// service for plain text instead of failing; the text is labelled as extracted
// so the model does not treat it as the page itself. One server serves both
// sides: /doc is the PDF, /reader/<encoded target> is the extraction.
const readerHandler = (extracted) => (req, res) => {
  if (req.url.startsWith("/reader/")) {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(extracted);
    return;
  }
  res.writeHead(200, { "content-type": "application/pdf" });
  res.end("%PDF-1.4 binary");
};

test("reader fallback extracts text for a PDF and labels it", async () => {
  const port = await start(readerHandler("Extracted page text about releases."));
  const provider = createEgressFetchProvider({
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  const out = await provider.fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(5000));
  assert.equal(out.body.kind, "text");
  assert.match(out.body.content, /\[extracted by reader from application\/pdf/);
  assert.match(out.body.content, /Extracted page text/);
});

test("reader text obeys maxResponseBytes and reports truncation", async () => {
  const port = await start(readerHandler("A".repeat(5000)));
  const provider = createEgressFetchProvider({
    maxResponseBytes: 1000,
    maxBodyChars: 100_000,
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  const out = await provider.fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(5000));
  assert.equal(out.truncated, true, "a byte-capped reader body is truncated even below the char cap");
  const count = (out.body.content.match(/A/g) ?? []).length;
  assert.equal(count, 1000, `reader body must be capped at maxResponseBytes, saw ${count}`);
});

test("reader fallback is off by default and off when the setting is false", async () => {
  const port = await start(readerHandler("should not be fetched"));
  const plain = createEgressFetchProvider();
  await assert.rejects(plain.fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(5000)), /unsupported content type/);
  const disabled = createEgressFetchProvider({
    resolveReader: () => ({ enabled: false, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  await assert.rejects(disabled.fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(5000)), /unsupported content type/);
});

test("a cancelled fetch surfaces as cancellation while the reader is stalled", async () => {
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) return; // never answer
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("%PDF-1.4 binary");
  });
  const caller = new AbortController();
  const provider = createEgressFetchProvider({
    timeoutMs: 5000,
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  const pending = provider.fetch({ url: `http://127.0.0.1:${port}/doc` }, caller.signal);
  setTimeout(() => caller.abort(), 40);
  await assert.rejects(pending, (error) => {
    assert.equal(error.code, "WEB_ABORTED", "a cancelled fetch must not be reported as unsupported content");
    return true;
  });
});

test("a failing reader keeps the original error and names the fallback", async () => {
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("service unavailable");
      return;
    }
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("%PDF-1.4");
  });
  const provider = createEgressFetchProvider({
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  await assert.rejects(
    provider.fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(5000)),
    /unsupported content type[\s\S]*reader fallback also failed/,
  );
});

test("an invalid reader base URL is rejected instead of silently skipped", async () => {
  const port = await start(readerHandler("nope"));
  const provider = createEgressFetchProvider({
    resolveReader: () => ({ enabled: true, baseURL: "http://reader.example" }),
  });
  await assert.rejects(
    provider.fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(5000)),
    /reader base URL is invalid/,
  );
});

test("a private target is not handed to a public reader", async () => {
  const port = await start((req, res) => {
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("%PDF-1.4 binary");
  });
  const provider = createEgressFetchProvider({
    resolveReader: () => ({ enabled: true, baseURL: "https://r.jina.ai" }),
  });
  await assert.rejects(
    provider.fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(2000)),
    /not sent to a public reader/,
  );
});

test("a reader redirect is not followed to another destination", async () => {
  let reached = 0;
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) {
      res.writeHead(302, { location: "/reader-target" });
      res.end();
      return;
    }
    if (req.url === "/reader-target") {
      reached += 1;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("INTERNAL-TOKEN-PAGE");
      return;
    }
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("%PDF-1.4 binary");
  });
  const provider = createEgressFetchProvider({
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  await assert.rejects(
    provider.fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(2000)),
    /reader redirect/,
  );
  assert.equal(reached, 0, "the redirect target must never be fetched");
});

test("a malformed redirect Location is a provider error, not a raw TypeError", async () => {
  const port = await start((req, res) => {
    res.writeHead(302, { location: "http://[bad" });
    res.end();
  });
  await assert.rejects(
    provider().fetch({ url: `http://127.0.0.1:${port}/go` }, AbortSignal.timeout(2000)),
    (error) => {
      assert.equal(error.code, "WEB_PROVIDER_ERROR");
      assert.match(error.message, /invalid Location/i);
      return true;
    },
  );
});

test("a reader-extracted PDF is capped to maxBodyChars including the label", async () => {
  const limit = 300;
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("x".repeat(limit));
      return;
    }
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("%PDF-1.4 binary");
  });
  const out = await createEgressFetchProvider({
    maxBodyChars: limit,
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  }).fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(5000));
  assert.equal(out.body.kind, "text");
  assert.match(out.body.content, /^\[extracted by reader from application\/pdf/);
  assert.ok(out.body.content.length <= limit,
    `content is ${out.body.content.length} characters, above the ${limit}-character cap`);
  assert.equal(out.truncated, true);
});

test("a reader-extracted shell is capped to maxBodyChars including the label", async () => {
  const limit = 500;
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("s".repeat(limit));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(shellHtml);
  });
  const out = await createEgressFetchProvider({
    maxBodyChars: limit,
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  }).fetch({ url: `http://127.0.0.1:${port}/app` }, AbortSignal.timeout(5000));
  assert.equal(out.body.kind, "text");
  assert.ok(out.body.content.length <= limit,
    `content is ${out.body.content.length} characters, above the ${limit}-character cap`);
  assert.equal(out.truncated, true);
});

test("a reader answer under the cap keeps its full text and reports no truncation", async () => {
  const limit = 1000;
  const text = "k".repeat(450);
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(text);
      return;
    }
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("%PDF-1.4 binary");
  });
  const out = await createEgressFetchProvider({
    maxBodyChars: limit,
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  }).fetch({ url: `http://127.0.0.1:${port}/doc` }, AbortSignal.timeout(5000));
  assert.equal(out.truncated, false);
  assert.ok(out.body.content.endsWith(text), "a body under the cap must not lose its tail");
});

// --- JavaScript-rendered pages -------------------------------------------------
//
// A page rendered by JavaScript decodes as HTML and carries almost no text
// (excalidraw.com: 6.9 KB of markup, 79 characters of text). With the reader
// enabled the provider asks for the rendered text instead of returning a shell.
const shellHtml = `<!doctype html><html><head><title>App</title><script src="/app.js"></script></head><body><div id="root"></div><script>window.__DATA__={}</script></body></html>`;
const richHtml = `<!doctype html><html><body><h1>Release notes</h1><p>${"The plugin now reads PDFs through an optional reader fallback. ".repeat(12)}</p></body></html>`;

test("a JavaScript shell is replaced by the reader's rendered text", async () => {
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("Title: App\n\nMarkdown Content:\n" + "Rendered documentation text that the shell did not contain. ".repeat(20));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(shellHtml);
  });
  const provider = createEgressFetchProvider({
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  const out = await provider.fetch({ url: `http://127.0.0.1:${port}/app` }, AbortSignal.timeout(5000));
  assert.equal(out.body.kind, "text", "the shell is replaced, not returned as html");
  assert.match(out.body.content, /renders with JavaScript/);
  assert.match(out.body.content, /Rendered documentation text/);
});

test("a page that already carries text is not sent to the reader", async () => {
  let readerHits = 0;
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) { readerHits += 1; res.writeHead(200); res.end("x"); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(richHtml);
  });
  const provider = createEgressFetchProvider({
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  const out = await provider.fetch({ url: `http://127.0.0.1:${port}/docs` }, AbortSignal.timeout(5000));
  assert.equal(out.body.kind, "html");
  assert.equal(readerHits, 0, "a text-rich page must not cost a second request");
});

test("a reader that answers too little leaves the shell in place", async () => {
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) { res.writeHead(200, { "content-type": "text/plain" }); res.end("short"); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(shellHtml);
  });
  const provider = createEgressFetchProvider({
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  const out = await provider.fetch({ url: `http://127.0.0.1:${port}/app` }, AbortSignal.timeout(5000));
  assert.equal(out.body.kind, "html", "a thin reader answer is not an improvement");
});

test("a short page with little markup is not treated as a shell", async () => {
  // 300 visible characters in a 900-byte document: short, but server-rendered.
  const shortHtml = `<!doctype html><html><body><p>${"Short but real content. ".repeat(13)}</p></body></html>`;
  let readerHits = 0;
  const port = await start((req, res) => {
    if (req.url.startsWith("/reader/")) { readerHits += 1; res.writeHead(200); res.end("x".repeat(900)); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(shortHtml);
  });
  const provider = createEgressFetchProvider({
    resolveReader: () => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/reader` }),
  });
  const out = await provider.fetch({ url: `http://127.0.0.1:${port}/short` }, AbortSignal.timeout(5000));
  assert.equal(out.body.kind, "html", "a low text count alone must not trigger the fallback");
  assert.equal(readerHits, 0);
});

test("visible text ignores scripts and styles", () => {
  assert.equal(visibleTextLength("<div></div><script>var x = 1</script>"), 0);
  assert.ok(visibleTextLength("<p>hello world</p><style>p{}</style>") >= 10);
});
