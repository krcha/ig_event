import { beforeModerationStatusChange } from "../../lib/domain/publication/policy";
import { evaluateAutomaticUniqueApproval, type AutomaticUniqueApprovalPreflight } from "./automaticUniqueApprovalPreflight";
import { attemptAutomaticPendingRepair } from "./autonomousModerationRepair";
import type { FunctionReference } from "convex/server";
import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "../_generated/server";
import {
  AUTOMATIC_UNIQUE_APPROVAL_POLICY_VERSION,
  AUTOMATIC_UNIQUE_APPROVAL_RULE,
  nextEventUpdatedAt,
} from "../../lib/events/event-update-precondition";
import { buildEventOccurrenceIndexPatch } from "../sourceOccurrences";
import {
  refreshCanonicalEventDerivedStates,
  writeEventAuditLog,
} from "../eventDomain/persistence";
import { isCanonicallyGroundedApprovedEvent } from "../publicEventGrounding";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";

const STATE_KEY = "automatic-unique-approval-v1" as const;
const PAGE_SIZE = 1;
const DEFAULT_MAX_PAGES = 15;
const MAX_PAGES = 300;
const COMPLETED_CYCLE_COOLDOWN_MS = 3 * 60 * 1_000;
const SYSTEM_ACTOR = "service:auto-unique";
const sweepPageReference =
  "internal/automaticUniqueApproval:sweepPage" as unknown as FunctionReference<
    "mutation",
    "internal",
    Record<string, never>,
    {
      approvedCount: number;
      blocked: boolean;
      cycleComplete: boolean;
      scannedCount: number;
    }
  >;

export async function persistAutomaticUniqueApproval(
  ctx: MutationCtx,
  event: Doc<"events">,
  preflight: NonNullable<AutomaticUniqueApprovalPreflight["approval"]>,
): Promise<Doc<"events">> {
  const { approved, nextCandidate } = preflight;
  await ctx.db.patch(event._id, {
    ...beforeModerationStatusChange(event, "approved"),
    ...approved.prepared.venuePatch,
    automaticUniqueApprovalPolicyVersion: AUTOMATIC_UNIQUE_APPROVAL_POLICY_VERSION,
    normalizedFieldsJson: nextCandidate.normalizedFieldsJson,
    ...buildEventOccurrenceIndexPatch(nextCandidate),
    status: "approved",
    updatedAt: nextEventUpdatedAt(event.updatedAt),
  });
  await refreshCanonicalEventDerivedStates(ctx, [event._id]);
  const persisted = await ctx.db.get(event._id);
  if (!persisted || !(await isCanonicallyGroundedApprovedEvent(ctx, persisted))) {
    throw new Error("Automatic unique approval failed final public source proof.");
  }
  await writeEventAuditLog(ctx, event._id, "approved", {
    actor: SYSTEM_ACTOR,
    patch: {
      policy: AUTOMATIC_UNIQUE_APPROVAL_RULE,
      sourceOccurrenceKey: event.sourceOccurrenceKey,
      ...(preflight.corroborating ? { corroboratingPendingSources: preflight.corroborating } : {}),
    },
  });
  const sync = "internal/programmeSync:reconcile" as unknown as FunctionReference<
    "mutation", "internal", { id: Doc<"events">["_id"]; expectedUpdatedAt?: number; checkNotices?: boolean }
  >;
  await ctx.scheduler?.runAfter(0, sync, { id: event._id, checkNotices: true });
  for (const other of preflight.corroborating ?? []) {
    await ctx.scheduler?.runAfter(100, sync, { id: other.eventId, expectedUpdatedAt: other.updatedAt });
  }
  return persisted;
}

