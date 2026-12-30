import { normalizeTaxonomyText } from "../taxonomy/venue-types.ts";
import { reviewedProgramme } from "./reviewed-cultural-programmes.ts";

export type ProgrammeDetails = {
  title?: string;
  description?: string;
  eventType?: string;
  venue?: string;
  venueId?: string;
  venueCategory?: string;
};

const music = /\b(?:nightlife|club night|party|afterparty|zurk\w*|dj|rave|rejv|techno|koncert\w*|concert\w*|svirk\w*|live (?:music|band|performance|set)|gig|bend|ziva muzika|muzick\w* nastup|muzik\w* uzivo|nastup uzivo|karaoke|jam session)\b/;
const lateProgramme = /\b(?:ponocn\w*|posle ponoci|u ponoc|do zore|cele noci|celonocn\w*|noc muzeja|nocn[ai] (?:predstava|projekcija|program|maraton)|midnight|after midnight|late night|all night|overnight|until dawn)\b/;
const culturalProgramme = /\b(?:predstav[aeui]|monodram\w*|pozorisn\w*|balet\w*|ballet|opera|mjuzikl\w*|stand ?up|izlozb\w*|exhibition\w*|film screening|filmsk\w* projekc\w*|projekc\w* film\w*|theatre play)\b/;
const dedicatedVenue = /\b(?:pozoriste|teatar|theatre|theater|bioskop|cinema|kinoteka|muzej|museum)\b/;

// A browsing limit only. Never supply these estimates as programme or venue
// times. A verified opening or an announced end is handled by the caller.
export function culturalVisibilityLimit(
  event: ProgrammeDetails,
  start: number | undefined,
  lateCutoff: number | undefined,
  visitorClosing: number | undefined,
) {
  const review = reviewedProgramme(event);
  // A known film duration applies even to a screening of a concert.
  if (start !== undefined && review.durationMinutes) return start + review.durationMinutes * 60_000;
  if (lateCutoff === undefined && visitorClosing === undefined) return;

  // Only use raw fields shared by the calendar, map and Discover. The
  // calendar's optional stored taxonomy is absent from other projections.
  const type = normalizeTaxonomyText(event.eventType);
  const content = normalizeTaxonomyText([event.title, event.description].join(" "));
  if (/^(?:live|music|club)$/.test(type) || music.test(type) || music.test(content)) return;
  if (lateProgramme.test(content)) return;

  // A special screening starting near or after the end of visitor hours
  // may run later. Only apply visitor hours to earlier or untimed listings.
  if (visitorClosing !== undefined && (start === undefined || start <= visitorClosing - 60 * 60_000)) {
    return visitorClosing;
  }
  if (lateCutoff === undefined) return;
  const venue = normalizeTaxonomyText([event.venueCategory, event.venue].join(" "));
  const dedicated = dedicatedVenue.test(venue) && !/\b(?:club|klub|bar|cafe|kafe|restaurant|restoran)\b/.test(venue);
  const conventional = review.culturalVenue || dedicated ||
    /^(?:culture|arts and culture|theatre|theater|cinema|film|screening|movie|play)$/.test(type) ||
    culturalProgramme.test(type) || culturalProgramme.test(content);
  if (!conventional) return;

  // Keep late screenings and performances for up to four elapsed hours,
  // including starts on the next civil date and daylight-saving changes.
  return start === undefined ? lateCutoff : start + 4 * 60 * 60_000;
}
