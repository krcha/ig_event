import { type ExtractedEventData } from "@/lib/ai/extract-event-data";
import { buildIngestionVenueResolver, type IngestionVenueResolver, type IngestionVenueResolverSnapshotInput, resolveIngestionVenue } from "@/lib/domain/venues/index";
import { canonicalizeVenueNameDetailed, type CanonicalVenueAliasesByHandle, normalizeExtractedArtists, normalizeExtractedDescription, normalizeHandle, normalizeVenueComparableText, toSearchableText, type VenueNormalization } from "@/lib/pipeline/venue-normalization";
import { type InstagramScrapedPost } from "@/lib/scraper/instagram-scraper";
import { canonicalizeEventType } from "@/lib/taxonomy/venue-types";
import { normalizeConfidenceScore } from "@/lib/utils/confidence";
import type { PrepareEventResult } from "@/lib/pipeline/ingestion/contracts";
import { buildExtractionFieldEvidence, buildSkippedExtractionScorecard } from "@/lib/pipeline/ingestion/extraction-scorecard";
import { repairDescriptionForArtistFallback } from "@/lib/pipeline/ingestion/occurrence-coalescing";
import { expandNormalizedDateRange, getEventDateFilterContext, normalizeEventDate } from "@/lib/pipeline/ingestion/parsing-date";
import { buildIndependentPostTextEvidence, buildPostTextEvidence, dedupeArtistDisplayNames, extractPostAltTextEvidence, formatArtistTitleList, titleContainsAlphanumeric } from "@/lib/pipeline/ingestion/parsing-event-text";
import { normalizeEventTitle } from "@/lib/pipeline/ingestion/parsing-event-title";
import { extractSplitEventCandidates, getRecurringModelScheduleContext, hasMalformedCombinedWeekdayDateSchedule, hasRecurringScheduleStartSuspicion } from "@/lib/pipeline/ingestion/parsing-schedule";
import { isHashtagOnlySourceIdentity } from "@/lib/pipeline/ingestion/parsing-source-evidence";
import { normalizeTicketPrice, resolveEventTimeFromExtractionAndEvidence } from "@/lib/pipeline/ingestion/parsing-time";
import { isVerifiedEventVenueEvidence } from "@/lib/pipeline/ingestion/structured-fact-verification";
import { normalizeString } from "@/lib/pipeline/ingestion/values";
import { findPositiveLocativeVenueHandleEvidence } from "@/lib/domain/venues/normalization";
import { programmeDates, retrospectiveOnly } from "@/lib/events/programme-notice";
import type { StructuredFactExtractionResult } from "@/lib/pipeline/ingestion/structured-fact-contracts";
import { prepareStructuredFactsForPersistence } from "@/lib/pipeline/ingestion/structured-fact-persistence";
import { finalizeStructuredFactVariants } from "@/lib/pipeline/ingestion/structured-fact-finalization";
import { buildStructuredFactVariants } from "@/lib/pipeline/ingestion/structured-fact-variants";
import { bindTourVariants } from "@/lib/pipeline/ingestion/tour-schedule";
import { produceCarouselStructuredFacts } from "@/lib/pipeline/ingestion/carousel-structured-facts";
export { CAPTION_ONLY_VIDEO_AUTO_APPROVE_MIN_CONFIDENCE } from "@/lib/pipeline/ingestion/structured-fact-policy";

export function isVideoPostWithoutSelectedImage(
  post: InstagramScrapedPost,
  selectedImageUrl: string | null,
): boolean {
  if (selectedImageUrl) {
    return false;
  }
  const postType = normalizeString(post.postType).toLowerCase();
  return postType.includes("video") || postType.includes("reel");
}

