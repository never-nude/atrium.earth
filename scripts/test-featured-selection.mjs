import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildFeaturedSelection, featuredForDate, homepageHeroForDate,
  FEATURED_WORK_COUNT, homepageHeroSlugs, HOMEPAGE_HERO_COUNT,
} from '../src/lib/featured-selection.mjs';

const read = name => JSON.parse(fs.readFileSync(new URL(`../src/data/${name}.json`, import.meta.url)));
const review = read('featured-works');
const previews = read('previews');
const renders = new Set(read('renders'));
const visible = read('catalog').filter(work => !work.hidden)
  .map(work => ({ ...work, hasPreview: Boolean(previews[work.slug]?.url) }));
const selected = buildFeaturedSelection(review, visible, renders);
const allowed = new Set(selected.map(work => work.slug));
assert.equal(review.promotionExclusions.length, 36, 'The owner-selected promotion hold contains 34 confirmed works and two unresolved makers.');
for (const slug of review.promotionExclusions) {
  assert.ok(!allowed.has(slug), `${slug}: promotion exclusion must stay outside the featured pool`);
  assert.ok(visible.some(work => work.slug === slug), `${slug}: promotion removal must retain the public catalogue record`);
}
assert.equal(selected.length, FEATURED_WORK_COUNT);
assert.equal(allowed.size, FEATURED_WORK_COUNT);
const allowedLicenses = new Set(['CC BY 4.0', 'CC BY-SA 4.0', 'CC0 1.0', 'CC0 1.0 Universal', 'Public Domain Mark 1.0', 'cc-zero', 'cc-by-4.0']);
for (const work of selected) assert.ok(allowedLicenses.has(work.license), `${work.slug}: an explicit reuse grant is required`);
for (const entry of review.works) {
  assert.ok(entry.reason.trim().length >= 30, `${entry.slug}: explain the actual curatorial choice`);
  assert.ok(fs.existsSync(new URL(`../public/previews/renders/${entry.slug}/thumb.webp`, import.meta.url)), entry.slug);
}
assert.equal(new Set(selected.map(work => previews[work.slug].url)).size, FEATURED_WORK_COUNT, 'Do not feature one delivered model under multiple records');

const heroReview = read('homepage-heroes');
const heroInputs = {
  review: heroReview, featuredReview: review, catalog: visible, renders, previews, firstViews: read('first-view-models'),
};
const bySlug = new Map(visible.map(work => [work.slug, work]));
const lineup = homepageHeroSlugs(heroInputs).map(slug => bySlug.get(slug));
assert.equal(lineup.length, 250);
assert.equal(new Set(lineup.map(work => previews[work.slug].url)).size, HOMEPAGE_HERO_COUNT);
assert.ok(lineup.some(work => !allowed.has(work.slug)), 'The index can draw on the wider collection.');
for (const [i, work] of lineup.entries()) {
  assert.ok(allowedLicenses.has(work.license), work.slug);
  assert.ok(heroReview.works[i].reason.trim().length >= 30, work.slug);
  assert.ok(fs.existsSync(new URL(`../public/previews/renders/${work.slug}/thumb.webp`, import.meta.url)), work.slug);
}
const first = lineup[0].slug;
const heroSequence = changes => homepageHeroSlugs({ ...heroInputs, ...changes });
const changeFirst = changes => ({ ...heroReview, works: [{ ...heroReview.works[0], ...changes }, ...heroReview.works.slice(1)] });
assert.throws(() => heroSequence({ review: { ...heroReview, works: heroReview.works.slice(1) } }), /exactly 250/);
assert.throws(() => heroSequence({ review: changeFirst({ slug: lineup[1].slug }) }), /Duplicate homepage hero/);
assert.throws(() => heroSequence({ review: changeFirst({ reason: '' }) }), /curatorial reason/);
assert.throws(() => heroSequence({ renders: new Set() }), /public render/);
assert.throws(() => heroSequence({ featuredReview: { ...review, promotionExclusions: [first] } }), /excluded/);
assert.throws(() => heroSequence({ featuredReview: { ...review, works: [{ slug: first, homepage: false }] } }), /excluded/);
for (const flags of [{ hidden: true }, { unfeatured: true }, { review_hold: true }, { featured: false }]) {
  const catalog = visible.map(work => work.slug === first ? { ...work, ...flags } : work);
  assert.throws(() => heroSequence({ catalog }), /public render|excluded/);
}
const sameModel = { ...previews, [first]: { ...previews[first], url: 'fixture.glb', bytes: 100 },
  [lineup[1].slug]: { url: 'fixture.glb', bytes: 100 } };
