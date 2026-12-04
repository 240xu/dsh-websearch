// tests/config-coverage.test.js — every Config field is reachable or accounted for.
//
// A field that only exists in cordis.yml is invisible to users, which is what
// made "where is this option?" reports possible (#6 was a hidden button, the
// same class of defect). This gate fails when a new field is added without a
// description or without a home in the card.
//
// The arithmetic lives in lib/config-accounting.js so docs-consistency.test.js
// can assert that the README states the same numbers.
//
// Run: node --test tests/config-coverage.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CLIENT, SHAPE, KEYS, CARD_BACKENDS, CONFIG_ONLY,
  cardKnows, hasControl, familyOf, familyBackendId, accounting,
} from "./lib/config-accounting.js";

test("every Config field carries a description", () => {
  const missing = KEYS.filter((key) => {
    // The schema stores copy in meta: description feeds the host form, label is
    // the user-language name shown in the card.
    const description = SHAPE[key]?.meta?.description;
    return typeof description !== "string" || description.trim().length === 0;
  });
  assert.deepEqual(missing, [], `fields without a description: ${missing.join(", ")}`);
});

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

test("every Config field has a control, a wired backend family, or a documented reason", () => {
  const { unexplained } = accounting();
  assert.deepEqual(unexplained, [], `fields with no card control: ${unexplained.join(", ")}`);
});

test("the control check rejects every partial shape, on injected sources", () => {
  // Guard the gate itself against the regression it was written for: a field
  // mentioned in another control's `disabled:` expression must not count. The
  // sources are synthetic so this test cannot be satisfied by the real client
  // happening to lack the field.
  assert.equal(hasControl("readerFallback", 'disabled: selVal("readerFallback", "false") !== "true"'), false,
    "mention-only must fail");
  assert.equal(hasControl("x", 'selVal("x", "0")'), false, "a read without a write must fail");
  assert.equal(hasControl("x", 'card.edit("x", v)'), false, "a write without a read must fail");
  assert.equal(hasControl("x", 'selVal("x", "0") ... card.edit("x", v)'), true, "read + write passes");
  assert.equal(hasControl("readerBaseURL"), true, "the real control passes");
  assert.equal(hasControl("searxngBaseURLs"), false, "a profile-only field does not");
});

test("a new per-backend field cannot be waved through by a substring", () => {
  // The 2.38 gate accepted any `*Model`/`*BaseURL` because the marker was the bare
  // substring "model"/"baseURL" — which appears in an English hint.
  const hintOnly = '... "affects the model" ...';
  assert.equal(familyOf("braveModel", hintOnly).wired, false, "a model family is never wired");
  assert.equal(familyOf("anythingBaseURL", hintOnly).wired, false, "a baseURL family is never wired");
  assert.equal(familyOf("enableExa", 'toggleField("exa") ... "wsc-backend-"').wired, true, "a rendered toggle is wired");
  assert.equal(familyOf("enableExa", hintOnly).wired, false, "a toggle needs the registry id");
  assert.equal(familyOf("exaApiKeyEnv", 'id: "wsc-key-" + b.keyEnv').wired, true, "the key input is wired");
});

test("a CONFIG_ONLY entry must really have no control", () => {
  for (const key of CONFIG_ONLY.keys()) {
    assert.equal(hasControl(key), false, `${key} is listed profile-only but has a card control`);
  }
});

test("every per-backend Config field belongs to a backend the card renders", () => {
  const orphans = [];
  for (const key of KEYS) {
    if (CONFIG_ONLY.has(key)) continue;
    const id = familyBackendId(key);
    if (id === undefined) continue;
    if (!cardKnows(id)) orphans.push(`${key} -> ${id}`);
  }
  assert.deepEqual(orphans, [], `per-backend fields without a card row: ${orphans.join(", ")}`);
  assert.ok(CARD_BACKENDS.size >= 15, `card should know at least 15 backends, got ${CARD_BACKENDS.size}`);
});

test("the accounting adds up and leaves nothing unclassified", () => {
  const { total, card, family, profileOnly, unexplained } = accounting();
  assert.equal(card.length + family.length + profileOnly.length, total);
  assert.equal(unexplained.length, 0);
  assert.equal(CLIENT.length > 0, true);
});
