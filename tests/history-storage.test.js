// tests/history-storage.test.js — durable history layout, migration, permissions
// and cross-process safety.
//
// New history lives in <DSH_HOME>/storages/websearch/history.json. The legacy
// location (<DSH_HOME>/cache/websearch/history.json) is migrated atomically on
// first use; a failed migration keeps the old file; clear() removes both.
//
// Run: node --test tests/history-storage.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  statSync,
  rmSync,
  renameSync,
  utimesSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHistoryStore } from "../lib/history.js";
import * as historyModule from "../lib/history.js";
import { resolveStorePaths } from "../lib/store-paths.js";

const dirs = [];
const LOCK_DIR_NAME = historyModule.HISTORY_LOCK_NAME ?? ".history.lock";
const OWNER_FILE_NAME = historyModule.HISTORY_LOCK_OWNER_FILE ?? "owner";
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function freshHome() {
  const home = mkdtempSync(path.join(tmpdir(), "dsh-history-store-"));
  dirs.push(home);
  const paths = resolveStorePaths({ DSH_HOME: home }, home);
  return { home, paths, legacyFile: path.join(paths.cacheRoot, "history.json") };
}

function writeLegacy(paths, entries, raw) {
  mkdirSync(paths.cacheRoot, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(paths.cacheRoot, "history.json"),
    raw ?? JSON.stringify(entries, null, 2),
    { encoding: "utf8", mode: 0o600 },
  );
}

const ENTRIES = [
  { query: "newest", time: 200, resultCount: 2, backendsOk: 1, backendsTotal: 2 },
  { query: "older", time: 100, resultCount: 1, backendsOk: 1, backendsTotal: 1 },
];

test("legacy history under cache/websearch migrates atomically into storages/websearch", () => {
  const { paths, legacyFile } = freshHome();
  writeLegacy(paths, ENTRIES);
  const errors = [];
  const store = createHistoryStore({
    dir: paths.historyDir,
    legacyFile,
    onError: (phase, err) => errors.push({ phase, err }),
  });
  const listed = store.list();
  assert.deepEqual(errors, []);
  assert.equal(existsSync(legacyFile), false, "the legacy file is removed after migration");
  assert.equal(existsSync(paths.historyFile), true);
  assert.deepEqual(JSON.parse(readFileSync(paths.historyFile, "utf8")), ENTRIES);
  assert.deepEqual(listed.map((e) => e.query), ["newest", "older"]);
});

test("migration is idempotent and does not overwrite newer history", async () => {
  const { paths, legacyFile } = freshHome();
  writeLegacy(paths, ENTRIES);
  const store = createHistoryStore({ dir: paths.historyDir, legacyFile });
  await store.record({ query: "after", time: 300, resultCount: 0, backendsOk: 0, backendsTotal: 1 });
  assert.deepEqual(store.list().map((e) => e.query), ["after", "newest", "older"]);

  const before = readFileSync(paths.historyFile, "utf8");
  const second = createHistoryStore({ dir: paths.historyDir, legacyFile });
  assert.deepEqual(second.list().map((e) => e.query), ["after", "newest", "older"]);
  assert.equal(readFileSync(paths.historyFile, "utf8"), before, "reopening must not migrate again");

  writeFileSync(legacyFile, JSON.stringify([{ query: "stale", time: 1 }]), { mode: 0o600 });
  const third = createHistoryStore({ dir: paths.historyDir, legacyFile });
  assert.deepEqual(third.list().map((e) => e.query), ["after", "newest", "older"]);
  assert.equal(readFileSync(paths.historyFile, "utf8"), before, "an existing new file wins over a legacy file");
});

test("a failed migration keeps the legacy file intact and reports the failure", () => {
  const { paths, legacyFile } = freshHome();
  mkdirSync(paths.cacheRoot, { recursive: true, mode: 0o700 });
  writeFileSync(legacyFile, "SECRET-QUERY", { encoding: "utf8", mode: 0o600 });
  const errors = [];
  const store = createHistoryStore({
    dir: paths.historyDir,
    legacyFile,
    onError: (phase, err) => errors.push({ phase, err }),
  });
  assert.deepEqual(store.list(), []);
  assert.equal(existsSync(legacyFile), true, "unreadable legacy data must not be deleted");
  assert.equal(existsSync(paths.historyFile), false);
  assert.ok(errors.some((e) => e.phase === "migration"), "the failed migration is diagnosable");
  assert.equal(
    JSON.stringify(errors.map((e) => String(e.err?.message ?? e.err))).includes("SECRET-QUERY"),
    false,
    "diagnostics must not echo stored query text",
  );
});

