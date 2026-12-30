import { randomUUID } from "node:crypto";
import type { FunctionReference } from "convex/server";
import { NextResponse } from "next/server";
import { isAuthorizedCronRequestHeader } from "@/lib/pipeline/cron-ingestion-config";
import { createConvexHttpClient, requireServiceSecret } from "@/lib/convex/server";
import {
  persistScrapedPostsForHandle,
  processSavedScrapedPostForDurableReceipt,
  runApprovedDuplicateCleanupForCompletedDurableRun,
} from "@/lib/pipeline/run-instagram-ingestion";
import { getInstagramScrapeRawItemCount, scrapeInstagramAccount, type ApifyAcquisitionReceipt, type InstagramAcquisitionIssue, type InstagramProviderSignal } from "@/lib/scraper/instagram-scraper";
import { persistInstagramFollowerObservations } from "@/lib/pipeline/ingestion/follower-observations";
import type { InstagramFollowerObservation } from "@/lib/venues/instagram-follower-observation";
import { getInstagramScraperProvider, getInstaloaderReadiness } from "@/lib/scraper/instaloader-client";
import {
  isDurableSavedPostRevisionMismatch,
  isTransientSavedPostProcessingError,
} from "@/lib/pipeline/durable-ingestion-execute";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const claim = "durableIngestionRuns:executeNext" as unknown as FunctionReference<"mutation">;
const complete = "durableIngestionRuns:completeReceipt" as unknown as FunctionReference<"mutation">;
const retry = "durableIngestionRuns:releaseReceiptForRetry" as unknown as FunctionReference<"mutation">;
const probe = "durableIngestionRuns:probeRun" as unknown as FunctionReference<"query">;
const markProviderAttempt = "durableIngestionRuns:markReceiptProviderAttemptStarted" as unknown as FunctionReference<"mutation">;
const latestSavedPost = "scrapedPosts:getLatestIngestionBoundaryByHandle" as unknown as FunctionReference<"query">;
const reserveDetailSupplement = "durableIngestionRuns:reserveDetailSupplement" as unknown as FunctionReference<"mutation">;
const checkpointApify = "durableIngestionRuns:recordApifyAcquisitionPhase" as unknown as FunctionReference<"mutation">;
const markPostsPersisted = "durableIngestionRuns:markReceiptPostsPersisted" as unknown as FunctionReference<"mutation">;
const claimProcessing = "durableIngestionRuns:claimNextProcessingReceipt" as unknown as FunctionReference<"mutation">;
const completeProcessing = "durableIngestionRuns:completeProcessingReceipt" as unknown as FunctionReference<"mutation">;
const releaseProcessing = "durableIngestionRuns:releaseProcessingReceiptForRetry" as unknown as FunctionReference<"mutation">;

function deferredExecutorResponse(
  error: unknown,
  context: { runId: string; workerSlot: number; workerId: string; claimed?: boolean },
) {
  console.error(JSON.stringify({
    level: "error",
    event: "durable_ingestion.execute.deferred",
    ...context,
    error: error instanceof Error ? error.message.slice(0, 512) : "unknown executor failure",
  }));
  return NextResponse.json({
    ...(context.claimed === undefined
      ? { claimState: "unknown" }
      : { claimed: context.claimed }),
    retryDeferred: true,
    durableStateUnknown: true,
    error: "durable_executor_temporarily_unavailable",
  }, { status: 202 });
}

function deferredApprovedCleanupResponse(
  error: unknown,
  context: { runId: string; workerSlot: number; claimed: boolean },
) {
  console.error(JSON.stringify({
    level: "error",
    event: "durable_ingestion.approved_cleanup.deferred",
    ...context,
    error: error instanceof Error ? error.message.slice(0, 512) : "unknown cleanup failure",
  }));
  return NextResponse.json({
    claimed: context.claimed,
    complete: false,
    retryDeferred: true,
    durableStateUnknown: false,
    error: "approved_duplicate_cleanup_deferred",
  }, { status: 202 });
}

