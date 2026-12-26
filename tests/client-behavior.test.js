// tests/client-behavior.test.js — behaviour-level coverage for lib/client.js.
//
// client.js is a `window.__ModuleLoader__` factory whose controllers live in a
// closure. The older source-level assertions (assert.match(src, ...)) could only
// pin text, so any refactor that moved code broke them without changing
// behaviour, and they could not catch a behaviour regression at all. These tests
// boot the real module under a fake window and drive the real controllers
// through the props the settings slot receives, so they observe what the card
// actually does: staged state, the POST body it sends, and the projection it
// publishes.
//
// Run: node --test tests/client-behavior.test.js

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { captureGlobals, nextTurn, waitForCredentials, waitForReady, waitForSnapshot, withGlobal } from "./lib/client-fixtures.js";

const CLIENT = new URL("../lib/client.js", import.meta.url);
const globals = captureGlobals("fetch", "document");
afterEach(() => globals.restore());

/** Boot the module factory with a stubbed window and the two react faces. */
function loadModule() {
  const src = readFileSync(CLIENT, "utf8");
  let captured;
  const fakeWindow = {
    __ModuleLoader__: { load: (entry) => { captured = entry; } },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
  };
  // eslint-disable-next-line no-new-func
  new Function("window", "CustomEvent", src)(fakeWindow, class {});
  return captured.factory((name) => {
    if (name === "react/jsx-runtime") {
      return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol("Fragment") };
    }
    if (name === "react") return {
      createElement: (type, props) => ({ type, props }),
      useEffect: (fn) => { fn(); },
      useRef: (initial) => ({ current: initial }),
      // The card keeps discovery progress in component state; the render
      // harness re-renders only when it asks to, so a setter that records the
      // value is enough to render the same projection the browser would.
      useState: (initial) => {
        const cell = { value: initial };
        return [cell.value, (next) => {
          cell.value = typeof next === "function" ? next(cell.value) : next;
        }];
      },
    };
    throw new Error(`unexpected require: ${name}`);
  });
}

/**
 * Boot one real controller through apply(), returning the slot props the
 * settings section would receive.
 * @param {object} [options]
 * @param {object} [options.settings] initial settings document returned by GET
 * @param {(req: object) => object} [options.onWrite] reply for a POST
 */
function bootCard(options = {}) {
  const module = loadModule();
  const sections = [];
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    requests.push({ method, url: String(url), body: init.body });
    const reply = method === "POST"
      ? (options.onWrite ? options.onWrite({ method, url: String(url), body: init.body }) : { ok: true })
      : (options.settings ?? { ok: true, writable: true, value: { numResults: 8, enableBrave: true }, base: {}, user: {}, revision: 1 });
    return { ok: true, status: 200, json: async () => reply };
  };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    // The controller reads `ctx.get("connection")` / `ctx.get("remote")`; a
    // constant undefined would silently disable credential writes and make any
    // test that exercises them pass with nothing written.
    get: (name) => (name === "connection" ? options.connection : name === "remote" ? options.remote : undefined),
    slots: {
      inject: (_name, fn) => { sections.push(fn?.()); },
      register: (desc, component) => { sections.push({ ...desc, component }); return () => {}; },
    },
    remote: options.remote ?? { $on: () => () => {} },
  };
  module.apply(ctx);
  const section = sections.find((entry) => entry && typeof entry.inject === "function");
  const props = section.inject();
  const component = section.component;
  const store = props.hooks.unifiedSearchCard;
  /** Last write the card issued, parsed. */
  const lastWrite = () => {
    const post = [...requests].reverse().find((r) => r.method === "POST");
    return post === undefined ? undefined : JSON.parse(post.body);
  };
  return { props, store, component, requests, lastWrite };
}

test("editing a field stages it and updates the published projection", () => {
  const { props, store } = bootCard();
  props.edit("numResults", "3");
  const snap = store.getSnapshot();
  assert.equal(snap.stagedCount, 1, "the edit must reach the published projection");
  assert.equal(snap.savedAt, 0, "editing must clear the saved indicator");
});

test("a blank key draft never stages, so the Save button drains", () => {
  const { props, store } = bootCard();
  props.editKey("BRAVE_API_KEY", "sk-live");
  assert.equal(store.getSnapshot().stagedCount, 1);
  props.editKey("BRAVE_API_KEY", "   ");
  assert.equal(store.getSnapshot().stagedCount, 0, "whitespace-only drafts must not stay staged");
});

test("reset drops the staged edit without touching the stored value", () => {
  const { props, store, requests } = bootCard();
  props.edit("numResults", "3");
  props.reset("numResults");
  assert.equal(store.getSnapshot().stagedCount, 0);
  assert.equal(requests.filter((r) => r.method === "POST").length, 0, "reset must not write");
});

test("save sends one batched set op and clears the staged text", async () => {
  const { props, store, component, lastWrite } = bootCard();
  props.edit("numResults", "3");
  await props.save();
  const write = lastWrite();
  assert.deepEqual(write.ops, [{ op: "set", path: ["numResults"], value: 3 }]);
  const snap = store.getSnapshot();
  assert.equal(snap.stagedCount, 0);
  assert.ok(snap.savedAt > 0, "a successful save records when it happened");
});

test("breaker number fields are posted as numbers and accept zero cooldown", async () => {
  const { props, store, lastWrite } = bootCard({
    settings: {
      ok: true, writable: true,
      value: { breakerThreshold: 3, breakerCooldownMs: 60000 },
      base: {}, user: {}, revision: 1,
    },
  });
  props.edit("breakerThreshold", "5");
  props.edit("breakerCooldownMs", "0");
  await props.save();
  assert.deepEqual(lastWrite().ops, [
    { op: "set", path: ["breakerThreshold"], value: 5 },
    { op: "set", path: ["breakerCooldownMs"], value: 0 },
  ]);
  assert.deepEqual(store.getSnapshot().failedFields, [], "a valid numeric draft must not be rejected client-side");
});

test("a failed write keeps the staged text and reports the failure", async () => {
  const { props, store } = bootCard({ onWrite: () => ({ ok: false, code: "SETTINGS_CONFLICT" }) });
  props.edit("numResults", "3");
  await props.save();
  const snap = store.getSnapshot();
  assert.equal(snap.stagedCount, 1, "a rejected save must not discard the user's edit");
  assert.equal(snap.failed, true);
  assert.equal(snap.conflict, true, "SETTINGS_CONFLICT must be classified, not echoed");
});

test("discard drops every staged edit and clears the failure state", () => {
  const { props, store } = bootCard();
  props.edit("numResults", "3");
  props.editKey("BRAVE_API_KEY", "sk-live");
  props.discard();
  const snap = store.getSnapshot();
  assert.equal(snap.stagedCount, 0);
  assert.equal(snap.failed, false);
  assert.equal(snap.conflict, false);
});

test("a second save while one is in flight is a no-op, not a double write", async () => {
  const { props, requests } = bootCard();
  props.edit("numResults", "3");
  const first = props.save();
  // Double-clicking Save must not send two writes for the same edit.
  const second = props.save();
  await Promise.all([first, second]);
  const posts = requests.filter((r) => r.method === "POST");
  assert.equal(posts.length, 1, "the in-flight guard must swallow the second save");
});

test("queued writes each read the revision at their own turn, not up front", async () => {
  // Two toggles fired together must not share a revision read: the second
  // queued write has to pick up the revision the first one installed.
  const revisions = [];
  const { props } = bootCard({
    settings: { ok: true, writable: true, value: { numResults: 8 }, base: {}, user: {}, revision: 0 },
    onWrite: ({ body }) => {
      revisions.push(JSON.parse(body).expectedRevision);
      return { ok: true, writable: true, value: { numResults: 8 }, base: {}, user: {}, revision: revisions.length };
    },
  });
  await Promise.all([props.setToggle("enableBrave", true), props.setToggle("enableExa", true)]);
  assert.equal(revisions.length, 2, "both toggles must be written");
  assert.notEqual(revisions[0], revisions[1], "the queued write must not reuse the first write's revision");
});

test("the card renders one row per enabled keyed backend and no optional title when empty", async () => {
  const module = loadModule();
  const registrations = [];
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true, writable: true,
        value: { numResults: 8, enableBrave: true, enableExa: true },
        base: {}, user: {}, revision: 1,
      }),
    };
  };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: {
      // The real host runs the inject callback; a no-op here would hide the
      // registration entirely and the render component would never be captured.
      inject: (_name, fn) => { fn(); },
      register: (desc, component) => { registrations.push({ desc, component }); return () => {}; },
    },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc, component } = registrations.find((r) => r && r.component) ?? {};
  assert.ok(component, "apply must register a render component");
  // The host converts hooks.<name> into props.use<Name>; the component calls it
  // during render, so the fake must expose the same shape.
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  const hostProps = { ...injected, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => injected.hooks.unifiedSearchCard.getSnapshot();
  const element = component(hostProps);
  // Walk the returned element tree looking for the keyed cards.
  const seen = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    // The fake jsx keeps component functions in `type` without invoking them;
    // expand them so nested render functions (KeyedBackendCard) participate.
    if (typeof node.type === "function") {
      walk(node.type(node.props ?? {}));
      return;
    }
    seen.push(node);
    walk(node.props?.children ?? []);
  };
  walk(element);
  if (process.env.DEBUG_CARD) {
    console.log("DBG ready:", injected.hooks.unifiedSearchCard.getSnapshot().ready,
      "root:", element?.type, "kids:", Array.isArray(element?.props?.children) ? element.props.children.length : typeof element?.props?.children,
      "seen:", seen.length, "classes:", seen.map((n) => n.props?.className).filter(Boolean).slice(0, 8).join(","));
  }
  assert.ok(requests >= 1, "the card must load its settings on mount");
  // Count the keyed-backend cards by the class the component gives them. KEYED
  // is the set of backends that always need a key (independent of what is
  // enabled), so a render that silently drops them (children: [].map(...))
  // must fail here.
  const keyCards = seen.filter((n) => n.props?.className === "wsc-keyCard");
  assert.equal(keyCards.length, 9, "one card per keyed backend in KEYED");
  // The optional-key group (searxng / firecrawl / tinyfish) has its own header
  // and must not be collapsed into the keyed grid.
  const titles = seen.filter((n) => n.props?.className === "wsc-sectionTitle");
  assert.ok(titles.length >= 3, "free / keyed / optional groups keep their own headers");
});

