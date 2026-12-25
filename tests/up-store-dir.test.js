// tests/store-dir.test.js — compat-audit P2-7: store dir must use os.homedir()
// (NOT process.env.HOME) as the fallback, so Windows (HOME unset) does not get
// a relative ".dsh/cache/websearch" that silently disables cache/history.
import assert from "node:assert/strict";
import { resolveStoreDir } from "../lib/index.js";
import { resolveStorePaths } from "../lib/store-paths.js";

// 1. DSH_HOME always wins, verbatim.
{
  assert.equal(
    resolveStoreDir({ DSH_HOME: "/data/dsh", HOME: "/home/u" }, "/fallback"),
    "/data/dsh/cache/websearch",
  );
  assert.equal(resolveStoreDir({ DSH_HOME: "/data/dsh" }, "/fallback"), "/data/dsh/cache/websearch");
}

// 2. no DSH_HOME: <home>/.dsh — the injected fallbackHome (os.homedir()), NOT env.HOME.
{
  assert.equal(resolveStoreDir({ HOME: "/home/u" }, "/fallback"), "/fallback/.dsh/cache/websearch");
  assert.equal(resolveStoreDir({}, "/fallback"), "/fallback/.dsh/cache/websearch");
  assert.equal(
    resolveStoreDir({ HOME: "/home/u" }, "/fallback"),
    "/fallback/.dsh/cache/websearch",
    "env.HOME must be ignored in favor of homedir",
  );
}

// 3. no injection at all: uses real os.homedir(), never throws.
{
  const real = resolveStoreDir({});
  assert.ok(typeof real === "string" && real.length > 0);
  assert.ok(!real.startsWith(".dsh"), "never a relative path");
}

// 4. compatibility export stays the cache root; blank overrides, whitespace,
//    tilde and normalization follow the shared resolver.
{
  assert.equal(
    resolveStoreDir({ DSH_HOME: "   " }, "/fallback"),
    "/fallback/.dsh/cache/websearch",
    "a whitespace-only DSH_HOME must not become a relative or cwd store",
  );
  assert.equal(
    resolveStoreDir({ DSH_HOME: "  /data/dsh/  " }, "/fallback"),
    "/data/dsh/cache/websearch",
    "DSH_HOME is trimmed and normalized",
  );
  assert.equal(
    resolveStoreDir({ DSH_HOME: "~/custom-dsh" }, "/fallback"),
    "/fallback/custom-dsh/cache/websearch",
  );
  assert.equal(
    resolveStoreDir({ DSH_HOME: "/data/dsh" }, "/fallback"),
    resolveStorePaths({ DSH_HOME: "/data/dsh" }, "/fallback").cacheRoot,
    "resolveStoreDir remains the legacy cache root",
  );
}

console.log("store-dir.test.js: all 4 test groups passed");
