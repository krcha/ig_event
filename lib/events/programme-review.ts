import type { Doc } from "../../convex/_generated/dataModel";
import { toSearchableText } from "../domain/venues/normalization";

type Event = Doc<"events">;
const title = (s: string) => toSearchableText(s).replace(/\s+/gu, " ").trim();
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d(?:-(?:[01]\d|2[0-3]):[0-5]\d)?$/u;
const offering = /\b(?:vip|separe|paket|package|galerija|terasa|terrace|bina|floor|stage|sala|dvorana|hall|room|sector|zona|lounge|balcony|depozit|deposit|minimum|afterparty|after|brunch|matine\w*)\b/u;

export function announcementChanges(text: string) {
  const value = title(text);
  const patterns = [
    ["cancellation", /\b(?:otkazan\w*|otkazuj\w*|nece biti odrzan\w*|cancelled|canceled)\b/u],
    ["rescheduled", /\b(?:odloz\w*|odlaze\w*|pomeren\w*|promen\w* (?:termin\w*|satnic\w*|vremen\w*)|novi datum|rescheduled|postponed|new date)\b/u],
    ["venue change", /\b(?:premesten\w*|promen\w* lokacij\w*|nova lokacija|relocated|moved to|venue change)\b/u],
    ["extra date", /\b(?:novi termin|dodatn\w* termin\w*|jos jedan termin|extra show|additional date)\b/u],
    ["sold out", /\b(?:rasprodat\w*|sold out|soldout)\b/u],
    ["price change", /\b(?:nova cena|nove cene|promen\w* cen\w*|poskupljenj\w*|price change|new price)\b/u],
  ] as const;
  return patterns.filter(([, pattern]) => pattern.test(value)).map(([label]) => label);
}

export function programmeFacts(e: Event) {
  try {
    const fields = JSON.parse(e.normalizedFieldsJson ?? "{}");
    const handle = fields.sourceGroundingInstagramHandle;
    const shared = fields.sharedScheduleContext?.venue;
    const sharedVenue = shared?.applies_to_all === true && typeof shared.value === "string" ? shared.value.trim() : "";
    const rawVenue = typeof fields.rawVenue === "string" ? fields.rawVenue.trim() : "";
    return {
      owner: fields.sourceAccountRole === "venue" && !!handle && handle === e.venueInstagramHandle,
      handle: typeof handle === "string" ? handle : "",
      row: typeof fields.rowSourceText === "string" ? fields.rowSourceText : "",
      proposedVenue: sharedVenue || rawVenue,
      venueEvidence: sharedVenue && typeof shared.evidence === "string" ? shared.evidence.trim() : "",
      onlyOverlap: fields.moderationPendingReasons?.length === 1 &&
        fields.moderationPendingReasons[0] === "ambiguous_approved_occurrence",
    };
  } catch { return { owner: false, handle: "", row: "", proposedVenue: "", venueEvidence: "", onlyOverlap: false }; }
}

function sameProgramme(a: Event, b: Event) {
  if (!a.venueId || a.venueId !== b.venueId || !a.venueInstagramHandle ||
      a.venueInstagramHandle !== b.venueInstagramHandle || a.date !== b.date || a.venue !== b.venue ||
      !a.canonicalSourceUrl || !b.canonicalSourceUrl || a.canonicalSourceUrl === b.canonicalSourceUrl ||
      !a.instagramPostId || !b.instagramPostId || a.instagramPostId === b.instagramPostId) return false;
  return [a, b].every(e => {
    const f = programmeFacts(e);
    return f.owner && f.row && e.dateEvidenceIsRelative === false && e.dateEvidenceResolvedDate === e.date &&
      !e.sourceConflictFields?.length && e.reviewedAt === undefined && !e.reviewedBy && !e.moderationNote &&
      !e.reviewedDuplicateOf && !e.reviewedSourceUpdate && !!e.sourceOccurrenceKey &&
      !announcementChanges([e.title, f.row, e.sourceCaption].join(" ")).length;
  });
}

