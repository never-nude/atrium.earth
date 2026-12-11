import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { removeStudioMatte } from './artwork-preview-matte.mjs';
import viewerStills from '../../src/data/viewer-stills.json' with { type: 'json' };
import imagePreviews from '../../src/data/image-previews.json' with { type: 'json' };

const exactStills = new Set(viewerStills);

export async function prepareArtworkPreview(source, slug, viewerStillsDirectory) {
  // Museum and photographer images retain their original background and framing.
  if (Object.hasOwn(imagePreviews, slug)) return { kind: 'original' };
  if (exactStills.has(slug)) {
    const body = await readFile(join(viewerStillsDirectory, slug + '.webp'));
    return { kind: 'exact', body };
  }

  const image = sharp(source);
  if ((await image.metadata()).hasAlpha) return { kind: 'original' };
  const { data, info } = await image.resize({ width: 720, withoutEnlargement: true })
    .toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const rgba = removeStudioMatte(data, info.width, info.height);
  if (!rgba) return { kind: 'unmatched' };

  const body = await sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } })
    .webp({ quality: 88, alphaQuality: 100, effort: 3 }).toBuffer();
  return { kind: 'transparent', body };
}
