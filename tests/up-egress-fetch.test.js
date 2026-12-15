// tests/egress-fetch.test.js — proxy tunnel semantics of the zero-dep shim.
// The native-fetch passthrough keeps every non-proxied deployment identical;
// these tests pin the proxy paths (absolute-form http, CONNECT https, NO_PROXY,
// abort, redirect:"error").
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { readFileSync } from "node:fs";
import { egressFetch } from "../lib/util/egress-fetch.js";

const TLS_KEY = readFileSync(new URL("./fixtures/tls/key.pem", import.meta.url));
const TLS_CERT = readFileSync(new URL("./fixtures/tls/cert.pem", import.meta.url));

const SAVED = [
  "HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy",
  "DSH_EGRESS_FORWARDER", "DSH_EGRESS_FORWARDER_PROXY", "DSH_EGRESS_FORWARDER_TIMEOUT_MS",
  "DSH_EGRESS_HOST_PROXY",
].reduce((acc, key) => {
  acc[key] = process.env[key];
  return acc;
}, {});

function setEnv(values) {
  for (const key of Object.keys(SAVED)) delete process.env[key];
  Object.assign(process.env, values);
}
function restoreEnv() {
  for (const key of Object.keys(SAVED)) delete process.env[key];
  for (const [key, value] of Object.entries(SAVED)) if (value !== undefined) process.env[key] = value;
}
function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

test("no proxy env -> native fetch passthrough", async () => {
  const server = http.createServer((req, res) => res.end("direct"));
  const port = await listen(server);
  setEnv({});
  assert.equal(process.env.HTTP_PROXY, undefined, "the case is only meaningful with the proxy env cleared");
  assert.equal(process.env.HTTPS_PROXY, undefined);
  try {
    const res = await egressFetch(`http://127.0.0.1:${port}/x`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "direct");
  } finally {
    server.close();
    restoreEnv();
  }
});

test("HTTP_PROXY routes an http target through the proxy (absolute-form)", async () => {
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push(req.url);
    res.end("via-proxy");
  });
  const proxyPort = await listen(proxy);
  setEnv({ HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "" });
  try {
    const res = await egressFetch("http://example.test/hello?q=1");
    assert.equal(await res.text(), "via-proxy");
    assert.deepEqual(seen, ["http://example.test/hello?q=1"]);
  } finally {
    proxy.close();
    restoreEnv();
  }
});

test("POST body and content-length reach the proxy", async () => {
  let captured = "";
  const proxy = http.createServer((req, res) => {
    req.on("data", (chunk) => { captured += chunk; });
    req.on("end", () => res.end("ok:" + String(req.headers["content-length"] ?? "?")));
  });
  const proxyPort = await listen(proxy);
  setEnv({ HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "" });
  try {
    const res = await egressFetch("http://example.test/post", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ a: 1 }),
    });
    assert.equal(captured, '{"a":1}');
    assert.equal(await res.text(), "ok:7");
  } finally {
    proxy.close();
    restoreEnv();
  }
});

test("DSH_EGRESS_HOST_PROXY routes only the listed hosts through the proxy", async () => {
  // Some destinations are blocked direct while everything else is faster direct,
  // so the operator can name hosts that need the proxy. `github.com` must not
  // match `raw.githubusercontent.com` style entries by accident.
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push(req.url);
    res.end("via-host-proxy");
  });
  const proxyPort = await listen(proxy);
  const direct = http.createServer((req, res) => res.end("direct"));
  const directPort = await listen(direct);
  setEnv({ DSH_EGRESS_HOST_PROXY: `127.0.0.1=http://127.0.0.1:${proxyPort}` });
  try {
    const proxied = await egressFetch(`http://127.0.0.1:${directPort}/x`);
    assert.equal(await proxied.text(), "via-host-proxy", "a listed host goes through the named proxy");
    assert.equal(seen.length, 1);
    setEnv({ DSH_EGRESS_HOST_PROXY: `example.invalid=http://127.0.0.1:${proxyPort}` });
    const straight = await egressFetch(`http://127.0.0.1:${directPort}/y`);
    assert.equal(await straight.text(), "direct", "an unlisted host keeps the direct path");
  } finally {
    proxy.close();
    direct.close();
  }
});

