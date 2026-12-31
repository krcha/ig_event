import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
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
  handler: async (ctx, { view, term, cursor }): Promise<PeoplePage> => {
    const me = await viewerProfile(ctx);
    if (!me || term.length > 25) return { people: [], cursor: null };
    const options = { numItems: 24, cursor };
    const results = async () => {
      if (view === "search") {
        const prefix = cleanHandle(term);
        if (!/^[a-z0-9_]{2,24}$/.test(prefix)) return null;
        return ctx.db.query("socialProfiles")
          .withIndex("by_listed_handle", q => q.eq("listed", true).gte("handle", prefix).lt("handle", prefix + "~"))
          .paginate(options);
      }
      const refs = await (view === "followers"
        ? ctx.db.query("userFollows").withIndex("by_to", q => q.eq("to", me._id))
        : ctx.db.query("userFollows").withIndex("by_from", q => q.eq("from", me._id)))
        .order("desc").paginate(options);
      const page = await Promise.all(refs.page.map(row => ctx.db.get(view === "followers" ? row.from : row.to)));
      return { ...refs, page };
    };
    const batch = await results();
    if (!batch) return { people: [], cursor: null };
    const contacts = batch.page.filter((row): row is Doc<"socialProfiles"> => Boolean(row && row._id !== me._id));
    const people = await Promise.all(contacts.map(async person => ({
      id: person._id,
      handle: person.handle,
      listed: person.listed,
      following: view === "following" || Boolean(await edge(ctx, me._id, person._id)),
      followsMe: view === "followers" || Boolean(await edge(ctx, person._id, me._id)),
    })));
    return { people, cursor: batch.isDone ? null : batch.continueCursor };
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
