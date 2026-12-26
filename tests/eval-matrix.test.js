// tests/eval-matrix.test.js — the gate matrix must not drop cells silently.
//
// A provider boot failure used to reject main() and end the invocation with only a
// stderr trace: the runs that finished stayed in the partial file and the missing
// cells vanished, so a truncated gate looked complete.
//
// Run: node --test tests/eval-matrix.test.js

import { test, after } from "node:test";
import assert from "node:assert/strict";

// The script runs main() on import, which needs a model key and network. It is
// guarded so only the matrix runner is reachable here.
const previousEvalLibraryOnly = process.env.RESEARCH_EVAL_LIBRARY_ONLY;
process.env.RESEARCH_EVAL_LIBRARY_ONLY = "1";
const { runMatrix, runMatrixDefaults } = await import("../scripts/research-eval.mjs");
after(() => {
  if (previousEvalLibraryOnly === undefined) delete process.env.RESEARCH_EVAL_LIBRARY_ONLY;
  else process.env.RESEARCH_EVAL_LIBRARY_ONLY = previousEvalLibraryOnly;
});

test("runMatrix records a skipped cell instead of aborting the invocation", async () => {
  const runs = [];
  const skipped = [];
  const task = { id: "t1" };
  const conditions = [
    { id: "good", backends: ["parallel"] },
    { id: "broken", backends: ["parallel"] },
    { id: "after", backends: ["parallel"] },
  ];
  let boots = 0;
  await runMatrix({
    tasks: [task],
    conditions,
    reps: 1,
    runs,
    skipped,
    writePartial: () => {},
    boot: async (condition) => {
      boots += 1;
      if (condition.id === "broken") throw new Error("gateway rejected the providers");
      return { search: {}, fetch: {} };
    },
    runCell: async (taskArg, conditionArg) => ({ task: taskArg.id, tier: conditionArg.id, finished: true }),
  });
  assert.equal(boots, 3, "a failed cell must not stop the cells after it");
  assert.equal(runs.length, 2, "the two healthy cells still produce runs");
  assert.deepEqual(skipped, [{ task: "t1", tier: "broken", reason: "gateway rejected the providers" }]);
});

test("a matrix with no skipped cells reports none", async () => {
  const runs = [];
  const skipped = [];
  await runMatrix({
    tasks: [{ id: "t1" }],
    conditions: [{ id: "good", backends: ["parallel"] }],
    reps: 2,
    runs,
    skipped,
    writePartial: () => {},
    boot: async () => ({ search: {}, fetch: {} }),
    runCell: async (taskArg, conditionArg, rep) => ({ task: taskArg.id, tier: conditionArg.id, rep, finished: true }),
  });
  assert.equal(runs.length, 2);
  assert.deepEqual(skipped, []);
});
