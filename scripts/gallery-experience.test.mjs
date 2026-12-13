import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { bindLinkedViews } from '../src/lib/linked-views.mjs';
import { fallbackPalette } from '../src/lib/gallery-palette.mjs';
import { distinctObjects, relatedRecord } from '../src/lib/related-records.mjs';
import { packCollectionIndex, unpackCollectionIndex, selectCollectionWindow, readCollectionState } from '../src/lib/collection-window.mjs';

const data = name => JSON.parse(readFileSync(new URL('../src/data/' + name + '.json', import.meta.url), 'utf8'));

test('the globe has the same solid Carbon colours before and after the stylesheet loads', () => {
  const css = readFileSync(new URL('../src/styles/v3/palette.css', import.meta.url), 'utf8');
  const tokens = { ground: 'v3-void', surface: 'v3-well', light: 'atrium-gallery',
    text: 'v3-ink', muted: 'v3-muted', secondary: 'v3-faint', accent: 'v3-signal' };
  for (const [key, token] of Object.entries(tokens)) {
    assert.ok(css.includes('--' + token + ': ' + fallbackPalette[key] + ';'), token);
  }
});

test('highlight order precedes the date-ordered remainder and does not override a chosen sort', () => {
  const works = unpackCollectionIndex(packCollectionIndex([
    { slug: 'other', year: 1990 }, { slug: 'later', year: 2020 },
    { slug: 'second', year: 1900, highlight: 2 }, { slug: 'first', year: -500, highlight: 1 },
  ]));
  const order = query => selectCollectionWindow(works, readCollectionState(query)).records.map(w => w.slug);
  assert.deepEqual(order(''), ['first', 'second', 'later', 'other']);
  assert.deepEqual(order('?sort=date-latest'), ['later', 'other', 'second', 'first']);
});

test('reviewed matching objects still have two independent public records', () => {
  const works = data('catalog').filter(row => !row.hidden);
  const bySlug = new Map(works.map(w => [w.slug, w]));
  const linked = works.filter(w => relatedRecord(w.slug));
  assert.equal(linked.length, 16);
  for (const work of linked) {
    const other = bySlug.get(relatedRecord(work.slug));
    assert.ok(other && other !== work);
    assert.equal(relatedRecord(other.slug), work.slug);
    assert.equal(distinctObjects([work, other]).length, 1);
    assert.deepEqual(distinctObjects([work]), [work]);
  }
});

test('two live cameras share changes proportionally and detach without affecting a later view', () => {
  const link = new EventTarget();
  const reset = new EventTarget();
  const note = {};
  const nodes = { '[data-link-views]': link, '[data-reset-views]': reset, '[data-link-note]': note };
  const section = { querySelector: key => nodes[key], toggleAttribute() {} };
  link.setAttribute = (key, value) => { link[key] = value; };
  function add(radius, theta) {
    const abort = new AbortController();
    const camera = new THREE.PerspectiveCamera();
    const home = new THREE.Vector3().setFromSphericalCoords(radius, 1.1, theta);
    camera.position.copy(home);
    const controls = new OrbitControls(camera, null);
    controls.enableDamping = true;
    const change = (r, t) => {
      camera.position.setFromSphericalCoords(r, 1.1, t);
      controls.update(0);
    };
    bindLinkedViews({ root: { closest: () => section }, controls, camera, THREE,
      pause() {}, discardInertia() {}, signal: abort.signal, reset: () => change(radius, theta) });
    return { abort, controls, camera, home, change };
  }
  const a = add(5, .1);
  assert.equal(link.disabled, true);
  const b = add(10, .4);
  assert.equal(link.disabled, false);
  link.dispatchEvent(new Event('click'));
  a.change(4, .3);
  assert.ok(Math.abs(b.controls.getDistance() - 8) < 1e-6);
  assert.ok(Math.abs(b.controls.getAzimuthalAngle() - .6) < 1e-6);
  reset.dispatchEvent(new Event('click'));
  assert.ok(a.camera.position.distanceTo(a.home) < 1e-6 && b.camera.position.distanceTo(b.home) < 1e-6);
  b.abort.abort();
  assert.equal(link.disabled, true);
  assert.equal(link['aria-pressed'], 'false');
  assert.equal(a.controls.enableDamping, true);
  a.change(3, 1);
  assert.ok(b.camera.position.distanceTo(b.home) < 1e-6);
  const replacement = add(9, 0);
  assert.equal(link.disabled, false);
  assert.equal(replacement.controls.enableDamping, true);
});
