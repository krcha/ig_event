import { programmeBookmark } from "../eventDomain/programmeSources";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { buildInstagramSourceOccurrenceFingerprint } from "../../lib/domain/occurrences/source-fingerprint";
import { beforeModerationStatusChange } from "../../lib/domain/publication/policy";
import { readEventEvidenceRecord as read } from "../../lib/events/confirmed-event-schema-facts";
import { nextEventUpdatedAt } from "../../lib/events/event-update-precondition";
import { cinemaReview, isUpdatedBill, reviewedScreeningDay } from "../../lib/events/reviewed-calendar-date";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { reassignSavedEventReferences, writeEventAuditLog } from "../eventDomain/persistence";
import { rebindCanonicalVenueProvenance } from "../eventDomain/moderationVenue";
import { refreshEventPublicationStates } from "../publicationPolicy";
import { sourceOccurrenceProvenanceRepository as repo } from "../repositories/sourceOccurrenceProvenance";
import { buildEventOccurrenceIndexPatch } from "../sourceOccurrences";
import { resolveVenueForWrite } from "../venueResolver";
import { persistAutomaticUniqueApproval } from "./automaticUniqueApproval";
import { evaluateAutomaticUniqueApproval } from "./automaticUniqueApprovalPreflight";
import { hasCompleteAutomaticUniqueSourceProof as complete } from "./automaticUniqueSourceProof";

type Event = Doc<"events">;
type Exact = { id: Id<"events">; expectedUpdatedAt: number };
const args = { id: v.id("events"), expectedUpdatedAt: v.number() };
const returns = v.object({ reason: v.string(), target: v.optional(v.id("events")), count: v.number() });
const actor = "service:reviewed-programme-v1";
const snapshots = {
  "https://www.instagram.com/p/DhaajdzoiEK/": [1798361600388, "328294048dfaee1ac699242c3f12bf07faffd928612733748c58e300b4d9ddeb"],
  "https://www.instagram.com/p/DhlHA8fgSph/": [1798705917379, "52fe98d4a36629ada97d126758a43a6650a1920669a64f59d40708b36b695f1d"],
  "https://www.instagram.com/p/Dg-nYgYIfdT/": [1797410179495, "fb1dd471c8fa3246acbe25d6223a23dae5b1a2fb1b3482dc824c15703b4281c5"],
  "https://www.instagram.com/p/DhlAteDkTwa/": [1798706388767, "2d3ce42cd65a6ca0f807a6b62bd07c1b82648c47dcc93e0bbf222979b78133b1"],
  "https://www.instagram.com/p/DhSoBujOz-J/": [1798044670512, "add2873598ca38545bd9dc48f9139fd91b285fdeffa1db92b278f4b188751031"],
  [cinemaReview.post]: [1796296908092, cinemaReview.fingerprint.split(":")[1]],
} as Record<string, [number, string]>;

function untouched(event: Event) {
  return !event.reviewedAt && !event.reviewedBy && !event.moderationNote && !event.reviewedDuplicateOf &&
    !event.reviewedSourceUpdate && !event.promotionTier && !event.humanReviewedLegacySourcePolicyVersion &&
    !event.humanReviewedStructuredSourcePolicyVersion;
}

export function reviewedExclusion(event: Event) {
  const f = read(event.normalizedFieldsJson), raw = read(event.rawExtractionJson);
  if (!untouched(event) || event.time !== "TBD" || event.timeStatus !== "unknown" || event.artists.length ||
      event.sourceConflictFields?.length || f.sourceGroundingSourceCaption !== event.sourceCaption ||
      !event.sourceCaption || raw.source_caption !== event.sourceCaption || raw.source_url !== event.canonicalSourceUrl ||
      !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length) return;
  if (event.canonicalSourceUrl === "https://www.instagram.com/p/DhSoBujOz-J/" &&
      event.date === "2027-03-21" && event.title === "CØLD Festival" && event.venue === "program.belgrade" &&
      f.sourceGroundingInstagramHandle === "diskosor.bg" && raw.city === "Les 2 Alpes" &&
      event.sourceCaption.includes("📍 Les 2 Alpes, Francuska") && event.sourceCaption.includes("12–21. mart 2027.") &&
      Array.isArray(f.moderationSignals) && f.moderationSignals.includes("non_event_outside_calendar_area")) return "foreign_festival";
  const rows = [
    ["2026-12-31", "Thursday", 1798705915442], ["2027-01-01", "Friday", 1798705916450],
    ["2027-01-02", "Saturday", 1798705917379], ["2027-01-03", "Sunday", 1798708324913],
  ];
  const expected = rows.find(r => r[0] === event.date);
  if (event.canonicalSourceUrl === "https://www.instagram.com/p/DhlHA8fgSph/" && expected &&
      event.updatedAt === expected[2] && event.title === expected[1] + " Night at Gastroшor" &&
      event.status === (expected[1] === "Sunday" ? "approved" : "pending") &&
      f.titleUsedFallback === true && f.sourceGroundingInstagramHandle === "gastrosor.rs" &&
      event.venue === "Gastroшor" && event.dateEvidenceIsRelative === true &&
      event.dateEvidenceText === "svaki dan naredna 4 dana" && event.sourceCaption.includes("Vespa fest otvorio je") &&
      event.sourceCaption.includes("Vidimo se svaki dan naredna 4 dana!") && f.splitEventTotal === 4) return "recap_template";
}

