import { v } from "convex/values";
import { addDaysToDateKey, getPublicTodayKey } from "../lib/events/public-date";
import { CHECKIN_TTL_MS, checkinName, MAX_PLAN_EVENTS, MAX_PLAN_VOTERS, validPlanDate, validPlanIds } from "../lib/user-library/shared-plan-store";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requireAdminOrServiceSecret } from "./authz";
import { isEventPubliclyVisible } from "./publicationPolicy";

const digest = /^[0-9a-f]{64}$/;
const mode = v.union(v.literal("walk"), v.literal("votes"), v.literal("manual"));
const vote = v.union(v.literal(-1), v.literal(0), v.literal(1));
const result = v.union(
  v.literal("invalid"), v.literal("unavailable"), v.literal("limited"),
  v.literal("forbidden"), v.literal("stale"),
  v.object({
    date: v.string(), ids: v.array(v.id("events")), version: v.number(), canEdit: v.boolean(),
    mode: v.optional(mode), order: v.optional(v.array(v.id("events"))),
    firstId: v.optional(v.id("events")),
    votes: v.optional(v.record(v.id("events"), v.object({ up: v.number(), down: v.number(), mine: vote }))),
    checkins: v.optional(v.array(v.object({
      id: v.id("events"), name: v.string(), mine: v.boolean(), at: v.number(),
    }))),
  }),
);

type Plan = Pick<Doc<"sharedPlans">, "date" | "ids" | "version" | "order" | "mode" | "ballots" |
  "firstId" | "checkins" | "checkinCleanupAt">;
type Ballots = NonNullable<Plan["ballots"]>;
type Vote = -1 | 0 | 1;

// Always project the public fields explicitly. No participant hashes leave
// this module, and a view-only credential cannot probe personal choices.
function publicPlan(plan: Plan, canEdit: boolean, voterHash?: string) {
  const { date, ids, version, ballots = [] } = plan;
  const base = { date, ids, version, canEdit, ...(plan.firstId && { firstId: plan.firstId }) };
  if (!voterHash && !ballots.length && !plan.mode) return base;
  const votes: Record<string, { up: number; down: number; mine: Vote }> = {};
  for (const id of ids) votes[id] = { up: 0, down: 0, mine: 0 };
  for (const ballot of ballots) {
    const mine = canEdit && voterHash === ballot.voterHash;
    for (const id of ballot.up) {
      votes[id].up++;
      if (mine) votes[id].mine = 1;
    }
    for (const id of ballot.down) {
      votes[id].down++;
      if (mine) votes[id].mine = -1;
    }
  }
  const cutoff = Date.now() - CHECKIN_TTL_MS;
  const checkins = canEdit && voterHash ? plan.checkins?.filter(row => row.at > cutoff &&
    votes[row.id]?.up > votes[row.id]?.down).map(({ id, name, at, voterHash: owner }) =>
      ({ id, name, at, mine: owner === voterHash })) : undefined;
  return { ...base, votes, mode: plan.mode ?? "walk", ...(plan.mode === "manual" ? { order: plan.order } : {}),
    ...(checkins?.length ? { checkins } : {}) };
}

// One timer per plan, never containing a nickname, credential or voter identifier.
// Reads expire entries immediately even if the scheduler is running late.
export const expireCheckins = internalMutation({
  args: { planId: v.id("sharedPlans") },
  returns: v.null(),
  handler: async (ctx, { planId }): Promise<null> => {
    const plan = await ctx.db.get(planId);
    if (!plan) return null;
    const cutoff = Date.now() - CHECKIN_TTL_MS;
    const active = plan.checkins?.filter(row => row.at > cutoff) ?? [];
    const checkinCleanupAt = active.length ? Math.min(...active.map(row => row.at)) + CHECKIN_TTL_MS : undefined;
    await ctx.db.patch(planId, { checkinCleanupAt, checkins: active.length ? active : undefined,
      version: plan.version + Number(active.length !== (plan.checkins?.length ?? 0)) });
    if (checkinCleanupAt) await ctx.scheduler.runAt(checkinCleanupAt, internal.sharedPlans.expireCheckins, { planId });
    return null;
  },
});

function onRoute(ballots: Ballots, id: Id<"events">) {
  return ballots.reduce((net, row) => net + Number(row.up.includes(id)) - Number(row.down.includes(id)), 0) > 0;
}