function act(s: string) {
  return title(s).replace(/\s+/gu, "").replace(/(?:band|bend)$/u, "");
}

export const pairedProgrammeNotice = "The venue also lists this performance in its programme.";

function actMatches(a: string, b: string) {
  const x = act(a), y = act(b);
  return x.length >= 5 && (x === y || (x.length >= 6 && x.replace(/c$/u, "k") === y.replace(/c$/u, "k")));
}

export function possibleProgrammePair(a: Event, b: Event) {
  if (a.status !== "approved" || b.status !== "approved" || !a.time || !clock.test(a.time) ||
      a.time !== b.time || a.timeStatus !== "confirmed" || b.timeStatus !== "confirmed" ||
      a._id >= b._id || !sameProgramme(a, b)) return false;
  if (a.artists.length || b.artists.length) {
    return a.artists.some(artist => b.artists.some(other => actMatches(artist, other)));
  }
  return title(a.title).length >= 8 && title(a.title) === title(b.title);
}

export function duplicateProgramme(main: Event, listing: Event) {
  if (main.status !== "approved" || listing.status !== "approved" ||
      !main.time || !clock.test(main.time) || listing.time !== main.time ||
      main.timeStatus !== "confirmed" || listing.timeStatus !== "confirmed" ||
      main.timeEvidenceKind !== "start_time_stated" || listing.timeEvidenceKind !== "start_time_stated" ||
      !main.ticketPrice || listing.ticketPrice || listing.promotionTier ||
      main.artists.length !== 1 || listing.artists.length !== 1 ||
      !actMatches(main.artists[0], listing.artists[0]) || act(listing.title) !== act(listing.artists[0]) ||
      !sameProgramme(main, listing)) return false;
  return [main, listing].every(e => {
    const row = title(programmeFacts(e).row);
    const evidence = title([e.title, e.description, row, e.ticketPrice].join(" "));
    return !offering.test(evidence) && row.replace(/\s+/gu, "").includes(act(e.artists[0])) &&
      /\b(?:docek|nova godina|nove godine|new year)\b/u.test(row + " " + title(e.title));
  });
}

export function matchingStart(main: Event, support: Event) {
  if (main.status !== "approved" || main.timeStatus !== "unknown" || main.timeEvidenceKind !== "not_stated" ||
      (main.time && main.time !== "TBD") || support.status !== "pending" ||
      !programmeFacts(support).onlyOverlap || !sameProgramme(main, support) ||
      !support.time || !clock.test(support.time) || support.timeEvidenceKind !== "start_time_stated" ||
      support.timeStatus !== "confirmed" || !support.timeEvidenceText?.trim() ||
      support.timeSource !== "schedule_entry") return false;
  const a = title(main.title), b = title(support.title);
  const row = title(programmeFacts(support).row);
  if (/\b(?:doors|vrata|ulaz|rezervacij\w*|entry|otvaranje|hall|sala|stage|room|bina)\b/u.test(row)) return false;
  const common = main.artists.some(x => support.artists.some(y => act(x) === act(y) && act(x).length >= 5));
  const encore = /\b(?:repriza|repeat)\b/u;
  const matinee = /\bmatine\w*\b/u;
  if (encore.test(a) !== encore.test(b) || matinee.test(a) !== matinee.test(b)) return false;
  if (matinee.test(a)) return common && /\bnovogodisnj\w*\b/u.test(b) && Number(support.time.slice(0, 2)) < 18;
  if (common) return (encore.test(a) || /\b(?:nova godina|nove godine|new year|docek)\b/u.test(a)) &&
    /\b(?:novogodisnj\w*|nova godina|nove godine|new year|docek)\b/u.test(b) &&
    Number(support.time.slice(0, 2)) >= 18;
  return !main.artists.length && !support.artists.length && a.length >= 4 &&
    !/^(?:live|party|svirka|muzika|koncert|matine|docek|nova godina|event)$/u.test(a) &&
    (b === a || b.endsWith(" " + a)) && row.includes(a);
}
