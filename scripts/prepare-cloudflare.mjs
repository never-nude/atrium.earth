// Stage only generated Astro output. Keep the GitHub Pages build unchanged.
import assert from 'node:assert/strict';
import { lstat, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const maxFiles = 100_000;
const maxFileBytes = 25 * 1024 * 1024;
const headers = `/*
  X-Atrium-Host: cloudflare-workers
/models/*
  Content-Type: model/gltf-binary
/vendor/draco/*.wasm
  Content-Type: application/wasm
`;

export async function prepare(dist) {
  const files = new Map();
  async function visit(dir) {
    const info = await lstat(dir);
    assert(info.isDirectory(), 'Expected a real directory at ' + dir);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(file);
        continue;
      }
      assert(entry.isFile(), 'Unexpected file type in build at ' + file);
      const name = path.relative(dist, file).split(path.sep).join('/');
      assert(!name.split('/').some(segment => segment.startsWith('.')), 'Private or ignored file in build at ' + name);
      const { size } = await lstat(file);
      assert(size <= maxFileBytes, 'Asset exceeds 25 MiB at ' + name);
      files.set(name, size);
    }
  }
  await visit(dist);
  for (const required of ['index.html', '404.html', 'newest/index.html', 'collection/data/index.json', 'migration-map.json', 'sitemap.xml']) {
    assert(files.get(required) > 0, 'Missing ' + required);
  }
  const contents = name => readFile(path.join(dist, name), 'utf8');
  const redirects = JSON.parse(await contents('migration-map.json'));
  // The Netlify export uses unsupported syntax and exceeds the Workers rule limit.
  // Keep the actual HTML pages serving these legacy addresses.
  const local = redirects.filter(r => r.from.startsWith('/'));
  assert(local.length > 0);
  for (const {from, to} of local) {
    assert(/^\/[a-zA-Z0-9._/-]+\/$/.test(from) && !from.includes('..') && !from.includes('//'), from);
    const name = from.slice(1) + 'index.html';
    assert(files.has(name) && (await contents(name)).includes('content="0; url=' + to + '"'), 'Missing legacy redirect ' + from);
  }
  const control = new Set(['CNAME', '_redirects', '_headers']);
  const assets = [...files.keys()].filter(name => !control.has(name));
  assert(assets.length <= maxFiles, 'Too many files for Workers Paid');
  if (files.has('CNAME')) assert.equal((await contents('CNAME')).trim(), 'atrium.earth');
  if (files.has('_redirects')) {
    const expected = redirects.map(r => r.from + ' ' + r.to + ' ' + r.status + '!').join('\n') + '\n';
    assert.equal(await contents('_redirects'), expected, 'Unexpected redirect rules');
  }
  if (files.has('_headers')) assert.equal(await contents('_headers'), headers, 'Unexpected headers');
  else await writeFile(path.join(dist, '_headers'), headers, {flag:'wx'});
  for (const file of ['CNAME', '_redirects']) if (files.has(file)) await unlink(path.join(dist,file));
  return {files: assets.length, bytes: assets.reduce((n, f) => n + files.get(f), 0),
    maxFileBytes: Math.max(...assets.map(f => files.get(f))), legacyPages: local.length};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Cloudflare Workers package', await prepare(path.resolve('dist')));
}
