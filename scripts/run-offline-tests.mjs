#!/usr/bin/env node
/**
 * Offline validation gate for @240xu/dsh-websearch.
 *
 * Creates an isolated temporary DSH_HOME/TMPDIR, installs the offline network
 * guard through NODE_OPTIONS (so spawned test children inherit it), runs the
 * guard self-test, then runs every `tests/*.test.js` file. Network-related
 * environment variables are cleared and NO_PROXY is pinned to loopback so the
 * result does not depend on the host's proxy or egress configuration.
 *
 * Usage:
 *   npm run test:offline
 *   node scripts/run-offline-tests.mjs --selftest-only
 *   node scripts/run-offline-tests.mjs --skip-pack
 *
 * @module scripts/run-offline-tests
 */

import { spawn } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD_URL = pathToFileURL(join(ROOT, "scripts", "offline-network-guard.mjs")).href;
const SELFTEST = join(ROOT, "scripts", "offline-guard-selftest.mjs");
const PROXY_KEYS = [
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
  "http_proxy", "https_proxy", "all_proxy",
  "DSH_EGRESS_FORWARDER", "DSH_EGRESS_FORWARDER_PROXY", "DSH_EGRESS_HOST_PROXY",
];

/**
 * Append the guard preload to an existing NODE_OPTIONS value once.
 * @param {string | undefined} existing
 * @returns {string}
 */
function withGuardPreload(existing) {
  if (typeof existing === "string" && existing.includes(GUARD_URL)) return existing;
  return [existing, `--import=${GUARD_URL}`].filter(Boolean).join(" ");
}

/**
 * Spawn a Node child and capture/stream its output.
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @param {{ stream?: boolean }} [options]
 * @returns {Promise<{ code: number | null, signal: string | null, elapsedMs: number, stdout: string, stderr: string }>}
 */
function runNode(args, env, options = {}) {
  const { stream = true } = options;
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout.on("data", (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutChunks.push(buffer);
      if (stream) process.stdout.write(buffer);
    });
    child.stderr.on("data", (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stderrChunks.push(buffer);
      if (stream) process.stderr.write(buffer);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({
      code,
      signal,
      elapsedMs: Date.now() - started,
      stdout: Buffer.concat(stdoutChunks).toString("utf8"),
      stderr: Buffer.concat(stderrChunks).toString("utf8"),
    }));
  });
}

/**
 * Build the isolated test environment.
 * @param {{ tempRoot: string, dshHome: string, tempDir: string, logPath: string }} roots
 * @param {{ log?: boolean }} [options]
 * @returns {NodeJS.ProcessEnv}
 */
function buildEnv(roots, options = {}) {
  const env = { ...process.env };
  for (const key of PROXY_KEYS) delete env[key];
  env.NO_PROXY = "127.0.0.1,localhost,::1";
  env.no_proxy = env.NO_PROXY;
  env.DSH_HOME = roots.dshHome;
  env.TMPDIR = roots.tempDir;
  env.TMP = roots.tempDir;
  env.TEMP = roots.tempDir;
  env.NODE_OPTIONS = withGuardPreload(env.NODE_OPTIONS);
  env.DSH_OFFLINE_GUARD = "1";
  if (options.log === true) env.DSH_OFFLINE_GUARD_LOG = roots.logPath;
  else delete env.DSH_OFFLINE_GUARD_LOG;
  return env;
}

/**
 * Read and aggregate blocked-attempt log lines written by guard processes.
 * @param {string} logPath
 * @param {string} root
 * @returns {Array<{ kind: string, target: string, count: number, scripts: string[] }>}
 */
