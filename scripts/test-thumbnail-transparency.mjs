// Offline browser smoke test. The tracked bi disc has a fully enclosed hole.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';

const slug = 'global/bi-disc-museum-digital-reconstruction-d763ec3d';
const scratch = mkdtempSync(join(tmpdir(), 'atrium-transparent-thumbnail-'));
try {
  execFileSync(process.execPath, ['scripts/render-thumbnails.mjs'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      CHROME_BIN: process.env.CHROME_BIN || chromium.executablePath(),
      CHROME_EXTRA_ARGS: process.env.CHROME_EXTRA_ARGS || '--enable-unsafe-swiftshader --use-angle=swiftshader',
      CHROME_PROFILE_DIR: join(scratch, 'chrome'),
      ONLY: slug,
      RENDER_TRANSFORMS_JSON: '',
      RENDER_OUT_DIR: scratch,
    },
  });
  const { data, info } = await sharp(join(scratch, slug, 'thumb.webp'))
    .extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1000, 1250]);
  const alpha = (x, y) => data[y * info.width + x];
  assert.equal(alpha(0, 0), 0, 'The outer backdrop must be transparent');
  assert.equal(alpha(500, 625), 0, 'The enclosed hole must also be transparent');
  assert.equal(alpha(300, 625), 255, 'The left side of the disc must stay opaque');
  assert.equal(alpha(700, 625), 255, 'The right side of the disc must stay opaque');
  assert(data.some(value => value > 0 && value < 255), 'Edges must retain fractional coverage');
  console.log('WebGL thumbnail retains the artwork, transparent opening and antialiased edges.');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
