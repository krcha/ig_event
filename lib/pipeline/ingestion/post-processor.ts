import { type ExtractedEventData, isOpenAiDefinitiveOutputError, isOpenAiPermanentError, isOpenAiProviderBlockedError, OpenAiProviderBlockedError, parseExtractedEventData } from "@/lib/ai/extract-event-data";
import { CAROUSEL_EVENT_EXTRACTION_ANALYSIS_PROTOCOL, EVENT_EXTRACTION_ANALYSIS_PROTOCOL } from "@/lib/ai/openai-analysis-protocol";
import { terraReviewReason, usableTerraReview } from "@/lib/ai/instagram-hybrid";
import { carouselMediaBindingSchema } from "@/lib/ai/carousel-media-contract";
import { hasExplicitInstagramCarousel, prepareInstagramCarouselInputs, type RetainedCarouselImage } from "@/lib/pipeline/instagram-carousel-input";
import { downloadImage, toDataUrl } from "@/lib/ai/prepare-image-for-openai";
import { getNonExpiringPublicEventImageUrl } from "@/lib/images/public-event-image";
import { deduplicateMediaUrls, getBudgetDayKey, getOpenAiDailyPostLimit, getOpenAiMaxImagesPerPost } from "@/lib/pipeline/instagram-ingestion-durability";
import { resolveInstagramIngestionMediaSelection } from "@/lib/pipeline/instagram-media-selection";
import { buildSourceOccurrenceIdentity, isCompleteSourceOccurrenceReceipt, type SourceOccurrenceReceipt } from "@/lib/pipeline/source-occurrence-planning";
import { normalizeConfidencePayload } from "@/lib/utils/confidence";
import { createHash } from "node:crypto";
import type { ExistingSourceMatch, IngestionStep, PrepareEventResult, ProcessIngestionPostDependencies, ProcessIngestionPostOptions, SourceProcessingFence } from "@/lib/pipeline/ingestion/contracts";
import { getInstagramSourceOccurrenceReceiptQuery, markScrapedPostOpenAiAnalysisAttemptStartedMutation, recordScrapedPostOpenAiAnalysisMutation, recordScrapedPostOpenAiDefinitiveOutputFailureMutation, releaseScrapedPostOpenAiAnalysisAttemptMutation } from "@/lib/pipeline/ingestion/convex-bindings";
import { getPreExtractionSourceDuplicateSkipDecision, hasIncompleteSourceOccurrenceSet, recordSourceDuplicateSkip, shouldReprocessExistingSourcePosts } from "@/lib/pipeline/ingestion/existing-source-policy";
import { existingEventRequiresExactPosterMediaBinding, getPostContext, isExistingEventEligibleForDurableMediaRetry, isPermanentRemoteMediaFailure, persistInstagramMediaCandidates, resolveFailedMediaAttemptPolicy, retainInstagramCarouselImage } from "@/lib/pipeline/ingestion/media-durability";
import { listExistingEventsBySourceIdentity } from "@/lib/pipeline/ingestion/occurrence-matching";
import { buildPostTextEvidence, extractPostAltTextEvidence } from "@/lib/pipeline/ingestion/parsing-event-text";
import { DEFAULT_PROCESS_INGESTION_POST_DEPENDENCIES, resolveInstagramSourceExtractionContext } from "@/lib/pipeline/ingestion/post-processing-policy";
import { getErrorMessage, logError, logInfo, withServiceSecret } from "@/lib/pipeline/ingestion/runtime";
import { produceStructuredFactsForInsert } from "@/lib/pipeline/ingestion/structured-facts";
import { bindStructuredFactOccurrenceMetadata } from "@/lib/pipeline/ingestion/structured-fact-occurrence";
import { prepareStructuredFactsForPersistence } from "@/lib/pipeline/ingestion/structured-fact-persistence";
import { persistStructuredFactOccurrences } from "@/lib/pipeline/ingestion/occurrence-persister";
import type { StructuredFactExtractionResult } from "@/lib/pipeline/ingestion/structured-fact-contracts";
import { normalizeString } from "@/lib/pipeline/ingestion/values";
import {
  buildInstagramImageCoverage,
  buildInstagramCarouselImageCoverage,
  hasKnownUnanalyzedInstagramSlides,
  parseCachedInstagramImageCoveragePartial,
} from "@/lib/pipeline/instagram-image-coverage";

