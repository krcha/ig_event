import type { UserIdentity } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { isVenuePublic } from "../lib/venues/venue-lifecycle";
import { venueRequiresPhysicalDetails } from "../lib/taxonomy/venue-types";
import { getPublicReviewedSourceUpdate } from "../lib/events/reviewed-source-update";
import { compareSavedFacts, MAX_PUBLIC_SAVED_CHECK, savedFacts } from "../lib/user-library/saved-changes";
import { isAdminSubject, requireViewerIdentity } from "./authz";
import { projectPublicEvent } from "./publicEventProjection";
import { programmeDisplay } from "./eventDomain/programme";
import { programmeRefs } from "./eventDomain/programmeSources";
import { isEventPubliclyVisible } from "./publicationPolicy";
import { canonicalizeSourceUrlOrEmpty } from "../lib/domain/source-url";
import { getPublicTodayKey } from "../lib/events/public-date";
import { planEventTimes } from "../lib/user-library/plan-event-times";
import { savedEventRepository } from "./repositories/savedEvents";

type ViewerLibraryUser = {
  clerkId: string;
  email?: string;
  preferences?: unknown;
};

export const getByClerkId = query({
  args: { clerkId: v.string() },
  handler: async (ctx, args) => {
    const identity = await requireViewerIdentity(ctx);
    if (identity.subject !== args.clerkId && !isAdminSubject(identity.subject)) {
      throw new Error("Cannot read another user.");
    }

    return ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", args.clerkId))
      .unique();
  },
});

async function upsertViewerRecord(
  ctx: MutationCtx,
  identity: UserIdentity,
): Promise<Id<"users">> {
  const existing = await ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
    .unique();
  const now = Date.now();

  if (existing) {
    await ctx.db.patch(existing._id, {
      ...(identity.email ? { email: identity.email } : {}),
      updatedAt: now,
    });
    return existing._id;
  }

  return ctx.db.insert("users", {
    clerkId: identity.subject,
    ...(identity.email ? { email: identity.email } : {}),
    preferences: {},
    createdAt: now,
    updatedAt: now,
  });
}

export const upsertViewer = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await requireViewerIdentity(ctx);
    return upsertViewerRecord(ctx, identity);
  },
});

export const upsertUser = mutation({
  args: {
    clerkId: v.string(),
    email: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const identity = await requireViewerIdentity(ctx);
    if (identity.subject !== args.clerkId && !isAdminSubject(identity.subject)) {
      throw new Error("Cannot upsert another user.");
    }
    return upsertViewerRecord(ctx, {
      ...identity,
      email: args.email ?? identity.email,
      subject: args.clerkId,
    });
  },
});

function notNull<T>(value: T | null): value is T {
  return value !== null;
}

async function loadPublicVenuesForSavedEvents(
  ctx: QueryCtx,
  events: Doc<"events">[],
): Promise<Map<Id<"venues">, Doc<"venues">>> {
  const venueIds = [
    ...new Set(
      events
        .map((event) => event.venueId)
        .filter((venueId): venueId is Id<"venues"> => venueId !== undefined),
    ),
  ];
  const venues = await Promise.all(venueIds.map((venueId) => ctx.db.get(venueId)));
  return new Map(
    venues
      .filter((venue): venue is Doc<"venues"> => venue !== null && isVenuePublic(venue))
      .map((venue) => [venue._id, venue]),
  );
}

const MAX_USER_LIBRARY_REFERENCES = 100;
const MAX_USER_LIBRARY_REFERENCE_SCAN = 500;

async function currentListing(ctx: QueryCtx, event: Doc<"events">, venue?: Doc<"venues">) {
  const display = event.programmeStart || event.reviewedSourceUpdate ? await programmeDisplay(ctx, event) : event;
  const projected = projectPublicEvent(display, !!venue && venueRequiresPhysicalDetails(venue.category), venue);
  return {
    ...projected,
    ...planEventTimes(projected, venue),
    time: projected.timeStatus === "unknown" ? undefined : projected.time,
    reviewedNotice: getPublicReviewedSourceUpdate(projected)?.text,
  };
}

async function bookmarkTarget(ctx: QueryCtx, id: Id<"events">) {
  const event = await ctx.db.get(id);
  if (!event?.reviewedDuplicateOf) return event;
  if (event.status !== "approved") return null;
  const main = await ctx.db.get(event.reviewedDuplicateOf);
  return main?.status === "approved" && !main.reviewedDuplicateOf &&
    (main.reviewedSourceUpdate?.sourceEventId === id || (await programmeRefs(ctx, main))?.some(ref => ref.event === id))
    ? main : null;
}