async function exclusion(ctx: QueryCtx, event: Event, receipt: Doc<"instagramSourceOccurrenceReceipts">) {
  const reason = reviewedExclusion(event);
  if (!reason || receipt.expectedKeys.length !== (reason === "foreign_festival" ? 1 : 4) ||
      receipt.satisfiedOccurrences.length !== receipt.expectedKeys.length ||
      !receipt.satisfiedOccurrences.some(item => item.eventId === event._id)) return;
  const group = [];
  for (const item of receipt.satisfiedOccurrences) {
    const row = await ctx.db.get(item.eventId);
    if (!row || reviewedExclusion(row) !== reason || row.sourceOccurrenceKey !== item.key ||
        row.rawExtractionJson !== event.rawExtractionJson || row.instagramPostId !== event.instagramPostId ||
        !await complete(ctx, row)) return;
    const topology = await repo.loadAndAssertEventOccurrenceTopology(ctx, row._id);
    if (topology.links.length !== 1 || topology.occurrences.length !== 1 || topology.currentOccurrences.length !== 1 ||
        topology.receipts.length !== 1 || topology.receipts[0]._id !== receipt._id ||
        topology.currentOccurrences[0].sourceFingerprint !== receipt.sourceFingerprint ||
        topology.currentOccurrences[0].sourceOccurrenceKey !== item.key) return;
    group.push({ row, topology });
  }
  if (new Set(group.map(item => item.row.date)).size !== group.length) return;
  return { event, reason, group };
}

