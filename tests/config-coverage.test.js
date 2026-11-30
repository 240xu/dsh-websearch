// tests/config-coverage.test.js — every Config field is reachable or accounted for.
//
// The provider reads 70 Config fields; a field that only exists in cordis.yml is
// invisible to users, which is what made "where is this option?" reports
// possible (#6 was a hidden button, the same class of defect). This gate fails
// when a new field is added without a description or without a home in the card.
//
// Run: node --test tests/config-coverage.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Config } from "../lib/index.js";

const CLIENT = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
const SHAPE = Config.dict ?? Config._def.shape;
const KEYS = Object.keys(SHAPE);
/** Backend ids the settings card knows about, taken from its own registry. */
const CARD_BACKENDS = new Set([...CLIENT.matchAll(/\{\s*id:\s*"([a-z0-9-]+)"/g)].map((m) => m[1]));

test("every Config field carries a description", () => {
  const missing = KEYS.filter((key) => {
    // The schema stores copy in meta: description feeds the host form, label is
    // the user-language name shown in the card.
    const description = SHAPE[key]?.meta?.description;
    return typeof description !== "string" || description.trim().length === 0;
  });
  assert.deepEqual(missing, [], `fields without a description: ${missing.join(", ")}`);
});

/**
 * Fields that are intentionally set from a profile rather than the card.
 * Each entry needs a reason: a field here is invisible to users.
 */
const CONFIG_ONLY = new Map([
  // Rotation across several private instances; the card edits searxngBaseURL.
  ["searxngBaseURLs", "multi-instance rotation, profile-only"],
  // Fan-out selection as a raw list; the card's per-backend toggles own this.
  ["enabledBackends", "derived from the per-backend toggles"],
  // Declarative custom backends (url + json pointers); needs a structured form.
  ["customBackends", "declarative list, needs a structured editor"],
  ["customBackendErrors", "diagnostic output of customBackends validation"],
]);

test("every Config field is read outside its own schema declaration", () => {
  // A field declared in the schema but never read is an inert setting — the
  // failure class reported in #7, where every value silently fell back to its
  // default. Strip the z.object({...}) block and require the key to appear in
  // the rest of the module.
  const index = readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
  const start = index.indexOf("export const Config = z.object({");
  assert.notEqual(start, -1, "Config declaration moved; update this gate");
  const end = index.indexOf("\n});", start);
  assert.notEqual(end, -1, "Config declaration end not found");
  const outside = index.slice(0, start) + index.slice(end);
  // The four per-backend families are read through template literals
  // (`enable${Cap}`, `${id}ApiKeyEnv`, `${id}BaseURL`, `${id}Model`), so a member
  // counts as read when its family template is present.
  const FAMILY_TEMPLATES = ["`enable${", "`${id}ApiKeyEnv`", "`${id}BaseURL`", "`${id}Model`"];
  const inert = KEYS.filter((key) => {
    if (outside.includes(key)) return false;
    if (familyBackendId(key) === undefined) return true;
    return !FAMILY_TEMPLATES.some((tpl) => outside.includes(tpl));
  });
  assert.deepEqual(inert, [], `Config fields read nowhere outside the schema: ${inert.join(", ")}`);
});

test("every Config field is either in the card or explicitly profile-only", () => {
  const unexplained = KEYS.filter((key) => !CLIENT.includes(key)
    && !CONFIG_ONLY.has(key)
    && familyBackendId(key) === undefined);
  assert.deepEqual(unexplained, [], `fields with no card control: ${unexplained.join(", ")}`);
});

test("every per-backend Config field belongs to a backend the card renders", () => {
  const orphans = [];
  for (const key of KEYS) {
    if (CONFIG_ONLY.has(key)) continue;
    const id = familyBackendId(key);
    if (id === undefined) continue;
    if (!CARD_BACKENDS.has(id)) orphans.push(`${key} -> ${id}`);
  }
  assert.deepEqual(orphans, [], `per-backend fields without a card row: ${orphans.join(", ")}`);
  assert.ok(CARD_BACKENDS.size >= 15, `card should know at least 15 backends, got ${CARD_BACKENDS.size}`);
});

/**
 * Map a Config key to the backend id it configures, for the four derived
 * families the card builds from its BACKENDS list.
 * @param {string} key - Config field name.
 * @returns {string|undefined} backend id, or undefined when the key is not per-backend.
 */
function familyBackendId(key) {
  // `readerBaseURL` matches the `<id>BaseURL` family by shape but configures the
  // fetch reader, not a search backend.
  if (key === "readerBaseURL") return undefined;
  if (key.startsWith("enable") && key.length > 6) return key.slice(6).toLowerCase();
  if (key.endsWith("ApiKeyEnv")) return key.slice(0, -"ApiKeyEnv".length);
  if (key.endsWith("BaseURL")) return key.slice(0, -"BaseURL".length);
  if (key.endsWith("Model")) return key.slice(0, -"Model".length);
  return undefined;
}
