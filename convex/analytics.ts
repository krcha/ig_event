import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireViewerIdentity } from "./authz";
import { travelStages } from "../lib/analytics/travel-metrics";
import { analyticsEventFields, analyticsGroup, analyticsReport, travelStage, travelReportRow } from "./analyticsValidators";
import { isAnalyticsOwner } from "../lib/analytics/access";
import { addTravelTiming, isTravelMeasurement, summarizeTravelTimings } from "../lib/analytics/travel-metrics";
import { createAnalyticsReport } from "../lib/analytics/aggregate";
import { ANALYTICS_RETENTION_DAYS, DAY_MS, getAnalyticsRange, localDay, shiftDay, isPublicAnalyticsPath, type AnalyticsEvent } from "../lib/analytics/model";

export const record = mutation({
  args: { serviceSecret: v.string(), event: v.object(analyticsEventFields) },
  returns: v.null(),
  handler: async (ctx, { serviceSecret, event }) => {
    const expected = process.env.CRON_SECRET?.trim();
    if (!expected || serviceSecret !== expected) throw new Error("Analytics collection is not authorized.");
    if (!isPublicAnalyticsPath(event.path) || Object.values(event).some((value) => typeof value === "string" && value.length > 500)) {
      throw new Error("Invalid analytics event.");
    }
    const now = Date.now();
    if (!Number.isFinite(event.at) || Math.abs(now - event.at) > 60_000) throw new Error("Invalid event timestamp.");
    const duplicate = await ctx.db.query("analyticsEvents").withIndex("by_eventId", (q) => q.eq("eventId", event.eventId)).first();
    if (duplicate) return null;
    const recent = await ctx.db.query("analyticsEvents")
      .withIndex("by_visitorId_at", (q) => q.eq("visitorId", event.visitorId).gte("at", now - 60_000)).take(60);
    if (recent.length >= 60) return null;
    await ctx.db.insert("analyticsEvents", event);
    return null;
  },
});

const PAGE_SIZE = 2_000;

export const readPage = internalQuery({
  args: { from: v.number(), to: v.number(), paginationOpts: paginationOptsValidator },
  returns: v.object({ events: v.array(v.object(analyticsEventFields)), cursor: v.string(), done: v.boolean() }),
  handler: async (ctx, args) => {
    const options = {
      ...args.paginationOpts,
      numItems: Math.min(args.paginationOpts.numItems, PAGE_SIZE),
      maximumBytesRead: 1_500_000,
    };
    const result = await ctx.db.query("analyticsEvents")
      .withIndex("by_at", (q) => q.gte("at", args.from).lt("at", args.to))
      .paginate(options);
    return {
      events: result.page.map(({ _id, _creationTime, ...event }) => { void _id; void _creationTime; return event; }),
      cursor: result.continueCursor, done: result.isDone,
    };
  },
});

export const report = action({
  args: { start: v.string(), end: v.string(), group: analyticsGroup },
  returns: analyticsReport,
  handler: async (ctx, args) => {
    const identity = await requireViewerIdentity(ctx);
    if (!isAnalyticsOwner(identity.subject, process.env)) throw new Error("Analytics owner access required.");
    const now = Date.now();
    const accumulator = createAnalyticsReport(args.start, args.end, args.group, now);
    const { range } = accumulator;
    let read = 0;
    const readWindow = async (from: number, to: number) => {
      let cursor: string | null = null;
      for (let page = 0; page < 250; page++) {
        const result: { events: AnalyticsEvent[]; cursor: string; done: boolean } = await ctx.runQuery(internal.analytics.readPage, {
          from, to, paginationOpts: { cursor, numItems: PAGE_SIZE },
        });
        read += result.events.length;
        if (read > 100_000) throw new Error("This range contains too much traffic. Choose a shorter date range.");
        accumulator.add(result.events);
        if (result.done) return;
        cursor = result.cursor;
      }
      throw new Error("This range contains too much traffic. Choose a shorter date range.");
    };
    // Read only the comparable portion of the previous period. The live hour
    // may span midnight or sit entirely outside a historical report.
    const liveFrom = now - 3_600_000;
    const currentFrom = Math.min(range.from, liveFrom);
    await Promise.all([
      readWindow(range.previousFrom, Math.min(range.previousTo, currentFrom)),
      readWindow(currentFrom, range.to),
      ...(range.to < now + 1 ? [readWindow(Math.max(range.to, liveFrom), now + 1)] : []),
    ]);
    return accumulator.result();
  },
});

export const cleanup = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const expired = await ctx.db.query("analyticsEvents")
      .withIndex("by_at", (q) => q.lt("at", Date.now() - ANALYTICS_RETENTION_DAYS * DAY_MS)).take(500);
    for (const row of expired) await ctx.db.delete(row._id);
    const oldDays = await ctx.db.query("travelDailyMetrics").withIndex("by_day_stage", q => q.lt("day", shiftDay(localDay(Date.now()), -ANALYTICS_RETENTION_DAYS + 1))).take(100);
    for (const row of oldDays) await ctx.db.delete(row._id);
    if (expired.length === 500 || oldDays.length === 100) await ctx.scheduler.runAfter(0, internal.analytics.cleanup, {});
    return null;
  },
});

export const recordTravel = mutation({
  args: { serviceSecret: v.string(), stage: travelStage, outcome: v.union(v.literal("ready"), v.literal("error"), v.literal("retry")), ms: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { serviceSecret, ...sample }) => {
    const expected = process.env.CRON_SECRET?.trim();
    if (!expected || expected !== serviceSecret) throw new Error("Analytics collection is not authorized.");
    const measurement = { kind: "travel", ...sample };
    if (!isTravelMeasurement(measurement)) throw new Error("Invalid travel measurement.");
    const day = localDay(Date.now());
    const row = await ctx.db.query("travelDailyMetrics").withIndex("by_day_stage", q => q.eq("day", day).eq("stage", sample.stage)).unique();
    const counts = { errors: row?.errors ?? 0, retries: row?.retries ?? 0, buckets: row?.buckets ?? [] };
    if (measurement.outcome === "ready") counts.buckets = addTravelTiming(counts.buckets, measurement.ms);
    else if (measurement.outcome === "error") counts.errors++;
    else counts.retries++;
    if (row) await ctx.db.patch(row._id, counts);
    else await ctx.db.insert("travelDailyMetrics", { day, stage: sample.stage, ...counts });
    return null;
  },
});

export const travelReport = query({
  args: { start: v.string(), end: v.string() },
  returns: v.array(travelReportRow),
  handler: async (ctx, { start, end }) => {
    const identity = await requireViewerIdentity(ctx);
    if (!isAnalyticsOwner(identity.subject, process.env)) throw new Error("Analytics owner access required.");
    if (getAnalyticsRange(start, end, "day").days > 31) throw new Error("Choose at most 31 days.");
    const rows = await ctx.db.query("travelDailyMetrics").withIndex("by_day_stage", q => q.gte("day", start).lte("day", end)).take(31 * travelStages.length);
    return summarizeTravelTimings(rows);
  },
});
