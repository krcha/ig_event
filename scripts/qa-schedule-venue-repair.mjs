import assert from "node:assert/strict";
import { boundScheduleRule, preview } from "../convex/internal/scheduleVenueRepair.ts";

const official = { _id: "venue", name: "Modra Kuća", instagramHandle: "modrakuca",
  aliases: ["Blue Space"], location: "Ulica 2, Beograd" };
function example({ role = "venue", venue = official, title, date, time = "TBD", artists = [], previous = venue.name,
  caption, occurrence, rows, raw = {}, fields = {}, event = {} }) {
  const dateEvidenceText = occurrence.date_evidence.exact_text;
  const url = "https://www.instagram.com/p/fixture/";
  const source = {
    extraction_contract_version: "event_evidence_v2", is_event: true, source_url: url, source_caption: caption,
    source_conflicts: [], schedule_entries: rows ?? [occurrence], ...raw,
  };
  return {
    _id: "pending", status: "pending", updatedAt: 123, title, artists, venue: previous, time, date,
    timeEvidenceText: occurrence.time_evidence?.exact_text, dateEvidenceText, timeStatus: time === "TBD" ? "unknown" : "confirmed",
    sourceConflictFields: [], dateEvidenceResolvedDate: date, dateEvidenceIsRelative: false,
    sourceCaption: caption, rawExtractionJson: JSON.stringify(source), sourcePostedAt: "2026-12-28T08:05:00Z",
    instagramPostId: "fixture", canonicalSourceUrl: url, instagramPostUrl: url,
    normalizedFieldsJson: JSON.stringify({
      sourceAccountRole: role, sourceAccountName: venue.name, sourceGroundingInstagramHandle: venue.instagramHandle,
      sourceGroundingEvidence: "persisted_openai_event_evidence_v2", sourceGroundingSourceCaption: caption,
      sourceGroundingInstagramPostUrl: url, sourceGroundingInstagramPostId: "fixture", sourceGroundingVersion: 5,
      extractionContractVersion: "event_evidence_v2", extractionIsEvent: true, extractionMode: "poster",
      sourceOccurrenceKey: "confirmed", sourceOccurrenceSourceFingerprint: "bound", titleUsedFallback: false,
      rawVenue: previous, normalizedVenue: previous, title, artists, normalizedDate: date, time,
      dateSuspiciousYear: false, normalizedIsValid: true, identityEvidenceVerified: true,
      timeEvidenceVerified: true, dateEvidenceVerified: true, venueEvidenceVerified: true,
      sourceConflictResolutionVersion: 1, materialSourceConflicts: [], materialSourceConflictCount: 0,
      extractionSourceConflicts: [], extractionSourceConflictCount: 0, benignSourceConflicts: [], benignSourceConflictCount: 0,
      rowSourceText: occurrence.source_text, ...fields,
    }),
    ...event,
  };
}
const row = (title, date, quote, extra = {}) => ({ title, date,
  date_evidence: { exact_text: quote, source: "poster", resolved_date: date, is_relative: false },
  artists: [], source_text: quote + " " + title, venue: official.name, ...extra });
const january = "2027-01-04";
const bits = [row("Mladost", january, "04.01.", { artists: ["Mladost"] }), row("Gosti", "2026-12-15", "15.12.")];
const caption = "Mesečni program za Decembar/Januar u Modra Kuća";
const monthly = { title: "Mladost", date: january, artists: ["Mladost"], occurrence: bits[0], rows: bits,
  role: "promoter", caption, raw: { shared_schedule_context: { venue:
    { applies_to_all: true, value: official.name, source: "caption", evidence: caption } } } };

const series = ["15", "22", "29"].map(day => row("Swing Beginners", "2027-01-" + day, "JANUARY SCHEDULE; fri; after January 8", {
  time: "18:00-18:55", time_evidence: { exact_text: "18:00–18:55", source: "poster" },
  source_text: "JANUARY SCHEDULE; fri | 18:00–18:55 > Swing Beginners; Swing will be back after January 8.",
}));
const course = { title: series[0].title, date: series[0].date, time: series[0].time, previous: "After",
  occurrence: series[0], rows: series, caption: "Swing Beginners. Swing will be back after January 8.", event: { venueId: "after" } };

