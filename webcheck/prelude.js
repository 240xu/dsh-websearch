// Host protocol for the plugin bundle: the loader and the settings route stub
// must exist before client.js runs, because the bundle calls load() at parse time.
(function () {
  const FIXTURE = {
    ok: true,
    writable: true,
    revision: 7,
    base: {},
    user: {},
    value: {
      numResults: 8,
      intervention: "balanced",
      enabledBackends: ["exa", "parallel", "ddg"],
      readerFallback: true,
      readerBaseURL: "https://reader.internal.example",
      customBackends: [{ id: "acme", label: "Acme Search", endpoint: "https://mcp.acme.example/mcp", tool: "search" }],
    },
    diagnostics: {
      customBackends: ['custom backend "acme" endpoint must be HTTPS'],
      domains: "includeDomains accepts at most 20 entries",
    },
  };

  const posts = [];
  window.__HARNESS_POSTS__ = posts;

  window.__ModuleLoader__ = {
    load({ id, factory }) {
      const require = (name) => {
        if (name === "react") return window.React;
        if (name === "react/jsx-runtime") return window.ReactJSXRuntime;
        throw new Error(`unexpected module ${name}`);
      };
      window.__PLUGIN__ = { id, exports: factory(require) };
    },
  };

  window.fetch = async (url, init) => {
    const target = String(url);
    if (init && init.method === "POST") {
      posts.push({ target, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true, writable: true, revision: 8, value: FIXTURE.value, base: {}, user: {} }) };
    }
    if (target.includes("/api/unified-search/settings")) {
      return { ok: true, status: 200, json: async () => FIXTURE };
    }
    return { ok: false, status: 404, json: async () => ({ ok: false }) };
  };


  window.__FIXTURE__ = FIXTURE;
})();
