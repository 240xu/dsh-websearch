// tests/custom-mcp-ready.test.js — provider readiness must respect a custom MCP
// backend's authRef instead of reporting it ready without the credential.
//
// Fixtures only: no live host, network, or credentials.
//
// Run: node --test tests/custom-mcp-ready.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { createUnifiedSearchProvider } from "../lib/provider.js";
import { createCustomMcpBackend } from "../lib/custom/mcp.js";
import { resolveOptions } from "../lib/index.js";

const REF = "DSH_CORE_FIX_CUSTOM_KEY";

function customOpts(ctx, authRef) {
  const opts = resolveOptions(ctx, {
    customBackends: [{
      id: "team", label: "Team", endpoint: "https://mcp.example.com/mcp",
      tool: "search", enabled: true, ...(authRef === "" ? {} : { authRef }),
    }],
  });
  const id = "custom:team";
  assert.ok(opts.enabledBackends.includes(id), "the enabled custom backend enters the selection");
  const provider = createUnifiedSearchProvider({
    ctx,
    cache: undefined,
    history: undefined,
    backends: {},
    // Isolate the custom backend from the keyless defaults for this check.
    resolveOptions: () => ({ ...opts, enabledBackends: [id] }),
  });
  return { opts, id, provider };
}

test("createCustomMcpBackend exposes requiresKey and its credential resolver", async () => {
  const keyed = createCustomMcpBackend({
    id: "team", label: "Team", endpoint: "https://mcp.example.com/mcp", tool: "search",
    authRef: REF,
  }, { resolveApiKey: async () => "resolved" });
  assert.equal(keyed.requiresKey, true);
  assert.equal(keyed.requiresCredential, true);
  assert.equal(await keyed.resolveApiKey(), "resolved");

  const keyless = createCustomMcpBackend({
    id: "free", label: "Free", endpoint: "https://mcp.example.com/mcp", tool: "search", authRef: "",
  }, {});
  assert.equal(keyless.requiresKey, false);
});

test("custom backend with authRef is not ready while its credential is missing", async () => {
  const previous = process.env[REF];
  delete process.env[REF];
  try {
    const ctx = {
      get(name) {
        if (name === "credentials") return { resolve: async () => undefined };
        return undefined;
      },
    };
    const { opts, id, provider } = customOpts(ctx, REF);
    assert.equal(opts.backends[id].requiresKey, true, "the backend publishes requiresKey");
    assert.equal(opts.backends[id].requiresCredential, true);
    assert.equal(provider.available(), true,
      "availability stays structural, like built-in keyed backends");
    assert.equal(await provider.ready(), false,
      "ready() must wait for the authRef credential to resolve");
  } finally {
    if (previous === undefined) delete process.env[REF];
    else process.env[REF] = previous;
  }
});

test("custom backend with authRef becomes ready when its credential resolves", async () => {
  const previous = process.env[REF];
  delete process.env[REF];
  try {
    const ctx = {
      get(name) {
        if (name === "credentials") {
          return { resolve: async (ref) => (ref === REF ? { value: "sk-live-custom-key" } : undefined) };
        }
        return undefined;
      },
    };
    const { provider } = customOpts(ctx, REF);
    assert.equal(await provider.ready(), true);
  } finally {
    if (previous === undefined) delete process.env[REF];
    else process.env[REF] = previous;
  }
});

test("custom backend without authRef is keyless and ready", async () => {
  const ctx = { get: () => undefined };
  const { opts, id, provider } = customOpts(ctx, "");
  assert.equal(opts.backends[id].requiresKey, false);
  assert.equal(await provider.ready(), true);
});