test("the host-proxy map matches subdomains but NO_PROXY still wins", async () => {
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push(req.headers.host);
    res.end("proxied");
  });
  const proxyPort = await listen(proxy);
  setEnv({ DSH_EGRESS_HOST_PROXY: `example.test=http://127.0.0.1:${proxyPort}` });
  try {
    // `raw.example.test` matches the suffix entry.
    const res = await egressFetch("http://raw.example.test/x");
    assert.equal(await res.text(), "proxied");
    assert.deepEqual(seen, ["raw.example.test"]);
    setEnv({
      DSH_EGRESS_HOST_PROXY: `example.test=http://127.0.0.1:${proxyPort}`,
      NO_PROXY: "raw.example.test",
    });
    // NO_PROXY is the stronger statement: it keeps the host off every proxy path.
    const direct = http.createServer((req, res) => res.end("direct"));
    const directPort = await listen(direct);
    const via = await egressFetch(`http://127.0.0.1:${directPort}/z`);
    assert.equal(await via.text(), "direct");
    direct.close();
  } finally {
    proxy.close();
  }
});

test("NO_PROXY host bypasses the proxy entirely", async () => {
  const hits = [];
  const proxy = http.createServer((req, res) => {
    hits.push(req.url);
    res.end("proxy");
  });
  const proxyPort = await listen(proxy);
  const server = http.createServer((req, res) => res.end("direct"));
  const port = await listen(server);
  setEnv({ HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "127.0.0.1" });
  try {
    const res = await egressFetch(`http://127.0.0.1:${port}/y`);
    assert.equal(await res.text(), "direct");
    assert.equal(hits.length, 0);
  } finally {
    proxy.close();
    server.close();
    restoreEnv();
  }
});

test("https target tunnels via CONNECT; proxy rejection surfaces as TypeError", async () => {
  const proxy = http.createServer((req, res) => {
    res.writeHead(403);
    res.end();
  });
  proxy.on("connect", (req, socket) => {
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  const proxyPort = await listen(proxy);
  setEnv({ HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "" });
  try {
    await assert.rejects(
      egressFetch("https://blocked.test/x"),
      (err) => err instanceof TypeError && /proxy CONNECT rejected with 403/.test(err.message),
    );
  } finally {
    proxy.close();
    restoreEnv();
  }
});

test("an invalid DSH_EGRESS_FORWARDER falls back to the proxy", async () => {
  const proxy = http.createServer((req, res) => res.end("proxied"));
  const proxyPort = await listen(proxy);
  setEnv({
    DSH_EGRESS_FORWARDER: "not a url",
    HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
    NO_PROXY: "",
  });
  try {
    const res = await egressFetch("http://example.test/x");
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "proxied");
  } finally {
    proxy.close();
    restoreEnv();
  }
});

test("an invalid request header rejects instead of crashing the process", { timeout: 5000 }, async () => {
  const proxy = http.createServer();
  const sockets = new Set();
  proxy.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  proxy.on("connect", (req, socket) => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  });
  const proxyPort = await listen(proxy);
  setEnv({ HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "" });
  const uncaught = [];
  const onUncaught = (error) => uncaught.push(error);
  process.on("uncaughtException", onUncaught);
  try {
    const pending = egressFetch("https://example.test/x", { headers: { "x-bad": "a\r\nb" } });
    const deadline = new Promise((_, reject) => setTimeout(() => reject(new Error("did not reject")), 1000));
    await assert.rejects(Promise.race([pending, deadline]), (error) => error instanceof TypeError);
    assert.deepEqual(uncaught, [], "an invalid header must not escape as an uncaught exception");
  } finally {
    process.removeListener("uncaughtException", onUncaught);
    for (const socket of sockets) socket.destroy();
    proxy.close();
    restoreEnv();
  }
});

