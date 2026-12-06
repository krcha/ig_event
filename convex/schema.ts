import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { acquisitionIssue, apifyAcquisitionReceipt } from "./internal/durableAcquisitionValues";
import { analyticsEventFields, travelCounts } from "./analyticsValidators";
import { accountEvidence, accountRank, accountWork, directoryFields, performerBackfillPhase, performerEvidence, performerSupport } from "./performerRegistryValues";
import { directorySearchCredits } from "./eventDomain/contracts";
import { eventDiscoveryTaxonomy, musicGenre, performerGenreMatch } from "./eventDiscoveryValues";

const eventStatus = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("rejected"),
);
const ingestionJobStatus = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("completed"),
  v.literal("failed"),
);
const ingestionJobMode = v.union(
  v.literal("full_scrape"),
  v.literal("saved_posts"),
);
const durableIngestionRunMode = v.union(
  v.literal("canary"),
  v.literal("catch_up"),
  v.literal("daily"),
);
const durableIngestionRunStatus = v.union(
  v.literal("building"),
  v.literal("queued"),
  v.literal("running"),
  v.literal("completed"),
  v.literal("failed"),
);
const durableDailySnapshotStatus = v.union(
  v.literal("pending"),
  v.literal("assigned"),
);
const durableIngestionReceiptStatus = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("processing_pending"),
  v.literal("processing"),
  v.literal("fetched"),
  v.literal("no_post"),
  v.literal("deferred"),
  v.literal("failed"),
);
const eventTimeSource = v.union(
  v.literal("alt_text"),
  v.literal("caption"),
  v.literal("description"),
  v.literal("model"),
  v.literal("poster"),
  v.literal("schedule_entry"),
  v.literal("unknown"),
);
const eventTimeStatus = v.union(
  v.literal("confirmed"),
  v.literal("inferred"),
  v.literal("unknown"),
);
const eventDateEvidenceSource = v.union(
  v.literal("caption"),
  v.literal("poster"),
  v.literal("alt_text"),
  v.literal("unknown"),
);
const eventTimeEvidenceKind = v.union(
  v.literal("start_time_stated"),
  v.literal("not_stated"),
  v.literal("unreadable"),
  v.literal("doors_open_only"),
);
const openAiDefinitiveOutputFailureKind = v.union(
  v.literal("incomplete_max_output_tokens"),
  v.literal("empty_output"),
  v.literal("invalid_json"),
  v.literal("invalid_schema"),
);
const venuePublicStatus = v.union(
  v.literal("pending"),
  v.literal("published"),
  v.literal("hidden"),
);
const publicationState = v.union(
  v.literal("publishable"),
  v.literal("hidden"),
  v.literal("pending_verification"),
);
const venueIdentityKind = v.union(
  v.literal("canonical_name"),
  v.literal("alias"),
  v.literal("historical_alias"),
  v.literal("provider_account"),
);
const sourceOccurrenceState = v.union(
  v.literal("expected"),
  v.literal("deferred"),
  v.literal("satisfied"),
  v.literal("superseded"),
);
const reconciliationLegacyOutcome = v.union(
  v.literal("attach"),
  v.literal("create"),
  v.literal("update"),
);
const reconciliationVerifiedOperationKind = v.union(
  v.literal("create"),
  v.literal("attach"),
  v.literal("update"),
  v.literal("merge"),
  v.literal("coalesce"),
);

