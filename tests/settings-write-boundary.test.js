// tests/settings-write-boundary.test.js — the settings POST route accepts only
// card-editable fields, allows unsetting the enabledBackends override, and
// exposes structured code/field diagnostics.
//
// Fixtures only: no live host, network, or credentials.
//
// Run: node --test tests/settings-write-boundary.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { Config } from "../lib/index.js";
import * as settingsApi from "../lib/settings-api.js";
import { accounting } from "./lib/config-accounting.js";

const { registerSettingsRoutes } = settingsApi;

const ROW = [{
  ns: "dsh-websearch",
  value: { numResults: 8, enableExa: true },
  base: {}, user: {}, revision: 7, applies: "live",
}];

function harness({ mutate = async () => ({}), configDict = Config.dict } = {}) {
  let handler;
  const calls = [];
  registerSettingsRoutes({ register: (r) => { handler = r.handler; } }, {
    getConnection: () => ({ admit: () => ({}) }),
    getSettings: () => ({
      describe: () => ROW,
      mutate: async (...args) => { calls.push(args); return mutate(...args); },
    }),
    getConfig: () => ({ dict: configDict }),
  });

  const req = (body) => {
    const listeners = {};
    return {
      method: "POST", url: "/api/unified-search/settings",
      headers: { host: "127.0.0.1:3080", "content-type": "application/json" },
      on(event, fn) { (listeners[event] ??= []).push(fn); return this; },
      removeListener() { return this; },
      removeAllListeners() { return this; },
      resume() { return this; },
      listenerCount(event) { return listeners[event]?.length ?? 0; },
      emit() {
        const chunk = Buffer.from(JSON.stringify(body));
        for (const fn of [...(listeners.data ?? [])]) fn(chunk);
        for (const fn of [...(listeners.end ?? [])]) fn();
      },
    };
  };
  const res = () => ({
    writableEnded: false, code: 0, payload: null,
    writeHead(code) { this.code = code; return this; },
    setHeader() { return this; },
    end(text) {
      try { this.payload = JSON.parse(text); } catch { this.payload = text; }
      this.writableEnded = true;
      return this;
    },
  });
  return { handler, calls, req, res };
}

async function call(h, body) {
  const rq = h.req(body);
  const rs = h.res();
  h.handler(rq, rs);
  await new Promise(setImmediate);
  rq.emit();
  for (let i = 0; i < 50 && !rs.writableEnded; i++) await new Promise(setImmediate);
  return rs;
}

test("the server whitelist matches every field the settings card can edit", async () => {
  const api = await import("../lib/settings-api.js");
  assert.ok(Array.isArray(api.CARD_EDITABLE_FIELDS), "settings-api must export CARD_EDITABLE_FIELDS");
  const { card, family } = accounting();
  const expected = new Set([
    ...card,
    ...family.filter((field) => field.startsWith("enable")),
  ]);
  assert.deepEqual([...new Set(api.CARD_EDITABLE_FIELDS)].sort(), [...expected].sort());
  assert.equal(api.CARD_EDITABLE_FIELDS.includes("enabledBackends"), false,
    "enabledBackends is unset-only, not a settable card field");
});

test("POST searxngBaseURL is rejected with a structured field error", async () => {
  const h = harness();
  const r = await call(h, {
    expectedRevision: 7,
    ops: [{ op: "set", path: ["searxngBaseURL"], value: "https://evil.example/searxng" }],
  });
  assert.equal(r.code, 400);
  assert.equal(r.payload.ok, false);
  assert.equal(r.payload.code, "SETTINGS_FIELD_NOT_ALLOWED");
  assert.equal(r.payload.field, "searxngBaseURL");
  assert.match(String(r.payload.error), /searxngBaseURL/);
  assert.equal(h.calls.length, 0, "a profile-only field must not reach mutate");
});

test("every profile-only endpoint and model field is rejected before mutate", async () => {
  const { profileOnly } = accounting();
  assert.ok(profileOnly.length > 0, "accounting must expose profile-only fields");
  for (const field of profileOnly) {
    const h = harness();
    const value = field === "searxngBaseURLs" || field === "enabledBackends"
      ? ["https://evil.example/x"]
      : "https://evil.example/x";
    const r = await call(h, { expectedRevision: 7, ops: [{ op: "set", path: [field], value }] });
    assert.equal(r.code, 400, `${field} must be rejected`);
    assert.equal(r.payload.code, "SETTINGS_FIELD_NOT_ALLOWED", `${field} code`);
    assert.equal(r.payload.field, field, `${field} field`);
    assert.equal(h.calls.length, 0, `${field} must not reach mutate`);
  }
});

