// tests/store-paths.test.js — host-compatible DSH home and store path resolution.
//
// The host's @deepseek-ai/dsh-home-paths precedence is explicit configured home
// > non-blank $DSH_HOME > <os home>/.dsh. Store paths must stay absolute, expand
// the supported tilde forms, normalize whitespace, and keep cache and durable
// history in separate roots.
//
// Run: node --test tests/store-paths.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { resolveStorePaths, expandHomePath } from "../lib/store-paths.js";

test("defaults to <fallbackHome>/.dsh and derives separate cache and history paths", () => {
  const paths = resolveStorePaths({}, "/fallback-home");
  assert.deepEqual(paths, {
    home: "/fallback-home/.dsh",
    cacheRoot: "/fallback-home/.dsh/cache/websearch",
    cacheDir: "/fallback-home/.dsh/cache/websearch/results",
    historyDir: "/fallback-home/.dsh/storages/websearch",
    historyFile: "/fallback-home/.dsh/storages/websearch/history.json",
  });
});

test("env.HOME is ignored in favor of the injected OS home", () => {
  assert.equal(
    resolveStorePaths({ HOME: "/env-home" }, "/fallback-home").home,
    "/fallback-home/.dsh",
  );
});

test("explicit configured home outranks DSH_HOME and fallback", () => {
  const paths = resolveStorePaths(
    { DSH_HOME: "/from-env" },
    "/fallback-home",
    { configuredHome: "/configured" },
  );
  assert.equal(paths.home, "/configured");
  assert.equal(paths.cacheRoot, "/configured/cache/websearch");
  assert.equal(paths.historyDir, "/configured/storages/websearch");
});

test("DSH_HOME wins over the fallback and is trimmed and normalized", () => {
  const paths = resolveStorePaths(
    { DSH_HOME: "  /data/dsh/../dsh//nested/  " },
    "/fallback-home",
  );
  assert.equal(paths.home, "/data/dsh/nested");
  assert.equal(paths.cacheRoot, "/data/dsh/nested/cache/websearch");
  assert.equal(paths.historyDir, "/data/dsh/nested/storages/websearch");
});

test("empty and whitespace-only overrides are treated as unset", () => {
  for (const value of ["", "   ", "\t\n "]) {
    const fromEnv = resolveStorePaths({ DSH_HOME: value }, "/fallback-home");
    assert.equal(fromEnv.home, "/fallback-home/.dsh", `DSH_HOME=${JSON.stringify(value)}`);
    const fromConfigured = resolveStorePaths(
      { DSH_HOME: "/from-env" },
      "/fallback-home",
      { configuredHome: value },
    );
    assert.equal(fromConfigured.home, "/from-env", `configured=${JSON.stringify(value)}`);
  }
});

test("tilde prefixes expand against the fallback home and never stay relative", () => {
  for (const value of ["~", "~/", " ~ ", " ~/dsh-home "]) {
    const paths = resolveStorePaths({ DSH_HOME: value }, "/fallback-home");
    const trimmed = value.trim();
    const expected = trimmed === "~/dsh-home" ? "/fallback-home/dsh-home" : "/fallback-home";
    assert.equal(paths.home, expected, `DSH_HOME=${JSON.stringify(value)}`);
    assert.ok(path.isAbsolute(paths.home));
    assert.ok(path.isAbsolute(paths.cacheDir));
    assert.ok(path.isAbsolute(paths.historyFile));
  }
});

test("expandHomePath handles bare, slash, backslash and non-tilde forms", () => {
  assert.equal(expandHomePath("~", "/home/u", path), "/home/u");
  assert.equal(expandHomePath("~/x/y", "/home/u", path), "/home/u/x/y");
  assert.equal(expandHomePath("~\\x\\y", "/home/u", path), "/home/u/x\\y");
  assert.equal(expandHomePath("~someone/x", "/home/u", path), "~someone/x");
  assert.equal(expandHomePath("/abs/x", "/home/u", path), "/abs/x");
});

test("pathImpl maps DSH_HOME and fallback home to Windows semantics", () => {
  const win32 = path.win32;
  const fromEnv = resolveStorePaths(
    { DSH_HOME: "  C:\\data\\dsh\\  " },
    "C:\\Users\\alice",
    { pathImpl: win32 },
  );
  assert.deepEqual(fromEnv, {
    home: "C:\\data\\dsh",
    cacheRoot: "C:\\data\\dsh\\cache\\websearch",
    cacheDir: "C:\\data\\dsh\\cache\\websearch\\results",
    historyDir: "C:\\data\\dsh\\storages\\websearch",
    historyFile: "C:\\data\\dsh\\storages\\websearch\\history.json",
  });

  const fromTilde = resolveStorePaths(
    { DSH_HOME: "  ~\\dsh-home  " },
    "C:\\Users\\alice",
    { pathImpl: win32 },
  );
  assert.equal(fromTilde.home, "C:\\Users\\alice\\dsh-home");
  assert.equal(fromTilde.cacheRoot, "C:\\Users\\alice\\dsh-home\\cache\\websearch");
  assert.equal(fromTilde.historyDir, "C:\\Users\\alice\\dsh-home\\storages\\websearch");

  const defaulted = resolveStorePaths(
    { DSH_HOME: "   " },
    "C:\\Users\\alice",
    { pathImpl: win32 },
  );
  assert.equal(defaulted.home, "C:\\Users\\alice\\.dsh");
  assert.equal(defaulted.historyFile, "C:\\Users\\alice\\.dsh\\storages\\websearch\\history.json");
});
