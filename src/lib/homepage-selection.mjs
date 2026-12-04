import { exhibitionLeadForDate, isPreviewBudgetEligible, rotateContextWork } from './museum-programme.mjs';

/** One set of artwork identities across every editorial slot on the homepage. */
export function selectHomepageWorks({ programme, reviewed, previews, date, roomWorks, spatialWorks, wings, newestWorks }) {
  const reviewedSlugs = new Set(reviewed.map(work => work.slug));
  const used = new Set([programme.hero.slug]);
  function reserve(work) {
    if (!work || used.has(work.slug)) return undefined;
    used.add(work.slug);
    return work;
  }
  const unreserved = work => !used.has(work.slug);
  const lead = reserve(exhibitionLeadForDate(programme.focus, reviewedSlugs, previews, date, used));
  if (!lead) throw new Error(`Homepage exhibition ${programme.focus.slug} needs a distinct reviewed lead within the auto-start budget.`);

  // Keep the scheduled comparison intact when an earlier slot already uses a work.
  const pair = programme.pairings.find(({ a, b }) => unreserved(a) && unreserved(b));
  if (pair) {
    reserve(pair.a);
    reserve(pair.b);
  }
  const teasers = programme.exhibitions.filter(exhibition => exhibition.slug !== programme.focus.slug)
    .slice(0, 2)
    .map(exhibition => ({ exhibition, work: reserve(exhibitionLeadForDate(exhibition, reviewedSlugs, previews, date, used)) }));

  const roomWork = reserve(rotateContextWork(
    roomWorks.filter(work => reviewedSlugs.has(work.slug) && unreserved(work)),
    date, `room:${programme.room?.id ?? 'homepage'}`,
  ));
  const spatialWork = reserve(rotateContextWork(spatialWorks.filter(unreserved), date, 'homepage:ar-vr'));
  const wingCards = wings.map(({ wing, count }) => ({
    wing,
    count,
    featured: reserve(rotateContextWork(
      reviewed.filter(work => work.wing === wing.id && unreserved(work) && isPreviewBudgetEligible(work, previews)),
      date, `wing:${wing.id}`,
    )),
  }));
  const newest = [];
  for (const work of newestWorks) {
    if (reserve(work)) newest.push(work);
    if (newest.length === 4) break;
  }
  return { lead, pair, teasers, roomWork, spatialWork, wingCards, newest, usedSlugs: [...used] };
}
