export const AUTO_START_MODEL_LIMIT = 3_000_000;
export const INTERACTIVE_PREVIEW_LIMIT = 10_000_000;
export const MODEL_SIZE_DISCLOSURE_THRESHOLD = 25_000_000;

export function isWithinInitialPreviewBudget(bytes) {
  return Number.isSafeInteger(bytes) && bytes > 0 && bytes <= AUTO_START_MODEL_LIMIT;
}

export function isWithinInteractivePreviewBudget(bytes) {
  return Number.isSafeInteger(bytes) && bytes >= 12 && bytes <= INTERACTIVE_PREVIEW_LIMIT;
}

export function shouldDiscloseModelSize(bytes) {
  return !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MODEL_SIZE_DISCLOSURE_THRESHOLD;
}

export function modelSizeLabel(bytes) {
  return Number.isSafeInteger(bytes) && bytes > 0 ? `${(bytes / 1e6).toFixed(1)} MB` : 'size unavailable';
}
