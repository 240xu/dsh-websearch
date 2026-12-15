// tests/read-body.test.js — shared bounded request-body reader.
//
// The settings and inspect routes both read a JSON body from Node's
// IncomingMessage. A stalled client must not hold the handler until the
// server-level requestTimeout, and an oversized body must drain so the
// response stays reachable on a keep-alive connection.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readRequestBody } from "../lib/util/read-body.js";

function fakeReq() {
  const req = new EventEmitter();
  req.resumeCalls = 0;
  req.resume = () => { req.resumeCalls += 1; return req; };
  return req;
}

test("reads chunked bodies as UTF-8", async () => {
  const req = fakeReq();
  const pending = readRequestBody(req, { maxBytes: 1024, timeoutMs: 1000 });
  req.emit("data", Buffer.from("héllo "));
  req.emit("data", Buffer.from("world"));
  req.emit("end");
  assert.equal(await pending, "héllo world");
  assert.equal(req.resumeCalls, 0);
  assert.equal(req.listenerCount("data"), 0);
  assert.equal(req.listenerCount("end"), 0);
  assert.equal(req.listenerCount("error"), 0);
});

test("an oversized body rejects with 413, drains, and clears listeners", async () => {
  const req = fakeReq();
  const pending = readRequestBody(req, { maxBytes: 8, timeoutMs: 1000 });
  req.emit("data", Buffer.from("123456789"));
  await assert.rejects(pending, (error) => {
    assert.equal(error.status, 413);
    assert.match(error.message, /request body too large/);
    return true;
  });
  assert.equal(req.resumeCalls, 1, "the remaining body must be drained");
  assert.equal(req.listenerCount("data"), 0);
  assert.equal(req.listenerCount("end"), 0);
  assert.equal(req.listenerCount("error"), 0);
});

test("a stalled body rejects with 408 and drains", async () => {
  const req = fakeReq();
  const pending = readRequestBody(req, { maxBytes: 1024, timeoutMs: 25 });
  req.emit("data", Buffer.from("{"));
  await assert.rejects(pending, (error) => {
    assert.equal(error.status, 408);
    assert.match(error.message, /request body timeout/);
    return true;
  });
  assert.equal(req.resumeCalls, 1, "the stalled stream is released");
  assert.equal(req.listenerCount("data"), 0);
  assert.equal(req.listenerCount("end"), 0);
  assert.equal(req.listenerCount("error"), 0);
});

test("a stream error rejects and clears the timer and listeners", async () => {
  const req = fakeReq();
  const pending = readRequestBody(req, { maxBytes: 1024, timeoutMs: 50 });
  const failure = new Error("socket reset");
  req.emit("error", failure);
  await assert.rejects(pending, (error) => error === failure);
  assert.equal(req.listenerCount("data"), 0);
  assert.equal(req.listenerCount("end"), 0);
  assert.equal(req.listenerCount("error"), 0);
  // A late timer must not fire a second settlement after the timer was cleared.
  await new Promise((resolve) => setTimeout(resolve, 70));
});

test("a finished body clears the timeout so no late rejection occurs", async () => {
  const req = fakeReq();
  const pending = readRequestBody(req, { maxBytes: 1024, timeoutMs: 25 });
  req.emit("end");
  assert.equal(await pending, "");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(req.resumeCalls, 0);
});

test("a body exactly at the byte limit is accepted", async () => {
  const req = fakeReq();
  const pending = readRequestBody(req, { maxBytes: 4, timeoutMs: 1000 });
  req.emit("data", Buffer.from("abcd"));
  req.emit("end");
  assert.equal(await pending, "abcd");
});
