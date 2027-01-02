import "./qa-reviewed-tour-locations.mjs";
import "./qa-programme-context.mjs";
import assert from "node:assert/strict";
import "./qa-precise-conflict.mjs";
import "./qa-schedule-venue-repair.mjs";
import { buildInstagramSourceOccurrenceFingerprint } from "../lib/domain/occurrences/source-fingerprint.ts";
import { namedProgrammeSpace, organisationOnlyVenue, programmeHeadingOnly, CHERI, PROSLOST } from "../lib/domain/venues/programme-space.ts";
import { programmeHeadingCorrection } from "../convex/internal/automaticUniqueVenueEvidence.ts";
import { corroboratedOccurrenceKey } from "../convex/internal/automaticUniqueSourceProof.ts";
import { auditorium, distinctStageProgrammes, namedRoomGroup } from "../lib/domain/reconciliation/named-rooms.ts";
import { programmeAmendment, programmeDates, programmeNotice, retrospectiveOnly } from "../lib/events/programme-notice.ts";
import { terminalSupplement } from "../lib/events/programme-supplement.ts";
import { extractEventTimeEvidenceFromText, resolveEventTimeDisplay } from "../lib/events/event-time.ts";
import {
  namedNightSlot, noticeIdentifies, programmeAnnouncement, programmeStreet, programmeUpdateText, reconcileProgramme, samePerformance, sameStreetProgramme, sourceSpace,
} from "../lib/events/programme-reconciliation.ts";
import { programmeDisplay } from "../convex/eventDomain/programme.ts";
import { combinedProgramme, programmeOrigin, readProgrammeSource, PROGRAMME_ACTOR } from "../convex/eventDomain/programmeSources.ts";
import { loadOccurrenceCandidates } from "../convex/repositories/occurrenceCandidates.ts";
import { processPost, reconcile } from "../convex/internal/programmeSync.ts";
import { matchesPrintedBill } from "../convex/internal/listedProgramme.ts";
import { eventEvidenceConflictIsBenign as benign } from "../lib/events/event-evidence-conflict-policy.ts";

const place = (handle, claim, caption, row = "") => namedProgrammeSpace({ handle, claim, caption, row });
assert.equal(place("cheri_belgrade", "Ložionica", "Saturday - Anani & Rossa\n📍 Ložionica, Belgrade"), CHERI);
assert.equal(place("lozionica", "Ložionica", "20h u Chériju, Ložionica"), CHERI);
assert.equal(place("lozionica", "Ložionica", "Dečje radionice u Ložionici"), undefined);
assert.equal(place("cheri_events_belgrade", "Ložionica", "Chéri Events predstavlja Vini Vici @ Ložionica"), undefined);
assert.equal(place("cheri_belgrade", "Other hall", "Chéri at Ložionica"), undefined);
assert.equal(place("buducnost.belgrade", "Budućnost", "Klub Budućnost – Prošlost stage, Beton hala"), PROSLOST);
assert.equal(place("buducnost.belgrade", "Klub Budućnost", "Клуб Будућност | стејџ Прошлост"), PROSLOST);
assert.equal(place("buducnost.belgrade", "Beton Hala", "Ove nedelje u Prošlosti"), PROSLOST);
assert.equal(place("buducnost.belgrade", "Budućnost", "Main stage: A, Prošlost stage: B"), undefined);
assert.equal(place("buducnost.belgrade", "Budućnost", "Main stage: A, Prošlost stage: B", "Prošlost stage: B"), PROSLOST);
assert.equal(place("buducnost.belgrade", "Budućnost", "Nedeljni program u Klubu Budućnost"), undefined);
assert.equal(place("promoter", "Novosadski Sajam", "📍 Novosadski Sajam / Hala 2"), "Novosadski sajam – Hala 2");
assert.equal(place("promoter", "Novosadski sajam", "Hala 2 Novosadskog sajma i Master hala"), undefined);
assert.equal(place("promoter", "Novosadski sajam", "Novosadski sajam / Hala 2 i 3"), undefined);
assert.equal(place("promoter", "Druga lokacija", "Novosadski sajam / Hala 2"), undefined);
assert.equal(place("promoter", "", "Novosadski sajam, Hala 20"), undefined);
assert.equal(place("promoter", "Novosadski sajam", "Novi Sad, Hala 2"), undefined);
assert.equal(organisationOnlyVenue("tickets.rs", "кућа", "u organizaciji producentske kuće Long Play."), true);
assert.equal(organisationOnlyVenue("tickets.rs", "кућа", "Producentska kuća Long Play. 📍 Kuća Record Store"), false);
assert.equal(organisationOnlyVenue("kuca_record_store", "Kuća", "U organizaciji izdavačke kuće XY"), false);

function example(id, day, time, price, options = {}) {
  const row = "02.01.2027 Texas Flood " + (time ?? "") + " " + (price ?? "");
  const url = "https://www.instagram.com/p/" + id + "/";
  const fields = {
    sourceGroundingInstagramHandle: "club", rowSourceText: row, sourceAccountRole: "venue",
    sourceOccurrenceKey: id, sourceOccurrenceSourceFingerprint: buildInstagramSourceOccurrenceFingerprint({ caption: row }),
    sourceGroundingSourceCaption: row, splitEventTotal: 1, titleUsedFallback: false,
    sourceGroundingTitleVerified: true, dateEvidenceVerified: true, timeEvidenceVerified: true,
    identityEvidenceVerified: true, extractionContractVersion: "event_evidence_v2",
  };
  return {
    _id: id, _creationTime: 200 - day, updatedAt: 300 - day, date: "2027-01-02",
    venue: "Club", venueId: "venue", venueInstagramHandle: "club", title: "Texas Flood",
    artists: ["Texas Flood"], eventType: "live music", sourceOccurrenceKey: id, status: "approved",
    dateEvidenceIsRelative: false, dateEvidenceText: "02.01.2027", dateEvidenceResolvedDate: "2027-01-02",
    sourcePostedAt: new Date(Date.UTC(2026, 11, day, 12)).toISOString(), sourceCaption: row,
    instagramPostId: id, instagramPostUrl: url, canonicalSourceUrl: url,
    time: time ?? "TBD", timeStatus: time ? "confirmed" : "unknown", timeSource: "schedule_entry",
    timeEvidenceText: time, timeEvidenceKind: time ? "start_time_stated" : "not_stated",
    ticketPrice: price, normalizedFieldsJson: JSON.stringify(fields), rawExtractionJson: JSON.stringify({
      is_event: true, price, field_confirmation: { price: { evidence_snippets: price ? [{ source: "caption", text: price }] : [] } },
    }), ...options,
  };
}

