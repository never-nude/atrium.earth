import { indexCalendarDay } from '../src/lib/museum-date.mjs';
import { pairArchive } from '../src/lib/side-by-side.mjs';
import { interactivePreviewFor } from '../src/lib/first-view-models.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { buildFeaturedSelection, FEATURED_WORK_COUNT, HOMEPAGE_HERO_COUNT, HOMEPAGE_PREVIEW_LIMIT } from '../src/lib/featured-selection.mjs';
import { selectHomepageWorks } from '../src/lib/homepage-selection.mjs';
import {
  buildMuseumProgramme, exhibitionLeadForDate, exhibitionSpotlightForDate, isPreviewBudgetEligible, parseProgrammeDate, programmeCalendar, rotateContextWork,
  GENERAL_HERO_PROMPT, PROGRAMME_LAYOUTS, PROGRAMME_SECTIONS,
} from '../src/lib/museum-programme.mjs';

const read = path => JSON.parse(fs.readFileSync(new URL(path, import.meta.url), 'utf8'));
const programmes = read('../src/data/museum-programmes.json');
const programmesBefore = JSON.stringify(programmes);
const content = read('../src/data/v3-content.json');
const review = read('../src/data/featured-works.json');
const reviewBefore = JSON.stringify(review);
const previews = read('../src/data/previews.json');
const renders = new Set(read('../src/data/renders.json'));
const visible = read('../src/data/catalog.json').filter(work => !work.hidden)
  .map(work => ({ ...work, hasPreview: Boolean(previews[work.slug]?.url) }));
