import assert from "node:assert/strict";
import "./qa-programme-reconciliation.mjs";
import { announcementChanges, duplicateProgramme, matchingStart } from "../lib/events/programme-review.ts";
import { reorderedClubClaim } from "../convex/internal/eventRepairs/upcomingVenueRepairs.ts";
import { programmeDisplay } from "../convex/eventDomain/programme.ts";
import { reviewedUpdateText } from "../lib/events/reviewed-source-update.ts";
import { programmeName, programmeTicketLabel } from "../lib/events/programme-labels.ts";
import { normalizeTicketPrice } from "../lib/pipeline/ingestion/parsing-time.ts";
import { projectPublicEvent } from "../convex/publicEventProjection.ts";

const balcony = "1000 РСД партер, 600 РСД галерија";
for (const price of [balcony, "500 динара", "500 дин.", "1000РСД", "500 dinara", "500 RSD"]) {
  assert.equal(normalizeTicketPrice(price, "RSD"), price);
}
assert.equal(normalizeTicketPrice("500", "RSD"), "500 RSD");
assert.equal(normalizeTicketPrice("500", "РСД"), "500 РСД");
assert.equal(normalizeTicketPrice("500 RSD", "РСД"), "500 RSD");
assert.equal(normalizeTicketPrice("", "RSD"), "");
assert.equal(normalizeTicketPrice(" ", "EUR"), "");
assert.equal(programmeTicketLabel(balcony + " RSD"), balcony);
assert.equal(programmeTicketLabel("500 динара RSD"), "500 динара");
for (const price of [undefined, "400 RSD", "100 РСД, 250 RSD", "500 динара + 5 EUR", "2000 RSD, ulaz 2500 RSD"]) {
  assert.equal(programmeTicketLabel(price), price);
}
assert.equal(programmeName("Album „Ostani", "Album „Ostani“"), "Album „Ostani“");
assert.equal(programmeName("Album „Ostani", "Album „Ostani tu“"), "Album „Ostani");
assert.equal(programmeName("Album „Ostani“", "Album „Ostani“"), "Album „Ostani“");
assert.equal(programmeName("Album „Ostani"), "Album „Ostani");
const choir = Object.freeze({
  title: "Концерт хора „Пример", artists: Object.freeze(["Хор „Пример", "Гост"]),
  sourceCaption: "КОНЦЕРТ ХОРА „ПРИМЕР”", ticketPrice: balcony + " RSD", venue: "Музеј",
});
const listing = projectPublicEvent(choir, false);
assert.equal(listing.title, "Концерт хора „Пример”");
assert.deepEqual(listing.artists, ["Хор „Пример”", "Гост"]);
assert.equal(listing.ticketPrice, balcony);
assert.equal(listing.sourceCaption, choir.sourceCaption);
assert.equal(projectPublicEvent({ ...choir, updatedAt: 50, programmePriceFloorAt: 50 }, false).ticketPrice, "od " + balcony);

const facts = (rowSourceText, role = "venue") => JSON.stringify({
  sourceGroundingInstagramHandle: "venue", sourceAccountRole: role, rowSourceText,
  moderationPendingReasons: ["ambiguous_approved_occurrence"],
});
const row = (id, title, artist, evidence) => ({
  _id: id, sourceOccurrenceKey: "key-" + id, status: "approved", title, artists: artist ? [artist] : [],
  venue: "Club", venueId: "v", venueInstagramHandle: "venue", time: "22:00", timeStatus: "confirmed",
  timeEvidenceKind: "start_time_stated", date: "2026-12-31", dateEvidenceResolvedDate: "2026-12-31",
  dateEvidenceIsRelative: false, updatedAt: 7, instagramPostId: id, sourceCaption: evidence,
  normalizedFieldsJson: facts(evidence), canonicalSourceUrl: "https://www.instagram.com/p/" + id + "/",
  instagramPostUrl: "https://www.instagram.com/p/" + id + "/", rawExtractionJson: "raw",
});
const first = { ...row("a", "Nova godina", "@besodeloco_band", "31.12. Beso de loco 22:00"), ticketPrice: "60 EUR" };
const second = row("b", "BESO DE LOCO", "Beso de Loco", "Docek 31.12. Beso de loco 22:00");
assert.equal(duplicateProgramme(first, second), true);
for (const different of [{ time: "22:30" }, { venueId: "v2" }, { ticketPrice: "70 EUR" }, { description: "VIP room" },
  { artists: ["Other performer"] }, { date: "2027-01-01" }, { normalizedFieldsJson: facts("Docek Beso de loco", "promoter") },
  { sourceCaption: "OTKAZANO" }, { sourceConflictFields: ["date"] }, { canonicalSourceUrl: first.canonicalSourceUrl }]) {
  assert.equal(duplicateProgramme(first, { ...second, ...different }), false);
}
const payer = { ...row("a", "New Year by Ambar", "Haotik bend", "31.12. Haotik bend"), ticketPrice: "6990 RSD" };
assert.ok(duplicateProgramme(payer, row("b", "HAOTIC BEND", "HAOTIC BEND", "New Year's Eve HAOTIC BEND")));
assert.equal(duplicateProgramme({ ...first, venue: "KC Cukarica", title: "Play", artists: ["Actor A"] },
  { ...second, venue: "KC Cukarica", title: "Concert", artists: ["Artist B"] }), false);
