import { v } from "convex/values";

export const target = v.union(
  v.object({ kind: v.literal("event"), id: v.id("events") }),
  v.object({ kind: v.literal("venue"), id: v.id("venues") }),
);
export const reason = v.union(
  v.literal("time"), v.literal("cancelled"), v.literal("rescheduled"),
  v.literal("soldOut"), v.literal("price"), v.literal("address"),
  v.literal("hours"), v.literal("closed"), v.literal("duplicate"), v.literal("other"),
);
export const resolution = v.union(v.literal("resolved"), v.literal("dismissed"));
export const state = v.union(v.literal("open"), resolution);
export const issueSummary = {
  target, reason, state,
  label: v.string(),
  evidence: v.string(),
  submittedAt: v.number(),
  reviewedAt: v.optional(v.number()),
  reviewNote: v.optional(v.string()),
};
