// tests/lib/client-fixtures.js — shared isolation helpers for the client
// settings-card tests. The tests boot the real lib/client.js bundle into a fake
// window, so any global they replace (fetch, document) and any async state they
// await must be restored or observed explicitly.

const DEFAULT_TIMEOUT_MS = 5000;

/** Capture whether each named global is an own property and its current value. */
export function captureGlobals(...names) {
  const snapshots = names.map((name) => ({
    name,
    present: Object.hasOwn(globalThis, name),
    value: globalThis[name],
  }));
  return {
    restore() {
      for (const snapshot of snapshots) {
        if (snapshot.present) globalThis[snapshot.name] = snapshot.value;
        else delete globalThis[snapshot.name];
      }
    },
  };
}

/** Set one global for the duration of `fn`, restoring its exact prior state. */
export function withGlobal(name, value, fn) {
  const snapshot = captureGlobals(name);
  globalThis[name] = value;
  try {
    return fn();
  } finally {
    snapshot.restore();
  }
}

/** Resolve on the first snapshot matching `predicate`, or reject after a bound. */
export function waitForSnapshot(store, predicate, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const current = store.getSnapshot();
    if (predicate(current)) {
      resolve(current);
      return;
    }
    let unsubscribe;
    const timer = setTimeout(() => {
      unsubscribe?.();
      reject(new Error(`timed out after ${timeoutMs}ms waiting for client card state`));
    }, timeoutMs);
    unsubscribe = store.subscribe(() => {
      const snapshot = store.getSnapshot();
      if (!predicate(snapshot)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(snapshot);
    });
  });
}

/** Wait until the routes bridge has delivered its first settings snapshot. */
export function waitForReady(store, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return waitForSnapshot(store, (snapshot) => snapshot.ready === true, timeoutMs);
}

/** Wait until the initial credential reads have all settled. */
export function waitForCredentials(store, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return waitForSnapshot(store, (snapshot) => {
    const states = Object.values(snapshot.keyState ?? {});
    return snapshot.ready === true
      && states.length > 0
      && states.every((state) => state.pending === false);
  }, timeoutMs);
}

/** Yield one event-loop turn so released promise chains have run to completion. */
export function nextTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}
