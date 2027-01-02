import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import { requireAdminOrServiceSecret } from "./authz";
import {
  isCompleteFollowingSnapshot,
  normalizeInstagramHandle,
  selectSourcesFairly,
  type InstagramSourceRole,
} from "../lib/pipeline/instagram-ingestion-durability";
import {
  isVenuePublic,
  isVenueScrapeActive,
} from "../lib/venues/venue-lifecycle";
import { venueRequiresPhysicalDetails } from "../lib/taxonomy/venue-types";
import {
  assertOperationPaginationOptions,
  clampQueryPaginationOptions,
} from "./internal/requestBounds";

const sourceRoleValidator = v.union(
  v.literal("venue"),
  v.literal("promoter"),
  v.literal("unknown"),
);
const MAX_ACCOUNT_IDENTITY_CLAIMS = 50;
const MAX_FOLLOWING_SNAPSHOT_ACCOUNTS = 2_000;
const MAX_FOLLOWING_ACTIVE_SOURCE_SWEEP = 2_000;
const MAX_INSTAGRAM_SOURCE_QUERY_PAGE_SIZE = 200;
const MAX_INSTAGRAM_SOURCE_BACKFILL_PAGE_SIZE = 100;
const DISCOVERY_OWNER_BATCH_SIZE = 25;

const followingAccountValidator = v.object({
  handle: v.string(),
  displayName: v.optional(v.string()),
  profileUrl: v.optional(v.string()),
  externalUrl: v.optional(v.string()),
  rawId: v.optional(v.string()),
});

function normalizeObservedDisplayName(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  return normalized ? normalized.slice(0, 200) : undefined;
}

function roleForLegacyVenue(venue: Doc<"venues">): InstagramSourceRole {
  if (!venueRequiresPhysicalDetails(venue.category)) return "promoter";
  return isVenuePublic(venue) ? "venue" : "unknown";
}

// Only new sources may inherit the catalogue's current physical owner. A
// display name, historical handle or promoter alias is never enough.
export async function initialInstagramSourceOwner(ctx: MutationCtx, handle: string) {
  const unknown = { role: "unknown" } as const;
  const claims = await ctx.db.query("venueIdentities")
    .withIndex("by_provider_normalized", q => q.eq("provider", "instagram").eq("normalizedValue", handle))
    .take(2);
  const claim = claims[0];
  if (claims.length !== 1 || !claim?.active || claim.kind !== "provider_account") return unknown;
  const [normalized, exact] = await Promise.all([
    ctx.db.query("venues").withIndex("by_normalizedInstagramHandle", q => q.eq("normalizedInstagramHandle", handle)).take(2),
    ctx.db.query("venues").withIndex("by_instagramHandle", q => q.eq("instagramHandle", handle)).take(2),
  ]);
  const matches = [...normalized, ...exact];
  const venue = matches[0];
  if (!venue || matches.some(row => row._id !== claim.venueId) ||
      normalizeInstagramHandle(venue.instagramHandle) !== handle || !venue.location?.trim() ||
      !isVenueScrapeActive(venue) || roleForLegacyVenue(venue) !== "venue") return unknown;
  return { role: "venue", venueId: venue._id } as const;
}

export const bindDiscoveredOwners = internalMutation({
  args: { ids: v.array(v.id("instagramSources")), discoveredAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { ids, discoveredAt }) => {
    if (ids.length > DISCOVERY_OWNER_BATCH_SIZE) throw new Error("Discovery owner batch is too large.");
    for (const id of ids) {
      const source = await ctx.db.get(id);
      if (!source?.active || source.role !== "unknown" || source.venueId || source.manualDaily !== undefined ||
          source.createdAt !== discoveredAt || source.discoveredAt !== discoveredAt || source.updatedAt !== discoveredAt) continue;
      const owner = await initialInstagramSourceOwner(ctx, source.handle);
      if (owner.role === "venue") {
        await ctx.db.patch(id, { ...owner, updatedAt: Math.max(Date.now(), discoveredAt + 1) });
      }
    }
    return null;
  },
});

