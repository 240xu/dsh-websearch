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
import path from "node:path";
import { rejectionFor, rejectionBody } from "./trust.js";

/** Ring-buffer cap (spec: 50). */
export const HISTORY_MAX_ENTRIES = 50;

/** Lock directory name inside the history directory. */
export const HISTORY_LOCK_NAME = ".history.lock";

const DEFAULT_LOCK_TIMEOUT_MS = 8000;
const DEFAULT_LOCK_STALE_MS = 5000;
const DEFAULT_LOCK_RETRY_MS = 25;

let migrateTmpSeq = 0;
let staleLockSeq = 0;

const sleepCell = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(sleepCell, 0, 0, ms);
}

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
  const lockDir = path.join(dir, HISTORY_LOCK_NAME);
  const waitTimeoutMs = Math.max(0, Number(lockTimeoutMs) || 0);
  const staleMs = Math.max(0, Number(lockStaleMs) || 0);
  const retryMs = Math.max(1, Math.floor(Number(lockRetryMs) || DEFAULT_LOCK_RETRY_MS));
  // Serialize every write through a promise chain: record() is called from
  // concurrent search completions; without the chain, two interleaved
  // read-modify-write cycles lose updates (arch-review P2-2). The body stays
  // synchronous (atomic tmp+rename); a cross-process mkdir lock directory
  // protects read-modify-write cycles between processes.
  let writeChain = Promise.resolve();

  function lockTimeoutError() {
    const err = new Error("history lock timeout");
    err.code = "ELOCKTIMEOUT";
    return err;
  }

  /** Move an expired lock directory aside atomically; never steal a fresh lock. */
  function reclaimStaleLock() {
    let info;
    try {
      info = statSync(lockDir);
    } catch (err) {
      if (err?.code === "ENOENT") return true;
      return false;
    }
    if (Date.now() - info.mtimeMs <= staleMs) return false;
    const aside = `${lockDir}.stale.${process.pid}.${++staleLockSeq}`;
    try {
      renameSync(lockDir, aside);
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
    if (Date.now() - moved.mtimeMs <= staleMs) {
      // Another process replaced the stale lock between stat and rename:
      // restore that fresh lock instead of deleting it.
      try {
        renameSync(aside, lockDir);
      } catch {
        // the active holder can keep its lock; a leftover aside dir is inert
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

  function releaseLock() {
    try {
      rmSync(lockDir, { recursive: true, force: true });
    } catch (err) {
      report("lock", err);
    }
  }

  /** Synchronous lock for first-use migration; critical section never awaits. */
  function withLockSync(fn) {
    const deadline = Date.now() + waitTimeoutMs;
    for (;;) {
      let acquired = false;
      try {
        mkdirSync(lockDir, { mode: 0o700 });
        acquired = true;
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
      }
      if (acquired) {
        try {
          return fn();
        } finally {
          releaseLock();
        }
      }
      if (reclaimStaleLock()) continue;
      if (Date.now() >= deadline) throw lockTimeoutError();
      sleepSync(Math.min(retryMs, Math.max(1, deadline - Date.now())));
    }
  }

  /** Async lock; fn runs synchronously and releases before the next await. */
  async function withLockAsync(fn) {
    const deadline = Date.now() + waitTimeoutMs;
    for (;;) {
      let acquired = false;
      try {
        mkdirSync(lockDir, { mode: 0o700 });
        acquired = true;
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
      }
      if (acquired) {
        try {
          return fn();
        } finally {
          releaseLock();
        }
      }
      if (reclaimStaleLock()) continue;
      if (Date.now() >= deadline) throw lockTimeoutError();
      await delay(Math.min(retryMs, Math.max(1, deadline - Date.now())));
    }
  }

  function readAll() {
    const source = existsSync(file())
      ? file()
      : legacyFile && existsSync(legacyFile)
        ? legacyFile
        : undefined;
    if (!source) return [];
    let raw;
    try {
      raw = readFileSync(source, "utf8");
    } catch (err) {
      report("read", err);
      return [];
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Do not echo the parser message: it can contain stored query text.
      report("read", new Error("history file is not valid JSON"));
      return [];
    }
    return Array.isArray(parsed) ? parsed : [];
  }

  function atomicWriteAll(list) {
    ensureDir(dir);
    const f = file();
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(list, null, 2), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, f);
  }

  /** Migrate an old cache/websearch/history.json on first use (best-effort). */
  function ensureMigratedSync() {
    if (!legacyFile || legacyFile === file()) return;
    if (!existsSync(legacyFile) || existsSync(file())) return;
    try {
      ensureDir(dir);
      withLockSync(() => {
        migrateLegacyHistory({ legacyFile, historyFile: file(), onError });
      });
    } catch (err) {
      report("migration", err);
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
              migrateLegacyHistory({ legacyFile, historyFile: file(), onError });
              const list = readAll();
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
      ensureMigratedSync();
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