async function captureSavedFacts(ctx: MutationCtx, eventId: Id<"events">) {
  const event = await ctx.db.get(eventId);
  if (!event || !(await isEventPubliclyVisible(ctx, event))) {
    throw new Error("Approved event not found.");
  }
  const venues = await loadPublicVenuesForSavedEvents(ctx, [event]);
  return savedFacts(await currentListing(ctx, event, event.venueId ? venues.get(event.venueId) : undefined));
}

export const checkPublicSavedListings = query({
  args: { ids: v.array(v.id("events")) },
  returns: v.array(v.union(v.null(), v.object({
    _id: v.id("events"), title: v.string(), date: v.string(), time: v.optional(v.string()),
    eventType: v.string(), venue: v.string(), venueId: v.optional(v.id("venues")),
    instagramPostUrl: v.optional(v.string()),
    venueLatitude: v.optional(v.number()), venueLongitude: v.optional(v.number()),
    displayTimeStart: v.optional(v.string()), displayTimeEnd: v.optional(v.string()),
    routeStart: v.optional(v.string()), routeEnd: v.optional(v.string()),
    venueLocation: v.optional(v.string()), ticketPrice: v.optional(v.string()), reviewedNotice: v.optional(v.string()),
  }))),
  handler: async (ctx, { ids }) => {
    if (ids.length > MAX_PUBLIC_SAVED_CHECK) throw new Error("Too many event IDs.");
    const rows = await Promise.all(ids.map(async id => {
      const event = await bookmarkTarget(ctx, id);
      return event && await isEventPubliclyVisible(ctx, event) ? event : null;
    }));
    const venues = await loadPublicVenuesForSavedEvents(ctx, rows.filter(notNull));
    return Promise.all(rows.map(async (event, index) => {
      if (!event) return null;
      const listing = await currentListing(ctx, event, event.venueId ? venues.get(event.venueId) : undefined);
      const { title, date, eventType, venue, venueId, venueLocation, ticketPrice, reviewedNotice, time } = listing;
      const instagramPostUrl = canonicalizeSourceUrlOrEmpty("instagram", listing.instagramPostUrl);
      return { _id: ids[index], title, date, eventType, venue, venueId, venueLocation, ticketPrice, reviewedNotice, time,
        venueLatitude: listing.venueLatitude, venueLongitude: listing.venueLongitude,
        displayTimeStart: listing.displayTimeStart, displayTimeEnd: listing.displayTimeEnd,
        routeStart: listing.routeStart, routeEnd: listing.routeEnd,
        ...(instagramPostUrl ? { instagramPostUrl } : {}) };
    }));
  },
});