test("an edit that arrives while a save is in flight is kept, not discarded as saved", async () => {
  // The save snapshots the staged entry BEFORE awaiting the host. If that
  // identity guard were dropped, the newer draft would be deleted as if it had
  // been saved, silently losing the user's last keystrokes.
  let release;
  let markWriteStarted;
  const writeStarted = new Promise((resolve) => { markWriteStarted = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const { props, store } = bootCard({
    onWrite: async () => { markWriteStarted(); await gate; return { ok: true, writable: true, value: { numResults: 3 }, base: {}, user: {}, revision: 2 }; },
  });
  props.edit("numResults", "3");
  const saving = props.save();
  // The write is parked inside the host call; change the field again.
  await writeStarted;
  props.edit("numResults", "5");
  release();
  await saving;
  const snap = store.getSnapshot();
  assert.equal(snap.stagedCount, 1, "the later edit must survive the save");
  // stagedText is a selector function on the projection, not a plain object.
  assert.equal(snap.stagedText("numResults"), "5", "the surviving draft is the newer text");
});

test("a revert typed while a save is in flight survives the save", async () => {
  // While the write is parked the committed value is still 8. Typing 8 back is
  // new intent, not a revert; the old equality shortcut discarded it.
  let release;
  let markWriteStarted;
  const writeStarted = new Promise((resolve) => { markWriteStarted = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const { props, store } = bootCard({
    onWrite: async () => {
      markWriteStarted();
      await gate;
      return { ok: true, writable: true, value: { numResults: 3 }, base: {}, user: {}, revision: 2 };
    },
  });
  props.edit("numResults", "3");
  const saving = props.save();
  await writeStarted;
  props.edit("numResults", "8");
  release();
  await saving;
  const snap = store.getSnapshot();
  assert.equal(snap.value.numResults, 3, "the saved value is what the host accepted");
  assert.equal(snap.stagedText("numResults"), "8", "the user's last keystroke must stay pending");
});

test("key failures are wired to the input they explain", async () => {
  const { props, component } = bootCard({
    connection: { api: { credentials: { set: async () => { throw new Error("denied"); } } } },
  });
  props.editKey("BRAVE_API_KEY", "sk-live");
  await props.save();
  const nodes = flatten(component, props);
  const input = nodes.find((n) => n.type === "input" && n.props.id === "wsc-key-BRAVE_API_KEY");
  const error = nodes.find((n) => n.props?.id === "wsc-key-error-BRAVE_API_KEY");
  assert.ok(input, "the keyed input renders");
  assert.ok(error, "the failure paragraph carries the id the input points at");
  assert.equal(input.props["aria-describedby"], "wsc-key-error-BRAVE_API_KEY");
});

test("foreign credential invalidation events do not create a permanent banner", async () => {
  const handlers = [];
  const remote = {
    $on: (event, fn) => {
      if (event === "credentials/reference-updated") handlers.push(fn);
      return () => {};
    },
    credentials: {
      describe: async (refs) => {
        const list = Array.isArray(refs) ? refs : [refs];
        if (list.includes("OTHER_PLUGIN_KEY")) return { ok: false };
        return { ok: true, value: Object.fromEntries(list.map((ref) => [ref, { configured: false, writable: true }])) };
      },
    },
  };
  const { store } = bootCard({ remote });
  assert.ok(handlers.length > 0, "the card subscribed to credential invalidations");
  await handlers[0]("OTHER_PLUGIN_KEY");
  assert.equal(store.getSnapshot().readErrors.length, 0,
    "a ref this card does not own must be ignored");
});

test("credential write failures are redacted to a stable code, never echoed", async () => {
  const { props, store } = bootCard({
    connection: {
      api: {
        credentials: {
          set: async ({ ref, value }) => {
            // A hostile provider message must not reach the card verbatim.
            const err = new Error("sk-live-abc123 rejected by provider: <html>");
            err.code = "provider said \u0000";
            throw err;
          },
        },
      },
    },
  });
  props.editKey("BRAVE_API_KEY", "sk-live-abc123");
  await props.save();
  const snap = store.getSnapshot();
  const failure = (snap.failedKeys ?? []).find((f) => f && f.ref === "BRAVE_API_KEY");
  assert.ok(failure, "the failure must be reported per key");
  // Either a short stable code from err.code, or the fixed fallback; never free text.
  assert.match(String(failure.reason), /^([a-z][a-z0-9/_-]{0,60}|write rejected)$/i, "the reason is a stable code, not free text");
  assert.ok(!String(failure.reason).includes("sk-live"), "the secret must never be echoed");
  assert.ok(!String(failure.reason).includes("<html>"), "raw provider payload must never be echoed");
});

test("a failed toggle resyncs from the host and logs only the classification", async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args); };
  const { props, store, requests } = bootCard({
    settings: { ok: true, writable: true, value: { numResults: 8, enableBrave: false }, base: {}, user: {}, revision: 0 },
    onWrite: () => ({ ok: false, code: "SETTINGS_CONFLICT" }),
  });
  try {
    await props.setToggle("enableBrave", true);
  } finally {
    console.warn = originalWarn;
  }
  const gets = requests.filter((r) => r.method === "GET").length;
  const posts = requests.filter((r) => r.method === "POST").length;
  assert.equal(posts, 1, "the toggle is written once");
  assert.ok(gets >= 2, "a failed toggle reloads from the host instead of trusting the stale value");
  const snap = store.getSnapshot();
  assert.equal(snap.toggleFailed, true);
  assert.equal(snap.toggleConflict, true, "SETTINGS_CONFLICT is classified");
  assert.ok(warnings.length > 0, "the failure is logged");
  const logged = JSON.stringify(warnings);
  assert.ok(logged.includes("conflict"), "the log records the classification only");
  assert.ok(!logged.includes("sk-"), "no credential may land in the log");
});

test("a key re-typed while its save is in flight keeps the newer draft", async () => {
  // save() snapshots the staged KEY entry before awaiting credentials.set. If
  // the snapshot were taken after the await (or compared by text instead of
  // object identity), the newer draft would be deleted as if it had been saved.
  let release;
  let markWriteStarted;
  const writeStarted = new Promise((resolve) => { markWriteStarted = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const written = [];
  const { props, store } = bootCard({
    connection: {
      api: {
        credentials: {
          set: async ({ ref, value }) => { written.push([ref, value]); markWriteStarted(); await gate; return { ok: true }; },
        },
      },
    },
  });
  props.editKey("BRAVE_API_KEY", "sk-first");
  const saving = props.save();
  await writeStarted;
  props.editKey("BRAVE_API_KEY", "sk-second");
  release();
  await saving;
  const snap = store.getSnapshot();
  assert.equal(written.length, 1, "the first draft is the one written");
  assert.equal(written[0][1], "sk-first");
  assert.equal(snap.stagedCount, 1, "the newer draft survives");
  assert.equal(snap.stagedKeys["BRAVE_API_KEY"], "sk-second", "the surviving draft is the newer text");
});

test("a key draft that was not re-edited is dropped after a successful save", async () => {
  let configured = false;
  const { props, store } = bootCard({
    connection: {
      api: {
        credentials: {
          describe: async () => ({ result: { ok: true, value: { credentials: { BRAVE_API_KEY: { configured, writable: true } } } } }),
          set: async () => { configured = true; return { ok: true }; },
        },
      },
    },
  });
  props.editKey("BRAVE_API_KEY", "sk-once");
  await props.save();
  const snap = store.getSnapshot();
  assert.equal(snap.stagedCount, 0, "an untouched draft is consumed by the save");
  assert.equal(snap.keyState["BRAVE_API_KEY"]?.configured, true, "the key is now configured");
});

test("a credential read failure is reported as readErrors, not failedKeys", async () => {
  // READ failures must not be confused with SAVE failures, and only a fixed
  // code may surface (never the host's raw message).
  const { props, store } = bootCard({
    remote: {
      credentials: {
        describe: async ([ref]) => ({ ok: false, error: { message: "boom: <html>" }, ref }),
        set: async () => ({ ok: true }),
      },
    },
  });
  await waitForSnapshot(store, (snapshot) => (snapshot.readErrors ?? []).some((f) => f && f.ref === "BRAVE_API_KEY"));
  const snap = store.getSnapshot();
  const readFailure = (snap.readErrors ?? []).find((f) => f && f.ref === "BRAVE_API_KEY");
  assert.ok(readFailure, "a failed read is reported");
  assert.equal(readFailure.reason, "credential/read-failed", "the reason is a fixed code");
  assert.ok(!JSON.stringify(snap.readErrors).includes("<html>"), "no raw host payload is stored");
  assert.equal((snap.failedKeys ?? []).length, 0, "read failures never leak into failedKeys");
});

test("metered backends render in their own group and never in the keyless group", async () => {
  const module = loadModule();
  const registrations = [];
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ ok: true, writable: true, value: { numResults: 8 }, base: {}, user: {}, revision: 1 }),
  });
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_name, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc, component } = registrations.find((r) => r && r.component) ?? {};
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  const hostProps = { ...injected, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => injected.hooks.unifiedSearchCard.getSnapshot();
  const seen = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    seen.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  // The metered group is rendered under its own header; its toggles must not
  // also appear in the keyless group, and vice versa.
  const meteredHeader = seen.findIndex((n) => n.props?.className === "wsc-sectionTitle" && String(n.props?.children) === "groupMetered");
  assert.ok(meteredHeader >= 0, "the metered group keeps its own header");
  const freeHeader = seen.findIndex((n) => n.props?.className === "wsc-sectionTitle" && String(n.props?.children) === "groupFree");
  assert.ok(freeHeader >= 0, "the keyless group keeps its header");
  const grids = seen.filter((n) => String(n.props?.className ?? "").split(/\s+/).includes("wsc-toggles"));
  assert.ok(grids.length >= 2, "each group renders its own toggle grid");
  // Count the toggles INSIDE the first (keyless) grid. METERED must not leak
  // into it: keyless is exa/parallel/ddg/searxng, so four rows and no metered
  // label. Asserting only that both headers exist would pass even when filter
  // drops the !b.metered guard, so the count is what makes this test bite.
  const countToggles = (node) => {
    let rows = 0;
    const inner = (n) => {
      if (n === null || typeof n !== "object") return;
      if (Array.isArray(n)) { n.forEach(inner); return; }
      if (typeof n.type === "function") { inner(n.type(n.props ?? {})); return; }
      if (n.props?.className === "wsc-toggle") rows += 1;
      inner(n.props?.children ?? []);
    };
    inner(node);
    return rows;
  };
  assert.equal(countToggles(grids[0]), 4, "the keyless grid holds exactly the four non-metered backends");
  assert.ok(!JSON.stringify(grids[0].props?.children ?? [], (k, v) => (typeof v === "function" ? undefined : v)).includes("Firecrawl"),
    "Firecrawl (metered) must not appear in the keyless grid");
});

test("a rejected credential write is reported, not silently accepted", async () => {
  // RemoteResult envelopes resolve with ok:false instead of throwing; treating
  // that as success would leave an unusable key marked as configured.
  const { props, store } = bootCard({
    connection: { api: { credentials: { set: async () => ({ ok: false, error: { message: "rejected" } }) } } },
  });
  props.editKey("BRAVE_API_KEY", "sk-bad");
  await props.save();
  const snap = store.getSnapshot();
  const failure = (snap.failedKeys ?? []).find((f) => f && f.ref === "BRAVE_API_KEY");
  assert.ok(failure, "an ok:false envelope is a failure");
  assert.notEqual(snap.keyState["BRAVE_API_KEY"]?.configured, true, "the key must not be marked configured");
  assert.equal(failure.reason, "write-rejected", "the reason is the fixed stable fallback, not the host text");
});