function readBlockedAttempts(logPath, root) {
  if (!existsSync(logPath)) return [];
  const groups = new Map();
  for (const line of readFileSync(logPath, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const key = `${entry.kind}\u0000${entry.target}`;
    if (!groups.has(key)) groups.set(key, { kind: entry.kind, target: entry.target, count: 0, scripts: new Set() });
    const group = groups.get(key);
    group.count += 1;
    if (typeof entry.script === "string" && entry.script !== "") {
      const full = resolve(entry.script);
      group.scripts.add(full.startsWith(root) ? relative(root, full) : entry.script);
    }
  }
  return [...groups.values()].map((group) => ({
    kind: group.kind,
    target: group.target,
    count: group.count,
    scripts: [...group.scripts].sort(),
  }));
}

async function main() {
  const selftestOnly = process.argv.includes("--selftest-only");
  const skipPack = process.argv.includes("--skip-pack") || selftestOnly;
  const testFiles = readdirSync(join(ROOT, "tests"))
    .filter((name) => name.endsWith(".test.js"))
    .sort()
    .map((name) => join("tests", name));
  if (testFiles.length === 0) throw new Error("no tests/*.test.js files found");

  const tempRoot = mkdtempSync(join(tmpdir(), "dsh-websearch-offline-"));
  const roots = {
    tempRoot,
    dshHome: join(tempRoot, "dsh-home"),
    tempDir: join(tempRoot, "tmp"),
    logPath: join(tempRoot, "blocked.jsonl"),
  };
  mkdirSync(roots.dshHome, { recursive: true });
  mkdirSync(roots.tempDir, { recursive: true });

  let exitCode = 0;
  try {
    const selftestEnv = buildEnv(roots, { log: false });
    const selftest = await runNode([SELFTEST], selftestEnv, { stream: false });
    let selftestReport = null;
    try {
      selftestReport = JSON.parse(selftest.stdout);
    } catch {
      selftestReport = null;
    }
    const selftestChecks = Array.isArray(selftestReport?.checks) ? selftestReport.checks : [];
    const passedChecks = selftestChecks.filter((entry) => entry.ok === true).length;
    if (selftest.code !== 0 || selftestReport?.ok !== true) {
      process.stderr.write(selftest.stdout);
      process.stderr.write(selftest.stderr);
      console.error(`offline guard self-test failed (exit ${selftest.code}, signal ${selftest.signal})`);
      exitCode = selftest.code !== 0 && selftest.code !== null ? selftest.code : 1;
    } else {
      console.log(
        `offline guard self-test: ${passedChecks}/${selftestChecks.length} checks passed `
        + `(external blocked, loopback + Unix sockets allowed, child inheritance and DSH_OFFLINE_GUARD=0 verified)`,
      );
    }

    if (exitCode === 0 && !selftestOnly) {
      const testEnv = buildEnv(roots, { log: true });
      const started = Date.now();
      const run = await runNode(["--test", ...testFiles], testEnv, { stream: true });
      const elapsedMs = Date.now() - started;
      const combined = `${run.stdout}\n${run.stderr}`;
      const numberAfter = (label) => {
        const match = new RegExp(`ℹ ${label} (\\d+)`).exec(combined);
        return match === null ? undefined : Number(match[1]);
      };
      const durationMatch = /ℹ duration_ms ([\d.]+)/.exec(combined);
      const tests = numberAfter("tests");
      const pass = numberAfter("pass");
      const fail = numberAfter("fail");
      const durationMs = durationMatch === null ? undefined : Number(durationMatch[1]);
      console.log(
        `offline gate summary: files=${testFiles.length} tests=${tests ?? "?"} pass=${pass ?? "?"} `
        + `fail=${fail ?? "?"} duration_ms=${durationMs ?? "?"} elapsed_ms=${elapsedMs} exit=${run.code}`,
      );

      const blocked = readBlockedAttempts(roots.logPath, ROOT);
      if (blocked.length === 0) {
        console.log("offline guard: no blocked external network attempts during tests");
      } else {
        const total = blocked.reduce((sum, entry) => sum + entry.count, 0);
        console.log(
          `offline guard: ${total} external network API call(s) blocked during tests `
          + "(rejected at API entry before socket/DNS; a test may still pass through its own fail-open or abort path):",
        );
        for (const entry of blocked) {
          console.log(`  - ${entry.kind} ${entry.target} x${entry.count}`
            + (entry.scripts.length > 0 ? ` (${entry.scripts.join(", ")})` : ""));
        }
      }
      if (run.code !== 0) {
        console.error(`offline gate failed: node --test exited ${run.code} (signal ${run.signal})`);
        exitCode = run.code !== null ? run.code : 1;
      }
    }

    if (exitCode === 0 && !skipPack) {
      const packScript = join(ROOT, "scripts", "check-package-offline.mjs");
      const pack = await runNode([packScript], buildEnv(roots, { log: false }), { stream: false });
      if (pack.code !== 0) {
        process.stderr.write(pack.stdout);
        process.stderr.write(pack.stderr);
        console.error(`offline package check failed (exit ${pack.code}, signal ${pack.signal})`);
        exitCode = pack.code !== null ? pack.code : 1;
      } else {
        for (const line of pack.stdout.trim().split("\n")) {
          if (line !== "") console.log(line);
        }
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
  process.exitCode = exitCode;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
