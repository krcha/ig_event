import assert from "node:assert/strict";
import { preciseReading, preciseReadingMatches } from "../lib/events/precise-conflict.ts";
import { eventEvidenceConflictIsBenign } from "../lib/events/event-evidence-conflict-policy.ts";
import { buildPendingSourceConflictContext, readBoundExtractionSourceConflicts } from "../lib/events/pending-source-conflict-reclassification.ts";
import { namedRoomGroup } from "../lib/domain/reconciliation/named-rooms.ts";
import { resolveEventTimeDisplay } from "../lib/events/event-time.ts";

const base = {
  sourceAccountRole: "venue", singleOccurrenceSource: true, sourcePostedAt: "2026-12-28T08:05:00Z",
  selectedVenue: "Klub Modra", selectedTitle: "Zimsko veče", artists: ["DJ Zelena"],
  sourceCaption: "02.01. Zimsko veče\nDJ Zelena | od 20h do 01h",
  sourcePosterTexts: ["ZIMSKO VEČE", "DJ ZELENA", "02.01. | 21-01H"],
  selectedTime: "20:00-01:00", resolvedDate: "2027-01-02", dateEvidenceVerified: true,
  timeEvidenceVerified: true, venueEvidenceVerified: true, identityEvidenceVerified: true,
};
const disagreement = (field, poster_value, caption_value) => ({ field, poster_value, caption_value, reason: "different" });
const start = disagreement("time", "21-01H", "od 20h do 01h");
assert.deepEqual(preciseReading(base, start), { rule: "omit_disputed_start", date: base.resolvedDate, time: "TBD" });
const repaired = { ...base, preciseRule: "omit_disputed_start", selectedTime: "TBD" };
assert(eventEvidenceConflictIsBenign(start, repaired));
assert(!preciseReadingMatches({ ...repaired, selectedTime: "20:00" }, start));
assert(!preciseReadingMatches({ ...repaired, preciseRule: undefined }, start));
assert.equal(resolveEventTimeDisplay({ time: "TBD", timeStatus: "unknown", timeSource: "unknown" }).source, "unknown");
for (const patch of [
  { artists: ["Someone else"] }, { sourcePostedAt: "2027-01-07T10:05:00Z" },
  { selectedVenue: "" }, { sourceAccountRole: "promoter" }, { singleOccurrenceSource: false },
  { resolvedDate: "2027-01-03" }, { sourcePosterTexts: ["ZIMSKO VEČE", "02.01. | 21-01H"] },
  ...["\nDodatna projekcija", "\nDoors 19h", "\nNovi termin 03.01.", "\nRecap", "\nOtkazano",
    "\nRoom A", "\nOdloženo", "\nDruga sala", "\nUlaz 18:00"].map(extra => ({ sourceCaption: base.sourceCaption + extra })),
]) assert.equal(preciseReading({ ...base, ...patch }, start), undefined, JSON.stringify(patch));

const quiz = { ...base, artists: [], selectedTitle: "MUSIC QUIZ", selectedTime: "17:00",
  sourcePosterTexts: ["MUSIC QUIZ", "Klub Modra", "18h"], sourceCaption: "Datum 02.01. Vreme 17h #MusicQuiz",
  occurrenceSourceText: "Subota 02.01. 18h Klub Modra" };
const single = disagreement("time", "18h", "17h");
assert.equal(preciseReading(quiz, single)?.time, "TBD");
for (const clock of ["11h", "19h", "25h", "18h ili 19h", "18h CET"])
  assert.equal(preciseReading({ ...quiz, sourcePosterTexts: ["MUSIC QUIZ", clock] },
    disagreement("time", clock, "17h"))?.time, clock === "19h" ? "TBD" : undefined);

const overview = "13.12 NEGRONI WEDNESDAY ALL NIGHT LONG!";
const slide = "NEGRONI ALL NIGHT LONG!!! 13 JANUARY";
const dateConflict = disagreement("date", "13.12", "13 JAN");
const caption = "13 JAN - Negroni Wednesday: All Night Long";
const poster_evidence = [{ text: overview, slide_index: 0 }, { text: slide, slide_index: 3 }];
const text_evidence = [{ source: "caption", text: caption }];
const raw = { _carouselContractVersion: "carousel_evidence_v1", schedule_entries: [{ source_text: overview,
  date_evidence: { source: "poster", exact_text: "13.12", resolved_date: "" }, poster_evidence,
  source_slide_indexes: [0, 3], text_evidence, source_conflicts: [dateConflict] }] };
const event = { title: "Negroni Wednesday: All Night Long", sourceCaption: caption, time: "TBD", artists: [],
  date: "2027-01-13", venue: "Klub Modra", sourcePostedAt: base.sourcePostedAt };