test("the keyed card forwards key edits to the controller action", async () => {
  // The render layer passes onEditKey to KeyedBackendCard; if that wiring broke,
  // typing in the card would stage nothing and Save would silently do nothing.
  const written = [];
  const { props } = bootCard({
    connection: { api: { credentials: { set: async (arg) => { written.push(arg); return { ok: true }; } } } },
  });
  props.editKey("BRAVE_API_KEY", "sk-sent");
  await props.save();
  assert.deepEqual(written[0], { ref: "BRAVE_API_KEY", value: "sk-sent" }, "the card's edit reaches the host write");
});

test("the status strip reports enabled and keyed counts", async () => {
  const module = loadModule();
  const registrations = [];
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({
      ok: true, writable: true,
      value: { numResults: 8, enableExa: true, enableBrave: true },
      base: {}, user: {}, revision: 1,
    }),
  });
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_name, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc, component } = registrations.find((r) => r && r.component) ?? {};
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  const hostProps = { ...injected, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => injected.hooks.unifiedSearchCard.getSnapshot();
  const seen = [];
  const strings = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    seen.push(node);
    const c = node.props?.children;
    if (typeof c === "string") strings.push(c);
    if (Array.isArray(c)) c.forEach((x) => { if (typeof x === "string") strings.push(x); });
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  // Both counters must render as <b>; dropping one leaves a single <b>.
  const bolds = seen.filter((n) => n.type === "b");
  assert.equal(bolds.length, 2, "enabled/total and keys/total each render a <b>");
  // And the labels must be present somewhere in the tree.
  const allStrings = strings.join("|");
  assert.ok(allStrings.includes("statusEnabled"), "the enabled counter keeps its label");
  assert.ok(allStrings.includes("statusKeys"), "the keyed counter keeps its label");
});

test("a host settingsScope is used instead of the HTTP bridge", async () => {
  // selectBridge prefers ctx.get("settingsScope") when it exposes bind(); with
  // that face present, no /api/unified-search/settings request may be issued.
  const calls = [];
  const module = loadModule();
  const registrations = [];
  let fetches = 0;
  globalThis.fetch = async () => { fetches += 1; throw new Error("routes bridge must not be used"); };
  // The bound object is the same bridge face the routes implementation exposes:
  // the controller reads getSnapshot()/subscribe() and calls accept(), load(),
  // set() and unset(). A partial fake fails in the constructor.
  let snapshot = { status: "ready", writable: true, value: { numResults: 8 }, base: {}, user: {}, revision: 1, mode: "scope" };
  const listeners = new Set();
  const settingsScope = {
    bind: ({ namespace }) => ({
      getSnapshot: () => snapshot,
      subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      accept: (payload) => { calls.push(["accept", payload?.revision]); if (payload) snapshot = { ...snapshot, ...payload }; },
      load: async () => { calls.push(["load", namespace]); return snapshot; },
      set: async (field, value) => { calls.push(["set", field, value]); return { ok: true }; },
      unset: async (field) => { calls.push(["unset", field]); return { ok: true }; },
    }),
  };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: (name) => (name === "settingsScope" ? settingsScope : undefined),
    slots: { inject: (_name, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc } = registrations.find((r) => r && r.component) ?? {};
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  injected.edit("numResults", "3");
  await injected.save();
  assert.equal(fetches, 0, "a bound settingsScope must bypass the HTTP bridge entirely");
  assert.equal(calls[0][1], "unified-search", "the scope is bound to the plugin namespace");
  assert.deepEqual(calls[1], ["set", "numResults", 3], "the write goes through the scope");
});

test("the legacy connection credentials API is used when the remote face is absent", async () => {
  // Older DSH lines expose credentials on the connection controller instead of
  // the remote namespace; that branch had no coverage at all.
  const described = [];
  const { props, store } = bootCard({
    connection: {
      api: {
        credentials: {
          describe: async ({ refs }) => { described.push(refs); return { result: { ok: true, value: { credentials: { BRAVE_API_KEY: { configured: true, writable: true } } } } }; },
          set: async () => ({ ok: true }),
        },
      },
    },
  });
  // apply() calls refreshAllCredentials() on mount; wait for those reads to settle.
  await waitForCredentials(store);
  assert.ok(described.length >= 1, "the legacy describe() is called");
  assert.ok(described.every((refs) => refs.length === 1), "one ref per describe call");
  assert.ok(described.some((refs) => refs[0] === "BRAVE_API_KEY"), "BRAVE_API_KEY is among the read refs");
  assert.equal(store.getSnapshot().keyState["BRAVE_API_KEY"]?.configured, true, "the configured badge is set");
  assert.equal((store.getSnapshot().readErrors ?? []).length, 0, "a successful read records no error");
});


// ---- R3: regressions pinned from the client.js split audit (120-m5) ----
// Each of these fails on lib/client.js before C1/C2 and passes after.

test("R3-1 the language field stays free text, not a select", async () => {
  const module = loadModule();
  const registrations = [];
  let requests = 0;
  globalThis.fetch = async () => { requests += 1; return { ok:true, status:200, json: async () => ({ ok:true, writable:true, value:{ numResults:8, language:"zh-CN" }, base:{}, user:{}, revision:1 }) }; };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_n, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc, component } = registrations.find((r) => r && r.component) ?? {};
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  const hostProps = { ...injected, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => injected.hooks.unifiedSearchCard.getSnapshot();
  const nodes = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    nodes.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  assert.ok(requests >= 1, "the card must load its settings");
  const langInput = nodes.find((n) => n.type === "input" && n.props?.placeholder === "langPlaceholder");
  assert.ok(langInput, "language must render as an input with the langPlaceholder hint");
  assert.equal(String(langInput.props.value), "zh-CN", "the input shows the stored language");
  const selects = nodes.filter((n) => n.type === "select");
  assert.equal(selects.length, 15, "fifteen enum selects (intervention is a slider; DeepSeek's official API toggle is the newest)");
});

test("R3-2 the save button is disabled while the scope is read-only", async () => {
  const module = loadModule();
  const registrations = [];
  globalThis.fetch = async () => ({ ok:true, status:200, json: async () => ({ ok:true, writable:false, value:{ numResults:8 }, base:{}, user:{}, revision:1 }) });
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_n, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc, component } = registrations.find((r) => r && r.component) ?? {};
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  injected.edit("numResults", "3");
  const hostProps = { ...injected, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => injected.hooks.unifiedSearchCard.getSnapshot();
  const buttons = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    if (node.type === "button") buttons.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  const save = buttons.find((b) => b.props.children === "save");
  assert.ok(save, "the save button renders");
  assert.equal(save.props.disabled, true, "a read-only scope must not offer a write");
});

test("R3-3 every key the card renders through t() exists in the dictionaries", async () => {
  const module = loadModule();
  const registrations = [];
  globalThis.fetch = async () => ({ ok:true, status:200, json: async () => ({ ok:true, writable:true, value:{ numResults:8 }, base:{}, user:{}, revision:1 }) });
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_n, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc, component } = registrations.find((r) => r && r.component) ?? {};
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  const used = [];
  const hostProps = { ...injected, t: (key) => { used.push(key); return key; } };
  hostProps.useUnifiedSearchCard = () => injected.hooks.unifiedSearchCard.getSnapshot();
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  // Pull the real dictionaries straight out of the module source.
  const src = readFileSync(CLIENT, "utf8");
  const grab = (name) => {
    const i = src.indexOf("const " + name + " = {");
    let d = 0, k = src.indexOf("{", i);
    for (; k < src.length; k += 1) { if (src[k] === "{") d += 1; else if (src[k] === "}") { d -= 1; if (d === 0) break; } }
    return src.slice(src.indexOf("{", i), k + 1);
  };
  const zh = (0, eval)("(" + grab("zh") + ")");
  const en = (0, eval)("(" + grab("en") + ")");
  const known = new Set([...Object.keys(zh), ...Object.keys(en)]);
  const missing = [...new Set(used)].filter((k) => !known.has(k));
  assert.deepEqual(missing, [], "the card must not render a literal key name");
});

/** Boot the module against a caller-supplied fetch, exposing the render entry. */
function bootWithFetch(fetchImpl) {
  const module = loadModule();
  const registrations = [];
  globalThis.fetch = fetchImpl;
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_n, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc, component } = registrations.find((r) => r && r.component) ?? {};
  const props = desc.inject();
  return { module, props, component, store: props.hooks.unifiedSearchCard };
}

/** Render the captured component with the slot props and flatten the tree. */
function flatten(component, props) {
  const hostProps = { ...props, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => props.hooks.unifiedSearchCard.getSnapshot();
  const nodes = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    nodes.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  return nodes;
}

test("a 404/503 snapshot renders an explicit unavailable state, not a fabricated 0/13 with live controls", async () => {
  const { props, component } = bootWithFetch(async () => ({
    ok: true,
    status: 503,
    json: async () => ({ ok: false, writable: false, reason: "settings-unavailable" }),
  }));
  await waitForReady(props.hooks.unifiedSearchCard);
  const snapshot = props.hooks.unifiedSearchCard.getSnapshot();
  assert.equal(snapshot.unavailable, true);
  const nodes = flatten(component, props);
  assert.equal(nodes.some((n) => n.type === "input"), false, "no live inputs when there is no snapshot");
  assert.ok(nodes.some((n) => n.type === "button" && n.props.children === "retry"), "the card offers a retry");
});

test("a read-only snapshot disables every control through the form fieldset", async () => {
  const { props, component } = bootWithFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, writable: false, value: { numResults: 8, enableBrave: false }, base: {}, user: {}, revision: 1 }),
  }));
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  const fieldsets = nodes.filter((n) => n.type === "fieldset");
  assert.equal(fieldsets.length, 1);
  assert.equal(fieldsets[0].props.disabled, true, "a read-only host must not leave live toggles");
});

test("a stale settings load cannot roll back a newer write", async () => {
  let releaseGet;
  const pendingGet = new Promise((resolve) => { releaseGet = resolve; });
  let firstGet = true;
  const { props, store } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST" && firstGet) {
      firstGet = false;
      const payload = await pendingGet;
      return { ok: true, status: 200, json: async () => payload };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 8, enableBrave: true }, base: {}, user: {}, revision: 1 }) };
  });
  await props.setToggle("enableBrave", true);
  releaseGet({ ok: true, writable: true, value: { numResults: 8, enableBrave: false }, base: {}, user: {}, revision: 0 });
  // Let the released GET promise chain finish so the stale-load guard is exercised.
  await nextTurn();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.value.enableBrave, true, "the stale load must not flip the toggle back");
  assert.equal(snapshot.revision, 1, "the stale revision must not be restored");
});