function effectiveIngestionRole(
  source: Doc<"instagramSources"> | null,
  exactHandleVenue: Doc<"venues"> | null,
): InstagramSourceRole {
  if (source) {
    if (!source.active) return "unknown";
    if (source.role === "promoter") return "promoter";
    if (exactHandleVenue && roleForLegacyVenue(exactHandleVenue) === "promoter") {
      return "promoter";
    }
    if (
      source.role === "unknown" &&
      exactHandleVenue &&
      roleForLegacyVenue(exactHandleVenue) === "venue"
    ) {
      return "venue";
    }
    return source.role;
  }
  return exactHandleVenue && isVenueScrapeActive(exactHandleVenue)
    ? roleForLegacyVenue(exactHandleVenue)
    : "unknown";
}

function toSourceView(source: Doc<"instagramSources">, venue?: Doc<"venues"> | null) {
  return {
    _id: source._id as string | undefined,
    handle: source.handle,
    observedDisplayName: source.observedDisplayName,
    observedDisplayNameUpdatedAt: source.observedDisplayNameUpdatedAt,
    role: source.role,
    venueId: source.venueId,
    venueName: source.role === "venue" ? venue?.name : undefined,
    active: source.active,
    ...(source.manualDaily !== undefined ? { manualDaily: source.manualDaily } : {}),
    ...(source.followingEndedAt !== undefined ? { followingEndedAt: source.followingEndedAt } : {}),
    lastSeenFollowingAt: source.lastSeenFollowingAt,
    lastFetchAttemptAt: source.lastFetchAttemptAt,
    lastSuccessfulFetchThroughAt: source.lastSuccessfulFetchThroughAt,
    lastFetchCompletedAt: source.lastFetchCompletedAt,
    lastFetchStatus: source.lastFetchStatus,
    continuationActive: source.continuationActive,
    continuationBoundaryAt: source.continuationBoundaryAt,
    continuationResultsLimit: source.continuationResultsLimit,
    continuationReason: source.continuationReason,
    deferredAt: source.deferredAt,
    updatedAt: source.updatedAt,
  };
}

export const listActive = query({
  args: {
    limit: v.optional(v.number()),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const limit = Math.max(1, Math.min(5_000, Math.trunc(args.limit ?? 5_000)));
    const explicitSources = await ctx.db
      .query("instagramSources")
      .withIndex("by_active", (q) => q.eq("active", true))
      .take(limit + 1);
    if (explicitSources.length > limit) {
      throw new Error(
        `Legacy active-source query exceeded its fail-closed limit of ${limit}; use paginated source queries.`,
      );
    }
    const sourcesByHandle = new Map(explicitSources.map((source) => [source.handle, source]));
    const [explicitScrapeVenues, legacyActiveVenues] = await Promise.all([
      ctx.db
        .query("venues")
        .withIndex("by_scrapeActive", (q) => q.eq("scrapeActive", true))
        .take(limit + 1),
      ctx.db
        .query("venues")
        .withIndex("by_isActive", (q) => q.eq("isActive", true))
        .take(limit + 1),
    ]);
    const legacyVenues = [
      ...new Map(
        [...explicitScrapeVenues, ...legacyActiveVenues]
          .filter(isVenueScrapeActive)
          .map((venue) => [venue._id, venue]),
      ).values(),
    ];
    if (
      explicitScrapeVenues.length > limit ||
      legacyActiveVenues.length > limit ||
      legacyVenues.length > limit
    ) {
      throw new Error(
        `Legacy venue-source query exceeded its fail-closed limit of ${limit}; use paginated source queries.`,
      );
    }
    const venueById = new Map(legacyVenues.map((venue) => [venue._id, venue]));
    const views = await Promise.all(
      explicitSources.map(async (source) => {
        const venue = source.venueId
          ? venueById.get(source.venueId) ?? (await ctx.db.get(source.venueId))
          : null;
        return toSourceView(source, venue);
      }),
    );
    for (const venue of legacyVenues) {
      for (const rawHandle of [venue.instagramHandle]) {
        const handle = normalizeInstagramHandle(rawHandle);
        if (!handle || sourcesByHandle.has(handle)) continue;
        const role = roleForLegacyVenue(venue);
        views.push({
          _id: undefined,
          handle,
          observedDisplayName: undefined,
          observedDisplayNameUpdatedAt: undefined,
          role,
          venueId: role === "venue" ? venue._id : undefined,
          venueName: role === "venue" ? venue.name : undefined,
          active: true,
          lastSeenFollowingAt: undefined,
          lastFetchAttemptAt: undefined,
          lastSuccessfulFetchThroughAt: undefined,
          lastFetchCompletedAt: undefined,
          lastFetchStatus: "legacy_fallback",
          continuationActive: undefined,
          continuationBoundaryAt: undefined,
          continuationResultsLimit: undefined,
          continuationReason: undefined,
          deferredAt: undefined,
          updatedAt: venue.updatedAt,
        });
      }
    }
    if (views.length > limit) {
      throw new Error(
        `Legacy combined active-source query exceeded its fail-closed limit of ${limit}; use paginated source queries.`,
      );
    }
    return selectSourcesFairly(views, limit);
  },
});

