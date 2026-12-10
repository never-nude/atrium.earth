import {
  featuredRotation, hasFeaturedPreview, homepageHeroForDate, HOMEPAGE_PREVIEW_LIMIT, rotateFeaturedWork,
} from './featured-selection.mjs';

// Curated-calendar automation: reuse existing editorial choices and approved
// objects. This is deterministic scheduling, with no live AI or model calls.

const DAY = 86_400_000;
const MONDAY_EPOCH = Date.UTC(1970, 0, 5);
export const PROGRAMME_SECTIONS = Object.freeze(['exhibitions', 'comparisons', 'galleries', 'ar-vr', 'wings']);
export const PROGRAMME_LAYOUTS = Object.freeze([
  Object.freeze({ key: 'exhibition-first', sectionOrder: PROGRAMME_SECTIONS }),
]);
export const GENERAL_HERO_PROMPT = 'Turn the work to compare its front, sides and back.';

const positiveMod = (value, modulo) => ((value % modulo) + modulo) % modulo;
const uniqueBy = (items, key) => [...new Map(items.map(item => [key(item), item])).values()];

function stableHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Parse a calendar day without accepting normalized impossible dates or times. */
export function parseProgrammeDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new Error('Programme date must be a real UTC date in YYYY-MM-DD form.');
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(`Invalid programme date: ${value}`);
  }
  return date;
}

/** A week is Monday–Sunday in UTC, including dates crossing a year boundary. */
export function programmeCalendar(value) {
  const date = typeof value === 'string' ? parseProgrammeDate(value) : value;
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw new Error('A valid programme date is required.');
  const midnight = new Date(date.getTime());
  midnight.setUTCHours(0, 0, 0, 0);
  const dayIndex = (midnight.getUTCDay() + 6) % 7;
  const monday = new Date(midnight.getTime() - dayIndex * DAY);
  return {
    dayKey: midnight.toISOString().slice(0, 10),
    weekKey: monday.toISOString().slice(0, 10),
    dayIndex,
    weekIndex: Math.floor((monday.getTime() - MONDAY_EPOCH) / (7 * DAY)),
  };
}

/** Caller supplies its reviewed, scope-filtered pool; no wider fallback enters it. */
export function rotateContextWork(eligibleReviewedWorks, date, salt = 'context') {
  const { weekIndex } = programmeCalendar(date);
  const pool = uniqueBy(eligibleReviewedWorks ?? [], work => work.slug)
    .filter(work => typeof work.slug === 'string' && work.slug)
    .sort((a, b) => stableHash(`${salt}:${a.slug}`) - stableHash(`${salt}:${b.slug}`) || a.slug.localeCompare(b.slug));
  return pool.length ? pool[positiveMod(weekIndex, pool.length)] : null;
}

/** Membership review belongs to the caller. */
export function isPreviewBudgetEligible(work, previews) {
  return hasFeaturedPreview(work, previews) && previews[work.slug].bytes <= HOMEPAGE_PREVIEW_LIMIT;
}

export function exhibitionSpotlightForDate(exhibition, reviewedSlugs, previews, date, used = new Set()) {
  const day = typeof date === 'string' ? parseProgrammeDate(date) : date;
  const eligible = uniqueBy(exhibition.works, work => work.slug).filter(work =>
    !used.has(work.slug) && reviewedSlugs.has(work.slug) && hasFeaturedPreview(work, previews));
  const eligibleSlugs = new Set(eligible.map(work => work.slug));
  const pairs = (exhibition.comparisons ?? [])
    .filter(comparison => comparison.works.every(work => eligibleSlugs.has(work.slug)))
    .map(comparison => ({ slug: comparison.works[0].slug, comparison }));
  const pair = rotateFeaturedWork(pairs, day, `exhibition:${exhibition.slug}:pair`)?.comparison;
  return {
    lead: pair?.works[0] ?? rotateFeaturedWork(eligible, day, `exhibition:${exhibition.slug}`),
    comparison: pair,
  };
}

export function exhibitionLeadForDate(exhibition, reviewedSlugs, previews, date, used) {
  return exhibitionSpotlightForDate(exhibition, reviewedSlugs, previews, date, used).lead;
}

function overlap(slugs, focusSlugs) {
  return new Set((slugs ?? []).filter(slug => focusSlugs.has(slug))).size;
}