async function loadLibraryForUser(ctx: QueryCtx, userId: string, access = { shareEvents: true, shareVenues: true }) {
  const userRecord = access.shareEvents ? await ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", userId))
    .unique() : null;
  const [savedReferenceList, favoriteRefs] = await Promise.all([
    access.shareEvents ? savedEventRepository.listForSubject(ctx, {
      legacyUserId: userRecord?._id ?? null,
      limit: MAX_USER_LIBRARY_REFERENCE_SCAN,
      subject: userId,
    }) : { references: [], truncated: false, scanLimitReached: false },
    access.shareVenues ? ctx.db
      .query("favoriteVenues")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(MAX_USER_LIBRARY_REFERENCES) : [],
  ]);
  const savedEventIds = savedReferenceList.references.map((item) => item.eventId);
  const records = await Promise.all(savedEventIds.map((eventId) => ctx.db.get(eventId)));
  const cancelled = records.filter(event => event?.publicationReason === "reviewed_venue_cancellation").length;
  const postponed = records.filter(event => event?.publicationReason === "reviewed_venue_postponement").length;
  const approvedSavedEventCandidates = records
    .filter(notNull)
    .filter((event) => event.status === "approved");
  const savedEventGrounding = await Promise.all(
    approvedSavedEventCandidates.map((event) =>
      isEventPubliclyVisible(ctx, event),
    ),
  );
  const allApprovedSavedEvents = approvedSavedEventCandidates.filter(
    (_, index) => savedEventGrounding[index],
  );
  // Keep upcoming personal saves in the bounded library before older dates.
  // Preserve save order within each group for both the owner and shared view.
  if (allApprovedSavedEvents.length > MAX_USER_LIBRARY_REFERENCES) {
    const today = getPublicTodayKey();
    allApprovedSavedEvents.sort((a, b) => Number(a.date < today) - Number(b.date < today));
  }
  const approvedSavedEvents = allApprovedSavedEvents.slice(
    0,
    MAX_USER_LIBRARY_REFERENCES,
  );
  const publicVenues = await loadPublicVenuesForSavedEvents(ctx, approvedSavedEvents);
  const factsById = new Map(savedReferenceList.references.map(ref => [ref.eventId, ref.savedFacts]));
  const savedEvents = await Promise.all(approvedSavedEvents.map(async (event) => {
    const venue = event.venueId ? publicVenues.get(event.venueId) : undefined;
    const listing = await currentListing(ctx, event, venue);
    const changes = compareSavedFacts(factsById.get(event._id), savedFacts(listing));
    return { ...listing, ...(changes.length ? { changes } : {}) };
  }));
  const favoriteVenues = (
    await Promise.all(favoriteRefs.map((ref) => ctx.db.get(ref.venueId)))
  )
    .filter(notNull)
    .filter((venue) => isVenuePublic(venue) && venueRequiresPhysicalDetails(venue.category));

  return {
    savedEventIds: savedEvents.map((event) => event._id),
    savedEvents,
    savedNotices: {
      cancelled, postponed,
      unavailable: records.length - allApprovedSavedEvents.length - cancelled - postponed,
    },
    savedEventReferenceScanLimitReached: savedReferenceList.scanLimitReached,
    savedEventsTruncated:
      savedReferenceList.truncated ||
      allApprovedSavedEvents.length > MAX_USER_LIBRARY_REFERENCES,
    favoriteVenueIds: favoriteVenues.map((venue) => venue._id),
    favoriteVenues,
  };
}

// Internal helper. Visibility is read from the owner's persisted profile, never
// supplied by a client. Do not return private changes, moderation data or notes.
export async function publishedLibrary(ctx: QueryCtx, profile: Doc<"socialProfiles">, today: string) {
  if (!profile.listed || (!profile.shareEvents && !profile.shareVenues)) return { events: null, venues: null };
  const library = await loadLibraryForUser(ctx, profile.owner, profile);
  return {
    events: profile.shareEvents ? library.savedEvents.filter(row => row.date >= today)
      .map(({ _id, title, date, venue, eventType, venueId, time, timeStatus, venueLatitude, venueLongitude }) =>
        ({ _id, title, date, venue, eventType, venueId, time, timeStatus, venueLatitude, venueLongitude })) : null,
    venues: profile.shareVenues ? library.favoriteVenues.map(({ _id, name, location }) => ({ _id, name, location })) : null,
  };
}

async function requireViewerForUser(ctx: QueryCtx | MutationCtx, userId: string) {
  const identity = await requireViewerIdentity(ctx);
  if (identity.subject !== userId && !isAdminSubject(identity.subject)) {
    throw new Error("Cannot access another user's library.");
  }
  return identity;
}

export const getMyLibrary = query({
  args: {},
  handler: async (ctx) => {
    const identity = await requireViewerIdentity(ctx);
    return {
      ...(await loadLibraryForUser(ctx, identity.subject)),
      userId: identity.subject,
    };
  },
});

export const updatePreferences = mutation({
  args: {
    preferences: v.any(),
  },
  handler: async (ctx, args) => {
    const identity = await requireViewerIdentity(ctx);
    const userId = await upsertViewerRecord(ctx, identity);
    const now = Date.now();
    await ctx.db.patch(userId, {
      preferences: args.preferences,
      updatedAt: now,
    });
    return { preferences: args.preferences, updatedAt: now };
  },
});

export const listSavedEvents = query({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    await requireViewerForUser(ctx, args.userId);
    const library = await loadLibraryForUser(ctx, args.userId);
    return {
      savedEventIds: library.savedEventIds,
      savedEvents: library.savedEvents,
      savedEventReferenceScanLimitReached:
        library.savedEventReferenceScanLimitReached,
      savedEventsTruncated: library.savedEventsTruncated,
    };
  },
});

export const listFavoriteVenues = query({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    await requireViewerForUser(ctx, args.userId);
    const library = await loadLibraryForUser(ctx, args.userId);
    return {
      favoriteVenueIds: library.favoriteVenueIds,
      favoriteVenues: library.favoriteVenues,
    };
  },
});

export const listLibrary = query({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    await requireViewerForUser(ctx, args.userId);
    return loadLibraryForUser(ctx, args.userId);
  },
});