export const listActiveSourcesPage = query({
  args: {
    paginationOpts: paginationOptsValidator,
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const result = await ctx.db
      .query("instagramSources")
      .withIndex("by_active", (q) => q.eq("active", true))
      .paginate(
        clampQueryPaginationOptions(
          args.paginationOpts,
          MAX_INSTAGRAM_SOURCE_QUERY_PAGE_SIZE,
        ),
      );
    const page = result.page.map((source) => toSourceView(source));
    return { ...result, page };
  },
});

export const listActiveSourceHandlesPage = query({
  args: {
    paginationOpts: paginationOptsValidator,
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const result = await ctx.db
      .query("instagramSources")
      .withIndex("by_active", (q) => q.eq("active", true))
      .paginate(
        clampQueryPaginationOptions(
          args.paginationOpts,
          MAX_INSTAGRAM_SOURCE_QUERY_PAGE_SIZE,
        ),
      );
    return {
      ...result,
      page: result.page.map((source) => source.handle),
    };
  },
});

export const listLegacyVenueSourcesPage = query({
  args: {
    paginationOpts: paginationOptsValidator,
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const result = await ctx.db
      .query("venues")
      .paginate(
        clampQueryPaginationOptions(
          args.paginationOpts,
          MAX_INSTAGRAM_SOURCE_QUERY_PAGE_SIZE,
        ),
      );
    return {
      ...result,
      page: result.page.filter(isVenueScrapeActive).flatMap((venue) => {
        const handle = normalizeInstagramHandle(venue.instagramHandle);
        if (!handle) return [];
        const role = roleForLegacyVenue(venue);
        return [{
          _id: undefined,
          handle,
          observedDisplayName: undefined,
          observedDisplayNameUpdatedAt: undefined,
          role,
          venueId: role === "venue" ? venue._id : undefined,
          venueName: role === "venue" ? venue.name : undefined,
          active: true,
          lastSeenFollowingAt: undefined,
          lastFetchAttemptAt: undefined,
          lastSuccessfulFetchThroughAt: undefined,
          lastFetchCompletedAt: undefined,
          lastFetchStatus: "legacy_fallback",
          continuationActive: undefined,
          continuationBoundaryAt: undefined,
          continuationResultsLimit: undefined,
          continuationReason: undefined,
          deferredAt: undefined,
        }];
      }),
    };
  },
});

export const listLegacyVenueHandlesPage = query({
  args: {
    paginationOpts: paginationOptsValidator,
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const result = await ctx.db
      .query("venues")
      .paginate(
        clampQueryPaginationOptions(
          args.paginationOpts,
          MAX_INSTAGRAM_SOURCE_QUERY_PAGE_SIZE,
        ),
      );
    return {
      ...result,
      page: result.page
        .filter(isVenueScrapeActive)
        .map((venue) => normalizeInstagramHandle(venue.instagramHandle))
        .filter(Boolean),
    };
  },
});

export const listFreshFetchAttemptMetadataPage = query({
  args: {
    minAttemptAt: v.number(),
    paginationOpts: paginationOptsValidator,
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const result = await ctx.db
      .query("instagramSources")
      .withIndex("by_active_lastFetchAttemptAt", (q) =>
        q.eq("active", true).gte("lastFetchAttemptAt", args.minAttemptAt),
      )
      .order("desc")
      .paginate(
        clampQueryPaginationOptions(
          args.paginationOpts,
          MAX_INSTAGRAM_SOURCE_QUERY_PAGE_SIZE,
        ),
      );
    return {
      ...result,
      page: result.page.map((source) => ({
        handle: source.handle,
        lastFetchAttemptAt: source.lastFetchAttemptAt,
      })),
    };
  },
});

