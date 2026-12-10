import programmes from '../data/museum-programmes.json';
import spatialManifest from '../../public/spatial-museum/collection-manifest.json';
import { featuredWorks, inlinePreviewMap as previews, homepageFeaturedWorks, type Work } from './catalog';
import { exhibitions, pairings, type V3Exhibition, type V3Pairing } from './v3';
import { buildMuseumProgramme } from './museum-programme.mjs';
import { programmeDate } from './museum-date.mjs';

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
  date: programmeDate,
  programmes,
  exhibitions,
  homepageWorks: homepageFeaturedWorks,
  reviewedWorks: featuredWorks,
  previews,
  pairings,
  rooms: spatialManifest.rooms,
}) as MuseumProgramme;
export { programmeDate };