const a = example("firstShow", 10, "21:00", "900 RSD");
const b = example("newerShow", 13, "22:00", "1200 RSD");
const c = example("finalPost", 15, undefined, "1500 RSD");
{
  function night(single, edits = {}) {
    const title = single ? "GRADSKI" : "Saturday Night at Club";
    const sourceCaption = (single ? "Subota 02.01.2027. rezervisana je za GRADSKI! U 23h." : "Nedeljni program.") +
      " Rezervacije: " + (edits.phone ?? "060 000 00 00");
    const time = single ? "23:00" : "";
    const entry = { title: single ? title : "", artists: single ? [title] : [], venue: "Club", time,
      date: a.date, date_evidence: { resolved_date: a.date }, source_text: single ? "GRADSKI · 02.01. 23h" : "Saturday 02.01.",
      ...edits.row };
    const schedule_entries = single ? [entry] : [entry, { ...entry, date: "2027-01-01",
      date_evidence: { resolved_date: "2027-01-01" }, ...edits.second }];
    const row = example(single ? "bill" : "weekly", single ? 20 : 10, time || undefined, undefined, {
      title, sourceCaption, eventType: "nightlife", artists: entry.artists,
    });
    return { ...row, rawExtractionJson: JSON.stringify({ ...JSON.parse(row.rawExtractionJson), schedule_entries,
        source_url: row.canonicalSourceUrl, source_caption: sourceCaption }),
      normalizedFieldsJson: JSON.stringify({ ...JSON.parse(row.normalizedFieldsJson), venueEvidenceVerified: true,
        sourceGroundingSourceCaption: sourceCaption, titleUsedFallback: !single, rowSourceText: entry.source_text,
        splitEventIndex: 1, splitEventTotal: schedule_entries.length }), ...edits.event };
  }
  const placeholder = night(false), dedicated = night(true);
  assert(namedNightSlot(placeholder, dedicated));
  const result = reconcileProgramme(placeholder, [dedicated]);
  assert.equal(result._id, placeholder._id);
  assert.equal(result.title, dedicated.title);
  assert.equal(result.time, dedicated.time);
  assert.deepEqual(result.artists, dedicated.artists);
  assert(noticeIdentifies(result, "Žurka GRADSKI 02.01.2027. je otkazana."));
  for (const change of [
    { phone: "060 000 00 01" }, { row: { title: "Different bill" } }, { row: { time: "19:00" } },
    { row: { source_text: "02.01. Matine" } }, { row: { source_text: "02.01. Mala bina" } },
    { second: { date: a.date, date_evidence: { resolved_date: a.date } } },
    { event: { artists: ["Another artist"] } }, { event: { venueId: "other" } },
  ]) assert(!namedNightSlot(night(false, change), dedicated));
  assert(!namedNightSlot(placeholder, night(true, { event: { timeStatus: "inferred" } })));
}
const concertName = "Божићни концерт хора";
const museumName = "Етнографски музеј у Београду";
const institutionCaption = concertName + " 02.01.2027 у Етнографском музеју у Београду. На програму су дела Мокрањца. Програм ће употпунити и гости.";
assert.equal(programmeHeadingOnly("Program", institutionCaption), true);
assert.equal(programmeHeadingOnly("Program", "Na programu je koncert u klubu Program."), false);
assert.equal(programmeHeadingOnly("Program", "Na programu su gosti. Lokacija @program.belgrade"), false);
assert.equal(programmeHeadingOnly("Program", "Večeras u Programu"), false);
assert.equal(programmeHeadingOnly("Other club", "Na programu je koncert"), false);
const misbound = { ...a, status: "pending", title: concertName, sourceCaption: institutionCaption,
  venue: "program.belgrade", venueInstagramHandle: "program.belgrade",
  rawExtractionJson: JSON.stringify({ is_event: true, source_caption: institutionCaption, source_url: a.canonicalSourceUrl,
    date: a.date, venue: museumName, source_conflicts: [],
    schedule_entries: [{ venue: museumName, title: concertName, date: a.date, source_text: concertName }] }) };
const institutionFields = { ...JSON.parse(a.normalizedFieldsJson), rawVenue: museumName, venueEvidenceVerified: false,
  sourceGroundingSourceCaption: institutionCaption, rowSourceText: concertName };
assert.equal(programmeHeadingCorrection(misbound, institutionFields), museumName);
for (const patch of [{ status: "approved" }, { date: "2027-01-03" }, { venueInstagramHandle: "other" },
  { venueId: undefined }, { sourceCaption: institutionCaption + " @program.belgrade" }, { sourceConflictFields: ["date"] }])
  assert.equal(programmeHeadingCorrection({ ...misbound, ...patch }, institutionFields), undefined);
for (const patch of [{ sourceAccountRole: "promoter" }, { splitEventTotal: 2 }, { venueEvidenceVerified: true },
  { sourceGroundingTitleVerified: false }, { rawVenue: "Club" }, { dateEvidenceVerified: false }])
  assert.equal(programmeHeadingCorrection(misbound, { ...institutionFields, ...patch }), undefined);
for (const value of ["20:00 — 03/01", "20:00 – 03.01.2027", "НАЧАЛО В 20:00 — 03/01"]) {
  assert.deepEqual(extractEventTimeEvidenceFromText(value), { evidence: "20:00", time: "20:00" });
}
for (const value of ["20:00 — 03", "20:00 — 03h", "20:00 — 03:00"]) {
  assert.equal(extractEventTimeEvidenceFromText(value)?.time, "20:00-03:00");
}
const truncated = { ...b, time: "20:00", timeEvidenceText: "20:00 — 03", date: "2027-01-03",
  normalizedFieldsJson: JSON.stringify({ ...JSON.parse(b.normalizedFieldsJson), rowSourceText: "НАЧАЛО В 20:00 — 03/01" }) };
assert.equal(resolveEventTimeDisplay(reconcileProgramme({ ...a, date: truncated.date }, [truncated])).label, "20:00");
function credited(event, caption, handle, fields = {}) {
  return { ...event, sourceCaption: caption, normalizedFieldsJson: JSON.stringify({
    ...JSON.parse(event.normalizedFieldsJson), sourceGroundingInstagramHandle: handle, sourceGroundingSourceCaption: caption,
    venueEvidenceVerified: true, city: "Belgrade", ...fields,
  }) };
}
const captionPair = "Pozivamo vas na još jedno druženje 02.01.2027. u 22h sa nama i našim gostima @firstdj i @seconddj u @club.";
const confirmedNames = credited({ ...b, artists: ["@firstdj", "@seconddj"] }, captionPair, "nightlife");
const uncertainNames = credited({ ...a, artists: ["DJ Uno", "@firstdj", "@seconddj"], sourceConflictFields: ["artists"],
  status: "pending", time: "22:00", ticketPrice: b.ticketPrice, sourcePostedAt: "2026-12-13T11:59:55Z" }, captionPair, "nightlife");
