/**
 * Negative/positive self-test for the offline network guard.
 *
 * Run through `npm run test:offline:guard` (which injects the guard through
 * NODE_OPTIONS so the child-process inheritance check is meaningful). Proves
 * that external hosts are refused before any socket or resolver is touched,
 * while loopback HTTP, loopback TCP, DNS for localhost, Unix sockets, and the
 * DSH_OFFLINE_GUARD=0 escape hatch behave as documented.
 *
 * @module scripts/offline-guard-selftest
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import dns from "node:dns";
import { lookup as dnsLookupPromise } from "node:dns/promises";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";

const STATE_KEY = Symbol.for("dsh.offline-network-guard");
const ERROR_CODE = "ERR_OFFLINE_NETWORK_BLOCKED";

const results = [];
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    results.push({ name, ok: false, error: detail });
    failures.push({ name, error: detail });
  }
}

function isBlocked(error) {
  return error instanceof Error && error.code === ERROR_CODE;
}

function listen(server, options) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    if (options === undefined) server.listen(0, "127.0.0.1", () => resolve(server.address()));
    else server.listen(options, () => resolve(server.address()));
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function runChild(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

const state = globalThis[STATE_KEY];
const tempRoot = mkdtempSync(join(tmpdir(), "dsh-offline-guard-selftest-"));

const loopback = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("loopback-ok");
});
const loopbackAddress = await listen(loopback);
const loopbackBase = `http://127.0.0.1:${loopbackAddress.port}`;

const tcpServer = net.createServer((socket) => {
  socket.end("tcp-ok");
});
const tcpAddress = await listen(tcpServer);

const unixPath = join(tempRoot, "guard.sock");
const unixServer = net.createServer((socket) => {
  socket.end("unix-ok");
});
await listen(unixServer, unixPath);

await check("guard is active in this process", () => {
  assert.ok(state, "guard state global is missing");
  assert.equal(state.active, true);
  assert.equal(state.code, ERROR_CODE);
});

await check("external fetch is rejected before connecting", async () => {
  let blocked;
  try {
    await fetch("https://example.com/offline-guard-probe", { signal: AbortSignal.timeout(1500) });
  } catch (error) {
    blocked = error;
  }
  assert.ok(isBlocked(blocked), `expected ${ERROR_CODE}, got ${String(blocked)}`);
});

await check("external net.connect is rejected synchronously", () => {
  assert.throws(() => net.connect(443, "example.com"), isBlocked, "port/host form was not blocked");
  assert.throws(() => net.connect({ host: "example.com", port: 443 }), isBlocked, "options form was not blocked");
});

await check("external tls.connect is rejected synchronously", () => {
  assert.throws(() => tls.connect({ host: "example.com", port: 443 }), isBlocked);
});

await check("external http.get / https.request are rejected synchronously", () => {
  assert.throws(() => http.get("http://example.com/offline-guard-probe"), isBlocked);
  assert.throws(() => https.request("https://example.com/offline-guard-probe"), isBlocked);
});

await check("external DNS lookup and resolution are rejected", async () => {
  const callbackError = await new Promise((resolve) => {
    dns.lookup("example.com", (error) => resolve(error));
  });
  assert.ok(isBlocked(callbackError), `dns.lookup callback error was ${String(callbackError)}`);
  let promiseError;
  try {
    await dnsLookupPromise("example.com");
  } catch (error) {
    promiseError = error;
  }
  assert.ok(isBlocked(promiseError), `dns.promises.lookup error was ${String(promiseError)}`);
  const resolver = new dns.promises.Resolver();
  let resolveError;
  try {
    await resolver.resolve4("example.com");
  } catch (error) {
    resolveError = error;
  }
  assert.ok(isBlocked(resolveError), `Resolver.resolve4 error was ${String(resolveError)}`);
});

await check("loopback HTTP fetch and http.get are allowed", async () => {
  const response = await fetch(`${loopbackBase}/probe`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "loopback-ok");
  const body = await new Promise((resolve, reject) => {
    const req = http.get(`${loopbackBase}/probe`, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve(text));
    });
    req.on("error", reject);
  });
  assert.equal(body, "loopback-ok");
});

await check("loopback net.connect and localhost DNS are allowed", async () => {
  const reply = await new Promise((resolve, reject) => {
    const socket = net.connect(tcpAddress.port, "127.0.0.1", () => {
      let text = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => { text += chunk; });
      socket.on("end", () => {
        socket.destroy();
        resolve(text);
      });
    });
    socket.on("error", reject);
  });
  assert.equal(reply, "tcp-ok");
  const addresses = await new Promise((resolve, reject) => {
    dns.lookup("localhost", { all: true }, (error, answer) => (error ? reject(error) : resolve(answer)));
  });
  assert.ok(addresses.length > 0, "dns.lookup('localhost') returned no addresses");
});

await check("Unix domain sockets are allowed", async () => {
  const reply = await new Promise((resolve, reject) => {
    const socket = net.connect(unixPath, () => {
      let text = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => { text += chunk; });
      socket.on("end", () => {
        socket.destroy();
        resolve(text);
      });
    });
    socket.on("error", reject);
  });
  assert.equal(reply, "unix-ok");
});

await check("NODE_OPTIONS propagates the guard to child processes", async () => {
  const nodeOptions = String(process.env.NODE_OPTIONS ?? "");
  assert.match(nodeOptions, /offline-network-guard/, "NODE_OPTIONS does not contain the guard preload");
  const script = `
    const state = globalThis[Symbol.for("dsh.offline-network-guard")];
    if (!state || state.active !== true) { console.error("child guard inactive"); process.exit(3); }
    try {
      await fetch("https://example.com/offline-guard-child");
      console.error("child fetch was not blocked");
      process.exit(4);
    } catch (error) {
      if (error && error.code === "${ERROR_CODE}") process.exit(0);
      console.error("unexpected child error: " + String(error));
      process.exit(5);
    }
  `;
  const child = await runChild(script, { ...process.env, DSH_OFFLINE_GUARD: "1", DSH_OFFLINE_GUARD_LOG: "" });
  assert.equal(child.code, 0, `child exited ${child.code} (signal ${child.signal}): ${child.stderr || child.stdout}`);
});

await check("DSH_OFFLINE_GUARD=0 disables the guard", async () => {
  const script = `
    const state = globalThis[Symbol.for("dsh.offline-network-guard")];
    if (!state || state.active !== false) { console.error("guard was not disabled"); process.exit(3); }
    const response = await fetch(${JSON.stringify(`${loopbackBase}/disabled`)});
    if (response.status !== 200) { console.error("loopback fetch failed: " + response.status); process.exit(4); }
    process.exit(0);
  `;
  const child = await runChild(script, { ...process.env, DSH_OFFLINE_GUARD: "0", DSH_OFFLINE_GUARD_LOG: "" });
  assert.equal(child.code, 0, `child exited ${child.code} (signal ${child.signal}): ${child.stderr || child.stdout}`);
});

await closeServer(loopback);
await closeServer(tcpServer);
await closeServer(unixServer);
rmSync(tempRoot, { recursive: true, force: true });

const ok = failures.length === 0;
console.log(JSON.stringify({ ok, checks: results }, null, 2));
process.exitCode = ok ? 0 : 1;