assert.throws(() => heroSequence({ previews: sameModel }), /Duplicate homepage model/);
const limit = bytes => heroSequence({ previews: { ...previews, [first]: { url: 'fixture.glb', bytes } } });
assert.equal(limit(10_000_000)[0], first);
assert.throws(() => limit(10_000_001), /interactive preview/);

// Walk complete rotations, including dates before the original launch. Neither
// scheduled rotation, an old spotlight window nor a fallback can escape review.
const heroes = new Set();
const weekly = new Set();
for (let slot = -FEATURED_WORK_COUNT; slot < FEATURED_WORK_COUNT; slot++) {
  const heroDate = new Date(Date.UTC(2026, 11, 10) + slot * 3 * 86_400_000);
  const hero = homepageHeroForDate(lineup, previews, heroDate);
  assert.equal(hero, lineup[((slot - 1) % HOMEPAGE_HERO_COUNT + HOMEPAGE_HERO_COUNT) % HOMEPAGE_HERO_COUNT]);
  assert.equal(homepageHeroForDate(lineup, previews, new Date(+heroDate + 3 * 86_400_000 - 1)), hero);
  assert.equal(homepageHeroForDate(lineup, previews, new Date(+heroDate + 750 * 86_400_000)), hero);
  assert.ok(previews[hero.slug].bytes > 0, hero.slug);
  assert.equal(homepageHeroForDate(lineup, previews, heroDate).slug, hero.slug);
  heroes.add(hero.slug);
  const weekDate = new Date(Date.UTC(2026, 5, 3) + slot * 7 * 86400000);
  const weeklyWork = featuredForDate(selected, weekDate);
  assert.ok(allowed.has(weeklyWork.slug));
  weekly.add(weeklyWork.slug);
}
assert.equal(heroes.size, HOMEPAGE_HERO_COUNT, 'Every index pick appears once per cycle');
assert.equal(weekly.size, FEATURED_WORK_COUNT);

// Future acquisitions remain outside the pool until an explicit replacement.
const newImport = { slug: 'fixture/unreviewed-new-import', hasPreview: true };
assert.deepEqual(buildFeaturedSelection(review, [...visible, newImport], new Set([...renders, newImport.slug])), selected);
assert.deepEqual(heroSequence({ catalog: [...visible, newImport] }), lineup.map(work => work.slug));
const copy = () => structuredClone(review);
const duplicate = copy(); duplicate.works[1] = duplicate.works[0];
assert.throws(() => buildFeaturedSelection(duplicate, visible, renders), /Duplicate/);
assert.throws(() => buildFeaturedSelection({ ...review, works: review.works.slice(1) }, visible, renders), /exactly 365/);
const noReason = copy(); noReason.works[0].reason = '';
assert.throws(() => buildFeaturedSelection(noReason, visible, renders), /curatorial reason/);
const excluded = copy(); excluded.promotionExclusions.push(excluded.works[0].slug);
assert.throws(() => buildFeaturedSelection(excluded, visible, renders), /excluded from promotion/);
const noHomepage = copy(); delete noHomepage.works[0].homepage;
assert.throws(() => buildFeaturedSelection(noHomepage, visible, renders), /homepage decision/);
const unknown = copy(); unknown.works[0].slug = 'fixture/missing';
assert.throws(() => buildFeaturedSelection(unknown, visible, renders), /public model/);
const hidden = visible.map(work => work.slug === selected[0].slug ? { ...work, hidden: true } : work);
assert.throws(() => buildFeaturedSelection(review, hidden, renders), /public model/);
const noRender = new Set(renders); noRender.delete(selected[0].slug);
assert.throws(() => buildFeaturedSelection(review, visible, noRender), /rendered thumbnail/);
const noModel = visible.map(work => work.slug === selected[0].slug ? { ...work, hasPreview: false } : work);
assert.throws(() => buildFeaturedSelection(review, noModel, renders), /public model/);
assert.throws(() => homepageHeroForDate(lineup, {}), /preview size/);
assert.throws(() => featuredForDate([]), /reviewed featured/);
console.log(`Featured collection: ${selected.length} reviewed works; ${heroes.size} rotating index heroes; full weekly and three-day rotations, future imports, public/model/render gates and failure paths passed.`);