export const listFreshFetchAttemptMetadata = query({
  args: {
    minAttemptAt: v.number(),
    limit: v.optional(v.number()),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const limit = Math.max(1, Math.min(5_000, Math.trunc(args.limit ?? 5_000)));
    const sources = await ctx.db
      .query("instagramSources")
      .withIndex("by_active_lastFetchAttemptAt", (q) =>
        q.eq("active", true).gte("lastFetchAttemptAt", args.minAttemptAt),
      )
      .order("desc")
      .take(limit + 1);
    if (sources.length > limit) {
      throw new Error(
        `Legacy recent-attempt query exceeded its fail-closed limit of ${limit}; use paginated attempt queries.`,
      );
    }
    return sources.map((source) => ({
      handle: source.handle,
      lastFetchAttemptAt: source.lastFetchAttemptAt,
    }));
  },
});

export const getIngestionContextsByHandles = query({
  args: {
    handles: v.array(v.string()),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const handles = [
      ...new Set(args.handles.map(normalizeInstagramHandle).filter(Boolean)),
    ];
    if (handles.length > 25) {
      throw new Error("Ingestion source context queries are limited to 25 handles.");
    }

    return Promise.all(
      handles.map(async (handle) => {
        const source = await ctx.db
          .query("instagramSources")
          .withIndex("by_handle", (q) => q.eq("handle", handle))
          .unique();
        const normalizedVenues = await ctx.db
          .query("venues")
          .withIndex("by_normalizedInstagramHandle", (q) =>
            q.eq("normalizedInstagramHandle", handle),
          )
          .take(2);
        if (normalizedVenues.length > 1) {
          throw new Error(`Multiple venues resolve to normalized Instagram handle ${handle}.`);
        }
        const legacyExactVenues = normalizedVenues[0]
          ? []
          : await ctx.db
              .query("venues")
              .withIndex("by_instagramHandle", (q) => q.eq("instagramHandle", handle))
              .take(2);
        if (legacyExactVenues.length > 1) {
          throw new Error(`Multiple legacy venues resolve to Instagram handle ${handle}.`);
        }
        const legacyExactVenue = legacyExactVenues[0] ?? null;
        const indexedVenue = normalizedVenues[0] ?? legacyExactVenue;
        const linkedVenue =
          !indexedVenue && source?.venueId ? await ctx.db.get(source.venueId) : null;
        const sourceLinkConflictsWithIndexedVenue = Boolean(
          indexedVenue &&
            source?.venueId !== undefined &&
            source.venueId !== indexedVenue._id,
        );
        let reassignedVenue: Doc<"venues"> | null = null;
        if (
          sourceLinkConflictsWithIndexedVenue && source?.active && source.role === "venue" &&
          source.venueId && indexedVenue && !isVenuePublic(indexedVenue) && !isVenueScrapeActive(indexedVenue)
        ) {
          const claims = await ctx.db.query("venueIdentities")
            .withIndex("by_provider_normalized", q =>
              q.eq("provider", "instagram").eq("normalizedValue", handle),
            )
            .take(MAX_ACCOUNT_IDENTITY_CLAIMS + 1);
          const active = claims.filter(claim => claim.kind === "provider_account" && claim.active);
          if (
            claims.length <= MAX_ACCOUNT_IDENTITY_CLAIMS &&
            active.length === 1 && active[0].venueId === source.venueId &&
            claims.some(claim => claim.kind === "provider_account" && !claim.active && claim.venueId === indexedVenue._id)
          ) {
            const target = await ctx.db.get(source.venueId);
            if (target && roleForLegacyVenue(target) === "venue") reassignedVenue = target;
          }
        }
        const handleVenue =
          source && !source.active
            ? null
            : sourceLinkConflictsWithIndexedVenue
              ? reassignedVenue
              : indexedVenue ??
                (linkedVenue && normalizeInstagramHandle(linkedVenue.instagramHandle) === handle
                  ? linkedVenue
                  : null);
        const role = sourceLinkConflictsWithIndexedVenue && !reassignedVenue && source?.role === "venue"
          ? "unknown"
          : effectiveIngestionRole(source, handleVenue);
        return {
          handle,
          role,
          ...(source?.manualDaily && source.active && source.role === "venue" &&
              indexedVenue && indexedVenue._id === source.venueId &&
              normalizeInstagramHandle(indexedVenue.instagramHandle) === handle &&
              isVenueScrapeActive(indexedVenue) && roleForLegacyVenue(indexedVenue) === "venue"
            ? { manualDailyEligible: true } : {}),
          canonicalVenueName: handleVenue?.name,
          canonicalVenueAliases: handleVenue?.aliases ?? [],
          ...(source?.observedDisplayName
            ? {
                observedDisplayName: source.observedDisplayName,
                observedDisplayNameUpdatedAt: source.observedDisplayNameUpdatedAt,
              }
            : {}),
        };
      }),
    );
  },
});

