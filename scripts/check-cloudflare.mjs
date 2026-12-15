// Smoke test the actual Workers response path including binary assets.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { unpackCollectionIndex } from '../src/lib/collection-window.mjs';
import www from '../cloudflare/www.mjs';

const site = new URL(process.argv[2] || 'https://atrium.earth');
const staged = site.hostname.endsWith('.workers.dev');
assert(site.protocol === 'https:' && (staged || site.host === 'atrium.earth'));
const read = file => readFile('dist/' + file);
const hash = body => createHash('sha256').update(body).digest('hex');
let checks = 0;
async function get(route, status = 200) {
  const response = await fetch(new URL(route, site), { redirect:'manual', signal:AbortSignal.timeout(45_000) });
  assert.equal(response.status, status, route + ' returned HTTP ' + response.status);
  if (![301,302,307,308].includes(status)) {
    assert.equal(response.headers.get('x-atrium-host'), 'cloudflare-workers', route);
    assert.equal(/noindex/.test(response.headers.get('x-robots-tag') || ''), staged, route);
  }
  checks++;
  return response;
}
const catalog = JSON.parse(await readFile('src/data/catalog.json')).filter(w => !w.hidden);
const index = JSON.parse(await read('collection/data/index.json'));
const live = await (await get('/collection/data/index.json')).json();
assert.equal(live.revision, index.revision);
assert.equal(unpackCollectionIndex(live).length, catalog.length);
const newest = await (await get('/newest/')).text();
const links = s => [...s.matchAll(/href="(\/works\/[^"]+)"/g)].map(m => m[1]);
const expected = links((await read('newest/index.html')).toString());
assert(expected.length);
assert.deepEqual(links(newest), expected);
for (const route of ['/', '/collection/', '/exhibitions/', '/ar-vr/', '/spatial-museum/', '/works/rodin/the-thinker/', expected[0], expected.at(-1)]) {
  const body = await (await get(route)).text();
  assert(body.includes('<title>') && body.includes('atrium.earth'), route);
}
for (const [route, target] of [['/rodin/the-thinker/', '/works/rodin/the-thinker/'], ['/rodin/','/collection/?maker=auguste-rodin']]) {
  assert((await (await get(route)).text()).includes('0; url=' + target),route);
}
const missing = await get('/__atrium_missing_route__/',404);
assert((await missing.text()).includes('Page not found'));
const sample = expected[0].slice('/works/'.length);
const model = JSON.parse(await readFile('src/data/previews.json'));
const local = Object.values(model).find(m => m.url.startsWith('/models/'));
assert(local);
for (const [route, mime] of [
  [local.url, 'model/gltf-binary'],
  ['/models/first-views/europe/ceramic-bottle-with-hunting-scenes-8e674bedb/first-bbf7b254ba93.glb', 'model/gltf-binary'],
  ['/previews/renders/' + sample + 'thumb.webp?preview=alpha2', 'image/webp'],
  ['/previews/renders/' + sample + 'thumb.jpg', 'image/jpeg'],
  ['/vendor/draco/draco_decoder.wasm','application/wasm'],
  ['/sitemap.xml', null], ['/analytics.js',null]
]) {
  const res = await get(route);
  if (mime) assert.equal(res.headers.get('content-type')?.split(';')[0],mime,route);
  assert.equal(hash(Buffer.from(await res.arrayBuffer())),hash(await read(route.slice(1).split('?')[0])),route);
}
const wwwUrl = 'https://www.atrium.earth/collection/?maker=auguste-rodin';
const redirect = www.fetch(new Request(wwwUrl));
assert.equal(redirect.status,301);
assert.equal(redirect.headers.get('location'), 'https://atrium.earth/collection/?maker=auguste-rodin');
if (!staged) {
  const res = await get(wwwUrl,301);
  assert.equal(res.headers.get('location'), redirect.headers.get('location'));
}
console.log({checks, staged, records:catalog.length, newest:expected.length, revision:live.revision});