const fields = { extractionCarouselContractVersion: raw._carouselContractVersion, sourceAccountRole: "venue",
  carouselSourceRowIndexes: [0], carouselSourceSlideIndexes: [0, 3], carouselSourceText: overview, carouselPosterEvidence: poster_evidence,
  carouselTextEvidence: text_evidence, dateEvidenceSource: "caption", dateEvidenceText: "13 JAN",
  dateEvidenceVerified: true, identityEvidenceVerified: true, venueEvidenceVerified: true, timeEvidenceVerified: true, time: "TBD",
  preciseConflict: { version: 1, rule: "dated_detail_slide", previousDateQuote: "13.12", dateQuote: "13 JAN" } };
const slides = buildPendingSourceConflictContext(event, fields, raw);
assert(preciseReadingMatches(slides, dateConflict));
assert.deepEqual(readBoundExtractionSourceConflicts(event, fields, raw), [dateConflict]);
for (const patch of [{ carouselSourceRowIndexes: [1] }, { dateEvidenceText: "14 JAN" }, { carouselTextEvidence: [] },
  { preciseConflict: undefined }, { carouselPosterEvidence: [{ text: slide }] }])
  assert.equal(readBoundExtractionSourceConflicts(event, { ...fields, ...patch }, raw), null);
for (const patch of [{ twoPosterSlides: false }, { sourceCaption: "14 JAN - Negroni Wednesday: All Night Long" },
  { sourcePosterTexts: [overview] }, { sourcePosterTexts: [overview, "A different party 13 JANUARY"] },
  { sourcePosterTexts: [overview, "NEGRONI ALL NIGHT LONG 13 FEBRUARY"] },
  { resolvedDate: "2027-01-02" }, { sourcePostedAt: "2026-11-05T10:00:00Z" }])
  assert(!preciseReadingMatches({ ...slides, ...patch }, dateConflict));

const posterDate = "Januar 22 & 23";
const days = disagreement("date", posterDate, "22. & 23. Januar");
const festival = { ...base, selectedTitle: "SWIRL", selectedTime: "TBD", artists: [], singleOccurrenceSource: false,
  sourceCaption: "SWIRL FESTIVALU\nKlub Modra\n22. & 23. Januar", rawPosterTitle: "SWIRL",
  sourceScheduleRows: Array(2).fill("Klub Modra - Januar 22 & 23") };
const bill = { ...festival, selectedTitle: "SPIRALA", rawPosterTitle: "SPIRALA",
  sourceCaption: "Novi bend na SPIRALA FESTIVALU\nKlub Modra\n22. & 23. Januar", resolvedDate: "2027-01-22" };
for (const day of [22, 23]) assert.equal(preciseReading({ ...bill,
  resolvedDate: "2027-01-" + day }, days)?.title, "SPIRALA FESTIVAL");
for (const patch of [{ artists: ["Novi bend"] }, { resolvedDate: "2027-01-24" }, { singleOccurrenceSource: true },
  { sourceCaption: "SPIRALA FESTIVALU\nKlub Modra\n22. & 25. Januar" }, { selectedTime: "19:00" },
  { sourceScheduleRows: ["Klub Modra - Januar 22 & 23", "Another venue - Januar 22 & 23"] }])
  assert(!preciseReading({ ...bill, ...patch }, days));

const notice = disagreement("time", "20 časova", "Koncert počinje u 21 čas");
const show = { ...base, sourceAccountRole: "promoter", selectedTitle: "Novi bend", artists: ["Novi bend", "Pevač"],
  sourceCaption: "Novi bend 02. januara 2027. u Klubu Modra. Koncert počinje u 21 čas, a vrata otvaraju se u 20 časova.",
  selectedVenue: "Klubu Modra", sourcePosterTexts: ["НОВИ БЕНД", "КЛУБУ МОДРА", "20 ЧАСОВА"],
  occurrenceSourceText: "НОВИ БЕНД; 02. ЈАНУАР 2027.; 20 ЧАСОВА" };
const read = preciseReading(show, notice);
assert.equal(read?.time, "21:00");
assert.deepEqual(read.artists, ["Novi bend"]);
assert(preciseReadingMatches({ ...show, selectedTime: read.time, artists: read.artists, preciseRule: read.rule }, notice));
for (const patch of [{ sourceCaption: show.sourceCaption.replace("vrata", "biletarnica") },
  { sourceCaption: show.sourceCaption.replace("20 časova", "19 časova") }, { sourceCaption: show.sourceCaption + " Drugi termin u 23h." },
  { sourcePosterTexts: ["НОВИ БЕНД", "КЛУБУ МОДРА", "21 ЧАСОВА"] }])
  assert(!preciseReading({ ...show, ...patch }, notice));

