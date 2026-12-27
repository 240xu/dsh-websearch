#!/usr/bin/env node
/**
 * Offline package check for @240xu/dsh-websearch.
 *
 * Packs the current tree with `npm pack --offline` under the offline network
 * guard, verifies the tarball contains only the published files (no tests,
 * scripts, g5, eval, webcheck, or docs/releases), extracts it to a temporary
 * directory, links the existing workspace `node_modules` for peer resolution
 * (no install), and imports the Node entry points plus the browser client entry
 * under Node with a minimal loader stub. Any blocked network attempt fails the
 * check.
 *
 * Usage: npm run test:offline:pack
 *
 * @module scripts/check-package-offline
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD_URL = pathToFileURL(join(ROOT, "scripts", "offline-network-guard.mjs")).href;
const PROXY_KEYS = [
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
  "http_proxy", "https_proxy", "all_proxy",
  "DSH_EGRESS_FORWARDER", "DSH_EGRESS_FORWARDER_PROXY", "DSH_EGRESS_HOST_PROXY",
];
const ALLOWED_TOP_LEVEL = new Set([
  "lib", "assets", "icon.png", "examples", "CHANGELOG.md", "README.md", "README.zh-CN.md", "LICENSE",
  "cordis.patch.yml", "package.json",
]);
const FORBIDDEN_TOP_LEVEL = new Set(["tests", "scripts", "g5", "eval", "webcheck", "docs"]);
const REQUIRED_ENTRIES = [
  "package/package.json",
  "package/lib/index.js",
  "package/lib/client.js",
  "package/icon.png",
  "package/assets/brand/banner-en.webp",
  "package/assets/brand/banner-zh.webp",
  "package/cordis.patch.yml",
  "package/README.md",
  "package/README.zh-CN.md",
  "package/CHANGELOG.md",
  "package/LICENSE",
];

/**
 * Append the guard preload to NODE_OPTIONS once.
 * @param {string | undefined} existing
 * @returns {string}
 */
function withGuardPreload(existing) {
  if (typeof existing === "string" && existing.includes(GUARD_URL)) return existing;
  return [existing, `--import=${GUARD_URL}`].filter(Boolean).join(" ");
}

/**
 * Spawn a command and capture output.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string, env: NodeJS.ProcessEnv }} options
 * @returns {Promise<{ code: number | null, signal: string | null, stdout: string, stderr: string }>}
 */
function run(command, args, options) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code, signal) => resolvePromise({ code, signal, stdout, stderr }));
  });
}

/**
 * Parse guard blocked-attempt log lines.
 * @param {string} logPath
 * @returns {Array<{ kind: string, target: string }>}
 */
function readBlocked(logPath) {
  if (!existsSync(logPath)) return [];
  const entries = [];
  for (const line of readFileSync(logPath, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      entries.push({ kind: "unparsed", target: line.slice(0, 120) });
    }
  }
  return entries;
}

