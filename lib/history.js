// history.js — append-only search history (zero deps).
//
// Ring buffer of the most recent maxEntries searches, persisted as one JSON
// file under the plugin's durable history dir. Writes are atomic (tmp + rename)
// and append-only: existing entries are never rewritten, only prepended; the
// oldest entry beyond the cap is dropped. Exposure is strictly read-only via
// GET /api/websearch/history; POST /api/websearch/history/clear empties it.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { rejectionFor, rejectionBody } from "./trust.js";

/** Ring-buffer cap (spec: 50). */
export const HISTORY_MAX_ENTRIES = 50;

/** Lock directory name inside the history directory. */
export const HISTORY_LOCK_NAME = ".history.lock";

/** File inside the lock directory holding the current owner token. */
export const HISTORY_LOCK_OWNER_FILE = "owner";

const DEFAULT_LOCK_TIMEOUT_MS = 8000;
const DEFAULT_LOCK_STALE_MS = 5000;
const DEFAULT_LOCK_RETRY_MS = 25;

let migrateTmpSeq = 0;
let staleLockSeq = 0;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Report a non-fatal store error without letting diagnostics break search. */
function reportError(onError, phase, err) {
  if (typeof onError !== "function") return;
  try {
    onError(phase, err);
  } catch {
    // diagnostics must never break the caller
  }
}

/** Create a store directory with owner-only permissions (best-effort chmod). */
function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // existing dir owned by another mode
  }
}

/** Read the owner token from a lock directory; undefined when absent/unreadable. */
function readOwnerTokenAt(dirPath) {
  try {
    return readFileSync(path.join(dirPath, HISTORY_LOCK_OWNER_FILE), "utf8");
  } catch {
    return undefined;
  }
}

function lockTimeoutError() {
  const err = new Error("history lock timeout");
  err.code = "ELOCKTIMEOUT";
  return err;
}

/**
 * Create a cross-process mkdir lock directory guarded by an owner token.
 *
 * Acquisition writes `<pid>:<random nonce>` into the lock directory; release
 * removes the directory only when that token still matches. Stale locks are
 * moved aside atomically, and a fresh lock that replaced the stale one during
 * that race is restored rather than deleted.
 *
 * @param {string} lockDir lock directory path
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs] acquire wait timeout
 * @param {number} [opts.staleMs] age after which a lock is considered stale
 * @param {number} [opts.retryMs] delay between acquire attempts
 * @param {Function} [opts.onError] (phase, error) diagnostic callback
 * @param {Function} [opts.rename] rename implementation (tests inject a race)
 * @returns {{tryAcquire: Function, acquire: Function, release: Function, reclaimStaleLock: Function}}
 */
