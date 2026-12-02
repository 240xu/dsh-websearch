// tests/trust-fence.test.js — the request fence on the plugin's HTTP surface.
//
// The plugin's routes run before the host's own `/api` admission check (its
// registered prefix is longer, and webServer dispatch is longest-prefix-wins), so
// this fence is the only thing standing between a loopback caller and the settings
// route. Coverage before this file: 53% of lines, 33% of branches, 12% of functions.
//
// Run: node --test tests/trust-fence.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  rejectionFor, rejectionBody, structuralRejection, isLoopbackHost,
} from "../lib/trust.js";

/** A request with the given headers, defaulting to a plain loopback host. */
const req = (headers = {}) => ({ headers: { host: "127.0.0.1:3080", ...headers } });

test("a plain loopback request with no browser markers is allowed", () => {
  assert.equal(rejectionFor(req()), undefined);
  assert.equal(structuralRejection(req()), undefined);
  // A Host header must be a valid authority, so IPv6 travels bracketed; the bare
  // form is only meaningful for a bind address (see isLoopbackHost below).
  for (const host of ["127.0.0.1:3080", "localhost:3080", "[::1]:3080", "127.0.0.1", "[::1]"]) {
    assert.equal(structuralRejection({ headers: { host } }), undefined, host);
  }
});

test("a non-loopback Host is rejected: DNS rebinding must not reach the route", () => {
  for (const host of ["evil.example:3080", "10.0.0.5:3080", "127.0.0.1.evil.example", ""]) {
    assert.equal(structuralRejection({ headers: { host } }), 403, host);
  }
  assert.equal(structuralRejection({ headers: {} }), 403, "a missing Host header is rejected");
});

test("a cross-site fetch is rejected even from a loopback page", () => {
  assert.equal(structuralRejection(req({ "sec-fetch-site": "cross-site" })), 403);
  assert.equal(structuralRejection(req({ "sec-fetch-site": "same-origin" })), undefined);
  assert.equal(structuralRejection(req({ "sec-fetch-site": "none" })), undefined);
});

test("Origin must match the Host authority exactly", () => {
  assert.equal(structuralRejection(req({ origin: "http://127.0.0.1:3080" })), undefined);
  assert.equal(structuralRejection(req({ origin: "http://127.0.0.1:3080/ignored" })), undefined);
  for (const origin of [
    "http://127.0.0.1:9999",       // other port
    "https://127.0.0.1:3080",      // the web server speaks plain http on loopback
    "http://localhost:3080",       // a different loopback name is a different authority
    "http://evil.example:3080",    // other host
    "null",                        // opaque origin
  ]) {
    assert.equal(structuralRejection(req({ origin })), 403, origin);
  }
});

test("Referer follows the same authority rule", () => {
  assert.equal(structuralRejection(req({ referer: "http://127.0.0.1:3080/settings" })), undefined);
  assert.equal(structuralRejection(req({ referer: "http://127.0.0.1:9999/settings" })), 403);
  assert.equal(structuralRejection(req({ referer: "not a url" })), 403);
});

test("the desktop relay Referer is accepted only alone and only for dsh-app://app", () => {
  const relay = "dsh-app://app/index.html";
  assert.equal(structuralRejection(req({ referer: relay })), undefined, "the desktop relay is a legitimate Referer");
  // Desktop forwardWebRequest strips Origin and Sec-Fetch-Site before relaying; if
  // either is present the request did not come through that path.
  assert.equal(structuralRejection(req({ referer: relay, origin: "http://127.0.0.1:3080" })), 403);
  assert.equal(structuralRejection(req({ referer: relay, "sec-fetch-site": "same-origin" })), 403);
  for (const bad of ["dsh-app://evil/index.html", "dsh-app://app:1234/x", "https://app/x", "custom://app/x"]) {
    assert.equal(structuralRejection(req({ referer: bad })), 403, bad);
  }
});

test("a mounted connection service decides, and its rejection wins over the replica", () => {
  const rejecting = { admit: () => ({ rejection: 401 }) };
  assert.equal(rejectionFor(req(), rejecting), 401);
  const allowing = { admit: () => undefined };
  assert.equal(rejectionFor(req(), allowing), undefined);
  // When a connection service is mounted and admits, its decision is final: it is
  // the kernel's own fence *plus* the browser-auth cookie, so re-deriving a weaker
  // answer below it would only introduce disagreement between the app and us.
  assert.equal(rejectionFor(req({ origin: "http://evil.example:3080" }), allowing), undefined,
    "a mounted Host that admits is authoritative");
});

