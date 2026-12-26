// tests/eval-deadline.test.js — a run that never settles must not hang the matrix.
//
// AbortSignal only stops work that cooperates. A model call stuck in a retry loop
// or a stalled socket outlived its own run deadline, so the matrix could sit on one
// cell for tens of minutes and leave a partial file behind. withDeadline bounds the
// wait with a timer instead of trusting the work to notice an abort.
//
// Run: node --test tests/eval-deadline.test.js

import { test, after } from "node:test";
import assert from "node:assert/strict";

const previousEvalLibraryOnly = process.env.RESEARCH_EVAL_LIBRARY_ONLY;
process.env.RESEARCH_EVAL_LIBRARY_ONLY = "1";
const { withDeadline } = await import("../scripts/research-eval.mjs");
after(() => {
  if (previousEvalLibraryOnly === undefined) delete process.env.RESEARCH_EVAL_LIBRARY_ONLY;
  else process.env.RESEARCH_EVAL_LIBRARY_ONLY = previousEvalLibraryOnly;
});

test("withDeadline returns the work's value when it settles in time", async () => {
  const value = await withDeadline(Promise.resolve("done"), 1_000, () => "timeout");
  assert.equal(value, "done");
});

test("withDeadline returns the fallback when the work never settles", async () => {
  const never = new Promise(() => {});
  const started = Date.now();
  const value = await withDeadline(never, 50, () => "timeout");
  assert.equal(value, "timeout");
  assert.ok(Date.now() - started < 1_000, "the deadline, not the work, ends the wait");
});

test("withDeadline surfaces a rejection instead of masking it as a timeout", async () => {
  await assert.rejects(withDeadline(Promise.reject(new Error("boom")), 1_000, () => "timeout"), /boom/);
});

test("withDeadline clears its timer so the process can exit", async () => {
  const value = await withDeadline(Promise.resolve(1), 60_000, () => 2);
  assert.equal(value, 1);
  // No assertion on handles is available here; an un-unref'd 60 s timer would keep
  // the test process alive for a minute, which the runner's own timeout would catch.
});