assert.equal(samePerformance(confirmedNames, uncertainNames), true);
assert.deepEqual(reconcileProgramme(confirmedNames, [uncertainNames]).artists, confirmedNames.artists);
for (const change of [{ time: "20:00" }, { ticketPrice: "2000 RSD" }, { sourceCaption: captionPair + " VIP" },
  { artists: ["DJ Uno"] }, { sourcePostedAt: a.sourcePostedAt }, { sourceConflictFields: ["artists", "time"] }]) {
  assert.equal(samePerformance(confirmedNames, { ...uncertainNames, ...change }), false);
}
const organizer = credited({ ...b, publicationState: "publishable", title: "Winter Beat Festival", venueLocation: "Savski nasip, Novi Beograd" },
  "Winter Beat Festival 02.01.2027.", "festival.rs", { sourceAccountRole: "promoter" });
const addressPost = credited({ ...example("reminder", 12, "22:00"), status: "pending", venue: "Savski nasip", venueId: undefined,
  artists: [], title: "Party" }, "#WinterBeatFestival 02.01. Start 22h", "festival.rs", {
    sourceAccountRole: "promoter", rawVenue: "Savski nasip", rowSourceText: "02.01. Savski nasip 22h", titleUsedFallback: true,
  });
assert.equal(programmeStreet(addressPost), "savski nasip");
assert.equal(sameStreetProgramme(organizer, addressPost, []), true);
for (const change of [{ venue: "Other" }, { time: "20:00" }, { date: "2027-01-03" }, { artists: ["Other Artist"] },
  { status: "approved" }, { sourceCaption: "Afterparty" }, { ticketPrice: "2 RSD" }, { venueId: "different" }])
  assert.equal(sameStreetProgramme(organizer, { ...addressPost, ...change }, []), false);
const ticketSeller = credited({ ...addressPost, title: "Texas Flood", artists: ["Texas Flood"] },
  "@festival.rs presents Texas Flood at Savski nasip", "tickets", {
    sourceAccountRole: "unknown", rowSourceText: "Texas Flood, Savski nasip, 22h", titleUsedFallback: false,
  });
assert.equal(sameStreetProgramme(organizer, ticketSeller, []), true);
assert.equal(sameStreetProgramme({ ...organizer, artists: [] }, ticketSeller, []), false);
assert.equal(sameStreetProgramme({ ...organizer, venueLocation: "Savski nasip 42" }, ticketSeller, []), false);
assert.equal(sameStreetProgramme(organizer, credited(ticketSeller, "@festival.rs.other presents Texas Flood", "tickets"), []), false);
const provisional = { ...b, timeStatus: "inferred", reviewedBy: "service:reviewed-source-start" };
assert.equal(reconcileProgramme(provisional, [a]).time, "22:00");
assert.equal(reconcileProgramme(provisional, [example("revision", 14, "22:30", undefined)]).time, "22:30");

const wide = {
  sourceAccountRole: "venue", sourceWideScheduleConflicts: true, singleOccurrenceSource: false,
  timeEvidenceVerified: true, dateEvidenceVerified: true, venueEvidenceVerified: true, identityEvidenceVerified: true,
  sourcePostedAt: "2026-12-26T11:57:45Z", resolvedDate: "2027-01-02", selectedTitle: "Repriza reprize",
  sourceCaption: "Večeras DJ Neutron od 21h!", selectedTime: "20:00", artists: [],
  occurrenceSourceText: "JAN 02 Repriza reprize 20H",
  sourceScheduleRows: ["DEC 26 DJ Neutron DJ SET 20H", "JAN 02 Repriza reprize 20H", "MONDAY 29. DEC | DJ LAST MONDAY"],
};
const oldDate = { field: "date", poster_value: "MONDAY 29. DEC", caption_value: "", reason: "Weekday mismatch" };
const tonight = { field: "time", poster_value: "20H", caption_value: "od 21h", reason: "Two starts" };
assert.equal(benign(tonight, wide), true);
assert.equal(benign(oldDate, wide), true);
for (const change of [{ sourceScheduleRows: [wide.occurrenceSourceText] }, { sourceWideScheduleConflicts: false },
  { sourceAccountRole: "unknown" }, { dateEvidenceVerified: false }, { singleOccurrenceSource: true }]) {
  assert.equal(benign(tonight, { ...wide, ...change }), false);
  assert.equal(benign(oldDate, { ...wide, ...change }), false);
}
assert.equal(benign({ ...oldDate, caption_value: "JAN 02" }, wide), false);
assert.equal(benign(tonight, { ...wide, sourcePostedAt: "2027-01-01T23:15:00Z" }), false);
assert.equal(benign(tonight, { ...wide, sourceCaption: "Za Reprizu od 21h" }), false);
assert.equal(benign(tonight, { ...wide, sourceCaption: "Večeras od 21h, 02.01. opet!" }), false);
const music = { ...wide, sourceWideScheduleConflicts: false, singleOccurrenceSource: true, artists: ["Artist One", "Artist Two"],
  selectedTitle: "FUNK & DISCO NIGHT", sourceCaption: "FUNK & DISCO NIGHT uz Artist One i Artist Two" };
const flipped = { field: "title", poster_value: "Disco & Funk night", caption_value: music.selectedTitle, reason: "Title order" };
assert.equal(benign(flipped, music), true);
assert.equal(benign(flipped, { ...music, singleOccurrenceSource: false }), false);
assert.equal(benign({ ...flipped, poster_value: "Rock & Funk Night" }, music), false);
assert.equal(benign(flipped, { ...music, artists: [] }), false);
const sevdah = { ...music, selectedTitle: "Pobednički Sevdah", occurrenceSourceText: "SEVDAH POBEDE",
  sourceCaption: "Artist One i Artist Two vas pozivaju na Pobednički Sevdah" };
const variant = { ...flipped, poster_value: "SEVDAH POBEDE", caption_value: sevdah.selectedTitle };
assert.equal(benign(variant, sevdah), true);
assert.equal(benign(variant, { ...sevdah, artists: ["Artist One", "Unrelated"] }), false);
assert.equal(benign({ ...variant, poster_value: "SEVDAH ZIME" }, sevdah), false);

