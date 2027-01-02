import type { ExtractedEventData } from "@/lib/ai/extract-event-data";
import { cities } from "@/lib/events/venue-city";
import {
  prepareModerationDecision,
  unwrapModerationResult,
} from "@/lib/domain/moderation/index";
import {
  combineEventArtistHandleAliases,
  partitionEventEvidenceSourceConflicts,
  selectEarlierConflictingStartTime,
} from "@/lib/events/event-evidence-conflict-policy";
import { isCaptionSourceCoherentWithEvent } from "@/lib/events/event-source-approval";
import { type EventTimeProvenance, TBD_EVENT_TIME } from "@/lib/events/event-time";
import { buildPendingSourceConflictContext } from "@/lib/events/pending-source-conflict-reclassification";
import { isSensibleEventTitleForApproval } from "@/lib/events/event-title-approval";
import { checkEventConsistency } from "@/lib/events/event-validation";
import { NIGHTLIFE_LINEUP_COALESCING_POLICY_VERSION } from "@/lib/events/nightlife-lineup-coalescing";
import { getNonExpiringPublicEventImageUrl } from "@/lib/images/public-event-image";
import type {
  EventDateEvidenceSource,
  EventTimeEvidenceKind,
} from "@/lib/pipeline/ingestion/contracts";
import type { TourVariant } from "@/lib/pipeline/ingestion/tour-schedule";
import { buildExtractionScorecard, buildSkippedExtractionScorecard } from "@/lib/pipeline/ingestion/extraction-scorecard";
import type { getEventDateFilterContext } from "@/lib/pipeline/ingestion/parsing-date";
import { evaluateCoreEventSourceGrounding, getNonEventAutoApprovalBlockers } from "@/lib/pipeline/ingestion/parsing-source-evidence";
import { getOccurrenceSourceNotices } from "@/lib/pipeline/ingestion/occurrence-source-context";
import type { StructuredFactExtractionResult } from "@/lib/pipeline/ingestion/structured-fact-contracts";
import { isVerifiedDateEvidence, isVerifiedEventIdentityEvidence, isVerifiedEventVenueEvidence, isVerifiedTimeEvidence } from "@/lib/pipeline/ingestion/structured-fact-verification";
import { normalizeString } from "@/lib/pipeline/ingestion/values";
import { selectVerifiedSessionClockQuote } from "@/lib/events/event-session";
import { standaloneSourceMonthHeading } from "@/lib/pipeline/ingestion/source-calendar-validation";
import { normalizeHandle, normalizeVenueComparableText } from "@/lib/pipeline/venue-normalization";
import type { InstagramScrapedPost } from "@/lib/scraper/instagram-scraper";

type FinalizeStructuredFactVariantsInput = {
  allowMissingImageForModeration: boolean;
  carouselSource?: { post: InstagramScrapedPost; rowCount: number; verifiedDay?: string };
  candidateDates: readonly string[];
  canonicalVenueEvidenceSource: "evidence_handle" | "evidence_name" | null;
  confidence: number | null;
  configuredSourceName: string;
  configuredVenueLocation: string;
  configuredVenueName?: string;
  description: string;
  effectiveVenueSource: string | null;
  eventDateFilter: ReturnType<typeof getEventDateFilterContext>;
  tourDateFilter?: ReturnType<typeof getEventDateFilterContext>;
  eventType: string;
  eventVariants: readonly TourVariant[];
  extracted: ExtractedEventData;
  extractionMode: "poster" | "caption_only";
  independentPostTextEvidence: string;
  missingImage: boolean;
  normalizedFieldsCommon: Record<string, unknown>;
  post: InstagramScrapedPost;
  postTextEvidence: string;
  rawExtractionJson: string;
  rawModelVenue: string;
  selectedImageUrl: string | null;
  sourceRole?: "venue" | "promoter" | "unknown";
  splitEventCandidateCount: number;
  ticketPrice: string | null;
  trustedVenueSource: boolean;
  usesSplitEventCandidates: boolean;
  usesStructuredEvidence: boolean;
  verifiedSharedTime: boolean;
  verifiedSharedVenue: boolean;
};

