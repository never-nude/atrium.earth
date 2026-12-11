export const AUTO_START_MODEL_LIMIT = 3_000_000;
export const INLINE_AUTO_LOAD_LIMIT = 25_000_000;

export function isWithinInitialPreviewBudget(bytes) {
  return Number.isSafeInteger(bytes) && bytes > 0 && bytes <= AUTO_START_MODEL_LIMIT;
}

export function requiresModelActivation(bytes) {
  return !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > INLINE_AUTO_LOAD_LIMIT;
}

/**
 * How a stage starts its model.
 * - `automatic`: at or below the inline limit. No control is rendered.
 * - `tap`: above the limit, or unmeasured, anywhere but the work's own page.
 *   The model waits for its size-labelled control.
 * - `auto`: above the limit, or unmeasured, on the work's own page. The model
 *   starts without a tap and keeps the size-labelled control as a fallback.
 * @param {unknown} bytes
 * @param {{ ownPage?: boolean }} [options]
 * @returns {'automatic' | 'tap' | 'auto'}
 */
export function modelActivation(bytes, { ownPage = false } = {}) {
  if (!requiresModelActivation(bytes)) return 'automatic';
  return ownPage ? 'auto' : 'tap';
}

/**
 * Whether a stage waits for its size-labelled control in this browser.
 * An explicit request from the parent page always starts the model. A work's
 * own page waits only inside a miniature nobody asked for, when the browser
 * asks to save data, or after its last attempt ended with the page being killed.
 * @param {string | undefined} activation
 * @param {{ explicit?: boolean, miniature?: boolean, saveData?: boolean, interrupted?: boolean }} [conditions]
 */
export function waitsForModelTap(activation, { explicit = false, miniature = false, saveData = false, interrupted = false } = {}) {
  if (explicit) return false;
  if (activation === 'tap') return true;
  return activation === 'auto' && Boolean(miniature || saveData || interrupted);
}

export function modelSizeLabel(bytes) {
  return Number.isSafeInteger(bytes) && bytes > 0 ? `${(bytes / 1e6).toFixed(1)} MB` : 'size unavailable';
}
