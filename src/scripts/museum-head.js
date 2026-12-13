// Miniature artwork frames must be identified before deferred viewers start.
(() => {
  if (new URLSearchParams(location.search).get('studio-peek') !== '1' || window.parent === window) return;
  const interactivePreviewLimit = Number(document.currentScript.dataset.limit);
  if (!Number.isSafeInteger(interactivePreviewLimit) || interactivePreviewLimit < 12) return;
  let sameOrigin = false;
  try { sameOrigin = window.parent.location.origin === location.origin; } catch { return; }
  if (!sameOrigin) return;
  const match = location.pathname.match(/\/works\/(.+?)\/?$/);
  if (!match) return;
  let work;
  try { work = decodeURIComponent(match[1]); } catch { return; }
  document.documentElement.classList.add('studio-peek');
  const send = type => window.parent.postMessage({ type, work }, location.origin);
  if (window.parent !== window.top) {
    document.documentElement.classList.add('studio-peek-unavailable');
    send('atrium-studio-peek-unavailable');
    return;
  }
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  let nativeViewer = null;
  function stopMotion() {
    if (!nativeViewer || (!reduce.matches && !navigator.connection?.saveData)) return;
    const turn = nativeViewer.querySelector('[data-tool-rotate]');
    if (turn && (turn.getAttribute('aria-pressed') === 'true' || /^Pause\b/.test(turn.getAttribute('aria-label') || ''))) turn.click();
  }
  document.addEventListener('atrium:viewer-ready', event => {
    if (!(event.target instanceof Element) || !event.target.matches('#sculpture > [data-viewer]')) return;
    nativeViewer = event.target;
    // The native viewer binds its existing Turn control immediately after dispatch.
    // A microtask stops motion before the next animation frame without changing data.
    queueMicrotask(() => { stopMotion(); send('atrium-studio-peek-ready'); });
  }, true);
  document.addEventListener('atrium:viewer-error', event => {
    if (event.target instanceof Element && event.target.matches('#sculpture > [data-viewer]')) send('atrium-studio-peek-unavailable');
  }, true);
  reduce.addEventListener('change', stopMotion);
  navigator.connection?.addEventListener('change', stopMotion);
  document.addEventListener('DOMContentLoaded', () => {
    const viewers = document.querySelectorAll('#sculpture > [data-viewer]');
    const viewer = viewers[0];
    const bytes = Number(viewer?.dataset.peekBytes);
    if (viewers.length !== 1 || !viewer.querySelector('[data-stage][data-peek-glb]:not([data-peek-glb=""])')
      || !Number.isSafeInteger(bytes) || bytes < 12 || bytes > interactivePreviewLimit) {
      document.documentElement.classList.add('studio-peek-unavailable');
      send('atrium-studio-peek-unavailable');
    }
  }, { once: true });
})();