test("a backend toggle updates immediately while its write is in flight", async () => {
  let release;
  const writeGate = new Promise((resolve) => { release = resolve; });
  const { props, store, component } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, writable: true, value: { numResults: 8, enableBrave: false }, base: {}, user: {}, revision: 1 }),
      };
    }
    await writeGate;
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, writable: true, value: { numResults: 8, enableBrave: true }, base: {}, user: {}, revision: 2 }),
    };
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  assert.equal(store.getSnapshot().value.enableBrave, false);

  const pending = props.setToggle("brave", true);
  const optimistic = store.getSnapshot();
  assert.equal(optimistic.value.enableBrave, true, "the click must show before the HTTP reply");
  const checkbox = flatten(component, props).find((node) => node.type === "input" && node.props.id === "wsc-backend-brave");
  assert.equal(checkbox.props.checked, true, "the controlled checkbox must render the optimistic value");

  release();
  await pending;
  const settled = store.getSnapshot();
  assert.equal(settled.value.enableBrave, true);
  assert.equal(settled.toggleFailed, false);
});

test("a failed toggle reverts the optimistic value and reports the failure", async () => {
  const { props, store } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, writable: true, value: { numResults: 8, enableBrave: false }, base: {}, user: {}, revision: 1 }),
      };
    }
    return { ok: false, status: 500, json: async () => ({ ok: false, error: "write failed" }) };
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  const pending = props.setToggle("brave", true);
  assert.equal(store.getSnapshot().value.enableBrave, true, "the click must paint optimistically");
  await pending;
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.value.enableBrave, false, "a rejected write must restore the host value");
  assert.equal(snapshot.toggleFailed, true);
  assert.equal(snapshot.toggleErrorId, "brave");
});

test("an older success cannot override a newer click's optimistic value", async () => {
  let releaseFirst;
  let releaseSecond;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const secondGate = new Promise((resolve) => { releaseSecond = resolve; });
  let posts = 0;
  const { props, store } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, writable: true, value: { numResults: 8, enableBrave: false }, base: {}, user: {}, revision: 1 }),
      };
    }
    posts += 1;
    if (posts === 1) {
      await firstGate;
      return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 8, enableBrave: true }, base: {}, user: {}, revision: 2 }) };
    }
    await secondGate;
    return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 8, enableBrave: false }, base: {}, user: {}, revision: 3 }) };
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  const first = props.setToggle("brave", true);
  const second = props.setToggle("brave", false);
  assert.equal(store.getSnapshot().value.enableBrave, false, "the latest click owns the visible state");

  releaseFirst();
  await first;
  assert.equal(store.getSnapshot().value.enableBrave, false, "the first response must not paint over the pending second click");

  releaseSecond();
  await second;
  assert.equal(store.getSnapshot().value.enableBrave, false);
  assert.equal(posts, 2);
});

test("a save conflict refreshes the revision so the retry can succeed", async () => {
  let posts = 0;
  let gets = 0;
  const bodies = [];
  const { props, store } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST") {
      gets += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, writable: true, value: { numResults: gets === 1 ? 8 : 5 }, base: {}, user: {}, revision: gets === 1 ? 0 : 1 }),
      };
    }
    posts += 1;
    bodies.push(JSON.parse(init.body));
    if (posts === 1) {
      return { ok: false, status: 409, json: async () => ({ ok: false, code: "SETTINGS_CONFLICT" }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 3 }, base: {}, user: {}, revision: 2 }) };
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "3");
  await props.save();
  assert.equal(store.getSnapshot().conflict, true, "the conflict is reported");
  assert.equal(store.getSnapshot().revision, 1, "the conflict triggers a reload with the host revision");
  await props.save();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].expectedRevision, 1, "the retry must use the refreshed revision");
});

test("the card CSS uses only theme tokens the DSH design system defines", async () => {
  // Token names verified against dsh-client-ui-theme's design-platform.css
  // (132 aliases). An undefined custom property makes the whole declaration
  // invalid at computed-value time: the Save button lost its background and
  // every input/badge lost its border.
  const DEFINED = new Set([
    "brand-primary",
    "bg-layer-1",
    "bg-module-platform",
    "border-l2",
    "label-primary",
    "label-primary-foreground",
    "button-primary-fill",
    "button-primary-hover",
    "link",
    "state-success-primary",
    "border-l3",
    "border-l4",
    "interactive-bg-hover",
    "interactive-bg-hover-solid",
    "state-business-primary",
    "label-secondary",
    "label-tertiary",
    "state-error-primary",
    "state-warn-label",
    "state-warn-primary",
    "settings-card-stroke",
    "settings-card-fill",
    "bg-layer-2",
    "switch-thumb",
  ]);
  const styles = [];
  withGlobal("document", {
    querySelector: () => null,
    createElement: () => ({ dataset: {}, textContent: "" }),
    head: { appendChild: (tag) => styles.push(tag) },
  }, () => {
    loadModule();
  });
  const css = styles[0]?.textContent ?? "";
  const tokens = [...new Set(css.match(/--dsw-alias-[a-z0-9-]+/g) ?? [])]
    .map((t) => t.replace("--dsw-alias-", ""));
  assert.ok(tokens.length >= 8, "the stylesheet renders and carries the theme tokens");
  assert.deepEqual(tokens.filter((t) => !DEFINED.has(t)), [], "every token must exist in the DSH theme");
  for (const retired of ["accent-primary", "bg-subtle", "border-subtle"]) {
    assert.equal(tokens.includes(retired), false, `${retired} is not defined by the theme`);
  }
});

test("a credential read that started before a successful key save cannot unpaint it", async () => {
  let releaseRead;
  let markFirstRead;
  const firstReadStarted = new Promise((resolve) => { markFirstRead = resolve; });
  const gated = new Promise((resolve) => { releaseRead = resolve; });
  let braveReads = 0;
  const { props, store } = bootCard({
    settings: { ok: true, writable: true, value: { numResults: 8, enableBrave: true }, base: {}, user: {}, revision: 0 },
    remote: {
      credentials: {
        describe: async ([ref]) => {
          if (ref === "BRAVE_API_KEY") {
            braveReads += 1;
            if (braveReads === 1) {
              markFirstRead();
              const configured = await gated;
              return { ok: true, value: { credentials: { [ref]: { configured, writable: true } } } };
            }
            return { ok: true, value: { credentials: { [ref]: { configured: true, writable: true } } } };
          }
          return { ok: true, value: { credentials: { [ref]: { configured: false, writable: true } } } };
        },
        set: async () => ({ ok: true }),
      },
    },
  });
  await firstReadStarted;
  props.editKey("BRAVE_API_KEY", "sk-live-test-key");
  await props.save();
  assert.equal(store.getSnapshot().keyState.BRAVE_API_KEY.configured, true, "the save repaints the badge");
  releaseRead(false);
  await nextTurn();
  assert.equal(store.getSnapshot().keyState.BRAVE_API_KEY.configured, true, "the stale read must not unpaint it");
});

test("one invalid field makes Save all-or-nothing: no partial POST", async () => {
  const posts = [];
  const { props } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST") {
      return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 8, cacheTtl: 900 }, base: {}, user: {}, revision: 1 }) };
    }
    posts.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 12, cacheTtl: 900 }, base: {}, user: {}, revision: 2 }) };
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "12");
  props.edit("cacheTtl", "45");
  await props.save();
  assert.equal(posts.length, 0, "a failed validation must not half-commit valid siblings");
  const snapshot = props.hooks.unifiedSearchCard.getSnapshot();
  assert.equal(snapshot.failedFields.includes("cacheTtl"), true);
  assert.equal(snapshot.stagedCount, 2, "both staged fields stay editable");
});

test("cache TTL is disabled and explains itself while the cache is off", async () => {
  const { props, component } = bootWithFetch(async () => ({
    ok: true, status: 200,
    json: async () => ({ ok: true, writable: true, value: { numResults: 8, cacheEnabled: true, cacheTtl: 900 }, base: {}, user: {}, revision: 1 }),
  }));
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("cacheEnabled", "false");
  const nodes = flatten(component, props);
  const ttl = nodes.find((n) => n.type === "input" && n.props["aria-label"] === "cacheTtlLabel");
  assert.equal(ttl.props.disabled, true);
  assert.match(String(ttl.props["aria-describedby"]), /cacheTtl-hint/);
  const hint = nodes.find((n) => n.type === "p" && n.props.id === "wsc-cacheTtl-hint");
  assert.match(String(hint.props.children), /cacheTtlHint/);
  assert.match(String(hint.props.children), /cacheOffHint/);
});

test("the save button stays focusable after a successful save", async () => {
  const { props, component } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST") {
      return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 8 }, base: {}, user: {}, revision: 1 }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 4 }, base: {}, user: {}, revision: 2 }) };
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "4");
  await props.save();
  const nodes = flatten(component, props);
  const save = nodes.find((n) => n.type === "button" && n.props.children === "save");
  assert.equal(save.props.disabled, false, "disabling the button after save drops keyboard focus");
});

test("official intervention disables the controls the provider overrides", async () => {
  const { props, component } = bootWithFetch(async () => ({
    ok: true, status: 200,
    json: async () => ({ ok: true, writable: true, value: { numResults: 8, intervention: "balanced" }, base: {}, user: {}, revision: 1 }),
  }));
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("intervention", "official");
  const nodes = flatten(component, props);
  const byLabel = (label) => nodes.find((n) => (n.type === "input" || n.type === "select") && n.props["aria-label"] === label);
  assert.equal(byLabel("numResultsLabel").props.disabled, true);
  assert.equal(byLabel("rerankLabel").props.disabled, true);
  assert.equal(byLabel("telemetryLabel").props.disabled, true);
  assert.equal(byLabel("resultHeaderLabel").props.disabled, true);
  assert.notEqual(byLabel("concurrencyLabel").props.disabled, true);
});

test("switching to official drops overridden drafts instead of saving ignored values", async () => {
  const posts = [];
  const { props, component } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST") {
      return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 8, intervention: "balanced" }, base: {}, user: {}, revision: 1 }) };
    }
    posts.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { intervention: "official" }, base: {}, user: {}, revision: 2 }) };
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "40");
  props.edit("rerank", "true");
  props.edit("intervention", "official");
  const nodes = flatten(component, props);
  const input = nodes.find((n) => n.type === "input" && n.props["aria-label"] === "numResultsLabel");
  assert.equal(input.props.disabled, true, "the overridden control returns to its locked state");
  assert.match(String(nodes.find((n) => n.type === "p" && n.props.id === "wsc-intervention-hint").props.children), /officialHint/);
  await props.save();
  const body = posts.at(-1);
  assert.equal(body.ops.some((op) => op.path[0] === "numResults" || op.path[0] === "rerank"), false, "overridden drafts are not posted");
});

