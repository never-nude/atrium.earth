import programmes from '../data/museum-programmes.json';
import spatialManifest from '../../public/spatial-museum/collection-manifest.json';
import { homepageHeroes, inlinePreviewMap as previews, homepageFeaturedWorks, type Work } from './catalog';
import { exhibitions, pairings, type V3Exhibition, type V3Pairing } from './v3';
import { buildMuseumProgramme } from './museum-programme.mjs';
import { programmeDate, indexDate } from './museum-date.mjs';
import pairCalendar from '../data/side-by-side.json';
import { pairArchive } from './side-by-side.mjs';

export type WeeklyPair = V3Pairing & { slug: string; start: string | null };
export const comparisons: WeeklyPair[] = pairArchive({
  date: indexDate, calendar: pairCalendar, reviewed: homepageFeaturedWorks, heroes: homepageHeroes,
  previews, exclusions: programmes.comparisonExclusions,
});

export type ProgrammeLayout = 'exhibition-first';
export type ProgrammeSection = 'wings' | 'galleries' | 'ar-vr' | 'comparisons' | 'exhibitions';
export type MuseumRoom = typeof spatialManifest.rooms[number];
export type MuseumProgramme = {
  focus: V3Exhibition;
  focusIntro: string;
  hero: Work;
  heroPrompt: string;
  exhibitions: V3Exhibition[];
  pairings: V3Pairing[];
  room: MuseumRoom | null;
  layout: ProgrammeLayout;
  sectionOrder: ProgrammeSection[];
  accent: string;
  rotationKey: string;
  weekKey: string;
  dayKey: string;
};

export const currentProgramme = buildMuseumProgramme({
  date: programmeDate, indexDate,
  programmes,
  exhibitions,
  homepageWorks: homepageFeaturedWorks,
  heroWorks: homepageHeroes,
  previews,
  pairings,
  rooms: spatialManifest.rooms,
}) as MuseumProgramme;
export { programmeDate };
