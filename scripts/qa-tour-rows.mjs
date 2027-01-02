import assert from "node:assert/strict";
import "../convex/events.ts";
import { parseExtractedEventData } from "../lib/ai/extract-event-data.ts";
import { tourRows } from "../lib/events/tour-rows.ts";
import { hasEventEvidenceV2AutoApproval } from "../lib/events/event-update-precondition.ts";
import { bindSourceOccurrenceMetadata, prepareEventsForInsert } from "../lib/pipeline/run-instagram-ingestion.ts";

// Public tour billing, with an abbreviated intro and synthetic outlets.
const announced = [
  "Za 2027. smo već nešto spremili:",
  "LALALAR @lalalarspor", "21. februar — Beograd, @zappabarka", "22. februar — Zagreb, @mochvara",
  "SOYUZ @gruppasoyuz", "26. februar — Sofija, @club.pave.sofia",
  "27. februar — Beograd, @karmakoma_belgrade", "28. februar — Zagreb, @mochvara",
  "OMAR SOULEYMAN @osouleyman", "20. mart — Beograd, @zappabarka",
  "HEX GIRLFRIEND @_hexgirlfriend_", "23. mart — Beograd, @spratbar",
  "THE KILIMANJARO DARKJAZZ ENSEMBLE @kilimanjaro.darkjazz", "25. maj — Beograd, @zappabarka",
].join("\n");
const bilingual = [
  "Hvala što ste bili sa nama u 2026!", announced,
  "Ulaznice 200 RSD jeftinije", "@qa_ticket_counter (Kneginje Ljubice 26, Beograd)",
  "We already have something for you in 2027:",
  "LALALAR", "21 February — Belgrade, Zappa Barka", "22 February — Zagreb, Močvara",
  "SOYUZ", "26 February — Sofia, Club Pave", "27 February — Belgrade, Karmakoma", "28 February — Zagreb, Močvara",
  "OMAR SOULEYMAN", "20 March — Belgrade, Zappa Barka", "HEX GIRLFRIEND", "23 March — Belgrade, Sprat",
  "THE KILIMANJARO DARKJAZZ ENSEMBLE", "25 May — Belgrade, Zappa Barka",
].join("\n\n");
const stops = tourRows(bilingual);
assert.equal(stops.length, 8);
assert.equal(tourRows(announced).length, 8);
assert.equal(tourRows(announced + "\n\n" + announced).length, 8);
assert.deepEqual(stops.filter(row => row.cityKey === "belgrade").map(row => [row.date, row.artist, row.venueHandle]), [
  ["2027-02-21", "LALALAR", "zappabarka"],
  ["2027-02-27", "SOYUZ", "karmakoma_belgrade"],
  ["2027-03-20", "OMAR SOULEYMAN", "zappabarka"],
  ["2027-03-23", "HEX GIRLFRIEND", "spratbar"],
  ["2027-05-25", "THE KILIMANJARO DARKJAZZ ENSEMBLE", "zappabarka"],
]);
assert.deepEqual(stops.filter(row => row.cityKey !== "belgrade").map(row => [row.date, row.cityKey, row.venueName]),
  [["2027-02-22", "zagreb", "Močvara"], ["2027-02-26", "sofia", "Club Pave"], ["2027-02-28", "zagreb", "Močvara"]]);
for (const row of stops) {
  for (const quote of [row.artistEvidence, row.dateEvidence, row.yearEvidence, row.venueEvidence, row.evidence])
    assert.ok(quote && bilingual.includes(quote), "Proof must use a contiguous literal quote");
}
for (const negative of ["OTKAZANO", "Postponed", "Recap", "TBT", "Nagradna igra", "Možda", "No show"])
  assert.deepEqual(tourRows(negative + "\n" + announced), [], negative);
for (const header of ["Raspored", "Koncerti 2026/2027", "Hvala na koncertima u 2027.", "2027"])
  assert.deepEqual(tourRows(announced.replace(announced.split("\n")[0], header)), []);
for (const changed of [
  bilingual.replace("21 February", "24 February"), bilingual.replace("21 February — Belgrade", "21 February — Zagreb"),
  bilingual.replace("21. februar", "30. februar"), bilingual.replace("21 February — Belgrade, Zappa Barka", "21 February — Belgrade, Elsewhere"),
  bilingual.replace("21. februar", "20–21. februar"),
]) assert.ok(!tourRows(changed).some(row => row.date === "2027-02-21"));

