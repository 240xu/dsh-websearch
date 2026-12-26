// tests/settings-cache.test.js — current() caches the live settings snapshot
// and refreshes it when this plugin's settings document changes. Calling
// settings.describe() on every readiness probe reloads every profile bundle.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const previousDshHome = process.env.DSH_HOME;
const dshHome = mkdtempSync(join(tmpdir(), "websearch-settings-cache-"));
process.env.DSH_HOME = dshHome;
after(() => {
  if (previousDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousDshHome;
  rmSync(dshHome, { recursive: true, force: true });
});

const { apply } = await import("../lib/index.js");

function harness(initialValue) {
  let rowValue = initialValue;
  let describeCalls = 0;
  let describeError;
  const listeners = new Map();
  const settings = {
    describe() {
      describeCalls += 1;
      if (describeError !== undefined) throw describeError;
      return [{ ns: "dsh-websearch", value: rowValue }];
    },
    mutate: async () => {},
  };
  let provider;
  const ctx = {
    get: () => undefined,
    on(event, listener) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
    inject(deps, callback) {
      if (deps.includes("settings")) callback({ settings });
      return () => {};
    },
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    web: { registerSearchProvider: (registered) => { provider = registered; } },
  };
  apply(ctx, { enableExa: true });
  assert.ok(provider, "provider must register");
  return {
    provider,
    setDescribeError(error) { describeError = error; },
    update(next) {
      rowValue = next;
      const listener = listeners.get("settings/document-updated");
      assert.equal(typeof listener, "function", "current() must subscribe to settings changes");
      listener("dsh-websearch", 1);
    },
    emit(ns) {
      const listener = listeners.get("settings/document-updated");
      assert.equal(typeof listener, "function", "current() must subscribe to settings changes");
      listener(ns, 1);
    },
    get describeCalls() { return describeCalls; },
  };
}

test("current() reads settings once and invalidates on this plugin's update", async () => {
  const h = harness({ enableExa: true });
  assert.equal(await h.provider.ready(), true);
  assert.equal(h.describeCalls, 1, "one describe populates the cached snapshot");

  for (let i = 0; i < 4; i += 1) {
    assert.equal(h.provider.available(), true);
    assert.equal(await h.provider.ready(), true);
  }
  assert.equal(h.describeCalls, 1, "repeated readiness checks reuse the cached snapshot");

  h.emit("another-plugin");
  assert.equal(await h.provider.ready(), true);
  assert.equal(h.describeCalls, 1, "unrelated settings changes do not reload our row");

  h.update({ enabledBackends: ["brave"], braveApiKeyEnv: "UNSET_BRAVE_KEY_FOR_TEST" });
  assert.equal(await h.provider.ready(), false, "a saved settings change must take effect on the next check");
  assert.equal(h.describeCalls, 2, "one invalidation refreshes once");
  assert.equal(await h.provider.ready(), false);
  assert.equal(h.describeCalls, 2);
});

test("current() falls back to apply() config when describe fails and recovers on invalidation", () => {
  const h = harness({ enableExa: false });
  h.setDescribeError(new Error("settings unavailable"));
  assert.equal(h.provider.available(), true, "fallback defaults must keep the provider usable");
  assert.equal(h.describeCalls, 1);
  h.setDescribeError(undefined);
  h.emit("dsh-websearch");
  assert.equal(h.provider.available(), true);
  assert.equal(h.describeCalls, 2);
});
