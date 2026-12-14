import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireViewerIdentity } from "./authz";
import { mergeTaste, readTaste, emptyTaste } from "../lib/taste/memory";

export const mine = query({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const { subject } = await requireViewerIdentity(ctx);
    const row = await ctx.db
      .query("outingTaste")
      .withIndex("by_owner", (q) => q.eq("owner", subject))
      .unique();
    return row?.memory ?? JSON.stringify(emptyTaste);
  },
});

export const update = mutation({
  args: { changes: v.string() },
  returns: v.string(),
  handler: async (ctx, { changes }) => {
    const { subject } = await requireViewerIdentity(ctx);
    if (changes.length > 64_000) throw new Error("Too many actions");
    const next = readTaste(JSON.parse(changes));
    const row = await ctx.db
      .query("outingTaste")
      .withIndex("by_owner", (q) => q.eq("owner", subject))
      .unique();
    const previous = row ? readTaste(JSON.parse(row.memory)) : emptyTaste;
    const memory = JSON.stringify(mergeTaste(previous, next));
    if (row) {
      if (row.memory !== memory) await ctx.db.patch(row._id, { memory });
    } else if (next.facts.length || next.resetAt)
      await ctx.db.insert("outingTaste", { owner: subject, memory });
    return memory;
  },
});