const pin = "Blue Space, Ulica 2, Beograd";
const alias = { title: "Priča koja traje", date: january, previous: "Blue Space", artists: ["Nina", "Jovan"],
  event: { venueId: official._id, venueInstagramHandle: official.instagramHandle },
  occurrence: row("Priča koja traje", january, "04.01.", { venue: "Blue Space", artists: ["Nina", "Jovan"],
    poster_evidence: [{ text: pin }], text_evidence: [{ source: "caption", text: "Nina; gost Jovan" }] }),
  caption: "Priča koja traje\nNina\ngost Jovan\n04.01.\n📍 " + pin };

const club = { ...official, name: "Stand Up Modra Kuća", location: "Plava 2, Beograd" };
const show = "Najbolje od Milana";
const standup = { title: show, date: january, previous: official.name, artists: ["Milan Jović"], venue: club,
  caption: "Vidimo se u klubu!", event: { venueId: "bar", venueLocation: "Plava 2" },
  occurrence: row(show, january, "04.01.", { venue: club.name, artists: ["Milan Jović"],
    source_text: "Najbolje od Milana Jovića; Modra Kuća Comedy Club / 04.01." }),
  raw: { title: show, venue: club.name, date: january,
    field_confirmation: { artists: { evidence_snippets: [{ source: "poster", text: "Najbolje od Milana Jovića" }] } } } };

const before = Date.now;
try {
  Date.now = () => Date.parse("2027-01-02T10:00:00Z");
  for (const [data, venue, role, expected, failures] of [
    [monthly, official, "promoter", "promoter_monthly_programme", [
      { rows: [bits[0], bits[0]] }, { rows: [bits[0], { ...bits[1], venue: "Other" }] },
      { raw: {} }, { event: { venueId: "other" } }, { caption: "Hvala svima!" },
    ]],
    [course, official, "venue", "class_after_date", [
      { rows: series.slice(0, 2) }, { previous: "Studio B" }, { caption: course.caption + " at After" },
      { rows: [...series, series[0]] }, { rows: [series[0], series[1], { ...series[2], venue: "Other" }] },
    ]],
    [alias, official, "unknown", "alias_at_confirmed_address", [
      { caption: alias.caption.replace("Ulica 2", "Ulica 3") }, { caption: alias.caption.replace("gost Jovan", "gost Petar") },
      { caption: alias.caption + "\n📍Drugo mesto" }, { event: { ...alias.event, venueId: "different" } },
    ]],
    [standup, club, "venue", "owner_comedy_club", [
      { raw: { ...standup.raw, title: "Another title" } }, { event: { ...standup.event, venueLocation: "Plava 8" } },
      { occurrence: { ...standup.occurrence, source_text: "Najbolje od Milana Jovića; Modra Kuća / 04.01." } },
    ]],
  ]) {
    const source = example(data);
    assert.equal(boundScheduleRule(source, venue, role), expected);
    for (const patch of failures) assert.equal(boundScheduleRule(example({ ...data, ...patch }), venue, role), undefined);
    for (const change of [{ rawExtractionJson: "{}" }, { sourceCaption: "Recap" }, { sourceConflictFields: ["time"] },
      { dateEvidenceIsRelative: true }, { dateEvidenceResolvedDate: "2027-01-07" }]) {
      assert.equal(boundScheduleRule({ ...source, ...change }, venue, role), undefined);
    }
    for (const change of [{ reviewedBy: "admin" }, { status: "rejected" }, { updatedAt: 124 }]) {
      const db = { get: () => ({ ...source, ...change }), query: () => assert.fail("stale candidate reached account lookup") };
      const result = await preview._handler({ db }, { id: "pending", expectedUpdatedAt: 123 });
      assert.equal(result.repaired, false);
    }
  }
} finally {
  Date.now = before;
}
console.log("Schedule venue QA passed for monthly lineups, cutoff dates, explicit addresses and stand-up rooms.");
