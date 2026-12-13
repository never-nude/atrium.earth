import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import { prepareArtworkPreview } from './lib/prepare-artwork-preview.mjs';
import { removeStudioMatte } from './lib/artwork-preview-matte.mjs';

// The authored backdrop in public/__render.html, before thumbnail compression.
function fixture(width = 64, height = 64, noise = 0) {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const distance = Math.hypot((x + .5 - width / 2) / (.7 * width),
      (y + .5 - .2 * height) / (.52 * height));
    const glow = .07 * Math.max(0, 1 - distance / .72);
    rgb.set([21 + 194 * glow, 36 + 186 * glow, 58 + 174 * glow]
      .map(value => Math.round(value) + noise), (y * width + x) * 3);
  }
  return { rgb, width, height };
}

function paint({ rgb, width }, x, y, w, h, colour) {
  for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) {
    rgb.set(colour, (row * width + col) * 3);
  }
}
const pixel = (rgba, width, x, y) => [...rgba.subarray((y * width + x) * 4, (y * width + x + 1) * 4)];
const remove = ({ rgb, width, height }) => removeStudioMatte(rgb, width, height);

test('erases connected studio background while preserving artwork colour and source bytes', () => {
  const image = fixture();
  paint(image, 20, 20, 24, 30, [210, 165, 110]);
  const before = image.rgb.slice();
  const result = remove(image);
  assert(result instanceof Uint8Array);
  assert.equal(result.length, image.width * image.height * 4);
  assert.deepEqual(pixel(result, image.width, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixel(result, image.width, 32, 8), [0, 0, 0, 0]);
  assert.deepEqual(pixel(result, image.width, 25, 30), [210, 165, 110, 255]);
  assert.deepEqual(image.rgb, before);
});

test('clears enclosed studio openings but protects isolated matches and dark pigments', () => {
  const image = fixture();
  const untouched = image.rgb.slice();
  paint(image, 14, 16, 36, 38, [220, 200, 170]);
  // This hole matches the original matte exactly, but has no outside connection.
  for (let y = 27; y < 38; y++) for (let x = 25; x < 39; x++) {
    const offset = (y * image.width + x) * 3;
    image.rgb.set(untouched.subarray(offset, offset + 3), offset);
  }
  paint(image, 18, 23, 4, 6, [1, 2, 3]);
  paint(image, 19, 43, 1, 1, [21, 36, 58]);
  paint(image, 30, 41, 10, 6, [10, 41, 78]);
  const result = remove(image);
  assert(result);
  assert.deepEqual(pixel(result, image.width, 31, 32), [0, 0, 0, 0]);
  assert.deepEqual(pixel(result, image.width, 19, 43), [21, 36, 58, 255]);
  assert.deepEqual(pixel(result, image.width, 35, 44), [10, 41, 78, 255]);
  assert.deepEqual(pixel(result, image.width, 19, 25), [1, 2, 3, 255]);
  assert.equal(pixel(result, image.width, 3, 32)[3], 0);
});

test('rejects other backdrops and empty or nearly empty studio captures', () => {
  const other = fixture();
  other.rgb.fill(240);
  paint(other, 20, 20, 24, 30, [100, 75, 30]);
  assert.equal(remove(other), null);
  assert.equal(remove(fixture()), null);
  const tiny = fixture();
  paint(tiny, 32, 32, 1, 1, [200, 180, 150]);
  assert.equal(remove(tiny), null);
});

test('allows a tall subject to meet the bottom and one side without cutting it away', () => {
  const image = fixture();
  paint(image, 0, 10, 16, 54, [185, 160, 140]);
  const result = remove(image);
  assert(result);
  assert.deepEqual(pixel(result, image.width, 0, 63), [185, 160, 140, 255]);
  assert.deepEqual(pixel(result, image.width, 15, 35), [185, 160, 140, 255]);
  assert.deepEqual(pixel(result, image.width, 63, 63), [0, 0, 0, 0]);
});

test('keeps the existing four-level colour tolerance and independent calls at cached dimensions', () => {
  const image = fixture(64, 64, 4);
  paint(image, 20, 20, 24, 30, [150, 100, 60]);
  const result = remove(image);
  assert(result);
  assert.equal(pixel(result, image.width, 32, 8)[3], 0);
  assert.deepEqual(pixel(result, image.width, 25, 30), [150, 100, 60, 255]);
  const beyondTolerance = fixture(64, 64, 5);
  paint(beyondTolerance, 20, 20, 24, 30, [150, 100, 60]);
  assert.equal(remove(beyondTolerance), null);
  const differentSubject = fixture();
  paint(differentSubject, 10, 25, 35, 15, [60, 95, 160]);
  const second = remove(differentSubject);
  assert(second);
  assert.deepEqual(pixel(second, 64, 15, 30), [60, 95, 160, 255]);
  assert.equal(pixel(second, 64, 32, 45)[3], 0);
});

test('restores antialiasing at a light silhouette without retaining the navy rim', () => {
  const image = fixture();
  paint(image, 18, 38, 28, 14, [201, 176, 138]);
  paint(image, 17, 38, 1, 14, [111, 106, 98]);
  const result = remove(image);
  const edge = pixel(result, image.width, 17, 45);
  assert.deepEqual(edge.slice(0, 3), [201, 176, 138]);
  assert(Math.abs(edge[3] - 128) <= 1);
  assert.deepEqual(pixel(result, image.width, 18, 45), [201, 176, 138, 255]);
});

test('repairs holes in legacy binary masks but never keys fractional alpha', () => {
  const { width, height, rgb } = fixture();
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 12; y < 52; y++) for (let x = 12; x < 52; x++) {
    const i = y * width + x;
    const hole = x >= 25 && x < 38 && y >= 25 && y < 38;
    pixels.set(hole ? [...rgb.slice(3 * i, 3 * i + 3), 255] : [180, 185, 170, 255], i * 4);
  }
  const result = removeStudioMatte(pixels, width, height, { binaryAlpha: true });
  assert.deepEqual(pixel(result, width, 31, 31), [0, 0, 0, 0]);
  assert.equal(pixel(result, width, 14, 14)[3], 255);
  pixels[3] = 128;
  assert.equal(removeStudioMatte(pixels, width, height, { binaryAlpha: true }), null);
});

test('the Laocoön preview keeps the gaps between figures clear at both delivery sizes', async () => {
  const { kind, body } = await prepareArtworkPreview(
    fileURLToPath(new URL('../public/previews/renders/laocoon/thumb.webp', import.meta.url)),
    'laocoon', fileURLToPath(new URL('../public/images/viewer-stills/', import.meta.url)),
  );
  assert.equal(kind, 'exact');
  for (const width of [720, 320]) {
    const coverage = await sharp(body).resize({ width }).extractChannel('alpha').raw().toBuffer();
    const alpha = (x, y) => coverage[width * Math.round(y * width / 720) + Math.round(x * width / 720)];
    assert(alpha(270, 420) < 5 && alpha(450, 490) < 5, 'Both openings show the gallery');
    assert.equal(alpha(320, 420), 255, 'Central figure is opaque');
  }
});

test('native transparent thumbnails skip legacy colour removal even with navy pigment', async () => {
  const source = await sharp({ create: {
    width: 48, height: 60, channels: 4, background: { r: 21, g: 36, b: 58, alpha: .5 },
  } }).webp({ lossless: true }).toBuffer();
  assert.deepEqual(await prepareArtworkPreview(source, 'fixture/blue', ''), { kind: 'original' });
});
