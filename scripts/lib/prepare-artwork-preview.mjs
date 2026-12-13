import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { removeStudioMatte } from './artwork-preview-matte.mjs';
import viewerStills from '../../src/data/viewer-stills.json' with { type: 'json' };
import imagePreviews from '../../src/data/image-previews.json' with { type: 'json' };

const exactStills = new Set(viewerStills);
// Only these four WebPs used the old binary outside-only mask at source.
// New renders carry true coverage, including intentional holes and fine detail.
const legacyMasks = new Set([
  'roman/aphrodite-doria-pamphili-louvre-ma4972',
  'roman/venus-campo-iemini-british-museum',
  'roman/venus-cesarini-torlonia-mt338',
  'roman/venus-genetrix-met-32-11-3',
]);

// Shared by development, the production build and World Map place cards.
export async function artworkSurface(source, slug, viewerStillsDirectory) {
  if (Object.hasOwn(imagePreviews, slug)) return { kind: 'original' };
  if (exactStills.has(slug)) {
    return { kind: 'exact', body: await readFile(join(viewerStillsDirectory, slug + '.webp')) };
  }

  const image = sharp(source);
  const { hasAlpha, width } = await image.metadata();
  if (hasAlpha && !legacyMasks.has(slug)) {
    return width > 720 ? { kind: 'transparent', image: image.resize({ width: 720 }) } : { kind: 'original' };
  }
  const { data, info } = await image.resize({ width: 720, withoutEnlargement: true })
    .toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const rgba = removeStudioMatte(data, info.width, info.height, { binaryAlpha: hasAlpha });
  if (!rgba) return { kind: hasAlpha ? 'original' : 'unmatched' };
  return {
    kind: 'transparent',
    image: sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } }),
  };
}

export async function prepareArtworkPreview(source, slug, viewerStillsDirectory) {
  const result = await artworkSurface(source, slug, viewerStillsDirectory);
  if (!result.image) return result;
  const body = await result.image.webp({ quality: 88, alphaQuality: 88, effort: 4 }).toBuffer();
  return { kind: result.kind, body };
}
