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

// This small, shared script runs before paint. Only fixed palette IDs can
// reach CSS. Preview links are local to this page and don't set a cookie.
(() => {
  // Two related surfaces and one contrasting accent, followed by text colours.
  const palettes = {
    'ink-blue': ['#080F1C', '#1D3856', '#FFB294', '#F6F8FF', '#BACCE2'],
    'charcoal': ['#191918', '#373735', '#F3C778', '#FFFAED', '#D3CDC2'],
    'oxblood': ['#210B12', '#602133', '#A7DED5', '#FFF2E7', '#E2BEC2'],
    'night-shift': ['#0D0E10', '#24262A', '#FFDD42', '#FAF9F4', '#BFC2C7'],
    'ultramarine': ['#0B0D27', '#2E336C', '#FFE06C', '#FAFAFF', '#C6CEFF'],
    'smoked-clay': ['#302521', '#594137', '#A6DEEA', '#FFF5E8', '#E6D0C2'],
    'aubergine': ['#1E0C2C', '#512365', '#D4E8A3', '#FFF5FC', '#DDC4E7'],
    'petrol': ['#072129', '#03545F', '#FFC09F', '#F3FFFE', '#BFDFE2'],
    'vermilion': ['#230D09', '#85240F', '#B6E0E5', '#FFF3E1', '#F0C4B5'],
    'carbon': ['#070708', '#1B1C20', '#D5FA51', '#F7F8F3', '#BCBFC2'],
    'ocean-drive': ['#181315', '#462E36', '#88D7D0', '#FFF7EC', '#DCCCD1'],
    'cross-harbour': ['#0E1012', '#293338', '#F39C79', '#F6F6F4', '#C4CDD1'],
  };
  // January through December. Each study runs for one calendar month.
  const months = [
    'ink-blue', 'aubergine', 'ocean-drive', 'charcoal', 'ultramarine', 'smoked-clay',
    'carbon', 'vermilion', 'petrol', 'oxblood', 'cross-harbour', 'night-shift',
  ];
  const month = new Intl.DateTimeFormat('en-US', { month: 'numeric', timeZone: 'America/New_York' });
  const root = document.documentElement;
  const requested = new URLSearchParams(location.search).get('palette');
  const preview = Object.hasOwn(palettes, requested) ? requested : null;
  function apply() {
    const inherited = root.classList.contains('studio-peek') && window.parent.document.documentElement.dataset.atriumPalette;
    const name = preview || inherited || months[Number(month.format(new Date())) - 1];
    if (root.dataset.atriumPalette === name || !Object.hasOwn(palettes, name)) return;
    const [page, gallery, accent, ink, muted] = palettes[name];
    root.dataset.atriumPalette = name;
    const colors = {
      '--v3-void': page, '--atrium-gallery': gallery, '--v3-ink': ink, '--v3-muted': muted,
      '--v3-signal': accent, '--v3-veil': page.slice(1).match(/../g).map(hex => parseInt(hex, 16)).join(', '),
    };
    for (const [key, value] of Object.entries(colors)) root.style.setProperty(key, value);
    document.querySelector('meta[name="theme-color"]').content = page;
  }
  if (preview) apply();
  else {
    // Refresh open tabs at the top of the hour (including New York midnight)
    // and when a suspended tab or a browser history entry comes back.
    function watch() {
      apply();
      setTimeout(watch, 3600000 - Date.now() % 3600000);
    }
    watch();
    window.addEventListener('pageshow', apply);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) apply(); });
  }
})();
