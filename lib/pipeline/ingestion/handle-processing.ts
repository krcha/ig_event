import { isOpenAiProviderBlockedError } from "@/lib/ai/extract-event-data";
import { getBudgetDayKey, getOpenAiCircuitCooldownMs, getOpenAiDailyPostLimit } from "@/lib/pipeline/instagram-ingestion-durability";
import type { IngestionStep, ProcessLoadedPostsForHandleOptions, ProviderExecutionControl, SourceOccurrenceReceiptState, SourceProcessingFence } from "@/lib/pipeline/ingestion/contracts";
import { blockProviderMutation, claimProviderLeaseMutation, claimScrapedPostProcessingMutation, recordScrapedPostProcessingResultMutation, releaseProviderLeaseMutation } from "@/lib/pipeline/ingestion/convex-bindings";
import { getCurrentSourceOccurrenceReceiptState } from "@/lib/pipeline/ingestion/existing-source-policy";
import { getPostContext } from "@/lib/pipeline/ingestion/media-durability";
import { processIngestionPost } from "@/lib/pipeline/ingestion/post-processor";
import { classifySavedPostCompletionForTesting, getRetryableProcessingFailureCount, getTerminalNoEventSkipCount, resolveSavedPostProcessingOutcomeForTesting } from "@/lib/pipeline/ingestion/reporting";
import { getErrorMessage, logError, withServiceSecret } from "@/lib/pipeline/ingestion/runtime";
import { getSourceIdentityKey, normalizeScrapedPost } from "@/lib/pipeline/ingestion/source-documents";