export async function POST(request: Request) {
  if (!isAuthorizedCronRequestHeader(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized cron request." }, { status: 401 });
  }
  const runId = new URL(request.url).searchParams.get("runId");
  const workerSlotRaw = new URL(request.url).searchParams.get("workerSlot");
  if (!runId) return NextResponse.json({ error: "runId is required." }, { status: 400 });
  const workerSlot = Number(workerSlotRaw);
  if (!Number.isInteger(workerSlot) || workerSlot < 0 || workerSlot >= 6) {
    return NextResponse.json({ error: "workerSlot must be 0 through 5." }, { status: 400 });
  }
  const serviceSecret = requireServiceSecret();
  const convex = createConvexHttpClient();
  const workerId = `vps:${runId}:${workerSlot}:${randomUUID()}`;
  const runCompletionCleanup = async (completion: unknown) => {
    if (
      !completion ||
      typeof completion !== "object" ||
      (completion as { complete?: unknown }).complete !== true
    ) {
      return null;
    }
    if (workerSlot !== 0) return null;
    try {
      const completionState =
        typeof (completion as { mode?: unknown }).mode === "string"
          ? (completion as { complete: true; mode: string; status?: string })
          : (await convex.query(probe, { runId, serviceSecret })) as {
                complete?: boolean;
                mode?: string;
                status?: string;
              } | null;
      if (completionState?.complete !== true || completionState.status !== "completed") {
        throw new Error("Completed durable run could not be re-probed before cleanup.");
      }
      if (completionState.mode === "canary") return null;
      if (completionState.mode !== "catch_up" && completionState.mode !== "daily") {
        throw new Error("Completed durable run has an unsupported cleanup mode.");
      }
      const summary = await runApprovedDuplicateCleanupForCompletedDurableRun({
        client: convex,
        runId,
        serviceSecret,
      });
      if (summary.error || summary.failedCount > 0 || summary.remainingGroupCount > 0) {
        throw new Error(
          summary.error ??
            `Approved cleanup incomplete: failed=${summary.failedCount};remaining=${summary.remainingGroupCount}.`,
        );
      }
      return null;
    } catch (error) {
      return error;
    }
  };
  const runCompletionCleanupOrDefer = async (
    completion: unknown,
    claimed: boolean,
  ) => {
    const cleanupError = await runCompletionCleanup(completion);
    return cleanupError
      ? deferredApprovedCleanupResponse(cleanupError, { runId, workerSlot, claimed })
      : null;
  };

  let processingClaim: {
    receiptId: string;
    handle: string;
    scrapedPostId: string;
    scrapedPostSourceRevision: number;
    processingAttemptCount: number;
    providerAttemptCount: number;
  } | null;
  try {
    processingClaim = await convex.mutation(claimProcessing, {
      runId,
      workerId,
      workerSlot,
      serviceSecret,
    }) as typeof processingClaim;
  } catch (error) {
    return deferredExecutorResponse(error, { runId, workerSlot, workerId });
  }
  if (processingClaim) {
    try {
      const processingResult = await processSavedScrapedPostForDurableReceipt({
        handle: processingClaim.handle,
        durableReceiptId: processingClaim.receiptId,
        scrapedPostId: processingClaim.scrapedPostId,
        expectedSourceRevision: processingClaim.scrapedPostSourceRevision,
        workOwner: workerId,
        serviceSecret,
      });
      if (processingResult.state === "terminal") {
        const completion = await convex.mutation(completeProcessing, {
          runId,
          receiptId: processingClaim.receiptId,
          workerId,
          detail: `saved_post:${processingClaim.scrapedPostId};${processingResult.outcome}`,
          serviceSecret,
        }) as {
          complete: boolean;
          status: "processing_pending" | "fetched" | "failed";
          processingOutcome: string;
          failureDetail?: string;
        };
        const cleanupDeferred = await runCompletionCleanupOrDefer(completion, true);
        if (cleanupDeferred) return cleanupDeferred;
        return NextResponse.json({
          claimed: true,
          work: "processing",
          handle: processingClaim.handle,
          ...(completion.status === "processing_pending"
            ? { processingPending: true }
            : { outcome: completion.status }),
          processingOutcome: completion.processingOutcome,
          ...(completion.failureDetail ? { failureDetail: completion.failureDetail } : {}),
        }, { status: completion.status === "processing_pending" ? 202 : 200 });
      }

      const revisionMismatch = isDurableSavedPostRevisionMismatch(processingResult.reason);
      const preserveAttempt =
        revisionMismatch ||
        (processingResult.state === "pending" &&
          isTransientSavedPostProcessingError(processingResult.reason));
      const released = await convex.mutation(releaseProcessing, {
        runId,
        receiptId: processingClaim.receiptId,
        workerId,
        reason: processingResult.reason,
        retryAfterMs:
          revisionMismatch
            ? 6 * 60 * 60_000
            : processingResult.state === "pending"
              ? processingResult.retryAfterMs
              : 1_000,
        ...(preserveAttempt ? { preserveAttempt: true } : {}),
        serviceSecret,
      }) as {
        terminal: boolean;
        status: "processing_pending" | "fetched" | "no_post" | "deferred" | "failed";
      };
      return NextResponse.json({
        claimed: true,
        work: "processing",
        handle: processingClaim.handle,
        processingPending: !released.terminal,
        outcome: released.terminal ? released.status : undefined,
      }, { status: released.terminal ? 200 : 202 });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown saved-post processing failure";
      const revisionMismatch = isDurableSavedPostRevisionMismatch(error);
      const preserveAttempt =
        revisionMismatch || isTransientSavedPostProcessingError(error);
      let released: {
        terminal: boolean;
        status: "processing_pending" | "fetched" | "no_post" | "deferred" | "failed";
      };
      try {
        released = await convex.mutation(releaseProcessing, {
          runId,
          receiptId: processingClaim.receiptId,
          workerId,
          reason,
          retryAfterMs: revisionMismatch ? 6 * 60 * 60_000 : 30_000,
          ...(preserveAttempt ? { preserveAttempt: true } : {}),
          serviceSecret,
        }) as typeof released;
      } catch (releaseError) {
        return deferredExecutorResponse(releaseError, {
          runId,
          workerSlot,
          workerId,
          claimed: true,
        });
      }
      return NextResponse.json({
        claimed: true,
        work: "processing",
        processingPending: !released.terminal,
        outcome: released.terminal ? released.status : undefined,
      }, { status: released.terminal ? 200 : 202 });
    }
  }

  let claimed: {
    receiptId: string; handle: string; mode?: "canary" | "catch_up" | "daily"; controls: { resultsLimit: number; daysBack?: number; noAgeCutoff?: boolean; skipPinnedPosts: boolean; pinnedPostPolicy?: "exclude_all" | "include_recent"; ignoreCheckpoint: boolean; ignoreCooldown: boolean; costPerProfileMicros: number };
    providerAttemptCount?: number;
    providerResultStatus?: "persisted" | "no_post";
    supportsApifyRecovery?: boolean;
    apifyAcquisition?: ApifyAcquisitionReceipt;
    finalApifyReadAttempt?: boolean;
  } | null;
  try {
    claimed = await convex.mutation(claim, {
      runId,
      workerId,
      workerSlot,
      serviceSecret,
    }) as typeof claimed;
  } catch (error) {
    return deferredExecutorResponse(error, { runId, workerSlot, workerId });
  }
  if (!claimed) {
    let state: { complete?: boolean; status?: string } | null;
    try {
      state = await convex.query(probe, { runId, serviceSecret }) as typeof state;
    } catch (error) {
      return deferredExecutorResponse(error, { runId, workerSlot, workerId, claimed: false });
    }
    if (
      typeof state?.complete !== "boolean" ||
      typeof state.status !== "string" ||
      (state.complete ? state.status !== "completed" : !["building", "queued", "running"].includes(state.status))
    ) {
      return deferredExecutorResponse(new Error("Durable run status unavailable."), {
        runId, workerSlot, workerId, claimed: false,
      });
    }
    const cleanupDeferred = await runCompletionCleanupOrDefer(state, false);
    if (cleanupDeferred) return cleanupDeferred;
    return NextResponse.json({
      claimed: false,
      complete: state.complete,
      status: state.status,
    });
  }
  let hasAcceptedApifyRun = Boolean(claimed.apifyAcquisition);
  let providerSignal: InstagramProviderSignal | undefined;
  try {
    let posts: Awaited<ReturnType<typeof scrapeInstagramAccount>> = [];
    const alreadyFetched = (claimed.providerAttemptCount ?? 0) > 0;
    if (alreadyFetched && claimed.providerResultStatus === undefined && !claimed.apifyAcquisition) {
      const completion = await convex.mutation(complete, {
        runId,
        receiptId: claimed.receiptId,
        workerId,
        outcome: "deferred",
        detail: "provider_attempt_persistence_unconfirmed",
        serviceSecret,
      });
      const cleanupDeferred = await runCompletionCleanupOrDefer(completion, true);
      if (cleanupDeferred) return cleanupDeferred;
      return NextResponse.json({ claimed: true, handle: claimed.handle, outcome: "deferred" });
    }
    if (alreadyFetched && claimed.providerResultStatus === "no_post") {
      const completion = await convex.mutation(complete, {
        runId,
        receiptId: claimed.receiptId,
        workerId,
        outcome: "no_post",
        detail: "persisted_provider_no_post",
        serviceSecret,
      });
      const cleanupDeferred = await runCompletionCleanupOrDefer(completion, true);
      if (cleanupDeferred) return cleanupDeferred;
      return NextResponse.json({ claimed: true, handle: claimed.handle, outcome: "no_post" });
    }
    if (alreadyFetched && claimed.providerResultStatus === "persisted") {
      await convex.mutation(retry, {
        runId,
        receiptId: claimed.receiptId,
        workerId,
        reason: "saved_post_processing_migration_pending",
        retryAfterMs: 1_000,
        preserveAttempt: true,
        serviceSecret,
      });
      return NextResponse.json({
        claimed: true,
        handle: claimed.handle,
        processingPending: true,
      }, { status: 202 });
    }
    const dailyPinCoverage = claimed.mode === "daily" && claimed.supportsApifyRecovery &&
      claimed.controls.pinnedPostPolicy === "include_recent" && !claimed.controls.skipPinnedPosts &&
      getInstagramScraperProvider() === "apify" &&
      (process.env.APIFY_DAILY_PINNED_HANDLES ?? "").toLowerCase().split(/[,\s]+/u)
        .some((handle) => handle.replace(/^@/u, "") === claimed.handle);
    let onlyPostsNewerThan: string | undefined;
    if (!alreadyFetched) {
      if (dailyPinCoverage) {
        const latest = await convex.query(latestSavedPost, { handle: claimed.handle, serviceSecret }) as string | null;
        if (latest) {
          const afterSaved = Date.parse(latest) + 1;
          onlyPostsNewerThan = new Date(Math.min(afterSaved, Date.now() - 86_400_000)).toISOString();
        }
      }
      if (getInstagramScraperProvider() === "instaloader") {
        let ready = false;
        let paused = false;
        try { ({ ready, paused } = await getInstaloaderReadiness()); } catch {}
        if (!ready) {
          await convex.mutation(retry, {
            runId,
            receiptId: claimed.receiptId,
            workerId,
            reason: paused ? "instaloader_collector_paused" : "instaloader_collector_not_ready",
            retryAfterMs: paused ? 15 * 60_000 : 60_000,
            preserveAttempt: true,
            serviceSecret,
          });
          return NextResponse.json({ claimed: true, handle: claimed.handle, work: "collector_wait" }, { status: 202 });
        }
      }
      const providerAttempt = await convex.mutation(markProviderAttempt, {
        runId,
        receiptId: claimed.receiptId,
        workerId,
        serviceSecret,
      }) as { started: boolean; reason?: string };
      if (!providerAttempt.started) {
        if (providerAttempt.reason === "apify_circuit_open") {
          await convex.mutation(retry, {
            runId, receiptId: claimed.receiptId, workerId, serviceSecret,
            reason: providerAttempt.reason, retryAfterMs: 30_000, preserveAttempt: true,
          });
          return NextResponse.json({ claimed: true, work: "provider_wait" }, { status: 202 });
        }
        const completion = await convex.mutation(complete, {
          runId,
          receiptId: claimed.receiptId,
          workerId,
          outcome: "deferred",
          detail: providerAttempt.reason ?? "budget_exhausted",
          serviceSecret,
        });
        const cleanupDeferred = await runCompletionCleanupOrDefer(completion, true);
        if (cleanupDeferred) return cleanupDeferred;
        return NextResponse.json({ claimed: true, handle: claimed.handle, outcome: "deferred" });
      }
    }
    let verifiedEmptyWindow = false;
    if (!alreadyFetched || claimed.apifyAcquisition) {
      const receiptId = claimed.receiptId;
      const issues: InstagramAcquisitionIssue[] = [];
      let noItemsOnly = false;
      const followerObservations: InstagramFollowerObservation[] = [];
      posts = await scrapeInstagramAccount({
        requestId: `durable:${runId}:${claimed.receiptId}`,
        collectorReadinessChecked: getInstagramScraperProvider() === "instaloader",
        handle: claimed.handle,
        resultsLimit: claimed.controls.resultsLimit,
        ...(dailyPinCoverage ? { dailyPinCoverage, onlyPostsNewerThan } : {}),
        ...(claimed.controls.daysBack === undefined ? {} : { daysBack: claimed.controls.daysBack }),
        noAgeCutoff: claimed.controls.noAgeCutoff ?? claimed.controls.daysBack === undefined,
        skipPinnedPosts: claimed.controls.skipPinnedPosts,
        ...(claimed.controls.pinnedPostPolicy
          ? { pinnedPostPolicy: claimed.controls.pinnedPostPolicy }
          : {}),
        selectAllEligiblePosts: claimed.mode === "daily" || claimed.mode === "catch_up",
        maxTotalChargeUsd: claimed.controls.costPerProfileMicros / 1_000_000,
        onFollowerObservation: (observation) => { followerObservations.push(observation); },
        ...(claimed.apifyAcquisition ? { resumeApify: claimed.apifyAcquisition, finalApifyReadAttempt: claimed.finalApifyReadAttempt } : {}),
        ...(claimed.supportsApifyRecovery ? {
          onVerifiedEmptyWindow: () => { verifiedEmptyWindow = true; },
          ...(claimed.mode === "daily" && !claimed.apifyAcquisition ? {
            reserveDetailSupplement: async (micros: number) =>
              await convex.mutation(reserveDetailSupplement, { runId, receiptId, workerId, micros, serviceSecret }) === true,
          } : {}),
          onProviderSignal: (signal) => { providerSignal = signal; },
          onApifyRunAccepted: async (phase, accepted, onlyPostsNewerThan) => {
            await convex.mutation(checkpointApify, { runId, receiptId, workerId, phase, accepted, onlyPostsNewerThan, serviceSecret });
            hasAcceptedApifyRun = true;
          },
          onAcquisitionIssue: (issue, datasetError) => {
            noItemsOnly = issue.reason === "provider_error_row" && datasetError === "no_items";
            issues.push(issue);
          },
        } : {}),
      });
      const rawItemCount = getInstagramScrapeRawItemCount(posts);
      if (rawItemCount >= claimed.controls.resultsLimit) {
        console.warn(JSON.stringify({
          level: "warn",
          event: "durable_ingestion.provider_window_saturated",
          runId,
          receiptId: claimed.receiptId,
          handle: claimed.handle,
          mode: claimed.mode,
          rawItemCount,
          resultsLimit: claimed.controls.resultsLimit,
        }));
      }
      if (issues.length && posts.length === 0) {
        if (providerSignal === "provider_log_unavailable" && hasAcceptedApifyRun && !alreadyFetched) {
          await convex.mutation(retry, {
            runId, receiptId, workerId, serviceSecret, reason: providerSignal, retryAfterMs: 30_000,
          });
          return NextResponse.json({ claimed: true, work: "verification_retry" }, { status: 202 });
        }
        const detail = providerSignal ?? (noItemsOnly && issues.length === 1 ? "provider_no_items_unverified" : issues[0].reason);
        const completion = await convex.mutation(complete, {
          runId, receiptId, workerId, outcome: "failed", detail, acquisitionIssues: issues, serviceSecret,
        });
        await persistInstagramFollowerObservations(convex, followerObservations, serviceSecret);
        const cleanupDeferred = await runCompletionCleanupOrDefer(completion, true);
        if (cleanupDeferred) return cleanupDeferred;
        return NextResponse.json({ claimed: true, handle: claimed.handle, outcome: "failed", detail });
      }
      const sharedPostIds = new Set<string>();
      const persistedPosts = await persistScrapedPostsForHandle(
        convex,
        claimed.handle,
        posts,
        serviceSecret,
        { runId, receiptId: claimed.receiptId, workerId },
        (postId) => sharedPostIds.add(postId),
      );
      posts = posts.filter((post) => !sharedPostIds.has(post.postId));
      const savedPostLinks = posts.map((post) => {
        const persisted = persistedPosts.find((candidate) => candidate.postId === post.postId);
        if (!persisted?.scrapedPostId || !persisted.sourceRevision) {
          throw new Error("Selected provider post did not return an exact durable row identity.");
        }
        return {
          scrapedPostId: persisted.scrapedPostId,
          sourceRevision: persisted.sourceRevision,
          postId: post.postId,
          instagramPostUrl: post.instagramPostUrl,
        };
      });
      const selectedPersistedPost = savedPostLinks[0];
      const multiPostProtocol = claimed.mode === "daily" || claimed.mode === "catch_up";
      await convex.mutation(markPostsPersisted, {
        runId,
        receiptId: claimed.receiptId,
        workerId,
        postCount: posts.length,
        ...(issues.length ? { acquisitionIssues: issues } : {}),
        ...(multiPostProtocol ? { savedPostLinks } : {}),
        ...(selectedPersistedPost?.scrapedPostId
          ? { scrapedPostId: selectedPersistedPost.scrapedPostId }
          : {}),
        ...(selectedPersistedPost?.sourceRevision
          ? { scrapedPostSourceRevision: selectedPersistedPost.sourceRevision }
          : {}),
        ...(posts[0]?.postId ? { postId: posts[0].postId } : {}),
        ...(posts[0]?.instagramPostUrl
          ? { instagramPostUrl: posts[0].instagramPostUrl }
          : {}),
        processingProtocolVersion: multiPostProtocol ? 2 : 1,
        serviceSecret,
      });
      await persistInstagramFollowerObservations(convex, followerObservations, serviceSecret);
    } else {
      throw new Error("Unrecognized durable provider receipt; acquisition cannot resume.");
    }
    if (posts.length > 0) {
      return NextResponse.json({
        claimed: true,
        work: "fetch",
        handle: claimed.handle,
        processingPending: true,
      }, { status: 202 });
    }
    const result = { outcome: "no_post" as const, detail: verifiedEmptyWindow
      ? "verified_no_public_posts_in_window" : "provider_completed_without_post" };
    const completion = await convex.mutation(complete, {
      runId,
      receiptId: claimed.receiptId,
      workerId,
      ...result,
      serviceSecret,
    });
    const cleanupDeferred = await runCompletionCleanupOrDefer(completion, true);
    if (cleanupDeferred) return cleanupDeferred;
    return NextResponse.json({ claimed: true, handle: claimed.handle, outcome: result.outcome });
  } catch (error) {
    const reason = providerSignal ?? (error instanceof Error ? error.message : "unknown execution failure");
    const preserveAttempt = !hasAcceptedApifyRun && isTransientSavedPostProcessingError(error);
    try {
      await convex.mutation(retry, {
        runId,
        receiptId: claimed.receiptId,
        workerId,
        reason,
        ...(hasAcceptedApifyRun || preserveAttempt ? { retryAfterMs: 30_000 } : {}),
        ...(preserveAttempt ? { preserveAttempt: true } : {}),
        serviceSecret,
      });
    } catch (releaseError) {
      return deferredExecutorResponse(releaseError, {
        runId,
        workerSlot,
        workerId,
        claimed: true,
      });
    }
    return NextResponse.json(
      { claimed: true, retryScheduled: true, processingPending: preserveAttempt },
      { status: preserveAttempt ? 202 : 503 },
    );
  }
}
