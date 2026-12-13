import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { artworkPreviewPath } from '../src/lib/artwork-preview.mjs';
import { previewAssets } from './lib/preview-assets.mjs';

test('development rooms relay only registered models, retaining AR bindings and the production bundle', async () => {
  const root = new URL('../', import.meta.url);
  const page = await readFile(new URL('src/pages/spatial-museum/index.astro', root), 'utf8');
  const asset = page.match(/src="(\/spatial-museum\/assets\/index-[\w-]+\.js)\?gallery=/)[1];
  const original = await readFile(new URL('public' + asset, root), 'utf8');
  const previews = JSON.parse(await readFile(new URL('src/data/previews.json', root), 'utf8'));
  const { rooms } = JSON.parse(await readFile(new URL('public/spatial-museum/collection-manifest.json', root), 'utf8'));

  let serve;
  await previewAssets().configureServer({
    config: { root: fileURLToPath(root), base: '/preview/' },
    middlewares: { use(handler) { serve = handler; } },
  });
  const chunks = [];
  const response = new Writable({ write(chunk, _, done) { chunks.push(chunk); done(); } });
  const headers = new Map();
  response.setHeader = (name, value) => headers.set(name, value);
  await serve({ method: 'GET', url: '/preview' + asset + '?gallery=test' }, response, () => assert.fail('Missing gallery entry'));
  const bundle = Buffer.concat(chunks);
  assert.equal(headers.get('Content-Length'), bundle.length);
  assert.equal(headers.get('Content-Type'), 'text/javascript');
  let restored = bundle.toString();
  for (const slug of rooms.flatMap(room => room.slugs)) {
    const path = '/preview/__atrium-model/' + encodeURIComponent(slug);
    assert.ok(restored.includes(JSON.stringify(path)), 'Missing development binding for ' + slug);
    restored = restored.replaceAll(JSON.stringify(path), JSON.stringify(previews[slug].url));
    const still = '/preview' + artworkPreviewPath(slug);
    assert.ok(restored.includes(JSON.stringify(still)), 'Missing transparent thumbnail for ' + slug);
    restored = restored.replaceAll(JSON.stringify(still), JSON.stringify(`https://atrium.earth/previews/renders/${slug}/thumb.webp`));
  }
  assert.equal(restored === original, true, 'Only the gallery model and thumbnail URLs should change');
});