export async function processLoadedPostsForHandle(
  options: ProcessLoadedPostsForHandleOptions,
): Promise<void> {
  const {
    client,
    handle,
    posts,
    summary,
    seenSourceKeys,
    canonicalVenueNamesByHandle,
    canonicalVenueAliasesByHandle,
    canonicalVenueLocationsByHandle,
    venueResolverSnapshot,
    venueNameOverridesByHandle,
    configuredVenueNamesByHandle,
    sourceDisplayNamesByHandle,
    sourceRolesByHandle,
    serviceSecret,
    workOwner,
    onOpenAiTransportStarted,
    requireCachedCanonicalApprovedDuplicate,
    requireCachedAnalysisOnly,
  } = options;

  for (const rawPost of posts) {
    let post = rawPost;
    const { savedRef } = rawPost;
    if (savedRef && (
      (options.scrapedPostId !== undefined && savedRef.scrapedPostId !== options.scrapedPostId) ||
      (options.expectedSourceRevision !== undefined && savedRef.sourceRevision !== options.expectedSourceRevision)
    )) {
      throw new Error("Durable saved-post identity or source revision changed before processing.");
    }
    const scrapedPostId = savedRef?.scrapedPostId ?? options.scrapedPostId;
    const expectedSourceRevision = savedRef?.sourceRevision ?? options.expectedSourceRevision;
    const instagramPostUrl = (savedRef?.instagramPostUrl ?? rawPost.instagramPostUrl) || undefined;

    const claim = (await client.mutation(
      claimScrapedPostProcessingMutation,
      withServiceSecret(
        {
          handle,
          ...(scrapedPostId ? { scrapedPostId } : {}),
          postId: rawPost.postId || undefined,
          instagramPostUrl,
          owner: workOwner,
          leaseMs: 15 * 60_000,
          ...(options.durableReceiptId === undefined ? {} : { durableReceiptId: options.durableReceiptId }),
          ...(expectedSourceRevision === undefined ? {} : { expectedSourceRevision }),
        },
        serviceSecret,
      ),
    )) as {
      claimed?: boolean;
      reason?: string;
      sourceRevision?: number;
      analysisResultJson?: string;
      analysisContractVersion?: string;
      analysisImageSourceUrl?: string;
      analysisImageChecksumSha256?: string;
      imageSlides?: Array<{ index: number; imageUrls: string[]; mediaType?: "image" | "video" | "unknown" }>;
      imageSlideCount?: number;
    };
    if (!claim.claimed) {
      if (claim.reason === "analysis_attempt_ambiguous") {
        summary.failedExtractions += 1;
        summary.failed_extractions += 1;
        summary.failed_extraction += 1;
        summary.errors.push(
          `OpenAI transport outcome is ambiguous for ${rawPost.postId ?? rawPost.instagramPostUrl}; automatic replay is blocked.`,
        );
      } else if (claim.reason === "busy" || claim.reason === "deferred") {
        summary.errors.push(
          `Saved post processing is ${claim.reason}; retry this saved post later.`,
        );
      } else if (claim.reason === "source_revision_mismatch") {
        summary.errors.push(
          "Durable saved-post source revision changed before processing; exact recovery is required.",
        );
      }
      continue;
    }
    const processingFence: SourceProcessingFence = {
      handle,
      ...(scrapedPostId ? { scrapedPostId } : {}),
      ...(rawPost.postId ? { postId: rawPost.postId } : {}),
      ...(instagramPostUrl ? { instagramPostUrl } : {}),
      owner: workOwner,
      sourceRevision: claim.sourceRevision ?? 1,
    };
    const providerLeaseOwner = `${workOwner}:openai:${handle}:${rawPost.postId ?? rawPost.instagramPostUrl}`.slice(
      0,
      200,
    );
    const providerExecution: ProviderExecutionControl = {
      terraProviderOwner: options.singleTransportOnly ? undefined : providerLeaseOwner,
      claim: async () =>
        (await client.mutation(
          claimProviderLeaseMutation,
          withServiceSecret(
            {
              provider: "openai",
              owner: providerLeaseOwner,
              leaseMs: 5 * 60_000,
              budgetDayKey: getBudgetDayKey(),
              dailyRequestLimit: getOpenAiDailyPostLimit(),
            },
            serviceSecret,
          ),
        )) as Awaited<ReturnType<ProviderExecutionControl["claim"]>>,
      block: async (status, code) => {
        await client.mutation(
          blockProviderMutation,
          withServiceSecret(
            {
              provider: "openai",
              owner: providerLeaseOwner,
              status,
              cooldownMs: getOpenAiCircuitCooldownMs(),
              ...(code ? { code } : {}),
            },
            serviceSecret,
          ),
        );
      },
      release: async () => {
        await client.mutation(
          releaseProviderLeaseMutation,
          withServiceSecret(
            { provider: "openai", owner: providerLeaseOwner },
            serviceSecret,
          ),
        );
      },
    };

    try {
      post = normalizeScrapedPost({
        ...post,
        ...(claim.imageSlides ? { imageSlides: claim.imageSlides } : {}),
        ...(claim.imageSlideCount === undefined ? {} : { imageSlideCount: claim.imageSlideCount }),
      });
    } catch (error) {
      summary.errors.push(getErrorMessage(error));
      logError("ingestion.post.normalize.failed", {
        step: "normalize_posts" satisfies IngestionStep,
        ...getPostContext(handle, post),
        error: getErrorMessage(error),
      });
      await client.mutation(
        recordScrapedPostProcessingResultMutation,
        withServiceSecret(
          {
            handle,
            scrapedPostId: processingFence.scrapedPostId,
            postId: rawPost.postId || undefined,
            instagramPostUrl,
            status: "retryable_failure",
            outcome: "normalization_failed",
            error: getErrorMessage(error),
            owner: workOwner,
            sourceRevision: processingFence.sourceRevision,
          },
          serviceSecret,
        ),
      );
      continue;
    }

    const sourceKey = getSourceIdentityKey(post);
    if (sourceKey && seenSourceKeys.includes(sourceKey)) {
      let duplicateReceiptState: "absent" | "complete" | "incomplete" = "absent";
      try {
        duplicateReceiptState = await getCurrentSourceOccurrenceReceiptState(
          client,
          post,
          serviceSecret,
        );
      } catch (error) {
        summary.errors.push(getErrorMessage(error));
      }
      const duplicateIsComplete = duplicateReceiptState === "complete";
      await client.mutation(
        recordScrapedPostProcessingResultMutation,
        withServiceSecret(
          {
            handle,
            scrapedPostId: processingFence.scrapedPostId,
            postId: rawPost.postId || undefined,
            instagramPostUrl,
            status: duplicateIsComplete ? "completed" : "retryable_failure",
            outcome: duplicateIsComplete
              ? "receipt_complete"
              : "duplicate_source_receipt_incomplete",
            ...(!duplicateIsComplete
              ? { error: "Duplicate source identity does not yet have a complete receipt." }
              : {}),
            owner: workOwner,
            sourceRevision: processingFence.sourceRevision,
          },
          serviceSecret,
        ),
      );
      continue;
    }

    const retryableFailureCountBefore = getRetryableProcessingFailureCount(summary);
    const terminalNoEventSkipCountBefore = getTerminalNoEventSkipCount(summary);
    const terminalCanonicalDuplicateCountBefore =
      summary.terminalCanonicalDuplicates ?? 0;
    const terminalPermanentFailureCountBefore =
      summary.terminalPermanentExtractionFailures ?? 0;
    const eventActivityCountBefore =
      summary.insertedEvents + summary.skippedDuplicates + summary.updated_duplicates_bad_data;
    let hasPartialMediaCoverage = false;
    try {
      await processIngestionPost({
        client,
        handle,
        post,
        summary,
        canonicalVenueNamesByHandle,
        canonicalVenueAliasesByHandle,
        canonicalVenueLocationsByHandle,
        venueResolverSnapshot,
        venueNameOverridesByHandle,
        configuredVenueNamesByHandle,
        sourceDisplayNamesByHandle,
        sourceRolesByHandle,
        serviceSecret,
        processingFence,
        cachedAnalysisJson: claim.analysisResultJson,
        cachedAnalysisContractVersion: claim.analysisContractVersion,
        cachedAnalysisImageSourceUrl: claim.analysisImageSourceUrl,
        cachedAnalysisImageChecksumSha256: claim.analysisImageChecksumSha256,
        providerExecution,
        onOpenAiTransportStarted,
        requireCachedCanonicalApprovedDuplicate,
        requireCachedAnalysisOnly,
        onSourceCoveragePartial: () => { hasPartialMediaCoverage = true; },
      });
    } catch (error) {
      await client.mutation(
        recordScrapedPostProcessingResultMutation,
        withServiceSecret(
          {
            handle,
            scrapedPostId: processingFence.scrapedPostId,
            postId: post.postId || undefined,
            instagramPostUrl,
            status: "retryable_failure",
            outcome: isOpenAiProviderBlockedError(error)
              ? "provider_blocked"
              : "processing_exception",
            error: getErrorMessage(error),
            owner: workOwner,
            sourceRevision: processingFence.sourceRevision,
          },
          serviceSecret,
        ),
      );
      throw error;
    }

    const retryableFailureCountAfter = getRetryableProcessingFailureCount(summary);
    const hasTerminalPermanentFailure =
      (summary.terminalPermanentExtractionFailures ?? 0) > terminalPermanentFailureCountBefore;
    const hasProcessingFailure =
      !hasTerminalPermanentFailure &&
      retryableFailureCountAfter > retryableFailureCountBefore;
    let receiptState: SourceOccurrenceReceiptState = "absent";
    let receiptInspectionFailed = false;
    try {
      receiptState = await getCurrentSourceOccurrenceReceiptState(client, post, serviceSecret);
    } catch (error) {
      receiptInspectionFailed = true;
      summary.errors.push(getErrorMessage(error));
    }
    const eventActivityCountAfter =
      summary.insertedEvents + summary.skippedDuplicates + summary.updated_duplicates_bad_data;
    const {
      hasTerminalNoEventOutcome,
      hasTerminalCanonicalDuplicateOutcome,
      hasMissingReceiptAfterEvent,
      hasRetryableFailure: hasOtherRetryableFailure,
    } = classifySavedPostCompletionForTesting({
      hasTerminalPermanentFailure,
      hasProcessingFailure,
      receiptInspectionFailed,
      receiptState,
      eventActivityCountBefore,
      eventActivityCountAfter,
      terminalNoEventSkipCountBefore,
      terminalNoEventSkipCountAfter: getTerminalNoEventSkipCount(summary),
      terminalCanonicalDuplicateCountBefore,
      terminalCanonicalDuplicateCountAfter:
        summary.terminalCanonicalDuplicates ?? 0,
    });
    const hasRetryableFailure = hasOtherRetryableFailure || hasPartialMediaCoverage;
    if (hasPartialMediaCoverage) {
      summary.errors.push("Source contains known unread carousel slides; verified extracted occurrences were preserved.");
    }
    await client.mutation(
      recordScrapedPostProcessingResultMutation,
      withServiceSecret(
        {
          handle,
          scrapedPostId: processingFence.scrapedPostId,
          postId: post.postId || undefined,
          instagramPostUrl,
          status: hasRetryableFailure ? "retryable_failure" : "completed",
          owner: workOwner,
          sourceRevision: processingFence.sourceRevision,
          outcome: hasPartialMediaCoverage && !hasOtherRetryableFailure ? "source_media_partial" : resolveSavedPostProcessingOutcomeForTesting({
            hasTerminalPermanentFailure,
            hasRetryableFailure,
            receiptInspectionFailed,
            receiptState,
            hasMissingReceiptAfterEvent,
            hasProcessingFailure,
            hasTerminalCanonicalDuplicateOutcome,
            hasTerminalNoEventOutcome,
          }),
          ...(hasRetryableFailure
            ? { error: summary.errors[summary.errors.length - 1] ?? "Processing failed." }
            : {}),
        },
        serviceSecret,
      ),
    );
    if (!hasRetryableFailure && sourceKey) {
      seenSourceKeys.push(sourceKey);
    }
  }
}
