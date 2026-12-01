// Real-browser harness for the plugin settings card.
//
// The plugin ships a host-protocol bundle: window.__ModuleLoader__.load({ id,
// factory }) with a `require` that resolves the two React faces. This page
// provides exactly that, mounts the card with a fake Cordis context, and serves
// the settings payload from a fixture so the browser exercises the real card DOM
// against the real route payload shape.
(function () {
  const FIXTURE = window.__FIXTURE__;

  async function boot() {
    const plugin = window.__PLUGIN__;
    const registrations = [];
    const listeners = new Set();
    const hooks = {};

    const ctx = {
      effect: (fn) => { const dispose = fn(); return () => dispose && dispose(); },
      get: (name) => (name === "slots" ? ctx.slots : undefined),
      locale: { register() {}, bind: () => (key) => key },
      slots: {
        inject(name, fn) { fn(); },
        register(desc, component) { registrations.push({ desc, component }); return () => {}; },
      },
      remote: {
        $on() { return () => {}; },
      },
    };

    plugin.exports.apply(ctx);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const { desc, component } = registrations[0];
    const injected = desc.inject();
    const hostProps = { ...injected, t: (key) => key };
    // Subscribe, not just read: the real host hook re-renders the card when the
    // controller republishes, and the interaction checks depend on that.
    const card = injected.hooks.unifiedSearchCard;
    hostProps.useUnifiedSearchCard = () => window.React.useSyncExternalStore(card.subscribe, card.getSnapshot);
    // Reading a hook outside render has no dispatcher; the harness only needs the
    // raw snapshot for its assertions.
    window.__HARNESS_STATE__ = card.getSnapshot();
    // Machine-readable audit of the rendered DOM: audits must quote a command, not
    // a screenshot alone (see docs/audit/187).
    window.__HARNESS_AUDIT__ = () => {
      const controls = [...document.querySelectorAll("#root input, #root select, #root textarea")];
      const ids = controls.map((el) => el.id).filter(Boolean);
      const duplicateIds = ids.filter((id, i) => ids.indexOf(id) !== i);
      return {
        controls: controls.length,
        missingIdOrName: controls.filter((el) => !el.id && !el.name).length,
        duplicateIds,
        selects: [...document.querySelectorAll("#root select")].map((el) => el.id),
        toggles: [...document.querySelectorAll('#root input[type="checkbox"]')].map((el) => el.id),
      };
    };

    const root = window.ReactDOMClient.createRoot(document.getElementById("root"));
    root.render(window.React.createElement(component, hostProps));
    window.__HARNESS_EDIT__ = injected.edit;
    window.__HARNESS_SAVE__ = injected.save;
    window.__HARNESS_READY__ = true;
  }

  boot().catch((error) => {
    document.getElementById("root").textContent = `harness failed: ${error && error.message}`;
    window.__HARNESS_ERROR__ = String(error && error.message);
  });
})();