function setVote(ballots: Ballots, voterHash: string, id: Id<"events">, value: Vote) {
  const voter = ballots.find(b => b.voterHash === voterHash);
  const current = voter?.up.includes(id) ? 1 : voter?.down.includes(id) ? -1 : 0;
  if (current === value) return ballots;
  const others = ballots.filter(b => b !== voter);
  const up = voter?.up.filter(event => event !== id) ?? [];
  const down = voter?.down.filter(event => event !== id) ?? [];
  if (value === 1) up.push(id);
  if (value === -1) down.push(id);
  if (up.length || down.length) others.push({ voterHash, up, down });
  return others;
}

function exactOrder(ids: string[], members: Id<"events">[]): ids is Id<"events">[] {
  if (ids.length !== members.length) return false;
  const remaining = new Set<string>(members);
  return ids.every(id => remaining.delete(id));
}

async function requireService(ctx: QueryCtx | MutationCtx, secret: string) {
  const auth = await requireAdminOrServiceSecret(ctx, secret);
  if (auth.kind !== "service") throw new Error("Service authorization required.");
}

async function findPlan(ctx: QueryCtx | MutationCtx, tokenHash: string) {
  if (!digest.test(tokenHash)) return null;
  const plan = await ctx.db.query("sharedPlans").withIndex("by_viewHash", q => q.eq("viewHash", tokenHash)).unique()
    ?? await ctx.db.query("sharedPlans").withIndex("by_editHash", q => q.eq("editHash", tokenHash)).unique();
  if (!plan || plan.expiresOn <= getPublicTodayKey()) return null;
  return plan;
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
    voterHash: v.optional(v.string()), mode: v.optional(v.literal("manual")),
    firstId: v.optional(v.string()),
  },
  returns: result,
  handler: async (ctx, { serviceSecret, date, ids, creatorDigest, viewHash, editHash, voterHash, mode, firstId }) => {
    await requireService(ctx, serviceSecret);
    const today = getPublicTodayKey();
    if (!validPlanDate(date) || date < today || !validPlanIds(ids) || viewHash === editHash ||
        (voterHash !== undefined && !digest.test(voterHash)) ||
        ![creatorDigest, viewHash, editHash].every(value => digest.test(value))) return "invalid" as const;
    const recent = await ctx.db.query("sharedPlans").withIndex("by_creatorDigest", q =>
      q.eq("creatorDigest", creatorDigest).gte("_creationTime", Date.now() - 3_600_000)).take(20);
    if (recent.length >= 20) return "limited" as const;
    const approved = await publicIds(ctx, date, ids);
    if (!approved) return "unavailable" as const;
    const first = approved.find(id => id === firstId);
    if (firstId !== undefined && (!first || !voterHash || mode === "manual")) return "invalid" as const;

    // Reads enforce expiry immediately. Reclaim a bounded batch as new plans arrive.
    const expired = await ctx.db.query("sharedPlans")
      .withIndex("by_expiresOn", q => q.lte("expiresOn", today)).take(8);
    for (const row of expired) await ctx.db.delete(row._id);
    const plan: Plan = { date, ids: approved, version: 1 };
    if (first) plan.firstId = first;
    if (mode === "manual") {
      plan.mode = mode;
      plan.order = approved;
    }
    if (voterHash) plan.ballots = [{ voterHash, up: approved, down: [] }];
    await ctx.db.insert("sharedPlans", {
      ...plan, viewHash, editHash, creatorDigest, expiresOn: addDaysToDateKey(date, 7),
    });
    return publicPlan(plan, true, voterHash);
  },
});

export const read = query({
  args: { serviceSecret: v.string(), tokenHash: v.string(), voterHash: v.optional(v.string()) },
  returns: result,
  handler: async (ctx, { serviceSecret, tokenHash, voterHash }) => {
    await requireService(ctx, serviceSecret);
    if (voterHash !== undefined && !digest.test(voterHash)) return "invalid" as const;
    const plan = await findPlan(ctx, tokenHash);
    if (!plan) return "unavailable" as const;
    return publicPlan(plan, plan.editHash === tokenHash, voterHash);
  },
});

