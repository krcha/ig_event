import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireAdminIdentity, requireAdminOrServiceSecret } from "./authz";
import { issueSummary, reason, resolution, state, target } from "./issueReportValues";
import { isEventPubliclyVisible } from "./publicationPolicy";
import { isVenuePublic } from "../lib/venues/venue-lifecycle";
import { venueRequiresPhysicalDetails } from "../lib/taxonomy/venue-types";
import { cleanEvidence, parseIssue } from "../lib/reports/issues";

export const submit = mutation({
  args: { target, reason, evidence: v.string(), reporterDigest: v.string(), serviceSecret: v.string() },
  returns: v.union(v.literal("accepted"), v.literal("invalid"), v.literal("limited"), v.literal("unavailable")),
  handler: async (ctx, args) => {
    const auth = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (auth.kind !== "service") throw new Error("Service authorization required.");
    const { target, reason, reporterDigest } = args;
    const input = parseIssue({ ...target, reason, evidence: args.evidence });
    if (!input || !/^[0-9a-f]{64}$/u.test(reporterDigest)) return "invalid" as const;
    const submittedAt = Date.now();
    const recent = await ctx.db.query("issueReports").withIndex("by_reporterDigest_submittedAt",
      q => q.eq("reporterDigest", reporterDigest).gte("submittedAt", submittedAt - 3_600_000)).take(5);
    if (recent.some(row => row.target.id === target.id && row.reason === reason)) return "accepted" as const;
    if (recent.length >= 5) return "limited" as const;

    let label: string;
    if (target.kind === "event") {
      const event = await ctx.db.get(target.id);
      if (!event || !(await isEventPubliclyVisible(ctx, event))) return "unavailable" as const;
      label = event.date + " · " + event.title;
    } else {
      const venue = await ctx.db.get(target.id);
      if (!venue || !isVenuePublic(venue) || !venueRequiresPhysicalDetails(venue.category)) return "unavailable" as const;
      label = venue.name;
    }
    const similar = await ctx.db.query("issueReports").withIndex("by_target_submittedAt",
      q => q.eq("target", target).gte("submittedAt", submittedAt - 86_400_000)).take(20);
    if (similar.some(row => row.reason === reason && row.evidence === input.evidence)) return "accepted" as const;
    if (similar.length >= 20) return "limited" as const;
    await ctx.db.insert("issueReports", {
      target, label: label.slice(0, 240), reason, evidence: input.evidence,
      reporterDigest, submittedAt, state: "open",
    });
    return "accepted" as const;
  },
});

export const list = query({
  args: { state, cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    items: v.array(v.object({ _id: v.id("issueReports"), ...issueSummary })),
    next: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    await requireAdminIdentity(ctx);
    const page = await ctx.db.query("issueReports").withIndex("by_state_submittedAt",
      q => q.eq("state", args.state)).order(args.state === "open" ? "asc" : "desc")
      .paginate({ cursor: args.cursor, numItems: 25 });
    return {
      items: page.page.map(({ _id, label, target, reason, evidence, state, submittedAt, reviewedAt, reviewNote }) =>
        ({ _id, label, target, reason, evidence, state, submittedAt, reviewedAt, reviewNote })),
      next: page.isDone ? null : page.continueCursor,
    };
  },
});

export const review = mutation({
  args: { id: v.id("issueReports"), resolution, note: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const admin = await requireAdminIdentity(ctx);
    const reviewNote = cleanEvidence(args.note);
    if (!reviewNote) throw new Error("A review note is required.");
    const issue = await ctx.db.get(args.id);
    if (!issue || issue.state !== "open") return false;
    await ctx.db.patch(issue._id, {
      state: args.resolution, reviewedAt: Date.now(), reviewedBy: admin.subject, reviewNote,
    });
    return true;
  },
});