const bilingual = (item, owner, artist) => {
  const title = owner ? artist : "Novogodišnji gala koncert";
  const row = "02.01.2027. " + title + " " + artist + " 21:00";
  return { ...item, title, sourceCaption: row, time: "21:00", artists: owner ? [artist] : [artist, "Marija Jelić"],
    normalizedFieldsJson: JSON.stringify({ ...JSON.parse(item.normalizedFieldsJson), rowSourceText: row,
      sourceGroundingSourceCaption: row, sourceGroundingInstagramHandle: owner ? "club" : "tickets",
      sourceAccountRole: owner ? "venue" : "promoter" }) };
};
const promoter = bilingual(a, false, "Plasido Domingo");
const house = bilingual(b, true, "Plácido Domingo");
assert.equal(samePerformance(promoter, house), true);
assert.equal(samePerformance(promoter, { ...house, time: "23:00" }), false);
assert.equal(samePerformance(promoter, bilingual(b, true, "Plácido Dominguez")), false);
assert.equal(samePerformance(promoter, bilingual(b, true, "Placido Domingo")), false);
assert.deepEqual(reconcileProgramme(promoter, [house]).artists, promoter.artists);
const reminder = (input, title, text) => ({
  ...input, artists: [], eventType: "nightlife", time: "21:00", title: title || "Saturday Night at Club",
  sourceCaption: text, normalizedFieldsJson: JSON.stringify({ ...JSON.parse(input.normalizedFieldsJson),
    sourceGroundingSourceCaption: text, titleUsedFallback: !title, splitEventTotal: 2 }),
  rawExtractionJson: JSON.stringify({ is_event: true, schedule_entries: ["01", "02"].map(d =>
    ({ time: "21:00", title, artists: [], date_evidence: { resolved_date: "2027-01-" + d } })) }),
});
const schedule = "PETAK 01.01. / SUBOTA 02.01. | 21H";
assert.equal(samePerformance(reminder(a, "Tri dana slavlja", schedule), reminder(b, "", schedule)), true);
assert.equal(samePerformance(reminder(a, "Tri dana slavlja", schedule), reminder(b, "", "SUBOTA 02.01. | 21H")), false);
assert.equal(samePerformance(reminder(a, "Tri dana slavlja", schedule), reminder(b, "Druga žurka", schedule)), false);
assert.equal(samePerformance(a, b), true);
assert.equal(samePerformance(a, c), true);
for (const order of [[b, c], [c, b]]) {
  const merged = reconcileProgramme(a, order);
  assert.equal(merged.time, "22:00");
  assert.equal(merged.ticketPrice, "1500 RSD");
  assert.equal(merged._id, a._id);
  assert.equal(merged.normalizedFieldsJson, a.normalizedFieldsJson);
}
assert.equal(reconcileProgramme(b, [a]).time, "22:00");
assert.equal(reconcileProgramme(b, [a]).ticketPrice, "1200 RSD");
assert.equal(reconcileProgramme(a, [{ ...b, timeEvidenceKind: "doors_open_only" }]).time, a.time);
assert.equal(reconcileProgramme(a, [{ ...b, ticketPrice: "5000 RSD" }]).ticketPrice, a.ticketPrice);
assert.equal(reconcileProgramme(a, [{ ...b, timeEvidenceText: "Radimo od 15h" }]).time, a.time);
assert.equal(reconcileProgramme(a, [{ ...b, timeEvidenceText: "Doors 22:00" }]).time, a.time);
for (const delta of [{ venueId: "second" }, { date: "2027-01-04" }, { sourcePostedAt: undefined },
  { instagramPostId: a.instagramPostId }, { canonicalSourceUrl: a.canonicalSourceUrl },
  { sourcePostedAt: a.sourcePostedAt }, { artists: ["Other act"] }, { rawExtractionJson: '{"is_event":false}' },
  { sourceCaption: "Hvala svima koji su bili sinoć" }, { sourceCaption: "Otkazano" },
  { sourceCaption: "Koncert je otkazan" }, { sourceCaption: "Dodatni termin" },
  { sourceCaption: "Druga projekcija filma" }, { dateEvidenceText: "03.01.2027" },
  { sourceConflictFields: ["venue"] }, { timeEvidenceKind: "doors_open_only" }]) {
  assert.equal(samePerformance(a, { ...b, ...delta }), false, JSON.stringify(delta));
}
assert.equal(samePerformance({ ...a, sourceCaption: "Gornji klub" }, { ...b, sourceCaption: "Donji klub" }), false);
assert.equal(samePerformance({ ...a, eventType: "arts & culture" }, { ...b, eventType: "arts & culture" }), false);
assert.equal(samePerformance({ ...a, eventType: "arts & culture" }, { ...b, eventType: "arts & culture", sourceCaption: "Promena satnice" }), true);
assert.equal(programmeAnnouncement({ ...a, rawExtractionJson: "broken" }), false);
const singer = (item, name, sourceCaption) => ({ ...item, artists: [name], title: name, sourceCaption,
  normalizedFieldsJson: JSON.stringify({ ...JSON.parse(item.normalizedFieldsJson), rowSourceText: name + " LIVE" }) });
const namedSinger = singer(a, "Đani", "Nastup Đanija u klubu");
const posterSinger = singer({ ...b, time: a.time }, "DANI", "Đani u klubu");
assert.equal(samePerformance(namedSinger, posterSinger), true);
assert.deepEqual(reconcileProgramme(namedSinger, [posterSinger]).artists, ["Đani"]);
assert.equal(samePerformance(namedSinger, { ...posterSinger, sourceCaption: "Dani umetnosti" }), false);
assert.equal(samePerformance(namedSinger, { ...posterSinger, time: "23:00" }), false);
assert.equal(samePerformance(namedSinger, singer({ ...b, time: a.time }, "DJ DANI", "Dani")), false);

const notice = "Koncert Texas Flood 02.01.2027. je otkazan.";
assert.equal(noticeIdentifies(a, notice), true);
assert.equal(noticeIdentifies(a, notice.replace("02.01", "03.01")), false);
assert.equal(noticeIdentifies(a, notice.replace("Texas Flood", "Other show")), false);
assert.equal(noticeIdentifies(a, notice + " Drugi koncert 05.01.2027."), false);
assert.equal(programmeNotice("Концерт Texas Flood 2. јануара је одложен"), "reviewed_venue_postponement");
assert.equal(programmeNotice("Jazz Night 21.10.2026 at 19:00 ОТКАЗАНО"), "reviewed_venue_cancellation");
assert.equal(programmeNotice("Jazz Night 21.10.2026 at 19:00 POSTPONED"), "reviewed_venue_postponement");
for (const caption of [
  "Koncert Texas Flood nije otkazan.", "Rezervacija za koncert je otkazana.",
  "Otkazana je prodaja za koncert", "Otkazano je gostovanje, koncert je potvrđen",
  "Koncert rasprodat", "Da li je koncert otkazan?", "The event is not cancelled",
  "Koncert je odložen, novi datum 02.01.", "Slušajte nas odloženo na platformi",
  "Koncert je otkazan prošle godine", "Ako se koncert otkaže",
  "Ako padne kiša koncert Texas Flood 02.01. biće otkazan.", "The concert might be cancelled",
]) assert.equal(programmeNotice(caption), undefined, caption);
assert.equal(retrospectiveOnly("Hvala što ste bili sa nama. Texas Flood 02.01. #recap"), true);
assert.equal(retrospectiveOnly("Recap 02.01. Vidimo se sledeće subote 09.01."), false);
assert.deepEqual([...programmeDates("02.01.2027 / 22:00, 1.500 RSD", 2026)], ["2027-01-02"]);
assert.deepEqual([...programmeDates("3 января, воскресенье", 2027)], ["2027-01-03"]);
assert.deepEqual([...programmeDates("14. i 15. januara 2027. godine", 2026)], ["2027-01-14", "2027-01-15"]);
for (const dates of ["11, 13. и 15. јануар 2027", "11. • 13. • 15. ЈАНУАР 2027.", "11, 13, and 15 January 2027"]) {
  assert.deepEqual([...programmeDates(dates, 2026)], ["2027-01-11", "2027-01-13", "2027-01-15"]);
}
assert.deepEqual([...programmeDates("Satnica 18:30, 2. januar 2027", 2026)], ["2027-01-02"]);
assert.deepEqual([...programmeDates("29.02.2027", 2026)], []);
assert.deepEqual([...programmeDates("Texas Flood 02.01. Novi početak 23h.", 2027)], ["2027-01-02"]);
assert.deepEqual([...programmeDates("2. januara 20:00", 2027)], ["2027-01-02"]);
assert.deepEqual([...programmeDates("Nov 9th, 2027", 2026)], ["2027-11-09"]);
assert.deepEqual([...programmeDates("2 majice, 3 martini koktela i 4 novosti", 2027)], []);
assert.equal(noticeIdentifies(a, "Koncert Texas Flood 2 i 3 januara otkazan"), false);
const bothDates = "Koncerti 2 i 3 januara. Texas Flood";
const multi = { ...a, dateEvidenceText: "2 i 3 januara", sourceCaption: bothDates, dateEvidenceSource: "caption",
  normalizedFieldsJson: JSON.stringify({ ...JSON.parse(a.normalizedFieldsJson), rowSourceText: bothDates, dateEvidenceVerified: false, splitEventTotal: 2 }),
  rawExtractionJson: JSON.stringify({ is_event: true, schedule_entries: [a.date, "2027-01-03"].map(day =>
    ({ date_evidence: { resolved_date: day }, source_text: bothDates })) }) };