export const getByHandle = query({
  args: { handle: v.string(), serviceSecret: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const handle = normalizeInstagramHandle(args.handle);
    const source = await ctx.db
      .query("instagramSources")
      .withIndex("by_handle", (q) => q.eq("handle", handle))
      .unique();
    if (!source) return null;
    return toSourceView(source, source.venueId ? await ctx.db.get(source.venueId) : null);
  },
});

// Explicit venue enrollment is separate from evidence that an account was
// followed. Never manufacture a following timestamp or change another source.
export const setManualDailyVenue = mutation({
  args: {
    handle: v.string(),
    venueId: v.id("venues"),
    enabled: v.boolean(),
    expectedVenueUpdatedAt: v.number(),
    expectedSourceUpdatedAt: v.union(v.number(), v.null()),
    serviceSecret: v.string(),
  },
  returns: v.object({ sourceId: v.id("instagramSources"), updated: v.boolean(), updatedAt: v.number() }),
  handler: async (ctx, args) => {
    const auth = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (auth.kind !== "service") throw new Error("Service authorization required.");
    const handle = normalizeInstagramHandle(args.handle);
    if (!/^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{1,30}$/.test(handle)) {
      throw new Error("Invalid Instagram handle.");
    }
    const venue = await ctx.db.get(args.venueId);
    const source = await ctx.db.query("instagramSources").withIndex("by_handle", q => q.eq("handle", handle)).unique();
    if (!venue || venue.updatedAt !== args.expectedVenueUpdatedAt ||
        (source?.updatedAt ?? null) !== args.expectedSourceUpdatedAt) {
      throw new Error("Venue or source changed after review.");
    }
    const now = Math.max(Date.now(), (source?.updatedAt ?? 0) + 1);
    if (!args.enabled) {
      if (!source || source.venueId !== venue._id || source.manualDaily === undefined) {
        throw new Error("No matching manual enrollment.");
      }
      if (!source.manualDaily) return { sourceId: source._id, updated: false, updatedAt: source.updatedAt };
      const followed = source.lastSeenFollowingAt !== undefined && source.followingEndedAt === undefined;
      await ctx.db.patch(source._id, {
        manualDaily: false, updatedAt: now,
        ...(!followed && source.active ? { active: false, deactivatedAt: now } : {}),
      });
      return { sourceId: source._id, updated: true, updatedAt: now };
    }
    if (!isVenueScrapeActive(venue) || roleForLegacyVenue(venue) !== "venue" ||
        normalizeInstagramHandle(venue.instagramHandle) !== handle) {
      throw new Error("A matching published, scrape-active physical venue is required.");
    }
    const [normalized, exact, identities] = await Promise.all([
      ctx.db.query("venues").withIndex("by_normalizedInstagramHandle", q => q.eq("normalizedInstagramHandle", handle)).take(2),
      ctx.db.query("venues").withIndex("by_instagramHandle", q => q.eq("instagramHandle", handle)).take(2),
      ctx.db.query("venueIdentities").withIndex("by_provider_normalized", q =>
        q.eq("provider", "instagram").eq("normalizedValue", handle)).take(MAX_ACCOUNT_IDENTITY_CLAIMS + 1),
    ]);
    const matches = [...normalized, ...exact];
    if (!matches.length || matches.some(row => row._id !== venue._id) ||
        identities.length > MAX_ACCOUNT_IDENTITY_CLAIMS ||
        identities.some(row => row.active && row.kind === "provider_account" && row.venueId !== venue._id)) {
      throw new Error("Ambiguous Instagram venue identity.");
    }
    const enrollment = { active: true, role: "venue" as const, venueId: venue._id, manualDaily: true, updatedAt: now };
    if (source) {
      if (source.role === "promoter" || (source.venueId && source.venueId !== venue._id) ||
          (!source.active && source.manualDaily !== false)) {
        throw new Error("Cannot override an inactive or conflicting source.");
      }
      if (source.manualDaily && source.role === "venue" && source.venueId === venue._id) {
        return { sourceId: source._id, updated: false, updatedAt: source.updatedAt };
      }
      await ctx.db.patch(source._id, {
        ...enrollment,
        ...(!source.active ? { activatedAt: now, deactivatedAt: undefined } : {}),
        ...(!source.active && source.lastSeenFollowingAt !== undefined
          ? { followingEndedAt: source.followingEndedAt ?? source.deactivatedAt ?? now } : {}),
      });
      return { sourceId: source._id, updated: true, updatedAt: now };
    }
    const sourceId = await ctx.db.insert("instagramSources", {
      ...enrollment, handle, discoveredAt: now, activatedAt: now, createdAt: now,
    });
    return { sourceId, updated: true, updatedAt: now };
  },
});

