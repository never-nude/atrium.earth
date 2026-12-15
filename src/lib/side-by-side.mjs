import { homepageHeroForDate } from './featured-selection.mjs';
import { isWithinInteractivePreviewBudget } from './viewer-preview.mjs';
import { parseProgrammeDate } from './museum-programme.mjs';

const DAY = 86_400_000;
const key = slugs => [...slugs].sort().join('|');

// The inaugural week starts on release day. Every subsequent change is Sunday.
// Store the original pair and all editorial choices in version control. Stable
// slugs make the previous comparisons usable without cookies or a write API.
export function pairArchive({ date, calendar, reviewed, heroes, previews, exclusions }) {
  const works = new Map(reviewed.filter(w =>
    !w.hidden && w.hasPreview && w.interactiveModelGlb && isWithinInteractivePreviewBudget(w.interactiveModelBytes)
  ).map(w => [w.slug, w]));
  const blocked = new Set(exclusions.map(key));
  const seen = new Set();
  function resolve(item) {
    const { slug, title, line, a, b } = item;
    const identity = key([a, b]);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || seen.has(slug) || !title?.trim() || !line?.trim()
      || !works.has(a) || !works.has(b) || works.get(a).interactiveModelGlb === works.get(b).interactiveModelGlb || blocked.has(identity)) {
      throw new Error(`Invalid, excluded or duplicate weekly comparison: ${slug}`);
    }
    seen.add(slug);
    blocked.add(identity);
    return { slug, title, line, a: works.get(a), b: works.get(b) };
  }

  const previous = resolve(calendar.previous);
  const queue = calendar.weeks.map(resolve);
  const history = new Map([[previous.slug, { ...previous, start: null }]]);
  let last = previous;
  let start = parseProgrammeDate(calendar.launch);
  while (start <= date) {
    const end = new Date(+start + (7 - start.getUTCDay()) * DAY);
    // Reserve every hero through Saturday up front. A change of hero midway
    // through the week must never change the pair. Defer conflicts to next week.
    const busy = new Set([last.a.slug, last.b.slug]);
    for (let t = +start; t < +end; t += DAY) {
      busy.add(homepageHeroForDate(heroes, previews, new Date(t)).slug);
    }
    const index = queue.findIndex(pair => !busy.has(pair.a.slug) && !busy.has(pair.b.slug));
    if (index < 0) throw new Error(`No distinct weekly pairing available for ${start.toISOString()}`);
    const [pair] = queue.splice(index, 1);
    queue.push(pair);
    history.delete(pair.slug);
    history.set(pair.slug, { ...pair, start: start.toISOString().slice(0, 10) });
    last = pair;
    start = end;
  }
  return [...history.values()].reverse();
}