export const change = mutation({
  args: {
    serviceSecret: v.string(), tokenHash: v.string(), version: v.number(), voterHash: v.optional(v.string()),
    action: v.union(v.literal("add"), v.literal("remove"), v.literal("vote"), v.literal("order"), v.literal("checkin")),
    checkin: v.optional(v.union(v.null(), v.object({ id: v.string(), name: v.string() }))),
    id: v.optional(v.string()), value: v.optional(vote), mode: v.optional(mode), ids: v.optional(v.array(v.string())),
    firstId: v.optional(v.string()),
  },
  returns: result,
  handler: async (ctx, { serviceSecret, tokenHash, action, id, version, voterHash, value, mode, ids, firstId, checkin }) => {
    await requireService(ctx, serviceSecret);
    if ((voterHash !== undefined && !digest.test(voterHash)) || !Number.isSafeInteger(version) || version < 1) {
      return "invalid" as const;
    }
    const plan = await findPlan(ctx, tokenHash);
    if (!plan) return "unavailable" as const;
    if (plan.editHash !== tokenHash) return "forbidden" as const;
    if (plan.version !== version) return "stale" as const;
    const patch: Partial<Plan> = {};
    const ballots = plan.ballots ?? [];
    const now = Date.now();
    let active = (plan.checkins ?? []).filter(row => row.at > now - CHECKIN_TTL_MS);
    if (action === "checkin") {
      if (!voterHash || checkin === undefined) return "invalid" as const;
      active = active.filter(row => row.voterHash !== voterHash);
      if (checkin) {
        const name = checkinName(checkin.name);
        const eventId = plan.ids.find(item => item === checkin.id);
        if (!name) return "invalid" as const;
        if (!eventId || !onRoute(ballots, eventId) || !await publicIds(ctx, plan.date, [eventId])) {
          return "unavailable" as const;
        }
        if (active.length >= MAX_PLAN_VOTERS) return "limited" as const;
        active.push({ voterHash, id: eventId, name, at: now });
        if (!plan.checkinCleanupAt) {
          patch.checkinCleanupAt = now + CHECKIN_TTL_MS;
          await ctx.scheduler.runAt(patch.checkinCleanupAt, internal.sharedPlans.expireCheckins, { planId: plan._id });
        }
      }
    } else if (action === "order") {
      if (!voterHash || !mode || !ids) return "invalid" as const;
      const first = plan.ids.find(item => item === firstId);
      if (firstId !== undefined && (!first || mode === "manual" || !onRoute(ballots, first))) return "invalid" as const;
      if (first !== plan.firstId) patch.firstId = first;
      if (mode === "manual") {
        if (!exactOrder(ids, plan.ids)) return "invalid" as const;
        if (plan.mode !== mode || ids.some((item, i) => item !== plan.order?.[i])) {
          patch.mode = mode;
          patch.order = ids;
        }
      } else if (ids.length) return "invalid" as const;
      else if (mode !== (plan.mode ?? "walk")) {
        patch.mode = mode;
        patch.order = [];
      }
    } else {
      const eventId = id && ctx.db.normalizeId("events", id);
      if (!eventId) return "invalid" as const;
      const member = plan.ids.includes(eventId);
      if (action === "vote") {
        if (!voterHash || value === undefined) return "invalid" as const;
        if (!member) return "unavailable" as const;
        const next = setVote(ballots, voterHash, eventId, value);
        if (next !== ballots) patch.ballots = next;
        if (!onRoute(next, eventId)) {
          if (eventId === plan.firstId) patch.firstId = undefined;
          active = active.filter(row => row.id !== eventId);
        }
      } else if (action === "add" && !member) {
        if (plan.ids.length >= MAX_PLAN_EVENTS) return "limited" as const;
        if (!await publicIds(ctx, plan.date, [eventId])) return "unavailable" as const;
        patch.ids = [...plan.ids, eventId];
        if (plan.mode === "manual") patch.order = [...(plan.order ?? plan.ids), eventId];
        if (voterHash) patch.ballots = setVote(ballots, voterHash, eventId, 1);
      } else if (action === "remove" && member) {
        // Even a withdrawn listing must remain removable from a plan.
        patch.ids = plan.ids.filter(item => item !== eventId);
        active = active.filter(row => row.id !== eventId);
        if (eventId === plan.firstId) patch.firstId = undefined;
        if (plan.mode === "manual") patch.order = (plan.order ?? plan.ids).filter(item => item !== eventId);
        if (ballots.length) patch.ballots = ballots.map(({ voterHash, up, down }) => ({
          voterHash, up: up.filter(item => item !== eventId), down: down.filter(item => item !== eventId),
        })).filter(b => b.up.length || b.down.length);
      }
    }
    if ((patch.ballots?.length ?? 0) > MAX_PLAN_VOTERS) return "limited" as const;
    if ((action === "checkin" && checkin) || active.length !== (plan.checkins?.length ?? 0)) {
      patch.checkins = active.length ? active : undefined;
    }
    if (Object.keys(patch).length) {
      patch.version = version + 1;
      await ctx.db.patch(plan._id, patch);
    }
    return publicPlan({ ...plan, ...patch }, true, voterHash);
  },
});