export const syncFollowingSnapshot = mutation({
  args: {
    sourceHandle: v.string(),
    accounts: v.array(followingAccountValidator),
    providerSucceeded: v.boolean(),
    snapshotComplete: v.boolean(),
    rawItemCount: v.number(),
    malformedItemCount: v.number(),
    maxItems: v.number(),
    startedAt: v.number(),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (args.accounts.length > MAX_FOLLOWING_SNAPSHOT_ACCOUNTS) {
      throw new Error(
        `Following snapshots support at most ${MAX_FOLLOWING_SNAPSHOT_ACCOUNTS} accounts.`,
      );
    }
    const now = Date.now();
    const sourceHandle = normalizeInstagramHandle(args.sourceHandle);
    const accountsByHandle = new Map<
      string,
      { observedDisplayName?: string }
    >();
    for (const account of args.accounts) {
      const handle = normalizeInstagramHandle(account.handle);
      if (!handle) continue;
      const observedDisplayName = normalizeObservedDisplayName(account.displayName);
      const existing = accountsByHandle.get(handle);
      if (!existing) {
        accountsByHandle.set(handle, {
          ...(observedDisplayName ? { observedDisplayName } : {}),
        });
      } else if (!existing.observedDisplayName && observedDisplayName) {
        accountsByHandle.set(handle, { observedDisplayName });
      }
    }
    const handles = [...accountsByHandle.keys()];
    const validItemCount = handles.length;
    const complete =
      args.snapshotComplete &&
      isCompleteFollowingSnapshot({
        providerSucceeded: args.providerSucceeded,
        rawItemCount: Math.max(0, Math.trunc(args.rawItemCount)),
        validItemCount,
        malformedItemCount: Math.max(0, Math.trunc(args.malformedItemCount)),
        maxItems: Math.max(1, Math.trunc(args.maxItems)),
      });
    let discoveredCount = 0;
    let activatedCount = 0;
    let deactivatedCount = 0;
    const activatedHandles: string[] = [];
    const presentHandles = new Set(handles);

    if (complete) {
      const deferredOwners: Id<"instagramSources">[] = [];
      const activeSources = await ctx.db
        .query("instagramSources")
        .withIndex("by_active", (q) => q.eq("active", true))
        .take(MAX_FOLLOWING_ACTIVE_SOURCE_SWEEP + 1);
      if (activeSources.length > MAX_FOLLOWING_ACTIVE_SOURCE_SWEEP) {
        throw new Error(
          `Following reconciliation active-source sweep exceeds its safe bound of ${MAX_FOLLOWING_ACTIVE_SOURCE_SWEEP}; no snapshot changes were committed.`,
        );
      }
      for (const handle of handles) {
        const observedDisplayName = accountsByHandle.get(handle)?.observedDisplayName;
        const existing = await ctx.db
          .query("instagramSources")
          .withIndex("by_handle", (q) => q.eq("handle", handle))
          .unique();
        if (existing) {
          if (existing.manualDaily && !existing.active) continue;
          const reactivated = !existing.active;
          await ctx.db.patch(existing._id, {
            active: true,
            ...(reactivated ? { activatedAt: now, deactivatedAt: undefined } : {}),
            lastSeenFollowingAt: now,
            ...(existing.followingEndedAt !== undefined ? { followingEndedAt: undefined } : {}),
            ...(observedDisplayName
              ? {
                  observedDisplayName,
                  observedDisplayNameUpdatedAt: now,
                }
              : {}),
            updatedAt: now,
          });
          if (reactivated) activatedCount += 1;
          if (reactivated) activatedHandles.push(handle);
        } else {
          const defer = discoveredCount >= DISCOVERY_OWNER_BATCH_SIZE;
          const sourceId = await ctx.db.insert("instagramSources", {
            handle,
            ...(observedDisplayName
              ? {
                  observedDisplayName,
                  observedDisplayNameUpdatedAt: now,
                }
              : {}),
            ...(defer ? { role: "unknown" as const } : await initialInstagramSourceOwner(ctx, handle)),
            active: true,
            discoveredAt: now,
            activatedAt: now,
            lastSeenFollowingAt: now,
            createdAt: now,
            updatedAt: now,
          });
          if (defer) deferredOwners.push(sourceId);
          discoveredCount += 1;
          activatedCount += 1;
          activatedHandles.push(handle);
        }
      }
      for (let i = 0; i < deferredOwners.length; i += DISCOVERY_OWNER_BATCH_SIZE) {
        await ctx.scheduler.runAfter(0, internal.instagramSources.bindDiscoveredOwners, {
          ids: deferredOwners.slice(i, i + DISCOVERY_OWNER_BATCH_SIZE), discoveredAt: now,
        });
      }
      for (const source of activeSources) {
        if (presentHandles.has(source.handle)) continue;
        if (source.manualDaily) {
          // Preserve the genuine last observation but exclude it from the new snapshot.
          if (source.lastSeenFollowingAt !== undefined && source.followingEndedAt === undefined) {
            await ctx.db.patch(source._id, { followingEndedAt: now, updatedAt: now });
          }
          continue;
        }
        await ctx.db.patch(source._id, {
          active: false,
          deactivatedAt: now,
          lastFetchStatus: "deactivated_confirmed_unfollow",
          updatedAt: now,
        });
        deactivatedCount += 1;
      }
    }

    const key = `following:${sourceHandle}`;
    const existingState = await ctx.db
      .query("instagramFollowingSyncState")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    const state = {
      key,
      sourceHandle,
      status: complete ? ("completed" as const) : ("partial" as const),
      startedAt: args.startedAt,
      completedAt: now,
      ...(complete
        ? { lastCompleteSyncAt: now }
        : existingState?.lastCompleteSyncAt
          ? { lastCompleteSyncAt: existingState.lastCompleteSyncAt }
          : {}),
      snapshotComplete: complete,
      capped: args.rawItemCount >= args.maxItems,
      rawItemCount: Math.max(0, Math.trunc(args.rawItemCount)),
      validItemCount,
      malformedItemCount: Math.max(0, Math.trunc(args.malformedItemCount)),
      maxItems: Math.max(1, Math.trunc(args.maxItems)),
      discoveredCount,
      activatedCount,
      deactivatedCount,
      updatedAt: now,
    };
    if (existingState) {
      await ctx.db.patch(existingState._id, state);
    } else {
      await ctx.db.insert("instagramFollowingSyncState", { ...state, createdAt: now });
    }
    return {
      complete,
      capped: state.capped,
      discoveredCount,
      activatedCount,
      deactivatedCount,
      validItemCount,
      activatedHandles,
    };
  },
});