test("staging balanced away from a saved official keeps the results edit", async () => {
  const posts = [];
  const { props, component } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST") {
      return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { intervention: "official", numResults: 8 }, base: {}, user: {}, revision: 1 }) };
    }
    posts.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { intervention: "balanced", numResults: 40 }, base: {}, user: {}, revision: 2 }) };
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("intervention", "balanced");
  props.edit("numResults", "40");
  const input = flatten(component, props).find((n) => n.type === "input" && n.props["aria-label"] === "numResultsLabel");
  assert.equal(input.props.disabled, false, "balanced unlocks the results field");
  assert.equal(input.props.value, "40", "the edit is not dropped against the committed official snapshot");
  await props.save();
  const body = posts.at(-1);
  assert.equal(body.ops.some((op) => op.path[0] === "numResults" && op.value === 40), true);
});

test("an invalid overridden draft cannot block Save after switching to official", async () => {
  const posts = [];
  const { props } = bootWithFetch(async (_url, init = {}) => {
    if ((init.method ?? "GET") !== "POST") {
      return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { numResults: 8, intervention: "balanced" }, base: {}, user: {}, revision: 1 }) };
    }
    posts.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: { intervention: "official" }, base: {}, user: {}, revision: 2 }) };
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "150");
  props.edit("intervention", "official");
  await props.save();
  assert.equal(posts.length, 1, "the invalid overridden draft is gone, so Save is not blocked");
  assert.equal(posts[0].ops.some((op) => op.path[0] === "numResults"), false);
});



test("dropping an invalid overridden draft clears the validation status", async () => {
  const { props, store } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "150");
  await props.save();
  assert.equal(store.getSnapshot().failed, true);
  props.edit("intervention", "official");
  const snap = store.getSnapshot();
  assert.equal(snap.failedFields.includes("numResults"), false);
  assert.equal(snap.failed, false, "the status strip has no invalid fields left to report");
});

/** Build the smallest DOM slice the slider handlers touch. */
function sliderHarness() {
  const parent = {
    dataset: {},
    values: {},
    style: { setProperty(key, value) { parent.values[key] = value; } },
  };
  const input = (value) => ({
    value: String(value),
    parentElement: parent,
    attrs: {},
    setAttribute(key, next) { this.attrs[key] = next; },
  });
  return { parent, input };
}

test("intervention slider is discrete and commits only on release", async () => {
  const { props, store, component, lastWrite } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const input = flatten(component, props).find((n) => n.type === "input" && n.props.type === "range");
  assert.ok(input, "the intervention control renders as a range");
  assert.equal(input.props.min, 0);
  assert.equal(input.props.max, 2);
  assert.equal(input.props.step, 1);
  assert.equal(input.props["aria-valuetext"], "interventionBalancedShort");
  assert.equal(input.props["aria-describedby"], "wsc-intervention-hint");
  assert.equal(input.props.defaultValue, 1);
  assert.equal(store.getSnapshot().stagedCount, 0);

  const { parent, input: fake } = sliderHarness();
  const dragging = fake(2);
  input.props.onChange({ currentTarget: dragging });
  assert.equal(parent.dataset.index, "2");
  assert.equal(parent.values["--wsc-progress"], "100%");
  assert.equal(dragging.attrs["aria-valuetext"], "interventionThoroughShort");
  assert.equal(store.getSnapshot().stagedCount, 0, "dragging does not stage");
  assert.equal(store.getSnapshot().savedAt, 0);

  input.props.onPointerUp({ currentTarget: dragging });
  assert.equal(store.getSnapshot().stagedCount, 1, "release stages exactly once");
  assert.equal(store.getSnapshot().stagedText("intervention"), "thorough");
  await props.save();
  assert.deepEqual(lastWrite().ops, [{ op: "set", path: ["intervention"], value: "thorough" }]);
});

test("clicking a slider label commits that stop", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const label = flatten(component, props).find((n) =>
    n.type === "button" && n.props.className === "wsc-sliderLabel" && n.props.children === "interventionOfficialShort"
  );
  assert.ok(label, "each stop has a clickable label");
  label.props.onClick();
  assert.equal(store.getSnapshot().stagedText("intervention"), "official");
});

test("intervention slider keeps drafts while dragging through official", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const input = flatten(component, props).find((n) => n.type === "input" && n.props.type === "range");
  const { input: fake } = sliderHarness();
  props.edit("numResults", "40");

  input.props.onChange({ currentTarget: fake(0) });
  assert.equal(store.getSnapshot().stagedText("numResults"), "40", "preview does not drop drafts");
  input.props.onPointerUp({ currentTarget: fake(1) });
  assert.equal(store.getSnapshot().stagedText("numResults"), "40", "returning to balanced keeps the draft");

  input.props.onChange({ currentTarget: fake(0) });
  input.props.onPointerUp({ currentTarget: fake(0) });
  assert.equal(store.getSnapshot().stagedText("numResults"), undefined, "committing official drops overridden drafts");
});

test("intervention slider commits the settled keyboard stop without a drag", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const input = flatten(component, props).find((n) => n.type === "input" && n.props.type === "range");
  const { input: fake } = sliderHarness();
  input.props.onKeyUp({ currentTarget: fake(0), key: "ArrowRight" });
  await waitForSnapshot(store, (snapshot) => snapshot.stagedText("intervention") === "official");
  input.props.onKeyUp({ currentTarget: fake(2), key: "ArrowRight" });
  await waitForSnapshot(store, (snapshot) => snapshot.stagedText("intervention") === "thorough");
});

test("rapid keyboard stops do not commit through official and drop drafts", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const input = flatten(component, props).find((n) => n.type === "input" && n.props.type === "range");
  const { input: fake } = sliderHarness();
  props.edit("numResults", "40");
  const keyboard = fake(0);
  input.props.onKeyUp({ currentTarget: keyboard, key: "ArrowRight" });
  keyboard.value = "2";
  input.props.onKeyUp({ currentTarget: keyboard, key: "ArrowRight" });
  await waitForSnapshot(store, (snapshot) => snapshot.stagedText("intervention") === "thorough");
  assert.equal(store.getSnapshot().stagedText("numResults"), "40", "the intermediate official stop never commits");
});

test("releasing on the committed stop is a no-op", async () => {
  const { props, store, requests, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const input = flatten(component, props).find((n) => n.type === "input" && n.props.type === "range");
  const { input: fake } = sliderHarness();
  input.props.onPointerUp({ currentTarget: fake(1) });
  assert.equal(store.getSnapshot().stagedCount, 0);
  assert.equal(store.getSnapshot().savedAt, 0);
  assert.equal(requests.filter((r) => r.method === "POST").length, 0);
});

test("a cancelled pointer gesture restores the committed stop", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const input = flatten(component, props).find((n) => n.type === "input" && n.props.type === "range");
  const { parent, input: fake } = sliderHarness();
  const dragged = fake(2);
  input.props.onChange({ currentTarget: dragged });
  assert.equal(parent.dataset.index, "2");
  input.props.onPointerCancel({ currentTarget: dragged });
  assert.equal(parent.dataset.index, "1");
  assert.equal(dragged.value, "1");
  assert.equal(store.getSnapshot().stagedCount, 0);
});

test("thorough forces and locks the rerank control", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("rerank", "true");
  props.edit("intervention", "thorough");
  const nodes = flatten(component, props);
  const rerank = nodes.find((n) => n.type === "select" && n.props["aria-label"] === "rerankLabel");
  assert.equal(rerank.props.value, "true");
  assert.equal(rerank.props.disabled, true, "thorough forces rerank");
  assert.equal(store.getSnapshot().stagedText("rerank"), undefined, "the overridden draft is dropped");
  assert.equal(rerank.props["aria-describedby"], "wsc-intervention-hint");
  assert.match(String(nodes.find((n) => n.props.id === "wsc-intervention-hint").props.children), /thoroughHint/);
});

test("thorough forces deepCoverage and locks the control, mirroring rerank", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("intervention", "thorough");
  const nodes = flatten(component, props);
  const deep = nodes.find((n) => n.type === "select" && n.props.id === "wsc-deepCoverage");
  assert.equal(deep.props.value, "true", "the tier forces it on, so the card must show on");
  assert.equal(deep.props.disabled, true, "an enforced value cannot be staged back");
  assert.equal(deep.props["aria-describedby"], "wsc-deepCoverage-hint");
  assert.equal(typeof nodes.find((n) => n.props.id === "wsc-deepCoverage-hint").props.children, "string");
});

test("the DeepSeek switch renders the hint its control points at", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  const control = nodes.find((n) => n.type === "select" && n.props.id === "wsc-deepseekApiEnabled");
  assert.notEqual(control, undefined);
  assert.equal(control.props["aria-describedby"], "wsc-deepseekApiEnabled-hint");
  const hint = nodes.find((n) => n.type === "p" && n.props.id === "wsc-deepseekApiEnabled-hint");
  assert.notEqual(hint, undefined, "aria-describedby must name an element that actually renders");
  assert.match(String(hint.props.children), /deepseekApiHint/,
    "the billed-per-call / needs-credential explanation must be visible");
});

test("advanced field hints stay inside the same grid cell as their controls", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const hostProps = { ...props, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => props.hooks.unifiedSearchCard.getSnapshot();
  const parents = new Map();
  const walk = (node, parent = null) => {
    if (Array.isArray(node)) { node.forEach((child) => walk(child, parent)); return; }
    if (node === null || typeof node !== "object") return;
    if (typeof node.type === "function") { walk(node.type(node.props ?? {}), parent); return; }
    parents.set(node, parent);
    if (node.props && "children" in node.props) walk(node.props.children, node);
  };
  walk(component(hostProps));
  const nodes = [...parents.keys()];
  const gridCellOf = (node) => {
    let current = node;
    while (parents.has(current)) {
      const parent = parents.get(current);
      if (parent?.props?.className === "wsc-grid") return current;
      current = parent;
    }
    return undefined;
  };
  const pairs = [
    ["wsc-multiQueryEnabled", "wsc-multiQuery-hint"],
    ["wsc-deepCoverage", "wsc-deepCoverage-hint"],
    ["wsc-readerFallback", "wsc-readerFallback-hint"],
    ["wsc-deepseekApiEnabled", "wsc-deepseekApiEnabled-hint"],
  ];
  for (const [controlId, hintId] of pairs) {
    const control = nodes.find((node) => node.type === "select" && node.props.id === controlId);
    const hint = nodes.find((node) => node.type === "p" && node.props.id === hintId);
    assert.ok(control, `missing control ${controlId}`);
    assert.ok(hint, `missing hint ${hintId}`);
    assert.equal(gridCellOf(control), gridCellOf(hint), `${hintId} must share a grid cell with ${controlId}`);
    assert.notEqual(parents.get(hint)?.props?.className, "wsc-grid", `${hintId} must not be a direct grid item`);
  }
});

test("official leaves the breaker and history switches operable", async () => {
  // The provider honours both under every tier (resolveOptions only gates
  // multiQuery and deepCoverage), so locking them would strand live settings.
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("intervention", "official");
  const nodes = flatten(component, props);
  for (const id of ["wsc-breakerEnabled", "wsc-historyEnabled"]) {
    const select = nodes.find((n) => n.type === "select" && n.props.id === id);
    assert.ok(!select.props.disabled, `${id} must stay operable`);
    select.props.onChange({ target: { value: "false" } });
  }

});

