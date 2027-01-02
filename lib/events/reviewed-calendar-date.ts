import type { EventEvidenceConflictContext as Context, EventEvidenceSourceConflict as Conflict } from "./event-evidence-conflict-policy.ts";

// The ticket date and the club announcement agree on Sunday 14 February,
// but their times differ. This is a single dated correction, never a rule
// allowing the weekday or a geographic hold to be ignored on other posts.
export const ticketReview = {
  post: "https://www.instagram.com/p/DhJEtcpI2_j/",
  fingerprint: "instagram-source-v2:66b1b71ad0f3ab909fde4afcee78320e581a6a943c7c14ee6c45232684ee2fc1",
  ticket: "https://app.bilet.rs/show/594",
  programme: "https://afisha.rs/sr/koncerty/erosound-u-klubu-fest-pesme-erosa-ramacotija-za-dan-zaljubljenih-sr5365",
  venue: "Klub Fest",
  handle: "klubfest",
  date: "2027-02-14",
};

export function reviewedTicketDate(c: Context, conflict: Conflict) {
  if (conflict.field !== "date" || conflict.poster_value !== "14. FEBRUAR" ||
      conflict.caption_value !== "Subota, 14. februar" || c.sourcePostedAt !== "2026-12-19T19:25:05.000Z" ||
      c.resolvedDate !== ticketReview.date || !c.singleOccurrenceSource || c.selectedTitle !== "eroSound" ||
      c.sourceAccountRole !== "promoter" || !["Fest", ticketReview.venue].includes(c.selectedVenue) ||
      c.selectedTime !== "TBD" || c.artists.length !== 1 || c.artists[0] !== c.selectedTitle ||
      !c.timeEvidenceVerified || !c.identityEvidenceVerified || !c.venueEvidenceVerified ||
      c.sourceScheduleRows?.length !== 1 ||
      c.sourceScheduleRows[0] !== "Subota, 14. februar; u klubu Fest nastupa eroSound" ||
      !c.sourceCaption.includes(ticketReview.ticket + " ") || !c.sourceCaption.includes("📍 Klub Fest, Zemun") ||
      !c.sourceCaption.includes("u klubu Fest nastupa eroSound") ||
      !c.sourceCaption.includes("📅 " + conflict.caption_value)) return;
  return { rule: "reviewed_ticket_date" as const, date: ticketReview.date, dateQuote: "14. februar", ticketReview };
}

// The embassy advertised the whole retrospective. The cinema's published
// timetable independently confirms Šogunov samuraj on the final day. Do not
// manufacture screenings by expanding this or any other date range.
export const cinemaReview = {
  post: "https://www.instagram.com/p/Dgc3pEMCLSN/",
  fingerprint: "instagram-source-v2:ff9aa54ca4084def75db7c1e7ff1a34b5da3438ef393ee21dd9df743b89f3b45",
  programme: "https://www.danubeogradu.rs/2026/12/kinoteka-repertoar-za-januar-2027/",
  venue: "Jugoslovenska kinoteka",
  handle: "jugoslovenskakinoteka",
  date: "2027-01-24",
  title: "Revija samurajskih filmova",
  row: "Revija samurajskih filmova održaće se 21.-24.1.2027.",
  range: "2027-01-21/2027-01-24",
};

export function reviewedScreeningDay(day: unknown, fields: Record<string, unknown>, raw: Record<string, unknown>,
  row: Record<string, unknown>, date: Record<string, unknown>) {
  const marker = fields.reviewedScreening as typeof cinemaReview | undefined;
  return day === cinemaReview.date && marker?.programme === cinemaReview.programme &&
    marker.fingerprint === cinemaReview.fingerprint && fields.sourceOccurrenceSourceFingerprint === marker.fingerprint &&
    fields.normalizedVenue === cinemaReview.venue && fields.title === cinemaReview.title && fields.time === "TBD" &&
    fields.normalizedDate === day && fields.sourceGroundingInstagramHandle === "ambasada_japana_u_srbiji" &&
    raw.source_url === cinemaReview.post && raw.is_event === true && Array.isArray(raw.schedule_entries) &&
    raw.schedule_entries.length === 1 && row.source_text === cinemaReview.row && row.title === cinemaReview.title &&
    row.time === "" && row.venue === "" && date.resolved_date === cinemaReview.range && date.source === "poster" &&
    date.is_relative === false && date.exact_text === fields.dateEvidenceText && date.exact_text === "21.-24.1.2027.";
}

// Two older monthly announcements at the same branch listed a different
// artist. Preserve them as sources without creating a second nightly slot.
type Bill = {
  venueId?: string; venueInstagramHandle?: string; venue: string; date: string;
  sourceCaption?: string; canonicalSourceUrl?: string; sourcePostedAt?: string;
  title: string; artists: string[]; time?: string; timeStatus?: string; status: string;
  sourceConflictFields?: string[]; dateEvidenceText?: string;
};
export function isUpdatedBill(newer: Bill, older: Bill) {
  return newer.status === "pending" && older.status === "approved" && !!newer.venueId && newer.venueId === older.venueId &&
    newer.canonicalSourceUrl === "https://www.instagram.com/p/DhaajdzoiEK/" &&
    older.canonicalSourceUrl === "https://www.instagram.com/p/DgNDg2MJZ3T/" &&
    newer.sourcePostedAt === "2026-12-26T13:06:16.000Z" && older.sourcePostedAt === "2026-11-26T12:00:08.000Z" &&
    [newer, older].every(row => row.date === "2027-01-02" && row.venueInstagramHandle === "dolly.bell.sc" &&
      row.time === "TBD" && row.timeStatus === "unknown" && !row.sourceConflictFields?.length &&
      row.artists.length === 1 && row.artists[0] === row.title && row.venue === "Dolly Bell Sava Centar" &&
      row.sourceCaption?.includes("Milentija Popovića 9, Beograd") && row.sourceCaption.includes("Dolly Bell Sava Centru")) &&
    older.title === "El Fuego" && older.dateEvidenceText === "02.01." &&
    newer.title === "Dejan Matić" && newer.dateEvidenceText === "SATURDAY 02.01." &&
    newer.sourceCaption?.includes("obeležiće Dejan Matić") === true && newer.sourceCaption.includes("Subota, 02. januar");
}