test("filesystem failures during migration preserve the legacy file and never throw", () => {
  const { home, paths, legacyFile } = freshHome();
  writeLegacy(paths, ENTRIES);
  mkdirSync(path.join(home, "storages"), { recursive: true });
  writeFileSync(path.join(home, "storages", "websearch"), "blocked", { encoding: "utf8" });
  const errors = [];
  let store;
  assert.doesNotThrow(() => {
    store = createHistoryStore({
      dir: paths.historyDir,
      legacyFile,
      onError: (phase, err) => errors.push({ phase, err }),
    });
  });
  assert.doesNotThrow(() => store.list());
  assert.equal(existsSync(legacyFile), true);
  assert.ok(errors.some((e) => e.phase === "migration"));
  assert.equal(existsSync(legacyFile), true);
});

test("clear removes both the new and legacy history and prevents resurrection", async () => {
  const { paths, legacyFile } = freshHome();
  const store = createHistoryStore({ dir: paths.historyDir, legacyFile });
  writeLegacy(paths, ENTRIES);
  await store.clear();
  assert.equal(existsSync(legacyFile), false, "clear must remove a legacy file that appeared later");
  assert.equal(existsSync(paths.historyFile), false);
  assert.deepEqual(store.list(), []);
  const reopened = createHistoryStore({ dir: paths.historyDir, legacyFile });
  assert.deepEqual(reopened.list(), []);
});

test("clear after a completed migration does not resurrect migrated entries", async () => {
  const { paths, legacyFile } = freshHome();
  writeLegacy(paths, ENTRIES);
  const store = createHistoryStore({ dir: paths.historyDir, legacyFile });
  assert.deepEqual(store.list().map((e) => e.query), ["newest", "older"]);
  await store.clear();
  assert.deepEqual(store.list(), []);
  assert.equal(existsSync(legacyFile), false);
  const reopened = createHistoryStore({ dir: paths.historyDir, legacyFile });
  assert.deepEqual(reopened.list(), []);
});

test("migration falls back to a verified temp+rename copy when direct rename fails", () => {
  const { paths, legacyFile } = freshHome();
  writeLegacy(paths, ENTRIES);
  const rename = (from, to) => {
    if (from === legacyFile) {
      const err = new Error("cross-device link");
      err.code = "EXDEV";
      throw err;
    }
    return renameSync(from, to);
  };
  const migrated = historyModule.migrateLegacyHistory({
    legacyFile,
    historyFile: paths.historyFile,
    rename,
  });
  assert.equal(migrated, true);
  assert.equal(existsSync(legacyFile), false);
  assert.deepEqual(JSON.parse(readFileSync(paths.historyFile, "utf8")), ENTRIES);
});

test("migrated history file and directory are owner-only on POSIX", {
  skip: process.platform === "win32" ? "Windows does not enforce POSIX file mode bits" : false,
}, () => {
  for (const useFallback of [false, true]) {
    const { paths, legacyFile } = freshHome();
    writeLegacy(paths, ENTRIES);
    if (useFallback) {
      const rename = (from, to) => {
        if (from === legacyFile) {
          const err = new Error("cross-device link");
          err.code = "EXDEV";
          throw err;
        }
        return renameSync(from, to);
      };
      historyModule.migrateLegacyHistory({ legacyFile, historyFile: paths.historyFile, rename });
    } else {
      createHistoryStore({ dir: paths.historyDir, legacyFile }).list();
    }
    assert.equal(statSync(paths.historyFile).mode & 0o077, 0, "history file is owner-only");
    assert.equal(statSync(paths.historyDir).mode & 0o077, 0, "history directory is owner-only");
  }
});

