import type { Doc, Id } from "../_generated/dataModel";
import { makeFunctionReference } from "convex/server";
import type { MutationCtx } from "../_generated/server";
import { hasNamedPendingVenueEvidence } from "./eventRepairs/namedPendingVenue";
import { recheckNamedVenue } from "./namedPendingVenueApproval";
import { repairAutomaticVenueAlias } from "./autonomousVenueRepair";
import { repairPendingBenignSourceConflictHandler } from "./eventRepairs/pendingBenignSourceConflicts";

export type AutomaticRepairDiagnostic = {
  expectedUpdatedAt: number;
  holdReason: string;
  repairCategory: string;
  sourcePostId: Id<"scrapedPosts"> | null;
  sourceRevision: number | null;
  sourceProofReason?: string | null;
};
const RETRY_MS = 15 * 60_000;
const MAX_REPAIRS_PER_SOURCE_GENERATION = 3;

export async function attemptAutomaticPendingRepair(
  ctx: MutationCtx, event: Doc<"events">, diagnostic: AutomaticRepairDiagnostic,
): Promise<{ repaired: boolean; repairReason: string; queued: boolean; approved?: boolean }> {
  const now = Date.now();
  const rows = await ctx.db.query("automaticApprovalHolds").withIndex("by_event", (q) => q.eq("eventId", event._id)).take(2);
  if (rows.length > 1) throw new Error("Automatic approval hold is not unique.");
  const previous = rows[0];
  const sameSource = previous?.sourcePostId === (diagnostic.sourcePostId ?? undefined) &&
    previous?.sourceRevision === (diagnostic.sourceRevision ?? undefined);
  const attempts = sameSource ? previous?.repairAttemptCount ?? 0 : 0;
  if (previous && sameSource && previous.expectedUpdatedAt === event.updatedAt && previous.holdReason === diagnostic.holdReason &&
      ((previous.leaseExpiresAt ?? 0) > now || previous.nextRetryAt > now)) {
    return { repaired: false, repairReason: previous.lastRepairReason ?? "retry_backoff", queued: previous.status === "queued" };
  }
  let repaired = false;
  let repairReason = diagnostic.holdReason;
  let queued = false;
  let attempted = false;
  let approved = false;
  if (attempts < MAX_REPAIRS_PER_SOURCE_GENERATION) {
    if (diagnostic.holdReason === "persisted_source_policy_failed" && hasNamedPendingVenueEvidence(event)) {
      const result = await recheckNamedVenue(ctx, { id: event._id, expectedUpdatedAt: event.updatedAt });
      approved = result.outcome === "approved";
      repaired = approved;
      repairReason = result.reason;
      attempted = true;
    } else if (diagnostic.repairCategory === "certified_venue_rebind") {
      const result = await repairAutomaticVenueAlias(ctx, event);
      repaired = result.repaired; repairReason = result.reason; attempted = true;
    } else if (diagnostic.repairCategory === "source_conflict_review") {
      const result = await repairPendingBenignSourceConflictHandler(ctx, { id: event._id, expectedUpdatedAt: event.updatedAt, actor: "service:autonomous-moderation" });
      repaired = result.outcome === "repaired"; repairReason = result.reason; attempted = true;
      queued = !repaired && diagnostic.sourcePostId !== null;
    } else if (["saved_source_reprocess", "source_binding_repair", "occurrence_completion"].includes(diagnostic.repairCategory) && diagnostic.sourcePostId) {
      const source = await ctx.db.get(diagnostic.sourcePostId);
      queued = Boolean(source && (source.sourceRevision ?? 1) === diagnostic.sourceRevision &&
        source.analysisRevision === diagnostic.sourceRevision && source.analysisContractVersion === "event_evidence_v2" &&
        source.analysisResultJson && source.processingOutcome !== "openai_transport_ambiguous" && source.processingOutcome !== "source_media_partial" &&
        source.processingOutcome !== "terminal_permanent_failure" &&
        !(source.processingStatus === "processing" && (source.processingLeaseExpiresAt ?? 0) > now));
      repairReason = queued ? "cached_source_recovery_queued" : "current_cached_source_required";
    }
  } else repairReason = "repair_attempt_limit";
  const current = repaired ? await ctx.db.get(event._id) : event;
  // The representative may have been approved after this source arrived.
  // Reconsider genuine overlaps under the existing per-source backoff.
  if (!repaired && !queued && (diagnostic.holdReason === "duplicate_same_occurrence" ||
    diagnostic.holdReason === "ambiguous_same_date_occurrence") && diagnostic.sourcePostId) {
    await ctx.scheduler?.runAfter(0, makeFunctionReference<"mutation", {
      id: Id<"events">; expectedUpdatedAt: number;
    }>("internal/programmeSync:reconcile"), { id: event._id, expectedUpdatedAt: event.updatedAt });
  }
  // Row resolution may need a second cohort read. Keep it out of the
  // batch transaction. Each job re-reads the immutable source and version,
  // so the first successful fix invalidates all other jobs for that row.
  if (!repaired && event.status === "pending" && event.instagramPostId && event.sourceOccurrenceKey &&
      event.reviewedAt === undefined && event.reviewedBy === undefined && !event.moderationNote &&
      diagnostic.expectedUpdatedAt === event.updatedAt && !event.reviewedDuplicateOf) {
    const schedule = async (path: string, delay: number) => ctx.scheduler?.runAfter(delay,
      makeFunctionReference<"mutation", { id: Id<"events">; expectedUpdatedAt: number }>(path),
      { id: event._id, expectedUpdatedAt: event.updatedAt });
    const conflict = diagnostic.repairCategory === "source_conflict_review";
    if (conflict) await schedule("internal/preciseConflict:apply", 100);
    if (conflict || diagnostic.repairCategory === "certified_venue_rebind" ||
        diagnostic.holdReason === "persisted_source_policy_failed")
      await schedule("internal/scheduleVenueRepair:apply", 250);
    if (!conflict && ["duplicate_same_occurrence", "ambiguous_same_date_occurrence", "ineligible_source_policy",
      "source_proof_incomplete", "persisted_source_policy_failed", "venue_identity_requires_rebind",
      "structured_source_attestation_invalid", "automatic_source_attestation_invalid"].includes(diagnostic.holdReason))
      await schedule("internal/programmeDecisions:apply", 500);
  }
  const value = { eventId: event._id, expectedUpdatedAt: current?.updatedAt ?? event.updatedAt,
    holdReason: diagnostic.holdReason, repairCategory: diagnostic.repairCategory,
    sourcePostId: diagnostic.sourcePostId ?? undefined, sourceRevision: diagnostic.sourceRevision ?? undefined,
    diagnosticJson: JSON.stringify(diagnostic), status: repaired ? "resolved" as const : queued ? "queued" as const : "held" as const,
    repairAttemptCount: attempts + (attempted && (repaired || diagnostic.holdReason === "persisted_source_policy_failed") ? 1 : 0), lastRepairReason: repairReason,
    nextRetryAt: now + RETRY_MS, leaseOwner: undefined, leaseExpiresAt: undefined,
    observedAt: now, updatedAt: now };
  if (previous) await ctx.db.patch(previous._id, value);
  else await ctx.db.insert("automaticApprovalHolds", { ...value, createdAt: now });
  return { repaired, repairReason, queued, ...(approved ? { approved } : {}) };
}
