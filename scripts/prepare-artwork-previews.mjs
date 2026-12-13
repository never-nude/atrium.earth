import { copyFile, mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { prepareArtworkPreview } from './lib/prepare-artwork-preview.mjs';

const source = resolve(process.argv[2] ?? 'dist');
const output = resolve(process.argv[3] ?? source);
const renders = 'previews/renders';
const viewerStillsDirectory = resolve('public/images/viewer-stills');
const files = (await readdir(join(source, renders), { recursive: true }))
  .filter(path => path.endsWith('/thumb.webp')).sort();
if (!files.length) throw new Error('No rendered artwork previews found');
let next = 0;
let exact = 0;
let processed = 0;
let bytes = 0;
const retained = [];
await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
  while (next < files.length) {
    const relative = files[next++];
    const slug = dirname(relative);
    const original = join(source, renders, relative);
    const destination = join(output, renders, relative);
    await mkdir(dirname(destination), { recursive: true });

    const { kind, body } = await prepareArtworkPreview(original, slug, viewerStillsDirectory);
    if (kind === 'exact') exact += 1;
    if (kind === 'transparent') processed += 1;
    if (kind === 'unmatched') retained.push(relative);
    if (body) {
      const temporary = destination + '.tmp';
      await writeFile(temporary, body);
      await rename(temporary, destination);
    } else if (original !== destination) {
      await copyFile(original, destination);
    }
    // Finish the async read before adding to the shared worker total.
    const size = body?.length ?? (await stat(destination)).size;
    bytes += size;
  }
}));
console.log(`Prepared ${exact} dedicated stills and ${processed} transparent previews across ${files.length} works (${bytes.toLocaleString()} bytes).`);

if (retained.length) {
  console.warn(`Kept ${retained.length} source previews outside the studio backdrop checks:\n${retained.sort().join('\n')}`);
}
