// tests/lib/config-accounting.js — shared Config-field accounting.
//
// Both config-coverage.test.js (does every field have a home?) and
// docs-consistency.test.js (does the README state the same numbers?) need the
// same arithmetic. Duplicating it would let the two drift apart, which is
// exactly the failure this module exists to prevent.
//
// Run through the tests that import it.

import { readFileSync } from "node:fs";
import { Config } from "../../lib/index.js";

export const CLIENT = readFileSync(new URL("../../lib/client.js", import.meta.url), "utf8");
export const SHAPE = Config.dict ?? Config._def.shape;
export const KEYS = Object.keys(SHAPE);
/** Backend ids the settings card knows about, taken from its own registry. */
export const CARD_BACKENDS = new Set(
  [...CLIENT.matchAll(/\{\s*id:\s*"([a-z0-9-]+)"/g)].map((m) => m[1]),
);

const BACKEND_IDS = [
  "exa", "parallel", "ddg", "searxng", "brave", "tavily", "serper", "mojeek",
  "deepseek", "anthropic", "openai", "ark", "firecrawl", "tinyfish", "perplexity",
  // DeepSeek's direct web API family. Its credential reference is the existing
  // `deepseekApiKeyEnv` (one key serves both DeepSeek backends), so it owns no
  // `<id>ApiKeyEnv` field of its own; only the endpoint override is profile-only.
  "deepseekApi",
];

/**
 * Fields that are intentionally set from a profile rather than the card.
 * Each entry needs a reason: a field here is invisible to users.
 */
export const CONFIG_ONLY = new Map([
  // Rotation across several private instances. `searxngBaseURL` is profile-only
  // too (see the endpoint family below); README says how to switch instances.
  ["searxngBaseURLs", "multi-instance rotation, profile-only"],
  // Fan-out selection as a raw list; the card's per-backend toggles own this.
  ["enabledBackends", "derived from the per-backend toggles"],
  ["customBackendErrors", "diagnostic output of customBackends validation"],
  // Endpoint and model overrides are deployment facts: a private gateway, a proxy,
  // or a pinned model id. They stay in the profile so the card cannot point a
  // backend at an arbitrary host by accident.
  ...[...BACKEND_IDS].map((id) => [`${id}BaseURL`, "deployment endpoint override, profile-only"]),
  ...["deepseek", "anthropic", "openai", "ark"].map((id) => [`${id}Model`, "pinned model id, profile-only"]),
]);

/**
 * Map a Config key to the backend id it configures, for the four derived
 * families the card builds from its BACKENDS list.
 * @param {string} key - Config field name.
 * @returns {string|undefined} backend id, or undefined when the key is not per-backend.
 */
export function familyBackendId(key) {
  // `readerBaseURL` matches the `<id>BaseURL` family by shape but configures the
  // fetch reader, not a search backend.
  if (key === "readerBaseURL") return undefined;
  // Case is preserved: a camelCase backend id (`deepseekApi`) produces the same
  // spelling in its field names, and lowercasing here used to make the lookup
  // fail against the card's own list. Compare through cardKnows().
  if (key.startsWith("enable") && key.length > 6) return key.slice(6);
  if (key.endsWith("ApiKeyEnv")) return key.slice(0, -"ApiKeyEnv".length);
  if (key.endsWith("BaseURL")) return key.slice(0, -"BaseURL".length);
  if (key.endsWith("Model")) return key.slice(0, -"Model".length);
  return undefined;
}

/**
 * Does the card's own backend list contain this id?
 *
 * Ids are written exactly as the registry spells them, so `deepseekApi` and
 * `deepseekapi` name the same backend here; only case differs, never letters.
 * @param {string} id - backend id from a Config key.
 * @param {Set<string>} [backends] - card ids.
 * @returns {boolean}
 */
export function cardKnows(id, backends = CARD_BACKENDS) {
  if (backends.has(id)) return true;
  const lower = id.toLowerCase();
  for (const candidate of backends) if (candidate.toLowerCase() === lower) return true;
  return false;
}

/**
 * Does the card render a control for this field?
 *
 * A control both reads the value and writes it back. A bare mention — the field
 * name appearing in another control's `disabled` expression — is not a control.
 * @param {string} field - Config field name.
 * @param {string} [source] - card source to inspect.
 * @returns {boolean} true when the card reads and writes it.
 */
export function hasControl(field, source = CLIENT) {
  const reads = source.includes(`selVal("${field}"`)
    || source.includes(`stagedText("${field}"`)
    || source.includes(`state.value.${field}`);
  const writes = source.includes(`edit("${field}"`) || source.includes(`editKey("${field}"`);
  return reads && writes;
}

/**
 * Which per-backend family a key belongs to, and whether the card builds it.
 * @param {string} key - Config field name.
 * @param {string} [source] - card source to inspect.
 * @returns {{family: string, wired: boolean} | undefined} family evidence.
 */
export function familyOf(key, source = CLIENT) {
  const id = familyBackendId(key);
  if (id === undefined) return undefined;
  if (key.startsWith("enable")) {
    const wired = source.includes("toggleField(") && source.includes('"wsc-backend-"') && cardKnows(id);
    return { family: "enable", wired };
  }
  if (key.endsWith("ApiKeyEnv")) {
    const buildsKeyInput = /id: "wsc-key-" \+ b\.keyEnv|"wsc-key-" \+ \w+\.keyEnv/.test(source);
    return { family: "ApiKeyEnv", wired: buildsKeyInput && cardKnows(id) };
  }
  return { family: key.endsWith("BaseURL") ? "BaseURL" : "Model", wired: false };
}

/**
 * How every Config field is accounted for.
 * @returns {{total: number, card: string[], family: string[], profileOnly: string[], unexplained: string[]}}
 */
export function accounting() {
  const card = [];
  const family = [];
  const profileOnly = [];
  const unexplained = [];
  for (const key of KEYS) {
    if (CONFIG_ONLY.has(key)) { profileOnly.push(key); continue; }
    if (hasControl(key)) { card.push(key); continue; }
    const evidence = familyOf(key);
    if (evidence?.wired === true) { family.push(key); continue; }
    unexplained.push(`${key}${evidence === undefined ? "" : ` (${evidence.family} family not wired)`}`);
  }
  return { total: KEYS.length, card, family, profileOnly, unexplained };
}