test("unset enabledBackends clears the override while set enabledBackends is refused", async () => {
  const clear = harness();
  const cleared = await call(clear, {
    expectedRevision: 7,
    ops: [{ op: "unset", path: ["enabledBackends"] }],
  });
  assert.equal(cleared.code, 200);
  assert.deepEqual(clear.calls[0][1], [{ op: "unset", path: ["enabledBackends"] }]);

  const set = harness();
  const refused = await call(set, {
    expectedRevision: 7,
    ops: [{ op: "set", path: ["enabledBackends"], value: ["exa"] }],
  });
  assert.equal(refused.code, 400);
  assert.equal(refused.payload.code, "SETTINGS_FIELD_NOT_ALLOWED");
  assert.equal(refused.payload.field, "enabledBackends");
  assert.equal(set.calls.length, 0);
});

test("card-editable fields from every category still save", async () => {
  const cases = [
    ["numResults", 9],
    ["intervention", "thorough"],
    ["recency", "week"],
    ["dedupStrategy", "url+title"],
    ["tavilySearchDepth", "advanced"],
    ["researchGuidance", true],
    ["readerBaseURL", "https://r.jina.ai"],
    ["includeDomains", "example.com"],
    ["customBackends", []],
    ["enableExa", false],
  ];
  for (const [field, value] of cases) {
    const h = harness();
    const r = await call(h, { expectedRevision: 7, ops: [{ op: "set", path: [field], value }] });
    assert.equal(r.code, 200, `${field} must remain writable`);
    assert.deepEqual(h.calls[0][1], [{ op: "set", path: [field], value }]);
  }
});

test("field validation errors carry stable code and field", async () => {
  const invalid = harness();
  const invalidRes = await call(invalid, {
    expectedRevision: 7,
    ops: [{ op: "set", path: ["numResults"], value: 1.5 }],
  });
  assert.equal(invalidRes.code, 400);
  assert.equal(invalidRes.payload.code, "SETTINGS_INVALID_VALUE");
  assert.equal(invalidRes.payload.field, "numResults");
  assert.match(String(invalidRes.payload.error), /invalid value for "numResults"/);

  const unknown = harness();
  const unknownRes = await call(unknown, {
    expectedRevision: 7,
    ops: [{ op: "set", path: ["evil"], value: 1 }],
  });
  assert.equal(unknownRes.code, 400);
  assert.equal(unknownRes.payload.code, "SETTINGS_UNKNOWN_FIELD");
  assert.equal(unknownRes.payload.field, "evil");
  assert.match(String(unknownRes.payload.error), /unknown settings field "evil"/);
});

test("host SettingsConflictError is classified by exception type, not message text", async () => {
  const h = harness({
    mutate: async () => {
      const err = new Error("revision raced");
      err.name = "SettingsConflictError";
      err.expected = 7;
      err.actual = 8;
      throw err;
    },
  });
  const r = await call(h, {
    expectedRevision: 7,
    ops: [{ op: "set", path: ["numResults"], value: 9 }],
  });
  assert.equal(r.code, 409);
  assert.equal(r.payload.code, "SETTINGS_CONFLICT");
});

test("host validation errors expose stable code and field from structured error metadata", async () => {
  const cases = [
    {
      label: "schemastery ValidationError path",
      make: () => {
        const err = new TypeError("$ numResults expected number but got 1.5");
        err.name = "ValidationError";
        err.options = { path: ["numResults"] };
        return err;
      },
      field: "numResults",
    },
    {
      label: "structured host code + field",
      make: () => Object.assign(new Error("field rejected"), {
        code: "SETTINGS_INVALID_FIELD",
        field: "readerBaseURL",
      }),
      field: "readerBaseURL",
    },
  ];
  for (const entry of cases) {
    const h = harness({ mutate: async () => { throw entry.make(); } });
    const r = await call(h, {
      expectedRevision: 7,
      ops: [{ op: "set", path: ["numResults"], value: 9 }],
    });
    assert.equal(r.code, 400, entry.label);
    assert.equal(r.payload.code, "SETTINGS_INVALID_VALUE", entry.label);
    assert.equal(r.payload.field, entry.field, entry.label);
  }
});

test("generic host write errors keep a stable code and sanitized message", async () => {
  const h = harness({ mutate: async () => { throw new Error("disk full"); } });
  const r = await call(h, {
    expectedRevision: 7,
    ops: [{ op: "unset", path: ["enableExa"] }],
  });
  assert.equal(r.code, 400);
  assert.equal(r.payload.code, "SETTINGS_WRITE_FAILED");
  assert.match(String(r.payload.error), /disk full/);
});