test("a throwing admission service yields no verdict instead of a 503", () => {
  // dsh 0.2.3 reads `connection.authentication` under the requesting fiber, so a
  // plugin that does not inject it gets "cannot get property
  // connection.authentication without inject" from inside admit(). Answering 503
  // turned that into a dead settings panel, health endpoint and history feed,
  // while the Host had already rejected untrusted and unauthenticated requests
  // before the handler ran. A fault is not a verdict: fall through and let the
  // Host's own gate stand. The structural replica must not take over either — it
  // requires a loopback Host and would reject a --trusted-host deployment.
  const broken = { admit: () => { throw new Error("auth backend down"); } };
  assert.equal(rejectionFor(req(), broken), undefined);
  // The public entry point is a trusted host, not loopback; a degrade must not
  // fall back to the loopback-only replica.
  assert.equal(rejectionFor(req({ host: "dsh.example.com" }), broken), undefined);
  assert.deepEqual(rejectionBody(503), { ok: false, error: "admission unavailable" });
  assert.deepEqual(rejectionBody(403), { ok: false, error: "untrusted request" });
});

test("hosts before dsh 0.1.7 speak requestRejection instead of admit", () => {
  const legacyRejecting = { requestRejection: () => 401 };
  assert.equal(rejectionFor(req(), legacyRejecting), 401);
  const legacyAllowing = { requestRejection: () => undefined };
  assert.equal(rejectionFor(req(), legacyAllowing), undefined);
  const legacyThrowing = { requestRejection: () => { throw new Error("boom"); } };
  assert.equal(rejectionFor(req(), legacyThrowing), undefined, "a legacy fault is also not a verdict");
});

test("a mounted admission service cannot fail open by returning an unexpected shape", () => {
  assert.equal(rejectionFor(req(), { admit: () => 401 }), 401, "a bare status is a rejection");
  assert.equal(rejectionFor(req(), { admit: () => false }), 503, "a boolean is a service fault, not an allow");
  assert.equal(rejectionFor(req(), { admit: () => ({}) }), undefined, "the Host admits with an object and no rejection");
  assert.equal(rejectionFor(req(), { admit: () => ({ peer: {} }) }), undefined, "{ peer } is the real allow shape");
  assert.equal(rejectionFor(req(), { admit: () => ({ rejection: "401" }) }), 503, "a non-numeric status is a fault");
  assert.equal(rejectionFor(req(), { admit: () => ({ rejection: 401 }) }), 401);
  assert.equal(rejectionFor(req(), { admit: () => undefined }), undefined, "undefined is the documented allow");
});

test("the rejection diagnostic gets fixed fields and cannot change the decision", () => {
  const seen = [];
  assert.equal(rejectionFor(req({ origin: "http://evil.example:3080" }), undefined, (d) => seen.push(d)), 403);
  assert.deepEqual(seen, [{ status: 403, source: "structural", reason: "origin-mismatch" }]);
  const decided = [];
  assert.equal(rejectionFor(req(), { admit: () => ({ rejection: 401 }) }, (d) => { decided.push(d); throw new Error("logger"); }), 401,
    "a throwing logger cannot turn a rejection into an allow");
  assert.deepEqual(decided, [{ status: 401, source: "connection", reason: "host-rejected" }]);
});

test("an unreadable Origin/Referer value is a rejection, not an absent header", () => {
  // Duplicate headers surface as arrays through some adapters; treating that as
  // "no marker" would skip the origin check entirely.
  assert.equal(structuralRejection(req({ origin: ["http://evil.example"] })), 403);
  assert.equal(structuralRejection(req({ referer: ["http://evil.example"] })), 403);
  assert.equal(structuralRejection(req({ origin: "" })), undefined, "an empty string is absent");
});

test("isLoopbackHost decides which interfaces the forward listener may bind", () => {
  for (const ok of ["127.0.0.1", "localhost", "[::1]", "::1", "127.0.0.1:8899"]) assert.equal(isLoopbackHost(ok), true, ok);
  for (const bad of ["0.0.0.0", "::", "192.168.1.5", "example.com", "", undefined]) assert.equal(isLoopbackHost(bad), false, String(bad));
});

test("a Host allow is authoritative even when it is not a loopback host", () => {
  // The structural replica demands a loopback Host. Consulting it after an
  // explicit Host allow answered 403 to every `--trusted-host` deployment
  // (dsh.sepic.space and friends) even though the Host had applied its own
  // trust fence and the browser-auth cookie.
  const allowing = { admit: () => ({ peer: {} }) };
  assert.equal(rejectionFor(req({ host: "dsh.example.com" }), allowing), undefined);
  assert.equal(rejectionFor(req({ host: "dsh.example.com", origin: "https://dsh.example.com" }), allowing), undefined);
  // Without the service the replica still owns the decision.
  assert.equal(rejectionFor(req({ host: "dsh.example.com" }), undefined), 403);
  assert.equal(rejectionFor(req({ host: "127.0.0.1:3080" }), undefined), undefined);
});
