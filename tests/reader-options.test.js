// tests/reader-options.test.js — the reader fallback is a live, opt-in setting.
//
// Run: node --test tests/reader-options.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveOptions } from "../lib/index.js";
import { invalidBaseURL } from "../lib/util/base-url.js";

const CTX = { get: () => undefined };

test("the reader fallback is off by default and keeps the reader endpoint validated", () => {
  const defaults = resolveOptions(CTX, {});
  assert.equal(defaults.readerFallback, false, "sending the target URL to a third party must be opt-in");
  assert.equal(defaults.readerBaseURL, "https://r.jina.ai");
  assert.equal(invalidBaseURL(defaults.readerBaseURL), undefined, "the default reader passes the trust gate");

  const on = resolveOptions(CTX, { readerFallback: true, readerBaseURL: "https://reader.internal.example" });
  assert.equal(on.readerFallback, true);
  assert.equal(on.readerBaseURL, "https://reader.internal.example");
});

test("an empty reader endpoint falls back to the default instead of an empty string", () => {
  assert.equal(resolveOptions(CTX, { readerBaseURL: "   " }).readerBaseURL, "https://r.jina.ai");
});

test("a plain-http public reader fails the trust gate", () => {
  assert.notEqual(invalidBaseURL("http://reader.example"), undefined);
});
