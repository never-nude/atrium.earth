// Reviewed matches only. Independent scans keep their own URLs, attributions,
// licenses and bookmarks. Never infer a match from a title or maker alone.
const pairs = [
  ['asia/ganesha-java-mia', 'asia/ganesha-mia'], // Mia 81675
  ['sub-saharan-africa/kongo-ntadi-figure-mia', 'africa/ntadi-figure-ed621a'], // Mia 126818
  ['sub-saharan-africa/bambara-female-granary-lock-mnhn', 'africa/granary-or-shrine-lock-with-female-figure-dd5e33'],
  ['sub-saharan-africa/female-wooden-figure-ivory-coast-mnhn', 'africa/carved-female-figure-acc2d6'],
  ['africa/standing-double-figure-west-central-africa', 'africa/two-stacked-figures-ef0b99'],
  ['asia/minai-bowl-courtly-scene-mia', 'asia/minai-bowl-with-a-courtly-scene-62097b'],
  ['sub-saharan-africa/benin-leopard-mask-hunt', 'africa/benin-leopard-mask-hunt'],
  ['asia/rayy-ware-bowl-mia', 'asia/rayy-ware-bowl-e2b6bd'],
];
const related = new Map(pairs.flatMap(([first, second]) => [[first, second], [second, first]]));
const preferred = new Map(pairs.map(([first, second]) => [second, first]));

export function relatedRecord(slug) {
  return related.get(slug);
}

// Keep the matching record when its counterpart isn't among the results.
export function distinctObjects(works) {
  const matches = new Set(works.map(work => work.slug));
  return works.filter(work => !matches.has(preferred.get(work.slug)));
}