export function finalizeStructuredFactVariants({
  allowMissingImageForModeration,
  carouselSource,
  candidateDates,
  canonicalVenueEvidenceSource,
  confidence,
  configuredSourceName,
  configuredVenueLocation,
  configuredVenueName,
  description,
  effectiveVenueSource,
  eventDateFilter,
  tourDateFilter,
  eventType,
  eventVariants,
  extracted,
  extractionMode,
  independentPostTextEvidence,
  missingImage,
  normalizedFieldsCommon,
  post,
  postTextEvidence,
  rawExtractionJson,
  rawModelVenue,
  selectedImageUrl,
  sourceRole,
  splitEventCandidateCount,
  ticketPrice,
  trustedVenueSource,
  usesSplitEventCandidates,
  usesStructuredEvidence,
  verifiedSharedTime,
  verifiedSharedVenue,
}: FinalizeStructuredFactVariantsInput): StructuredFactExtractionResult[] {
  const structuredResults: StructuredFactExtractionResult[] = [];
  const originalPost = carouselSource?.post ?? post;
  const currentPolicy = extracted._extractionPolicyVersion === "event_quality_v1";
  const exactSingleOccurrenceSource =
    eventVariants.length === 1 &&
    (!usesStructuredEvidence ||
      extracted.schedule_entries.length <= 1 ||
      eventVariants[0]?.lineupScheduleCoalesced === true);
  const publicEventImageUrl =
    usesStructuredEvidence && extractionMode === "poster"
      ? undefined
      : getNonExpiringPublicEventImageUrl(selectedImageUrl);

  for (const [index, variant] of eventVariants.entries()) {
    const date = variant.dateNormalization.isoDate;
    const tour = variant.tourStop;
    const variantRawVenue =
      normalizeString(variant.venueEvidenceValue) || rawModelVenue;
    const variantRawVenueMatchesConfiguredLocation = Boolean(
      variantRawVenue &&
        configuredVenueLocation &&
        normalizeVenueComparableText(variantRawVenue) ===
          normalizeVenueComparableText(configuredVenueLocation),
    );
    const variantTrustedVenueSource = Boolean(
      (trustedVenueSource || variant.venueFromSourceAccountFallback) &&
        configuredVenueName &&
        normalizeVenueComparableText(variant.venue) ===
          normalizeVenueComparableText(configuredVenueName),
    );
    const variantUsesCanonicalVenueEvidence = Boolean(
      variant.canonicalVenueEvidenceSource && variant.venue,
    );
    const variantVenueSource = variantTrustedVenueSource
      ? "handle_map"
      : variantUsesCanonicalVenueEvidence
        ? variant.canonicalVenueEvidenceSource
        : variant.venue && variantRawVenue
          ? "model"
          : effectiveVenueSource;
    const eventConsistency = checkEventConsistency({
      isoDate: date,
      rawDateText: variant.rawDate,
      time: variant.time,
      weekdayEvidence: variant.splitSourceLine ?? normalizeString(extracted.date),
    });
    const consistencyIssues = [
      ...new Set([...variant.consistencyIssues, ...eventConsistency.issues]),
    ];
    const timeEvidenceKind: EventTimeEvidenceKind = variant.timeEvidence.status;
    const extractedTimeProvenance: EventTimeProvenance =
      timeEvidenceKind === "start_time_stated"
        ? variant.timeProvenance
        : {
            source:
              timeEvidenceKind !== "not_stated" &&
              (variant.timeEvidence.source === "caption" ||
                variant.timeEvidence.source === "poster" ||
                variant.timeEvidence.source === "alt_text")
                ? variant.timeEvidence.source
                : "unknown",
            evidenceText: normalizeString(variant.timeEvidence.exact_text) || null,
            confidence: 0,
            status: "unknown",
          };
    const timeTbdApplied = !eventConsistency.sanitizedTime && Boolean(date);
    const extractedSafeTime = eventConsistency.sanitizedTime || (timeTbdApplied ? TBD_EVENT_TIME : "");
    const timeSanitized = consistencyIssues.includes("time_is_date");
    const dateRepairReason = consistencyIssues.includes("weekday_date_mismatch")
      ? "weekday_date_mismatch_numeric_date_authoritative"
      : null;
    const sourceGrounding = evaluateCoreEventSourceGrounding({
      independentTextEvidence: independentPostTextEvidence,
      title: variant.title,
      normalizedDate: date,
      postedAt: post.postedAt,
      splitSource: variant.splitSource,
      titleUsedFallback: variant.titleUsedFallback,
      time: eventConsistency.sanitizedTime,
      artists: variant.artists,
      venue: variant.venue,
      instagramHandle: post.username,
    });
    const approvalTitleSensible = isSensibleEventTitleForApproval({
      title: variant.title,
      venue: variant.venue,
    });
    const approvalCaptionSourceCoherent = isCaptionSourceCoherentWithEvent({
      title: variant.title,
      date,
      time: extractedSafeTime,
      venue: variant.venue,
      artists: variant.artists,
      sourceCaption: post.caption ?? "",
      sourcePostedAt: post.postedAt,
      instagramPostId: post.postId,
      instagramPostUrl: post.instagramPostUrl,
      sourceInstagramHandle: post.username,
      venueInstagramHandle: post.username,
    });
    const carouselDateRow = extracted._carouselContractVersion === "carousel_evidence_v1" &&
      extracted._carouselMedia && extracted.schedule_entries.length === 1 &&
      variant.dateEvidence.source === "poster" && variant.dateEvidence.slide_index !== null &&
      variant.dateEvidence.slide_index !== undefined
      ? extracted.schedule_entries[0] : null;
    const dateSlide = variant.dateEvidence.slide_index;
    const carouselMonthHeadings = carouselDateRow &&
      carouselDateRow.source_slide_indexes?.includes(dateSlide!) &&
      extracted._carouselMedia?.images.some((image) => image.slideIndex === dateSlide)
      ? (carouselDateRow.poster_evidence ?? []).filter((snippet) =>
          snippet.slide_index === dateSlide && standaloneSourceMonthHeading(snippet.text))
          .map((snippet) => snippet.text)
      : [];
    const calendarContext = variant.splitSourceLine ??
      (variant.dateEvidence.source === "caption" ? post.caption : null);
    const posterQuotes = [
      ...(variant.dateEvidence.source === "poster" && variant.splitSourceLine ? [variant.splitSourceLine] : []),
      ...(extracted.schedule_entries.length === 1
        ? (extracted.schedule_entries[0].poster_evidence ?? []).map((item) => item.text) : []),
    ];
    const dateEvidenceVerified = isVerifiedDateEvidence({
      evidence: variant.dateEvidence,
      resolvedDate: date,
      sourceRow: variant.splitSourceLine,
      posterQuotes,
      post: currentPolicy ? originalPost : post,
      hasPoster: Boolean(selectedImageUrl),
      enforceCalendarConsistency: extracted._extractionPolicyVersion === "event_quality_v1",
      calendarContext: carouselMonthHeadings.length
        ? [calendarContext, ...carouselMonthHeadings].filter(Boolean).join("\n") : calendarContext,
      allowBareDayWithMonthHeading: carouselMonthHeadings.length > 0,
    });
    const identityEvidenceVerified = Boolean(tour) || (variant.cityBranch?.quotedTitle === variant.title && !variant.titleUsedFallback &&
      !variant.artists.length) || isVerifiedEventIdentityEvidence({
      extracted,
      resolvedDate: date,
      title: variant.title,
      artists: variant.artists,
      titleUsedFallback: variant.titleUsedFallback,
      venue: variant.venue,
      splitSourceLine: variant.scopedBranchVenueEvidence?.rowQuote ?? variant.splitSourceLine,
      singleScheduleEntrySource: exactSingleOccurrenceSource,
      splitEvidenceSource: variant.dateEvidence.source,
      post,
      hasPoster: Boolean(selectedImageUrl),
      lineupSourceEvidence: variant.lineupSourceEvidence,
      lineupTimingMode: variant.lineupScheduleTimingMode,
    });
    const venueEvidenceVerified = Boolean(tour) || isVerifiedEventVenueEvidence({
      venue: variant.venue,
      rawEvidenceValue: variant.venueEvidenceValue,
      extracted,
      splitSourceLine: variant.splitSourceLine,
      splitEvidenceSource: variant.dateEvidence.source,
      post,
      hasPoster: Boolean(selectedImageUrl),
      trustedVenueSource: variantTrustedVenueSource,
      sharedVenueVerified: verifiedSharedVenue,
      canonicalHandleEvidenceVerified: variantUsesCanonicalVenueEvidence,
      scopedBranchVenueEvidence: variant.scopedBranchVenueEvidence,
    });
    const extractedTimeEvidenceVerified = isVerifiedTimeEvidence({
      evidence: variant.timeEvidence,
      enforceSourceContext: currentPolicy,
      resolvedStartTime: eventConsistency.sanitizedTime ?? null,
      posterQuotes,
      post: currentPolicy ? originalPost : post,
      sourceRow: variant.splitSourceLine,
      title: variant.title,
      hasPoster: Boolean(selectedImageUrl),
      verifiedDateEvidence: dateEvidenceVerified ? variant.dateEvidence : undefined,
      allowSessionClockList: extracted._extractionPolicyVersion === "event_quality_v1" &&
        usesSplitEventCandidates && ["arts & culture", "learning"].includes(eventType),
    });
    const sourceConflictContext = buildPendingSourceConflictContext({
      date,
      title: variant.title,
      venue: variant.venue,
      time: extractedSafeTime,
      artists: variant.artists,
      sourceCaption: post.caption,
      sourcePostedAt: post.postedAt,
    }, {
      extractionMode,
      dateEvidenceVerified,
      identityEvidenceVerified,
      venueEvidenceVerified,
      sourceAccountRole: sourceRole,
      sourceAccountName: configuredSourceName,
      time: extractedSafeTime,
      timeEvidenceVerified: extractedTimeEvidenceVerified,
      dateEvidenceText: variant.dateEvidence.exact_text,
      dateEvidenceResolvedDate: variant.dateEvidence.resolved_date,
      dateRangeExpanded: !usesSplitEventCandidates && candidateDates.length > 1,
      splitEventTotal: eventVariants.length,
      multiEventSplitDetected: eventVariants.length > 1,
      rowSourceText: variant.splitSourceLine,
      ...(carouselDateRow ? {
        extractionCarouselContractVersion: extracted._carouselContractVersion,
        carouselSourceRowIndexes: [0],
        carouselSourceSlideIndexes: carouselDateRow.source_slide_indexes,
        carouselSourceText: carouselDateRow.source_text,
        carouselPosterEvidence: carouselDateRow.poster_evidence,
        carouselTextEvidence: carouselDateRow.text_evidence,
      } : {}),
    }, extracted);
    if (carouselDateRow && carouselSource?.verifiedDay === date) sourceConflictContext.carouselProgrammeDay = date;
    const sourceConflictPartition = partitionEventEvidenceSourceConflicts(
      extracted.source_conflicts,
      sourceConflictContext,
    );
    const verifiedStartEvidence = extractedTimeEvidenceVerified &&
      variant.timeEvidence.status === "start_time_stated" &&
      variant.timeEvidence.source !== "unknown" &&
      sourceConflictPartition.benign.some(({ field }) => field === "time")
      ? { source: variant.timeEvidence.source, evidenceText: normalizeString(variant.timeEvidence.exact_text) }
      : null;
    const timeConflicts = sourceConflictPartition.material.filter(({ field }) => field === "time");
    const provisionalStart = usesStructuredEvidence && timeConflicts.length === 1
      ? selectEarlierConflictingStartTime(timeConflicts[0], sourceConflictContext)
      : null;
    const safeTime = provisionalStart?.time ?? extractedSafeTime;
    const semanticTimeProvenance: EventTimeProvenance = provisionalStart
      ? {
          status: "inferred",
          source: provisionalStart.source,
          evidenceText: provisionalStart.evidenceText,
          confidence: 0,
        }
      : { ...extractedTimeProvenance, ...verifiedStartEvidence,
          ...selectVerifiedSessionClockQuote(extractedSafeTime, variant.timeEvidence.exact_text, variant.splitSourceLine,
            extractedTimeEvidenceVerified && eventVariants.length > 1 && timeEvidenceKind === "start_time_stated"),
        };
    const timeEvidenceVerified = !provisionalStart && extractedTimeEvidenceVerified;
    const artists = usesStructuredEvidence
      ? combineEventArtistHandleAliases(variant.artists, sourceConflictPartition.benign, sourceConflictContext)
      : variant.artists;
    const sourceConflictFields = [
      ...new Set(
        sourceConflictPartition.material
          .map((conflict) => normalizeString(conflict.field))
          .filter(Boolean),
      ),
    ];
    const notices = currentPolicy && getOccurrenceSourceNotices({
      post: originalPost,
      sourceRow: variant.splitSourceLine,
      title: variant.title,
      date,
      venue: variant.venue,
      city: tour ? tour.city : variant.cityBranch?.city ? cities[variant.cityBranch.city].sr : extracted.city,
      country: tour ? cities[tour.cityKey].country : extracted.country,
      configuredVenueLocation: tour ? variant.tourLocation ?? "" : configuredVenueLocation,
      singleOccurrence: exactSingleOccurrenceSource && (carouselSource?.rowCount ?? 1) === 1,
      posterQuotes,
    });
    const structuredEvidenceVerified =
      usesStructuredEvidence &&
      !(notices && (notices.cancelled || notices.rescheduled || notices.outsideArea)) &&
      extracted.is_event === true &&
      !normalizeString(extracted.non_event_reason) &&
      dateEvidenceVerified &&
      timeEvidenceVerified &&
      identityEvidenceVerified &&
      venueEvidenceVerified &&
      sourceConflictFields.length === 0;
    const autoApprovalBlockers = [
      ...(notices && notices.cancelled ? ["non_event_cancellation_notice"] : []),
      ...(notices && notices.rescheduled ? ["source_schedule_change_notice"] : []),
      ...(notices && notices.outsideArea ? ["non_event_outside_calendar_area"] : []),
      ...(!usesStructuredEvidence ? sourceGrounding.blockers : []),
      ...(variant.occurrencePlanUnverified ? ["unverified_occurrence_plan"] : []),
      ...(!approvalTitleSensible ? ["unusable_event_title"] : []),
      ...(!usesStructuredEvidence && !approvalCaptionSourceCoherent
        ? ["caption_source_event_mismatch"]
        : []),
      ...(usesStructuredEvidence && !dateEvidenceVerified ? ["invalid_date_evidence"] : []),
      ...(usesStructuredEvidence && !identityEvidenceVerified
        ? ["invalid_identity_evidence"]
        : []),
      ...(usesStructuredEvidence && !venueEvidenceVerified
        ? ["invalid_venue_evidence"]
        : []),
      ...(usesStructuredEvidence &&
      splitEventCandidateCount > 1 &&
      canonicalVenueEvidenceSource &&
      !verifiedSharedVenue &&
      !variant.venue
        ? ["unscoped_canonical_venue_evidence"]
        : []),
      ...(usesStructuredEvidence && !timeEvidenceVerified ? ["invalid_time_evidence"] : []),
      ...(sourceConflictFields.length > 0 ? ["poster_caption_conflict"] : []),
      ...getNonEventAutoApprovalBlockers(
        [
          postTextEvidence,
          description,
          variant.description,
          variant.splitSourceLine,
        ].join("\n"),
      ),
    ];
    const moderationDecision = unwrapModerationResult(
      prepareModerationDecision({
        kind: "automated",
        entryPoint: "automated",
        baseConfidenceScore: confidence,
        missingImage,
        allowMissingImage: allowMissingImageForModeration,
        titleUsedFallback: variant.titleUsedFallback,
        missingTime: !safeTime || safeTime === TBD_EVENT_TIME,
        suspiciousYear: variant.dateNormalization.suspiciousYear,
        dateConfidence: variant.dateNormalization.confidence,
        hasDate: Boolean(date),
        hasVenue: Boolean(variant.venue),
        sourceGroundingVerified: sourceGrounding.verified,
        sourceGroundingTitleVerified: sourceGrounding.titleVerified,
        sourceGroundingDateVerified: sourceGrounding.dateVerified,
        sourceGroundingIdentityContextVerified: sourceGrounding.identityContextVerified,
        approvalCaptionSourceCoherent,
        trustedVenueSource: variantTrustedVenueSource,
        structuredEvidenceVerified,
        autoApprovalBlockers,
      }),
    );
    const tourFilter = tour && structuredEvidenceVerified ? tourDateFilter : undefined;
    const normalizedFields: Record<string, unknown> = {
      ...normalizedFieldsCommon,
      ...(variant.cityBranch?.city ? { city: cities[variant.cityBranch.city].sr } : {}),
      ...(tour ? { tourStop: tour, city: cities[tour.cityKey].sr, country: cities[tour.cityKey].country,
        canonicalVenueLocation: variant.tourLocation ?? null } : {}),
      ...(tourFilter ? { filterMaxDaysAhead: tourFilter.maxDaysAhead, filterDateMaxFuture: tourFilter.maxFutureIsoDate } : {}),
      sourceConflictResolutionVersion: 1,
      materialSourceConflicts: sourceConflictPartition.material,
      materialSourceConflictCount: sourceConflictPartition.material.length,
      benignSourceConflicts: sourceConflictPartition.benign,
      benignSourceConflictCount: sourceConflictPartition.benign.length,
      time: safeTime || null,
      timeSource: semanticTimeProvenance.source,
      timeEvidenceText: semanticTimeProvenance.evidenceText,
      timeConfidence: semanticTimeProvenance.confidence,
      timeStatus: semanticTimeProvenance.status,
      timeEvidenceKind,
      ...(provisionalStart ? { sourceConflictProvisionalStart: provisionalStart } : {}),
      dateEvidenceText: normalizeString(variant.dateEvidence.exact_text) || null,
      dateEvidenceSource: variant.dateEvidence.source,
      dateEvidenceIsRelative: variant.dateEvidence.is_relative,
      dateEvidenceResolvedDate: normalizeString(variant.dateEvidence.resolved_date) || null,
      dateEvidenceVerified,
      timeEvidenceVerified,
      identityEvidenceVerified,
      ...(variant.titleUsedFallback && identityEvidenceVerified
        ? { fallbackIdentityPolicyVersion: 1 }
        : {}),
      venueEvidenceVerified,
      ...(variant.venueFromSourceAccountFallback ? { venueAccountFallbackVersion: 1 } : {}),
      structuredEvidenceVerified,
      sourceConflictFields,
      rawVenue: variantRawVenue,
      rawVenueMatchesCanonicalLocation: variantRawVenueMatchesConfiguredLocation,
      normalizedVenue: variant.venue,
      venueSource: variantVenueSource,
      canonicalVenueEvidenceHandle: variant.canonicalVenueEvidenceHandle,
      title: variant.title,
      titleSource: variant.titleSource,
      titleUsedFallback: variant.titleUsedFallback,
      titleDerivedFromContext: variant.titleDerivedFromContext,
      titleContextCandidate: variant.titleContextCandidate,
      rawDate: variant.rawDate,
      rawExtractedDateText: variant.dateNormalization.rawDateText,
      normalizedDate: date,
      dateSource: variant.dateNormalization.source,
      dateConfidence: variant.dateNormalization.confidence,
      dateDistanceFromPostDays: variant.dateNormalization.distanceFromPostDays,
      dateInferredYear: variant.dateNormalization.inferredYear,
      dateSuspiciousYear: variant.dateNormalization.suspiciousYear,
      dateYearSelectionReason: variant.dateNormalization.yearSelectionReason,
      dateReason: variant.dateNormalization.reason ?? null,
      artists,
      artistsWereSanitized: variant.artistsWereSanitized,
      description: variant.description,
      dateRangeExpanded: !usesSplitEventCandidates && candidateDates.length > 1,
      dateRangeExpandedCount: !usesSplitEventCandidates ? candidateDates.length : 1,
      multiEventSplitDetected: usesSplitEventCandidates && splitEventCandidateCount > 1,
      multiEventSplitCount:
        usesSplitEventCandidates && splitEventCandidateCount > 1
          ? splitEventCandidateCount
          : 1,
      ...(variant.lineupScheduleCoalesced
        ? {
            lineupScheduleCoalesced: true,
            lineupScheduleCoalescingPolicyVersion:
              NIGHTLIFE_LINEUP_COALESCING_POLICY_VERSION,
            lineupScheduleTimingMode: variant.lineupScheduleTimingMode,
            lineupScheduleSourceRowCount: variant.lineupSlots?.length ?? 0,
            lineupScheduleSourceEvidence: variant.lineupSourceEvidence ?? [],
            lineupScheduleSlots: variant.lineupSlots ?? [],
          }
        : {}),
      sourceOccurrencePlanUnverified: variant.occurrencePlanUnverified,
      splitEventIndex: index + 1,
      splitEventTotal: eventVariants.length,
      splitSource: variant.splitSource,
      splitSourceLine: variant.splitSourceLine,
      rowSourceText: variant.splitSourceLine ?? null,
      expandedDateIndex: index + 1,
      expandedDateTotal: eventVariants.length,
      moderationConfidenceScore: moderationDecision.confidenceScore,
      moderationPolicyVersion: moderationDecision.policyVersion,
      moderationConfidenceRole: "informational",
      moderationAutoApproveThreshold: null,
      moderationCoreEventAutoApproveThreshold: null,
      moderationCaptionOnlyVideoMinConfidence: null,
      moderationTrustedSourceEventAnnouncementMinConfidence: null,
      sourceGroundingVersion: usesStructuredEvidence ? 5 : 4,
      sourceGroundingEvidence: usesStructuredEvidence
        ? "persisted_openai_event_evidence_v2"
        : "instagram_caption",
      approvalTitleSensible,
      approvalCaptionSourceCoherent,
      sourceGroundingVerified: sourceGrounding.verified,
      trustedVenueSource: variantTrustedVenueSource,
      sourceGroundingTitleVerified: sourceGrounding.titleVerified,
      sourceGroundingDateVerified: sourceGrounding.dateVerified,
      sourceGroundingIdentityVerified: sourceGrounding.identityVerified,
      sourceGroundingIdentityContextVerified: sourceGrounding.identityContextVerified,
      sourceGroundingTimeVerified: !provisionalStart && sourceGrounding.timeVerified,
      sourceGroundingArtistsVerified: sourceGrounding.artistsVerified,
      sourceGroundingRowVerified: sourceGrounding.rowVerified,
      moderationAutoApproved: moderationDecision.autoApproved,
      moderationAutoApproveRule: moderationDecision.autoApproveRule,
      moderationPendingReasons: moderationDecision.pendingReasons,
      moderationSignals: moderationDecision.signals,
      consistencyIssues,
      timeSanitized,
      timeTbdApplied: !provisionalStart && timeTbdApplied,
      timeSanitizedFrom: timeSanitized
        ? normalizeString(variant.rawTime || variant.time) || null
        : null,
      dateRepairApplied: false,
      dateRepairReason,
      normalizedIsValid: true,
      normalizedInvalidReason: null,
      extractionScorecard: buildExtractionScorecard({
        baseConfidenceScore: confidence,
        moderationDecision,
        fieldConfirmation: extracted.field_confirmation,
        normalizedIsValid: true,
        normalizedInvalidReason: null,
      }),
    };

    if (!date) {
      structuredResults.push({
        kind: "skip",
        reason:
          variant.dateNormalization.reason === "missing_date"
            ? "missing_date"
            : "invalid_event",
        normalizedFields: {
          ...normalizedFields,
          normalizedIsValid: false,
          normalizedInvalidReason: "invalid_date",
          extractionScorecard: buildSkippedExtractionScorecard({
            baseConfidenceScore: confidence,
            fieldConfirmation: extracted.field_confirmation,
            normalizedInvalidReason: "invalid_date",
          }),
        },
      });
      continue;
    }
    if (!variant.title) {
      structuredResults.push({
        kind: "skip",
        reason: "invalid_event",
        normalizedFields: {
          ...normalizedFields,
          normalizedIsValid: false,
          normalizedInvalidReason: "missing_required_fields",
          extractionScorecard: buildSkippedExtractionScorecard({
            baseConfidenceScore: confidence,
            fieldConfirmation: extracted.field_confirmation,
            normalizedInvalidReason: "missing_required_fields",
          }),
        },
      });
      continue;
    }
    if (date < eventDateFilter.todayIsoDate) {
      structuredResults.push({
        kind: "skip",
        reason: "past_event",
        normalizedFields: {
          ...normalizedFields,
          normalizedIsValid: false,
          normalizedInvalidReason: "past_event",
          extractionScorecard: buildSkippedExtractionScorecard({
            baseConfidenceScore: confidence,
            fieldConfirmation: extracted.field_confirmation,
            normalizedInvalidReason: "past_event",
          }),
        },
      });
      continue;
    }
    if (date > (tourFilter ?? eventDateFilter).maxFutureIsoDate) {
      structuredResults.push({
        kind: "skip",
        reason: "far_future",
        normalizedFields: {
          ...normalizedFields,
          normalizedIsValid: false,
          normalizedInvalidReason: "far_future_event",
          extractionScorecard: buildSkippedExtractionScorecard({
            baseConfidenceScore: confidence,
            fieldConfirmation: extracted.field_confirmation,
            normalizedInvalidReason: "far_future_event",
          }),
        },
      });
      continue;
    }

    const sourceRowIdentity = normalizeString(
      typeof normalizedFields.rowSourceText === "string"
        ? normalizedFields.rowSourceText
        : typeof normalizedFields.splitSourceLine === "string"
          ? normalizedFields.splitSourceLine
          : "",
    );
    const hasExactStartTime = Boolean(safeTime && safeTime !== TBD_EVENT_TIME);
    structuredResults.push({
      kind: "event",
      facts: {
        artistClaims: artists,
        evidence: [
          {
            exactText: normalizeString(variant.dateEvidence.exact_text) || undefined,
            field: "date",
            source: variant.dateEvidence.source,
          },
          {
            exactText: provisionalStart?.evidenceText || normalizeString(variant.timeEvidence.exact_text) || undefined,
            field: "start_time",
            source: provisionalStart?.source ?? variant.timeEvidence.source,
          },
          {
            exactText: variant.venueFromSourceAccountFallback ? undefined : variantRawVenue || undefined,
            field: "venue",
            source: variantTrustedVenueSource
              ? "source_account"
              : variantUsesCanonicalVenueEvidence
                ? "unknown"
                : "model",
          },
        ],
        eventTypeClaim: eventType,
        localDate: date,
        ...(sourceRowIdentity ? { sourceRowIdentity } : {}),
        ...(eventVariants.length > 1 ? { scheduleRole: "row" as const } : {}),
        ...(verifiedSharedTime && !provisionalStart ? { sharedTime: true } : {}),
        ...(verifiedSharedVenue ? { sharedVenue: true } : {}),
        ...(hasExactStartTime
          ? { startTime: safeTime, timeRelation: "exact" as const }
          : { timeRelation: "unknown" as const }),
        titleClaim: variant.title,
        venueClaim: variant.venue,
        ...(variant.canonicalVenueEvidenceHandle || variant.venueFromSourceAccountFallback
          ? { venueHandleClaim: variant.canonicalVenueEvidenceHandle ?? normalizeHandle(post.username) }
          : {}),
        policy: {
          approvalDisposition: moderationDecision.autoApproved
            ? "approved" as const
            : "pending" as const,
          ...(moderationDecision.autoApproveRule
            ? { autoApproveRule: moderationDecision.autoApproveRule }
            : {}),
          pendingReasons: moderationDecision.pendingReasons,
          signals: moderationDecision.signals,
          structuredEvidenceVerified,
        },
      },
      evidence: {
        timeSource: semanticTimeProvenance.source,
        ...(semanticTimeProvenance.evidenceText
          ? { timeEvidenceText: semanticTimeProvenance.evidenceText }
          : {}),
        timeConfidence: semanticTimeProvenance.confidence,
        timeStatus: semanticTimeProvenance.status,
        timeEvidenceKind,
        dateEvidenceText: normalizeString(variant.dateEvidence.exact_text) || undefined,
        dateEvidenceSource: variant.dateEvidence.source as EventDateEvidenceSource,
        dateEvidenceIsRelative: variant.dateEvidence.is_relative,
        dateEvidenceResolvedDate:
          normalizeString(variant.dateEvidence.resolved_date) || undefined,
        sourceConflictFields,
      },
      normalizedFields,
      presentation: {
        ...(variant.description ? { description: variant.description } : {}),
        ...(publicEventImageUrl ? { imageUrl: publicEventImageUrl } : {}),
        ...(ticketPrice ? { ticketPrice } : {}),
      },
      source: {
        instagramPostUrl: post.instagramPostUrl,
        instagramPostId: post.postId,
        ...(post.caption ? { caption: post.caption } : {}),
        ...(post.postedAt ? { postedAt: post.postedAt } : {}),
        rawExtractionJson,
      },
    });
  }

  return structuredResults;
}
