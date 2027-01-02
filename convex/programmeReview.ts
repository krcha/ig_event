import { v, type Infer } from "convex/values";
import { query, mutation, type QueryCtx, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { requireAdminOrServiceSecret } from "./authz";
import { currentPoster, programmeDisplay } from "./eventDomain/programme";
import { reassignSavedEventReferences, writeEventAuditLog } from "./eventDomain/persistence";
import { evaluateEventPublication, isEventPubliclyVisible, refreshEventPublicationStates } from "./publicationPolicy";
import { announcementChanges, duplicateProgramme, matchingStart, pairedProgrammeNotice, possibleProgrammePair, programmeFacts } from "../lib/events/programme-review";
import { nextEventUpdatedAt } from "../lib/events/event-update-precondition";
import { getBelgradeDayKey } from "../lib/pipeline/belgrade-day-key";
import { venueRequiresPhysicalDetails } from "../lib/taxonomy/venue-types";
import { isVenuePublic } from "../lib/venues/venue-lifecycle";

type Event = Doc<"events">;
type Read = QueryCtx | MutationCtx;
const choice = v.object({
  id: v.id("events"), version: v.number(), supportId: v.id("events"), supportVersion: v.number(),
  kind: v.union(v.literal("start"), v.literal("duplicate")),
  reviewedPrice: v.optional(v.string()),
});
const compact = v.object({
  id: v.id("events"), title: v.string(), venue: v.string(), day: v.string(), source: v.string(),
  handle: v.string(), reason: v.string(), detail: v.string(),
  summary: v.optional(v.string()),
});

async function peers(ctx: Read, row: Event, status: "approved" | "pending") {
  if (!row.venueId) return [];
  const events = await ctx.db.query("events").withIndex("by_venueId_status_date", q =>
    q.eq("venueId", row.venueId).eq("status", status).eq("date", row.date)).take(13);
  return events.length <= 12 ? events.filter(e => e._id !== row._id) : [];
}

export const queue = query({
  args: {
    day: v.string(), cursor: v.optional(v.string()), serviceSecret: v.optional(v.string()),
    filter: v.union(v.literal("holds"), v.literal("changes"), v.literal("times"), v.literal("pairs")),
  },
  returns: v.object({ rows: v.array(compact), next: v.union(v.string(), v.null()) }),
  handler: async (ctx, { day, cursor, filter, serviceSecret }) => {
    await requireAdminOrServiceSecret(ctx, serviceSecret);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(day) || !Number.isFinite(Date.parse(day))) throw new Error("Invalid date");
    const held = filter === "holds";
    const source = filter === "changes"
      ? ctx.db.query("events").withIndex("by_date", q => q.gte("date", day))
      : ctx.db.query("events").withIndex("by_publicationState_date", q =>
        q.eq("publicationState", held ? "pending_verification" : "publishable").gte("date", day));
    const page = await source.paginate({ cursor: cursor ?? null, numItems: filter === "pairs" || filter === "times" ? 24 : 48 });
    const rows: Infer<typeof compact>[] = [];
    for (const event of page.page) {
      if (event.status !== "approved" && !(filter === "changes" && event.status === "pending")) continue;
      const facts = programmeFacts(event);
      let reason = "", detail = facts.row;
      if (held) {
        reason = event.publicationReason ?? "verification";
        const venueEvidence = !event.venueId ? facts.venueEvidence.slice(0, 140) : "";
        detail = [...new Set([venueEvidence, facts.row].filter(Boolean))].join("\n");
      } else if (filter === "changes") {
        const evidence = [facts.row, event.sourceCaption].filter(Boolean).join("\n");
        reason = announcementChanges(evidence).join(", ");
        detail = event.status + " / " + evidence.split(/\r?\n/u).filter(line => announcementChanges(line).length).join(" ");
      } else if (filter === "times") {
        if ((await programmeDisplay(ctx, event)).timeStatus !== "unknown") continue;
        reason = event.timeEvidenceKind === "doors_open_only" ? "doors only" : "missing start";
        if (facts.owner && event.timeEvidenceKind === "not_stated") {
          const matches = (await peers(ctx, event, "pending")).filter(b => matchingStart(event, b));
          if (matches.length === 1) {
            reason = "check matching programme";
            detail = [matches[0].time, programmeFacts(matches[0]).row, matches[0].canonicalSourceUrl].join(" / ");
          }
        }
      } else if (facts.owner && event.timeStatus === "confirmed") {
        const other = (await peers(ctx, event, "approved")).filter(e =>
          e.publicationState === "publishable" && possibleProgrammePair(event, e));
        if (other.length) {
          reason = "possible duplicate";
          detail = [event.time, event.ticketPrice, ...other.map(e => [e.title, e.ticketPrice, e.canonicalSourceUrl].filter(Boolean).join(" "))].filter(Boolean).join(" / ");
        }
      }
      if (reason) rows.push({
        id: event._id, title: event.title, day: event.date,
        venue: event.venue.trim() || (held ? facts.proposedVenue.slice(0, 160) : ""),
        source: event.canonicalSourceUrl || event.instagramPostUrl || "", handle: facts.handle, reason,
        detail: detail.slice(0, 320),
        ...(held ? { summary: [
          event.timeStatus === "confirmed" && event.time !== "TBD" ? event.time : "",
          event.artists.filter(artist => artist !== event.title).join(", "),
          event.ticketPrice,
        ].filter(Boolean).join(" · ").slice(0, 240) } : {}),
      });
    }
    return { rows, next: page.isDone ? null : page.continueCursor };
  },
});