export const recheckExactFuturePending = internalMutation({
  args: {
    id: v.id("events"), expectedUpdatedAt: v.number(), expectedDate: v.string(),
    sourcePostId: v.id("scrapedPosts"), sourceRevision: v.number(), sourceOccurrenceKey: v.string(),
  },
  returns: v.object({
    outcome: v.union(v.literal("approved"), v.literal("held"), v.literal("stale")),
    reason: v.string(),
  }),
  handler: async (ctx, args) => {
    if (!Number.isSafeInteger(args.expectedUpdatedAt) || !Number.isSafeInteger(args.sourceRevision) ||
        args.sourceRevision < 1 || !args.sourceOccurrenceKey.trim()) throw new Error("Exact source and event versions required.");
    const event = await ctx.db.get(args.id);
    if (!event || event.status !== "pending" || event.updatedAt !== args.expectedUpdatedAt ||
        event.date !== args.expectedDate || event.sourceOccurrenceKey !== args.sourceOccurrenceKey) {
      return { outcome: "stale" as const, reason: "event_changed" };
    }
    if (event.date <= getBelgradeDayKey()) return { outcome: "held" as const, reason: "future_day_required" };
    const { diagnostic, approval } = await evaluateAutomaticUniqueApproval(ctx, event);
    if (!approval) return { outcome: "held" as const, reason: diagnostic.holdReason };
    if (diagnostic.sourcePostId !== args.sourcePostId || diagnostic.sourceRevision !== args.sourceRevision) {
      return { outcome: "stale" as const, reason: "source_changed" };
    }
    if (diagnostic.conflictIds.length || approval.corroborating?.length) {
      return { outcome: "held" as const, reason: "representative_review_required" };
    }
    await persistAutomaticUniqueApproval(ctx, event, approval);
    return { outcome: "approved" as const, reason: "verified_unique_future_event" };
  },
});

export const approvePendingRepresentative = internalMutation({
  args: {
    id: v.id("events"), expectedUpdatedAt: v.number(),
    corroborating: v.array(v.object({ id: v.id("events"), expectedUpdatedAt: v.number() })),
  },
  returns: v.object({ outcome: v.union(v.literal("approved"), v.literal("already_approved"), v.literal("stale"), v.literal("held")), reason: v.string() }),
  handler: async (ctx, args) => {
    const ids = new Set(args.corroborating.map((row) => row.id));
    if (!Number.isSafeInteger(args.expectedUpdatedAt) || args.corroborating.length < 1 || args.corroborating.length > 3 ||
        ids.size !== args.corroborating.length || ids.has(args.id) || args.corroborating.some((row) => !Number.isSafeInteger(row.expectedUpdatedAt))) {
      throw new Error("One exact pending representative and 1-3 distinct corroborating versions are required.");
    }
    const event = await ctx.db.get(args.id);
    if (event?.status === "approved") return { outcome: "already_approved" as const, reason: "existing_approval_preserved" };
    if (!event || event.status !== "pending" || event.updatedAt !== args.expectedUpdatedAt) return { outcome: "stale" as const, reason: "representative_version_changed" };
    for (const row of args.corroborating) {
      const peer = await ctx.db.get(row.id);
      if (!peer || peer.status !== "pending" || peer.updatedAt !== row.expectedUpdatedAt) return { outcome: "stale" as const, reason: "corroborating_version_changed" };
    }
    const evaluation = await evaluateAutomaticUniqueApproval(ctx, event);
    if (!evaluation.approval) return { outcome: "held" as const, reason: evaluation.diagnostic.holdReason };
    const peers = evaluation.diagnostic.conflictIds;
    if (peers.length !== ids.size || !peers.every((id) => ids.has(id))) return { outcome: "held" as const, reason: "corroborating_group_changed" };
    await persistAutomaticUniqueApproval(ctx, event, evaluation.approval);
    return { outcome: "approved" as const, reason: "verified_pending_representative" };
  },
});