const date = "2027-01-08";
const conflict = disagreement("date", "Petak 08.01. (year inferred as 2027)", "Petak 08.01.2026");
const sameVenue = { ...base, selectedTitle: "Zimsko veče", selectedTime: "23:00", resolvedDate: date,
  sourcePosterTexts: ["Zimsko veče"], occurrenceSourceText: "Zimsko veče PETAK 08.01.",
  sourceCaption: "Klub Modra - Donji klub - Petak 08.01.2026 - 23h\nZimsko veče\nGornji klub: Kameni svet",
  pairedRoomCaption: "Klub Modra, petak 08. Januar – 23 h – 05 h.\nGornji klub: Kameni svet\nDonji klub: Zimsko veče" };
assert.equal(preciseReading(sameVenue, conflict)?.rule, "paired_room");
for (const patch of [{ pairedRoomCaption: "" }, { pairedRoomCaption: sameVenue.pairedRoomCaption.replace("08.", "09.") },
  { sourcePostedAt: "2026-01-05T10:00:00Z" }, { sourceCaption: "Zimsko veče Petak 08.01.2027" },
  { resolvedDate: "2028-01-08" }]) assert(!preciseReading({ ...sameVenue, ...patch }, conflict));
const club = { venue: "Klub Modra", venueId: "x", venueInstagramHandle: "modra", date,
  dateEvidenceIsRelative: false, dateEvidenceResolvedDate: date, timeStatus: "confirmed", sourceConflictFields: [] };
const evidence = sourceGroundingSourceCaption => JSON.stringify({ sourceAccountRole: "venue",
  sourceGroundingInstagramHandle: "modra", dateEvidenceVerified: true, identityEvidenceVerified: true,
  splitEventTotal: 1, sourceGroundingSourceCaption });
const prior = { ...club, _id: "upper", status: "approved", time: "23:00-05:00", publicationState: "publishable",
  title: "Kameni svet", sourceCaption: sameVenue.pairedRoomCaption, normalizedFieldsJson: evidence(sameVenue.pairedRoomCaption) };
const next = { ...club, _id: "lower", status: "pending", time: "23:00", title: "Zimsko veče",
  sourceCaption: sameVenue.sourceCaption, normalizedFieldsJson: evidence(sameVenue.sourceCaption) };
assert.equal(namedRoomGroup(next, prior, [])?.length, 1);
for (const patch of [{ time: "22:00" }, { time: "23:00-03:00" }, { timeStatus: "unknown" },
  { sourceCaption: sameVenue.sourceCaption.replace("Donji klub", "Gornji klub") }, { venueId: "other" }])
  assert.equal(namedRoomGroup({ ...next, ...patch }, prior, []), undefined);

console.log("Precise conflict QA passed for disputed starts, room corroboration, corrected posters, festival days and doors.");

import { cinemaReview, isUpdatedBill, reviewedScreeningDay, ticketReview } from "../lib/events/reviewed-calendar-date.ts";
import { reviewedExclusion, preview as reviewedPreview } from "../convex/internal/reviewedProgramme.ts";

const ticketConflict = { field: "date", poster_value: "14. FEBRUAR", caption_value: "Subota, 14. februar" };
const ticket = { ...base, sourceAccountRole: "promoter", selectedVenue: "Fest", selectedTime: "TBD",
  artists: ["eroSound"], selectedTitle: "eroSound", sourcePostedAt: "2026-12-19T19:25:05.000Z",
  resolvedDate: "2027-02-14", sourceCaption: "📍 Klub Fest, Zemun\n📅 Subota, 14. februar\nu klubu Fest nastupa eroSound\n" +
    ticketReview.ticket + " online", sourceScheduleRows: ["Subota, 14. februar; u klubu Fest nastupa eroSound"] };
assert.equal(preciseReading(ticket, ticketConflict)?.rule, "reviewed_ticket_date");
assert(preciseReadingMatches({ ...ticket, preciseRule: "reviewed_ticket_date", selectedVenue: "Klub Fest" }, ticketConflict));
for (const patch of [{ selectedTime: "21:00" }, { sourceCaption: ticket.sourceCaption.replace("/594", "/595") },
  { selectedVenue: "Festival" }, { resolvedDate: "2028-02-14" }, { sourceAccountRole: "unknown" }, { artists: [] }])
  assert(!preciseReading({ ...ticket, ...patch }, ticketConflict));