const emptyDate = { exact_text: "", source: "unknown", is_relative: false, resolved_date: "" };
const emptyTime = { exact_text: "", source: "unknown", status: "not_stated" };
const noContext = { applies_to_all: false, value: "", evidence: "", source: "unknown" };
const source = {
  caption: bilingual, username: "qa_tour", handle: "qa_tour", postId: "qaTour",
  instagramPostUrl: "https://www.instagram.com/p/qaTour/", postedAt: "2026-12-28T19:00:00Z",
  altText: null, locationName: null, imageUrl: "https://example.com/tour.jpg",
  imageUrls: ["https://example.com/tour.jpg"], postType: "image",
};
const rows = stops.map(row => ({
  title: row.artist, artists: [row.artist, "@" + row.artistHandle], venue: row.venueName,
  date: row.date, time: "", description: "",
  source_text: announced.slice(announced.indexOf(row.artistEvidence), announced.indexOf(row.evidence) + row.evidence.length),
  date_evidence: { source: "caption", exact_text: row.dateEvidence, is_relative: false, resolved_date: row.date },
  time_evidence: emptyTime,
}));
const names = { zappabarka: "Nova Zappa Barka", spratbar: "Sprat", karmakoma_belgrade: "Karmakoma" };
const locations = Object.fromEntries(Object.keys(names).map(handle => [handle, "Beograd"]));
const prepare = (entries, options = {}) => {
  const data = parseExtractedEventData({
    extraction_contract_version: "event_evidence_v2", _extractionPolicyVersion: "event_quality_v1",
    is_event: true, non_event_reason: "", title: "", date: "", time: "", venue: "", city: "", country: "",
    price: "", currency: "", artists: [], category: "live music", description: "", confidence: 0.55,
    reasoning_notes: "", source_caption: bilingual, source_url: source.instagramPostUrl,
    date_evidence: emptyDate, time_evidence: emptyTime, source_conflicts: [],
    shared_schedule_context: { venue: noContext, time: noContext }, schedule_entries: entries,
    field_confirmation: Object.fromEntries(["title", "location", "location_name", "price", "start_time", "short_description", "artists"]
      .map(key => [key, { confidence: 0, found_in: [], evidence: "", evidence_snippets: [], notes: "" }])),
  });
  return bindSourceOccurrenceMetadata(source, prepareEventsForInsert(source, data, source.imageUrl, names, {}, names, {
    eventDateFilterNow: new Date("2026-12-29T12:00:00Z"), canonicalVenueLocationsByHandle: locations,
    canonicalVenueAliasesByHandle: { zappabarka: ["Zappa Barka"] },
    sourceRolesByHandle: { qa_tour: "promoter", spratbar: "venue", zappabarka: "venue", karmakoma_belgrade: "venue" },
    ...options,
  }));
};
for (const results of [prepare(rows), prepare(rows.map((entry, i) => ({ ...entry, source_text: stops[i].evidence, venue: "" })))]) {
  assert.equal(results.length, 8);
  assert.equal(new Set(results.map(result => result.event.sourceOccurrenceKey)).size, 8);
  for (const [index, result] of results.entries()) {
    const { event, normalizedFields } = result;
    const stop = stops[index];
    assert.equal(event.status, "approved");
    assert.equal(event.date, stop.date);
    assert.equal(event.title, stop.artist);
    assert.equal(event.time, "TBD");
    assert.equal(event.ticketPrice, undefined);
    assert.equal(event.venue, names[stop.venueHandle] ?? stop.venueName);
    assert.equal(normalizedFields.city, stop.city);
    assert.equal(normalizedFields.canonicalVenueEvidenceHandle, stop.venueHandle);
    assert.ok(hasEventEvidenceV2AutoApproval(event.normalizedFieldsJson, event, { requireFutureDate: false }));
  }
}
const mismatched = prepare(rows, { canonicalVenueLocationsByHandle: { ...locations, spratbar: "Zagreb" } });
assert.equal(mismatched[6].event.status, "pending");
assert.equal(mismatched[6].event.venue, "");
const incorrect = prepare(rows.map((row, i) => i === 7 ? { ...row, title: "Other Act" } : row));
assert.equal(incorrect[7].reason, "far_future");
assert.equal(incorrect[7].normalizedFields.filterMaxDaysAhead, 90);
assert.equal(prepare(rows.slice(0, -1)).length, 7);
for (const extra of [rows[0], { ...rows[0], venue: "@zappabarka", artists: ["LALALAR"],
  source_text: "21 February — Belgrade, Zappa Barka",
  date_evidence: { ...rows[0].date_evidence, exact_text: "21 February" } }]) {
  const result = prepare([...rows, extra]);
  assert.equal(result.length, 8);
  assert.ok(result.every(entry => entry.event.status === "approved"));
}