assert.equal(programmeAnnouncement(multi), true);
assert.equal(programmeAnnouncement({ ...multi, rawExtractionJson: a.rawExtractionJson }), false);
const listRow = "2. • 3. • 5. JANUAR 2027.";
const listCaption = "Texas Flood\n2, 3. i 5. januar 2027.";
const listEntries = ["02","03","05"].map(d => ({
  date: d + ".01.2027", title: a.title, time: a.time, venue: a.venue, source_text: listRow, artists: a.artists,
  date_evidence: { source: "poster", exact_text: listRow, resolved_date: "2027-01-" + d, is_relative: false },
}));
function listed(day, resolved, rows = listEntries, sourceCaption = listCaption, owner = "venue") {
  return { ...a, date: day, sourceCaption, dateEvidenceResolvedDate: resolved, dateEvidenceText: listRow,
    dateEvidenceSource: "poster", normalizedFieldsJson: JSON.stringify({ ...JSON.parse(a.normalizedFieldsJson),
      title: a.title, sourceGroundingSourceCaption: sourceCaption, rowSourceText: listRow, sourceAccountRole: owner,
      dateEvidenceVerified: false, normalizedDate: day, splitEventTotal: 2 }),
    rawExtractionJson: JSON.stringify({ is_event: true, schedule_entries: rows }) };
}
assert.equal(programmeAnnouncement(listed(a.date, a.date)), true);
const displaced = listed("2027-01-05", a.date);
assert.equal(programmeAnnouncement(displaced), true);
const replay = { expectedOccurrences: listEntries.map(row => ({
  date: row.date_evidence.resolved_date, title: a.title, artists: a.artists, time: a.time, venue: a.venue,
})) };
assert.equal(matchesPrintedBill(displaced, replay), true);
assert.equal(matchesPrintedBill({ ...displaced, sourceCaption: "Texas Flood od 2. do 5. januara 2027." }, replay), false);
assert.equal(matchesPrintedBill({ ...displaced, sourceCaption: "Otkazani koncerti " + listCaption }, replay), false);
assert.equal(matchesPrintedBill({ ...displaced, sourceCaption: "Recap " + listCaption }, replay), false);
for (const bad of [{ date: "2027-01-04" }, { date: "2027-01-03" }, { time: "23:00" }, { title: "Other" },
  { venue: "Another" }, { artists: ["Another"] }]) {
  assert.equal(matchesPrintedBill(displaced, { expectedOccurrences:
    replay.expectedOccurrences.map((row, i) => i ? row : { ...row, ...bad }) }), false);
}
for (const event of [
  listed("2027-01-04", a.date), listed("2027-01-05", "2027-01-01"),
  listed("2027-01-05", a.date, listEntries.slice(1)), listed("2027-01-05", a.date, listEntries, "Texas Flood 5. januar"),
  listed("2027-01-05", a.date, listEntries, listCaption, "promoter"),
  ...[{ title: "Other" }, { venue: "Outside" }, { artists: ["Other"] }, { time: "23:00" }].map(patch =>
    listed("2027-01-05", a.date, [{ ...listEntries[0], ...patch }, ...listEntries.slice(1)])),
]) assert.equal(programmeAnnouncement(event), false);
const venueClaim = (caption, venue = "Zappa Barka") => ({
  ...a, venue: "", venueId: undefined, sourceCaption: caption, normalizedFieldsJson: JSON.stringify({
    ...JSON.parse(a.normalizedFieldsJson), sourceAccountRole: "promoter", sourceGroundingSourceCaption: caption,
  }), rawExtractionJson: JSON.stringify({ is_event: true, schedule_entries: [{ title: a.title, venue,
    date_evidence: { resolved_date: a.date } }] }),
});
assert.equal(sourceSpace(venueClaim("Koncert Texas Flood na Zappa Barci")), "NOVA ZAPPA BARKA");
assert.equal(sourceSpace(venueClaim("Koncert Texas Flood u Zappa Bazi")), undefined);
assert.equal(sourceSpace(venueClaim("Koncert Texas Flood na Zappa Barci", "Drugi klub")), undefined);
assert.equal(sourceSpace(venueClaim("Texas Flood na Zappa Barci, nova lokacija")), undefined);
assert.equal(sourceSpace(venueClaim("Texas Flood na Savskom nasipu")), undefined);
assert.equal(sourceSpace(venueClaim("Texas Flood u nekadašnjem beogradskom brodogradilištu")), "Beogradsko brodogradilište");

function festivalPost(base, handle, artists, text, title = artists.join(", ")) {
  const sourceCaption = text + "\n📍 Novosadski Sajam, Hala 2\n02.01.2027.";
  return { ...base, venue: "Novosadski sajam – Hala 2", sourceCaption, title, artists,
    eventType: "nightlife", time: "TBD", timeStatus: "unknown",
    normalizedFieldsJson: JSON.stringify({ ...JSON.parse(base.normalizedFieldsJson), rowSourceText: sourceCaption,
      sourceGroundingSourceCaption: sourceCaption, sourceGroundingInstagramHandle: handle, sourceAccountRole: "promoter",
      sourceGroundingArtistsVerified: true }) };
}
const bill = festivalPost(a, "producer", ["Undercover Babas","Braincell","Mandala","Marina"],
  "Undercover Babas | Braincell | Mandala | Marina", "Primal Instinct");
