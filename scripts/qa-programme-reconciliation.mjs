import assert from "node:assert/strict";
import { buildInstagramSourceOccurrenceFingerprint } from "../lib/domain/occurrences/source-fingerprint.ts";
import { namedProgrammeSpace, organisationOnlyVenue, CHERI, PROSLOST } from "../lib/domain/venues/programme-space.ts";
import { corroboratedOccurrenceKey } from "../convex/internal/automaticUniqueSourceProof.ts";
import { namedRoomGroup } from "../lib/domain/reconciliation/named-rooms.ts";
import { programmeAmendment, programmeDates, programmeNotice, retrospectiveOnly } from "../lib/events/programme-notice.ts";
import {
  noticeIdentifies, programmeAnnouncement, programmeUpdateText, reconcileProgramme, samePerformance,
} from "../lib/events/programme-reconciliation.ts";
import { programmeDisplay } from "../convex/eventDomain/programme.ts";
import { PROGRAMME_ACTOR } from "../convex/eventDomain/programmeSources.ts";
import { loadOccurrenceCandidates } from "../convex/repositories/occurrenceCandidates.ts";
import { processPost } from "../convex/internal/programmeSync.ts";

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
const correction = "Texas Flood, 02.01.2027. Novi početak: 23h. Nova cena karte: 1.800 RSD";
const edit = programmeAmendment(correction, Date.parse("2026-12-16T00:00:00Z"));
assert.equal(noticeIdentifies(a, correction), true);
assert.equal(edit.start, "23:00");
assert.equal(edit.price, "1800 RSD");
assert.equal(reconcileProgramme(a, [b, c], [edit]).ticketPrice, "1800 RSD");
assert.equal(reconcileProgramme(a, [b, c], [{ ...edit, postedAt: 1 }]).ticketPrice, "1500 RSD");
for (const text of ["Nova satnica: 32:76", "Nova cena karte: 1500 RSD / 2600 RSD", "Novi početak: 21h ili novi početak 23h",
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