export const recordFollowingFailure = mutation({
  args: {
    sourceHandle: v.string(),
    startedAt: v.number(),
    error: v.string(),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const now = Date.now();
    const sourceHandle = normalizeInstagramHandle(args.sourceHandle);
    const key = `following:${sourceHandle}`;
    const existing = await ctx.db
      .query("instagramFollowingSyncState")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    const state = {
      key,
      sourceHandle,
      status: "failed" as const,
      startedAt: args.startedAt,
      completedAt: now,
      ...(existing?.lastCompleteSyncAt
        ? { lastCompleteSyncAt: existing.lastCompleteSyncAt }
        : {}),
      snapshotComplete: false,
      capped: false,
      rawItemCount: 0,
      validItemCount: 0,
      malformedItemCount: 0,
      maxItems: 0,
      error: args.error.slice(0, 1_000),
      updatedAt: now,
    };
    if (existing) await ctx.db.patch(existing._id, state);
    else await ctx.db.insert("instagramFollowingSyncState", { ...state, createdAt: now });
    return { recorded: true };
  },
});

export const setRole = mutation({
  args: {
    handle: v.string(),
    role: sourceRoleValidator,
    venueId: v.optional(v.id("venues")),
    expectedUpdatedAt: v.optional(v.number()),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({ updated: v.boolean(), updatedAt: v.number() }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const handle = normalizeInstagramHandle(args.handle);
    const source = await ctx.db
      .query("instagramSources")
      .withIndex("by_handle", (q) => q.eq("handle", handle))
      .unique();
    if (!source) throw new Error("Instagram source not found.");
    if (
      args.expectedUpdatedAt !== undefined &&
      source.updatedAt !== args.expectedUpdatedAt
    ) {
      throw new Error("Instagram source changed after it was reviewed.");
    }
    if (args.role === "venue" && !args.venueId) {
      throw new Error("A venue source requires a canonical venue mapping.");
    }
    if (source.manualDaily && (args.role !== "venue" || source.venueId !== args.venueId)) {
      throw new Error("Remove manual daily enrollment before reassigning its venue.");
    }
    const updatedAt = Math.max(Date.now(), source.updatedAt + 1);
    await ctx.db.patch(source._id, {
      role: args.role,
      venueId: args.role === "venue" ? args.venueId : undefined,
      updatedAt,
    });
    return { updated: true, updatedAt };
  },
});

export const backfillFromVenues = mutation({
  args: {
    paginationOpts: paginationOptsValidator,
    dryRun: v.boolean(),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const paginationOpts = assertOperationPaginationOptions(
      args.paginationOpts,
      MAX_INSTAGRAM_SOURCE_BACKFILL_PAGE_SIZE,
      "Instagram-source backfill page",
    );
    const page = await ctx.db.query("venues").paginate(paginationOpts);
    const now = Date.now();
    let examined = 0;
    let inserted = 0;
    let reconciled = 0;
    let ambiguous = 0;
    let alreadyPresent = 0;
    const proposals: Array<{
      action: "insert" | "reconcile";
      handle: string;
      role: InstagramSourceRole;
      venueId?: Id<"venues">;
    }> = [];
    for (const venue of page.page) {
      for (const rawHandle of [venue.instagramHandle]) {
        const handle = normalizeInstagramHandle(rawHandle);
        if (!handle) continue;
        examined += 1;
        const normalizedHandleVenues = await ctx.db
          .query("venues")
          .withIndex("by_normalizedInstagramHandle", (q) =>
            q.eq("normalizedInstagramHandle", handle),
          )
          .take(2);
        const legacyExactHandleVenues = normalizedHandleVenues[0]
          ? []
          : await ctx.db
              .query("venues")
              .withIndex("by_instagramHandle", (q) =>
                q.eq("instagramHandle", rawHandle),
              )
              .take(2);
        const exactHandleVenues = normalizedHandleVenues[0]
          ? normalizedHandleVenues
          : legacyExactHandleVenues;
        if (exactHandleVenues.length !== 1 || exactHandleVenues[0]._id !== venue._id) {
          ambiguous += 1;
          continue;
        }
        const existing = await ctx.db
          .query("instagramSources")
          .withIndex("by_handle", (q) => q.eq("handle", handle))
          .unique();
        if (existing) {
          const venueIsPublished = roleForLegacyVenue(venue) === "venue";
          const linkedToDifferentVenue =
            existing.venueId !== undefined && existing.venueId !== venue._id;
          const needsVenueRole = existing.role === "unknown";
          const needsVenueLink = existing.venueId === undefined;
          const canReconcile =
            venueIsPublished &&
            existing.active &&
            !linkedToDifferentVenue &&
            (existing.role === "unknown" || existing.role === "venue") &&
            (needsVenueRole || needsVenueLink);
          if (canReconcile) {
            proposals.push({
              action: "reconcile",
              handle,
              role: "venue",
              venueId: venue._id,
            });
            if (!args.dryRun) {
              await ctx.db.patch(existing._id, {
                role: "venue",
                venueId: venue._id,
                updatedAt: Math.max(now, existing.updatedAt + 1),
              });
              reconciled += 1;
            }
            continue;
          }
          alreadyPresent += 1;
          continue;
        }
        const role = roleForLegacyVenue(venue);
        const proposal = {
          action: "insert" as const,
          handle,
          role,
          ...(role === "venue" ? { venueId: venue._id } : {}),
        };
        proposals.push(proposal);
        if (!args.dryRun) {
          await ctx.db.insert("instagramSources", {
            handle,
            role,
            ...(role === "venue" ? { venueId: venue._id } : {}),
            active: isVenueScrapeActive(venue),
            discoveredAt: now,
            activatedAt: now,
            ...(isVenueScrapeActive(venue) ? {} : { deactivatedAt: now }),
            createdAt: now,
            updatedAt: now,
          });
          inserted += 1;
        }
      }
    }
    return {
      dryRun: args.dryRun,
      examined,
      inserted,
      reconciled,
      ambiguous,
      alreadyPresent,
      proposals: proposals.slice(0, 100),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});
