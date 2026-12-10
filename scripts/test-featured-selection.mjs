import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildFeaturedSelection, featuredForDate, homepageHeroForDate,
  FEATURED_WORK_COUNT,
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

// Walk complete rotations, including dates before the original launch. Neither
// scheduled rotation, an old spotlight window nor a fallback can escape review.
const heroes = new Set();
const weekly = new Set();
for (let slot = -FEATURED_WORK_COUNT; slot < FEATURED_WORK_COUNT; slot++) {
  const heroDate = new Date(Date.UTC(2026, 11, 10) + slot * 3 * 86_400_000);
  const hero = homepageHeroForDate(selected, previews, heroDate);
  assert.ok(allowed.has(hero.slug), hero.slug);
  assert.ok(previews[hero.slug].bytes > 0, hero.slug);
  assert.equal(homepageHeroForDate(selected, previews, heroDate).slug, hero.slug);
  heroes.add(hero.slug);
  const weekDate = new Date(Date.UTC(2026, 5, 3) + slot * 7 * 86400000);
  const weeklyWork = featuredForDate(selected, weekDate);
  assert.ok(allowed.has(weeklyWork.slug));
  weekly.add(weeklyWork.slug);
}
assert.equal(heroes.size, FEATURED_WORK_COUNT, 'Every reviewed work may be a homepage hero');
assert.equal(weekly.size, FEATURED_WORK_COUNT);

// Future acquisitions remain outside the pool until an explicit replacement.
const newImport = { slug: 'fixture/unreviewed-new-import', hasPreview: true };
assert.deepEqual(buildFeaturedSelection(review, [...visible, newImport], new Set([...renders, newImport.slug])), selected);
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
assert.throws(() => homepageHeroForDate(selected, {}), /preview size/);
assert.throws(() => featuredForDate([]), /reviewed featured/);
console.log(`Featured collection: ${selected.length} reviewed works; ${heroes.size} rotating homepage stills; full weekly and three-day rotations, future imports, public/model/render gates and failure paths passed.`);