export default defineSchema({
  travelDailyMetrics: defineTable({ day: v.string(), ...travelCounts }).index("by_day_stage", ["day", "stage"]),
  analyticsEvents: defineTable(analyticsEventFields)
    .index("by_at", ["at"])
    .index("by_eventId", ["eventId"])
    .index("by_visitorId_at", ["visitorId", "at"]),
  instagramSources: defineTable({
    handle: v.string(),
    observedDisplayName: v.optional(v.string()),
    observedDisplayNameUpdatedAt: v.optional(v.number()),
    role: v.union(
      v.literal("venue"),
      v.literal("promoter"),
      v.literal("unknown"),
    ),
    venueId: v.optional(v.id("venues")),
    active: v.boolean(),
    discoveredAt: v.number(),
    activatedAt: v.number(),
    deactivatedAt: v.optional(v.number()),
    lastSeenFollowingAt: v.optional(v.number()),
    lastFetchAttemptAt: v.optional(v.number()),
    lastSuccessfulFetchThroughAt: v.optional(v.number()),
    lastFetchCompletedAt: v.optional(v.number()),
    lastFetchStatus: v.optional(v.string()),
    lastFetchError: v.optional(v.string()),
    continuationActive: v.optional(v.boolean()),
    continuationBoundaryAt: v.optional(v.number()),
    continuationResultsLimit: v.optional(v.number()),
    continuationReason: v.optional(v.string()),
    deferredAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_handle", ["handle"])
    .index("by_active", ["active"])
    .index("by_active_lastFetchAttemptAt", ["active", "lastFetchAttemptAt"])
    .index("by_role_active", ["role", "active"]),

  instagramFollowingSyncState: defineTable({
    key: v.string(),
    sourceHandle: v.string(),
    status: v.union(
      v.literal("running"),
      v.literal("completed"),
      v.literal("partial"),
      v.literal("failed"),
    ),
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
    lastCompleteSyncAt: v.optional(v.number()),
    snapshotComplete: v.boolean(),
    capped: v.boolean(),
    rawItemCount: v.number(),
    validItemCount: v.number(),
    malformedItemCount: v.number(),
    maxItems: v.number(),
    discoveredCount: v.optional(v.number()),
    activatedCount: v.optional(v.number()),
    deactivatedCount: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  eventRetentionCursors: defineTable({
    key: v.string(),
    cutoffDate: v.string(),
    cutoffMinutesSinceMidnight: v.number(),
    beforeDateCursor: v.optional(v.string()),
    beforeDateScanComplete: v.boolean(),
    sameDayCursor: v.optional(v.string()),
    sameDayScanComplete: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // A rebuildable, epoch-fenced reverse index for expiry only. This is not
  // semantic source-occurrence certification and is never an approval gate.
  eventRetentionReceiptReferences: defineTable({
    receiptId: v.id("instagramSourceOccurrenceReceipts"),
    eventId: v.id("events"),
    auditGeneration: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_receiptId_eventId", ["receiptId", "eventId"])
    .index("by_auditGeneration_eventId", ["auditGeneration", "eventId"]),

  scrapedPostRetentionCursors: defineTable({
    key: v.string(),
    cutoffUpdatedAt: v.number(),
    cursor: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  mediaAssetRetentionCursors: defineTable({
    key: v.string(),
    cutoffUpdatedAt: v.number(),
    cursor: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  ingestionDailyBudgets: defineTable({
    key: v.string(),
    provider: v.string(),
    dayKey: v.string(),
    limitMicros: v.number(),
    reservedMicros: v.number(),
    chargedMicros: v.number(),
    releasedMicros: v.number(),
    reservationCount: v.number(),
    reconciledCount: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_provider_day", ["provider", "dayKey"]),

  ingestionCostReservations: defineTable({
    reservationId: v.string(),
    provider: v.string(),
    dayKey: v.string(),
    owner: v.string(),
    handle: v.optional(v.string()),
    reservedMicros: v.number(),
    chargedMicros: v.optional(v.number()),
    releasedMicros: v.optional(v.number()),
    requestStartedAt: v.optional(v.number()),
    requestBoundaryVersion: v.optional(v.number()),
    status: v.union(
      v.literal("active"),
      v.literal("reconciled"),
      v.literal("released"),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_reservationId", ["reservationId"])
    .index("by_provider_day", ["provider", "dayKey"])
    .index("by_owner", ["owner"]),

  instagramEventSources: defineTable({
    eventId: v.id("events"),
    sourceIdentity: v.string(),
    sourceFingerprint: v.string(),
    sourceOccurrenceKey: v.string(),
    instagramPostId: v.optional(v.string()),
    instagramPostUrl: v.optional(v.string()),
    canonicalSourceUrl: v.optional(v.string()),
    sourceOccurrenceId: v.optional(v.id("sourceOccurrences")),
    sourceHandle: v.optional(v.string()),
    linkedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_event", ["eventId"])
    .index("by_source_occurrence", ["sourceIdentity", "sourceOccurrenceKey"])
    .index("by_post_id", ["instagramPostId"])
    .index("by_post_url", ["instagramPostUrl"])
    .index("by_canonical_source_url", ["canonicalSourceUrl"])
    .index("by_source_occurrence_id", ["sourceOccurrenceId"]),

  events: defineTable({
    directorySearchCredits: v.optional(directorySearchCredits),
    title: v.string(),
    date: v.string(),
    time: v.optional(v.string()),
    timeSource: v.optional(eventTimeSource),
    timeEvidenceText: v.optional(v.string()),
    timeConfidence: v.optional(v.number()),
    timeStatus: v.optional(eventTimeStatus),
    timeEvidenceKind: v.optional(eventTimeEvidenceKind),
    dateEvidenceText: v.optional(v.string()),
    dateEvidenceSource: v.optional(eventDateEvidenceSource),
    dateEvidenceIsRelative: v.optional(v.boolean()),
    dateEvidenceResolvedDate: v.optional(v.string()),
    sourceConflictFields: v.optional(v.array(v.string())),
    venue: v.string(),
    normalizedVenueIdentity: v.optional(v.string()),
    venueCategory: v.optional(v.string()),
    venueId: v.optional(v.id("venues")),
    venueInstagramHandle: v.optional(v.string()),
    normalizedVenueInstagramHandle: v.optional(v.string()),
    venueLatitude: v.optional(v.number()),
    venueLocation: v.optional(v.string()),
    venueLongitude: v.optional(v.number()),
    artists: v.array(v.string()),
    description: v.optional(v.string()),
    reviewedDuplicateOf: v.optional(v.id("events")),
    reviewedSourceUpdate: v.optional(v.object({
      text: v.string(),
      sourceUrl: v.string(),
      sourceEventId: v.id("events"),
    })),
    imageUrl: v.optional(v.string()),
    imageStorageId: v.optional(v.id("_storage")),
    instagramPostUrl: v.optional(v.string()),
    normalizedInstagramPostUrl: v.optional(v.string()),
    canonicalSourceUrl: v.optional(v.string()),
    instagramPostId: v.optional(v.string()),
    ticketPrice: v.optional(v.string()),
    eventType: v.string(),
    sourceCaption: v.optional(v.string()),
    sourcePostedAt: v.optional(v.string()),
    rawExtractionJson: v.optional(v.string()),
    normalizedFieldsJson: v.optional(v.string()),
    humanReviewedLegacySourcePolicyVersion: v.optional(v.literal(1)),
    humanReviewedStructuredSourcePolicyVersion: v.optional(v.literal(1)),
    automaticUniqueApprovalPolicyVersion: v.optional(v.literal(1)),
    legacySourceOccurrenceAdmissionPolicyVersion: v.optional(v.literal(1)),
    sourceOccurrenceKey: v.optional(v.string()),
    occurrenceSignatureVersion: v.optional(v.number()),
    occurrenceSignatureHash: v.optional(v.string()),
    occurrenceDateKey: v.optional(v.string()),
    occurrenceVenueIdentity: v.optional(v.string()),
    occurrenceTimeIdentity: v.optional(v.string()),
    occurrenceTitleFamily: v.optional(v.string()),
    occurrenceArtistFingerprint: v.optional(v.string()),
    occurrenceEventType: v.optional(v.string()),
    publicationState: v.optional(publicationState),
    publicationReason: v.optional(v.string()),
    publicationPolicyVersion: v.optional(v.number()),
    publicationEvaluatedAt: v.optional(v.number()),
    firstPublishableAt: v.optional(v.union(v.number(), v.null())),
    promotionTier: v.optional(
      v.union(v.literal("featured"), v.literal("promoted")),
    ),
    promotionStart: v.optional(v.string()),
    promotionEnd: v.optional(v.string()),
    promotionPriority: v.optional(v.number()),
    status: eventStatus,
    reviewedAt: v.optional(v.number()),
    reviewedBy: v.optional(v.string()),
    moderationNote: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_date", ["date"])
    .index("by_status", ["status"])
    .index("by_status_date", ["status", "date"])
    .index("by_normalizedVenueHandle_status_date", [
      "normalizedVenueInstagramHandle",
      "status",
      "date",
    ])
    .index("by_normalizedVenueIdentity_status_date", [
      "normalizedVenueIdentity",
      "status",
      "date",
    ])
    .index("by_image_storage_id", ["imageStorageId"])
    .index("by_status_promotionTier", ["status", "promotionTier"])
    .index("by_publicationState_promotionTier", [
      "publicationState",
      "promotionTier",
    ])
    .index("by_instagramPostId", ["instagramPostId"])
    .index("by_instagramPostUrl", ["instagramPostUrl"])
    .index("by_normalizedInstagramPostUrl", ["normalizedInstagramPostUrl"])
    .index("by_canonicalSourceUrl", ["canonicalSourceUrl"])
    .index("by_sourceOccurrenceKey", ["sourceOccurrenceKey"])
    .index("by_occurrenceSignatureHash", [
      "occurrenceSignatureVersion",
      "occurrenceSignatureHash",
    ])
    .index("by_occurrenceDateVenue", [
      "occurrenceSignatureVersion",
      "occurrenceDateKey",
      "occurrenceVenueIdentity",
    ])
    .index("by_occurrenceDateTitle", [
      "occurrenceSignatureVersion",
      "occurrenceDateKey",
      "occurrenceTitleFamily",
    ])
    .index("by_publicationState_date", ["publicationState", "date"])
    .index("by_updatedAt", ["updatedAt"])
    .index("by_venueId", ["venueId"])
    .index("by_venueId_status_date", ["venueId", "status", "date"]),
  eventDiscoveryLabels: defineTable({
    eventId: v.id("events"),
    eventUpdatedAt: v.number(),
    version: v.number(),
    model: v.string(),
    taxonomy: v.union(eventDiscoveryTaxonomy, v.null()),
    auditJson: v.string(),
  }).index("by_eventId", ["eventId"]),
  eventPerformerGenreResearch: defineTable({
    eventId: v.id("events"),
    eventUpdatedAt: v.number(),
    version: v.number(),
    researchedAt: v.number(),
    model: v.string(),
    matches: v.array(performerGenreMatch),
    auditJson: v.string(),
  }).index("by_eventId", ["eventId"]),
  performerRegistryProfiles: defineTable({
    identityKey: v.string(), name: v.string(), nameKey: v.string(),
    instagramHandle: v.optional(v.string()),
    accountEvidence: v.optional(accountEvidence), accountRank: v.optional(accountRank), accountWork: v.optional(accountWork),
    support: v.array(performerSupport), primaryGenre: v.optional(musicGenre),
    independentAppearances: v.number(),
  }).index("by_identity", ["identityKey"]).index("by_name", ["nameKey", "independentAppearances"])
    .index("by_instagram_handle", ["instagramHandle"])
    .index("by_account_pending", ["accountRank.ready"])
    .index("by_account_refresh", ["accountRank.refreshAt"])
    .index("by_account_retry", ["accountWork.retryAt"])
    .index("by_account_priority", ["accountRank.ready", "accountWork.stage", "accountRank.tier", "accountRank.order"]),
  performerDirectoryLinks: defineTable({ ...directoryFields, creditKey: v.string() })
    .index("by_source_credit", ["url", "creditKey"])
    .index("by_kind_credit", ["kind", "creditKey"])
    .index("by_profile_kind", ["profileId", "kind"]),
  performerRegistryAppearances: defineTable({
    eventId: v.id("events"), eventUpdatedAt: v.number(), name: v.string(), nameKey: v.string(),
    handle: v.optional(v.string()), confirmedBilling: v.optional(v.literal(true)), profileId: v.optional(v.id("performerRegistryProfiles")),
    venue: v.string(), venueId: v.optional(v.id("venues")), date: v.string(),
    // A published billing records an announcement, including after its date has passed.
    status: v.literal("announced"), listingUrl: v.optional(v.string()),
    independent: v.boolean(), evidence: v.optional(performerEvidence),
  }).index("by_event", ["eventId"]).index("by_profile_date", ["profileId", "date"])
    .index("by_profile_evidence", ["profileId", "independent", "date"])
    .index("by_profile_verified_handle", ["profileId", "evidence.verifiedHandle"])
    .index("by_profile_billing", ["profileId", "handle", "confirmedBilling"])
    .index("by_profile_billing_name", ["profileId", "handle", "nameKey", "confirmedBilling"])
    .index("by_profile_date_event", ["profileId", "date", "eventId"])
    .index("by_profile_venue_evidence", ["profileId", "venueId", "independent", "date"])
    .index("by_name_date", ["nameKey", "date"]).index("by_handle_date", ["handle", "date"]),
  performerRegistryBackfill: defineTable({
    key: v.literal("v1"), phase: performerBackfillPhase, cursor: v.union(v.string(), v.null()),
    fromDate: v.string(), throughDate: v.string(), startedAt: v.number(), updatedAt: v.number(),
    generation: v.number(), step: v.number(), examined: v.number(),
  }).index("by_key", ["key"]),
  eventDiscoveryIngestionQueue: defineTable({
    eventId: v.id("events"), eventUpdatedAt: v.number(), date: v.string(),
    priority: v.number(), readyAt: v.number(), lastAttemptAt: v.optional(v.number()),
    reason: v.union(v.literal("category"), v.literal("performer_genre"), v.literal("listing_genre")),
  }).index("by_eventId", ["eventId"]).index("by_priority_readyAt", ["priority", "readyAt"])
    .index("by_reason_priority_attempt_readyAt", ["reason", "priority", "lastAttemptAt", "readyAt"]),
  eventDiscoveryEnrichmentState: defineTable({
    key: v.literal("upcoming"),
    fromDate: v.string(),
    cursor: v.union(v.string(), v.null()),
    dayKey: v.string(),
    attempted: v.number(),
    lastUrgentWakeAt: v.optional(v.number()),
    categoryScan: v.optional(v.object({
      phase: v.optional(v.union(v.literal("confirmed"), v.literal("undated"), v.literal("boundary"))),
      reserveUntil: v.optional(v.number()),
      fromDate: v.string(), throughDate: v.string(), cursor: v.union(v.string(), v.null()), completedAt: v.optional(v.number()),
    })),
    categoryBudget: v.optional(v.object({ dayKey: v.string(), attempted: v.number(), consecutive: v.number() })),
    categoryAttempts: v.optional(v.array(v.object({
      eventId: v.id("events"), updatedAt: v.number(), version: v.number(), at: v.number(), tries: v.number(),
    }))),
    lease: v.optional(v.object({
      categoryOnly: v.optional(v.literal(true)),
      owner: v.string(),
      until: v.number(),
      nextCursor: v.union(v.string(), v.null()),
      events: v.array(v.object({ eventId: v.id("events"), expectedUpdatedAt: v.number() })),
    })),
  }).index("by_key", ["key"]),
  instagramSourceOccurrenceReceipts: defineTable({
    sourceIdentity: v.string(),
    sourceFingerprint: v.string(),
    expectedKeys: v.array(v.string()),
    expectedOccurrences: v.optional(
      v.array(
        v.object({
          key: v.string(),
          date: v.string(),
          time: v.optional(v.string()),
          venue: v.string(),
          title: v.string(),
          artists: v.array(v.string()),
          factsJson: v.optional(v.string()),
          canonicalEventJson: v.optional(v.string()),
        }),
      ),
    ),
    satisfiedKeys: v.array(v.string()),
    deferredChildCount: v.number(),
    deferredChildKeys: v.array(v.string()),
    satisfiedOccurrences: v.array(
      v.object({
        key: v.string(),
        eventId: v.id("events"),
      }),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_sourceIdentity", ["sourceIdentity"]),
  sourceOccurrences: defineTable({
    provider: v.literal("instagram"),
    sourceDocumentId: v.id("scrapedPosts"),
    sourceIdentity: v.string(),
    canonicalSourceUrl: v.string(),
    sourceFingerprint: v.string(),
    sourceRevision: v.number(),
    sourceOccurrenceKey: v.string(),
    occurrenceOrdinal: v.number(),
    factsJson: v.string(),
    canonicalEventJson: v.optional(v.string()),
    normalizedOccurrenceJson: v.optional(v.string()),
    venueResolutionStatus: v.union(
      v.literal("resolved"),
      v.literal("ambiguous"),
      v.literal("unresolved"),
    ),
    venueId: v.optional(v.id("venues")),
    canonicalEventId: v.optional(v.id("events")),
    state: sourceOccurrenceState,
    occurrenceSignatureVersion: v.number(),
    occurrenceSignatureHash: v.string(),
    occurrenceDateKey: v.string(),
    occurrenceVenueIdentity: v.string(),
    occurrenceTimeIdentity: v.string(),
    occurrenceTitleFamily: v.string(),
    occurrenceArtistFingerprint: v.string(),
    occurrenceEventType: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_document_occurrence", [
      "sourceDocumentId",
      "sourceOccurrenceKey",
    ])
    .index("by_source_occurrence", ["sourceIdentity", "sourceOccurrenceKey"])
    .index("by_canonical_source_occurrence", [
      "canonicalSourceUrl",
      "sourceOccurrenceKey",
    ])
    .index("by_canonical_event", ["canonicalEventId"])
    .index("by_venue", ["venueId"])
    .index("by_signature_hash", [
      "occurrenceSignatureVersion",
      "occurrenceSignatureHash",
    ])
    .index("by_date_venue", [
      "occurrenceSignatureVersion",
      "occurrenceDateKey",
      "occurrenceVenueIdentity",
    ])
    .index("by_date_title", [
      "occurrenceSignatureVersion",
      "occurrenceDateKey",
      "occurrenceTitleFamily",
    ])
    .index("by_state_updatedAt", ["state", "updatedAt"]),
  venues: defineTable({
    name: v.string(),
    instagramHandle: v.string(),
    normalizedInstagramHandle: v.optional(v.string()),
    aliases: v.optional(v.array(v.string())),
    instagramFollowerCount: v.optional(v.number()),
    instagramFollowerCountUpdatedAt: v.optional(v.number()),
    category: v.string(),
    location: v.optional(v.string()),
    latitude: v.optional(v.number()),
    longitude: v.optional(v.number()),
    neighborhood: v.optional(v.string()),
    lastFullScrapeAttemptAt: v.optional(v.number()),
    hoursSource: v.optional(
      v.union(
        v.literal("osm"),
        v.literal("google"),
        v.literal("manual"),
        v.literal("none"),
      ),
    ),
    hoursJson: v.optional(v.string()),
    hoursFetchedAt: v.optional(v.number()),
    hoursExpiresAt: v.optional(v.number()),
    hoursTimezone: v.optional(v.string()),
    osmElementId: v.optional(v.string()),
    osmElementType: v.optional(v.string()),
    googlePlaceId: v.optional(v.string()),
    hoursError: v.optional(v.string()),
    // Optional during rollout so legacy rows remain readable before migration.
    // New writes use scrapeActive and publicStatus; isActive remains only for
    // backward-compatible reads and an exact rollback path.
    isActive: v.optional(v.boolean()),
    scrapeActive: v.optional(v.boolean()),
    publicStatus: v.optional(venuePublicStatus),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_instagramHandle", ["instagramHandle"])
    .index("by_normalizedInstagramHandle", ["normalizedInstagramHandle"])
    .index("by_updatedAt", ["updatedAt"])
    .index("by_isActive", ["isActive"])
    .index("by_scrapeActive", ["scrapeActive"])
    .index("by_publicStatus", ["publicStatus"]),
  venueIdentities: defineTable({
    venueId: v.id("venues"),
    kind: venueIdentityKind,
    provider: v.optional(v.literal("instagram")),
    rawValue: v.string(),
    normalizedValue: v.string(),
    active: v.boolean(),
    source: v.union(
      v.literal("venue_record"),
      v.literal("manual"),
      v.literal("migration"),
      v.literal("observed_source"),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_kind_normalized", ["kind", "normalizedValue"])
    .index("by_provider_normalized", ["provider", "normalizedValue"])
    .index("by_venue_kind", ["venueId", "kind"])
    .index("by_updatedAt", ["updatedAt"])
    .index("by_active_kind", ["active", "kind"]),
  users: defineTable({
    clerkId: v.string(),
    email: v.optional(v.string()),
    preferences: v.optional(v.any()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_clerkId", ["clerkId"]),
  savedEvents: defineTable({
    userId: v.string(),
    eventId: v.id("events"),
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_createdAt", ["userId", "createdAt"])
    .index("by_event", ["eventId"])
    .index("by_user_event", ["userId", "eventId"]),
  favoriteVenues: defineTable({
    userId: v.string(),
    venueId: v.id("venues"),
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_venue", ["venueId"])
    .index("by_user_venue", ["userId", "venueId"]),
  userSavedEvents: defineTable({
    userId: v.id("users"),
    eventId: v.id("events"),
    savedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_savedAt", ["userId", "savedAt"])
    .index("by_event", ["eventId"])
    .index("by_user_event", ["userId", "eventId"]),
  scrapedPosts: defineTable({
    handle: v.string(),
    postId: v.string(),
    caption: v.optional(v.string()),
    altText: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    imageStorageId: v.optional(v.id("_storage")),
    imageUrls: v.array(v.string()),
    // Acquisition metadata is additive; old analyses/receipts keep their exact bytes.
    imageSlides: v.optional(v.array(v.object({
      index: v.number(),
      imageUrls: v.array(v.string()),
      mediaType: v.optional(v.union(v.literal("image"), v.literal("video"), v.literal("unknown"))),
    }))),
    imageSlideCount: v.optional(v.number()),
    postedAtMs: v.optional(v.number()),
    postType: v.optional(v.string()),
    locationName: v.optional(v.string()),
    instagramPostUrl: v.string(),
    normalizedInstagramPostUrl: v.optional(v.string()),
    canonicalSourceUrl: v.optional(v.string()),
    postedAt: v.optional(v.string()),
    sourceKey: v.optional(v.string()),
    sourceRevision: v.optional(v.number()),
    blocksPaidFetch: v.optional(v.boolean()),
    username: v.string(),
    processingStatus: v.optional(
      v.union(
        v.literal("pending"),
        v.literal("processing"),
        v.literal("completed"),
        v.literal("retryable_failure"),
      ),
    ),
    processingAttempts: v.optional(v.number()),
    processingOutcome: v.optional(v.string()),
    processingError: v.optional(v.string()),
    analysisAttemptRevision: v.optional(v.number()),
    analysisAttemptStartedAt: v.optional(v.number()),
    analysisAttemptOwner: v.optional(v.string()),
    analysisAttemptProtocol: v.optional(v.string()),
    analysisAttemptBudgetDayKey: v.optional(v.string()),
    // One reviewed HTTP 400 request was rejected before analysis. Preserve
    // its exact saved attempt and the operator-observed error on requeue.
    analysisRejectedRequestRecoveryAt: v.optional(v.number()),
    analysisRejectedRequestRecoveryError: v.optional(v.string()),
    analysisRejectedRequestRecoveryAttemptStartedAt: v.optional(v.number()),
    analysisRejectedRequestRecoveryAttemptOwner: v.optional(v.string()),
    analysisRejectedRequestRecoveryAttemptProtocol: v.optional(v.string()),
    analysisRejectedRequestRecoveryBudgetDayKey: v.optional(v.string()),
    analysisRejectedRequestRecoveryEvidenceSha256: v.optional(v.string()),
    analysisRevision: v.optional(v.number()),
    analysisResultJson: v.optional(v.string()),
    analysisCompletedAt: v.optional(v.number()),
    analysisModel: v.optional(v.string()),
    analysisImageSourceUrl: v.optional(v.string()),
    analysisImageChecksumSha256: v.optional(v.string()),
    // Immutable, independently retained inputs for future carousel analyses.
    // Legacy one-image cache and event documents retain their exact shape.
    analysisCarouselImages: v.optional(v.array(v.object({
      slideIndex: v.number(),
      sourceUrl: v.string(),
      checksumSha256: v.string(),
      assetId: v.id("mediaAssets"),
      storageId: v.id("_storage"),
      url: v.string(),
    }))),
    analysisContractVersion: v.optional(v.string()),
    analysisIsEvent: v.optional(v.boolean()),
    analysisNonEventReason: v.optional(v.string()),
    analysisInputTokens: v.optional(v.number()),
    analysisOutputTokens: v.optional(v.number()),
    analysisReasoningTokens: v.optional(v.number()),
    analysisTotalTokens: v.optional(v.number()),
    // A completed provider response with unusable structured output is
    // materially different from a timeout or unknown transport result. These
    // fields preserve that exact attestation for a narrowly fenced requeue.
    analysisDefinitiveOutputFailureRevision: v.optional(v.number()),
    analysisDefinitiveOutputFailureProtocol: v.optional(v.string()),
    analysisDefinitiveOutputFailureAttemptStartedAt: v.optional(v.number()),
    analysisDefinitiveOutputFailureOwner: v.optional(v.string()),
    analysisDefinitiveOutputFailureKind: v.optional(
      openAiDefinitiveOutputFailureKind,
    ),
    analysisDefinitiveOutputFailureMessage: v.optional(v.string()),
    analysisDefinitiveOutputFailureAt: v.optional(v.number()),
    analysisDefinitiveOutputFailureModel: v.optional(v.string()),
    analysisDefinitiveOutputFailureInputTokens: v.optional(v.number()),
    analysisDefinitiveOutputFailureOutputTokens: v.optional(v.number()),
    analysisDefinitiveOutputFailureReasoningTokens: v.optional(v.number()),
    analysisDefinitiveOutputFailureTotalTokens: v.optional(v.number()),
    analysisDefinitiveOutputRecoveryRevision: v.optional(v.number()),
    analysisDefinitiveOutputRecoveryFromProtocol: v.optional(v.string()),
    analysisDefinitiveOutputRecoveryProtocol: v.optional(v.string()),
    // Immutable provenance for the frozen legacy recovery authorization. A
    // source-revision change clears it together with the recovery markers.
    analysisDefinitiveOutputRecoveryEvidenceSha256: v.optional(v.string()),
    analysisDefinitiveOutputRecoveredAt: v.optional(v.number()),
    processingLeaseOwner: v.optional(v.string()),
    processingLeaseExpiresAt: v.optional(v.number()),
    processingRetryAt: v.optional(v.number()),
    lastProcessedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_handle", ["handle"])
    .index("by_handle_postedAtMs", ["handle", "postedAtMs"])
    .index("by_handle_postId", ["handle", "postId"])
    .index("by_image_storage_id", ["imageStorageId"])
    .index("by_handle_postUrl", ["handle", "instagramPostUrl"])
    .index("by_postId", ["postId"])
    .index("by_instagramPostUrl", ["instagramPostUrl"])
    .index("by_normalizedInstagramPostUrl", ["normalizedInstagramPostUrl"])
    .index("by_canonicalSourceUrl", ["canonicalSourceUrl"])
    .index("by_blocksPaidFetch", ["blocksPaidFetch"])
    .index("by_handle_blocksPaidFetch", ["handle", "blocksPaidFetch"])
    .index("by_updatedAt", ["updatedAt"]),
  instagramHandleFetchLeases: defineTable({
    handle: v.string(),
    owner: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_handle", ["handle"])
    .index("by_expiresAt", ["expiresAt"]),
  ingestionProviderLeases: defineTable({
    provider: v.string(),
    owner: v.string(),
    leaseExpiresAt: v.number(),
    blockedAt: v.optional(v.number()),
    blockedStatus: v.optional(v.number()),
    blockedCode: v.optional(v.string()),
    circuitState: v.optional(
      v.union(v.literal("closed"), v.literal("open"), v.literal("half_open")),
    ),
    cooldownUntil: v.optional(v.number()),
    failureCount: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_provider", ["provider"]),
  instagramPaidFetchControl: defineTable({
    key: v.string(),
    backlogIndexReady: v.boolean(),
    leaseOwner: v.optional(v.string()),
    leaseHandle: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    leaseBoundaryKey: v.optional(v.string()),
    leaseResultsLimit: v.optional(v.number()),
    leaseFetchStartedAt: v.optional(v.number()),
    leaseCheckpointAt: v.optional(v.number()),
    leaseBudgetDayKey: v.optional(v.string()),
    leaseReservationId: v.optional(v.string()),
    leaseReservedMicros: v.optional(v.number()),
    leaseWindowStatus: v.optional(
      v.union(v.literal("active"), v.literal("saturated")),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  instagramHandleFetchStates: defineTable({
    handle: v.string(),
    boundaryKey: v.string(),
    nextResultsLimit: v.number(),
    hardBlocked: v.boolean(),
    lastRequestedMaxItems: v.number(),
    lastRawItemCount: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_handle", ["handle"]),
  mediaAssets: defineTable({
    sourceKey: v.string(),
    sourceKind: v.literal("instagram_post"),
    instagramPostId: v.optional(v.string()),
    normalizedInstagramPostUrl: v.optional(v.string()),
    canonicalSourceUrl: v.optional(v.string()),
    // Carousel assets use a separate immutable key and never participate in
    // legacy source-wide image attachment or replacement.
    carouselSourceDocumentId: v.optional(v.id("scrapedPosts")),
    carouselSourceRevision: v.optional(v.number()),
    carouselSlideIndex: v.optional(v.number()),
    carouselSourceUrl: v.optional(v.string()),
    carouselCanonicalSourceUrl: v.optional(v.string()),
    carouselInstagramPostId: v.optional(v.string()),
    storageId: v.id("_storage"),
    url: v.string(),
    upstreamUrl: v.string(),
    mimeType: v.string(),
    byteLength: v.number(),
    checksumSha256: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastAttachedAt: v.number(),
  })
    .index("by_sourceKey", ["sourceKey"])
    .index("by_storageId", ["storageId"])
    .index("by_instagramPostId", ["instagramPostId"])
    .index("by_normalizedInstagramPostUrl", ["normalizedInstagramPostUrl"])
    .index("by_canonicalSourceUrl", ["canonicalSourceUrl"])
    .index("by_updatedAt", ["updatedAt"]),
  ingestionJobs: defineTable({
    source: v.string(),
    mode: v.optional(ingestionJobMode),
    status: ingestionJobStatus,
    handles: v.array(v.string()),
    resultsLimit: v.optional(v.number()),
    daysBack: v.optional(v.number()),
    batchSize: v.number(),
    summaryJson: v.string(),
    stateJson: v.string(),
    stateVersion: v.optional(v.number()),
    leaseOwner: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    error: v.optional(v.string()),
    startedAt: v.optional(v.string()),
    finishedAt: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status"])
    .index("by_createdAt", ["createdAt"])
    .index("by_status_updatedAt", ["status", "updatedAt"])
    .index("by_mode_createdAt", ["mode", "createdAt"])
    .index("by_source_createdAt", ["source", "createdAt"])
    .index("by_source_status_createdAt", ["source", "status", "createdAt"]),
  // A durable controller owns large scheduled runs.  Existing ingestionJobs
  // remain the processing implementation detail during rollout.
  ingestionRuns: defineTable({
    mode: durableIngestionRunMode,
    status: durableIngestionRunStatus,
    sourceSnapshotKey: v.string(),
    // Optional for rollout compatibility. Every newly admitted daily run gets
    // the Europe/Belgrade calendar day that owns it.
    dailyDayKey: v.optional(v.string()),
    // The selected source snapshot is persisted on the parent before any
    // receipt is created.  Large runs are then materialized in bounded,
    // resumable batches without ever re-reading the active source list.
    selectedHandles: v.optional(v.array(v.string())),
    queueBuildCursor: v.optional(v.number()),
    queueBuildCompletedAt: v.optional(v.number()),
    // Receipt dispatch is intentionally separate from queue construction. New
    // runs get lanes while they are built; pre-lane legacy runs are paused
    // until `prepareReceiptSlotsBatch` has assigned every existing receipt.
    dispatchReadyAt: v.optional(v.number()),
    selectedHandleCount: v.number(),
    terminalReceiptCount: v.number(),
    failedReceiptCount: v.number(),
    inFlightCount: v.number(),
    reservedMicros: v.number(),
    chargedMicros: v.number(),
    controls: v.object({
      resultsLimit: v.number(),
      daysBack: v.optional(v.number()),
      skipPinnedPosts: v.boolean(),
      pinnedPostPolicy: v.optional(
        v.union(v.literal("exclude_all"), v.literal("include_recent")),
      ),
      concurrency: v.number(),
      costPerProfileMicros: v.number(),
      budgetMicros: v.number(),
      ignoreCheckpoint: v.boolean(),
      ignoreCooldown: v.boolean(),
    }),
    createdBy: v.string(),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status_createdAt", ["status", "createdAt"])
    .index("by_mode_createdAt", ["mode", "createdAt"])
    .index("by_mode_dailyDayKey", ["mode", "dailyDayKey"])
    .index("by_snapshot", ["sourceSnapshotKey"]),
  // Keep frequent progress updates separate from the frozen run and its lease readers.
  ingestionRunProgress: defineTable({
    runId: v.id("ingestionRuns"),
    terminalReceiptCount: v.number(),
    failedReceiptCount: v.number(),
  }).index("by_runId", ["runId"]),
  // The host timer freezes one active-source snapshot for each Belgrade day.
  // A pending row survives while an older durable run is resumed, so finishing
  // yesterday's work cannot silently consume today's only timer invocation.
  ingestionDailySnapshots: defineTable({
    dayKey: v.string(),
    sourceSnapshotKey: v.string(),
    selectedHandles: v.array(v.string()),
    selectedHandleCount: v.number(),
    status: durableDailySnapshotStatus,
    runId: v.optional(v.id("ingestionRuns")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_dayKey", ["dayKey"])
    .index("by_status_dayKey", ["status", "dayKey"])
    .index("by_runId", ["runId"]),
  ingestionRunChunks: defineTable({
    runId: v.id("ingestionRuns"),
    ordinal: v.number(),
    handleCount: v.number(),
    terminalReceiptCount: v.number(),
    status: durableIngestionRunStatus,
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_run_ordinal", ["runId", "ordinal"])
    .index("by_run_status", ["runId", "status"]),
  ingestionRunHandleReceipts: defineTable({
    runId: v.id("ingestionRuns"),
    chunkId: v.id("ingestionRunChunks"),
    handle: v.string(),
    status: durableIngestionReceiptStatus,
    attemptCount: v.number(),
    // Provider attempts are separate from receipt claims: an interrupted
    // receipt may be claimed again and every outbound paid request must remain
    // auditable and chargeable.
    providerAttemptCount: v.optional(v.number()),
    apifyAcquisition: v.optional(apifyAcquisitionReceipt),
    acquisitionIssues: v.optional(v.array(acquisitionIssue)),
    failedSavedPosts: v.optional(v.array(v.object({ scrapedPostId: v.id("scrapedPosts"), reason: v.string() }))),
    // This is written only after the fetched provider result has crossed the
    // durable scraped-post boundary. A charge alone is never evidence that a
    // post can safely be processed or reported as fetched after a crash.
    providerResultStatus: v.optional(
      v.union(v.literal("persisted"), v.literal("no_post")),
    ),
    persistedPostCount: v.optional(v.number()),
    // The current saved post is tied to this receipt. Protocol 2 retains the
    // complete bounded fetch window and advances one post at a time under the
    // existing single AI lease. Fields remain optional for live v1 receipts.
    scrapedPostId: v.optional(v.id("scrapedPosts")),
    scrapedPostSourceRevision: v.optional(v.number()),
    savedPostLinks: v.optional(v.array(v.object({
      scrapedPostId: v.id("scrapedPosts"),
      sourceRevision: v.number(),
      postId: v.string(),
      instagramPostUrl: v.string(),
    }))),
    processingPostIndex: v.optional(v.number()),
    processingFailedPostCount: v.optional(v.number()),
    processingAttemptCount: v.optional(v.number()),
    reservedMicros: v.optional(v.number()),
    chargedMicros: v.optional(v.number()),
    leaseOwner: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    // A post can be safely fetched while its existing AI worker is still
    // finishing. Keep the paid-fetch receipt retryable without hot-looping the
    // AI lease or consuming its provider budget again.
    retryNotBeforeAt: v.optional(v.number()),
    // A fixed execution lane prevents concurrent host workers from claiming
    // the same first queued receipt and triggering Convex OCC retries.
    executionSlot: v.optional(v.number()),
    outcomeDetail: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    terminalAt: v.optional(v.number()),
  })
    .index("by_run_handle", ["runId", "handle"])
    .index("by_run_status", ["runId", "status"])
    .index("by_run_status_executionSlot", ["runId", "status", "executionSlot"])
    .index("by_run_status_executionSlot_retryNotBeforeAt", [
      "runId",
      "status",
      "executionSlot",
      "retryNotBeforeAt",
    ])
    .index("by_run_status_executionSlot_leaseExpiresAt", [
      "runId",
      "status",
      "executionSlot",
      "leaseExpiresAt",
    ])
    .index("by_run_status_retryNotBeforeAt", [
      "runId",
      "status",
      "retryNotBeforeAt",
    ])
    .index("by_run_status_leaseExpiresAt", [
      "runId",
      "status",
      "leaseExpiresAt",
    ])
    .index("by_run_status_providerResultStatus", [
      "runId",
      "status",
      "providerResultStatus",
    ])
    .index("by_chunk_status", ["chunkId", "status"]),
  eventAuditLog: defineTable({
    eventId: v.id("events"),
    action: v.string(),
    actor: v.optional(v.string()),
    patchJson: v.optional(v.string()),
    note: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_event", ["eventId"])
    .index("by_createdAt", ["createdAt"]),
  reconciliationAudits: defineTable({
    sourceOccurrenceId: v.optional(v.id("sourceOccurrences")),
    canonicalEventId: v.optional(v.id("events")),
    candidateEventIds: v.array(v.id("events")),
    mode: v.union(
      v.literal("shadow"),
      v.literal("applied"),
      v.literal("rejected"),
    ),
    strategy: v.string(),
    relation: v.string(),
    action: v.string(),
    policyVersion: v.number(),
    decisionJson: v.string(),
    planJson: v.string(),
    legacyOutcome: v.optional(reconciliationLegacyOutcome),
    shadowMatches: v.optional(v.boolean()),
    shadowComparisonBasis: v.optional(v.literal("post_write_counterfactual")),
    shadowComparisonStatus: v.optional(
      v.union(
        v.literal("match"),
        v.literal("mismatch"),
        v.literal("indeterminate"),
      ),
    ),
    shadowComparisonReason: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_source_occurrence_createdAt", [
      "sourceOccurrenceId",
      "createdAt",
    ])
    .index("by_canonical_event_createdAt", ["canonicalEventId", "createdAt"])
    .index("by_mode_createdAt", ["mode", "createdAt"]),
  reconciliationRolloutState: defineTable({
    key: v.string(),
    policyVersion: v.number(),
    coverageStartAt: v.number(),
    coverageEndAt: v.number(),
    expectedOccurrenceCount: v.number(),
    comparedCount: v.number(),
    matchedCount: v.number(),
    mismatchCount: v.number(),
    indeterminateCount: v.number(),
    errorCount: v.number(),
    evidenceDigestSha256: v.string(),
    operatorEnabled: v.boolean(),
    ingestionApplyEnabled: v.optional(v.boolean()),
    reviewedBy: v.string(),
    note: v.string(),
    verificationKind: v.union(
      v.literal("operator_report_v1"),
      v.literal("server_full_outcome_v1"),
    ),
    verificationPhase: v.optional(
      v.union(
        v.literal("scanning"),
        v.literal("blocked"),
        v.literal("ready_for_review"),
        v.literal("enabled"),
      ),
    ),
    verificationRunId: v.optional(v.string()),
    verificationCursor: v.optional(v.string()),
    verificationStartedAt: v.optional(v.number()),
    verificationTopologyEpoch: v.optional(v.number()),
    verifiedOperationKinds: v.optional(
      v.array(reconciliationVerifiedOperationKind),
    ),
    verifiedConsolidationEvidenceCount: v.optional(v.number()),
    reviewedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  savedEventMigrationState: defineTable({
    key: v.string(),
    phase: v.union(
      v.literal("backfill"),
      v.literal("canonical_audit"),
      v.literal("blocked"),
      v.literal("ready_for_review"),
      v.literal("cutover_enabled"),
    ),
    cursor: v.optional(v.string()),
    isDone: v.boolean(),
    scannedCount: v.number(),
    insertedCount: v.number(),
    alreadyCanonicalCount: v.number(),
    duplicateLegacyRowCount: v.number(),
    missingUserCount: v.number(),
    conflictCount: v.number(),
    timestampMismatchCount: v.number(),
    mismatchCount: v.number(),
    canonicalAuditCursor: v.optional(v.string()),
    canonicalAuditDone: v.optional(v.boolean()),
    canonicalScannedCount: v.optional(v.number()),
    canonicalUniqueRowCount: v.optional(v.number()),
    canonicalDuplicateRowCount: v.optional(v.number()),
    readCutoverEnabled: v.optional(v.boolean()),
    writeCutoverEnabled: v.optional(v.boolean()),
    cutoverGeneration: v.optional(v.number()),
    cutoverEnabled: v.boolean(),
    reviewedBy: v.optional(v.string()),
    reviewNote: v.optional(v.string()),
    reviewedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  publicationMigrationState: defineTable({
    key: v.literal("materialized-publication-v1"),
    policyVersion: v.number(),
    phase: v.union(
      v.literal("backfill"),
      v.literal("audit"),
      v.literal("blocked"),
      v.literal("ready_for_review"),
      v.literal("cutover_enabled"),
    ),
    backfillCursor: v.optional(v.string()),
    backfillDone: v.boolean(),
    scannedCount: v.number(),
    updatedCount: v.number(),
    mismatchCount: v.number(),
    auditCursor: v.optional(v.string()),
    auditStartedAt: v.optional(v.number()),
    sourceTopologyEpoch: v.optional(v.number()),
    auditDone: v.boolean(),
    auditScannedCount: v.number(),
    auditDriftCount: v.number(),
    readCutoverEnabled: v.boolean(),
    reviewedBy: v.optional(v.string()),
    reviewNote: v.optional(v.string()),
    reviewedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  automaticUniqueApprovalState: defineTable({
    key: v.literal("automatic-unique-approval-v1"),
    cursor: v.union(v.string(), v.null()),
    completedCycles: v.number(),
    scannedCount: v.number(),
    approvedCount: v.number(),
    classificationErrorCount: v.optional(v.number()),
    lastCycleCompletedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  // Diagnostics and bounded recovery live separately from event revisions.
  // Observing a hold must not make a source-grounded event look edited.
  automaticApprovalHolds: defineTable({
    eventId: v.id("events"),
    expectedUpdatedAt: v.number(),
    holdReason: v.string(),
    repairCategory: v.string(),
    sourcePostId: v.optional(v.id("scrapedPosts")),
    sourceRevision: v.optional(v.number()),
    diagnosticJson: v.string(),
    status: v.union(v.literal("held"), v.literal("queued"), v.literal("processing"), v.literal("resolved")),
    repairAttemptCount: v.number(),
    lastRepairReason: v.optional(v.string()),
    nextRetryAt: v.number(),
    leaseOwner: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    observedAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_event", ["eventId"])
    .index("by_status_nextRetryAt", ["status", "nextRetryAt"])
    .index("by_repairCategory_status_nextRetryAt", ["repairCategory", "status", "nextRetryAt"]),
  // One immutable, bounded provider attempt for each exact source review key.
  sourceConflictReviews: defineTable({
    reviewKey: v.string(),
    sourcePostId: v.id("scrapedPosts"),
    sourceRevision: v.number(),
    sourceFingerprint: v.string(),
    policyVersion: v.number(),
    contextJson: v.string(),
    dayKey: v.string(),
    status: v.union(v.literal("claimed"), v.literal("transport_started"), v.literal("completed"), v.literal("failed"), v.literal("transport_unknown")),
    owner: v.string(),
    leaseExpiresAt: v.number(),
    requestStartedAt: v.optional(v.number()),
    resultJson: v.optional(v.string()),
    rawResponseJson: v.optional(v.string()),
    responseId: v.optional(v.string()),
    usageJson: v.optional(v.string()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_reviewKey", ["reviewKey"])
    .index("by_sourcePostId_policyVersion", ["sourcePostId", "policyVersion"])
    .index("by_dayKey", ["dayKey"]),
  eventDomainMigrationState: defineTable({
    key: v.string(),
    phase: v.string(),
    cursor: v.optional(v.string()),
    attempt: v.optional(v.number()),
    isDone: v.optional(v.boolean()),
    scannedCount: v.number(),
    updatedCount: v.number(),
    mismatchCount: v.number(),
    unchangedCount: v.optional(v.number()),
    skippedCount: v.optional(v.number()),
    errorCount: v.optional(v.number()),
    auditDetailsJson: v.optional(v.string()),
    quarantinedLineageMarkerCount: v.optional(v.number()),
    skipReasonCountsJson: v.optional(v.string()),
    topologyEpoch: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  sourceOccurrenceTopologyEpoch: defineTable({
    key: v.literal("source-occurrence-topology-v1"),
    currentEpoch: v.number(),
    verifiedEpoch: v.number(),
    lastUnverifiedEpoch: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),
  campaignLineageReattestations: defineTable({
    migrationKey: v.literal("campaign-lineage-reattestation-v1"),
    eventId: v.id("events"),
    attestationOperationId: v.string(),
    outcome: v.union(v.literal("reattested"), v.literal("quarantined")),
    sourceCount: v.number(),
    evidenceDigest: v.string(),
    reason: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_migration_event", ["migrationKey", "eventId"])
    .index("by_outcome_updatedAt", ["outcome", "updatedAt"]),
  legacySourceOccurrenceAdmissions: defineTable({
    migrationKey: v.literal("legacy-source-occurrence-admission-v1"),
    eventId: v.id("events"),
    sourceLinkId: v.id("instagramEventSources"),
    receiptId: v.id("instagramSourceOccurrenceReceipts"),
    sourceDocumentId: v.id("scrapedPosts"),
    sourceIdentity: v.string(),
    sourceOccurrenceKey: v.string(),
    evidenceDigestSha256: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_source_occurrence", [
      "migrationKey",
      "sourceIdentity",
      "sourceOccurrenceKey",
    ])
    .index("by_event", ["migrationKey", "eventId"]),
  venueAuditLog: defineTable({
    venueId: v.id("venues"),
    action: v.string(),
    actor: v.optional(v.string()),
    beforeJson: v.string(),
    afterJson: v.string(),
    note: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_venue", ["venueId"])
    .index("by_createdAt", ["createdAt"]),
});