// Comparison decisions follow the two objects, even if a title or order changes.
function comparisonKey(slugs) {
  if (!Array.isArray(slugs) || slugs.length !== 2 || slugs[0] === slugs[1]
    || slugs.some(slug => typeof slug !== 'string' || !slug)) return null;
  return JSON.stringify([...slugs].sort());
}

/**
 * Assemble existing approved content for one date. No clock, network, model,
 * taxonomy inference or input mutation occurs here. The homepage section order
 * stays fixed; selected members and ordering inside sections can change.
 */
export function buildMuseumProgramme({ date, programmes, exhibitions, homepageWorks, reviewedWorks = homepageWorks, previews, pairings = [], rooms = [] }) {
  const calendar = programmeCalendar(date);
  const availableExhibitions = uniqueBy(exhibitions ?? [], exhibition => exhibition.slug)
    .filter(exhibition => Array.isArray(exhibition.works) && exhibition.works.length > 0);
  if (!availableExhibitions.length) throw new Error('The museum programme needs an existing exhibition with works.');
  const bySlug = new Map(availableExhibitions.map(exhibition => [exhibition.slug, exhibition]));
  const configuredFocuses = programmes?.focuses ?? [];
  const focuses = configuredFocuses.length
    ? configuredFocuses.filter(focus => bySlug.has(focus.exhibitionId))
    : availableExhibitions.map(exhibition => ({ exhibitionId: exhibition.slug, focusIntro: exhibition.invitation || '' }));
  if (!focuses.length) throw new Error('No configured programme focus matches an existing exhibition.');
  const day = parseProgrammeDate(calendar.dayKey);
  const { slot, key: rotationKey } = featuredRotation(day);
  const focusConfig = focuses[positiveMod(slot, focuses.length)];
  const focus = bySlug.get(focusConfig.exhibitionId);
  const focusSlugs = new Set(focus.works.map(work => work.slug));
  const hero = homepageHeroForDate(reviewedWorks, previews, day);
  const focusIntro = focusConfig.focusIntro || focus.invitation || '';
  const layout = PROGRAMME_LAYOUTS[0];
  const homepageSlugs = new Set((homepageWorks ?? [])
    .filter(work => isPreviewBudgetEligible(work, previews)).map(work => work.slug));
  const excludedComparisons = new Set((programmes?.comparisonExclusions ?? [])
    .map(comparisonKey).filter(Boolean));
  const spotlightComparison = comparisonKey(focusConfig.comparisonWorkSlugs);
  const availablePairings = uniqueBy(pairings.filter(pair => {
    const slugs = [pair.a?.slug, pair.b?.slug];
    const key = comparisonKey(slugs);
    return key && !excludedComparisons.has(key) && slugs.every(slug => homepageSlugs.has(slug));
  }), pair => comparisonKey([pair.a.slug, pair.b.slug]));
  const orderedPairings = availablePairings.sort((a, b) => (
    Number(comparisonKey([b.a.slug, b.b.slug]) === spotlightComparison) - Number(comparisonKey([a.a.slug, a.b.slug]) === spotlightComparison)
    || overlap([b.a?.slug, b.b?.slug], focusSlugs) - overlap([a.a?.slug, a.b?.slug], focusSlugs)
    || stableHash(`${rotationKey}:${a.a?.slug}:${a.b?.slug}:${a.title}`) - stableHash(`${rotationKey}:${b.a?.slug}:${b.b?.slug}:${b.title}`)
    || String(a.title).localeCompare(String(b.title))
  ));
  const orderedRooms = [...rooms].sort((a, b) => (
    overlap(b.slugs, focusSlugs) - overlap(a.slugs, focusSlugs)
    || stableHash(`${calendar.weekKey}:room:${a.id}`) - stableHash(`${calendar.weekKey}:room:${b.id}`)
    || String(a.id).localeCompare(String(b.id))
  ));
  return {
    focus,
    focusIntro,
    hero,
    heroPrompt: focusSlugs.has(hero.slug) && focusIntro ? focusIntro : GENERAL_HERO_PROMPT,
    exhibitions: [focus, ...availableExhibitions.filter(exhibition => exhibition.slug !== focus.slug)],
    pairings: orderedPairings,
    room: orderedRooms[0] ?? null,
    layout: layout.key,
    sectionOrder: [...layout.sectionOrder],
    accent: [focus.accent, focusConfig.accent].find(accent => /^#[a-f\d]{6}$/iu.test(accent ?? '')) ?? '#c9a5ff',
    rotationKey,
    weekKey: calendar.weekKey,
    dayKey: calendar.dayKey,
  };
}