export function normalizeVenue(
  post: InstagramScrapedPost,
  rawModelVenue: string,
  resolver: IngestionVenueResolver,
  sourceRolesByHandle: Record<string, "venue" | "promoter" | "unknown"> = {},
  rawModelTitle = "",
  options: { allowOwnLocativeVenueEvidence?: boolean; allowSourceAccountFallback?: boolean } = {},
): VenueNormalization {
  const normalizedSourceHandle = normalizeHandle(post.username);
  const sourceRole = sourceRolesByHandle[normalizedSourceHandle];
  const ordinaryResolution = resolveIngestionVenue(resolver, {
    allowSourceAccountFallback: options.allowSourceAccountFallback,
    postingProviderHandle: post.username,
    rawVenueClaim: rawModelVenue,
    locationName: post.locationName,
    evidenceTexts: [
      post.caption,
      extractPostAltTextEvidence(post.altText),
    ],
    sourceRole,
  });

  const ownBrand = resolver.canonicalVenueNamesByHandle[normalizedSourceHandle] ?? "";
  if (
    options.allowOwnLocativeVenueEvidence &&
    sourceRole === "venue" &&
    ownBrand &&
    normalizeVenueComparableText(rawModelVenue) === normalizeVenueComparableText(ownBrand)
  ) {
    const evidenceTexts = [post.caption ?? "", extractPostAltTextEvidence(post.altText)];
    const ownVenueNames = [ownBrand, ...(resolver.canonicalVenueAliasesByHandle[normalizedSourceHandle] ?? [])];
    const ownLocativeEvidence = evidenceTexts.map((evidenceText) =>
      findPositiveLocativeVenueHandleEvidence({ evidenceText, handle: normalizedSourceHandle, venueNames: ownVenueNames }),
    ).find((value) => value !== null);
    const hasOtherLocativeHandle = Object.entries(resolver.canonicalVenueNamesByHandle).some(([handle, name]) =>
      handle !== normalizedSourceHandle && evidenceTexts.some((evidenceText) =>
        findPositiveLocativeVenueHandleEvidence({
          evidenceText,
          handle,
          venueNames: [name, ...(resolver.canonicalVenueAliasesByHandle[handle] ?? [])],
        }),
      ),
    );
    if (ownLocativeEvidence && !hasOtherLocativeHandle) {
      const locatedOwnVenue = resolveIngestionVenue(resolver, {
        allowSourceAccountFallback: false,
        postingProviderHandle: "",
        rawVenueClaim: ownBrand,
        evidenceTexts: [ownLocativeEvidence],
        sourceRole: "promoter",
      });
      if (normalizeVenueComparableText(locatedOwnVenue.venue ?? "") === normalizeVenueComparableText(ownBrand)) {
        return locatedOwnVenue;
      }
    }
  }
  const titleVenue = sourceRole === "promoter" && ownBrand &&
    normalizeVenueComparableText(rawModelVenue) === normalizeVenueComparableText(ownBrand)
      ? canonicalizeVenueNameDetailed(rawModelTitle, resolver.canonicalVenueNamesByHandle, {
          canonicalVenueAliasesByHandle: resolver.canonicalVenueAliasesByHandle,
        })
      : null;
  const titleVenueName = titleVenue && titleVenue.reason !== "compatible"
    ? titleVenue.venue
    : "";
  const titleHashtag = toSearchableText(rawModelTitle);
  const hasMatchingVenueHashtag = Boolean(
    titleHashtag &&
    [...(post.caption ?? "").matchAll(/(?:^|[^\p{L}\p{N}._])#([\p{L}\p{N}._]+)/gu)]
      .some((match) => toSearchableText(match[1] ?? "") === titleHashtag),
  );
  if (
    titleVenueName &&
    normalizeVenueComparableText(titleVenueName) !==
      normalizeVenueComparableText(ownBrand) &&
    hasMatchingVenueHashtag
  ) {
    const titleResolution = resolveIngestionVenue(resolver, {
      postingProviderHandle: post.username,
      rawVenueClaim: titleVenueName,
      locationName: post.locationName,
      evidenceTexts: [post.caption, extractPostAltTextEvidence(post.altText)],
      sourceRole,
    });
    if (
      titleResolution.venue &&
      normalizeVenueComparableText(titleResolution.venue) ===
        normalizeVenueComparableText(titleVenueName)
    ) {
      return {
        ...titleResolution,
        rawModelVenue: rawModelVenue.trim(),
        source: "evidence_name",
      };
    }
  }
  return ordinaryResolution;
}

export function produceStructuredFactsForInsert(
  ...args: Parameters<typeof produceStructuredFactsForScope>
): StructuredFactExtractionResult[] {
  const [post, extracted] = args;
  if (extracted._carouselContractVersion === "carousel_evidence_v1") {
    const options = args[6] ?? {};
    const rawExtractionJson = options.rawExtractionJson ?? JSON.stringify(extracted);
    return produceCarouselStructuredFacts({ post, extracted, prepare: (scopedPost, scopedExtracted, scopedImageUrl, verifiedDay) =>
      produceStructuredFactsForScope(scopedPost, scopedExtracted, scopedImageUrl,
        args[3], args[4], args[5], { ...options, rawExtractionJson,
          programmeCaptionForVenueConflict: post.caption,
          carouselSource: { post, rowCount: extracted.schedule_entries.length, verifiedDay } }) });
  }
  return produceStructuredFactsForScope(...args);
}

function produceStructuredFactsForScope(
  post: InstagramScrapedPost,
  extracted: ExtractedEventData,
  selectedImageUrl: string | null,
  canonicalVenueNamesByHandle: Record<string, string>,
  _venueNameOverridesByHandle: Record<string, string>,
  configuredVenueNamesByHandle: Record<string, string> = {},
  options: {
    eventDateFilterNow?: Date;
    preserveExplicitDateEvidenceRelativeFlag?: boolean;
    sourceRolesByHandle?: Record<string, "venue" | "promoter" | "unknown">;
    canonicalVenueAliasesByHandle?: CanonicalVenueAliasesByHandle;
    canonicalVenueLocationsByHandle?: Record<string, string>;
    venueResolverSnapshot?: IngestionVenueResolverSnapshotInput;
    rawExtractionJson?: string;
    carouselSource?: { post: InstagramScrapedPost; rowCount: number; verifiedDay?: string };
    programmeCaptionForVenueConflict?: string | null;
  } = {},
): StructuredFactExtractionResult[] {
  const extractionContractVersion = normalizeString(extracted.extraction_contract_version);
  const usesStructuredEvidence = extractionContractVersion === "event_evidence_v2";
  const nonEventReason = normalizeString(extracted.non_event_reason);
  const caption = options.programmeCaptionForVenueConflict ?? post.caption ?? "";
  // A recap saying "see you over the next four days" is not four
  // separate performances. Preserve any independently dated row or poster.
  const schedule = extracted.schedule_entries;
  const repeatRecap = !options.carouselSource && Array.isArray(schedule) && schedule.length > 1 &&
    schedule.every(r => r?.date_evidence?.source === "caption" && r.date_evidence.is_relative &&
      !!r.date_evidence.exact_text && r.date_evidence.exact_text === schedule[0].date_evidence.exact_text &&
      r.source_text === schedule[0].source_text && r.title === schedule[0].title &&
      !r.time && !r.artists?.length && !r.poster_evidence?.length) &&
    /\b(?:otvorio je|otvorila je|pocetak festa|bilo nam je|recap|opening night was)\b/.test(toSearchableText(caption)) &&
    /\b(?:naredn\w*|sledec\w*|next) \d+ (?:dan\w*|days)\b/.test(toSearchableText(schedule[0].date_evidence.exact_text)) &&
    programmeDates(caption, 2000).size === 0;
  const recap = extracted.is_event && (repeatRecap || ((options.carouselSource?.rowCount ?? schedule?.length ?? 0) <= 1 &&
    retrospectiveOnly(caption) && programmeDates(caption, 2000).size <= 1));
  if (!extracted.is_event || recap) {
    const normalizedFields: Record<string, unknown> = {
      extractionContractVersion,
      extractionIsEvent: false,
      extractionNonEventReason: nonEventReason || (recap ? "retrospective_only" : ""),
      extractionSourceConflicts: extracted.source_conflicts,
      extractionSourceConflictCount: extracted.source_conflicts.length,
      dateEvidence: extracted.date_evidence,
      timeEvidence: extracted.time_evidence,
      sharedScheduleContext: extracted.shared_schedule_context,
      sourceGroundingInstagramPostId: normalizeString(post.postId) || null,
      sourceGroundingInstagramPostUrl: normalizeString(post.instagramPostUrl) || null,
      sourceGroundingInstagramHandle: normalizeHandle(post.username) || null,
      normalizedIsValid: false,
      normalizedInvalidReason: "not_event",
      moderationAutoApproved: false,
      moderationAutoApproveRule: null,
      moderationPendingReasons: [],
      moderationSignals: ["not_event"],
      extractionScorecard: buildSkippedExtractionScorecard({
        baseConfidenceScore: normalizeConfidenceScore(extracted.confidence),
        fieldConfirmation: extracted.field_confirmation,
        normalizedInvalidReason: "not_event",
      }),
    };
    return [{ kind: "skip", reason: "not_event", normalizedFields }];
  }
  const eventType = canonicalizeEventType(normalizeString(extracted.category));
  const description = normalizeExtractedDescription(extracted.description);
  const rawExtractedTime = normalizeString(extracted.time ?? undefined);
  const rawExtractedDate = normalizeString(extracted.date);
  const price = normalizeString(extracted.price);
  const currency = normalizeString(extracted.currency);
  const ticketPrice = normalizeTicketPrice(price, currency);
  const confidence = normalizeConfidenceScore(extracted.confidence);
  const canonicalVenueAliasesByHandle = options.canonicalVenueAliasesByHandle ?? {};
  const canonicalVenueLocationsByHandle = options.canonicalVenueLocationsByHandle ?? {};
  const ingestionVenueResolver = buildIngestionVenueResolver({
    canonicalVenueAliasesByHandle,
    canonicalVenueNamesByHandle,
    configuredVenueNamesByHandle,
    venueResolverSnapshot: options.venueResolverSnapshot,
  });
  const venueNormalization = normalizeVenue(
    post,
    extracted.venue,
    ingestionVenueResolver,
    options.sourceRolesByHandle,
    extracted.title,
    {
      allowSourceAccountFallback: !usesStructuredEvidence ||
        options.sourceRolesByHandle?.[normalizeHandle(post.username)] === "venue",
      allowOwnLocativeVenueEvidence: extracted._extractionPolicyVersion === "event_quality_v1" &&
        extracted.schedule_entries.length === 1,
    },
  );
  const normalizedVenue = venueNormalization.venue ?? "";
  const canonicalVenueEvidenceSource =
    venueNormalization.source === "evidence_handle" ||
    venueNormalization.source === "evidence_name"
      ? venueNormalization.source
      : null;
  const normalizedSourceHandle = normalizeHandle(post.username);
  const sourceRole = options.sourceRolesByHandle?.[normalizedSourceHandle];
  const sourceAccountVenueId = ingestionVenueResolver.venueIdByProviderHandle.get(normalizedSourceHandle);
  const sourceAccountVenue = sourceAccountVenueId
    ? ingestionVenueResolver.snapshot.venueById.get(sourceAccountVenueId)
    : undefined;
  const configuredVenueName = sourceAccountVenue?.name ?? canonicalVenueNamesByHandle[normalizedSourceHandle];
  const configuredVenueLocation =
    canonicalVenueLocationsByHandle[normalizedSourceHandle] ?? "";
  const configuredSourceName =
    configuredVenueNamesByHandle[normalizedSourceHandle] ?? configuredVenueName ?? "";
  const rawModelVenue = normalizeString(extracted.venue);
  const rawModelVenueCanonicalization = rawModelVenue
    ? canonicalizeVenueNameDetailed(rawModelVenue, ingestionVenueResolver.snapshot.canonicalVenueNamesByHandle, {
        canonicalVenueAliasesByHandle: ingestionVenueResolver.canonicalVenueAliasesByHandle,
      })
    : null;
  const normalizedRawModelVenue = rawModelVenueCanonicalization &&
    rawModelVenueCanonicalization.reason !== "compatible"
    ? rawModelVenueCanonicalization.venue
    : rawModelVenue;
  const rawModelVenueMatchesConfiguredVenue =
    !normalizedRawModelVenue ||
    normalizeVenueComparableText(normalizedRawModelVenue) ===
      normalizeVenueComparableText(configuredVenueName ?? "");
  const rawModelVenueMatchesConfiguredLocation = Boolean(
    rawModelVenue &&
      configuredVenueLocation &&
      normalizeVenueComparableText(rawModelVenue) ===
        normalizeVenueComparableText(configuredVenueLocation),
  );
  const exactCanonicalVenueSource = Boolean(
    configuredVenueName &&
      normalizeVenueComparableText(normalizedVenue) ===
        normalizeVenueComparableText(configuredVenueName),
  );
  const trustedVenueSource =
    (sourceRole === "venue" || sourceRole === "unknown") &&
    exactCanonicalVenueSource &&
    (rawModelVenueMatchesConfiguredVenue ||
      (sourceRole === "venue" && rawModelVenueMatchesConfiguredLocation));
  const titleNormalization = normalizeEventTitle(
    post,
    extracted,
    venueNormalization,
    canonicalVenueNamesByHandle,
    canonicalVenueAliasesByHandle,
    configuredVenueNamesByHandle,
  );
  const title = normalizeString(titleNormalization.title);
  const postTextEvidence = buildPostTextEvidence(post, extracted);
  const independentPostTextEvidence = buildIndependentPostTextEvidence(post);
  const extractedTimeResolution = resolveEventTimeFromExtractionAndEvidence({
    rawDate: rawExtractedDate,
    rawTime: rawExtractedTime,
    textEvidence: [
      { source: "description", text: description },
      { source: "source_caption", text: extracted.source_caption },
      { source: "caption", text: post.caption },
      { source: "post_alt_text", text: extractPostAltTextEvidence(post.altText) },
    ],
  });
  const time = extractedTimeResolution.time;
  const extractedTimeIssues = extractedTimeResolution.issues;
  const dateNormalization = normalizeEventDate(
    normalizeString(extracted.date),
    postTextEvidence,
    post.postedAt,
  );
  const expandedRangeDates = expandNormalizedDateRange(
    rawExtractedDate,
    post.postedAt,
    postTextEvidence,
  );
  let candidateDates =
    expandedRangeDates && expandedRangeDates.length > 1
      ? expandedRangeDates
      : dateNormalization.isoDate
        ? [dateNormalization.isoDate]
        : [];
  const modelScheduleEvidence = extracted.schedule_entries
    .map((entry) => normalizeString(entry.source_text))
    .filter(Boolean);
  const modelRecurringSourceText = modelScheduleEvidence.join("\n");
  const recurringScheduleContext = getRecurringModelScheduleContext(
    post,
    extracted.schedule_entries,
  );
  const recurringScheduleEvidenceText = [
    modelRecurringSourceText,
    post.caption,
    extractPostAltTextEvidence(post.altText),
  ]
    .map((value) => normalizeString(value))
    .filter(Boolean)
    .join("\n");
  const rejectedRecurringModelSchedule =
    hasRecurringScheduleStartSuspicion(recurringScheduleEvidenceText) &&
    (!recurringScheduleContext || recurringScheduleContext.sourcePlanCoverageRejected);
  if (rejectedRecurringModelSchedule) {
    candidateDates = [];
  }
  const malformedCombinedSchedule = hasMalformedCombinedWeekdayDateSchedule(
    [
      normalizeString(post.caption || extracted.source_caption),
      extractPostAltTextEvidence(post.altText),
    ].filter(Boolean).join("\n"),
  );
  const splitEventCandidates =
    malformedCombinedSchedule || rejectedRecurringModelSchedule
      ? []
      : extractSplitEventCandidates(
        post,
        extracted,
        eventType,
        normalizedVenue,
      );
  // An unresolved carousel date cannot turn a single performance into
  // daily sessions across every day of a shared festival range.
  if (malformedCombinedSchedule || (options.carouselSource && !rawExtractedDate &&
      candidateDates.length > 1 && extracted.source_conflicts.some(conflict => conflict.field === "date"))) {
    candidateDates = [];
  }
  const usesSplitEventCandidates = splitEventCandidates.length > 0;
  const extractedArtists = dedupeArtistDisplayNames(
    normalizeExtractedArtists(extracted.artists),
    extracted.source_conflicts,
  )
    .filter((artist) => titleContainsAlphanumeric(artist))
    .filter((artist) => !isHashtagOnlySourceIdentity(artist, post, modelScheduleEvidence));
  const artistFallbackTitle = titleNormalization.usedFallback
    ? formatArtistTitleList(extractedArtists)
    : "";
  const baseTitle = artistFallbackTitle || title;
  const baseTitleSource = artistFallbackTitle ? "artist_fallback" : titleNormalization.source;
  const baseTitleUsedFallback = titleNormalization.usedFallback && !artistFallbackTitle;
  const baseDescription = artistFallbackTitle
    ? repairDescriptionForArtistFallback({
        description,
        previousTitle: title,
        artists: extractedArtists,
        eventType,
        venue: normalizedVenue,
      })
    : description;
  const eventDateFilter = getEventDateFilterContext(options.eventDateFilterNow);
  const isCaptionOnlyVideo = isVideoPostWithoutSelectedImage(post, selectedImageUrl);
  const extractionMode = selectedImageUrl ? "poster" : "caption_only";
  const missingImage = !selectedImageUrl;
  const topLevelVenueEvidenceVerified =
    !usesStructuredEvidence ||
    isVerifiedEventVenueEvidence({
      venue: normalizedVenue,
      rawEvidenceValue: rawModelVenue,
      extracted,
      splitSourceLine: null,
      splitEvidenceSource: "unknown",
      post,
      hasPoster: Boolean(selectedImageUrl),
      trustedVenueSource,
      sharedVenueVerified: false,
      canonicalHandleEvidenceVerified:
        canonicalVenueEvidenceSource !== null,
    });
  const explicitModelVenueEvidenceVerified =
    usesStructuredEvidence &&
    Boolean(normalizedRawModelVenue) &&
    normalizeString(normalizedRawModelVenue) !== normalizeString(normalizedVenue) &&
    isVerifiedEventVenueEvidence({
      venue: normalizedRawModelVenue,
      rawEvidenceValue: rawModelVenue,
      extracted,
      splitSourceLine: null,
      splitEvidenceSource: "unknown",
      post,
      hasPoster: Boolean(selectedImageUrl),
      trustedVenueSource: false,
      sharedVenueVerified: false,
    });
  const verifiedNamedModelVenueConflict = Boolean(
    sourceRole === "venue" &&
      exactCanonicalVenueSource &&
      normalizedRawModelVenue &&
      !rawModelVenueMatchesConfiguredVenue &&
      !rawModelVenueMatchesConfiguredLocation &&
      explicitModelVenueEvidenceVerified,
  );
  const effectiveNormalizedVenue = verifiedNamedModelVenueConflict
    ? normalizedRawModelVenue
    : topLevelVenueEvidenceVerified
      ? normalizedVenue
      : explicitModelVenueEvidenceVerified
        ? normalizedRawModelVenue
        : "";
  const effectiveVenueSource = verifiedNamedModelVenueConflict
    ? "model"
    : topLevelVenueEvidenceVerified
      ? venueNormalization.source
      : explicitModelVenueEvidenceVerified
        ? "model"
        : "unsupported_model_venue_cleared";
  const allowMissingImageForModeration =
    isCaptionOnlyVideo ||
    usesStructuredEvidence ||
    (missingImage && Boolean(normalizeString(post.caption)));
  const normalizedFieldsCommon: Record<string, unknown> = {
    extractionContractVersion,
    extractionIsEvent: extracted.is_event,
    extractionNonEventReason: nonEventReason,
    extractionSourceConflicts: extracted.source_conflicts,
    extractionSourceConflictCount: extracted.source_conflicts.length,
    dateEvidence: extracted.date_evidence,
    timeEvidence: extracted.time_evidence,
    sharedScheduleContext: extracted.shared_schedule_context,
    rawTitle: titleNormalization.rawTitle,
    rawVenue: normalizeString(extracted.venue),
    normalizedVenue: effectiveNormalizedVenue,
    venueSource: effectiveVenueSource,
    canonicalVenueEvidenceHandle: venueNormalization.evidenceHandle ?? null,
    canonicalVenueLocation: configuredVenueLocation || null,
    rawVenueMatchesCanonicalLocation: rawModelVenueMatchesConfiguredLocation,
    venueEvidenceVerified:
      topLevelVenueEvidenceVerified || explicitModelVenueEvidenceVerified,
    locationName: venueNormalization.rawLocationName,
    eventType,
    time,
    rawExtractedTime,
    timeSource: extractedTimeResolution.timeSource,
    timeEvidenceText: extractedTimeResolution.timeEvidence?.text ?? null,
    timeInferredFromText: Boolean(
      extractedTimeResolution.timeSource &&
        extractedTimeResolution.timeSource !== "extracted_time" &&
        extractedTimeResolution.timeSource !== "extracted_time_tbd" &&
        extractedTimeResolution.timeSource !== "extracted_time_unparsed",
    ),
    ticketPrice: ticketPrice || null,
    city: normalizeString(extracted.city),
    country: normalizeString(extracted.country),
    confidence,
    extractionMode,
    postType: normalizeString(post.postType).toLowerCase() || null,
    missingImage,
    malformedCombinedSchedule,
    rejectedRecurringModelSchedule,
    moderationAllowMissingImage: allowMissingImageForModeration,
    moderationMissingImageReason: missingImage
      ? allowMissingImageForModeration
        ? "video_caption_only"
        : "no_selected_image"
      : null,
    reasoningNotes: normalizeString(extracted.reasoning_notes),
    sourceCaptionFromModel: normalizeString(extracted.source_caption),
    sourceUrlFromModel: normalizeString(extracted.source_url),
    postAltText: extractPostAltTextEvidence(post.altText) || null,
    sourceGroundingSourceKind: "caption",
    sourceGroundingSourceCaption: normalizeString(post.caption) || null,
    sourceGroundingInstagramPostId: normalizeString(post.postId) || null,
    sourceGroundingInstagramPostUrl: normalizeString(post.instagramPostUrl) || null,
    sourceGroundingInstagramHandle: normalizeHandle(post.username) || null,
    sourceAccountRole: sourceRole ?? "unknown",
    sourceAccountName: configuredSourceName || null,
    trustedVenueSource,
    fieldConfirmation: extracted.field_confirmation,
    extractionFieldEvidence: buildExtractionFieldEvidence(extracted.field_confirmation),
    postTimestamp: post.postedAt,
    filterDateToday: eventDateFilter.todayIsoDate,
    filterDateMaxFuture: eventDateFilter.maxFutureIsoDate,
    filterMaxDaysAhead: eventDateFilter.maxDaysAhead,
    filterDateTimezone: eventDateFilter.timeZone,
  };

  const referenceSplitCandidate = splitEventCandidates[0];
  const referenceDateNormalization = referenceSplitCandidate?.normalizedDate ?? dateNormalization;
  const referenceRawDate = referenceSplitCandidate?.rawDate ?? normalizeString(extracted.date);
  const referenceTitle =
    usesSplitEventCandidates && referenceSplitCandidate ? referenceSplitCandidate.lineTitle : baseTitle;
  const referenceTitleSource =
    usesSplitEventCandidates && referenceSplitCandidate
      ? referenceSplitCandidate.titleSource ?? referenceSplitCandidate.source
      : baseTitleSource;
  const referenceTitleUsedFallback = usesSplitEventCandidates
    ? referenceSplitCandidate?.titleUsedFallback ?? false
    : baseTitleUsedFallback;
  const referenceTitleDerivedFromContext = usesSplitEventCandidates
    ? false
    : titleNormalization.source === "context_derived";
  const referenceTitleContextCandidate = usesSplitEventCandidates
    ? null
    : titleNormalization.contextCandidate;
  const referenceArtists = referenceSplitCandidate
    ? referenceSplitCandidate.titleUsedFallback ||
      (referenceSplitCandidate.artistsWereSanitized && referenceSplitCandidate.artists.length === 0)
      ? []
      : referenceSplitCandidate.artists.length > 0
        ? referenceSplitCandidate.artists
        : extractedArtists
    : extractedArtists;
  const referenceDescription = referenceSplitCandidate?.description ?? baseDescription;
  const referenceTime = referenceSplitCandidate?.time ?? time;

  if (!usesSplitEventCandidates && candidateDates.length === 0) {
    const normalizedFields: Record<string, unknown> = {
      ...normalizedFieldsCommon,
      time: referenceTime || null,
      title: referenceTitle,
      titleSource: referenceTitleSource,
      titleUsedFallback: referenceTitleUsedFallback,
      titleDerivedFromContext: referenceTitleDerivedFromContext,
      titleContextCandidate: referenceTitleContextCandidate,
      rawDate: referenceRawDate,
      rawExtractedDateText: referenceDateNormalization.rawDateText,
      normalizedDate: null,
      dateSource: referenceDateNormalization.source,
      dateConfidence: referenceDateNormalization.confidence,
      dateDistanceFromPostDays: referenceDateNormalization.distanceFromPostDays,
      dateInferredYear: referenceDateNormalization.inferredYear,
      dateSuspiciousYear: referenceDateNormalization.suspiciousYear,
      dateYearSelectionReason: referenceDateNormalization.yearSelectionReason,
      dateReason: referenceDateNormalization.reason ?? null,
      artists: referenceArtists,
      description: referenceDescription,
      dateRangeExpanded: false,
      dateRangeExpandedCount: 0,
      multiEventSplitDetected: false,
      multiEventSplitCount: 0,
      splitEventIndex: 0,
      splitEventTotal: 0,
      splitSource: referenceSplitCandidate?.source ?? null,
      splitSourceLine: null,
      normalizedIsValid: false,
      normalizedInvalidReason: "invalid_date",
      extractionScorecard: buildSkippedExtractionScorecard({
        baseConfidenceScore: confidence,
        fieldConfirmation: extracted.field_confirmation,
        normalizedInvalidReason: "invalid_date",
      }),
    };
    return [
      {
        kind: "skip",
        reason:
          referenceDateNormalization.reason === "missing_date" ? "missing_date" : "invalid_event",
        normalizedFields,
      },
    ];
  }

  if (!normalizedVenue && !usesStructuredEvidence) {
    const normalizedFields: Record<string, unknown> = {
      ...normalizedFieldsCommon,
      time: referenceTime || null,
      title: referenceTitle,
      titleSource: referenceTitleSource,
      titleUsedFallback: referenceTitleUsedFallback,
      titleDerivedFromContext: referenceTitleDerivedFromContext,
      titleContextCandidate: referenceTitleContextCandidate,
      rawDate: referenceRawDate,
      rawExtractedDateText: referenceDateNormalization.rawDateText,
      normalizedDate: referenceDateNormalization.isoDate,
      dateSource: referenceDateNormalization.source,
      dateConfidence: referenceDateNormalization.confidence,
      dateDistanceFromPostDays: referenceDateNormalization.distanceFromPostDays,
      dateInferredYear: referenceDateNormalization.inferredYear,
      dateSuspiciousYear: referenceDateNormalization.suspiciousYear,
      dateYearSelectionReason: referenceDateNormalization.yearSelectionReason,
      dateReason: referenceDateNormalization.reason ?? null,
      artists: referenceArtists,
      description: referenceDescription,
      dateRangeExpanded: !usesSplitEventCandidates && candidateDates.length > 1,
      dateRangeExpandedCount: !usesSplitEventCandidates ? candidateDates.length : 1,
      multiEventSplitDetected: usesSplitEventCandidates,
      multiEventSplitCount: usesSplitEventCandidates ? splitEventCandidates.length : 1,
      splitEventIndex: 1,
      splitEventTotal: usesSplitEventCandidates ? splitEventCandidates.length : 1,
      splitSource: referenceSplitCandidate?.source ?? null,
      splitSourceLine: referenceSplitCandidate?.sourceLine ?? null,
      normalizedIsValid: false,
      normalizedInvalidReason: "invalid_venue",
      extractionScorecard: buildSkippedExtractionScorecard({
        baseConfidenceScore: confidence,
        fieldConfirmation: extracted.field_confirmation,
        normalizedInvalidReason: "invalid_venue",
      }),
    };
    return [{ kind: "skip", reason: "missing_venue", normalizedFields }];
  }

  if (!eventType) {
    const normalizedFields: Record<string, unknown> = {
      ...normalizedFieldsCommon,
      time: referenceTime || null,
      title: referenceTitle,
      titleSource: referenceTitleSource,
      titleUsedFallback: referenceTitleUsedFallback,
      titleDerivedFromContext: referenceTitleDerivedFromContext,
      titleContextCandidate: referenceTitleContextCandidate,
      rawDate: referenceRawDate,
      rawExtractedDateText: referenceDateNormalization.rawDateText,
      normalizedDate: referenceDateNormalization.isoDate,
      dateSource: referenceDateNormalization.source,
      dateConfidence: referenceDateNormalization.confidence,
      dateDistanceFromPostDays: referenceDateNormalization.distanceFromPostDays,
      dateInferredYear: referenceDateNormalization.inferredYear,
      dateSuspiciousYear: referenceDateNormalization.suspiciousYear,
      dateYearSelectionReason: referenceDateNormalization.yearSelectionReason,
      dateReason: referenceDateNormalization.reason ?? null,
      artists: referenceArtists,
      description: referenceDescription,
      dateRangeExpanded: !usesSplitEventCandidates && candidateDates.length > 1,
      dateRangeExpandedCount: !usesSplitEventCandidates ? candidateDates.length : 1,
      multiEventSplitDetected: usesSplitEventCandidates,
      multiEventSplitCount: usesSplitEventCandidates ? splitEventCandidates.length : 1,
      splitEventIndex: 1,
      splitEventTotal: usesSplitEventCandidates ? splitEventCandidates.length : 1,
      splitSource: referenceSplitCandidate?.source ?? null,
      splitSourceLine: referenceSplitCandidate?.sourceLine ?? null,
      normalizedIsValid: false,
      normalizedInvalidReason: "missing_required_fields",
      extractionScorecard: buildSkippedExtractionScorecard({
        baseConfidenceScore: confidence,
        fieldConfirmation: extracted.field_confirmation,
        normalizedInvalidReason: "missing_required_fields",
      }),
    };
    return [
      {
        kind: "skip",
        reason: "invalid_event",
        normalizedFields,
      },
    ];
  }

  const { eventVariants, verifiedSharedTime, verifiedSharedVenue } =
    buildStructuredFactVariants({
      baseDescription,
      baseTitle,
      baseTitleSource,
      baseTitleUsedFallback,
      candidateDates,
      canonicalVenueEvidenceSource,
      configuredVenueLocation,
      configuredVenueName,
      dateNormalization,
      effectiveNormalizedVenue,
      eventType,
      extracted,
      extractedArtists,
      extractedTimeIssues,
      extractedTimeResolution,
      independentPostTextEvidence,
      ingestionVenueResolver,
      normalizedSourceHandle,
      normalizedVenue,
      options,
      post,
      rawExtractedTime,
      rawModelVenue,
      selectedImageUrl,
      sourceRole,
      splitEventCandidates,
      time,
      titleNormalization,
      trustedVenueSource,
      usesSplitEventCandidates,
      usesStructuredEvidence,
      venueNormalization,
    });

  const boundVariants = bindTourVariants(eventVariants, post, extracted, ingestionVenueResolver, options);
  return finalizeStructuredFactVariants({
    allowMissingImageForModeration,
    carouselSource: options.carouselSource,
    candidateDates,
    canonicalVenueEvidenceSource,
    confidence,
    configuredSourceName,
    configuredVenueLocation,
    configuredVenueName,
    description,
    effectiveVenueSource,
    eventDateFilter,
    tourDateFilter: boundVariants.some(variant => variant.tourStop)
      ? getEventDateFilterContext(options.eventDateFilterNow, 365) : undefined,
    eventType,
    eventVariants: boundVariants,
    extracted,
    extractionMode,
    independentPostTextEvidence,
    missingImage,
    normalizedFieldsCommon,
    post,
    postTextEvidence,
    rawExtractionJson:
      options.rawExtractionJson === undefined
        ? JSON.stringify(extracted)
        : options.rawExtractionJson,
    rawModelVenue,
    selectedImageUrl,
    sourceRole,
    splitEventCandidateCount: splitEventCandidates.length,
    ticketPrice,
    trustedVenueSource,
    usesSplitEventCandidates,
    usesStructuredEvidence,
    verifiedSharedTime,
    verifiedSharedVenue,
  });
}

export function prepareEventsForInsert(
  ...args: Parameters<typeof produceStructuredFactsForInsert>
): PrepareEventResult[] {
  return prepareStructuredFactsForPersistence(produceStructuredFactsForInsert(...args));
}