async function plan(ctx: QueryCtx, input: Exact) {
  const event = await ctx.db.get(input.id);
  if (!event || !event.canonicalSourceUrl || !untouched(event) || event.status !== "pending" ||
      event.updatedAt !== input.expectedUpdatedAt || event.date < getBelgradeDayKey() ||
      !event.sourceCaption || !event.sourceOccurrenceKey) return;
  const pin = snapshots[event.canonicalSourceUrl];
  if (!pin || pin[0] !== event.updatedAt) return;
  const fields = read(event.normalizedFieldsJson);
  const fingerprint = "instagram-source-v2:" + pin[1];
  if (fields.sourceOccurrenceSourceFingerprint !== fingerprint || fields.sourceOccurrenceKey !== event.sourceOccurrenceKey ||
      !await complete(ctx, event)) return;
  const topology = await repo.loadAndAssertEventOccurrenceTopology(ctx, event._id);
  const occurrence = topology.currentOccurrences[0], receipt = topology.receipts[0];
  if (!occurrence || !receipt || topology.links.length !== 1 || topology.currentOccurrences.length !== 1 ||
      topology.receipts.length !== 1 || occurrence.sourceOccurrenceKey !== event.sourceOccurrenceKey ||
      occurrence.sourceFingerprint !== fingerprint || occurrence.sourceRevision !== 1 ||
      receipt.sourceFingerprint !== fingerprint || receipt.deferredChildCount ||
      receipt.satisfiedKeys.length !== receipt.expectedKeys.length) return;
  const source = await ctx.db.get(occurrence.sourceDocumentId);
  if (!source || source.processingLeaseOwner || source.processingStatus !== "completed" ||
      source.sourceRevision !== 1 || source.analysisRevision !== 1 || source.analysisResultJson !== event.rawExtractionJson ||
      source.canonicalSourceUrl !== event.canonicalSourceUrl || source.postedAt !== event.sourcePostedAt ||
      source.caption !== event.sourceCaption || source.handle !== fields.sourceGroundingInstagramHandle ||
      buildInstagramSourceOccurrenceFingerprint(source) !== fingerprint) return;
  if (reviewedExclusion(event)) return exclusion(ctx, event, receipt);
  if (source.handle === "voxbluesclub" && event.date === "2027-02-17" && event.dateEvidenceText === "Četvrtak 17.12" &&
      event.sourcePostedAt === "2026-12-15T17:56:25.000Z" && event.sourceConflictFields?.join() === "date" &&
      event.sourceCaption.includes("U četvrtak 17.2.") && event.artists.join() === "Goran Stojković,Ivan Čukić") {
    const other = await ctx.db.get("j57c06507cz1yd81hh8texc1mn8m7p41" as Id<"events">);
    if (other && other.status === "approved" && !other.reviewedDuplicateOf && other.date === "2026-12-17" &&
        other.venueInstagramHandle === source.handle && other.venueId && other.venueId === event.venueId &&
        other.canonicalSourceUrl === "https://www.instagram.com/p/Dg-GmH_oaHs/" &&
        other.dateEvidenceText === "ČET 17.12." && other.artists.join() === event.artists.join())
      return { event, other, reason: "already_listed_december_show" };
  }
  if (event.time !== "TBD" || event.sourceConflictFields?.length) return;
  if (source.handle === "jugoslovenskakinoteka" && event.date === "2027-02-27" && event.title === "A1 Kinoteka Maraton" &&
      event.dateEvidenceText === "10. januar — 27. februar 2027." && event.venueId && !event.artists.length) {
    const rows = await ctx.db.query("events").withIndex("by_venueId_status_date", q =>
      q.eq("venueId", event.venueId!).eq("status", "approved").eq("date", event.date)).take(3);
    if (rows.length === 2 && rows.every(r => r.instagramPostId === event.instagramPostId && r.title === "Sećerna vodica" &&
        r.publicationState === "publishable" && !r.reviewedDuplicateOf && r.timeStatus === "confirmed" &&
        receipt.satisfiedOccurrences.some(item => item.eventId === r._id)) &&
        rows.map(r => r.time).sort().join() === "17:00,19:00") {
      return { event, other: rows.find(r => r.time === "17:00")!, reason: "marathon_header" };
    }
  }
  if (event.canonicalSourceUrl === cinemaReview.post && !event.venueId && !event.venue &&
      event.date === cinemaReview.date && event.title === cinemaReview.title && !event.artists.length &&
      event.sourceCaption.includes("samurajski filmovi od 21. do 24. januara")) {
    const venue = await resolveVenueForWrite(ctx, cinemaReview.venue);
    const raw = read(event.rawExtractionJson);
    const row = Array.isArray(raw.schedule_entries) && raw.schedule_entries[0];
    const normalized = { ...fields, normalizedVenue: cinemaReview.venue, reviewedScreening: cinemaReview };
    if (venue.resolution.status === "resolved" && venue.venueFields.venueInstagramHandle === cinemaReview.handle &&
        row?.date_evidence && reviewedScreeningDay(event.date, normalized, raw, row, row.date_evidence)) {
      const patch = { ...venue.venueFields, venue: cinemaReview.venue, normalizedFieldsJson: JSON.stringify(normalized) };
      return { event, patch, reason: "confirmed_screening" };
    }
  }
  if (source.handle !== "dolly.bell.sc" || !event.venueId || receipt.satisfiedKeys.length !== 1) return;
  const older = await ctx.db.get("j578x1z6rpt09n9h40867gx0v98k1bpp" as Id<"events">);
  if (!older || older.updatedAt !== 1795771297866 || !untouched(older) || older.publicationState !== "publishable" ||
      !isUpdatedBill(event, older) || !await complete(ctx, older)) return;
  const prior = await repo.loadAndAssertEventOccurrenceTopology(ctx, older._id);
  if (prior.links.length !== 2 || prior.currentOccurrences.length !== 2 ||
      new Set(prior.currentOccurrences.map(r => r.sourceDocumentId)).size !== 2) return;
  for (const item of prior.currentOccurrences) {
    const earlier = await ctx.db.get(item.sourceDocumentId);
    if (!earlier || earlier.handle !== source.handle || !earlier.postedAt || !source.postedAt ||
        earlier.postedAt >= source.postedAt || !earlier.caption?.includes("Milentija Popovića 9, Beograd") ||
        !["https://www.instagram.com/p/DgNDg2MJZ3T/", "https://www.instagram.com/p/DhLJnMDqDAb/"].includes(earlier.canonicalSourceUrl ?? "") ||
        item.occurrenceDateKey !== event.date || item.venueId !== event.venueId ||
        buildInstagramSourceOccurrenceFingerprint(earlier) !== item.sourceFingerprint) return;
  }
  return { event, older, reason: "newer_branch_bill" };
}

function summary(p: Awaited<ReturnType<typeof plan>>) {
  if (!p) return { reason: "no_reviewed_decision", count: 0 };
  return { reason: p.reason, count: "group" in p ? p.group.length : 1,
    ...("other" in p && p.other ? { target: p.other._id } : {}) };
}

