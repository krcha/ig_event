import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { getEventTimeSortMinutes } from "../../lib/events/event-time";
import { isCrossPostCampaignLineageEvent } from "../../lib/events/cross-post-campaign-aggregate-attestation";
import { prepareUpcomingVenueRepair, persistUpcomingVenueRepair } from "./eventRepairs/upcomingVenueRepairs";
import { recheckPublicationReceipt } from "./eventRepairs/approvedPublicationRepairs";

const options = { id: v.id("events"), version: v.number() };
const pageArgs = { day: v.string(), cursor: v.union(v.null(), v.string()) };
const allowed = new Set(["venue_unresolved", "occurrence_incomplete", "canonical_source_grounding_missing"]);

export function canRecheck(event: Doc<"events">, now = Date.now()) {
  if (event.status !== "approved" || event.publicationState !== "pending_verification" ||
    !allowed.has(event.publicationReason ?? "") || event.sourceConflictFields?.length ||
    isCrossPostCampaignLineageEvent(event) || !/^\d{4}-\d{2}-\d{2}$/.test(event.date)) return false;
  const date = new Date(event.date + "T12:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== event.date) return false;
  const day = getBelgradeDayKey(now);
  if (event.date !== day) return event.date > day;
  const start = getEventTimeSortMinutes(event.time);
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Belgrade", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
  }).format(now);
  const [hour, minute] = local.split(":").map(Number);
  return start !== null && start > hour * 60 + minute;
}

export const candidates = internalQuery({
  args: pageArgs,
  returns: v.object({ items: v.array(v.object(options)), next: v.union(v.null(), v.string()) }),
  handler: async (ctx, { day, cursor }) => {
    const batch = await ctx.db.query("events").withIndex("by_publicationState_date", q =>
      q.eq("publicationState", "pending_verification").gte("date", day)).paginate({ cursor, numItems: 8 });
    if (batch.pageStatus === "SplitRequired" || (!batch.isDone && (!batch.continueCursor || batch.continueCursor === cursor))) {
      throw new Error("Cannot advance publication review cursor.");
    }
    return { items: batch.page.filter(row => canRecheck(row)).map(row => ({ id: row._id, version: row.updatedAt })),
      next: batch.isDone ? null : batch.continueCursor };
  },
});

export const recheck = internalMutation({
  args: options, returns: v.boolean(),
  handler: async (ctx, { id, version }) => {
    const event = await ctx.db.get(id);
    if (!event || event.updatedAt !== version || !canRecheck(event)) return false;
    if (event.publicationReason !== "venue_unresolved") return recheckPublicationReceipt(ctx, id, canRecheck);
    let prepared;
    try {
      prepared = await prepareUpcomingVenueRepair(ctx, { id, expectedUpdatedAt: version });
    } catch (error) {
      if (error instanceof ConvexError) return false;
      throw error;
    }
    await persistUpcomingVenueRepair(ctx, prepared, "system:publication-recheck");
    return true;
  },
});

type Summary = { examined: number; published: number; errors: number; continued: boolean };
type Page = { items: { id: Id<"events">; version: number }[]; next: string | null };

export const sweep = internalAction({
  args: { continuation: v.optional(v.object({ ...pageArgs, depth: v.number() })) },
  returns: v.object({ examined: v.number(), published: v.number(), errors: v.number(), continued: v.boolean() }),
  handler: async (ctx, { continuation }): Promise<Summary> => {
    const { day, cursor, depth } = continuation ?? { day: getBelgradeDayKey(), cursor: null, depth: 0 };
    const refs = internal.internal.publicationRecheck;
    const { items, next }: Page = await ctx.runQuery(refs.candidates, { day, cursor });
    let published = 0, errors = 0;
    for (const item of items) {
      try {
        if (await ctx.runMutation(refs.recheck, item)) published++;
      } catch {
        // A rejected write must roll back independently of the rest of this page.
        errors++;
      }
    }
    if (errors) console.warn("Publication recheck transaction failures", { errors, depth });
    if (next && depth >= 499) throw new Error("Publication review exceeded 500 pages.");
    if (next) await ctx.scheduler.runAfter(1500, refs.sweep, { continuation: { day, cursor: next, depth: depth + 1 } });
    return { examined: items.length, published, errors, continued: !!next };
  },
});