export async function processIngestionPost(
  options: ProcessIngestionPostOptions,
  dependencies: ProcessIngestionPostDependencies = DEFAULT_PROCESS_INGESTION_POST_DEPENDENCIES,
): Promise<void> {
  const {
    client,
    handle,
    post,
    summary,
    canonicalVenueNamesByHandle,
    canonicalVenueAliasesByHandle = {},
    canonicalVenueLocationsByHandle = {},
    venueResolverSnapshot,
    venueNameOverridesByHandle,
    configuredVenueNamesByHandle,
    sourceDisplayNamesByHandle = {},
    sourceRolesByHandle = {},
    serviceSecret,
    processingFence,
    cachedAnalysisJson,
    cachedAnalysisContractVersion,
    cachedAnalysisImageSourceUrl,
    cachedAnalysisImageChecksumSha256,
    providerExecution,
    requireCachedCanonicalApprovedDuplicate = false,
    requireCachedAnalysisOnly = false,
    eventDateFilterNow,
  } = options;
  const postContext = getPostContext(handle, post);
  if (parseCachedInstagramImageCoveragePartial(cachedAnalysisJson, post, cachedAnalysisImageSourceUrl)) {
    options.onSourceCoveragePartial?.();
  }
  const {
    canonicalVenueName,
    instagramSourceName,
    sourceRole,
  } = resolveInstagramSourceExtractionContext({
    sourceHandle: post.username,
    configuredVenueNamesByHandle,
    sourceDisplayNamesByHandle,
    sourceRolesByHandle,
  });
  const canUseCaptionOnlyExtraction = buildPostTextEvidence(post).length > 0;
  const mediaSelection = resolveInstagramIngestionMediaSelection(post);
  const hasCurrentEventEvidenceCache =
    Boolean(cachedAnalysisJson) && cachedAnalysisContractVersion === "event_evidence_v2";
  const hasCachedPosterUrl = Boolean(normalizeString(cachedAnalysisImageSourceUrl));
  const hasCachedPosterChecksum = Boolean(
    normalizeString(cachedAnalysisImageChecksumSha256),
  );
  if (hasCurrentEventEvidenceCache && hasCachedPosterUrl !== hasCachedPosterChecksum) {
    summary.failedExtractions += 1;
    summary.failed_extractions += 1;
    summary.failed_extraction += 1;
    summary.errors.push(
      "Cached event evidence has an incomplete analyzed-poster binding.",
    );
    return;
  }
  const cachedExtractionMode: "poster" | "caption_only" | null =
    hasCurrentEventEvidenceCache
      ? hasCachedPosterUrl
        ? "poster"
        : "caption_only"
      : null;
  let extractionMode = cachedExtractionMode ?? mediaSelection.extractionMode;
  const parseCachedExtraction = (): ExtractedEventData | null => {
    if (!cachedAnalysisJson) return null;
    try {
      return normalizeConfidencePayload(
        parseExtractedEventData(JSON.parse(cachedAnalysisJson)),
      );
    } catch (error) {
      logError("ingestion.openai.cached_analysis_invalid", {
        step: "extract_event" satisfies IngestionStep,
        ...postContext,
        extractionMode,
        error: getErrorMessage(error),
      });
      return null;
    }
  };
  if (requireCachedAnalysisOnly && (!hasCurrentEventEvidenceCache || !parseCachedExtraction())) {
    throw new Error("Automatic saved-source recovery requires valid current cached analysis; fresh extraction is disabled.");
  }
  let cachedExtracted = requireCachedCanonicalApprovedDuplicate
    ? parseCachedExtraction()
    : null;
  if (
    requireCachedCanonicalApprovedDuplicate &&
    (cachedExtractionMode !== "poster" ||
      !cachedExtracted ||
      cachedExtracted.extraction_contract_version !== "event_evidence_v2")
  ) {
    summary.failedExtractions += 1;
    summary.failed_extractions += 1;
    summary.failed_extraction += 1;
    summary.errors.push(
      "Canonical-duplicate cache repair requires one valid current poster-bound event-evidence cache.",
    );
    return;
  }
  const durableMediaCandidate = mediaSelection.durableMediaCandidate;
  const durableMediaCandidates = deduplicateMediaUrls(
    [durableMediaCandidate, ...(post.imageUrls ?? []), post.imageUrl],
    8,
  );
  let sourceIdentityMatches: ExistingSourceMatch[] = [];
  let selectedImageUrl =
    cachedExtractionMode === "poster"
      ? normalizeString(cachedAnalysisImageSourceUrl)
      : cachedExtractionMode === "caption_only"
        ? null
        : mediaSelection.selectedImageUrl;
  let selectedImageChecksumSha256: string | null =
    cachedExtractionMode === "poster"
      ? normalizeString(cachedAnalysisImageChecksumSha256).toLocaleLowerCase()
      : null;
  let imageDataUrl: string | null = null;
  const imageDataUrls: string[] = [];
  let carouselImages: RetainedCarouselImage[] = [];
  const durableRecoveryMediaCandidates =
    cachedExtractionMode === "poster" && selectedImageUrl
      ? deduplicateMediaUrls([selectedImageUrl, ...durableMediaCandidates], 16)
      : durableMediaCandidates;
  const durableRecoveryExpectedChecksum =
    cachedExtractionMode === "poster" ? selectedImageChecksumSha256 ?? undefined : undefined;

  try {
    sourceIdentityMatches = await listExistingEventsBySourceIdentity(
      client,
      post,
      serviceSecret,
    );
  } catch (error) {
    summary.failedExtractions += 1;
    summary.failed_extractions += 1;
    summary.errors.push(getErrorMessage(error));
    logError("ingestion.source_duplicate_precheck.failed", {
      step: "duplicate_lookup" satisfies IngestionStep,
      ...postContext,
      extractionMode,
      error: getErrorMessage(error),
    });
    return;
  }

  if (
    requireCachedCanonicalApprovedDuplicate &&
    sourceIdentityMatches.length > 0
  ) {
    summary.failedExtractions += 1;
    summary.failed_extractions += 1;
    summary.failed_extraction += 1;
    summary.errors.push(
      "Canonical-duplicate cache repair requires an unbound source identity.",
    );
    return;
  }

  let recoveringIncompleteSourceOccurrenceSet =
    hasIncompleteSourceOccurrenceSet(sourceIdentityMatches, post);

  let sourceReceipt: SourceOccurrenceReceipt | null = null;
  try {
    const queriedSourceReceipt = await client.query(getInstagramSourceOccurrenceReceiptQuery, {
      sourceIdentity: buildSourceOccurrenceIdentity(post),
      serviceSecret,
    });
    if (
      queriedSourceReceipt &&
      typeof queriedSourceReceipt === "object" &&
      !Array.isArray(queriedSourceReceipt)
    ) {
      sourceReceipt = queriedSourceReceipt as SourceOccurrenceReceipt;
    }
    if (requireCachedCanonicalApprovedDuplicate && sourceReceipt) {
      summary.failedExtractions += 1;
      summary.failed_extractions += 1;
      summary.failed_extraction += 1;
      summary.errors.push(
        "Canonical-duplicate cache repair requires no existing source-occurrence receipt.",
      );
      return;
    }
    if (
      isCompleteSourceOccurrenceReceipt(queriedSourceReceipt, post) &&
      !shouldReprocessExistingSourcePosts()
    ) {
      const retryTarget = sourceIdentityMatches.find((match) =>
        isExistingEventEligibleForDurableMediaRetry(match.existingEvent),
      );
      const missingExactPosterBinding =
        retryTarget &&
        existingEventRequiresExactPosterMediaBinding(retryTarget.existingEvent) &&
        !durableRecoveryExpectedChecksum;
      if (missingExactPosterBinding) {
        summary.failedImagePersistence += 1;
        summary.errors.push(
          "Structured poster media repair requires the cached analyzed-image checksum.",
        );
      } else if (retryTarget && durableRecoveryMediaCandidates.length > 0) {
        await persistInstagramMediaCandidates({
          client,
          handle,
          post,
          processingFence,
          summary,
          serviceSecret,
          upstreamUrls: durableRecoveryMediaCandidates,
          expectedChecksumSha256: durableRecoveryExpectedChecksum,
        });
      }
      summary.skippedDuplicates += 1;
      summary.skipped_duplicates += 1;
      summary.skipped_duplicates_clean += 1;
      logInfo("duplicate_source_receipt_precheck_skip", {
        ...postContext,
        extractionMode,
        sourceIdentity: queriedSourceReceipt.sourceIdentity,
        expectedOccurrenceCount: queriedSourceReceipt.expectedKeys.length,
      });
      return;
    }
  } catch (error) {
    summary.failedExtractions += 1;
    summary.failed_extractions += 1;
    summary.errors.push(getErrorMessage(error));
    logError("ingestion.source_receipt_precheck.failed", {
      step: "duplicate_lookup" satisfies IngestionStep,
      ...postContext,
      extractionMode,
      error: getErrorMessage(error),
    });
    return;
  }

  if (sourceReceipt) {
    recoveringIncompleteSourceOccurrenceSet = true;
  }
  const sourceDuplicateSkipDecision = sourceReceipt
    ? null
    : getPreExtractionSourceDuplicateSkipDecision(sourceIdentityMatches, post);

  if (sourceDuplicateSkipDecision) {
    const retryTarget = sourceIdentityMatches.find((match) =>
      isExistingEventEligibleForDurableMediaRetry(match.existingEvent),
    );
    const missingExactPosterBinding =
      retryTarget &&
      existingEventRequiresExactPosterMediaBinding(retryTarget.existingEvent) &&
      !durableRecoveryExpectedChecksum;
    if (missingExactPosterBinding) {
      summary.failedImagePersistence += 1;
      summary.errors.push(
        "Structured poster media repair requires the cached analyzed-image checksum.",
      );
    } else if (retryTarget && durableRecoveryMediaCandidates.length > 0) {
      await persistInstagramMediaCandidates({
        client,
        handle,
        post,
        processingFence,
        summary,
        serviceSecret,
        upstreamUrls: durableRecoveryMediaCandidates,
        expectedChecksumSha256: durableRecoveryExpectedChecksum,
      });
    }
    recordSourceDuplicateSkip(summary, sourceDuplicateSkipDecision);
    logInfo("duplicate_source_precheck_skip", {
      ...postContext,
      extractionMode,
      matchedBy: sourceDuplicateSkipDecision.match.matchedBy,
      matchedValue: sourceDuplicateSkipDecision.match.matchedValue,
      existingEventId: sourceDuplicateSkipDecision.match.existingEvent._id,
      existingStatus: sourceDuplicateSkipDecision.match.existingEvent.status,
      reason: sourceDuplicateSkipDecision.reason,
      reprocessExistingSourcePosts: shouldReprocessExistingSourcePosts(),
      qualityReasons: sourceDuplicateSkipDecision.quality.reasons,
      qualityDetails: sourceDuplicateSkipDecision.quality.details,
    });
    return;
  }

  if (!cachedAnalysisJson && hasExplicitInstagramCarousel(post)) {
    const inputs = await prepareInstagramCarouselInputs({ post, dependencies,
      retain: (image) => retainInstagramCarouselImage({ client, post, processingFence, serviceSecret, image }) });
    carouselImages = inputs.images;
    summary.persistedImages += carouselImages.length;
    imageDataUrls.push(...inputs.imageDataUrls);
    for (const failed of inputs.failedSlides) {
      logError("ingestion.carousel.slide_unavailable", { ...postContext,
        slideIndex: failed.slideIndex, errors: failed.errors.map(getErrorMessage) });
    }
    if (carouselImages.length === 0) {
      summary.failedDownloads += 1;
      summary.failed_downloads += 1;
      summary.errors.push("No declared carousel slide could be decoded and independently retained.");
      options.onSourceCoveragePartial?.();
      return;
    }
    extractionMode = "poster";
    selectedImageUrl = carouselImages[0].sourceUrl;
    selectedImageChecksumSha256 = carouselImages[0].checksumSha256;
    imageDataUrl = imageDataUrls[0];
  } else if (cachedExtractionMode === "poster") {
    const currentImageUrls = deduplicateMediaUrls(
      [...(post.imageUrls ?? []), post.imageUrl],
      16,
    );
    if (!selectedImageUrl || !selectedImageChecksumSha256) {
      summary.failedExtractions += 1;
      summary.failed_extractions += 1;
      summary.failed_extraction += 1;
      summary.errors.push(
        "Cached poster analysis is missing its exact source URL/checksum binding.",
      );
      return;
    }
    logInfo("ingestion.openai.cached_poster_binding", {
      ...postContext,
      extractionMode,
      selectedImageUrl,
      sourceUrlStillAdvertised: currentImageUrls.includes(selectedImageUrl),
    });
  } else if (extractionMode === "caption_only") {
    if (!canUseCaptionOnlyExtraction) {
      summary.skipped_video += 1;
      logInfo("ingestion.post.skipped_video", {
        ...postContext,
        reason: "missing_text_evidence",
      });
      return;
    }
    logInfo("ingestion.post.video_caption_only", {
      ...postContext,
      captionLength: normalizeString(post.caption).length,
      hasAltText: extractPostAltTextEvidence(post.altText).length > 0,
      selectedImageUrl,
      durableMediaCandidate,
    });
  } else {
    if (!selectedImageUrl) {
      summary.skippedNoImage += 1;
      logInfo("ingestion.image.skipped_no_image", {
        ...postContext,
        imageCandidates: post.imageUrls ?? [],
      });
      return;
    }

    logInfo("ingestion.image.selected", {
      ...postContext,
      selectedImageUrl,
      isInstagramOrFbCdn:
        getNonExpiringPublicEventImageUrl(selectedImageUrl) === undefined,
    });

    const relevantImageUrls = deduplicateMediaUrls(
      [selectedImageUrl, ...(post.imageUrls ?? []), post.imageUrl],
      getOpenAiMaxImagesPerPost(),
    );
    const failedDownloadsBefore = summary.failedDownloads;
    const failedDownloadsSnakeBefore = summary.failed_downloads;
    const permanentDownloadsBefore = summary.permanentMediaDownloadFailures ?? 0;
    const failedConversionsBefore = summary.failedConversions;
    const failedConversionsSnakeBefore = summary.failed_conversions;
    const mediaErrorsBefore = summary.errors.length;
    const mediaAttemptErrors: unknown[] = [];
    for (const candidateImageUrl of relevantImageUrls) {
      let downloadedImage: Awaited<ReturnType<typeof downloadImage>>;
      try {
        downloadedImage = await dependencies.downloadImage(candidateImageUrl);
        logInfo("ingestion.image.download.success", {
          ...postContext,
          selectedImageUrl: candidateImageUrl,
          contentType: downloadedImage.contentType,
          downloadedBytes: downloadedImage.imageBuffer.byteLength,
        });
      } catch (error) {
        summary.failedDownloads += 1;
        summary.failed_downloads += 1;
        if (isPermanentRemoteMediaFailure(error)) {
          summary.permanentMediaDownloadFailures =
            (summary.permanentMediaDownloadFailures ?? 0) + 1;
        }
        mediaAttemptErrors.push(error);
        summary.errors.push(getErrorMessage(error));
        logError("ingestion.image.download.failed", {
          ...postContext,
          selectedImageUrl: candidateImageUrl,
          permanentFailure: isPermanentRemoteMediaFailure(error),
          error: getErrorMessage(error),
        });
        continue;
      }

      try {
        const normalizedImage = await dependencies.normalizeToJpeg(
          downloadedImage.imageBuffer,
          downloadedImage.contentType ?? candidateImageUrl,
        );
        imageDataUrls.push(toDataUrl(normalizedImage.imageBuffer, normalizedImage.mimeType));
        if (imageDataUrls.length === 1) {
          selectedImageUrl = candidateImageUrl;
          selectedImageChecksumSha256 = createHash("sha256")
            .update(downloadedImage.imageBuffer)
            .digest("hex");
        }
        logInfo("ingestion.image.conversion.success", {
          ...postContext,
          selectedImageUrl: candidateImageUrl,
          wasConverted: normalizedImage.wasConverted,
          outputMimeType: normalizedImage.mimeType,
          outputBytes: normalizedImage.imageBuffer.byteLength,
        });
        break;
      } catch (error) {
        summary.failedConversions += 1;
        summary.failed_conversions += 1;
        mediaAttemptErrors.push(error);
        summary.errors.push(getErrorMessage(error));
        logError("ingestion.image.conversion.failed", {
          ...postContext,
          selectedImageUrl: candidateImageUrl,
          error: getErrorMessage(error),
        });
      }
    }

    if (imageDataUrls.length > 0) {
      summary.failedDownloads = failedDownloadsBefore;
      summary.failed_downloads = failedDownloadsSnakeBefore;
      summary.permanentMediaDownloadFailures = permanentDownloadsBefore;
      summary.failedConversions = failedConversionsBefore;
      summary.failed_conversions = failedConversionsSnakeBefore;
      summary.errors.splice(mediaErrorsBefore);
    }

    if (imageDataUrls.length === 0) {
      const failedMediaPolicy = resolveFailedMediaAttemptPolicy({
        canFallbackToCaptionOnly: canUseCaptionOnlyExtraction,
        errors: mediaAttemptErrors,
      });
      if (failedMediaPolicy === "terminal_permanent") {
        summary.terminalPermanentExtractionFailures =
          (summary.terminalPermanentExtractionFailures ?? 0) + 1;
        logInfo("ingestion.image.exhausted_permanent_candidates", postContext);
        return;
      }
      if (failedMediaPolicy === "retryable") {
        return;
      }
      extractionMode = "caption_only";
      selectedImageUrl = null;
      logInfo("ingestion.image.caption_fallback", {
        ...postContext,
        failedCandidateCount: mediaAttemptErrors.length,
      });
    }
    imageDataUrl = imageDataUrls[0] ?? null;
  }

  let extracted: ExtractedEventData;
  let persistedAnalysisResultJson: string;
  if (!requireCachedCanonicalApprovedDuplicate) {
    cachedExtracted = parseCachedExtraction();
  }
  if (cachedExtracted) {
    extracted = cachedExtracted;
    if (!cachedAnalysisJson) {
      throw new Error("A parsed cached analysis must retain its persisted JSON bytes.");
    }
    persistedAnalysisResultJson = cachedAnalysisJson;
    const cachedCarousel = carouselMediaBindingSchema.safeParse(extracted._carouselMedia);
    if (cachedCarousel.success && !requireCachedCanonicalApprovedDuplicate) {
      try {
        for (const image of cachedCarousel.data.images) {
          carouselImages.push(await retainInstagramCarouselImage({ client, post,
            processingFence, serviceSecret, image }));
          summary.persistedImages += 1;
        }
      } catch (error) {
        summary.failedImagePersistence += 1;
        summary.errors.push(`Cached carousel retention failed: ${getErrorMessage(error)}`);
        return;
      }
    }
  } else {
    const analysisProtocol = carouselImages.length > 0
      ? CAROUSEL_EVENT_EXTRACTION_ANALYSIS_PROTOCOL : EVENT_EXTRACTION_ANALYSIS_PROTOCOL;
    let providerLeaseHeld = false;
    let providerBlockPersisted = false;
    let analysisAttemptRecorded = false;
    let transportStarted = false;
    try {
    if (providerExecution) {
      const claim = await providerExecution.claim();
      if (!claim.claimed) {
        if (claim.reason === "provider_blocked") {
          throw new OpenAiProviderBlockedError(
            claim.blockedStatus ?? 429,
            `OpenAI provider circuit is blocked${claim.blockedCode ? ` (${claim.blockedCode})` : ""}.`,
          );
        }
        throw new Error(
          claim.reason === "busy"
            ? "OpenAI provider execution lease is busy; retry this saved post later."
            : "OpenAI provider execution lease could not be acquired.",
        );
      }
      providerLeaseHeld = true;
    }
    const extractionInput = {
      imageDataUrl,
      imageDataUrls,
      caption: post.caption,
      altText: post.altText,
      instagramPostUrl: post.instagramPostUrl,
      sourceImageUrl: selectedImageUrl,
      instagramHandle: post.username,
      instagramPostTimestamp: post.postedAt,
      instagramLocationName: post.locationName,
      canonicalVenueName,
      instagramSourceRole: sourceRole,
      instagramSourceName,
      extractionMode,
      imageCoverage: carouselImages.length > 0
        ? buildInstagramCarouselImageCoverage(post, carouselImages)
        : buildInstagramImageCoverage(post, selectedImageUrl ? [selectedImageUrl] : []),
      ...(carouselImages.length > 0 ? {
        carouselImages: carouselImages.map(({ slideIndex, sourceUrl, checksumSha256 }) =>
          ({ slideIndex, sourceUrl, checksumSha256 })),
        carouselKnownSlideCount: Math.max(post.imageSlideCount ?? 0, post.imageSlides?.length ?? 0),
      } : {}),
    } satisfies Parameters<typeof dependencies.extractEventDataFromPost>[0];
    const startAttempt = (terraProviderOwner?: string) => client.mutation(
      markScrapedPostOpenAiAnalysisAttemptStartedMutation,
      withServiceSecret({
        ...processingFence,
        protocol: analysisProtocol,
        budgetDayKey: getBudgetDayKey(),
        dailyRequestLimit: getOpenAiDailyPostLimit(),
        ...(terraProviderOwner ? { terraProviderOwner } : {}),
      }, serviceSecret),
    );
    extracted = await dependencies.extractEventDataFromPost({
      ...extractionInput,
      ...(providerExecution ? {
        beforeTransport: async () => {
          const marker = await startAttempt();
          if (!marker.recorded) {
            throw new Error(`OpenAI analysis attempt was not started (${marker.reason}).`);
          }
          analysisAttemptRecorded = true;
        },
        onTransportStarted: () => {
          options.onOpenAiTransportStarted?.();
          transportStarted = true;
        },
      } : {}),
    });
    extracted = normalizeConfidencePayload(extracted);
    if (hasKnownUnanalyzedInstagramSlides(extracted)) {
      options.onSourceCoveragePartial?.();
      logInfo("ingestion.image.source_coverage_partial", {
        ...postContext,
        imageCoverage: extracted._imageCoverage,
      });
    }
    persistedAnalysisResultJson = JSON.stringify(extracted);
    if (providerExecution) {
      const saveAnalysis = (resultJson: string, result: ExtractedEventData, finishTerra = false) =>
        client.mutation(recordScrapedPostOpenAiAnalysisMutation, withServiceSecret({
          ...processingFence,
          resultJson,
          imageSourceUrl: selectedImageUrl ?? undefined,
          imageChecksumSha256: selectedImageChecksumSha256 ?? undefined,
          ...(carouselImages.length > 0 ? { carouselImages } : {}),
          ...(finishTerra ? { finishTerra: true } : {}),
          model: result._openaiUsage?.model,
          inputTokens: result._openaiUsage?.inputTokens,
          outputTokens: result._openaiUsage?.outputTokens,
          reasoningTokens: result._openaiUsage?.reasoningTokens,
          totalTokens: result._openaiUsage?.totalTokens,
        }, serviceSecret));

      // Any interruption after this write replays the cache without another paid call.
      const primary = await saveAnalysis(persistedAnalysisResultJson, extracted);
      const reason = process.env.OPENAI_TERRA_REVIEW_ENABLED === "true" && transportStarted &&
        primary?.recorded && providerExecution.terraProviderOwner ? terraReviewReason(extracted) : null;
      if (reason) {
        let candidate: ExtractedEventData | undefined;
        let outcome = "unusable";
        try {
          const review = await dependencies.extractEventDataFromPost({
            ...extractionInput,
            terraReview: true,
            beforeTransport: async () => {
              const marker = await startAttempt(providerExecution.terraProviderOwner);
              if (!marker.recorded) {
                outcome = marker.reason;
                throw new Error("Terra transport declined.");
              }
            },
            onTransportStarted: options.onOpenAiTransportStarted,
          });
          if (usableTerraReview(extracted, review)) candidate = normalizeConfidencePayload(review);
        } catch (error) {
          if (isOpenAiProviderBlockedError(error)) {
            await providerExecution.block(error.status, `http_${error.status}`);
            providerBlockPersisted = true;
            outcome = "provider_blocked";
          } else if (outcome === "unusable") {
            outcome = isOpenAiDefinitiveOutputError(error) ? error.kind : "review_failed";
          }
        }
        const reviewedJson = candidate && JSON.stringify(candidate);
        if (candidate && reviewedJson && reviewedJson.length <= 150_000) {
          // A lost write acknowledgement must retry from storage, never plan from stale bytes.
          const saved = await saveAnalysis(reviewedJson, candidate, true);
          if (!saved.recorded) throw new Error("Terra result cache changed before planning.");
          extracted = candidate;
          persistedAnalysisResultJson = reviewedJson;
          outcome = "accepted";
        }
        logInfo("ingestion.openai.terra_review", { ...postContext, reason, outcome });
      }
    }
  } catch (error) {
    if (providerLeaseHeld && providerExecution && isOpenAiProviderBlockedError(error)) {
      await providerExecution.block(error.status, `http_${error.status}`);
      providerBlockPersisted = true;
    }
    if (analysisAttemptRecorded && isOpenAiDefinitiveOutputError(error)) {
      if (!processingFence.scrapedPostId) {
        throw new Error(
          "Definitive OpenAI output failure has no exact saved-post identity for durable attestation.",
        );
      }
      try {
        await client.mutation(
          recordScrapedPostOpenAiDefinitiveOutputFailureMutation,
          withServiceSecret(
            {
              handle: processingFence.handle,
              scrapedPostId: processingFence.scrapedPostId,
              postId: processingFence.postId,
              instagramPostUrl: processingFence.instagramPostUrl,
              owner: processingFence.owner,
              sourceRevision: processingFence.sourceRevision,
              attemptProtocol: analysisProtocol,
              failureKind: error.kind,
              message: error.message,
              model: error.model,
              ...(error.inputTokens === undefined
                ? {}
                : { inputTokens: error.inputTokens }),
              ...(error.outputTokens === undefined
                ? {}
                : { outputTokens: error.outputTokens }),
              ...(error.reasoningTokens === undefined
                ? {}
                : { reasoningTokens: error.reasoningTokens }),
              ...(error.totalTokens === undefined
                ? {}
                : { totalTokens: error.totalTokens }),
            },
            serviceSecret,
          ),
        );
      } catch (attestationError) {
        throw new Error(
          `Definitive OpenAI output failure attestation did not complete: ${getErrorMessage(attestationError)}`,
        );
      }
    }
    summary.failedExtractions += 1;
    summary.failed_extractions += 1;
    summary.failed_extraction += 1;
    if (isOpenAiPermanentError(error)) {
      summary.terminalPermanentExtractionFailures =
        (summary.terminalPermanentExtractionFailures ?? 0) + 1;
    }
    summary.errors.push(getErrorMessage(error));
    logError("ingestion.openai.extraction.failed", {
      step: "extract_event" satisfies IngestionStep,
      ...postContext,
      extractionMode,
      sourceImageUrl: selectedImageUrl,
      providerBlocked: isOpenAiProviderBlockedError(error),
      permanentFailure: isOpenAiPermanentError(error),
      definitiveOutputFailure: isOpenAiDefinitiveOutputError(error),
      definitiveOutputFailureKind: isOpenAiDefinitiveOutputError(error)
        ? error.kind
        : undefined,
      error: getErrorMessage(error),
    });
    if (isOpenAiProviderBlockedError(error)) {
      throw error;
    }
    return;
  } finally {
    if (analysisAttemptRecorded && !transportStarted) {
      try {
        await client.mutation(
          releaseScrapedPostOpenAiAnalysisAttemptMutation,
          withServiceSecret(
            {
              handle: processingFence.handle,
              scrapedPostId: processingFence.scrapedPostId,
              postId: processingFence.postId,
              instagramPostUrl: processingFence.instagramPostUrl,
              owner: processingFence.owner,
              sourceRevision: processingFence.sourceRevision,
            },
            serviceSecret,
          ),
        );
      } catch (releaseError) {
        summary.errors.push(
          `OpenAI definitely-unsent attempt release failed: ${getErrorMessage(releaseError)}`,
        );
      }
    }
    if (providerLeaseHeld && providerExecution && !providerBlockPersisted) {
      try {
        await providerExecution.release();
      } catch (releaseError) {
        summary.errors.push(`OpenAI provider lease release failed: ${getErrorMessage(releaseError)}`);
      }
    }
  }
  }

  let analyzedPosterPersisted = carouselImages.length > 0;
  if (
    !requireCachedCanonicalApprovedDuplicate &&
    providerExecution &&
    extracted.is_event &&
    selectedImageUrl &&
    selectedImageChecksumSha256
    && carouselImages.length === 0
  ) {
    analyzedPosterPersisted = await persistInstagramMediaCandidates({
      client,
      handle,
      post,
      processingFence,
      summary,
      serviceSecret,
      upstreamUrls:
        cachedExtractionMode === "poster"
          ? deduplicateMediaUrls(
              [selectedImageUrl, ...(post.imageUrls ?? []), post.imageUrl],
              16,
            )
          : [selectedImageUrl],
      expectedChecksumSha256: selectedImageChecksumSha256,
    });
  }

  let preparedResults: PrepareEventResult[];
  let structuredFacts: StructuredFactExtractionResult[];
  try {
    const plannedFacts =
      produceStructuredFactsForInsert(
        post, extracted, selectedImageUrl, canonicalVenueNamesByHandle,
        venueNameOverridesByHandle, configuredVenueNamesByHandle,
        { sourceRolesByHandle, eventDateFilterNow, canonicalVenueAliasesByHandle,
          canonicalVenueLocationsByHandle, venueResolverSnapshot,
          rawExtractionJson: persistedAnalysisResultJson });
    for (const fact of plannedFacts) {
      if (fact.kind !== "event" || carouselImages.length === 0) continue;
      const displayIndex = fact.normalizedFields.carouselDisplaySlideIndex;
      const image = carouselImages.find((candidate) => candidate.slideIndex === displayIndex);
      if (!image) throw new Error("Carousel occurrence has no independently retained display slide.");
      fact.presentation.imageUrl = image.url;
      fact.presentation.imageStorageId = image.storageId;
    }
    structuredFacts = bindStructuredFactOccurrenceMetadata(
      post,
      plannedFacts,
    );
    preparedResults = prepareStructuredFactsForPersistence(structuredFacts);
  } catch (error) {
    summary.failedExtractions += 1;
    summary.failed_extractions += 1;
    summary.failed_extraction += 1;
    summary.errors.push(getErrorMessage(error));
    logError("ingestion.normalization.failed", {
      step: "normalize_posts" satisfies IngestionStep,
      ...postContext,
      extractionMode,
      selectedImageUrl,
      error: getErrorMessage(error),
    });
    return;
  }

  await persistStructuredFactOccurrences({
    analyzedPosterPersisted,
    client,
    durableMediaCandidates,
    existingSourceMatches: sourceIdentityMatches,
    extracted,
    extractionMode,
    handle,
    post,
    postContext,
    preparedResults,
    processingFence,
    recoveringIncompleteSourceOccurrenceSet,
    requireCanonicalApprovedDuplicateNoMedia:
      requireCachedCanonicalApprovedDuplicate,
    selectedImageChecksumSha256,
    selectedImageUrl,
    serviceSecret,
    sourceReceipt,
    structuredFacts,
    summary,
  });
}

export async function processIngestionPostWithExtractionForTesting(
  options: Omit<ProcessIngestionPostOptions, "processingFence"> & {
    dependencies?: Partial<Omit<ProcessIngestionPostDependencies, "extractEventDataFromPost">>;
    extracted: ExtractedEventData;
    processingFence?: SourceProcessingFence;
  },
): Promise<void> {
  const { dependencies, extracted, processingFence, ...processOptions } = options;
  const effectiveProcessingFence = processingFence ?? {
    handle: options.handle,
    ...(options.post.postId ? { postId: options.post.postId } : {}),
    ...(options.post.instagramPostUrl
      ? { instagramPostUrl: options.post.instagramPostUrl }
      : {}),
    owner: "qa-processing-owner",
    sourceRevision: 1,
  };
  await processIngestionPost(
    { ...processOptions, processingFence: effectiveProcessingFence },
    {
      ...DEFAULT_PROCESS_INGESTION_POST_DEPENDENCIES,
      ...dependencies,
      extractEventDataFromPost: async () => extracted,
    },
  );
}