const bySlug = new Map(visible.map(work => [work.slug, work]));
const reviewed = buildFeaturedSelection(review, visible, renders);
const approved = new Set(review.works.filter(work => work.homepage).map(work => work.slug));
const homepageWorks = reviewed.filter(work => approved.has(work.slug));
const eligible = homepageWorks.filter(work => previews[work.slug]?.bytes > 0 && previews[work.slug].bytes <= HOMEPAGE_PREVIEW_LIMIT);
const baseExhibitionSource = fs.readFileSync(new URL('../src/lib/v2.ts', import.meta.url), 'utf8');
const baseAccents = new Map([...baseExhibitionSource.matchAll(/\bslug: '([^']+)'[\s\S]*?\baccent: '(#[a-f\d]{6})'/gu)].map(match => [match[1], match[2]]));
const exhibitions = [
  ...Object.entries(content.wallTexts).map(([slug, entry]) => ({
    slug, invitation: entry.invitation, accent: baseAccents.get(slug),
    works: entry.workSlugs.map(slug => bySlug.get(slug)).filter(Boolean),
  })),
  content.newExhibition, ...content.additionalExhibitions,
].map(exhibition => ({
  ...exhibition,
  works: exhibition.works.map(work => bySlug.get(work.slug)).filter(Boolean),
  comparisons: exhibition.comparisons?.map(pair => ({ ...pair, works: pair.workSlugs.map(slug => bySlug.get(slug)) })),
}));
const pairings = content.pairings.filter(pair => reviewed.some(work => work.slug === pair.a) && reviewed.some(work => work.slug === pair.b))
  .map(pair => ({ ...pair, a: bySlug.get(pair.a), b: bySlug.get(pair.b) }));
const surfacePair = pairings.find(pair => pair.a.slug === 'europe/covered-tureen-meissonnier-cleveland'
  && pair.b.slug === 'asia/minai-bowl-courtly-scene-mia');
const rejectedPair = pairings.find(pair => pair.a.slug === 'egyptian/portrait-of-nefertiti-smk-cast'
  && pair.b.slug === 'roman/bust-of-augustus-oak-crown-msr');
const homepagePairings = pairings.filter(pair => pair !== rejectedPair
  && [pair.a, pair.b].every(work => eligible.includes(work)));
const rooms = read('../public/spatial-museum/collection-manifest.json').rooms;
const heroWorks = read('../src/data/homepage-heroes.json').works.map(({ slug }) => bySlug.get(slug));
const heroPool = new Set(heroWorks.map(work => work.slug));
const inputs = { programmes, exhibitions, homepageWorks, heroWorks, previews, pairings, rooms };
const day = value => new Date(value);
const forDate = value => buildMuseumProgramme({ ...inputs, date: day(value) });
const DAY = 86_400_000;
const key = programme => ({
  focus: programme.focus.slug, hero: programme.hero.slug, heroPrompt: programme.heroPrompt, rotation: programme.rotationKey,
  exhibitions: programme.exhibitions.map(exhibition => exhibition.slug),
  pairings: programme.pairings.map(pair => `${pair.a.slug}:${pair.b.slug}`),
  room: programme.room?.id, layout: programme.layout, sections: programme.sectionOrder,
  accent: programme.accent, week: programme.weekKey, day: programme.dayKey,
});
const overlap = (slugs, focus) => new Set(slugs.filter(slug => focus.has(slug))).size;

assert.equal(programmes.schema, 'atrium-museum-programmes/1');
assert.equal(programmes.focuses.length, 8);
assert.deepEqual(new Set(programmes.focuses.map(focus => focus.exhibitionId)), new Set(exhibitions.map(exhibition => exhibition.slug)));
assert.deepEqual(programmes.layouts, PROGRAMME_LAYOUTS);
assert.equal(PROGRAMME_LAYOUTS.length, 1);
assert.deepEqual(PROGRAMME_SECTIONS, ['exhibitions', 'comparisons', 'galleries', 'ar-vr', 'wings']);
for (const focus of programmes.focuses) {
  assert.ok(focus.focusIntro.split(/\s+/u).length <= 30);
  assert.ok(!/[<>\n]/u.test(focus.focusIntro));
  assert.equal(focus.accent, undefined, 'Programme records do not duplicate exhibition color identities.');
}
assert.equal(reviewed.length, FEATURED_WORK_COUNT);
assert.ok(eligible.length >= 7);
assert.ok(surfacePair, 'The replacement surface comparison resolves from the reviewed catalogue.');
assert.ok(rejectedPair, 'Excluding a homepage pairing preserves its catalogue entry.');
assert.ok(homepagePairings.includes(surfacePair));

for (const invalid of ['2026-02-29', '2026-02-30', '2026-13-01', '2026-00-01', '2026-11-6', '2026-11-06T00:00:00Z', '', ' 2026-11-06']) {
  assert.throws(() => parseProgrammeDate(invalid));
}
assert.equal(parseProgrammeDate('2028-02-29').toISOString(), '2028-02-29T00:00:00.000Z');
assert.deepEqual(programmeCalendar('2026-11-08'), { dayKey: '2026-11-08', weekKey: '2026-11-02', dayIndex: 6, weekIndex: 2965 });
assert.equal(programmeCalendar(day('2026-11-08T19:00:00-05:00')).weekKey, '2026-11-09', 'UTC, rather than local Sunday, determines the week.');
assert.equal(programmeCalendar('2026-12-31').weekKey, '2026-12-28');
assert.equal(programmeCalendar('2027-01-01').weekKey, '2026-12-28');
assert.equal(programmeCalendar('2027-01-04').weekKey, '2027-01-04');
assert.throws(() => programmeCalendar(new Date('invalid')));

const before = forDate('2026-12-12T23:59:59.999Z');
const after = forDate('2026-12-13T00:00:00.000Z');
assert.equal(before.rotationKey, '2026-12-10');
assert.equal(after.rotationKey, '2026-12-13');
assert.notEqual(before.focus.slug, after.focus.slug);
assert.notEqual(before.hero.slug, after.hero.slug);
assert.deepEqual(key(after), key(forDate('2026-12-13T23:59:59.999Z')));

const reviewedSlugs = new Set(reviewed.map(work => work.slug));
const anchor = Date.UTC(2026, 11, 10);
const heroSlugs = new Set();
let previousHero;
let previousFocus;
const previousLeads = new Map();
for (let slot = 0; slot < FEATURED_WORK_COUNT; slot++) {
  const date = new Date(anchor + slot * 3 * DAY);
  const programme = buildMuseumProgramme({ ...inputs, date });
  assert.equal(programme.focus.slug, programmes.focuses[slot % programmes.focuses.length].exhibitionId);
  assert.notEqual(programme.focus.slug, previousFocus);
  assert.notEqual(programme.hero.slug, previousHero);
  assert.ok(heroPool.has(programme.hero.slug));
  heroSlugs.add(programme.hero.slug);
  previousHero = programme.hero.slug;
  previousFocus = programme.focus.slug;
  assert.deepEqual(programme.sectionOrder, PROGRAMME_SECTIONS);
  assert.equal(programme.exhibitions[0], programme.focus);
  assert.equal(programme.accent, programme.focus.accent);
  assert.equal(programme.exhibitions.length, 8);
  assert.deepEqual(new Set(programme.exhibitions), new Set(exhibitions));
  const focus = new Set(programme.focus.works.map(work => work.slug));
  assert.equal(programme.heroPrompt, focus.has(programme.hero.slug) ? programme.focusIntro : GENERAL_HERO_PROMPT);
  for (const offset of [1, 2]) {
    const nextDay = buildMuseumProgramme({ ...inputs, date: new Date(date.getTime() + offset * DAY) });
    const index = Math.floor((slot * 3 + offset - 5) / 2);
    assert.equal(nextDay.hero, heroWorks.at(index % HOMEPAGE_HERO_COUNT));
    heroSlugs.add(nextDay.hero.slug);
    assert.equal(nextDay.focus, programme.focus);
    assert.equal(nextDay.rotationKey, programme.rotationKey);
    assert.deepEqual(nextDay.pairings, programme.pairings);
  }
  assert.deepEqual(new Set(programme.pairings), new Set(homepagePairings));
  assert.ok(!programme.pairings.includes(rejectedPair));
  const spotlighted = programme.focus.slug === 'the-work-of-the-surface';
  if (spotlighted) assert.equal(programme.pairings[0], surfacePair);
  const pairScores = programme.pairings.slice(spotlighted ? 1 : 0).map(pair => overlap([pair.a.slug, pair.b.slug], focus));
  assert.deepEqual(pairScores, [...pairScores].sort((a, b) => b - a));
  assert.ok(rooms.includes(programme.room));
  assert.equal(overlap(programme.room.slugs, focus), Math.max(...rooms.map(room => overlap(room.slugs, focus))));
  for (const exhibition of exhibitions) {
    const { lead, comparison } = exhibitionSpotlightForDate(exhibition, reviewedSlugs, previews, date);
    assert.ok(exhibition.works.includes(lead));
    assert.ok(reviewedSlugs.has(lead.slug));
    assert.notEqual(lead.slug, previousLeads.get(exhibition.slug), exhibition.slug);
    if (comparison) assert.ok(comparison.works.every(work => reviewedSlugs.has(work.slug)));
    assert.equal(lead, exhibitionLeadForDate(exhibition, reviewedSlugs, previews, new Date(date.getTime() + 2 * DAY)));
    previousLeads.set(exhibition.slug, lead.slug);
  }
}
assert.equal(heroSlugs.size, HOMEPAGE_HERO_COUNT);
assert.deepEqual(heroSlugs, heroPool);
assert.equal(after.hero, heroWorks.at(-1));
assert.equal(forDate('2026-12-15').hero, heroWorks[0]);
assert.throws(() => buildMuseumProgramme({ ...inputs, date: day('2026-12-13'), heroWorks: undefined }), /hero sequence/);
assert.equal(forDate('2026-12-09T23:59:59.999Z').focus.slug, programmes.focuses.at(-1).exhibitionId);
assert.equal(forDate('2026-12-10').focus.slug, 'the-work-of-the-surface');

const sample = Array.from({ length: 12 }, (_, index) => ({ slug: `sample-${index}`, hasPreview: true, wing: 'europe' }));
const samplePreviews = Object.fromEntries(sample.map(work => [work.slug, { bytes: HOMEPAGE_PREVIEW_LIMIT }]));
const sampleFocus = { slug: 'single', works: [sample[0]], invitation: 'Look closely.' };
const single = buildMuseumProgramme({ date: '2026-11-02', exhibitions: [sampleFocus], homepageWorks: [sample[0]], heroWorks: [sample[0]], previews: samplePreviews });
assert.equal(single.hero, sample[0]);
assert.deepEqual(single.pairings, []);
assert.equal(single.room, null);
assert.equal(single.focus, sampleFocus);
assert.equal(single.focusIntro, sampleFocus.invitation);
assert.equal(single.heroPrompt, sampleFocus.invitation);
const contextualPair = { title: 'Contextual pair', a: sample[0], b: sample[1] };
const chosenPair = { title: 'Editable spotlight title', a: sample[6], b: sample[7] };
const reversedExcluded = { title: 'Renamed and reversed excluded pair', a: sample[9], b: sample[8] };
const unapprovedPair = { title: 'Unapproved object', a: sample[0], b: { slug: 'outside-review', hasPreview: true } };
const largePair = { title: 'Oversized object', a: sample[0], b: sample[2] };
const comparisonConfig = {
  focuses: [{ exhibitionId: 'single', comparisonWorkSlugs: [sample[7].slug, sample[6].slug] }],
  comparisonExclusions: [[sample[8].slug, sample[9].slug]],
};
const comparisonInputs = {
  date: '2026-11-02', programmes: comparisonConfig, exhibitions: [sampleFocus], homepageWorks: sample, heroWorks: sample,
  previews: { ...samplePreviews, 'outside-review': { bytes: 100 }, [sample[2].slug]: { bytes: HOMEPAGE_PREVIEW_LIMIT + 1 } },
  pairings: [contextualPair, chosenPair, reversedExcluded, unapprovedPair, largePair],
};
assert.deepEqual(buildMuseumProgramme(comparisonInputs).pairings, [chosenPair, contextualPair], 'Spotlights and exclusions follow unordered object identities, never titles; approval and preview budgets remain mandatory.');
assert.deepEqual(buildMuseumProgramme({ ...comparisonInputs, pairings: [contextualPair, reversedExcluded] }).pairings, [contextualPair], 'A missing spotlight safely falls back without admitting the excluded pair.');
assert.deepEqual(buildMuseumProgramme({ ...comparisonInputs, programmes: { ...comparisonConfig, comparisonExclusions: [...comparisonConfig.comparisonExclusions, [sample[6].slug, sample[7].slug]] } }).pairings, [contextualPair], 'An explicit exclusion wins over an editorial spotlight.');
assert.deepEqual(buildMuseumProgramme({ ...comparisonInputs, pairings: [reversedExcluded, unapprovedPair, largePair] }).pairings, [], 'An empty eligible comparison pool is not filled with excluded, unapproved or oversized works.');
const broaderHero = buildMuseumProgramme({ date: '2026-11-03', exhibitions: [sampleFocus], homepageWorks: sample, heroWorks: sample.slice(1), previews: samplePreviews });
assert.equal(broaderHero.heroPrompt, GENERAL_HERO_PROMPT);
const noReshuffle = buildMuseumProgramme({ date: '2026-11-09', programmes: { layouts: [{ key: 'exhibition-first', sectionOrder: [...PROGRAMME_SECTIONS].reverse() }] }, exhibitions: [sampleFocus], homepageWorks: sample, heroWorks: sample, previews: samplePreviews });
assert.deepEqual(noReshuffle.sectionOrder, PROGRAMME_SECTIONS, 'Configuration cannot opt a week back into section reshuffling.');
const accentConfig = { focuses: [{ exhibitionId: 'single', accent: '#c0d0e0' }] };
const canonicalAccent = buildMuseumProgramme({ date: '2026-11-02', programmes: accentConfig, exhibitions: [{ ...sampleFocus, accent: '#a0b0c0' }], homepageWorks: sample, heroWorks: sample, previews: samplePreviews });
assert.equal(canonicalAccent.accent, '#a0b0c0');
const fallbackAccent = buildMuseumProgramme({ date: '2026-11-02', programmes: accentConfig, exhibitions: [{ ...sampleFocus, accent: 'invalid' }], homepageWorks: sample, heroWorks: sample, previews: samplePreviews });
assert.equal(fallbackAccent.accent, '#c0d0e0');
assert.equal(isPreviewBudgetEligible(sample[0], samplePreviews), true, 'The exact 15 MiB boundary is eligible.');
assert.equal(isPreviewBudgetEligible({ ...sample[0], hidden: true }, samplePreviews), false);
assert.equal(isPreviewBudgetEligible({ ...sample[0], hasPreview: false }, samplePreviews), false);
assert.equal(isPreviewBudgetEligible({ slug: sample[0].slug }, samplePreviews), false);
assert.equal(isPreviewBudgetEligible(null, samplePreviews), false);
for (const bytes of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, HOMEPAGE_PREVIEW_LIMIT + 1]) {
  assert.equal(isPreviewBudgetEligible(sample[0], { [sample[0].slug]: { bytes } }), false);
}
const largeHero = buildMuseumProgramme({
  date: '2026-11-02', exhibitions: [sampleFocus], homepageWorks: [sample[0]], heroWorks: [sample[0]],
  previews: { 'sample-0': { bytes: HOMEPAGE_PREVIEW_LIMIT + 1 } },
});
assert.equal(largeHero.hero, sample[0], 'The original model size does not override a reviewed interactive preview.');
assert.throws(() => buildMuseumProgramme({ date: '2026-11-02', exhibitions: [sampleFocus], homepageWorks: sample, heroWorks: sample, previews: {} }));
assert.throws(() => buildMuseumProgramme({ date: '2026-11-02', exhibitions: [], homepageWorks: sample, heroWorks: sample, previews: samplePreviews }));
const contextMonday = rotateContextWork(sample, '2026-11-02', 'a-wing');
assert.equal(contextMonday, rotateContextWork(sample, '2026-11-08', 'a-wing'));
assert.notEqual(contextMonday, rotateContextWork(sample, '2026-11-09', 'a-wing'));
assert.equal(rotateContextWork([], '2026-11-02', 'a-wing'), null);

const collisionDate = '2026-12-10';
const collisionProgramme = { ...forDate(collisionDate), hero: surfacePair.a };
const selectionArgs = {
  programme: collisionProgramme, reviewed, previews, date: collisionDate, wings: [],
  roomWorks: [collisionProgramme.hero, ...collisionProgramme.room.slugs.map(slug => bySlug.get(slug)).filter(Boolean)],
  spatialWorks: [collisionProgramme.hero, ...reviewed.slice(0, 6)],
  newestWorks: [collisionProgramme.hero, ...visible.slice(-8)],
};
const distinct = selectHomepageWorks(selectionArgs);
assert.ok(distinct.pair, 'Choose the next approved comparison instead of breaking the pair.');
assert.notEqual(distinct.pair, surfacePair);
const latest = reviewed.find(work => !distinct.usedSlugs.includes(work.slug));
assert.ok(latest);
const withArrival = selectHomepageWorks({ ...selectionArgs, roomWorks: [latest], newestWorks: [latest, ...selectionArgs.newestWorks] });
assert.equal(withArrival.newest[0], latest, 'Optional room features must not displace the latest arrival.');
assert.notEqual(withArrival.roomWork?.slug, latest.slug);
for (let offset = 0; offset < FEATURED_WORK_COUNT * 3; offset += 3) {
  const date = new Date(anchor + offset * DAY);
  const programme = buildMuseumProgramme({ ...inputs, date });
  const selection = selectHomepageWorks({ ...selectionArgs, programme, date });
  assert.ok(selection.pair, `Keep a full comparison on ${date.toISOString()}`);
  const workSlots = [
    programme.hero, selection.lead, selection.pair?.a, selection.pair?.b,
    ...selection.teasers.map(teaser => teaser.work), selection.roomWork, selection.spatialWork, ...selection.newest,
  ].filter(Boolean);
  assert.equal(new Set(workSlots.map(work => work.slug)).size, workSlots.length, date.toISOString());
  assert.deepEqual(new Set(selection.usedSlugs), new Set(workSlots.map(work => work.slug)));
  assert.ok(reviewedSlugs.has(selection.lead.slug));
  assert.equal(selection.teasers.length, 2);
  assert.equal(selection.newest.length, 4);
}

// Exercise the same derivative bindings that the interactive viewer receives.
const firstViews = read('../src/data/first-view-models.json');
const interactive = homepageWorks.map(work => {
  const model = interactivePreviewFor(work.slug, previews[work.slug], firstViews[work.slug]);
  return { ...work, interactiveModelGlb: model?.url, interactiveModelBytes: model?.bytes };
});
const calendar = read('../src/data/side-by-side.json');
const archiveInputs = { calendar, reviewed: interactive, previews, heroes: heroWorks, exclusions: programmes.comparisonExclusions };
const archiveOn = date => pairArchive({ ...archiveInputs, date });
const releaseDay = parseProgrammeDate('2026-12-15');
const opened = archiveOn(releaseDay);
assert.deepEqual(opened.map(pair => pair.slug), ['balancing-on-air', 'seated-figures']);
assert.deepEqual([opened[1].a.slug, opened[1].b.slug], ['rodin/the-thinker', 'sub-saharan-africa/seated-figure-middle-niger']);
assert.deepEqual(archiveOn(indexCalendarDay(new Date('2026-12-20T04:59:59Z'))), opened);
const sunday = archiveOn(indexCalendarDay(new Date('2026-12-20T05:00:00Z')));
assert.deepEqual(sunday.slice(1), opened);
assert.equal(sunday[0].slug, 'a-face-in-motion');
assert.equal(indexCalendarDay(new Date('2027-07-04T03:59Z')).getUTCDay(), 6);
assert.equal(indexCalendarDay(new Date('2027-07-04T04:00Z')).getUTCDay(), 0);
const firstPair = calendar.weeks[0];
assert.throws(() => pairArchive({ ...archiveInputs, date: releaseDay, exclusions: [[firstPair.b, firstPair.a]] }), /excluded/);
assert.throws(() => pairArchive({ ...archiveInputs, date: releaseDay, reviewed: interactive.filter(w => w.slug !== firstPair.a) }), /Invalid/);
assert.throws(() => pairArchive({ ...archiveInputs, date: releaseDay, calendar: { ...calendar, weeks: [firstPair, firstPair] } }), /duplicate/);
const archiveIds = new Set();
let yesterday;
for (let i = 0; i < 2 * HOMEPAGE_HERO_COUNT; i++) {
  const date = new Date(+releaseDay + i * DAY);
  const history = archiveOn(date);
  const pair = history[0];
  if (yesterday) {
    assert.equal(pair.slug !== yesterday.slug, date.getUTCDay() === 0);
    if (pair.slug !== yesterday.slug) {
      assert.equal(new Set([pair.a.slug, pair.b.slug, yesterday.a.slug, yesterday.b.slug]).size, 4);
      assert.equal(history[1].slug, yesterday.slug);
    }
  }
  archiveIds.add(pair.slug);
  assert.equal(history.length, archiveIds.size + 1);
  assert.equal(history.at(-1).slug, 'seated-figures');
  for (const delta of [0, 1]) {
    // Evening in New York can be the following UTC programme day.
    const utc = new Date(+date + delta * DAY);
    const programme = buildMuseumProgramme({ ...inputs, date: utc, indexDate: date });
    assert.equal(programme.hero, heroWorks[Math.floor(i / 2)]);
    const selection = selectHomepageWorks({ ...selectionArgs, programme, date: utc, weeklyPair: pair });
    assert.equal(selection.pair, pair);
    assert.equal(new Set([programme.hero.slug, pair.a.slug, pair.b.slug, selection.lead.slug]).size, 4);
  }
  yesterday = pair;
}
assert.equal(archiveIds.size, calendar.weeks.length);

const heldLead = { slug: 'unreviewed', hasPreview: true };
assert.equal(exhibitionLeadForDate({ slug: 'empty', works: [heldLead] }, reviewedSlugs, { unreviewed: { bytes: 8 } }, collisionDate), null);

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
  return value;
}
const immutable = freeze(structuredClone(inputs));
const snapshot = JSON.stringify(immutable);
const inputDate = day('2026-11-06T20:45:00Z');
const inputTime = inputDate.getTime();
buildMuseumProgramme({ ...immutable, date: inputDate });
rotateContextWork(immutable.homepageWorks, inputDate, 'immutable');
assert.equal(JSON.stringify(immutable), snapshot);
assert.equal(inputDate.getTime(), inputTime);
assert.equal(JSON.stringify(review), reviewBefore);

