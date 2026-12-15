import { parseProgrammeDate } from './museum-programme.mjs';

// Resolve once for the entire build/server process. A QA override accepts only
// a real YYYY-MM-DD calendar day; production uses the current UTC day.
const override = process.env.ATRIUM_PROGRAMME_DATE;
const now = new Date();
export const programmeDate = parseProgrammeDate(override ?? now.toISOString().slice(0, 10));

// Keep the index on one local calendar even when a release runs on Saturday
// evening in New York and the UTC exhibition calendar is already on Sunday.
export function indexCalendarDay(instant) {
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });
  return parseProgrammeDate(local.format(instant));
}
export const indexDate = override === undefined ? indexCalendarDay(now) : programmeDate;
