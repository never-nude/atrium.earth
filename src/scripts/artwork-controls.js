// Both the work and the original scan use the same native viewer controls.
// Move the existing nodes so the viewer keeps its state and event bindings.
const viewer = document.querySelector('#sculpture > [data-viewer]');
const start = viewer?.querySelector('[data-viewer-start]');
const tools = viewer?.querySelector('[data-immersive-tools]');
const settings = viewer?.querySelector('[data-display-controls]');

if (start && tools && settings && !document.documentElement.classList.contains('studio-peek')) {
  const row = document.createElement('div');
  row.className = 'v3-object-viewer-controls';
  start.after(row);
  row.append(tools, ...viewer.querySelectorAll('[data-spatial], [data-spatial-unavailable]'));

  const summary = settings.querySelector('summary');
  summary.firstChild.textContent = '3D settings ';
  summary.querySelector('span').setAttribute('aria-hidden', 'true');
  settings.classList.add('work-viewer-settings');
  const panel = settings.querySelector('.immersive-light__panel');
  panel.classList.add('work-settings-panel');
  const zoom = document.createElement('div');
  zoom.className = 'work-zoom';
  zoom.append('Zoom', tools.querySelector('[data-zoom-out]'), tools.querySelector('[data-zoom-in]'));
  panel.prepend(zoom, tools.querySelector('[data-tool-wire]'));
  tools.prepend(settings);

  // Let Escape dismiss the open panel before the viewer's full-screen overlay.
  viewer.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !settings.open || event.defaultPrevented || event.target.closest('dialog[open]')) return;
    event.preventDefault();
    settings.open = false;
    summary.focus({ preventScroll: true });
  }, true);
  const dismiss = event => {
    if (!settings.open || settings.contains(event.target)) return;
    // Keep the in-flow phone panel open while another control is being used.
    // A desktop popover can dismiss immediately without shifting the targets.
    if (getComputedStyle(panel).position !== 'static') settings.open = false;
  };
  tools.querySelector('[data-tool-fullscreen]').addEventListener('click', () => { settings.open = false; });
  document.addEventListener('pointerdown', dismiss);
  // WebKit may focus the containing section during a button press.
  // Closing then would move the button before the click arrives.
  document.addEventListener('focusin', event => {
    if (!event.target.contains(settings)) dismiss(event);
  });
}

// A round trip to the original scan keeps exhibition and map navigation intact.
const params = new URLSearchParams(location.search);
if (params.has('exhibition') || params.get('origin') === 'world') {
  const selected = new URLSearchParams();
  for (const key of ['exhibition', 'visit', 'stop', 'origin', 'place', 'mode', 'from', 'to']) {
    for (const value of params.getAll(key)) selected.append(key, value);
  }
  for (const link of document.querySelectorAll('.detail-links a, .work-record-actions a')) {
    link.search = selected.toString();
  }
}
