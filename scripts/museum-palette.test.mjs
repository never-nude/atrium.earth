import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const css = source('styles/v3/palette.css');
const color = key => css.match(new RegExp(key + ':\\s*(#[a-f0-9]{6});', 'i'))?.[1];

test('both layouts deliver Carbon before scripts run, without a date or URL override', () => {
  for (const layout of ['BaseLayout.astro', 'v3/V3Layout.astro']) {
    const html = source('layouts/' + layout);
    assert.match(html, /<html [^>]*data-atrium-palette="carbon"/);
    assert.match(html, /<meta name="theme-color" content="#070708"/);
    assert.match(html, /<MuseumPalette \/>/);
  }
  assert.doesNotMatch(source('scripts/museum-head.js'), /atriumPalette|['"]palette['"]|DateTimeFormat/);
});

test('study 10 uses solid Carbon surfaces with yellow actions and lavender links', () => {
  assert.equal(color('--v3-void'), '#070708');
  assert.equal(color('--atrium-gallery'), '#1B1C20');
  assert.equal(color('--v3-signal'), '#FBE062');
  assert.equal(color('--v3-lavender'), '#B9A7FF');
  assert.match(css, /--atrium-stage:\s*var\(--atrium-gallery\);/);
  assert.doesNotMatch(css, /gradient\(/i);
});

test('text and controls are readable on both Carbon surfaces', () => {
  const luminance = key => color(key).slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  for (const surface of ['--v3-void', '--atrium-gallery']) {
    for (const key of ['--v3-ink', '--v3-muted', '--v3-signal', '--v3-lavender']) {
      assert((luminance(key) + .05) / (luminance(surface) + .05) >= 4.5, key + ' on ' + surface);
    }
  }
});
