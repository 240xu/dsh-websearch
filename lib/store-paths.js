// store-paths.js — host-compatible resolution of the plugin's persistent paths.
//
// Mirrors @deepseek-ai/dsh-home-paths: an explicit configured home wins over a
// non-blank DSH_HOME, which wins over <os home>/.dsh. Values are trimmed,
// supported tilde forms expand against the home, and the result is always an
// absolute normalized path. Cache and durable history live in separate roots:
//   <home>/cache/websearch/results/
//   <home>/storages/websearch/history.json

import os from "node:os";
import path from "node:path";

/**
 * Expand a leading `~`, `~/`, or `~\` against the supplied home directory.
 * Named-user forms such as `~alice/x` and other paths pass through unchanged.
 *
 * @param {string} value       configured path
 * @param {string} home        home directory used for expansion
 * @param {typeof path} [pathImpl] path flavor (defaults to the host platform)
 * @returns {string} expanded path
 */
export function expandHomePath(value, home, pathImpl = path) {
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return pathImpl.join(home, value.slice(2));
  }
  return value;
}

/** Return a trimmed non-empty string, or undefined for blank/missing values. */
function nonBlank(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Resolve the plugin's store paths using the host home-path precedence.
 *
 * @param {Record<string, string | undefined>} [env] environment (defaults to process.env)
 * @param {string} [fallbackHome] OS home used when no override is present (defaults to os.homedir())
 * @param {object} [options]
 * @param {string} [options.configuredHome] explicit home with highest precedence
 * @param {typeof path} [options.pathImpl] path flavor, injectable for Windows/POSIX tests
 * @returns {{home: string, cacheRoot: string, cacheDir: string, historyDir: string, historyFile: string}}
 */
export function resolveStorePaths(env = process.env, fallbackHome = os.homedir(), options = {}) {
  const pathImpl = options?.pathImpl ?? path;
  const configured = nonBlank(options?.configuredHome);
  const fromEnv = nonBlank(env?.DSH_HOME);
  const selected = configured ?? fromEnv ?? pathImpl.join(fallbackHome, ".dsh");
  const home = pathImpl.resolve(expandHomePath(selected, fallbackHome, pathImpl));
  const cacheRoot = pathImpl.join(home, "cache", "websearch");
  const cacheDir = pathImpl.join(cacheRoot, "results");
  const historyDir = pathImpl.join(home, "storages", "websearch");
  const historyFile = pathImpl.join(historyDir, "history.json");
  return { home, cacheRoot, cacheDir, historyDir, historyFile };
}