test("a stalled CONNECT body is aborted after the headers arrive", { timeout: 5000 }, async () => {
  const tls = https.createServer({ key: TLS_KEY, cert: TLS_CERT }, (req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("chunk");
    // Deliberately never end(): the origin holds the body open.
  });
  const tlsPort = await listen(tls);
  const proxy = http.createServer();
  const sockets = new Set();
  proxy.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  proxy.on("connect", (req, socket) => {
    const upstream = net.connect(tlsPort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    sockets.add(upstream);
    upstream.on("close", () => sockets.delete(upstream));
    upstream.on("error", () => socket.destroy());
  });
  const proxyPort = await listen(proxy);
  setEnv({ HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "" });
  const previousTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    const controller = new AbortController();
    const res = await egressFetch("https://example.test/x", { signal: controller.signal });
    assert.equal(res.status, 200);
    controller.abort();
    const startedAt = Date.now();
    await assert.rejects(res.text(), (error) => error?.name === "AbortError" || /aborted/i.test(String(error?.message)));
    assert.ok(Date.now() - startedAt < 1000, "the body must reject promptly after abort");
  } finally {
    if (previousTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls;
    for (const socket of sockets) socket.destroy();
    tls.closeAllConnections?.();
    proxy.closeAllConnections?.();
    proxy.close();
    tls.close();
    restoreEnv();
  }
});

test("already-aborted signal rejects with AbortError before any dial", async () => {
  setEnv({ HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: "" });
  try {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      egressFetch("http://example.test/", { signal: controller.signal }),
      (err) => err?.name === "AbortError",
    );
  } finally {
    restoreEnv();
  }
});

test("forwarder: relays through sidecar, spec carries method/headers/body/proxy", async () => {
  const received = [];
  const sidecar = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      received.push({
        url: req.url,
        specHeader: req.headers["x-sidecar-spec"],
        body: Buffer.concat(chunks).toString(),
      });
      res.writeHead(200, { "content-type": "text/plain", "x-upstream": "yes" });
      res.end("hello-from-sidecar");
    });
  });
  const port = await listen(sidecar);
  setEnv({
    DSH_EGRESS_FORWARDER: `http://127.0.0.1:${port}/fwd`,
    DSH_EGRESS_FORWARDER_PROXY: "http://172.30.66.1:1091",
    NO_PROXY: "",
  });
  try {
    const res = await egressFetch("https://mcp.exa.ai/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"jsonrpc":"2.0"}',
      redirect: "error",
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-upstream"), "yes");
    assert.equal(await res.text(), "hello-from-sidecar");
    assert.equal(received.length, 1);
    assert.equal(received[0].url, "/fwd");
    const spec = JSON.parse(Buffer.from(received[0].specHeader, "base64").toString());
    assert.equal(spec.url, "https://mcp.exa.ai/mcp");
    assert.equal(spec.method, "POST");
    assert.equal(spec.proxy, "http://172.30.66.1:1091");
    assert.equal(spec.redirect, "error");
    assert.equal(spec.headers["content-type"], "application/json");
    assert.equal(received[0].body, '{"jsonrpc":"2.0"}');
  } finally {
    sidecar.close();
    restoreEnv();
  }
});

test("forwarder: 502 + x-sidecar-error becomes a fetch-style TypeError", async () => {
  const sidecar = http.createServer((req, res) => {
    req.resume();
    res.writeHead(502, { "content-type": "application/json", "x-sidecar-error": "dial" });
    res.end(JSON.stringify({ error: "fetch failed" }));
  });
  const port = await listen(sidecar);
  setEnv({ DSH_EGRESS_FORWARDER: `http://127.0.0.1:${port}/fwd`, NO_PROXY: "" });
  try {
    await assert.rejects(
      egressFetch("https://mcp.exa.ai/mcp", { method: "POST", body: "{}" }),
      (err) => err instanceof TypeError && /forwarder dial/.test(err.message),
    );
  } finally {
    sidecar.close();
    restoreEnv();
  }
});