test("a failed fallback copy preserves the old file and leaves no temp file", () => {
  const { paths, legacyFile } = freshHome();
  writeLegacy(paths, ENTRIES);
  const rename = () => {
    const err = new Error("rename refused");
    err.code = "EACCES";
    throw err;
  };
  const errors = [];
  const migrated = historyModule.migrateLegacyHistory({
    legacyFile,
    historyFile: paths.historyFile,
    rename,
    onError: (phase, err) => errors.push({ phase, err }),
  });
  assert.equal(migrated, false);
  assert.equal(existsSync(legacyFile), true, "the source must stay intact when both paths fail");
  assert.equal(existsSync(paths.historyFile), false);
  const leftovers = existsSync(paths.historyDir)
    ? readdirSync(paths.historyDir).filter((name) => name.includes(".tmp"))
    : [];
  assert.deepEqual(leftovers, []);
  assert.ok(errors.some((e) => e.phase === "migration"));
});

test("two independent store instances serialize concurrent writes without losing entries", async () => {
  const { paths, legacyFile } = freshHome();
  const a = createHistoryStore({ dir: paths.historyDir, legacyFile, maxEntries: 100, lockRetryMs: 5 });
  const b = createHistoryStore({ dir: paths.historyDir, legacyFile, maxEntries: 100, lockRetryMs: 5 });
  await Promise.all([
    ...Array.from({ length: 20 }, (_, i) => a.record({ query: `a${i}`, time: i, resultCount: 0, backendsOk: 0, backendsTotal: 1 })),
    ...Array.from({ length: 20 }, (_, i) => b.record({ query: `b${i}`, time: i, resultCount: 0, backendsOk: 0, backendsTotal: 1 })),
  ]);
  const entries = a.list();
  assert.equal(entries.length, 40);
  assert.equal(new Set(entries.map((e) => e.query)).size, 40);
  assert.equal(existsSync(path.join(paths.historyDir, LOCK_DIR_NAME)), false, "no lock directory remains");
});