test("every t() key the card uses exists in both dictionaries", async () => {
  const { readFileSync } = await import("node:fs");
  const CLIENT_SRC = readFileSync(CLIENT, "utf8");
  // Only a real translation call: `createElement("style")` / `.get("x")` also end
  // in `t("…")`, so require a call boundary before the `t`.
  const used = [...CLIENT_SRC.matchAll(/(?<![\w.$])t\("([A-Za-z0-9_]+)"\)/g)].map((m) => m[1]);
  const zh = CLIENT_SRC.slice(CLIENT_SRC.indexOf("const zh = {"), CLIENT_SRC.indexOf("\n\t\t};", CLIENT_SRC.indexOf("const zh = {")));
  const en = CLIENT_SRC.slice(CLIENT_SRC.indexOf("const en = {"), CLIENT_SRC.indexOf("\n\t\t};", CLIENT_SRC.indexOf("const en = {")));
  const missing = [...new Set(used)].filter((k) => !zh.includes(k + ":") || !en.includes(k + ":"));
  assert.deepEqual(missing, [], `keys missing from a dictionary: ${missing.join(", ")}`);
});

test("reverting an invalid field clears its error instead of leaving Save dead", async () => {
  const { props, store } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "999");
  await props.save();
  assert.equal(store.getSnapshot().failed, true);
  assert.deepEqual(store.getSnapshot().failedFields, ["numResults"]);
  props.edit("numResults", "8");
  const snap = store.getSnapshot();
  assert.equal(snap.failed, false);
  assert.deepEqual(snap.failedFields, []);
  assert.equal(snap.stagedCount, 0);
  assert.equal(snap.savedAt, 0);
});

test("clearing a rejected credential clears its error", async () => {
  const remote = {
    $on: () => () => {},
    credentials: {
      describe: async () => ({ ok: true, value: { credentials: { BRAVE_API_KEY: { configured: false, writable: true } } } }),
      set: async () => ({ ok: false, error: { message: "rejected" } }),
    },
  };
  const { props, store } = bootCard({ remote });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.editKey("BRAVE_API_KEY", "sk-test");
  await props.save();
  assert.equal(store.getSnapshot().failed, true);
  assert.equal(store.getSnapshot().failedKeys.length, 1);
  props.editKey("BRAVE_API_KEY", "");
  const snap = store.getSnapshot();
  assert.equal(snap.failed, false);
  assert.deepEqual(snap.failedKeys, []);
});

test("clicking the selected label cancels a drag preview", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  const input = nodes.find((n) => n.type === "input" && n.props.type === "range");
  const labels = nodes.filter((n) => n.type === "button" && n.props.className === "wsc-sliderLabel");
  const { parent, input: fake } = sliderHarness();
  const dragged = fake(0);
  input.props.ref.current = dragged;
  props.edit("numResults", "40");
  input.props.onChange({ currentTarget: dragged });
  labels[1].props.onClick();
  assert.equal(dragged.value, "1", "the range is restored to the committed stop");
  assert.equal(parent.dataset.index, "1");
  input.props.onBlur({ currentTarget: dragged });
  assert.equal(store.getSnapshot().stagedText("intervention"), undefined);
  assert.equal(store.getSnapshot().stagedText("numResults"), "40", "cancelled preview must not drop drafts");
});

test("a pending keyboard settle cannot commit through a later label click", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  const input = nodes.find((n) => n.type === "input" && n.props.type === "range");
  const labels = nodes.filter((n) => n.type === "button" && n.props.className === "wsc-sliderLabel");
  const { input: fake } = sliderHarness();
  const keyboard = fake(0);
  input.props.ref.current = keyboard;
  props.edit("numResults", "40");
  input.props.onKeyUp({ currentTarget: keyboard, key: "ArrowRight" });
  labels[1].props.onClick();
  // Negative assertion: wait past the product's 160ms keyboard-settle delay to
  // prove the cancelled timer never commits; no state change is expected.
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(store.getSnapshot().stagedText("intervention"), undefined);
  assert.equal(store.getSnapshot().stagedText("numResults"), "40", "the old settle must not drop drafts");
});