const primary = { ...row("a", "YULE", "", "19 December YULE"), time: "TBD", timeStatus: "unknown", timeEvidenceKind: "not_stated" };
const support = { ...row("b", "Pagan Party - Yule", "", "Pagan Party Yule 22-04h"), status: "pending", timeSource: "schedule_entry",
  time: "22:00-04:00", timeEvidenceText: "22-04h" };
assert.ok(matchingStart(primary, support));
assert.equal(matchingStart({ ...primary, timeEvidenceKind: "doors_open_only" }, support), false);
for (const change of [{ status: "rejected" }, { timeStatus: "unknown" }, { timeEvidenceKind: "doors_open_only" },
  { normalizedFieldsJson: facts("Yule vrata 22:00") }, { sourceCaption: "NEW DATE" }, { venue: "Other" },
  { title: "Different party" }, { dateEvidenceIsRelative: true }]) {
  assert.equal(matchingStart(primary, { ...support, ...change }), false);
}
const poster = { postId: "b", handle: "venue", processingStatus: "completed", sourceRevision: 1, analysisRevision: 1,
  caption: support.sourceCaption, analysisContractVersion: "event_evidence_v2", analysisResultJson: "raw", canonicalSourceUrl: support.canonicalSourceUrl };
const withProof = { ...primary, programmeStart: { supportingId: "b", supportingVersion: 7, eventVersion: 7, postId: "p", revision: 1 } };
const display = (event, backing, post) => programmeDisplay({ db: { get: async id => id === "p" ? post : backing } }, event);
const projected = await display(withProof, support, poster);
assert.equal(projected.time, "22:00");
const priced = { ...support, ticketPrice: "700 RSD" };
assert.equal((await display(withProof, priced, poster)).ticketPrice, undefined);
const checked = { ...withProof, programmeStart: { ...withProof.programmeStart, includePrice: true } };
assert.equal((await display(checked, priced, poster)).ticketPrice, "700 RSD");
assert.equal((await display(checked, priced, { ...poster, analysisRevision: 2 })).ticketPrice, undefined);
assert.ok(reviewedUpdateText("sr", projected.reviewedSourceUpdate.text).includes("22:00"));
assert.equal((await display(withProof, { ...support, updatedAt: 8 }, poster)).time, "TBD");
assert.equal((await display(withProof, support, { ...poster, sourceRevision: 2 })).time, "TBD");
assert.equal((await display(withProof, support, null)).time, "TBD");
assert.equal((await display({ ...withProof, updatedAt: 8 }, support, poster)).time, "TBD");
assert.deepEqual(announcementChanges("ODLOŽENO, nova lokacija, RASPRODATO, nova cena"), ["rescheduled", "venue change", "sold out", "price change"]);
assert.deepEqual(announcementChanges("Otkazano. Dodatni termin"), ["cancellation", "extra date"]);
assert.deepEqual(announcementChanges("Preseljenje u Beograd"), []);
assert.equal(reorderedClubClaim("Club 20/44", "We're back at @20_44.nightclub for a Friday night")?.handle, "20_44.nightclub");
for (const [claim, caption] of [["Beton Hala", "at @venue"], ["Club ABC", "thanks @venue"], ["Club Stage A", "at @venue"],
  ["Club ABC", "at @venue and at @another"], ["Club ABC", "CANCELLED at @venue"]]) {
  assert.equal(reorderedClubClaim(claim, caption), undefined);
}
console.log("Programme pairing, date/room safeguards, notices and stale evidence passed.");