test("forwarder: NO_PROXY target bypasses the sidecar entirely", async () => {
  let sidecarHits = 0;
  const sidecar = http.createServer((req, res) => {
    sidecarHits += 1;
    req.resume();
    res.writeHead(200);
    res.end("sidecar");
  });
  const sidecarPort = await listen(sidecar);
  const direct = http.createServer((req, res) => res.end("direct"));
  const directPort = await listen(direct);
  setEnv({
    DSH_EGRESS_FORWARDER: `http://127.0.0.1:${sidecarPort}/fwd`,
    NO_PROXY: "127.0.0.1",
  });
  try {
    const res = await egressFetch(`http://127.0.0.1:${directPort}/x`);
    assert.equal(await res.text(), "direct");
    assert.equal(sidecarHits, 0);
  } finally {
    sidecar.close();
    direct.close();
    restoreEnv();
  }
});

test("forwarder: bypasses a hijacked global fetch (dispatcher regression)", async () => {
  const sidecar = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200);
    res.end("direct-ok");
  });
  const port = await listen(sidecar);
  setEnv({ DSH_EGRESS_FORWARDER: `http://127.0.0.1:${port}/fwd`, NO_PROXY: "" });
  const hijacked = globalThis.fetch;
  globalThis.fetch = () => { throw new TypeError("fetch was hijacked by a global dispatcher"); };
  try {
    const res = await egressFetch("https://mcp.exa.ai/mcp", { method: "POST", body: "{}" });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "direct-ok");
  } finally {
    globalThis.fetch = hijacked;
    sidecar.close();
    restoreEnv();
  }
});

test("forwarder: stalled sidecar yields a clear timeout, not a backend-budget hang", async () => {
  const sidecar = http.createServer(() => { /* accepts, never responds */ });
  const port = await listen(sidecar);
  setEnv({
    DSH_EGRESS_FORWARDER: `http://127.0.0.1:${port}/fwd`,
    DSH_EGRESS_FORWARDER_TIMEOUT_MS: "300",
    NO_PROXY: "",
  });
  const started = Date.now();
  try {
    await assert.rejects(
      egressFetch("https://mcp.exa.ai/mcp", { method: "POST", body: "{}" }),
      (err) => err instanceof TypeError && /forwarder did not respond within 300ms/.test(err.message),
    );
    assert.ok(Date.now() - started < 2000, "must not wait for any outer 30s budget");
  } finally {
    sidecar.close();
    restoreEnv();
  }
});

test("forwarder: caller abort still wins over the forwarder timeout", async () => {
  const sidecar = http.createServer(() => { /* accepts, never responds */ });
  const port = await listen(sidecar);
  setEnv({
    DSH_EGRESS_FORWARDER: `http://127.0.0.1:${port}/fwd`,
    DSH_EGRESS_FORWARDER_TIMEOUT_MS: "5000",
    NO_PROXY: "",
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 50);
  try {
    await assert.rejects(
      egressFetch("https://mcp.exa.ai/mcp", { method: "POST", body: "{}", signal: controller.signal }),
      (err) => err?.name === "AbortError",
    );
  } finally {
    clearTimeout(timer);
    sidecar.close();
    restoreEnv();
  }
});

test("redirect:error rejects on 3xx with location", async () => {
  const proxy = http.createServer((req, res) => {
    res.writeHead(301, { location: "http://example.test/moved" });
    res.end();
  });
  const proxyPort = await listen(proxy);
  setEnv({ HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "" });
  try {
    await assert.rejects(
      egressFetch("http://example.test/old", { redirect: "error" }),
      (err) => err instanceof TypeError && /redirect mode is set to error/.test(err.message),
    );
  } finally {
    proxy.close();
    restoreEnv();
  }
});

test("a cross-origin redirect drops credential headers from the tunneled follow", async () => {
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    if (req.url === "http://origin.test/start") {
      res.writeHead(302, { location: "http://other.test/final" });
      res.end();
      return;
    }
    req.resume();
    res.end("done");
  });
  const proxyPort = await listen(proxy);
  setEnv({ HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "" });
  try {
    const res = await egressFetch("http://origin.test/start", {
      headers: {
        authorization: "Bearer secret-token",
        cookie: "sid=abc",
        "x-api-key": "key-123",
        "api-key": "key-456",
        "x-goog-api-key": "key-789",
        "x-auth-token": "token-000",
        "x-custom": "keep-me",
      },
    });
    assert.equal(await res.text(), "done");
    assert.equal(seen.length, 2);
    for (const name of ["authorization", "cookie", "x-api-key", "api-key", "x-goog-api-key", "x-auth-token"]) {
      assert.equal(seen[1].headers[name], undefined, `${name} must not cross an origin boundary`);
    }
    assert.equal(seen[1].headers["x-custom"], "keep-me", "non-credential headers are preserved");
    assert.equal(seen[1].headers.host, "other.test", "Host names the new target");
  } finally {
    proxy.close();
    restoreEnv();
  }
});