const lineup = festivalPost(b, "team", ["Marina"], "Na lineup-u je DJ Marina!");
assert.equal(samePerformance(bill, lineup), true);
assert.equal(samePerformance(bill, festivalPost(b, "team", ["Marina"], "Marina u gostima")), false);
assert.equal(samePerformance(bill, { ...lineup, date: "2027-01-03" }), false);
assert.equal(samePerformance(bill, { ...lineup, title: "Afterparty Marina" }), false);
assert.equal(samePerformance(bill, { ...lineup, time: "19:00", timeStatus: "confirmed" }), false);
const trio = ["@undercoverbabas","@braincell.music","@mandala_nano"];
assert.equal(samePerformance(bill, festivalPost(b, "team", trio, trio.join(" "))), true);
assert.equal(samePerformance(bill, festivalPost(b, "team", ["@undercoverbabas","@braincell.music","@unlisted"],
  "@undercoverbabas @braincell.music @unlisted")), false);
const correction = "Texas Flood, 02.01.2027. Novi početak: 23h. Nova cena karte: 1.800 RSD";
const edit = programmeAmendment(correction, Date.parse("2026-12-16T00:00:00Z"));
assert.equal(noticeIdentifies(a, correction), true);
assert.equal(edit.start, "23:00");
assert.equal(edit.price, "1800 RSD");
const cyrillic = "Texas Flood, 2. јануара. Нови почетак је у 22:15 ч. Нова цена карте 2.000 РСД";
assert.deepEqual(programmeAmendment(cyrillic, 123), {
  start: "22:15", quote: "Нови почетак је у 22:15 ч", price: "2000 RSD", postedAt: 123,
});
assert.equal(noticeIdentifies(a, cyrillic), true);
assert.deepEqual(programmeAmendment("Početak je pomeren na 23h, cena ulaznice je sada 1.500 din", 1),
  { start: "23:00", quote: "Početak je pomeren na 23h", price: "1500 RSD", postedAt: 1 });
assert.equal(reconcileProgramme(a, [b, c], [edit]).ticketPrice, "1800 RSD");
assert.equal(reconcileProgramme(a, [b, c], [{ ...edit, postedAt: 1 }]).ticketPrice, "1500 RSD");
for (const text of ["Nova satnica: 32:76", "Nova cena karte: 1500 RSD / 2600 RSD", "Novi početak: 21h ili novi početak 23h",
  "Početak je pomeren za 2h", "Novi početak 2h ranije", "Novi početak 21h ili 22h", "Novi početak 21h, drugi od 23h",
  "Otvaranje vrata, novi početak 20h", "VIP nova cena karte: 8000 RSD", "Nova cena ulaznice: 0 RSD",
  "Nova cena karte: 900 RSD, rasprodato"]) assert.equal(programmeAmendment(text, 123), undefined, text);

const rooms = "Gornji klub: LOVE CATZ\nDonji klub: Emo Nite by OGI";
const upstairs = { ...a, publicationState: "publishable", title: "LOVE CATZ", sourceCaption: rooms,
  normalizedFieldsJson: JSON.stringify({ ...JSON.parse(a.normalizedFieldsJson), sourceGroundingSourceCaption: rooms }) };
const downstairs = { ...b, status: "pending", title: "The Emo Nite", sourceCaption: "Donji klub\nThe EMO Nite", time: a.time };
assert.equal(namedRoomGroup(downstairs, upstairs, [])?.length, 1);
assert.equal(namedRoomGroup({ ...downstairs, time: "20:00" }, upstairs, []), undefined);
assert.equal(namedRoomGroup(downstairs, { ...upstairs, sourceCaption: "Donji klub" }, []), undefined);
assert.equal(namedRoomGroup(downstairs, upstairs, [{ ...b, title: "Other", status: "pending" }]), undefined);

function play(input, title, heading, role = "venue", row = "02 " + title) {
  return { ...input, title, artists: [], eventType: "arts & culture", sourceCaption: heading,
    publicationState: "publishable", normalizedFieldsJson: JSON.stringify({ ...JSON.parse(input.normalizedFieldsJson),
      sourceGroundingSourceCaption: heading, rowSourceText: row, sourceAccountRole: role, title, normalizedDate: input.date }) };
}
const premiere = play(a, "Kralj Lir", "РЕПЕРТОАР – ВЕЛИКА СЦЕНА");
const comedy = play(b, "Gospođa ministarka", "Repertoar – Scena „Raša Plaović“");
assert.equal(auditorium(premiere), "large");
assert.equal(auditorium(comedy), "small");
assert.equal(distinctStageProgrammes({ ...comedy, status: "pending" }, premiere), true);
assert.equal(distinctStageProgrammes(play(b, "Kralj Lir", "Mala scena"), premiere), false);
assert.equal(samePerformance(play(b, "Kralj Lir", "Mala scena"), premiere), false);
assert.equal(distinctStageProgrammes(play(b, "Gospođa ministarka", "Mala scena", "promoter"), premiere), false);
assert.equal(distinctStageProgrammes(play(b, "Gospođa ministarka", "Mala scena\nVelika scena"), premiere), false);
assert.equal(distinctStageProgrammes(play(b, "Gospođa ministarka", "Mala scena – promena scene"), premiere), false);
assert.equal(distinctStageProgrammes({ ...comedy, sourceCaption: "Mala scena" }, premiere), false);
assert.equal(distinctStageProgrammes({ ...comedy, dateEvidenceIsRelative: true }, premiere), false);
assert.equal(distinctStageProgrammes(comedy, { ...premiere, status: "pending" }), false);
assert.equal(auditorium(play(b, "Opera", "Mala scena\nVelika scena", "venue", "02 Opera na velikoj sceni")), "large");

// Version-bound public reads must never show a correction from a changed
// post or a manually edited supporting event.
const main = { ...a, reviewedSourceUpdate: { text: programmeUpdateText, sourceEventId: b._id, sourceUrl: b.instagramPostUrl } };
const sibling = { ...b, reviewedDuplicateOf: main._id };
const post = { _id: "post", handle: "club", username: "club", postId: b.instagramPostId,
  canonicalSourceUrl: b.canonicalSourceUrl, postedAt: b.sourcePostedAt,
  caption: b.sourceCaption, analysisIsEvent: true, analysisContractVersion: "event_evidence_v2",
  analysisModel: "gpt-6-luna", sourceRevision: 1, analysisRevision: 1, analysisResultJson: b.rawExtractionJson };
const occurrence = { _id: "occurrence", sourceDocumentId: post._id, canonicalSourceUrl: post.canonicalSourceUrl,
  sourceFingerprint: buildInstagramSourceOccurrenceFingerprint(post), sourceRevision: 1, state: "satisfied",
  sourceOccurrenceKey: b.sourceOccurrenceKey, canonicalEventId: b._id };