test("dragging after a keyboard settle wins over the old timer", async () => {
  const { props, store, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const input = flatten(component, props).find((n) => n.type === "input" && n.props.type === "range");
  const { input: fake } = sliderHarness();
  const keyboard = fake(0);
  input.props.ref.current = keyboard;
  props.edit("numResults", "40");
  input.props.onKeyUp({ currentTarget: keyboard, key: "ArrowRight" });
  input.props.onChange({ currentTarget: fake(2) });
  // Negative assertion: wait past the product's 160ms keyboard-settle delay to
  // prove the cancelled timer never commits; no state change is expected.
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(store.getSnapshot().stagedText("intervention"), undefined, "the old official settle is cancelled");
  assert.equal(store.getSnapshot().stagedText("numResults"), "40");
  input.props.onPointerUp({ currentTarget: fake(2) });
  assert.equal(store.getSnapshot().stagedText("intervention"), "thorough");
});

test("a slow failed toggle cannot repaint after a newer success", async () => {
  let writes = 0;
  let releaseFirst;
  let markFirstStarted;
  const firstStarted = new Promise((resolve) => { markFirstStarted = resolve; });
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const { props, store } = bootCard({
    settings: { ok: true, writable: true, value: { numResults: 8, enableBrave: false }, base: {}, user: {}, revision: 0 },
    onWrite: async () => {
      writes += 1;
      if (writes === 1) {
        markFirstStarted();
        await firstGate;
        return { ok: false, code: "SETTINGS_CONFLICT", error: "changed" };
      }
      return { ok: true, writable: true, value: { numResults: 8, enableBrave: true }, base: {}, user: {}, revision: 2 };
    },
  });
  await waitForReady(store);
  const first = props.setToggle("enableBrave", true);
  await firstStarted;
  const second = props.setToggle("enableBrave", true);
  releaseFirst();
  await Promise.all([first, second]);
  const snap = store.getSnapshot();
  assert.equal(snap.value.enableBrave, true);
  assert.equal(snap.toggleFailed, false, "the newer success wins");
  assert.equal(snap.toggleConflict, false);
});

test("a failed credential read stays unknown and a later save clears it", async () => {
  let written = false;
  const remote = {
    $on: () => () => {},
    credentials: {
      describe: async (refs) => {
        const list = Array.isArray(refs) ? refs : [refs];
        if (!written) return { ok: false, error: { message: "nope" } };
        return {
          ok: true,
          value: Object.fromEntries(list.map((ref) => [ref, { configured: ref === "BRAVE_API_KEY", writable: true }])),
        };
      },
      set: async () => { written = true; return { ok: true }; },
    },
  };
  const { props, store, component } = bootCard({ remote });
  await waitForCredentials(store);
  const failed = store.getSnapshot();
  assert.equal(failed.keyState.BRAVE_API_KEY.configured, undefined, "a read failure is not 'not configured'");
  assert.ok(failed.readErrors.some((f) => f.ref === "BRAVE_API_KEY"));
  const badges = flatten(component, props).filter((n) =>
    n.type === "span" && n.props.className === "wsc-badge" && n.props.children === "keyReadFailedBadge"
  );
  // 9 required + 4 optional (searxng, exa, firecrawl, tinyfish).
  assert.equal(badges.length, 13, "all keyed and optional badges say read failed");
  const checking = flatten(component, props).filter((n) =>
    n.type === "span" && n.props.className === "wsc-badge" && n.props.children === "keyChecking"
  );
  assert.equal(checking.length, 0, "a failed read must not render as still checking");
  props.editKey("BRAVE_API_KEY", "sk-test");
  await props.save();
  const saved = store.getSnapshot();
  assert.equal(saved.keyState.BRAVE_API_KEY.configured, true);
  assert.equal(saved.readErrors.some((f) => f.ref === "BRAVE_API_KEY"), false);
});

test("an explicit enabledBackends override replaces and disables the switches", async () => {
  const seen = [];
  const { props, store, component } = bootCard({
    settings: {
      ok: true, writable: true,
      value: { enabledBackends: ["exa"], enableExa: false, enableBrave: true },
      base: {}, user: { enabledBackends: ["exa"] }, revision: 1,
    },
    onWrite: async ({ body }) => {
      seen.push(JSON.parse(body));
      return { ok: true, writable: true, value: { enableExa: false, enableBrave: true }, base: {}, user: {}, revision: 2 };
    },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  assert.equal(store.getSnapshot().overrideSource, "user");
  let nodes = flatten(component, props);
  assert.ok(nodes.find((n) => n.props.id === "wsc-override-hint"), "the override banner is visible");
  let toggles = nodes.filter((n) => n.type === "input" && n.props.type === "checkbox");
  assert.equal(toggles.length, 15);
  assert.ok(toggles.every((n) => n.props.disabled === true), "all backend switches are disabled");
  assert.equal(toggles.filter((n) => n.props.checked === true).length, 1, "only the override list is enabled");
  const clear = nodes.find((n) => n.type === "button" && n.props.children === "clearOverride");
  assert.ok(clear, "the user override offers a clear action");
  await clear.props.onClick();
  assert.deepEqual(seen.at(-1).ops, [{ op: "unset", path: ["enabledBackends"] }]);
  nodes = flatten(component, props);
  assert.equal(nodes.some((n) => n.props.id === "wsc-override-hint"), false);
  toggles = nodes.filter((n) => n.type === "input" && n.props.type === "checkbox");
  assert.ok(toggles.every((n) => n.props.disabled === false));
});

test("an override listing the DeepSeek API keeps it counted and locked", async () => {
  const { props, component } = bootCard({
    settings: {
      ok: true, writable: true,
      value: { enabledBackends: ["deepseekApi"], deepseekApiEnabled: false },
      base: {}, user: { enabledBackends: ["deepseekApi"] }, revision: 1,
    },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  assert.ok(nodes.find((n) => n.props?.id === "wsc-override-hint"), "the override banner is visible");
  const select = nodes.find((n) => n.type === "select" && n.props.id === "wsc-deepseekApiEnabled");
  assert.ok(select, "the DeepSeek switch renders");
  assert.equal(select.props.disabled, true, "a pinned backend switch is not editable");
  assert.equal(String(select.props.value), "true", "the pinned backend shows as enabled");
  const counts = nodes.filter((n) => n.type === "b").map((n) => String(n.props.children));
  assert.equal(counts[0], "1/16", "one of sixteen built-in backends is enabled");
});

test("a mixed override counts the DeepSeek API and a regular backend", async () => {
  const seen = [];
  const { props, component } = bootCard({
    settings: {
      ok: true, writable: true,
      value: { enabledBackends: ["deepseekApi", "exa"], enableExa: false, deepseekApiEnabled: false },
      base: {}, user: { enabledBackends: ["deepseekApi", "exa"] }, revision: 1,
    },
    onWrite: async ({ body }) => {
      seen.push(JSON.parse(body));
      return { ok: true, writable: true, value: { enableExa: false, deepseekApiEnabled: false }, base: {}, user: {}, revision: 2 };
    },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  let nodes = flatten(component, props);
  const counts = nodes.filter((n) => n.type === "b").map((n) => String(n.props.children));
  assert.equal(counts[0], "2/16", "both pinned backends count toward the total");
  const exa = nodes.find((n) => n.type === "input" && n.props.id === "wsc-backendGroup-exa");
  assert.equal(exa.props.checked, true);
  assert.equal(exa.props.disabled, true);
  const select = nodes.find((n) => n.type === "select" && n.props.id === "wsc-deepseekApiEnabled");
  assert.equal(String(select.props.value), "true");
  assert.equal(select.props.disabled, true);
  const clear = nodes.find((n) => n.type === "button" && n.props.children === "clearOverride");
  await clear.props.onClick();
  assert.deepEqual(seen.at(-1).ops, [{ op: "unset", path: ["enabledBackends"] }]);
  nodes = flatten(component, props);
  const selectAfter = nodes.find((n) => n.type === "select" && n.props.id === "wsc-deepseekApiEnabled");
  assert.equal(selectAfter.props.disabled, false, "clearing the override unlocks the switch");
});

test("the enabled counter includes the DeepSeek API and the metered advisory counts three", async () => {
  const { props, component } = bootCard({
    settings: {
      ok: true, writable: true,
      value: { deepseekApiEnabled: true },
      base: {}, user: {}, revision: 1,
    },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  const counts = nodes.filter((n) => n.type === "b").map((n) => String(n.props.children));
  assert.equal(counts[0], "1/16", "the DeepSeek switch counts as an enabled backend");
  const metered = nodes.find((n) => Array.isArray(n.props?.children) && n.props.children[0] === "statusMetered");
  assert.ok(metered, "the metered advisory renders");
  assert.match(String(metered.props.children.join("")), /\b3\b/, "all three metered backends are counted");
});

test("an empty or unknown enabledBackends list does not disable the switches", async () => {
  for (const list of [[], ["bogus"]]) {
    const { props, store, component } = bootCard({
      settings: { ok: true, writable: true, value: { enabledBackends: list, enableExa: true }, base: {}, user: { enabledBackends: list }, revision: 1 },
    });
    await waitForReady(props.hooks.unifiedSearchCard);
    assert.equal(store.getSnapshot().overrideSource, "user");
    const nodes = flatten(component, props);
    assert.equal(nodes.some((n) => n.props.id === "wsc-override-hint"), false, "no banner for an ineffective list");
    assert.ok(nodes.filter((n) => n.type === "input" && n.props.type === "checkbox").every((n) => n.props.disabled === false));
  }
});

test("a base-level override is fixed and has no clear button", async () => {
  const { props, component } = bootCard({
    settings: { ok: true, writable: true, value: { enabledBackends: ["exa"] }, base: { enabledBackends: ["exa"] }, user: {}, revision: 1 },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  const nodes = flatten(component, props);
  assert.ok(nodes.find((n) => n.props.id === "wsc-override-hint"));
  assert.equal(nodes.some((n) => n.type === "button" && n.props.children === "clearOverride"), false);
  assert.ok(nodes.filter((n) => n.type === "input" && n.props.type === "checkbox").every((n) => n.props.disabled === true));
});

test("a legacy scope reports the fields already applied when a later write fails", async () => {
  const module = loadModule();
  const registrations = [];
  let writes = 0;
  let loads = 0;
  const settingsScope = {
    bind: () => ({
      getSnapshot: () => ({ status: "ready", writable: true, value: { numResults: 8, concurrency: 6 }, base: {}, user: {}, revision: 1, mode: "scope" }),
      subscribe: () => () => {},
      accept: () => {},
      load: async () => { loads += 1; return undefined; },
      set: async () => {
        writes += 1;
        if (writes === 2) throw new Error("second write failed");
        return { ok: true };
      },
      unset: async () => ({ ok: true }),
    }),
  };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: (name) => (name === "settingsScope" ? settingsScope : undefined),
    slots: { inject: (_name, fn) => { fn(); }, register: (desc) => { registrations.push(desc); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const desc = registrations.find((r) => r && typeof r.inject === "function");
  const props = desc.inject();
  loads = 0;
  props.edit("numResults", "9");
  props.edit("concurrency", "5");
  await props.save();
  const snap = props.hooks.unifiedSearchCard.getSnapshot();
  assert.equal(writes, 2);
  assert.equal(loads, 1, "the controller resyncs after a partial legacy save");
  assert.equal(snap.partialApplied, 1);
  assert.equal(snap.failed, true);
  assert.equal(snap.stagedCount, 2, "staged drafts survive an idempotent retry");
});

function bootCardComponent({ props }) {
  const module = loadModule();
  const sections = [];
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_name, fn) => { sections.push(fn?.()); }, register: (desc, component) => { sections.push({ ...desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  return sections.find((entry) => entry && typeof entry.component === "function").component;
}

test("changing to a tier reports drafts it silently drops", async () => {
  const { props, store } = bootCard({
    settings: { ok: true, writable: true, value: { intervention: "balanced", numResults: 8, resultTelemetry: true }, base: {}, user: {}, revision: 1 },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "40");
  props.edit("resultTelemetry", "false");
  assert.equal(store.getSnapshot().stagedCount, 2);
  props.edit("intervention", "official");
  const snap = store.getSnapshot();
  assert.equal(snap.droppedDrafts, 2, "the two tier-ignored drafts must be counted");
  assert.equal(snap.stagedCount, 1, "only the intervention draft remains");
  const nodes = flatten(bootCardComponent({ props }), props);
  assert.ok(nodes.some((n) => n.type === "span" && n.props?.children === "draftsDropped"));
});

test("Save with no changes acknowledges instead of doing nothing", async () => {
  const { props, store, requests } = bootCard();
  const before = requests.length;
  await props.save();
  assert.equal(requests.length, before, "an empty save must not write");
  assert.ok(store.getSnapshot().savedAt > 0, "the live region gets a saved acknowledgement");
});

test("the card never emits a heading-level regression", async () => {
  const { props, component } = bootCard();
  await waitForReady(props.hooks.unifiedSearchCard);
  const levels = flatten(component, props).filter((n) => typeof n.type === "string" && /^h[1-6]$/.test(n.type)).map((n) => Number(n.type[1]));
  assert.deepEqual(levels, [...levels].sort((a, b) => a - b));
});

test("a failed refresh keeps the loaded form and its drafts", async () => {
  const { props, store } = bootCard({
    settings: { ok: true, writable: true, value: { numResults: 8 }, base: {}, user: {}, revision: 1 },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  props.edit("numResults", "9");
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ ok: false, reason: "busy" }) });
  await props.retry();
  const snap = store.getSnapshot();
  assert.equal(snap.unavailable, false, "a failed refresh is not a first-load failure");
  assert.equal(snap.refreshFailed, true);
  assert.equal(snap.value.numResults, 8, "the last good values stay visible");
  assert.equal(snap.stagedCount, 1, "the draft survives the failed refresh");
  const nodes = flatten(bootCardComponent({ props }), props);
  assert.ok(nodes.some((n) => n.type === "span" && n.props?.children === "refreshFailed"));
});

test("compact card CSS wraps actions and disables the switch affordance", () => {
  const src = readFileSync(CLIENT, "utf8");
  assert.match(src, /\.wsc-actions\{[^}]*flex-wrap:wrap/);
  assert.match(src, /\.wsc-strip\{[^}]*flex-wrap:wrap/);
  assert.match(src, /\.wsc-live\{[^}]*min-width:0/);
  assert.match(src, /\.wsc-toggle:has\(input:disabled\)\{[^}]*cursor:default/);
  assert.match(src, /\.wsc-toggleWrap\{/);
});

test("focus requests are issued by a failed Save, not by every edit", async () => {
  const { props, store } = bootCard();
  props.edit("numResults", "999");
  await props.save();
  const failed = store.getSnapshot();
  assert.equal(failed.failedFields.includes("numResults"), true);
  assert.equal(failed.focusRequest, 1);
  props.edit("numResults", "7");
  assert.equal(store.getSnapshot().focusRequest, 1, "editing must not steal focus again");
});

test("both locales define the tier-controlled label", () => {
  const src = readFileSync(CLIENT, "utf8");
  assert.equal((src.match(/^\s*tierControlled:/gm) ?? []).length, 2);
});

test("the custom-backends editor stages and saves a JSON array", async () => {
  const { props, store, lastWrite } = bootCard({
    settings: { ok: true, writable: true, value: { numResults: 8, customBackends: [] }, base: {}, user: {}, revision: 1 },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  const next = [{ id: "team", label: "Team", endpoint: "https://mcp.example/x", tool: "search", enabled: true }];
  props.edit("customBackends", JSON.stringify(next, null, 2));
  assert.equal(store.getSnapshot().stagedCount, 1);
  await props.save();
  const write = lastWrite();
  assert.deepEqual(write.ops, [{ op: "set", path: ["customBackends"], value: next }]);
});

test("the custom-backends editor rejects invalid JSON without a write", async () => {
  const { props, store, requests } = bootCard({
    settings: { ok: true, writable: true, value: { customBackends: [] }, base: {}, user: {}, revision: 1 },
  });
  await waitForReady(props.hooks.unifiedSearchCard);
  const before = requests.length;
  props.edit("customBackends", "{not json");
  await props.save();
  assert.equal(requests.length, before, "invalid JSON must not be posted");
  assert.deepEqual(store.getSnapshot().failedFields, ["customBackends"]);
  assert.equal(store.getSnapshot().failed, true);
});

test("research guidance toggle stages and saves as a boolean", async () => {
  const { props, lastWrite } = bootCard();
  props.edit("researchGuidance", "true");
  await props.save();
  assert.deepEqual(lastWrite().ops, [{ op: "set", path: ["researchGuidance"], value: true }],
    "the model-facing playbook toggle must persist as a boolean, not a string");
});

test("research guidance rejects a non-boolean draft instead of saving it", async () => {
  const { props, store, requests } = bootCard();
  props.edit("researchGuidance", "yes");
  await props.save();
  const snap = store.getSnapshot();
  assert.deepEqual(snap.failedFields, ["researchGuidance"]);
  assert.equal(snap.stagedCount, 1, "an invalid draft must stay staged");
  assert.equal(requests.filter((r) => r.method === "POST").length, 0, "nothing may be written");
});

// customBackends is the last value whose schema accepts what the provider may
// still reject: a bad endpoint or tool passes the JSON check, the backend is
// dropped from the fan-out, and until now nothing in the card said why.
test("R4-1 the card renders the custom-backend editor", async () => {
  const module = loadModule();
  const registrations = [];
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({
      ok: true, writable: true, revision: 1, base: {}, user: {},
      value: { numResults: 8, customBackends: [{ id: "acme", label: "Acme Search", endpoint: "https://mcp.acme.example/mcp", tool: "search" }] },
    }),
  });
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_n, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc, component } = registrations.find((r) => r && r.component) ?? {};
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  const hostProps = { ...injected, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => injected.hooks.unifiedSearchCard.getSnapshot();
  const nodes = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    nodes.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  const editor = nodes.find((n) => n.type === "textarea" && n.props?.["aria-label"] === "customTitle");
  assert.ok(editor, "custom backends must have an editor");
  const shown = JSON.parse(String(editor.props.value));
  assert.equal(shown[0].id, "acme", "the editor shows the stored declaration");
});

test("R4-2 invalid JSON in the custom-backend editor blocks the save", async () => {
  const module = loadModule();
  const registrations = [];
  let posts = 0;
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") {
      posts += 1;
      return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: {}, base: {}, user: {}, revision: 2 }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, revision: 1, base: {}, user: {}, value: { numResults: 8 } }) };
  };
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_n, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc } = registrations.find((r) => r && r.component) ?? {};
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  injected.edit("customBackends", "{ not json");
  await injected.save?.();
  assert.equal(posts, 0, "an unparseable array must not be sent");
  assert.ok(injected.hooks.unifiedSearchCard.getSnapshot().failedFields.includes("customBackends"));
});

test("R4-3 provider diagnostics render under the editor", async () => {
  const module = loadModule();
  const registrations = [];
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({
      ok: true, writable: true, revision: 1, base: {}, user: {},
      value: { numResults: 8, customBackends: [] },
      diagnostics: { customBackends: ['custom backend "acme" endpoint must be HTTPS'], domains: "includeDomains exceeds 20" },
    }),
  });
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: { inject: (_n, fn) => { fn(); }, register: (desc, component) => { registrations.push({ desc, component }); return () => {}; } },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  const { desc, component } = registrations.find((r) => r && r.component) ?? {};
  const injected = desc.inject();
  await waitForReady(injected.hooks.unifiedSearchCard);
  const hostProps = { ...injected, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => injected.hooks.unifiedSearchCard.getSnapshot();
  const texts = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    if (typeof node.props?.children === "string") texts.push(node.props.children);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  assert.ok(texts.some((line) => line.includes("customEntryInvalid") && line.includes("endpoint must be HTTPS")), texts.filter((l) => l.includes("customEntry")).join(" | "));
  assert.ok(texts.some((line) => line.includes("domainsInvalid") && line.includes("exceeds 20")), "the domain-filter error must be visible");
});

test("the discover button fills a custom backend from the endpoint, without saving", async () => {
  const settings = {
    ok: true, writable: true, revision: 3, base: {}, user: {},
    value: {
      numResults: 8,
      customBackends: [{ id: "team", label: "Team", endpoint: "https://mcp.example.com/mcp", enabled: false }],
    },
  };
  const { props, store, component, requests } = bootCard({
    settings,
    onWrite: ({ url }) => (url.includes("mcp-inspect")
      ? {
        ok: true, endpoint: "https://mcp.example.com/mcp", tools: ["search"], truncated: false, stateless: true,
        tool: "search",
        mapping: { resultsPath: "data.items", urlField: "link", titleField: "name", snippetField: "text", dateField: "date" },
        count: 4,
      }
      : { ok: true }),
  });
  // apply() starts bridge.load() without awaiting it; the card renders a
  // placeholder until that resolves.
  await waitForReady(props.hooks.unifiedSearchCard);
  const injected = props;
  const hostProps = { ...injected, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => store.getSnapshot();
  const found = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    if (node.props?.id === "wsc-customDiscover") found.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  assert.equal(found.length, 1, "the editor must render exactly one discover control");
  const button = found[0];
  assert.equal(button.props.disabled, false, "an entry without a tool or mapping is discoverable");

  await button.props.onClick();
  const probe = requests.filter((r) => r.method === "POST" && r.url.includes("mcp-inspect"));
  assert.equal(probe.length, 1);
  assert.deepEqual(JSON.parse(probe[0].body), { endpoint: "https://mcp.example.com/mcp" });

  const staged = store.getSnapshot().stagedText("customBackends");
  assert.ok(staged !== undefined, "the result fills the pending draft");
  const entries = JSON.parse(staged);
  assert.equal(entries[0].tool, "search");
  assert.equal(entries[0].stateless, true);
  assert.equal(entries[0].resultsPath, "data.items");
  assert.equal(entries[0].urlField, "link");
  assert.equal(entries[0].enabled, false, "discovery must not enable a backend");
  assert.equal(requests.filter((r) => r.url.endsWith("/api/unified-search/settings") && r.method === "POST").length, 0,
    "discovery must not write settings; the operator still saves");
});

test("a draft edit made during discovery is not overwritten", async () => {
  let release;
  let markProbeStarted;
  const probeStarted = new Promise((resolve) => { markProbeStarted = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const settings = {
    ok: true, writable: true, revision: 3, base: {}, user: {},
    value: {
      customBackends: [{
        id: "team", label: "Team", endpoint: "https://mcp.example.com/mcp", enabled: false,
      }],
    },
  };
  const { props, store, component } = bootCard({
    settings,
    onWrite: ({ url }) => (url.includes("mcp-inspect")
      ? (markProbeStarted(), gate.then(() => ({
        ok: true, endpoint: "https://mcp.example.com/mcp", tool: "search",
        mapping: { resultsPath: "results", urlField: "url", titleField: "title", snippetField: "snippet", dateField: "date" },
        count: 1,
      })))
      : { ok: true }),
  });
  await waitForReady(store);
  const hostProps = { ...props, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => store.getSnapshot();
  const found = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    if (node.props?.id === "wsc-customDiscover") found.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  const click = found[0].props.onClick();
  await probeStarted;
  const edited = JSON.stringify([{
    id: "team", label: "Team", endpoint: "https://mcp.example.com/mcp", tool: "search",
    resultsPath: "data.items", urlField: "link", titleField: "name", snippetField: "text", dateField: "date",
  }], null, 2);
  props.edit("customBackends", edited);
  release();
  await click;
  assert.equal(store.getSnapshot().stagedText("customBackends"), edited,
    "the operator's edit is newer than the probe result");
});

test("the discover button stays disabled when every entry is complete", async () => {
  const settings = {
    ok: true, writable: true, revision: 3, base: {}, user: {},
    value: {
      customBackends: [{
        id: "team", label: "Team", endpoint: "https://mcp.example.com/mcp", tool: "search",
        resultsPath: "results", urlField: "url", titleField: "title", snippetField: "snippet", dateField: "date",
      }],
    },
  };
  const { props, store, component } = bootCard({ settings });
  await waitForReady(props.hooks.unifiedSearchCard);
  const hostProps = { ...props, t: (key) => key };
  hostProps.useUnifiedSearchCard = () => store.getSnapshot();
  const found = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === "function") { walk(node.type(node.props ?? {})); return; }
    if (node.props?.id === "wsc-customDiscover") found.push(node);
    walk(node.props?.children ?? []);
  };
  walk(component(hostProps));
  assert.equal(found[0]?.props.disabled, true);
});

/* ------------------------------------------------------------------ */
/* settings navigation icon                                            */
/* ------------------------------------------------------------------ */

/**
 * Boot the module and return every slot registration it made.
 * The shell addresses `settings.section.icon` by section id, so both the id
 * match and the glyph itself are worth pinning.
 */
function bootRegistrations() {
  const module = loadModule();
  const registrations = [];
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, writable: true, value: {}, base: {}, user: {}, revision: 1 }) });
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    locale: { register() {}, bind: () => (key) => key },
    get: () => undefined,
    slots: {
      inject: (_name, fn) => { fn(); },
      register: (desc, component) => { registrations.push({ desc, component }); return () => {}; },
    },
    remote: { $on: () => () => {} },
  };
  module.apply(ctx);
  return registrations;
}

test("the settings icon is registered under the section's own id", () => {
  const registrations = bootRegistrations();
  const section = registrations.find((r) => r.desc?.name === "settings.section");
  const icon = registrations.find((r) => r.desc?.name === "settings.section.icon");
  assert.ok(section, "the settings section must be registered");
  assert.ok(icon, "a settings.section.icon registration replaces the shell's generic gear");
  // The shell renders an icon with `only: row.id`; a mismatched id never shows.
  assert.equal(icon.desc.id, section.desc.id, "the icon id must equal the section id or it never renders");
});

test("the settings icon is a magnifier drawn with currentColor", () => {
  const icon = bootRegistrations().find((r) => r.desc?.name === "settings.section.icon");
  const element = icon.component({ size: 16, active: false });
  assert.equal(element.type, "svg");
  assert.equal(element.props.viewBox, "0 0 16 16");
  assert.equal(element.props["aria-hidden"], "true", "the shell already hides the slot; the svg must agree");
  assert.equal(element.props.focusable, "false");
  assert.equal(element.props.width, 16);
  assert.equal(element.props.height, 16);

  const children = element.props.children.flat(Infinity).filter((c) => c && typeof c === "object");
  const kinds = children.map((c) => c.type);
  assert.ok(kinds.includes("circle"), "a lens");
  assert.ok(kinds.includes("path"), "a handle");
  assert.equal(kinds.filter((k) => k === "rect").length, 3, "three result bars inside the lens");

  const colors = [];
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const p = node.props ?? {};
    for (const key of ["fill", "stroke"]) if (typeof p[key] === "string") colors.push(p[key]);
    walk(p.children);
  };
  walk(element);
  assert.ok(colors.length > 0);
  for (const color of colors) {
    assert.equal(color === "none" || color === "currentColor", true,
      `the icon must inherit its color, found ${color}`);
  }
  // The theme-token rule from the card CSS applies here too: no raw colors.
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(JSON.stringify(element.props)), false,
    "no hardcoded colors");
});

test("the settings icon follows size and the active state", () => {
  const icon = bootRegistrations().find((r) => r.desc?.name === "settings.section.icon");
  const small = icon.component({ size: 16, active: false });
  const large = icon.component({ size: 20, active: false });
  assert.equal(large.props.width, 20);
  assert.equal(large.props.height, 20);
  assert.equal(small.props.width, 16);

  const strokeOf = (element) => element.props.children.flat(Infinity)
    .find((c) => c && c.type === "circle").props.strokeWidth;
  assert.notEqual(strokeOf(icon.component({ size: 16, active: true })), strokeOf(small),
    "the selected row must read differently");

  // No props at all must not crash: the shell may render before injecting.
  const bare = icon.component({});
  assert.equal(bare.props.width, 16);
});

test("the client bundle does not import host icon primitives", () => {
  const src = readFileSync(CLIENT, "utf8");
  assert.equal(/dsh-client-ui-primitives/.test(src), false,
    "host icon exports move between versions; the glyph is drawn locally");
});
