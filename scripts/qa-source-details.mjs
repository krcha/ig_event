import assert from "node:assert/strict";
import { classifyOccurrenceRelationshipInvariant } from "../lib/domain/reconciliation/occurrence-relation.ts";
import { PUBLICATION_POLICY_VERSION } from "../lib/domain/publication/policy.ts";
import { isExactServiceMerge } from "../lib/events/exact-service-merge.ts";
import { readSourceDetails } from "../lib/events/source-details.ts";
import { loadSourceDetails } from "../convex/eventDomain/publicReads.ts";

const caption = "Koncert Aurora\nProgram: 22:00–01:00\nUlaz: 900 RSD\nUlaznice: https://tickets.rs/event/aurora_132\nŽanr: jazz";
function fixture(id, overrides = {}, fields = {}) {
  const event = {
    _id: id, instagramPostId: id, instagramPostUrl: "https://www.instagram.com/p/" + id + "/",
    sourceOccurrenceKey: "occurrence-" + id, sourceCaption: caption,
    title: "Koncert Aurora", date: "2099-02-21", venueId: "hall-1", venue: "Koncertna dvorana",
    eventType: "live music", artists: ["Aurora Quartet"], time: "22:00",
    timeSource: "caption", timeConfidence: 1, timeEvidenceText: "22:00", timeStatus: "confirmed", timeEvidenceKind: "start_time_stated",
    dateEvidenceResolvedDate: "2099-02-21", dateEvidenceSource: "poster",
    status: "approved", publicationState: "publishable",
    publicationPolicyVersion: PUBLICATION_POLICY_VERSION,
    publicationReason: "canonical_source_grounding_verified",
    ...overrides,
  };
  return {
    ...event,
    normalizedFieldsJson: JSON.stringify({
      ...event, normalizedVenue: event.venue, normalizedDate: event.date,
      sourceGroundingSourceCaption: event.sourceCaption, moderationAutoApproved: true,
      sourceGroundingTitleVerified: true, identityEvidenceVerified: true, timeEvidenceVerified: true,
      dateEvidenceVerified: true, venueEvidenceVerified: true, structuredEvidenceVerified: true,
      splitEventTotal: 1, materialSourceConflictCount: 0, extractionContractVersion: "event_evidence_v2",
      ...fields,
    }),
  };
}
const primary = fixture("alpha");
const other = fixture("beta");
const details = {
  ticketPrice: "900 RSD", ticketUrl: "https://tickets.rs/event/aurora_132",
  confirmedSchedule: "22:00–01:00", genre: "jazz-blues",
};
assert.deepEqual(readSourceDetails(primary), details);
assert.deepEqual(readSourceDetails(fixture("alpha", { sourceCaption: "Aurora Quartet" }), [other]), details);
assert.deepEqual(readSourceDetails({ ...primary, sourceCaption: "Replaced after extraction" }), {});
const billing = fixture("alpha", { sourceCaption: "Nastupa: Aurora Quartet (@aurora4)" });
assert.deepEqual(readSourceDetails(billing).artistDisplayCredits, ["Aurora Quartet (@aurora4)"]);
assert.equal(readSourceDetails(fixture("alpha", { sourceCaption: "Foto: Aurora Quartet (@aurora4)" })).artistDisplayCredits, undefined);
const bound = [billing, other];
const sources = bound.map((event) => ({
  canonicalSourceUrl: event.instagramPostUrl, sourceDocumentId: event._id, sourceRevision: 2,
  sourceOccurrenceKey: event.sourceOccurrenceKey, sourceIdentity: event.instagramPostId,
  state: "satisfied", venueResolutionStatus: "resolved", venueId: event.venueId, occurrenceDateKey: event.date,
  canonicalEventJson: JSON.stringify({ ...event, requestedStatus: "approved", sourceConflictFields: [] }),
}));
const ctx = { db: {
  query: (name) => {
    assert.equal(name, "sourceOccurrences");
    return { withIndex: () => ({ take: (limit) => sources.slice(0, limit) }) };
  },
  get: (id) => {
    const event = bound.find((row) => row._id === id);
    return { caption: event.sourceCaption, postId: event.instagramPostId, canonicalSourceUrl: event.instagramPostUrl,
      processingStatus: "completed", sourceRevision: 2 };
  },
} };
assert.deepEqual(await loadSourceDetails(ctx, billing), { ...details, artistDisplayCredits: ["Aurora Quartet (@aurora4)"] });
assert.deepEqual(await loadSourceDetails(ctx, { ...billing, status: "pending" }), {});
sources[1].sourceRevision = 1;
assert.deepEqual(await loadSourceDetails(ctx, billing), {});
for (const fields of [
  { title: "Another concert" }, { sourceOccurrencePlanUnverified: true }, { dateRangeExpanded: true },
  { splitEventTotal: 2 }, { multiEventSplitDetected: true }, { sourceConflictProvisionalStart: "23:00" },
  { structuredEvidenceVerified: false }, { materialSourceConflictCount: 1 }, { normalizedVenue: "Elsewhere" },
]) assert.deepEqual(readSourceDetails(fixture("alpha", {}, fields)), {});
for (const sourceCaption of ["Распродато", "Sold-out", "ODLOŽENO", "New venue", "Отменён", "Cancelled"]) {
  assert.deepEqual(readSourceDetails(primary, [fixture("beta", { sourceCaption })]), {});
}
for (const url of [
  "javascript:alert(1)", "http://tickets.rs/event/abc123", "https://tickets.rs.evil.invalid/event/abc123",
  "https://evil.invalid@tickets.rs/event/abc123", "https://tickets.rs/event/abc123?redirect=elsewhere",
  "https://tickets.rs/event/abc123#checkout", "https://ra.co/events/22222%2f..",
  "https://tickets.rs/redirect/abc123", "https://tickets.rs/event/abc123\nTickets: https://ra.co/events/23456",
  "https://tickets.rs/event/abc123\nhttps://other.example/", "https://ticks.rs/event/abc123",
]) assert.equal(readSourceDetails(fixture("alpha", { sourceCaption: "Tickets: " + url })).ticketUrl, undefined);
for (const sourceCaption of ["Cena ulaznice: 800 din", "At the door", "VIP", "Free entry"]) {
  assert.equal(readSourceDetails(primary, [fixture("beta", { sourceCaption })]).ticketPrice, undefined);
}
assert.equal(readSourceDetails({ ...primary, ticketPrice: "1000 RSD" }).ticketPrice, undefined);
assert.equal(readSourceDetails({ ...primary, timeStatus: "inferred" }).confirmedSchedule, undefined);
assert.equal(readSourceDetails(fixture("alpha", { sourceCaption: "Vrata: 22:00–22:15" })).confirmedSchedule, undefined);
assert.equal(readSourceDetails(fixture("alpha", { sourceCaption: "Program: 22:00–21:00" })).confirmedSchedule, undefined);
assert.equal(readSourceDetails(primary, [fixture("beta", { sourceCaption: "Genre: techno" })]).genre, undefined);
assert.equal(isExactServiceMerge([primary, other]), true);
for (const override of [
  { _id: primary._id }, { instagramPostId: primary.instagramPostId }, { sourceOccurrenceKey: primary.sourceOccurrenceKey },
  { publicationState: "withheld" }, { status: "pending" }, { venueId: "hall-2" }, { moderationNote: "Check" },
  { promotionTier: "featured" }, { reviewedBy: "admin" }, { reviewedAt: 1 }, { ticketPrice: "800 RSD" },
  { timeStatus: "inferred" }, { sourceConflictFields: ["date"] }, { publicationPolicyVersion: -1 },
  { imageStorageId: "image" }, { artists: ["Other performer"] }, { title: "Another concert" },
]) assert.equal(isExactServiceMerge([primary, { ...other, ...override }]), false);
const compare = (candidate, existing) => classifyOccurrenceRelationshipInvariant({
  candidate, existing, sameSource: false, sameVenue: true,
});
assert.equal(compare(primary, fixture("beta", { title: "Aurora Concert" })), "proven_duplicate");
assert.equal(compare(fixture("alpha", { title: "Концерт Aurora" }), fixture("beta", { title: "Aurora Concert" })), "proven_duplicate");
assert.equal(compare(primary, fixture("beta", { title: "Aurora Concert", artists: [] })), "ambiguous");
const cyrillic = fixture("gamma", { title: "Концерт Аурора" });
const latin = fixture("alpha", { title: "Koncert Aurora" });
assert.equal(compare(latin, cyrillic), "proven_duplicate");
assert.equal(compare(latin, { ...cyrillic, venueId: "another-room" }), "ambiguous");
assert.equal(compare(latin, { ...cyrillic, date: "2099-02-22" }), "proven_distinct");
assert.equal(compare(latin, fixture("gamma", { title: cyrillic.title, artists: ["Another Artist"] })), "ambiguous");
assert.equal(compare(primary, fixture("beta", { title: "Aurora Concert", time: "23:00" })), "proven_distinct");
assert.equal(compare(primary, fixture("beta", { title: "Aurora Concert" }, { timeEvidenceVerified: false })), "ambiguous");
console.log("Source detail, ticket safety, exact merge and multilingual occurrence QA passed.");
