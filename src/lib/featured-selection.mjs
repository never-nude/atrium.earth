import { interactivePreviewFor } from './first-view-models.mjs';

// Curatorial membership is explicit: new imports never enter a featured pool
// until this review is updated. Keep selection and rotation shared by all pages.
export const FEATURED_WORK_COUNT = 365;
export const HOMEPAGE_HERO_COUNT = 500;
export const HOMEPAGE_PREVIEW_LIMIT = 15 * 1024 * 1024;

const ROTATION_EPOCH = Date.UTC(2026, 11, 10);
const ROTATION_INTERVAL = 3 * 86_400_000;
// Index dates are New York calendar days encoded as UTC midnights.
const HERO_EPOCH = Date.UTC(2026, 11, 15);
const HERO_INTERVAL = 2 * 86_400_000;

export function featuredRotation(date) {
  const slot = Math.floor((date.getTime() - ROTATION_EPOCH) / ROTATION_INTERVAL);
  if (!Number.isFinite(slot)) throw new Error('A valid featured rotation date is required.');
  return { slot, key: new Date(ROTATION_EPOCH + slot * ROTATION_INTERVAL).toISOString().slice(0, 10) };
}

export function rotateFeaturedWork(pool, date, salt) {
  const sorted = [...pool].sort((a, b) => (
    stableHash(`${salt}:${a.slug}`) - stableHash(`${salt}:${b.slug}`)
    || a.slug.localeCompare(b.slug)
  ));
  return sorted.length ? sorted[positiveMod(featuredRotation(date).slot, sorted.length)] : null;
}

export function hasFeaturedPreview(work, previews) {
  const bytes = previews?.[work?.slug]?.bytes;
  return Boolean(work?.slug && !work.hidden && work.hasPreview === true
    && Number.isSafeInteger(bytes) && bytes > 0);
}

export function buildFeaturedSelection(review, works, renders) {
  if (review.schema !== 'atrium-featured/1' || review.works?.length !== FEATURED_WORK_COUNT) {
    throw new Error(`Featured review must contain exactly ${FEATURED_WORK_COUNT} works.`);
  }
  const bySlug = new Map(works.map(work => [work.slug, work]));
  const excluded = new Set(review.promotionExclusions ?? []);
  const seen = new Set();
  return review.works.map(entry => {
    if (excluded.has(entry.slug)) throw new Error(`Work is excluded from promotion: ${entry.slug}`);
    if (seen.has(entry.slug)) throw new Error(`Duplicate featured work: ${entry.slug}`);
    seen.add(entry.slug);
    const work = bySlug.get(entry.slug);
    if (!work || work.hidden || !work.hasPreview || !renders.has(entry.slug)) {
      throw new Error(`Featured work needs a public model and rendered thumbnail: ${entry.slug}`);
    }
    if (!entry.reason?.trim()) throw new Error(`Featured work has no curatorial reason: ${entry.slug}`);
    if (typeof entry.homepage !== 'boolean') throw new Error(`Featured work needs an explicit homepage decision: ${entry.slug}`);
    return work;
  });
}

export function featuredForDate(pool, date = new Date()) {
  if (!pool.length) throw new Error('No reviewed featured works are available.');
  const shuffled = [...pool].sort((a, b) => stableHash(`atrium5-featured:${a.slug}`) - stableHash(`atrium5-featured:${b.slug}`));
  const anchorIndex = Math.max(0, shuffled.findIndex(work => work.slug === 'rodin/the-thinker'));
  const anchorWeek = utcWeekIndex(new Date(Date.UTC(2026, 5, 3)));
  return shuffled[positiveMod(anchorIndex + utcWeekIndex(date) - anchorWeek, shuffled.length)];
}

export function homepageHeroSlugs({ review, featuredReview, catalog, renders, previews, firstViews }) {
  if (review.schema !== 'atrium-homepage-heroes/1' || review.works?.length !== HOMEPAGE_HERO_COUNT) {
    throw new Error(`Homepage review must contain exactly ${HOMEPAGE_HERO_COUNT} works.`);
  }
  const bySlug = new Map(catalog.map(work => [work.slug, work]));
  const held = new Set(featuredReview.promotionExclusions);
  for (const entry of featuredReview.works) if (!entry.homepage) held.add(entry.slug);
  const seen = new Set();
  const models = new Set();
  return review.works.map(({ slug, reason }) => {
    const work = bySlug.get(slug);
    if (seen.has(slug)) throw new Error(`Duplicate homepage hero: ${slug}`);
    if (!work || work.hidden || !renders.has(slug)) throw new Error(`Homepage hero needs a public render: ${slug}`);
    if (held.has(slug) || work.review_hold || work.unfeatured || work.featured === false) {
      throw new Error(`Homepage hero is excluded from promotion: ${slug}`);
    }
    if (!reason?.trim()) throw new Error(`Homepage hero has no curatorial reason: ${slug}`);
    const model = interactivePreviewFor(slug, previews[slug], firstViews[slug]);
    if (!model) throw new Error(`Homepage hero needs a size-eligible interactive preview: ${slug}`);
    if (models.has(model.url)) throw new Error(`Duplicate homepage model: ${slug}`);
    seen.add(slug);
    models.add(model.url);
    return slug;
  });
}

export function homepageHeroForDate(heroes, previews, date = new Date()) {
  if (!heroes?.length) throw new Error('A reviewed homepage hero sequence is required.');
  // Do not filter or reshuffle this sequence. A missing asset must not shift future dates.
  const index = positiveMod(Math.floor((date.getTime() - HERO_EPOCH) / HERO_INTERVAL), heroes.length);
  const hero = heroes[index];
  if (!hasFeaturedPreview(hero, previews)) throw new Error('The scheduled homepage hero needs a registered preview size.');
  return hero;
}

function utcWeekIndex(date) {
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.floor((day - Date.UTC(1970, 0, 4)) / (7 * 86400000));
}

function positiveMod(value, modulo) {
  return ((value % modulo) + modulo) % modulo;
}

function stableHash(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
