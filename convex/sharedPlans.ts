import { v } from "convex/values";
import { addDaysToDateKey, getPublicTodayKey } from "../lib/events/public-date";
import { MAX_PLAN_EVENTS, validPlanDate, validPlanIds } from "../lib/user-library/shared-plan-store";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requireAdminOrServiceSecret } from "./authz";
import { isEventPubliclyVisible } from "./publicationPolicy";

const digest = /^[0-9a-f]{64}$/;
const result = v.union(
  v.literal("invalid"), v.literal("unavailable"), v.literal("limited"),
  v.literal("forbidden"), v.literal("stale"),
  v.object({ date: v.string(), ids: v.array(v.id("events")), version: v.number(), canEdit: v.boolean() }),
);

async function requireService(ctx: QueryCtx | MutationCtx, secret: string) {
  const auth = await requireAdminOrServiceSecret(ctx, secret);
  if (auth.kind !== "service") throw new Error("Service authorization required.");
}

async function findPlan(ctx: QueryCtx | MutationCtx, tokenHash: string) {
  if (!digest.test(tokenHash)) return null;
  const plan = await ctx.db.query("sharedPlans").withIndex("by_viewHash", q => q.eq("viewHash", tokenHash)).unique()
    ?? await ctx.db.query("sharedPlans").withIndex("by_editHash", q => q.eq("editHash", tokenHash)).unique();
  if (!plan || plan.expiresOn <= getPublicTodayKey()) return null;
  return { date: plan.date, ids: plan.ids, version: plan.version, canEdit: plan.editHash === tokenHash, key: plan._id };
}

async function publicIds(ctx: MutationCtx, date: string, ids: string[]) {
  const options = {
    venueCache: new Map(),
    sourceCache: { posts: new Map(), representatives: new Map(), receipts: new Map() },
  };
  const validated: Id<"events">[] = [];
  for (const value of ids) {
    const id = ctx.db.normalizeId("events", value);
    if (!id) return null;
    const event = await ctx.db.get(id);
    if (!event || event.date !== date || !await isEventPubliclyVisible(ctx, event, options)) return null;
    validated.push(id);
  }
  return validated;
}

export const create = mutation({
  args: {
    serviceSecret: v.string(), date: v.string(), ids: v.array(v.string()),
    creatorDigest: v.string(), viewHash: v.string(), editHash: v.string(),
  },
  returns: result,
  handler: async (ctx, { serviceSecret, date, ids, creatorDigest, viewHash, editHash }) => {
    await requireService(ctx, serviceSecret);
    const today = getPublicTodayKey();
    if (!validPlanDate(date) || date < today || !validPlanIds(ids) || viewHash === editHash ||
        ![creatorDigest, viewHash, editHash].every(value => digest.test(value))) return "invalid" as const;
    const recent = await ctx.db.query("sharedPlans").withIndex("by_creatorDigest", q =>
      q.eq("creatorDigest", creatorDigest).gte("_creationTime", Date.now() - 3_600_000)).take(20);
    if (recent.length >= 20) return "limited" as const;
    const approved = await publicIds(ctx, date, ids);
    if (!approved) return "unavailable" as const;

    // Reads enforce expiry immediately. Reclaim a bounded batch as new plans arrive.
    const expired = await ctx.db.query("sharedPlans")
      .withIndex("by_expiresOn", q => q.lte("expiresOn", today)).take(8);
    for (const row of expired) await ctx.db.delete(row._id);
    const plan = { date, ids: approved, version: 1 };
    await ctx.db.insert("sharedPlans", {
      ...plan, viewHash, editHash, creatorDigest, expiresOn: addDaysToDateKey(date, 7),
    });
    return { ...plan, canEdit: true };
  },
});

export const read = query({
  args: { serviceSecret: v.string(), tokenHash: v.string() },
  returns: result,
  handler: async (ctx, { serviceSecret, tokenHash }) => {
    await requireService(ctx, serviceSecret);
    const plan = await findPlan(ctx, tokenHash);
    if (!plan) return "unavailable" as const;
    const { date, ids, version, canEdit } = plan;
    return { date, ids, version, canEdit };
  },
});

export const change = mutation({
  args: {
    serviceSecret: v.string(), tokenHash: v.string(), action: v.union(v.literal("add"), v.literal("remove")),
    id: v.string(), version: v.number(),
  },
  returns: result,
  handler: async (ctx, { serviceSecret, tokenHash, action, id, version }) => {
    await requireService(ctx, serviceSecret);
    const plan = await findPlan(ctx, tokenHash);
    if (!plan) return "unavailable" as const;
    if (!plan.canEdit) return "forbidden" as const;
    if (plan.version !== version) return "stale" as const;
    const eventId = ctx.db.normalizeId("events", id);
    if (!eventId) return "invalid" as const;
    const { date } = plan;
    let ids = plan.ids;
    if (action === "add" && !ids.includes(eventId)) {
      if (ids.length >= MAX_PLAN_EVENTS) return "limited" as const;
      if (!await publicIds(ctx, date, [eventId])) return "unavailable" as const;
      ids = [...ids, eventId];
    } else if (action === "remove" && ids.includes(eventId)) {
      // Even a withdrawn listing must remain removable from a plan.
      ids = ids.filter(value => value !== eventId);
    }
    if (ids !== plan.ids) {
      version += 1;
      await ctx.db.patch(plan.key, { ids, version });
    }
    return { date, ids, version, canEdit: true };
  },
});