async function finish(ctx: MutationCtx, row: Event, reason: string) {
  const hold = await ctx.db.query("automaticApprovalHolds").withIndex("by_event", q => q.eq("eventId", row._id)).unique();
  if (hold?.leaseOwner) throw Error("Active moderation lease");
  if (hold) await ctx.db.patch(hold._id, { status: "resolved", expectedUpdatedAt: row.updatedAt,
    lastRepairReason: reason, updatedAt: Date.now() });
}

async function represent(ctx: MutationCtx, copy: Event, target: Event, reason: string) {
  await ctx.db.patch(copy._id, { ...beforeModerationStatusChange(copy, "approved"), status: "approved",
    reviewedDuplicateOf: target._id, updatedAt: nextEventUpdatedAt(copy.updatedAt) });
  const bookmarks = await reassignSavedEventReferences(ctx, copy._id, target._id);
  await refreshEventPublicationStates(ctx, [copy._id]);
  const after = await ctx.db.get(copy._id);
  if (!after || after.publicationState !== "hidden" || !await complete(ctx, after)) throw Error("Lost hidden source proof");
  await finish(ctx, after, reason);
  await writeEventAuditLog(ctx, copy._id, "reviewed_programme_reference", { actor, patch: {
    reason, target: target._id, targetDate: target.date, source: copy.canonicalSourceUrl, bookmarks,
    bookmark: programmeBookmark(copy, after.updatedAt, target) } });
}

export const preview = internalQuery({ args, returns, handler: async (ctx, input) => summary(await plan(ctx, input)) });
export const apply = internalMutation({ args, returns, handler: async (ctx, input) => {
  const p = await plan(ctx, input);
  if (!p) return summary(p);
  const { event, reason } = p;
  if ("group" in p) {
    // Rejection alone leaves an invalid representative in the receipt.
    // Retire only a whole verified set of false calendar associations. Keep
    // every raw post, superseded occurrence, event and former link in audit.
    const receipt = p.group[0].topology.receipts[0];
    for (const { row, topology } of p.group) {
      const options = { topologyEpochVerified: true };
      const links = await repo.removeLegacyBindingsForDeletedEvent(ctx, row._id, options);
      if (links.linkCount !== 1 || links.retiredOccurrenceKeys[0] !== row.sourceOccurrenceKey ||
          await repo.supersedeAndDetachEvent(ctx, row._id, { ...options, preparedTopology: topology }) !== 1)
        throw Error("Unverified association");
      const updatedAt = nextEventUpdatedAt(row.updatedAt);
      await ctx.db.patch(row._id, { ...beforeModerationStatusChange(row, "rejected"), status: "rejected",
        moderationNote: reason, updatedAt });
      await finish(ctx, { ...row, updatedAt }, reason);
      await writeEventAuditLog(ctx, row._id, "reviewed_programme_excluded", { actor,
        patch: { reason, previousStatus: row.status, previousLink: topology.links[0], receipt: receipt._id } });
    }
    const current = await ctx.db.get(receipt._id);
    if (!current || current.satisfiedKeys.length || current.expectedKeys.length || current.deferredChildCount)
      throw Error("Unexpected remaining association");
    await refreshEventPublicationStates(ctx, p.group.map(item => item.row._id));
  } else if (p.other) {
    await represent(ctx, event, p.other, reason);
  } else {
    if (p.older) await represent(ctx, p.older, event, reason);
    if (p.patch) {
      const candidate = { ...event, ...p.patch };
      if (!(await rebindCanonicalVenueProvenance(ctx, event, candidate)).topologyMutated) throw Error("Unbound screening");
      await ctx.db.patch(event._id, { ...p.patch, ...buildEventOccurrenceIndexPatch(candidate),
        updatedAt: nextEventUpdatedAt(event.updatedAt) });
    }
    const current = await ctx.db.get(event._id);
    if (!current || current.status !== "pending") throw Error("Changed listing");
    const check = await evaluateAutomaticUniqueApproval(ctx, current);
    if (!check.approval) throw Error("Publication blocked: " + check.diagnostic.holdReason);
    const saved = await persistAutomaticUniqueApproval(ctx, current, check.approval);
    if (saved.publicationState !== "publishable") throw Error("Not publishable");
    await finish(ctx, saved, reason);
    await writeEventAuditLog(ctx, saved._id, "reviewed_programme_verified", { actor,
      patch: { reason, ...(p.older ? { prior: p.older._id } : { screening: cinemaReview }) } });
  }
  return summary(p);
} });