const dateModule = new URL('../src/lib/museum-date.mjs', import.meta.url).href;
const fixedDateCheck = spawnSync(process.execPath, ['--input-type=module', '-e', `
  const first = await import(${JSON.stringify(dateModule)});
  process.env.ATRIUM_PROGRAMME_DATE = '2000-01-01';
  const second = await import(${JSON.stringify(dateModule)});
  if (first.programmeDate !== second.programmeDate) process.exit(2);
  console.log(second.programmeDate.toISOString());
`], { encoding: 'utf8', env: { ...process.env, ATRIUM_PROGRAMME_DATE: '2026-11-06' } });
assert.equal(fixedDateCheck.status, 0, fixedDateCheck.stderr);
assert.equal(fixedDateCheck.stdout.trim(), '2026-11-06T00:00:00.000Z');
const invalidDateCheck = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(dateModule)});`], {
  encoding: 'utf8', env: { ...process.env, ATRIUM_PROGRAMME_DATE: '2026-02-30' },
});
assert.notEqual(invalidDateCheck.status, 0);
assert.match(invalidDateCheck.stderr, /Invalid programme date/u);

assert.equal(JSON.stringify(programmes), programmesBefore, 'Programme comparison decisions remain immutable.');
console.log(`Museum programme passed: 500 two-day index heroes, 365 editorial selections, eight featured exhibitions and all exhibition covers across three-day UTC slots. Comparison safeguards, stable layout and immutable inputs passed.`);
