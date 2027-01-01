import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { requireViewerIdentity } from "./authz";
import { publishedLibrary } from "./users";
import { getPublicTodayKey } from "../lib/events/public-date";
import { cleanHandle, validHandle, type MyProfile, type PeoplePage } from "../lib/user-library/people";

// Only explicitly chosen aliases are searchable. Never project a Clerk subject,
// account data, plan memberships or private collections to another user.
async function viewerProfile(ctx: QueryCtx) {
  const { subject } = await requireViewerIdentity(ctx);
  return ctx.db.query("socialProfiles").withIndex("by_owner", q => q.eq("owner", subject)).unique();
}

function mine({ handle, listed, followers, following, shareEvents, shareVenues }: MyProfile): MyProfile {
  return { handle, listed, followers, following, shareEvents, shareVenues };
}

function edge(ctx: QueryCtx, from: Id<"socialProfiles">, to: Id<"socialProfiles">) {
  return ctx.db.query("userFollows").withIndex("by_pair", q => q.eq("from", from).eq("to", to)).unique();
}

export const summary = query({
  args: {},
  handler: async (ctx) => {
    const profile = await viewerProfile(ctx);
    return profile ? mine(profile) : null;
  },
});

export const save = mutation({
  args: { handle: v.string(), listed: v.boolean(), shareEvents: v.boolean(), shareVenues: v.boolean() },
  handler: async (ctx, { handle: raw, listed, shareEvents, shareVenues }) => {
    const { subject } = await requireViewerIdentity(ctx);
    const handle = cleanHandle(raw);
    if (!validHandle(handle)) return { error: "invalid" } as const;
    const existing = await ctx.db.query("socialProfiles").withIndex("by_owner", q => q.eq("owner", subject)).unique();
    const holder = await ctx.db.query("socialProfiles").withIndex("by_handle", q => q.eq("handle", handle)).unique();
    if (holder && holder.owner !== subject) return { error: "taken" } as const;
    const profile = { handle, listed, shareEvents: listed && shareEvents, shareVenues: listed && shareVenues,
      followers: existing?.followers ?? 0, following: existing?.following ?? 0 };
    if (existing) await ctx.db.patch(existing._id, profile);
    else await ctx.db.insert("socialProfiles", { ...profile, owner: subject });
    return { profile };
  },
});

export const library = query({
  args: { id: v.id("socialProfiles") },
  handler: async (ctx, { id }) => {
    await requireViewerIdentity(ctx);
    const profile = await ctx.db.get(id);
    if (!profile?.listed) return null;
    return publishedLibrary(ctx, profile, getPublicTodayKey());
  },
});

export const people = query({
  args: {
    view: v.union(v.literal("followers"), v.literal("following"), v.literal("search")),
    term: v.string(),
    cursor: v.union(v.null(), v.string()),
  },
  returns: v.object({
    people: v.array(v.object({
      id: v.id("socialProfiles"), handle: v.string(), listed: v.boolean(),
      following: v.boolean(), followsMe: v.boolean(),
    })),
    cursor: v.null(),
  }),
  handler: async (ctx, { view, term, cursor }) => {
    const me = await viewerProfile(ctx);
    const empty = { people: [], cursor: null };
    // A signed-in member may open one shared alias. Legacy directory and
    // follower-list calls remain valid requests, but never enumerate members.
    if (!me || view !== "search" || cursor !== null || term.length > 25) return empty;
    const handle = cleanHandle(term);
    if (!validHandle(handle) || handle === me.handle) return empty;
    const person = await ctx.db.query("socialProfiles")
      .withIndex("by_listed_handle", q => q.eq("listed", true).eq("handle", handle)).unique();
    if (!person) return empty;
    const [outgoing, incoming] = await Promise.all([edge(ctx, me._id, person._id), edge(ctx, person._id, me._id)]);
    return { people: [{
      id: person._id, handle: person.handle, listed: person.listed,
      following: Boolean(outgoing), followsMe: Boolean(incoming),
    }], cursor: null } satisfies PeoplePage;
  },
});

export const follow = mutation({
  args: { id: v.id("socialProfiles"), follow: v.boolean() },
  handler: async (ctx, { id, follow }) => {
    const me = await viewerProfile(ctx);
    if (!me || id === me._id) throw new Error("Invalid follow.");
    const other = await ctx.db.get(id);
    const current = await edge(ctx, me._id, id);
    if (!other || (follow && !current && (!other.listed || !me.listed))) {
      throw new Error("Profile unavailable.");
    }
    if (follow === Boolean(current)) return { profile: mine(me) };
    if (current) await ctx.db.delete(current._id);
    else await ctx.db.insert("userFollows", { from: me._id, to: id });
    const change = follow ? 1 : -1;
    await ctx.db.patch(id, { followers: other.followers + change });
    const following = me.following + change;
    await ctx.db.patch(me._id, { following });
    return { profile: mine({ ...me, following }) };
  },
});
