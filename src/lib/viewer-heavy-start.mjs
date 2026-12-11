// Session notes that let a heavy automatic start recover from a killed page.
const STARTED = 'atrium:heavy-model-started';
const HELD = 'atrium:heavy-model-held';

function sessionStore() {
  try { return globalThis.sessionStorage ?? null; } catch { return null; }
}

/**
 * A page that is killed while it loads or first draws a heavy model cannot tidy
 * up, so its "started" note survives into the reload. That reload holds the
 * model behind its size-labelled control instead of repeating the crash, and
 * keeps holding it in this tab until a start completes. Blocked or missing
 * storage disables the guard and leaves the start automatic.
 * @param {string} model The stage's model address.
 * @param {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null} [store]
 */
export function heavyStartGuard(model, store = sessionStore()) {
  const read = key => { try { return store?.getItem(key) ?? null; } catch { return null; } };
  const write = (key, value) => {
    try {
      if (value === null) store?.removeItem(key);
      else store?.setItem(key, value);
    } catch { /* The guard is optional. */ }
  };
  if (read(STARTED) === model) {
    write(HELD, model);
    write(STARTED, null);
  }
  return {
    /** The last attempt at this model in this tab never finished or failed cleanly. */
    interrupted: read(HELD) === model,
    /** A start is in progress while the page is visible. */
    begin() { write(STARTED, model); },
    /** The page is leaving, hiding, or handled a failure itself. */
    pause() { if (read(STARTED) === model) write(STARTED, null); },
    /** The model has been live long enough to trust on this device. */
    complete() {
      if (read(STARTED) === model) write(STARTED, null);
      if (read(HELD) === model) write(HELD, null);
    },
  };
}