const audit = { actor: PROGRAMME_ACTOR, action: "programme_reconciled", patchJson: JSON.stringify({
  version: main.updatedAt, sources: [{ post: post._id, occurrence: occurrence._id, revision: 1, event: b._id, version: b.updatedAt }],
}) };
const rows = new Map([post, sibling, occurrence].map(x => [x._id, x]));
const facts = { artistClaims: b.artists, localDate: b.date, titleClaim: b.title, startTime: b.time,
  timeRelation: "exact", venueClaim: b.venue, evidence: [], policy: { approvalDisposition: "pending",
    pendingReasons: [], signals: [], structuredEvidenceVerified: true } };
const live = { ...occurrence, venueId: b.venueId, occurrenceDateKey: b.date, venueResolutionStatus: "resolved",
  factsJson: JSON.stringify(facts) };
const old = { ...live, _id: "old-row", sourceDocumentId: "old-source", sourceOccurrenceKey: "stable", canonicalSourceUrl: a.canonicalSourceUrl };
const oldPost = { ...post, _id: old.sourceDocumentId, canonicalSourceUrl: old.canonicalSourceUrl, postId: a.instagramPostId };
const joined = { ...b, sourceOccurrenceKey: old.sourceOccurrenceKey };
const grounded = { ...JSON.parse(b.normalizedFieldsJson), venueEvidenceVerified: true, rawVenue: b.venue,
  sourceOccurrenceSourceFingerprint: live.sourceFingerprint };

// Same show, edited ticket instructions, unresolved supporting cast.
// Only the original price and credits are public. This cannot create a show.
{
  const head = { ...a, publicationState: "publishable" };
  const line = "02.01.2027 Texas Flood 21:00\nKarte na sajtu na blagajni";
  const extracted = (caption, changes = {}) => JSON.stringify({
    extraction_contract_version: "event_evidence_v2", is_event: true, source_caption: caption,
    source_url: b.canonicalSourceUrl, title: b.title, date: b.date, venue: b.venue, time: head.time,
    schedule_entries: [{ title: b.title, date: b.date }], source_conflicts: [], ...changes,
  });
  const makeFields = caption => JSON.stringify({ ...grounded, sourceGroundingSourceCaption: caption,
    sourceOccurrenceSourceFingerprint: buildInstagramSourceOccurrenceFingerprint({ caption }),
    normalizedVenue: b.venue, normalizedDate: b.date, title: b.title,
    identityEvidenceVerified: false, rowSourceText: caption });
  const copy = { ...example(b._id, 15, "21:00"), sourceCaption: line, status: "pending",
    rawExtractionJson: extracted(line), normalizedFieldsJson: makeFields(line), artists: ["Texas Flood", "Unconfirmed"] };
  const confirm = async ({ caption = line.replace("sajtu na", "sajtu i na"), row = {}, payload = {},
      document = {}, receipt = {}, candidate = copy, target = head } = {}) => {
    const current = { ...post, postedAt: copy.sourcePostedAt, sourceRevision: 2, analysisRevision: 2,
      processingStatus: "completed", processingOutcome: "receipt_complete", caption,
      analysisResultJson: extracted(caption), ...document };
    const sourceFingerprint = buildInstagramSourceOccurrenceFingerprint(current);
    const version = { ...live, sourceRevision: 2, sourceFingerprint, canonicalEventJson: JSON.stringify({
      normalizedFieldsJson: makeFields(caption), time: copy.time, timeStatus: "confirmed",
      dateEvidenceResolvedDate: copy.date, dateEvidenceIsRelative: false, sourceConflictFields: [], ...payload,
    }), ...row };
    const receiptDoc = { expectedKeys: [copy.sourceOccurrenceKey], satisfiedKeys: [copy.sourceOccurrenceKey],
      sourceFingerprint, deferredChildCount: 0, ...receipt };
    const linked = { ...candidate, status: "approved", reviewedDuplicateOf: head._id };
    const db = { get: async id => [current, version, linked].find(x => x._id === id),
      query: table => ({ withIndex() { return this; },
        take: async () => table === "sourceOccurrences" ? [version] : [receiptDoc] }) };
    assert.equal(await programmeOrigin({ db }, candidate), undefined);
    const ref = await programmeOrigin({ db }, candidate, target);
    if (!ref) return;
    assert.equal(ref.confirmationOnly, true);
    const proof = await readProgrammeSource({ db }, head, ref);
    assert(proof);
    assert.deepEqual(combinedProgramme(head, [proof]), head);
    current.sourceRevision++;
    assert.equal(await readProgrammeSource({ db }, head, ref), undefined);
    return ref;
  };
  assert(await confirm());
  for (const edit of [
    { caption: line + "\nKoncert se otkazuje." }, { caption: line.replace("21:00", "20:00") },
    { caption: line + " 800 RSD" }, { caption: line + " i drugi nastup" },
    { row: { venueId: "other" } }, { row: { state: "superseded" } }, { payload: { ticketPrice: "1200 RSD" } },
    { document: { altText: "another poster" } }, { document: { processingOutcome: "incomplete_occurrence_receipt" } },
    { receipt: { deferredChildCount: 1 } }, { receipt: { satisfiedKeys: [] } },
    { candidate: { ...copy, rawExtractionJson: extracted(line, { price: "1500 RSD" }) } },
    { candidate: { ...copy, rawExtractionJson: extracted(line, { is_event: false }) } },
    { candidate: { ...copy, title: "Other show" } }, { target: { ...head, time: "22:00" } },
  ]) assert.equal(await confirm(edit), undefined);
}
const corroborate = (before, current, inputPost = post) => corroboratedOccurrenceKey({ db: {
  get: async id => id === oldPost._id ? oldPost : inputPost,
  query: () => ({ withIndex() { return this; }, take: async () => [before, current] }),
} }, joined, grounded);
assert.equal(await corroborate(old, live), b.sourceOccurrenceKey);
for (const diff of [{ localDate: "2027-01-03" }, { startTime: "18:00" }, { artistClaims: ["Other"] }, { venueClaim: "Other" }])
  assert.equal(await corroborate({ ...old, factsJson: JSON.stringify({ ...facts, ...diff }) }, live), undefined);
