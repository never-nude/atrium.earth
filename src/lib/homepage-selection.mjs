import { exhibitionLeadForDate, isPreviewBudgetEligible, rotateContextWork } from './museum-programme.mjs';

/** One set of artwork identities across every editorial slot on the homepage. */
export function selectHomepageWorks({ programme, weeklyPair, reviewed, previews, date, roomWorks, spatialWorks, wings, newestWorks }) {
  const reviewedSlugs = new Set(reviewed.map(work => work.slug));
  const used = new Set([programme.hero.slug]);
  function reserve(work) {
    if (!work || used.has(work.slug)) return undefined;
    used.add(work.slug);
    return work;
  }
  // A change of exhibition must never split or displace this week's pair.
  const pair = weeklyPair ?? programme.pairings.find(({ a, b }) => !used.has(a.slug) && !used.has(b.slug));
  if (pair) {
    if (!reserve(pair.a) || !reserve(pair.b)) throw new Error('The weekly comparison collides with the index hero.');
  }
  const lead = reserve(exhibitionLeadForDate(programme.focus, reviewedSlugs, previews, date, used));
  if (!lead) throw new Error(`Homepage exhibition ${programme.focus.slug} needs a distinct reviewed lead.`);

  // Pick the latest arrivals before reserving works for optional sections.
  const newest = [];
  for (const work of newestWorks) {
    if (reserve(work)) newest.push(work);
    if (newest.length === 4) break;
  }

  const teasers = programme.exhibitions.filter(exhibition => exhibition.slug !== programme.focus.slug)
    .slice(0, 2)
    .map(exhibition => ({ exhibition, work: reserve(exhibitionLeadForDate(exhibition, reviewedSlugs, previews, date, used)) }));

  const roomWork = reserve(roomWorks.find(work => reviewedSlugs.has(work.slug) && !used.has(work.slug)));
  const spatialWork = reserve(spatialWorks.find(work => !used.has(work.slug)));
  const wingCards = wings.map(({ wing, count }) => ({
    wing,
    count,
    featured: reserve(rotateContextWork(
      reviewed.filter(work => work.wing === wing.id && !used.has(work.slug) && isPreviewBudgetEligible(work, previews)),
      date, `wing:${wing.id}`,
    )),
  }));
  return { lead, pair, teasers, roomWork, spatialWork, wingCards, newest, usedSlugs: [...used] };
}
