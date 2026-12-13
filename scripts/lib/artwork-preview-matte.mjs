const mattes = new Map();
const tolerance = 4;

function studioMatte(width, height) {
  const key = `${width}×${height}`;
  if (mattes.has(key)) return mattes.get(key);
  const pixels = new Uint8Array(width * height * 3);
  const horizontal = Array.from({ length: width }, (_, x) => ((x + 0.5 - width / 2) / (0.7 * width)) ** 2);
  for (let y = 0, byte = 0; y < height; y += 1) {
    const vertical = ((y + 0.5 - height * 0.2) / (0.52 * height)) ** 2;
    for (let x = 0; x < width; x += 1, byte += 3) {
      // The historical gallery backdrop in public/__render.html.
      const glow = 0.07 * Math.max(0, 1 - Math.sqrt(horizontal[x] + vertical) / 0.72);
      pixels[byte] = Math.round(21 + 194 * glow);
      pixels[byte + 1] = Math.round(36 + 186 * glow);
      pixels[byte + 2] = Math.round(58 + 174 * glow);
    }
  }
  mattes.set(key, pixels);
  return pixels;
}

// Legacy WebPs were flattened against this exact studio gradient. Never use a
// generic blue key: collection objects can contain dark blue pigments.
export function removeStudioMatte(rgb, width, height, { binaryAlpha = false } = {}) {
  const count = width * height;
  const matte = studioMatte(width, height);
  const step = binaryAlpha ? 4 : 3;
  const distance = new Uint8Array(count);
  const cleared = new Uint8Array(count);
  const queue = new Uint32Array(count);
  let tail = 0;
  let matchingTop = 0;
  let matchingLeft = 0;
  let matchingRight = 0;
  for (let i = 0, p = 0, m = 0; i < count; i++, p += step, m += 3) {
    if (binaryAlpha && rgb[p + 3] !== 0 && rgb[p + 3] !== 255) return null;
    const d = binaryAlpha && !rgb[p + 3] ? 0 : Math.max(
      Math.abs(rgb[p] - matte[m]),
      Math.abs(rgb[p + 1] - matte[m + 1]),
      Math.abs(rgb[p + 2] - matte[m + 2]),
    );
    distance[i] = d;
    if (d > tolerance) continue;
    const x = i % width;
    if (i < width) matchingTop++;
    if (x === 0) matchingLeft++;
    if (x === width - 1) matchingRight++;
    if (i < width || i >= count - width || x === 0 || x === width - 1) {
      queue[tail++] = i;
      cleared[i] = 1;
    }
  }
  // A tall object may touch the bottom or one side.
  if (matchingTop < 0.98 * width || Math.max(matchingLeft, matchingRight) < 0.98 * height) return null;

  // Allow a little more WebP ringing only next to confirmed studio pixels.
  function visit(i) {
    if (cleared[i] || distance[i] > 10) return;
    cleared[i] = 1;
    queue[tail++] = i;
  }
  function flood(head) {
    for (; head < tail; head++) {
      const i = queue[head];
      const x = i % width;
      if (x > 0) visit(i - 1);
      if (x < width - 1) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i < count - width) visit(i + width);
    }
  }
  flood(0);
  if (tail < 0.12 * count || tail > 0.99 * count) return null;

  // Windows between limbs, handles and fretwork cannot reach the outer edge.
  // Require a patch matching the *local* gradient, not an isolated dark mark.
  for (let i = width + 1; i < count - width - 1; i++) {
    if (cleared[i] || distance[i] > tolerance || distance[i - 1] > tolerance ||
        distance[i + 1] > tolerance || distance[i - width] > tolerance ||
        distance[i + width] > tolerance) continue;
    const head = tail;
    visit(i);
    flood(head);
  }
  if (tail > 0.99 * count) return null;

  const rgba = new Uint8Array(count * 4);
  const luma = (pixels, p) => (77 * pixels[p] + 150 * pixels[p + 1] + 29 * pixels[p + 2]) / 256;
  for (let i = 0, from = 0, to = 0; i < count; i++, from += step, to += 4) {
    if (cleared[i] || (binaryAlpha && !rgb[from + 3])) continue;
    rgba[to] = rgb[from];
    rgba[to + 1] = rgb[from + 1];
    rgba[to + 2] = rgb[from + 2];
    rgba[to + 3] = 255;

    // Undo a one-pixel blend with the known matte at a silhouette. Require
    // evidence of both the backdrop and a more opaque neighbour across the edge.
    if (distance[i] > 150 || i < width || i >= count - width ||
        !(cleared[i - 1] || cleared[i + 1] || cleared[i - width] || cleared[i + width])) continue;
    const x = i % width;
    if (!x || x === width - 1) continue;
    const direction = cleared[i - 1] && !cleared[i + 1] ? 1 :
      cleared[i + 1] && !cleared[i - 1] ? -1 :
      cleared[i - width] && !cleared[i + width] ? width :
      cleared[i + width] && !cleared[i - width] ? -width : 0;
    if (!direction) continue;
    let next = i + direction;
    // WebP shares chroma across pixels. Use luminance for coverage and
    // a nearby solid sample for colour, guarding against unrelated detail.
    if (x > 1 && x < width - 2 && i >= 2 * width && i < count - 2 * width && !cleared[next + direction] &&
        distance[next + direction] > distance[next]) next += direction;
    const n = next * step;
    const m = i * 3;
    const backdrop = luma(matte, m);
    const contrast = luma(rgb, n) - backdrop;
    if (contrast < 30) continue;
    const opacity = Math.max(0, (luma(rgb, from) - backdrop) / contrast);
    if (opacity > .95) continue;
    const matches = k => Math.abs(rgb[from + k] - matte[m + k] -
      opacity * (rgb[n + k] - matte[m + k])) < 23;
    if (!matches(0) || !matches(1) || !matches(2)) continue;
    rgba[to] = rgb[n];
    rgba[to + 1] = rgb[n + 1];
    rgba[to + 2] = rgb[n + 2];
    rgba[to + 3] = Math.round(255 * opacity);
  }
  return rgba;
}