assert.equal(await corroborate(old, { ...live, sourceDocumentId: old.sourceDocumentId }), undefined);
assert.equal(await corroborate(old, live, { ...post, sourceRevision: 2 }), undefined);
assert.equal(await corroborate({ ...old, state: "superseded" }, live), undefined);
const ctx = { db: { get: async id => rows.get(id), query: () => ({
  withIndex() { return this; }, order() { return this; }, take: async () => [audit],
}) } };
assert.equal((await programmeDisplay(ctx, main)).time, b.time);
assert.equal((await programmeDisplay(ctx, { ...main, updatedAt: 99 })).time, a.time);
for (const [row, edit] of [[post, { sourceRevision: 2 }], [post, { caption: "edited" }],
  [sibling, { updatedAt: 777 }], [sibling, { reviewedDuplicateOf: null }], [occurrence, { state: "superseded" }]]) {
  rows.set(row._id, { ...row, ...edit });
  assert.equal((await programmeDisplay(ctx, main)).time, a.time);
  rows.set(row._id, row);
}
assert.equal(await processPost._handler(ctx, { postId: "post", revision: 9 }), 0);
const jobs = [];
rows.set("post", { ...post, caption: notice, analysisIsEvent: false });
assert.equal(await processPost._handler({ ...ctx, scheduler: { runAfter: (...args) => jobs.push(args) } },
  { postId: "post", revision: 1 }), 1);
assert.deepEqual(jobs[0][2], { postId: "post", revision: 1 });

// A correction processed before the original can be found once the latter
// is approved. Sweep-only reconciliations must not repeat the indexed scan.
const late = { ...a, publicationState: "publishable", date: "2099-01-02", dateEvidenceText: "02.01.2099", dateEvidenceResolvedDate: "2099-01-02" };
const cancellation = { ...post, caption: "Koncert Texas Flood 02.01.2099. otkazan.", processingStatus: "completed", analysisIsEvent: false };
const scans = [], replayed = [];
const delayed = { db: { get: async () => late, query: table => ({
  withIndex(name, select) {
    if (table === "scrapedPosts") {
      assert.equal(name, "by_handle_postedAtMs");
      select({ eq(k, v) { scans.push([k, v]); return this; }, gt(k, v) { scans.push([k, v]); return this; } });
    }
    return this;
  }, order() { return this; }, take: async n => {
    if (table !== "scrapedPosts") return table === "events" ? [late] : [];
    assert.equal(n, 6);
    return [cancellation, { ...cancellation, sourceRevision: 2 }, { ...cancellation, caption: "Vidimo se 02.01.2099." },
      { ...cancellation, caption: "Koncert Texas Flood 03.01.2099. otkazan." }];
  },
}) }, scheduler: { runAfter: (...args) => replayed.push(args) } };
await reconcile._handler(delayed, { id: late._id });
assert.equal(scans.length, 0);
await reconcile._handler(delayed, { id: late._id, checkNotices: true });
assert.deepEqual(scans, [["handle", "club"], ["postedAtMs", Date.parse(a.sourcePostedAt)]]);
assert.deepEqual(replayed.map(job => job[2]), [{ postId: post._id, revision: 1 }]);

const textUpdate = "JAN 2 | Texas Flood with West Wind. Start 22:00. Presale 1200 RSD.\nEntrance 1800 RSD.";
const extracted = {
  title: "Texas Flood", artists: ["Texas Flood", "West Wind", "Never announced", "@westwind"],
  date: a.date, time: "22:00", venue: a.venue,
};
const analysis = {
  ...extracted, extraction_contract_version: "event_evidence_v2", is_event: true, source_conflicts: [],
  source_url: post.canonicalSourceUrl, source_caption: textUpdate, schedule_entries: [extracted],
  date_evidence: { source: "caption", exact_text: "JAN 2", is_relative: false, resolved_date: a.date },
  time_evidence: { source: "caption", status: "start_time_stated", exact_text: "Start 22:00" },
  price: "Presale 1200 RSD, entrance 1800 RSD",
  field_confirmation: { price: { evidence_snippets: [{ source: "caption", text: "Presale 1200 RSD. Entrance 1800 RSD." }] } },
};
const priorDuplicate = { ...post, caption: textUpdate, analysisResultJson: JSON.stringify(analysis),
  processingStatus: "completed", processingOutcome: "terminal_canonical_duplicate" };
const detailed = terminalSupplement(a, priorDuplicate);
assert.deepEqual(detailed.artists, ["Texas Flood", "West Wind"]);
assert.equal(detailed.price, analysis.price);
assert.equal(detailed.start, "22:00");
const amended = reconcileProgramme(a, [], [detailed]);
assert.deepEqual(amended.artists, detailed.artists);
assert.equal(amended.ticketPrice, detailed.price);
assert.equal(amended.time, "22:00");
assert.equal(reconcileProgramme({ ...a, time: "22:00-01:00" }, [], [detailed]).time, "22:00-01:00");
assert.equal(terminalSupplement({ ...a, eventType: "theatre" }, priorDuplicate), undefined);
assert.equal(terminalSupplement({ ...a, title: "Another act" }, priorDuplicate), undefined);
for (const change of [{ sourceRevision: 2 }, { processingOutcome: "terminal_no_event" }, { username: "other" },
  { handle: "other" }, { caption: textUpdate + " Photo recap" }, { postedAt: a.sourcePostedAt }]) {
  assert.equal(terminalSupplement(a, { ...priorDuplicate, ...change }), undefined);
}
const rewritten = partial => ({ ...priorDuplicate, analysisResultJson: JSON.stringify({ ...analysis, ...partial }) });
for (const change of [{ source_conflicts: [{}] }, { date_evidence: { ...analysis.date_evidence, is_relative: true } },
  { source_url: "https://www.instagram.com/p/other/" }, { schedule_entries: [extracted, extracted] },
  { date: "2027-01-03" }, { venue: "Other Club" }, { source_caption: "" }, { is_event: false }]) {
  assert.equal(terminalSupplement(a, rewritten(change)), undefined);
}
assert.equal(terminalSupplement(a, rewritten({ price: "1900 RSD" })).price, undefined);
const umbrella = credited({ ...a, eventType: "learning", title: "UrbanFest", artists: [], timeStatus: "unknown" },
  "UrbanFest, 2.1.2027.", "festival");
const talk = credited({ ...b, eventType: "learning", title: "Urban space", artists: ["Mary Example"] },
  "UrbanFest, 2.1.2027. Mary Example discusses public space.", "festival");
assert.equal(samePerformance(umbrella, talk), false);

const signature = { occurrenceTitleFamily: "newyearseve", occurrenceVenueIdentity: "id:venue" };
const scope = { resolvedVenueId: "venue", artistFingerprint: "texasflood" };
const city = Array.from({ length: 32 }, (_, i) => ({ _id: i, venueId: "v" + i, occurrenceVenueIdentity: "id:v" + i }));
const db = { query: () => ({ withIndex: name => ({ take: async n => name === "by_occurrenceDateTitle" ? city.slice(0, n) : [] }) }) };
assert.equal((await loadOccurrenceCandidates(db, signature, 12)).truncated, true);
city.push({ _id: "unresolved" }, { _id: "venue", venueId: "venue" });
assert.deepEqual((await loadOccurrenceCandidates(db, signature, 12, scope)).candidates.map(x => x._id), ["unresolved", "venue"]);
city.push(...city);
assert.equal((await loadOccurrenceCandidates(db, signature, 12, scope)).truncated, true);
console.log("Chronology, notices, nested spaces, split performances and revision checks passed.");