async function postFor(ctx: Read, e: Event) {
  const posts = await ctx.db.query("scrapedPosts").withIndex("by_postId", q =>
    q.eq("postId", e.instagramPostId!)).take(2);
  if (posts.length !== 1 || !currentPoster(posts[0], e)) throw new Error("Retained notice changed");
  return posts[0];
}

async function check(ctx: Read, c: Infer<typeof choice>) {
  const [a, b] = await Promise.all([ctx.db.get(c.id), ctx.db.get(c.supportId)]);
  const start = c.kind === "start";
  if (!a || !b || !a.venueId || a.updatedAt !== c.version || b.updatedAt !== c.supportVersion ||
      a.date < getBelgradeDayKey() || a.programmeStart || b.programmeStart ||
      !(start ? matchingStart(a, b) : duplicateProgramme(a, b)) ||
      !b.instagramPostUrl || !b.instagramPostUrl.startsWith("https://www.instagram.com/")) {
    throw new Error("Programme identity or version changed");
  }
  const venue = await ctx.db.get(a.venueId);
  if (c.reviewedPrice !== undefined) {
    const price = start ? b.ticketPrice : a.ticketPrice;
    if (!price || price.length > 150 || !/(?:rsd|eur|din|€)/iu.test(price) ||
        /[<>@\r\n]|https?:/iu.test(price) ||
        (start ? a.ticketPrice || c.reviewedPrice !== price
          : c.reviewedPrice !== "od " + price || !/^\d[\d., ]*\s*(?:rsd|eur|din|€)$/iu.test(price)))
      throw new Error("The reviewed price must correspond to the published offer");
  }
  if (!venue || !isVenuePublic(venue) || !venueRequiresPhysicalDetails(venue.category) ||
      venue.instagramHandle !== a.venueInstagramHandle || venue.name !== a.venue) {
    throw new Error("Venue ownership changed");
  }
  for (const event of start ? [a] : [a, b]) {
    if (!await isEventPubliclyVisible(ctx, event) || (await evaluateEventPublication(ctx, event)).state !== "publishable")
      throw new Error("Publication is unverified");
  }
  const cohort = await peers(ctx, a, start ? "pending" : "approved");
  const matched = cohort.filter(e => start ? matchingStart(a, e) : e.time === a.time);
  if (matched.length !== 1 || matched[0]._id !== b._id) throw new Error("Ambiguous venue programme");
  await postFor(ctx, a);
  const post = await postFor(ctx, b);
  return { a, b, post, start, url: b.instagramPostUrl };
}

export const preview = query({
  args: { choice, serviceSecret: v.string() },
  returns: v.object({ main: v.string(), support: v.string(), date: v.string(), time: v.string(), venue: v.string() }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const { a, b } = await check(ctx, args.choice);
    return { main: a.title, support: b.title, date: a.date, time: b.time!, venue: a.venue };
  },
});

export const confirm = mutation({
  args: { choice, serviceSecret: v.string(), checkedBothNotices: v.literal(true) },
  returns: v.object({ movedCount: v.number(), dedupedCount: v.number() }),
  handler: async (ctx, args) => {
    const auth = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (auth.kind !== "service") throw new Error("Programme changes require service review");
    const { a, b, post, start, url } = await check(ctx, args.choice);
    let saved = { movedCount: 0, dedupedCount: 0 };
    const updatedAt = nextEventUpdatedAt(a.updatedAt);
    if (start) {
      await ctx.db.patch(a._id, { updatedAt, programmeStart: {
        eventVersion: updatedAt, supportingId: b._id, supportingVersion: b.updatedAt,
        ...(args.choice.reviewedPrice ? { includePrice: true } : {}),
        postId: post._id, revision: post.sourceRevision ?? 1,
      } });
    } else {
      await ctx.db.patch(a._id, { updatedAt,
        ...(args.choice.reviewedPrice ? { programmePriceFloorAt: updatedAt } : {}),
        reviewedSourceUpdate: {
        text: pairedProgrammeNotice,
        sourceUrl: url, sourceEventId: b._id,
      } });
      await ctx.db.patch(b._id, { reviewedDuplicateOf: a._id, updatedAt: nextEventUpdatedAt(b.updatedAt) });
      saved = await reassignSavedEventReferences(ctx, b._id, a._id);
      await refreshEventPublicationStates(ctx, [a._id, b._id]);
      if ((await ctx.db.get(a._id))?.publicationState !== "publishable" ||
          (await ctx.db.get(b._id))?.publicationState !== "hidden") throw new Error("Unexpected publication result");
    }
    for (const table of ["eventDiscoveryLabels", "eventPerformerGenreResearch"] as const) {
      const entry = await ctx.db.query(table).withIndex("by_eventId", q => q.eq("eventId", a._id)).unique();
      if (entry?.eventUpdatedAt === a.updatedAt) await ctx.db.patch(entry._id, { eventUpdatedAt: updatedAt });
    }
    for (const event of start ? [a] : [a, b]) {
      await writeEventAuditLog(ctx, event._id, start ? "reviewed_programme_start" : "reviewed_programme_pair", {
        actor: auth.actor, patch: { ...args.choice, saved, updatedAt, sources: [a.canonicalSourceUrl, b.canonicalSourceUrl] },
      });
    }
    return saved;
  },
});