test("two child processes writing concurrently do not lose entries", async () => {
  const { home, paths } = freshHome();
  const historyUrl = new URL("../lib/history.js", import.meta.url).href;
  const scriptPath = path.join(home, "writer.mjs");
  writeFileSync(scriptPath, `
import { createHistoryStore } from ${JSON.stringify(historyUrl)};
const [dir, prefix, count] = process.argv.slice(2);
const store = createHistoryStore({ dir, maxEntries: 200, lockRetryMs: 2 });
const go = new Promise((resolve) => {
  process.once("message", (message) => { if (message === "go") resolve(); });
});
process.send("ready");
await go;
for (let i = 0; i < Number(count); i += 1) {
  await store.record({ query: prefix + i, time: i, resultCount: 0, backendsOk: 0, backendsTotal: 1 });
}
process.disconnect();
`, "utf8");

  const childTimeoutMs = 5000;
  const spawnWriter = (prefix) => {
    const child = spawn(
      process.execPath,
      [scriptPath, paths.historyDir, prefix, "40"],
      { stdio: ["ignore", "pipe", "pipe", "ipc"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    let resolveReady;
    let rejectReady;
    const ready = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const closed = new Promise((resolve) => {
      child.once("close", (code, signal) => {
        rejectReady(new Error(`writer ${prefix} exited before ready (code=${code}, signal=${signal}): ${stderr}`));
        resolve({ code, signal });
      });
    });
    child.once("error", (error) => rejectReady(error));
    child.once("message", (message) => { if (message === "ready") resolveReady(); });
    return { child, ready, closed, label: `writer ${prefix}`, stderr: () => stderr };
  };
  const waitReady = (writer) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${writer.label} did not report ready within ${childTimeoutMs}ms: ${writer.stderr()}`));
    }, childTimeoutMs);
    writer.ready.then(() => {
      clearTimeout(timer);
      resolve();
    }, (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  const waitExit = (writer) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      writer.child.kill("SIGKILL");
      reject(new Error(`${writer.label} did not exit within ${childTimeoutMs}ms: ${writer.stderr()}`));
    }, childTimeoutMs);
    writer.closed.then(({ code, signal }) => {
      clearTimeout(timer);
      if (code === 0 && signal === null) resolve();
      else reject(new Error(`${writer.label} exited code=${code} signal=${signal}: ${writer.stderr()}`));
    });
  });

  const writers = [spawnWriter("a"), spawnWriter("b")];
  try {
    await Promise.all(writers.map(waitReady));
    for (const writer of writers) writer.child.send("go");
    await Promise.all(writers.map(waitExit));
  } finally {
    for (const writer of writers) {
      if (writer.child.exitCode === null && writer.child.signalCode === null) writer.child.kill("SIGKILL");
    }
    await Promise.all(writers.map((writer) => writer.closed));
  }

  const store = createHistoryStore({ dir: paths.historyDir, maxEntries: 200 });
  const entries = store.list();
  assert.equal(entries.length, 80);
  assert.equal(new Set(entries.map((e) => e.query)).size, 80);
  assert.equal(existsSync(path.join(paths.historyDir, LOCK_DIR_NAME)), false, "no lock directory remains");
});

test("record waits for a held lock and writes once it is released", async () => {
  const { paths, legacyFile } = freshHome();
  const store = createHistoryStore({
    dir: paths.historyDir,
    legacyFile,
    lockTimeoutMs: 1500,
    lockRetryMs: 5,
    lockStaleMs: 60_000,
  });
  const lockDir = path.join(paths.historyDir, LOCK_DIR_NAME);
  mkdirSync(paths.historyDir, { recursive: true, mode: 0o700 });
  mkdirSync(lockDir, { mode: 0o700 });
  let settled = false;
  const pending = store.record({ query: "waited", time: 1, resultCount: 0, backendsOk: 0, backendsTotal: 1 }).then(() => {
    settled = true;
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(existsSync(lockDir), true, "the holder's fresh lock must not be stolen");
  assert.equal(settled, false, "record must wait while the lock is held");
  assert.deepEqual(store.list(), []);
  rmSync(lockDir, { recursive: true, force: true });
  await pending;
  assert.deepEqual(store.list().map((e) => e.query), ["waited"]);
  assert.equal(existsSync(lockDir), false, "the acquirer releases the lock");
});

test("a fresh lock is not reclaimed and a timed-out write is reported", async () => {
  const { paths, legacyFile } = freshHome();
  const errors = [];
  const store = createHistoryStore({
    dir: paths.historyDir,
    legacyFile,
    lockTimeoutMs: 60,
    lockRetryMs: 5,
    lockStaleMs: 60_000,
    onError: (phase, err) => errors.push({ phase, err }),
  });
  const lockDir = path.join(paths.historyDir, LOCK_DIR_NAME);
  mkdirSync(paths.historyDir, { recursive: true, mode: 0o700 });
  mkdirSync(lockDir, { mode: 0o700 });
  await store.record({ query: "blocked", time: 1, resultCount: 0, backendsOk: 0, backendsTotal: 1 });
  assert.equal(existsSync(lockDir), true, "a fresh lock must not be reclaimed");
  assert.deepEqual(store.list(), []);
  assert.ok(errors.some((e) => e.phase === "lock"), "a lock timeout is diagnosable");
  rmSync(lockDir, { recursive: true, force: true });
  await store.record({ query: "after", time: 2, resultCount: 0, backendsOk: 0, backendsTotal: 1 });
  assert.deepEqual(store.list().map((e) => e.query), ["after"]);
});

test("a stale lock directory is reclaimed so later writes succeed", async () => {
  const { paths, legacyFile } = freshHome();
  const store = createHistoryStore({
    dir: paths.historyDir,
    legacyFile,
    lockTimeoutMs: 1000,
    lockRetryMs: 5,
    lockStaleMs: 100,
  });
  const lockDir = path.join(paths.historyDir, LOCK_DIR_NAME);
  mkdirSync(paths.historyDir, { recursive: true, mode: 0o700 });
  mkdirSync(lockDir, { mode: 0o700 });
  const old = new Date(Date.now() - 60_000);
  utimesSync(lockDir, old, old);
  await store.record({ query: "recovered", time: 1, resultCount: 0, backendsOk: 0, backendsTotal: 1 });
  assert.deepEqual(store.list().map((e) => e.query), ["recovered"]);
  assert.equal(existsSync(lockDir), false, "the stale lock is removed");
});

test("clear waits for the history lock and removes both files inside the lock", async () => {
  const { paths, legacyFile } = freshHome();
  writeLegacy(paths, ENTRIES);
  const store = createHistoryStore({
    dir: paths.historyDir,
    legacyFile,
    lockTimeoutMs: 1500,
    lockRetryMs: 5,
    lockStaleMs: 60_000,
  });
  assert.deepEqual(store.list().map((e) => e.query), ["newest", "older"]);
  writeLegacy(paths, [{ query: "late-legacy", time: 1, resultCount: 0, backendsOk: 0, backendsTotal: 1 }]);
  const lockDir = path.join(paths.historyDir, LOCK_DIR_NAME);
  mkdirSync(lockDir, { mode: 0o700 });
  let settled = false;
  const pending = store.clear().then(() => { settled = true; });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(settled, false, "clear must wait for the lock");
  assert.equal(existsSync(paths.historyFile), true);
  assert.equal(existsSync(legacyFile), true);
  rmSync(lockDir, { recursive: true, force: true });
  await pending;
  assert.equal(existsSync(paths.historyFile), false);
  assert.equal(existsSync(legacyFile), false);
  assert.deepEqual(store.list(), []);
});

test("list returns legacy entries immediately when another holder has the migration lock", () => {
  const { paths, legacyFile } = freshHome();
  writeLegacy(paths, ENTRIES);
  const errors = [];
  const store = createHistoryStore({
    dir: paths.historyDir,
    legacyFile,
    lockTimeoutMs: 1000,
    lockRetryMs: 5,
    lockStaleMs: 60_000,
    onError: (phase, err) => errors.push({ phase, err }),
  });
  const lockDir = path.join(paths.historyDir, LOCK_DIR_NAME);
  mkdirSync(paths.historyDir, { recursive: true, mode: 0o700 });
  mkdirSync(lockDir, { mode: 0o700 });
  writeFileSync(path.join(lockDir, OWNER_FILE_NAME), "999999:other-process", { encoding: "utf8", mode: 0o600 });
  const started = Date.now();
  const listed = store.list();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 500, `list() must not wait on the migration lock (took ${elapsed}ms)`);
  assert.deepEqual(listed.map((e) => e.query), ["newest", "older"]);
  assert.deepEqual(errors, [], "a busy migration lock is not an error for a read");
  assert.equal(existsSync(paths.historyFile), false, "migration stays deferred while the lock is held");
  assert.equal(existsSync(legacyFile), true, "the legacy file remains readable");
  assert.equal(existsSync(lockDir), true, "the other holder's lock stays intact");
});

test("history lock uses a unique pid+nonce owner token and removes only its own lock", () => {
  const { paths } = freshHome();
  mkdirSync(paths.historyDir, { recursive: true, mode: 0o700 });
  const lockDir = path.join(paths.historyDir, LOCK_DIR_NAME);
  const lock = historyModule.createHistoryLock(lockDir, { timeoutMs: 200, staleMs: 1000, retryMs: 5 });
  assert.equal(typeof lock?.tryAcquire, "function");
  const first = lock.tryAcquire();
  assert.ok(typeof first === "string" && first.startsWith(`${process.pid}:`), "token includes the pid");
  assert.ok(first.length > String(process.pid).length + 1, "token includes a nonce");
  const ownerFile = path.join(lockDir, OWNER_FILE_NAME);
  assert.equal(readFileSync(ownerFile, "utf8"), first);
  assert.equal(lock.tryAcquire(), undefined, "a held lock is not reacquired");
  lock.release(first);
  assert.equal(existsSync(lockDir), false);
  const second = lock.tryAcquire();
  assert.notEqual(second, first, "each acquisition uses a fresh nonce");
  lock.release(second);
});

test("a stale owner's release does not delete a newer owner's lock", async () => {
  const { paths } = freshHome();
  mkdirSync(paths.historyDir, { recursive: true, mode: 0o700 });
  const lockDir = path.join(paths.historyDir, LOCK_DIR_NAME);
  const lockA = historyModule.createHistoryLock(lockDir, { timeoutMs: 300, staleMs: 50, retryMs: 5 });
  const lockB = historyModule.createHistoryLock(lockDir, { timeoutMs: 300, staleMs: 50, retryMs: 5 });
  const tokenA = lockA.tryAcquire();
  assert.ok(tokenA);
  const old = new Date(Date.now() - 60_000);
  utimesSync(lockDir, old, old);
  const tokenB = await lockB.acquire();
  assert.ok(tokenB && tokenB !== tokenA);
  lockA.release(tokenA);
  const ownerFile = path.join(lockDir, OWNER_FILE_NAME);
  assert.equal(existsSync(lockDir), true, "the old owner must not remove the new lock");
  assert.equal(readFileSync(ownerFile, "utf8"), tokenB);
  lockB.release(tokenB);
  assert.equal(existsSync(lockDir), false);
});

test("stale reclaim restores a fresh lock moved aside during the race", () => {
  const { paths } = freshHome();
  mkdirSync(paths.historyDir, { recursive: true, mode: 0o700 });
  const lockDir = path.join(paths.historyDir, LOCK_DIR_NAME);
  const lock = historyModule.createHistoryLock(lockDir, { timeoutMs: 200, staleMs: 100, retryMs: 5 });
  assert.ok(lock.tryAcquire());
  const old = new Date(Date.now() - 60_000);
  utimesSync(lockDir, old, old);
  let swapped = false;
  const racer = historyModule.createHistoryLock(lockDir, {
    timeoutMs: 200,
    staleMs: 100,
    retryMs: 5,
    rename(from, to) {
      if (!swapped && from === lockDir) {
        swapped = true;
        rmSync(lockDir, { recursive: true, force: true });
        mkdirSync(lockDir, { mode: 0o700 });
        writeFileSync(path.join(lockDir, OWNER_FILE_NAME), "fresh:owner", { encoding: "utf8", mode: 0o600 });
      }
      return renameSync(from, to);
    },
  });
  assert.equal(racer.reclaimStaleLock(), false, "a fresh lock must not be reclaimed");
  assert.equal(existsSync(lockDir), true, "the fresh holder's lock is restored");
  assert.equal(readFileSync(path.join(lockDir, OWNER_FILE_NAME), "utf8"), "fresh:owner");
  const staleAsides = readdirSync(paths.historyDir).filter((name) => name.includes(".stale."));
  assert.deepEqual(staleAsides, []);
  rmSync(lockDir, { recursive: true, force: true });
});

test("record skips writing when legacy migration fails, then recovers once readable", async () => {
  const { paths, legacyFile } = freshHome();
  mkdirSync(paths.cacheRoot, { recursive: true, mode: 0o700 });
  writeFileSync(legacyFile, "SECRET-QUERY", { encoding: "utf8", mode: 0o600 });
  const errors = [];
  const store = createHistoryStore({
    dir: paths.historyDir,
    legacyFile,
    onError: (phase, err) => errors.push({ phase, err }),
  });
  await store.record({ query: "blocked", time: 1, resultCount: 0, backendsOk: 0, backendsTotal: 1 });
  assert.equal(existsSync(paths.historyFile), false, "record must not create a shadowing new file");
  assert.equal(existsSync(legacyFile), true, "the legacy file stays intact");
  assert.deepEqual(store.list(), []);
  assert.ok(errors.some((e) => e.phase === "migration"), "the migration failure is reported");
  assert.ok(errors.some((e) => e.phase === "write"), "the skipped record is reported");
  assert.equal(
    JSON.stringify(errors.map((e) => String(e.err?.message ?? e.err))).includes("SECRET-QUERY"),
    false,
    "diagnostics must not echo stored query text",
  );

  writeFileSync(legacyFile, JSON.stringify(ENTRIES, null, 2), { encoding: "utf8", mode: 0o600 });
  await store.record({ query: "after", time: 300, resultCount: 0, backendsOk: 0, backendsTotal: 1 });
  assert.equal(existsSync(paths.historyFile), true, "a readable legacy file migrates on the next record");
  assert.equal(existsSync(legacyFile), false);
  assert.deepEqual(store.list().map((e) => e.query), ["after", "newest", "older"]);
});

test("record skips writing when the existing history file cannot be read", async () => {
  const { paths, legacyFile } = freshHome();
  mkdirSync(paths.historyDir, { recursive: true, mode: 0o700 });
  writeFileSync(paths.historyFile, "CORRUPT-HISTORY", { encoding: "utf8", mode: 0o600 });
  const errors = [];
  const store = createHistoryStore({
    dir: paths.historyDir,
    legacyFile,
    onError: (phase, err) => errors.push({ phase, err }),
  });
  await store.record({ query: "blocked", time: 1, resultCount: 0, backendsOk: 0, backendsTotal: 1 });
  assert.equal(readFileSync(paths.historyFile, "utf8"), "CORRUPT-HISTORY", "existing data is preserved");
  assert.deepEqual(store.list(), []);
  assert.ok(errors.some((e) => e.phase === "read"), "the read failure is reported");
  assert.ok(errors.some((e) => e.phase === "write"), "the skipped record is reported");
});
