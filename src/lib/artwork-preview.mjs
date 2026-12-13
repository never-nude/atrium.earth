// Version the on-page cutouts separately from the original studio captures.
export const previewVersion = 'alpha2';

export function artworkPreviewPath(slug) {
  return `/previews/renders/${slug}/thumb.webp?preview=${previewVersion}`;
}
