import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const head = readFileSync(new URL('../src/scripts/museum-head.js', import.meta.url), 'utf8');
function load({ now = '2026-12-12T23:00:00Z', search = '', parentPalette } = {}) {
  const values = {};
  const events = {};
  const classes = new Set();
  const root = {
    dataset: {}, classList: { add: c => classes.add(c), contains: c => classes.has(c) },
    style: { setProperty: (k, v) => { values[k] = v; } },
  };
  const meta = {};
  const location = { search, origin: 'http://localhost', pathname: '/works/laocoon/' };
  const on = (name, fn) => { events[name] = fn; };
  const document = {
    documentElement: root, addEventListener: on, currentScript: { dataset: { limit: '10000000' } },
    querySelector(key) { assert.equal(key, 'meta[name="theme-color"]'); return meta; },
  };
  const window = { location, document, addEventListener: on, matchMedia: () => ({ addEventListener() {} }) };
  window.top = window.parent = parentPalette ? {
    location, document: { documentElement: { dataset: { atriumPalette: parentPalette } } },
  } : window;
  let instant = Date.parse(now);
  class Clock extends Date {
    constructor() { super(instant); }
    static now() { return instant; }
  }
  runInNewContext(head, { window, document, navigator: {}, location, URLSearchParams, Date: Clock,
    setTimeout(fn, delay) { events.timeout = fn; events.delay = delay; },
  });
  return { values, events, meta, palette: () => root.dataset.atriumPalette,
    advance(to, event) { instant = Date.parse(to); events[event](); } };
}

test('changes at the New York month boundary and on tab restore', () => {
  const view = load({ now: '2027-01-01T04:59:59Z' });
  const december = view.palette();
  assert.equal(december, 'night-shift');
  assert.equal(view.events.delay, 1000);
  view.advance('2027-01-01T05:00:00Z', 'timeout');
  assert.notEqual(view.palette(), december);
  assert.equal(view.meta.content, view.values['--v3-void']);
  view.advance('2027-12-15T12:00:00Z', 'pageshow');
  assert.equal(view.palette(), december);
  view.advance('2027-09-01T03:59:00Z', 'visibilitychange');
  const august = view.palette();
  view.advance('2027-09-01T04:00:00Z', 'timeout');
  assert.notEqual(view.palette(), august);
});

test('a fixed preview also applies to its miniature and unknown names cannot inject CSS', () => {
  const fixed = load({ search: '?palette=oxblood' });
  assert.equal(fixed.values['--v3-void'], '#210B12');
  assert.equal(fixed.values['--atrium-gallery'], '#602133');
  const miniature = load({ search: '?studio-peek=1', parentPalette: 'oxblood' });
  assert.deepEqual(miniature.values, fixed.values);
  for (const name of ['constructor', '__proto__', 'url(https://invalid)', '#fff']) {
    assert.equal(load({ search: '?palette=' + encodeURIComponent(name) }).palette(), load().palette());
  }
});

test('each calendar month has a palette with readable text and controls', () => {
  const luminance = hex => hex.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const cycle = Array.from({length: 12}, (_, i) => load({ now: new Date(2027, i, 15).toISOString() }));
  assert.equal(new Set(cycle.map(view => view.palette())).size, 12);
  for (const [i, view] of cycle.entries()) {
    assert(view.palette());
    assert.notEqual(view.palette(), cycle[(i + 1) % 12].palette());
    for (const surface of ['--v3-void', '--atrium-gallery']) {
      const base = luminance(view.values[surface]);
      for (const key of ['--v3-ink','--v3-muted','--v3-signal']) {
        assert((luminance(view.values[key]) + .05) / (base + .05) >= 4.5, view.palette() + ' ' + key + ' on ' + surface);
      }
    }
  }
});

test('gallery stages use the same solid colour in each viewer', () => {
  const css = readFileSync(new URL('../src/styles/v3/palette.css', import.meta.url), 'utf8');
  assert.match(css, /--atrium-stage:\s*var\(--atrium-gallery\);/);
  assert.doesNotMatch(css, /gradient\(/i);
});