async function toggleSavedEventForUser(
  ctx: MutationCtx,
  userId: string,
  eventId: Id<"events">,
  saved?: boolean,
  legacyUserId?: Id<"users">,
) {
  const target = await bookmarkTarget(ctx, eventId);
  if (target && target._id !== eventId && await isEventPubliclyVisible(ctx, target)) eventId = target._id;
  return savedEventRepository.transitionForSubject(ctx, {
    ensureCanSave: () => captureSavedFacts(ctx, eventId),
    eventId,
    ...(legacyUserId ? { legacyUserId } : {}),
    saved,
    subject: userId,
  });
}

export const toggleMySavedEvent = mutation({
  args: {
    eventId: v.id("events"),
    saved: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const identity = await requireViewerIdentity(ctx);
    const legacyUserId = await upsertViewerRecord(ctx, identity);
    return toggleSavedEventForUser(
      ctx,
      identity.subject,
      args.eventId,
      args.saved,
      legacyUserId,
    );
  },
});

export const toggleSavedEvent = mutation({
  args: {
    userId: v.string(),
    eventId: v.id("events"),
    saved: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireViewerForUser(ctx, args.userId);
    return toggleSavedEventForUser(ctx, args.userId, args.eventId, args.saved);
  },
});

async function toggleFavoriteVenueForUser(
  ctx: MutationCtx,
  userId: string,
  venueId: Id<"venues">,
  favorite?: boolean,
) {
  const existing = await ctx.db
    .query("favoriteVenues")
    .withIndex("by_user_venue", (q) =>
      q.eq("userId", userId).eq("venueId", venueId),
    )
    .unique();
  const shouldFavorite = favorite ?? !existing;
  const venue = await ctx.db.get(venueId);

  if (!venue || !isVenuePublic(venue) || !venueRequiresPhysicalDetails(venue.category)) {
    if (existing && !shouldFavorite) {
      await ctx.db.delete(existing._id);
      return { favorite: false, venueId };
    }
    throw new Error("Venue not found.");
  }

  if (existing && !shouldFavorite) {
    await ctx.db.delete(existing._id);
    return { favorite: false, venueId };
  }

  if (existing) {
    return {
      createdAt: existing.createdAt,
      favorite: true,
      favoriteVenueId: existing._id,
      venueId,
    };
  }

  if (!shouldFavorite) {
    return { favorite: false, venueId };
  }

  const createdAt = Date.now();
  const favoriteVenueId = await ctx.db.insert("favoriteVenues", {
    userId,
    venueId,
    createdAt,
  });

  return { createdAt, favorite: true, favoriteVenueId, venueId };
}

export const toggleMyFavoriteVenue = mutation({
  args: {
    venueId: v.id("venues"),
    favorite: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const identity = await requireViewerIdentity(ctx);
    await upsertViewerRecord(ctx, identity);
    return toggleFavoriteVenueForUser(ctx, identity.subject, args.venueId, args.favorite);
  },
});

export const toggleFavoriteVenue = mutation({
  args: {
    userId: v.string(),
    venueId: v.id("venues"),
    favorite: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireViewerForUser(ctx, args.userId);
    return toggleFavoriteVenueForUser(ctx, args.userId, args.venueId, args.favorite);
  },
});

export const saveEvent = mutation({
  args: { userId: v.id("users"), eventId: v.id("events") },
  handler: async (ctx, args) => {
    const identity = await requireViewerIdentity(ctx);
    const user = await ctx.db.get(args.userId);
    if (!user || (user as ViewerLibraryUser).clerkId !== identity.subject) {
      throw new Error("Cannot save for another user.");
    }
    const result = await savedEventRepository.dualWriteForLegacyAdapter(ctx, {
      ensureCanSave: () => captureSavedFacts(ctx, args.eventId),
      eventId: args.eventId,
      legacyUserId: args.userId,
      subject: identity.subject,
    });
    return result.legacySavedEventId;
  },
});

export const unsaveEvent = mutation({
  args: { userId: v.id("users"), eventId: v.id("events") },
  handler: async (ctx, args) => {
    const identity = await requireViewerIdentity(ctx);
    const user = await ctx.db.get(args.userId);
    if (!user || (user as ViewerLibraryUser).clerkId !== identity.subject) {
      throw new Error("Cannot unsave for another user.");
    }

    await toggleSavedEventForUser(
      ctx,
      identity.subject,
      args.eventId,
      false,
      args.userId,
    );
  },
});