async function main() {
  const tempRoot = mkdtempSync(join(tmpdir(), "dsh-websearch-pack-offline-"));
  const packDir = join(tempRoot, "pack");
  const extractDir = join(tempRoot, "extract");
  const npmCache = join(tempRoot, "npm-cache");
  const dshHome = join(tempRoot, "dsh-home");
  const tempDir = join(tempRoot, "tmp");
  const npmrc = join(tempRoot, "empty.npmrc");
  const guardLog = join(tempRoot, "pack-guard.jsonl");
  for (const dir of [packDir, extractDir, npmCache, dshHome, tempDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(npmrc, "");

  const env = { ...process.env };
  for (const key of PROXY_KEYS) delete env[key];
  env.NO_PROXY = "127.0.0.1,localhost,::1";
  env.no_proxy = env.NO_PROXY;
  env.TMPDIR = tempDir;
  env.TMP = tempDir;
  env.TEMP = tempDir;
  env.DSH_HOME = dshHome;
  env.DSH_OFFLINE_GUARD = "1";
  env.DSH_OFFLINE_GUARD_LOG = guardLog;
  env.NODE_OPTIONS = withGuardPreload(env.NODE_OPTIONS);
  env.npm_config_cache = npmCache;
  env.npm_config_offline = "true";
  env.npm_config_ignore_scripts = "true";
  env.npm_config_update_notifier = "false";
  env.npm_config_audit = "false";
  env.npm_config_fund = "false";
  env.npm_config_userconfig = npmrc;

  try {
    const packStarted = Date.now();
    const packed = await run(
      process.platform === "win32" ? "npm.cmd" : "npm",
      ["pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", packDir],
      { cwd: ROOT, env },
    );
    if (packed.code !== 0) {
      throw new Error(`npm pack failed (exit ${packed.code}, signal ${packed.signal}):\n${packed.stderr || packed.stdout}`);
    }
    let packInfo;
    try {
      const parsed = JSON.parse(packed.stdout);
      packInfo = Array.isArray(parsed) ? parsed[0] : parsed;
    } catch {
      throw new Error(`npm pack did not print JSON:\n${packed.stdout}\n${packed.stderr}`);
    }
    const tarball = join(packDir, packInfo.filename);
    if (!existsSync(tarball)) throw new Error(`npm pack reported ${packInfo.filename}, but it is missing`);
    const tarballBytes = readFileSync(tarball);
    const sha512 = createHash("sha512").update(tarballBytes).digest("base64");
    console.log(`offline pack: ${packInfo.filename} (${tarballBytes.length} bytes, sha512-${sha512}, ${Date.now() - packStarted}ms)`);

    const listed = spawnSync("tar", ["-tzf", tarball], { encoding: "utf8" });
    if (listed.status !== 0) throw new Error(`tar -tzf failed: ${listed.stderr}`);
    const entries = listed.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
    const violations = [];
    const topLevel = new Set();
    for (const entry of entries) {
      if (!entry.startsWith("package/")) {
        violations.push(`entry outside package/: ${entry}`);
        continue;
      }
      const relativeEntry = entry.slice("package/".length);
      if (relativeEntry === "") continue;
      if (relativeEntry.split("/").includes("..") || relativeEntry.startsWith("/")) {
        violations.push(`unsafe entry path: ${entry}`);
      }
      const top = relativeEntry.replace(/\/+$/, "").split("/")[0];
      topLevel.add(top);
      if (FORBIDDEN_TOP_LEVEL.has(top)) violations.push(`forbidden top-level path: ${entry}`);
      else if (!ALLOWED_TOP_LEVEL.has(top)) violations.push(`unexpected top-level path: ${entry}`);
    }
    for (const required of REQUIRED_ENTRIES) {
      if (!entries.includes(required)) violations.push(`missing required entry: ${required}`);
    }
    if (entries.some((entry) => entry.startsWith("package/docs/releases/"))) {
      violations.push("docs/releases/ leaked into the tarball");
    }
    const forbiddenHits = entries.filter((entry) => {
      const top = entry.slice("package/".length).split("/")[0];
      return FORBIDDEN_TOP_LEVEL.has(top);
    });
    console.log(`offline pack: entries=${entries.length} top-level=${[...topLevel].sort().join(",")} forbidden=${forbiddenHits.length}`);
    if (violations.length > 0) throw new Error(`tarball checks failed:\n${violations.join("\n")}`);

    const extracted = spawnSync("tar", ["-xzf", tarball, "-C", extractDir], { encoding: "utf8" });
    if (extracted.status !== 0) throw new Error(`tar -xzf failed: ${extracted.stderr}`);
    const packageDir = join(extractDir, "package");
    const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
    const exportTargets = [];
    for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
      if (typeof target === "string") exportTargets.push([subpath, target]);
      else if (target && typeof target === "object") {
        for (const [condition, value] of Object.entries(target)) {
          if (typeof value === "string") exportTargets.push([`${subpath}:${condition}`, value]);
        }
      }
    }
    for (const [subpath, target] of exportTargets) {
      if (target === "./package.json") continue;
      const resolved = join(packageDir, target);
      if (!existsSync(resolved)) throw new Error(`exports["${subpath}"] points at missing file ${target}`);
    }
    if (typeof pkg.main === "string" && !existsSync(join(packageDir, pkg.main))) {
      throw new Error(`main points at missing file ${pkg.main}`);
    }
    const bundlePatch = pkg.dsh?.bundle?.patch;
    if (typeof bundlePatch === "string" && !existsSync(join(packageDir, bundlePatch))) {
      throw new Error(`dsh.bundle.patch points at missing file ${bundlePatch}`);
    }

    // Resolve peers from the existing workspace environment; never install.
    symlinkSync(join(ROOT, "node_modules"), join(packageDir, "node_modules"), "dir");

    const checkScript = join(packageDir, ".offline-import-check.mjs");
    writeFileSync(checkScript, `
import assert from "node:assert/strict";

const registered = [];
globalThis.window = {
  __ModuleLoader__: {
    load(entry) { registered.push(entry?.id ?? null); },
  },
};

const main = await import("@240xu/dsh-websearch");
assert.equal(typeof main.apply, "function", "main export must expose apply()");
assert.equal(main.name, "unified-search", "main export must expose the plugin name");
assert.ok(Array.isArray(main.inject) && main.inject.includes("web"), "main export must inject web");
assert.ok(main.BACKENDS && typeof main.BACKENDS.exa === "object", "backend registry must load");

for (const modulePath of [
  "./lib/provider.js",
  "./lib/web-fetch.js",
  "./lib/history.js",
  "./lib/settings-api.js",
  "./lib/util/egress-fetch.js",
  "./lib/util/endpoint-dns.js",
]) {
  const loaded = await import(new URL(modulePath, import.meta.url));
  assert.ok(Object.keys(loaded).length > 0, modulePath + " must expose exports");
}

const beforeClient = registered.length;
const client = await import("@240xu/dsh-websearch/client");
assert.equal(registered.length, beforeClient + 1, "client entry must register with the module loader");
assert.equal(registered.at(-1), "@240xu/dsh-websearch", "client entry must register under the package id");
assert.ok(client !== undefined);

console.log(JSON.stringify({
  ok: true,
  mainExports: Object.keys(main).length,
  keyModules: 6,
  clientRegistered: registered.at(-1),
}));
`, "utf8");

    const importCheck = await run(process.execPath, [checkScript], { cwd: packageDir, env });
    if (importCheck.code !== 0) {
      throw new Error(`offline module import failed (exit ${importCheck.code}, signal ${importCheck.signal}):\n${importCheck.stderr || importCheck.stdout}`);
    }
    const importReport = JSON.parse(importCheck.stdout.trim());
    console.log(
      `offline pack: static Node imports OK (main exports=${importReport.mainExports}, `
      + `key modules=${importReport.keyModules}, client=${importReport.clientRegistered})`,
    );

    const blocked = readBlocked(guardLog);
    if (blocked.length > 0) {
      throw new Error(`blocked network attempts during offline packing/loading: ${blocked.map((entry) => `${entry.kind} ${entry.target}`).join("; ")}`);
    }
    console.log("offline pack: OK (no network attempts; tarball excludes tests/scripts/g5/eval/webcheck/docs)");
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
