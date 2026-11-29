// tests/bundle-patch.test.js — the bundle patch must preserve the base web row.
//
// Loader patches replace an entry's `config` object wholesale
// (cordis-plugin-include applyPatches: last writer wins per top-level key),
// so overriding `searchProvider` on the `web` row also drops every key the
// base bundle set. Dropping `fetchProvider: http` leaves two usable fetch
// providers registered and `web_fetch` fails with WEB_PROVIDER_AMBIGUOUS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const PATCH = new URL("../cordis.patch.yml", import.meta.url);

/** Collect the keys of the `config:` block under the first `- id: <id>` row. */
function configKeys(text, id) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`);
  if (start === -1) return undefined;
  const keys = new Set();
  let inConfig = false;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^- /u.test(line)) break;
    if (/^\s+config:\s*$/u.test(line)) { inConfig = true; continue; }
    if (inConfig && /^\s{4}[A-Za-z]/u.test(line)) keys.add(line.trim().split(":")[0]);
  }
  return inConfig ? keys : undefined;
}

test("the web row override keeps fetchProvider alongside searchProvider", () => {
  const patch = readFileSync(PATCH, "utf8");
  const keys = configKeys(patch, "web");
  assert.ok(keys !== undefined, "the bundle patch must override the web row");
  assert.deepEqual([...keys].sort(), ["fetchProvider", "searchProvider"]);
  // Base composition values this row must preserve.
  assert.match(patch, /searchProvider: unified/u);
  assert.match(patch, /fetchProvider: http/u);
});

test("the plugin row is inserted without overriding its config", () => {
  const patch = readFileSync(PATCH, "utf8");
  assert.match(patch, /- insert:\s*\n\s+- id: dsh-websearch/u);
  assert.equal(configKeys(patch, "dsh-websearch"), undefined,
    "inserted rows carry no config override here");
});