const film = { reviewedScreening: cinemaReview, sourceOccurrenceSourceFingerprint: cinemaReview.fingerprint,
  normalizedVenue: cinemaReview.venue, title: cinemaReview.title, normalizedDate: cinemaReview.date, time: "TBD",
  sourceGroundingInstagramHandle: "ambasada_japana_u_srbiji", dateEvidenceText: "21.-24.1.2027." };
const row = { title: cinemaReview.title, time: "", venue: "", source_text: cinemaReview.row };
const rawFilm = { source_url: cinemaReview.post, is_event: true, schedule_entries: [row] };
const filmDay = { resolved_date: cinemaReview.range, exact_text: film.dateEvidenceText, source: "poster", is_relative: false };
assert(reviewedScreeningDay(cinemaReview.date, film, rawFilm, row, filmDay));
for (const patch of [{ reviewedScreening: undefined }, { normalizedVenue: "Other" }, { sourceOccurrenceSourceFingerprint: "unknown" }])
  assert(!reviewedScreeningDay(cinemaReview.date, { ...film, ...patch }, rawFilm, row, filmDay));
assert(!reviewedScreeningDay("2027-01-23", film, rawFilm, row, filmDay));

const branch = { date: "2027-01-02", venue: "Dolly Bell Sava Centar", venueId: "branch", venueInstagramHandle: "dolly.bell.sc",
  time: "TBD", timeStatus: "unknown", sourceCaption: "Milentija Popovića 9, Beograd · Dolly Bell Sava Centru" };
const latest = { ...branch, status: "pending", title: "Dejan Matić", artists: ["Dejan Matić"],
  sourceCaption: branch.sourceCaption + " obeležiće Dejan Matić, Subota, 02. januar", dateEvidenceText: "SATURDAY 02.01.",
  sourcePostedAt: "2026-12-26T13:06:16.000Z", canonicalSourceUrl: "https://www.instagram.com/p/DhaajdzoiEK/" };
const oldBill = { ...branch, status: "approved", title: "El Fuego", artists: ["El Fuego"], dateEvidenceText: "02.01.",
  sourcePostedAt: "2026-11-26T12:00:08.000Z", canonicalSourceUrl: "https://www.instagram.com/p/DgNDg2MJZ3T/" };
assert(isUpdatedBill(latest, oldBill));
for (const patch of [{ venueId: "other" }, { time: "20:00" }, { sourceCaption: "" }, { artists: [] },
  { canonicalSourceUrl: "" }, { date: "2027-01-03" }]) assert(!isUpdatedBill(latest, { ...oldBill, ...patch }));

function exclusion(url, caption, fields, city = "") {
  return { canonicalSourceUrl: url, sourceCaption: caption, time: "TBD", timeStatus: "unknown", artists: [],
    normalizedFieldsJson: JSON.stringify({ ...fields, sourceGroundingSourceCaption: caption }),
    rawExtractionJson: JSON.stringify({ source_url: url, source_caption: caption, source_conflicts: [], city }) };
}
const recap = { ...exclusion("https://www.instagram.com/p/DhlHA8fgSph/",
  "Vespa fest otvorio je DJ. Vidimo se svaki dan naredna 4 dana!",
  { titleUsedFallback: true, sourceGroundingInstagramHandle: "gastrosor.rs", splitEventTotal: 4 }),
  status: "pending", title: "Saturday Night at Gastroшor", venue: "Gastroшor", date: "2027-01-02",
  updatedAt: 1798705917379, dateEvidenceIsRelative: true, dateEvidenceText: "svaki dan naredna 4 dana" };
assert.equal(reviewedExclusion(recap), "recap_template");
const foreign = { ...exclusion("https://www.instagram.com/p/DhSoBujOz-J/", "📍 Les 2 Alpes, Francuska · 12–21. mart 2027.",
  { sourceGroundingInstagramHandle: "diskosor.bg", moderationSignals: ["non_event_outside_calendar_area"] }, "Les 2 Alpes"),
  date: "2027-03-21", title: "CØLD Festival", venue: "program.belgrade" };
assert.equal(reviewedExclusion(foreign), "foreign_festival");
for (const candidate of [recap, foreign]) for (const patch of [{ artists: ["Band"] }, { time: "20:00" },
  { title: "A real event" }, { reviewedBy: "admin" }, { sourceCaption: "" }, { date: "2027-01-04" }])
  assert(!reviewedExclusion({ ...candidate, ...patch }));
assert.equal((await reviewedPreview._handler({ db: { get: () => recap } }, { id: "event", expectedUpdatedAt: 1 })).count, 0);
console.log("Reviewed dates, updated programmes, branch matching and exclusions passed.");
