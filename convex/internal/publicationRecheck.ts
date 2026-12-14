import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { prepareUpcomingVenueRepair, persistUpcomingVenueRepair } from "./eventRepairs/upcomingVenueRepairs";
import { recheckPublicationReceipt } from "./eventRepairs/approvedPublicationRepairs";
import { withNovember2026ReadCache } from "./eventRepairs/reviewedNovember2026Repairs";
import { canRecheck } from "./eventRepairs/publicationEligibility";

export { canRecheck };

const options = { id: v.id("events"), version: v.number() };
const pageArgs = { day: v.string(), cursor: v.union(v.null(), v.string()), startedAt: v.optional(v.number()) };
const HOUR = 3_600_000;
const LOOKBACK = 90 * 60_000;

export function dueForReview(event: Doc<"events">, startedAt: number, directoryChanged: boolean) {
  if (event.date === getBelgradeDayKey(startedAt) || event.updatedAt >= startedAt - LOOKBACK) return true;
  if (event.publicationReason === "venue_unresolved" && directoryChanged) return true;
  // Rotate untouched rows through twelve hourly runs so indirect evidence changes are still picked up.
  let hash = 0;
  for (const ch of event._id) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0;
  return hash % 12 === Math.floor(startedAt / HOUR) % 12;
}

export const candidates = internalQuery({
  args: pageArgs,
  returns: v.object({ items: v.array(v.object(options)), next: v.union(v.null(), v.string()) }),
  handler: async (ctx, { day, cursor, startedAt = Date.now() }) => {
    const batch = await ctx.db.query("events").withIndex("by_publicationState_date", q =>
      q.eq("publicationState", "pending_verification").gte("date", day)).paginate({ cursor, numItems: 8 });
    if (batch.pageStatus === "SplitRequired" || (!batch.isDone && (!batch.continueCursor || batch.continueCursor === cursor))) {
      throw new Error("Cannot advance publication review cursor.");
    }
    const held = batch.page.filter(row => canRecheck(row));
    const since = startedAt - LOOKBACK;
    const directoryChanged = held.some(row => row.publicationReason === "venue_unresolved") && Boolean(
      await ctx.db.query("venueIdentities").withIndex("by_updatedAt", q => q.gte("updatedAt", since)).first() ||
      await ctx.db.query("venues").withIndex("by_updatedAt", q => q.gte("updatedAt", since)).first()
    );
    return { items: held.filter(row => dueForReview(row, startedAt, directoryChanged))
      .map(row => ({ id: row._id, version: row.updatedAt })),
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
      prepared = await prepareUpcomingVenueRepair(withNovember2026ReadCache(ctx), { id, expectedUpdatedAt: version });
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
    const { day, cursor, depth, startedAt = Date.now() } = continuation ?? { day: getBelgradeDayKey(), cursor: null, depth: 0 };
    const refs = internal.internal.publicationRecheck;
    const { items, next }: Page = await ctx.runQuery(refs.candidates, { day, cursor, startedAt });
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
    if (next) await ctx.scheduler.runAfter(1500, refs.sweep, { continuation: { day, cursor: next, depth: depth + 1, startedAt } });
    return { examined: items.length, published, errors, continued: !!next };
  },
});