export function createHistoryLock(
  lockDir,
  {
    timeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
    staleMs = DEFAULT_LOCK_STALE_MS,
    retryMs = DEFAULT_LOCK_RETRY_MS,
    onError,
    rename = renameSync,
  } = {},
) {
  const waitTimeoutMs = Math.max(0, Number(timeoutMs) || 0);
  const staleLimitMs = Math.max(0, Number(staleMs) || 0);
  const retryDelayMs = Math.max(1, Math.floor(Number(retryMs) || DEFAULT_LOCK_RETRY_MS));
  const ownerPath = path.join(lockDir, HISTORY_LOCK_OWNER_FILE);

  /** Acquire immediately; returns the owner token or undefined when held. */
  function tryAcquire() {
    try {
      mkdirSync(lockDir, { mode: 0o700 });
    } catch (err) {
      if (err?.code === "EEXIST") return undefined;
      throw err;
    }
    const token = `${process.pid}:${randomUUID()}`;
    try {
      writeFileSync(ownerPath, token, { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      try {
        rmSync(lockDir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup of the just-created lock directory
      }
      throw err;
    }
    return token;
  }

  /** Move an expired lock directory aside; never delete a fresh replacement. */
  function reclaimStaleLock() {
    let before;
    try {
      before = statSync(lockDir);
    } catch (err) {
      if (err?.code === "ENOENT") return true;
      return false;
    }
    if (Date.now() - before.mtimeMs <= staleLimitMs) return false;
    const ownerBefore = readOwnerTokenAt(lockDir);
    const aside = `${lockDir}.stale.${process.pid}.${++staleLockSeq}`;
    try {
      rename(lockDir, aside);
    } catch (err) {
      if (err?.code === "ENOENT") return true;
      return false;
    }
    let moved;
    try {
      moved = statSync(aside);
    } catch {
      return true;
    }
    const ownerAfter = readOwnerTokenAt(aside);
    const fresh = Date.now() - moved.mtimeMs <= staleLimitMs;
    const replaced = ownerBefore !== ownerAfter;
    if (fresh || replaced) {
      // Another process replaced the stale lock between the stat and rename:
      // restore that fresh owner's lock instead of deleting it.
      try {
        if (!existsSync(lockDir)) rename(aside, lockDir);
      } catch {
        // best-effort restore; an aside leftover is inert
      }
      return false;
    }
    try {
      rmSync(aside, { recursive: true, force: true });
    } catch {
      // best-effort cleanup; the aside name does not block future locks
    }
    return true;
  }

  /** Acquire with bounded retries; returns the owner token. */
  async function acquire() {
    const deadline = Date.now() + waitTimeoutMs;
    for (;;) {
      const token = tryAcquire();
      if (token !== undefined) return token;
      if (reclaimStaleLock()) continue;
      if (Date.now() >= deadline) throw lockTimeoutError();
      await delay(Math.min(retryDelayMs, Math.max(1, deadline - Date.now())));
    }
  }

  /** Remove the lock only when `token` still owns it. */
  function release(token) {
    if (typeof token !== "string" || token === "") return;
    if (readOwnerTokenAt(lockDir) !== token) return;
    try {
      rmSync(lockDir, { recursive: true, force: true });
    } catch (err) {
      reportError(onError, "lock", err);
    }
  }

  return { tryAcquire, acquire, release, reclaimStaleLock };
}

/**
 * Move a legacy history file into the durable history location.
 *
 * Same-filesystem moves use rename; a failed rename falls back to writing a
 * verified temp file next to the target and replacing it, then removing the
 * legacy file. On any failure the legacy file is left untouched and the error
 * is reported through onError.
 *
 * @param {object} opts
 * @param {string} opts.legacyFile   old history.json path
 * @param {string} opts.historyFile  new history.json path
 * @param {Function} [opts.rename]   rename implementation (tests inject EXDEV)
 * @param {Function} [opts.onError]  (phase, error) diagnostic callback
 * @returns {boolean} true when a migration happened
 */
export function migrateLegacyHistory({ legacyFile, historyFile, rename = renameSync, onError } = {}) {
  if (typeof legacyFile !== "string" || legacyFile === "" || legacyFile === historyFile) return false;
  if (!existsSync(legacyFile) || existsSync(historyFile)) return false;
  try {
    const raw = readFileSync(legacyFile, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Do not propagate the parser message: it can echo stored query text.
      throw new Error("legacy history is not valid JSON");
    }
    if (!Array.isArray(parsed)) throw new Error("legacy history is not a JSON array");
    ensureDir(path.dirname(historyFile));
    try {
      rename(legacyFile, historyFile);
      try {
        chmodSync(historyFile, 0o600);
      } catch {
        // best-effort mode on filesystems that reject chmod
      }
      return true;
    } catch {
      // Cross-device or otherwise refused rename: copy through a verified tmp.
      const tmp = `${historyFile}.${process.pid}.${++migrateTmpSeq}.migrate.tmp`;
      try {
        writeFileSync(tmp, raw, { encoding: "utf8", mode: 0o600 });
        const written = readFileSync(tmp, "utf8");
        if (written !== raw) throw new Error("history migration verification failed");
        rename(tmp, historyFile);
        try {
          chmodSync(historyFile, 0o600);
        } catch {
          // best-effort mode
        }
        unlinkSync(legacyFile);
        return true;
      } catch (copyError) {
        try {
          unlinkSync(tmp);
        } catch {
          // already gone
        }
        throw copyError;
      }
    }
  } catch (err) {
    reportError(onError, "migration", err);
    return false;
  }
}

/** Sanitize a history entry to the exact public shape (no credentials/URLs). */
function toPublicEntry(entry) {
  return {
    query: String(entry?.query ?? "").slice(0, 500),
    time: Number.isFinite(entry?.time) ? entry.time : Date.now(),
    resultCount: Math.max(0, Math.floor(Number(entry?.resultCount) || 0)),
    backendsOk: Math.max(0, Math.floor(Number(entry?.backendsOk) || 0)),
    backendsTotal: Math.max(0, Math.floor(Number(entry?.backendsTotal) || 0)),
  };
}

/**
 * Create an append-only history store.
 *
 * @param {object} opts
 * @param {string} opts.dir         directory holding history.json (created lazily)
 * @param {number} [opts.maxEntries] ring cap (default 50)
 * @param {string} [opts.legacyFile] old location migrated on first use
 * @param {Function} [opts.onError] (phase, error) best-effort diagnostic callback
 * @param {number} [opts.lockTimeoutMs] cross-process lock wait timeout
 * @param {number} [opts.lockStaleMs] age after which an abandoned lock is reclaimed
 * @param {number} [opts.lockRetryMs] delay between lock attempts
 * @returns {{ record, list, clear }}
 */
export function createHistoryStore({
  dir,
  maxEntries = HISTORY_MAX_ENTRIES,
  legacyFile,
  onError,
  lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  lockStaleMs = DEFAULT_LOCK_STALE_MS,
  lockRetryMs = DEFAULT_LOCK_RETRY_MS,
} = {}) {
  const cap = Math.max(1, Math.floor(Number(maxEntries) || HISTORY_MAX_ENTRIES));
  const file = () => path.join(dir, "history.json");
  const report = (phase, err) => reportError(onError, phase, err);
  const lock = createHistoryLock(path.join(dir, HISTORY_LOCK_NAME), {
    timeoutMs: lockTimeoutMs,
    staleMs: lockStaleMs,
    retryMs: lockRetryMs,
    onError,
  });
  // Serialize every write through a promise chain: record() is called from
  // concurrent search completions; without the chain, two interleaved
  // read-modify-write cycles lose updates (arch-review P2-2). The body stays
  // synchronous (atomic tmp+rename); a cross-process mkdir lock directory
  // protects read-modify-write cycles between processes.
  let writeChain = Promise.resolve();

  /** Async lock; critical section runs synchronously and releases its token. */
  async function withLockAsync(fn) {
    const token = await lock.acquire();
    try {
      return fn();
    } finally {
      lock.release(token);
    }
  }

  function readAllDetailed() {
    const source = existsSync(file())
      ? file()
      : legacyFile && existsSync(legacyFile)
        ? legacyFile
        : undefined;
    if (!source) return { ok: true, entries: [] };
    let raw;
    try {
      raw = readFileSync(source, "utf8");
    } catch (err) {
      report("read", err);
      return { ok: false, entries: [] };
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Do not echo the parser message: it can contain stored query text.
      report("read", new Error("history file is not valid JSON"));
      return { ok: false, entries: [] };
    }
    if (!Array.isArray(parsed)) {
      report("read", new Error("history file is not a JSON array"));
      return { ok: false, entries: [] };
    }
    return { ok: true, entries: parsed };
  }

  function readAll() {
    return readAllDetailed().entries;
  }

  function atomicWriteAll(list) {
    ensureDir(dir);
    const f = file();
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(list, null, 2), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, f);
  }

  /**
   * Try to migrate a legacy history file without waiting for the lock. When
   * another holder owns the lock, list() falls back to reading whichever file
   * is available; record()/clear() perform the waiting migration later.
   */
  function tryMigrateNonBlocking() {
    if (!legacyFile || legacyFile === file()) return;
    if (!existsSync(legacyFile) || existsSync(file())) return;
    try {
      ensureDir(dir);
    } catch (err) {
      report("migration", err);
      return;
    }
    let token;
    try {
      token = lock.tryAcquire();
    } catch (err) {
      report("migration", err);
      return;
    }
    if (token === undefined) return;
    try {
      migrateLegacyHistory({ legacyFile, historyFile: file(), onError });
    } catch (err) {
      report("migration", err);
    } finally {
      lock.release(token);
    }
  }

  return {
    /** Append one search (best-effort; fs errors are swallowed). Newest first. */
    record(entry) {
      writeChain = writeChain.then(async () => {
        try {
          ensureDir(dir);
        } catch (err) {
          report("write", err);
          return;
        }
        try {
          await withLockAsync(() => {
            try {
              const legacyPending =
                Boolean(legacyFile) &&
                legacyFile !== file() &&
                existsSync(legacyFile) &&
                !existsSync(file());
              if (legacyPending) {
                migrateLegacyHistory({ legacyFile, historyFile: file(), onError });
                if (existsSync(legacyFile) && !existsSync(file())) {
                  report("write", new Error("history migration failed; skipping record to preserve legacy history"));
                  return;
                }
              }
              const read = readAllDetailed();
              if (!read.ok) {
                report("write", new Error("history read failed; skipping record to preserve existing history"));
                return;
              }
              const list = read.entries;
              list.unshift(toPublicEntry(entry));
              if (list.length > cap) list.length = cap;
              atomicWriteAll(list);
            } catch (err) {
              // history write failures are non-fatal by design
              report("write", err);
            }
          });
        } catch (err) {
          report("lock", err);
        }
      });
      return writeChain;
    },

    /** Read the current history, newest first (defensive copy). */
    list() {
      tryMigrateNonBlocking();
      return readAll().slice(0, cap).map(toPublicEntry);
    },

    /** Empty the history. Serialised with record() so a pending append cannot
     *  resurrect an entry after the clear. */
    clear() {
      writeChain = writeChain.then(async () => {
        try {
          ensureDir(dir);
        } catch (err) {
          report("clear", err);
          return;
        }
        try {
          await withLockAsync(() => {
            for (const target of [file(), legacyFile]) {
              if (!target) continue;
              try {
                if (existsSync(target)) unlinkSync(target);
              } catch (err) {
                report("clear", err);
              }
            }
          });
        } catch (err) {
          report("lock", err);
        }
      });
      return writeChain;
    },
  };
}

/**
 * Project the module-level backend health map into a small observability
 * payload (v2.8.0 P2): per-backend last real success/failure, latency and
 * breaker state — no error strings, no credentials, safe for the GUI.
 */
export function toBackendObservability(healthMap, nowMs = Date.now()) {
  const out = [];
  if (healthMap instanceof Map) {
    for (const [id, e] of healthMap) {
      out.push({
        id,
        ok: e?.ok === true,
        ms: Number.isFinite(e?.ms) ? e.ms : null,
        at: Number.isFinite(e?.at) ? e.at : null,
        failCount: Number.isFinite(e?.failCount) ? e.failCount : 0,
        cooled: Number.isFinite(e?.cooledUntil) && e.cooledUntil > nowMs,
        cooledUntilMs: Number.isFinite(e?.cooledUntil) && e.cooledUntil > nowMs ? e.cooledUntil : null,
        rateLimited: e?.rateLimited === true,
        keylessRejected: e?.keylessRejected === true,
        credentialMissing: e?.credentialMissing === true,
      });
    }
  }
  return out;
}

/**
 * Register the read-only history routes on the (late-mounted) webServer.
 * GET  /api/websearch/history        -> { ok, entries, backends }
 *   backends: per-backend last real outcome/latency/breaker state (v2.8.0),
 *   so fallback redundancy is observable without a separate endpoint.
 * POST /api/websearch/history/clear  -> { ok, cleared: true }
 * Both routes sit behind the host connection admission fence (the same
 * decision the kernel applies to its own /api routes).
 */
export function registerHistoryRoutes(ws, { getStore, getBackendHealth, getConnection }) {
  if (!ws || typeof ws.register !== "function") return [];
  const send = (res, code, body) => {
    res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const guarded = (handler) => (req, res) => {
    const rejection = rejectionFor(req, typeof getConnection === "function" ? getConnection() : undefined);
    if (rejection !== undefined) {
      send(res, rejection, rejectionBody(rejection));
      return;
    }
    handler(req, res);
  };
  const disposers = [];
  try {
    disposers.push(ws.register({
      kind: "exact",
      path: "/api/websearch/history",
      handler: guarded((req, res) => {
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.setHeader("allow", "GET, HEAD");
          send(res, 405, { ok: false, error: "method not allowed (GET only)" });
          return;
        }
        const store = getStore();
        send(res, 200, {
          ok: true,
          entries: store ? store.list() : [],
          backends: toBackendObservability(typeof getBackendHealth === "function" ? getBackendHealth() : getBackendHealth),
        });
      }),
    }));
    disposers.push(ws.register({
      kind: "exact",
      path: "/api/websearch/history/clear",
      handler: guarded((req, res) => {
        if (req.method !== "POST") {
          res.setHeader("allow", "POST");
          send(res, 405, { ok: false, error: "method not allowed (POST only)" });
          return;
        }
        const connection = typeof getConnection === "function" ? getConnection() : undefined;
        if (connection === undefined || connection === null) {
          send(res, 503, { ok: false, error: "history writes require the host connection service" });
          return;
        }
        // The route has no body contract; release an unread POST body so a
        // slow client cannot hold the connection until the server timeout.
        req.resume?.();
        const store = getStore();
        // clear() is serialised behind the write chain, so the 200 must wait for
        // it: otherwise the client's next GET can still see the old entries.
        const cleared = store?.clear();
        Promise.resolve(cleared).then(
          () => send(res, 200, { ok: true, cleared: true }),
          () => send(res, 500, { ok: false, error: "clear failed" }),
        );
      }),
    }));
  } catch (err) {
    // If the second route collides, the first registration must be rolled
    // back here; the outer route installer cannot see unreturned disposers.
    for (const dispose of disposers.reverse()) {
      try { dispose(); } catch { /* best-effort rollback */ }
    }
    throw err;
  }
  return disposers.filter((d) => typeof d === "function");
}