test("a same-origin redirect keeps credential headers", async () => {
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    if (req.url === "http://origin.test/start") {
      res.writeHead(302, { location: "http://origin.test/final" });
      res.end();
      return;
    }
    req.resume();
    res.end("done");
  });
  const proxyPort = await listen(proxy);
  setEnv({ HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "" });
  try {
    const res = await egressFetch("http://origin.test/start", {
      headers: { authorization: "Bearer secret-token", "x-api-key": "key-123" },
    });
    assert.equal(await res.text(), "done");
    assert.equal(seen.length, 2);
    assert.equal(seen[1].headers.authorization, "Bearer secret-token");
    assert.equal(seen[1].headers["x-api-key"], "key-123");
  } finally {
    proxy.close();
    restoreEnv();
  }
});

async function recordingProxy(firstResponse) {
  const seen = [];
  const proxy = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      seen.push({
        url: req.url, method: req.method, headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (seen.length === 1) {
        res.writeHead(firstResponse.status, { location: firstResponse.location });
        res.end();
        return;
      }
      res.end("ok");
    });
  });
  return { proxy, seen, port: await listen(proxy) };
}

test("a cross-origin 302 POST becomes GET without body headers or credentials", async () => {
  const { proxy, seen, port } = await recordingProxy({ status: 302, location: "http://other.test/next" });
  setEnv({ HTTP_PROXY: `http://127.0.0.1:${port}`, NO_PROXY: "" });
  try {
    const res = await egressFetch("http://origin.test/post", {
      method: "POST",
      headers: { authorization: "Bearer x", "content-type": "application/json", "x-custom": "1" },
      body: '{"a":1}',
    });
    assert.equal(await res.text(), "ok");
    assert.equal(seen.length, 2);
    assert.equal(seen[1].method, "GET");
    assert.equal(seen[1].body, "");
    assert.equal(seen[1].headers["content-type"], undefined);
    assert.equal(seen[1].headers["content-length"], undefined);
    assert.equal(seen[1].headers.authorization, undefined);
    assert.equal(seen[1].headers["x-custom"], "1");
  } finally {
    proxy.close();
    restoreEnv();
  }
});

test("a cross-origin 307 keeps the body but still drops credentials", async () => {
  const { proxy, seen, port } = await recordingProxy({ status: 307, location: "http://other.test/next" });
  setEnv({ HTTP_PROXY: `http://127.0.0.1:${port}`, NO_PROXY: "" });
  try {
    const res = await egressFetch("http://origin.test/post", {
      method: "POST",
      headers: { authorization: "Bearer x", "content-type": "application/json" },
      body: '{"a":1}',
    });
    assert.equal(await res.text(), "ok");
    assert.equal(seen.length, 2);
    assert.equal(seen[1].method, "POST");
    assert.equal(seen[1].body, '{"a":1}');
    assert.equal(seen[1].headers["content-type"], "application/json");
    assert.equal(seen[1].headers.authorization, undefined);
  } finally {
    proxy.close();
    restoreEnv();
  }
});

test("an invalid raw proxy status becomes 502 instead of crashing", async () => {
  const proxy = http.createServer((req, res) => {
    req.resume();
    res.writeHead(600);
    res.end("bad status");
  });
  const proxyPort = await listen(proxy);
  setEnv({ HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: "" });
  try {
    const res = await egressFetch("http://example.test/x");
    assert.equal(res.status, 502);
  } finally {
    proxy.close();
    restoreEnv();
  }
});
