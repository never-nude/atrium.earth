import type { APIRoute } from 'astro';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { worldCollection } from '../../../lib/world-collection.ts';
import { artworkSurface } from '../../../../scripts/lib/prepare-artwork-preview.mjs';

export const prerender = true;

// Small, real stills for the place row. Source images, models and catalogue
// records remain unchanged; the largest first-screen images stay on Pages.
const thumbnails = new Map(worldCollection.works.map(work => {
  const source = new URL(work.thumbnail, 'https://atrium.earth');
  return [work.slug, source.origin === 'https://atrium.earth' ? source.pathname : null];
}));
const viewerStillsDirectory = resolve('public/images/viewer-stills');

export function getStaticPaths() {
  return [...thumbnails.keys()].map(slug => ({ params: { slug } }));
}

export const GET: APIRoute = async ({ params }) => {
  const source = thumbnails.get(params.slug || '');
  if (!source || !/^\/previews\/renders\/(?:[a-z0-9_-]+\/)+thumb\.webp$/.test(source)) {
    return new Response(null, { status: 404 });
  }
  const original = await readFile(resolve('public', `.${source}`));
  const surface = await artworkSurface(original, params.slug, viewerStillsDirectory);
  const image = await (surface.image ?? sharp(surface.body ?? original))
    .resize({ width: 320, height: 400, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 61, alphaQuality: 50, effort: 4 })
    .toBuffer();
  return new Response(new Uint8Array(image), {
    headers: { 'Content-Type': 'image/webp', 'Content-Length': String(image.length) },
  });
};