export const sweepPage = internalMutation({
  args: {},
  returns: v.object({
    approvedCount: v.number(),
    blocked: v.boolean(),
    cycleComplete: v.boolean(),
    scannedCount: v.number(),
  }),
  handler: async (ctx) => {
    const stateRows = await ctx.db
      .query("automaticUniqueApprovalState")
      .withIndex("by_key", (q) => q.eq("key", STATE_KEY))
      .take(2);
    if (stateRows.length > 1) {
      throw new Error("Automatic unique approval state is not a singleton.");
    }
    const state = stateRows[0] ?? null;
    if (
      state?.cursor === null &&
      state.lastCycleCompletedAt !== undefined &&
      Date.now() - state.lastCycleCompletedAt < COMPLETED_CYCLE_COOLDOWN_MS
    ) {
      const newestPending = await ctx.db
        .query("events")
        .withIndex("by_status", (q) => q.eq("status", "pending"))
        .order("desc")
        .take(1);
      if (
        newestPending.length === 0 ||
        newestPending[0]!._creationTime <= state.lastCycleCompletedAt
      ) {
        return { approvedCount: 0, blocked: false, cycleComplete: true, scannedCount: 0 };
      }
    }
    // Expired events can never pass automatic approval. Keep them out of the
    // hot sweep while preserving their evidence for explicit reviews. The old
    // creation-order cursor (or yesterday's date range) cannot be reused.
    const today = getBelgradeDayKey(Date.now());
    const prefix = "upcoming-v1:" + today + ":";
    const cursor = state?.cursor?.startsWith(prefix) ? state.cursor.slice(prefix.length) : null;
    const page = await ctx.db
      .query("events")
      .withIndex("by_status_date", (q) => q.eq("status", "pending").gte("date", today))
      .order("asc")
      .paginate({ cursor, numItems: PAGE_SIZE });
    if (page.pageStatus === "SplitRequired") {
      throw new Error("Automatic unique approval page requires a split.");
    }
    if (!page.isDone && (page.page.length === 0 || !page.continueCursor || page.continueCursor === cursor)) {
      throw new Error("Automatic unique approval pagination did not advance.");
    }

    let approvedCount = 0;
    let classificationErrorCount = 0;
    if (page.page.length > 0) {
      const event = page.page[0]!;
      const evaluation = await evaluateAutomaticUniqueApproval(ctx, event);
      if (evaluation.diagnostic.holdReason === "evaluation_error") classificationErrorCount = 1;
      const preflight = evaluation.approval;
      if (!preflight) {
        console.info("Automatic unique approval held", evaluation.diagnostic);
        const repair = await attemptAutomaticPendingRepair(ctx, event, evaluation.diagnostic);
        if (repair.approved) approvedCount = 1;
      }
      if (preflight) {
        await persistAutomaticUniqueApproval(ctx, event, preflight);
        approvedCount = 1;
      }
    }

    const now = Date.now();
    const cycleComplete = page.isDone;
    const nextCursor = cycleComplete ? null : prefix + page.continueCursor;
    if (state) {
      await ctx.db.patch(state._id, {
        cursor: nextCursor,
        completedCycles: state.completedCycles + (cycleComplete ? 1 : 0),
        scannedCount: state.scannedCount + page.page.length,
        approvedCount: state.approvedCount + approvedCount,
        classificationErrorCount:
          (state.classificationErrorCount ?? 0) + classificationErrorCount,
        ...(cycleComplete ? { lastCycleCompletedAt: now } : {}),
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("automaticUniqueApprovalState", {
        key: STATE_KEY,
        cursor: nextCursor,
        completedCycles: cycleComplete ? 1 : 0,
        scannedCount: page.page.length,
        approvedCount,
        classificationErrorCount,
        ...(cycleComplete ? { lastCycleCompletedAt: now } : {}),
        createdAt: now,
        updatedAt: now,
      });
    }
    return {
      approvedCount,
      blocked: false,
      cycleComplete,
      scannedCount: page.page.length,
    };
  },
});

export const sweepUntilDone = internalAction({
  args: { maxPages: v.optional(v.number()) },
  returns: v.object({
    approvedCount: v.number(),
    blocked: v.boolean(),
    cycleComplete: v.boolean(),
    pagesRun: v.number(),
    scannedCount: v.number(),
  }),
  handler: async (ctx, args) => {
    const maxPages = args.maxPages === undefined
      ? DEFAULT_MAX_PAGES
      : Math.max(1, Math.min(MAX_PAGES, Math.trunc(args.maxPages)));
    let approvedCount = 0;
    let scannedCount = 0;
    for (let pagesRun = 1; pagesRun <= maxPages; pagesRun += 1) {
      const result = await ctx.runMutation(sweepPageReference, {});
      approvedCount += result.approvedCount;
      scannedCount += result.scannedCount;
      if (result.blocked || result.cycleComplete) {
        return {
          approvedCount,
          blocked: result.blocked,
          cycleComplete: result.cycleComplete,
          pagesRun,
          scannedCount,
        };
      }
    }
    return {
      approvedCount,
      blocked: false,
      cycleComplete: false,
      pagesRun: maxPages,
      scannedCount,
    };
  },
});
