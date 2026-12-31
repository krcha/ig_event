import { v } from "convex/values";
import { canonicalizeSourceUrlOrEmpty } from "../lib/domain/source-url";
import { acquisitionIssue, apifyPhaseReceipt } from "./internal/durableAcquisitionValues";
import { getBelgradeDayKey } from "../lib/pipeline/belgrade-day-key";
import { confirmedEmptyProfileLog, restrictedProfileLog } from "../lib/scraper/apify-profile-window";
import { ownsActiveFetchReceipt } from "../lib/pipeline/durable-ingestion-controller";
import {
  DEFINITIVE_OUTPUT_RECOVERY_PROTOCOL,
  EVENT_EXTRACTION_ANALYSIS_PROTOCOL,
  LEGACY_EVENT_EXTRACTION_ANALYSIS_PROTOCOL,
  OPENAI_DEFINITIVE_OUTPUT_FAILURE_KINDS,
  PREVIOUS_EVENT_EXTRACTION_ANALYSIS_PROTOCOL,
} from "../lib/ai/openai-analysis-protocol";
import {
  getLegacyDefinitiveOutputRecoveryFailureAt,
  getLegacyDefinitiveOutputRecoveryEntry,
  LEGACY_DEFINITIVE_OUTPUT_RECOVERY_INITIAL_RECEIPT_IDS,
  LEGACY_DEFINITIVE_OUTPUT_RECOVERY_INITIAL_SELECTION_SHA256,
  LEGACY_DEFINITIVE_OUTPUT_RECOVERY_INITIAL_SELECTION_VERSION,
  LEGACY_DEFINITIVE_OUTPUT_RECOVERY_MANIFEST_VERSION,
  type LegacyDefinitiveOutputRecoveryEntry,
} from "./legacyDefinitiveOutputRecoveryAllowlist";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requireAdminOrServiceSecret } from "./authz";

const MAX_HANDLES_PER_CHUNK = 1;
const MAX_HANDLES_PER_RUN = 2_000;
const QUEUE_BUILD_BATCH_SIZE = 32;
const MAX_CONCURRENCY = 6;
const CANARY_SOURCE_RESULTS_LIMIT = 4;
const SOURCE_RESULTS_LIMIT = 6;
const COST_PER_PROFILE_MICROS = 10_000;
const DAY_MS = 86_400_000;
const LEASE_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const MAX_PROCESSING_ATTEMPTS = 3;
const MAX_LEGACY_DEFINITIVE_OUTPUT_RECOVERY_BATCH_SIZE = 3;
const legacyDefinitiveOutputRecoveryInitialReceiptIds = new Set<string>(
  LEGACY_DEFINITIVE_OUTPUT_RECOVERY_INITIAL_RECEIPT_IDS,
);
const definitiveOutputFailureKinds = new Set<string>(
  OPENAI_DEFINITIVE_OUTPUT_FAILURE_KINDS,
);

const modeValidator = v.union(v.literal("canary"), v.literal("catch_up"), v.literal("daily"));
const runStatusValidator = v.union(
  v.literal("building"),
  v.literal("queued"),
  v.literal("running"),
  v.literal("completed"),
  v.literal("failed"),
);
const outcomeValidator = v.union(
  v.literal("fetched"),
  v.literal("no_post"),
  v.literal("deferred"),
  v.literal("failed"),
);
const terminalScrapedPostOutcomes = new Set([
  "terminal_no_event",
  "terminal_permanent_failure",
  "terminal_canonical_duplicate",
  "receipt_complete",
]);

const receiptCompletionValidator = v.object({
  complete: v.boolean(),
  terminalReceiptCount: v.number(),
  selectedHandleCount: v.number(),
});
const processingReceiptCompletionValidator = v.object({
  complete: v.boolean(),
  terminalReceiptCount: v.number(),
  selectedHandleCount: v.number(),
  status: v.union(v.literal("processing_pending"), v.literal("fetched"), v.literal("failed")),
  processingOutcome: v.string(),
  failureDetail: v.optional(v.string()),
});
const savedPostLinkValidator = v.object({
  scrapedPostId: v.id("scrapedPosts"),
  sourceRevision: v.number(),
  postId: v.string(),
  instagramPostUrl: v.string(),
});
const dailyRunAdmissionValidator = v.object({
  runId: v.id("ingestionRuns"),
  runMode: modeValidator,
  runStatus: runStatusValidator,
  currentDayKey: v.string(),
  runDayKey: v.union(v.string(), v.null()),
  currentDayQueued: v.boolean(),
  followUpRequired: v.boolean(),
  executeRequired: v.boolean(),
  selectedHandleCount: v.number(),
  builtCount: v.number(),
});

type SavedPost = Doc<"scrapedPosts">;
type RunReceipt = Doc<"ingestionRunHandleReceipts">;
type IngestionRun = Doc<"ingestionRuns">;

const MAX_APIFY_PAUSES = 3;

function apifyFailureDetail(receipt: RunReceipt) {
  const detail = receipt.outcomeDetail;
  return detail === "provider_access_blocked" || detail === "provider_temporarily_unavailable" ? detail : undefined;
}

async function noteProviderFailure(ctx: MutationCtx, run: IngestionRun, reason: string | undefined, now: number) {
  const denied = reason === "provider_access_blocked";
  if ((!denied && reason !== "provider_temporarily_unavailable") ||
      (run.apifyBlockedUntil ?? 0) > now || (run.apifyPauseCount ?? 0) >= MAX_APIFY_PAUSES) return;
  const streak = (run.apifyFailureStreak ?? 0) + 1;
  const pause = denied || streak >= MAX_CONCURRENCY;
  const count = (run.apifyPauseCount ?? 0) + 1;
  await ctx.db.patch(run._id, {
    apifyFailureStreak: pause ? 0 : streak,
    updatedAt: now,
    ...(pause ? {
      apifyPauseCount: count,
      apifyBlockedUntil: count >= MAX_APIFY_PAUSES ? undefined : now + (denied ? 10 : count * 2) * 60_000,
    } : {}),
  });
}

function isTerminalScrapedPost(post: SavedPost | null): post is SavedPost & { processingStatus: "completed"; processingOutcome: string } {
  return (
    post?.processingStatus === "completed" &&
    terminalScrapedPostOutcomes.has(post.processingOutcome ?? "")
  );
}

function getScrapedPostSourceRevision(post: SavedPost | null): number {
  return post?.sourceRevision ?? 1;
}

function receiptRevisionMatchesPost(receipt: RunReceipt, post: SavedPost | null): boolean {
  return (
    post !== null &&
    receipt.scrapedPostSourceRevision !== undefined &&
    receipt.scrapedPostSourceRevision === getScrapedPostSourceRevision(post)
  );
}

function hasDedicatedLegacyDefinitiveOutputRecoveryMarker(
  receipt: RunReceipt,
  post: SavedPost,
): boolean {
  const legacyEntry = getLegacyDefinitiveOutputRecoveryEntry(
    String(receipt?._id ?? ""),
  );
  return Boolean(
    legacyEntry &&
      post &&
      legacyEntry.runId === receipt.runId &&
      legacyEntry.savedPostId === receipt.scrapedPostId &&
      legacyEntry.savedPostId === post._id &&
      legacyEntry.sourceRevision === receipt.scrapedPostSourceRevision &&
      legacyEntry.sourceRevision === getScrapedPostSourceRevision(post) &&
      (post.analysisDefinitiveOutputRecoveryRevision !== undefined ||
        post.analysisDefinitiveOutputRecoveryFromProtocol !== undefined ||
        post.analysisDefinitiveOutputRecoveryProtocol !== undefined ||
        post.analysisDefinitiveOutputRecoveryEvidenceSha256 !== undefined ||
        post.analysisDefinitiveOutputRecoveredAt !== undefined),
  );
}

function isDedicatedLegacyDefinitiveOutputRecoveryReceipt(
  receipt: RunReceipt,
  post: SavedPost,
): boolean {
  const legacyEntry = getLegacyDefinitiveOutputRecoveryEntry(
    String(receipt?._id ?? ""),
  );
  return Boolean(
    legacyEntry &&
      hasDedicatedLegacyDefinitiveOutputRecoveryMarker(receipt, post) &&
      post.analysisDefinitiveOutputRecoveryEvidenceSha256 ===
        legacyEntry.evidenceSha256 &&
      post.analysisDefinitiveOutputRecoveryRevision ===
        legacyEntry.sourceRevision &&
      post.analysisDefinitiveOutputRecoveryFromProtocol ===
        LEGACY_EVENT_EXTRACTION_ANALYSIS_PROTOCOL &&
      post.analysisDefinitiveOutputRecoveryProtocol ===
        DEFINITIVE_OUTPUT_RECOVERY_PROTOCOL &&
      Number.isFinite(post.analysisDefinitiveOutputRecoveredAt),
  );
}

function matchesSavedPostUrl(expected: string, actual: string): boolean {
  if (expected === actual) return true;
  const canonical = canonicalizeSourceUrlOrEmpty("instagram", expected);
  return Boolean(canonical) && canonical === canonicalizeSourceUrlOrEmpty("instagram", actual);
}

async function getLinkedReceiptScrapedPost(ctx: QueryCtx, receipt: RunReceipt) {
  if (!receipt.scrapedPostId) return null;
  const linked = await ctx.db.get(receipt.scrapedPostId);
  if (linked?.handle !== receipt.handle) return null;
  if (receipt.savedPostLinks) {
    const index = receipt.processingPostIndex;
    const expected = typeof index === "number" && Number.isSafeInteger(index) ? receipt.savedPostLinks[index] : null;
    if (
      !expected ||
      expected.scrapedPostId !== linked._id ||
      expected.sourceRevision !== receipt.scrapedPostSourceRevision ||
      expected.postId !== linked.postId ||
      !matchesSavedPostUrl(expected.instagramPostUrl, linked.instagramPostUrl)
    ) return null;
  }
  return linked;
}

function nextSavedPostLink(receipt: Doc<"ingestionRunHandleReceipts">) {
  if (!receipt.savedPostLinks) return null;
  const index = receipt.processingPostIndex;
  if (
    typeof index !== "number" ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    receipt.savedPostLinks[index]?.scrapedPostId !== receipt.scrapedPostId ||
    receipt.savedPostLinks[index]?.sourceRevision !== receipt.scrapedPostSourceRevision
  ) {
    throw new Error("Saved-post queue identity is inconsistent with its current receipt link.");
  }
  return receipt.savedPostLinks[index + 1] ?? null;
}

async function advanceSavedPostQueue(
  ctx: MutationCtx,
  receipt: Doc<"ingestionRunHandleReceipts">,
  now: number,
  failed: boolean,
  detail: string,
): Promise<boolean> {
  const next = nextSavedPostLink(receipt);
  if (!next) return false;
  await ctx.db.patch(receipt._id, {
    status: "processing_pending",
    scrapedPostId: next.scrapedPostId,
    scrapedPostSourceRevision: next.sourceRevision,
    processingPostIndex: receipt.processingPostIndex! + 1,
    processingFailedPostCount: (receipt.processingFailedPostCount ?? 0) + (failed ? 1 : 0),
    ...(failed && receipt.scrapedPostId ? { failedSavedPosts: [
      ...(receipt.failedSavedPosts ?? []), { scrapedPostId: receipt.scrapedPostId, reason: detail.slice(0, 256) },
    ] } : {}),
    processingAttemptCount: 0,
    leaseOwner: undefined,
    leaseExpiresAt: undefined,
    retryNotBeforeAt: now,
    outcomeDetail: detail.slice(0, 256),
    updatedAt: now,
  });
  return true;
}

type RunMode = "canary" | "catch_up" | "daily";
const CANARY_DEPLOYMENT_IDENTITY =
  "event-zeka-canary-protocol-v4-9be74ac5d7a04bd079c36d59b491cc8f";

function normalizeHandle(value: string): string {
  return value.trim().replace(/^@+/, "").toLowerCase();
}

function uniqueNormalizedHandles(handles: string[]): string[] {
  const unique = new Set<string>();
  for (const raw of handles) {
    const handle = normalizeHandle(raw);
    if (!/^[a-z0-9._]{1,128}$/.test(handle)) {
      throw new Error(`Invalid Instagram handle: ${raw}`);
    }
    unique.add(handle);
  }
  return [...unique].sort((a, b) => a.localeCompare(b));
}

function stableExecutionSlot(handle: string): number {
  let hash = 0;
  for (let index = 0; index < handle.length; index += 1) {
    hash = (Math.imul(hash, 31) + handle.charCodeAt(index)) | 0;
  }
  return (hash >>> 0) % MAX_CONCURRENCY;
}

function assertExecutionSlot(value: number | undefined, fallbackKey: string): number {
  if (value === undefined) return stableExecutionSlot(fallbackKey);
  if (!Number.isInteger(value) || value < 0 || value >= MAX_CONCURRENCY) {
    throw new Error(`Worker slot must be an integer from 0 to ${MAX_CONCURRENCY - 1}.`);
  }
  return value;
}

function controlsFor(mode: RunMode) {
  if (mode === "canary") {
    return {
      resultsLimit: CANARY_SOURCE_RESULTS_LIMIT,
      daysBack: 1,
      skipPinnedPosts: false,
      pinnedPostPolicy: "include_recent" as const,
      concurrency: MAX_CONCURRENCY,
      costPerProfileMicros: COST_PER_PROFILE_MICROS,
      budgetMicros: 16 * COST_PER_PROFILE_MICROS,
      ignoreCheckpoint: false,
      ignoreCooldown: false,
    };
  }
  if (mode === "catch_up") {
    return {
      resultsLimit: SOURCE_RESULTS_LIMIT,
      skipPinnedPosts: true,
      pinnedPostPolicy: "exclude_all" as const,
      concurrency: MAX_CONCURRENCY,
      costPerProfileMicros: COST_PER_PROFILE_MICROS,
      budgetMicros: 1_000 * COST_PER_PROFILE_MICROS,
      ignoreCheckpoint: true,
      ignoreCooldown: true,
    };
  }
  return {
    resultsLimit: SOURCE_RESULTS_LIMIT,
    daysBack: 1,
    skipPinnedPosts: false,
    pinnedPostPolicy: "include_recent" as const,
    concurrency: MAX_CONCURRENCY,
    costPerProfileMicros: COST_PER_PROFILE_MICROS,
    budgetMicros: 1_000 * COST_PER_PROFILE_MICROS,
    ignoreCheckpoint: false,
    ignoreCooldown: false,
  };
}

function assertModeScope(mode: RunMode, handles: string[], controls: ReturnType<typeof controlsFor>) {
  if (handles.length === 0) throw new Error("A durable ingestion run needs at least one profile.");
  if (handles.length > MAX_HANDLES_PER_RUN) throw new Error("Durable ingestion run exceeds the handle safety limit.");
  if (mode === "canary" && handles.length !== 16) {
    throw new Error("Canary runs must select exactly 16 profiles.");
  }
  if (mode === "catch_up" && controls.daysBack !== undefined) {
    throw new Error("Catch-up runs must not have an age cutoff.");
  }
  if (mode === "daily" && controls.daysBack !== 1) {
    throw new Error("Daily runs must use the one-day base window.");
  }
  if (handles.length * controls.costPerProfileMicros > controls.budgetMicros) {
    throw new Error("Selected profiles exceed this run's frozen budget.");
  }
}

const terminalStatuses = ["fetched", "no_post", "deferred", "failed"] as const;
const receiptStatuses = [
  "queued",
  "running",
  "processing_pending",
  "processing",
  ...terminalStatuses,
] as const;

type ReadDb = Pick<QueryCtx, "db">;
type WriteDb = Pick<MutationCtx, "db">;
type TerminalStatus = (typeof terminalStatuses)[number];

function progressForRun(ctx: ReadDb, runId: IngestionRun["_id"]) {
  return ctx.db.query("ingestionRunProgress")
    .withIndex("by_runId", (q) => q.eq("runId", runId)).unique();
}

async function countLegacyReceipts(ctx: ReadDb, run: IngestionRun) {
  let terminalReceiptCount = 0;
  let failedReceiptCount = 0;
  for (const status of terminalStatuses) {
    const rows = await ctx.db.query("ingestionRunHandleReceipts")
      .withIndex("by_run_status", (q) => q.eq("runId", run._id).eq("status", status))
      .take(run.selectedHandleCount + 1);
    terminalReceiptCount += rows.length;
    if (status === "failed") failedReceiptCount = rows.length;
  }
  return { terminalReceiptCount, failedReceiptCount };
}

async function terminalCountsForRun(ctx: ReadDb, run: IngestionRun) {
  const progress = await progressForRun(ctx, run._id);
  if (!progress) return countLegacyReceipts(ctx, run);
  return {
    terminalReceiptCount: progress.terminalReceiptCount,
    failedReceiptCount: progress.failedReceiptCount,
  };
}

async function applyTerminalDelta(ctx: WriteDb, run: IngestionRun, status: TerminalStatus, delta: 1 | -1) {
  const progress = await progressForRun(ctx, run._id);
  if (!progress) return countLegacyReceipts(ctx, run);
  const terminalReceiptCount = progress.terminalReceiptCount + delta;
  const failedReceiptCount = progress.failedReceiptCount + (status === "failed" ? delta : 0);
  if (
    terminalReceiptCount > run.selectedHandleCount ||
    failedReceiptCount < 0 ||
    failedReceiptCount > terminalReceiptCount
  ) {
    throw new Error("Receipt progress is inconsistent with the frozen run.");
  }
  const counts = { terminalReceiptCount, failedReceiptCount };
  await ctx.db.patch(progress._id, counts);
  return counts;
}

// Reconcile only the original, immutable acquisition. A failed receipt already
// counts as terminal, so this never increments coverage or charges another run.
export const reconcileDailyEvidence = internalMutation({
  args: {
    runId: v.id("ingestionRuns"), apply: v.boolean(),
    evidence: v.array(v.object({
      receiptId: v.id("ingestionRunHandleReceipts"), handle: v.string(), basic: apifyPhaseReceipt,
      log: v.optional(v.string()),
      row: v.optional(v.object({
        error: v.literal("no_items"), errorDescription: v.string(), url: v.optional(v.string()),
        inputUrl: v.optional(v.string()), requestErrorMessages: v.array(v.string()),
      })),
      recovered: v.optional(v.array(savedPostLinkValidator)),
    })),
  },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    const progress = await progressForRun(ctx, args.runId);
    if (!run || run.mode !== "daily" || !progress || args.evidence.length > 8 ||
        new Set(args.evidence.map(p => p.receiptId)).size !== args.evidence.length) {
      throw new Error("Invalid daily evidence batch.");
    }
    const results: string[] = [];
    const updatedAt = Date.now();
    let resolved = 0;
    for (const proof of args.evidence) {
      const receipt = await ctx.db.get(proof.receiptId);
      const acquisition = receipt?.apifyAcquisition;
      if (!receipt || receipt.runId !== run._id || receipt.status !== "failed" || receipt.leaseOwner ||
          receipt.handle !== proof.handle || !acquisition?.basic || acquisition.details ||
          acquisition.basic.runId !== proof.basic.runId || acquisition.basic.datasetId !== proof.basic.datasetId) {
        results.push("unchanged");
        continue;
      }
      if (proof.recovered) {
        const issues = receipt.acquisitionIssues ?? [];
        const existing = receipt.savedPostLinks ?? [];
        const links = [...existing, ...proof.recovered];
        if (receipt.outcomeDetail !== "details_unavailable" || receipt.providerResultStatus !== "persisted" ||
            receipt.processingFailedPostCount || receipt.failedSavedPosts?.length || !issues.length ||
            existing.length !== receipt.persistedPostCount || links.length > SOURCE_RESULTS_LIMIT ||
            new Set(links.map(link => link.postId)).size !== links.length ||
            issues.length !== proof.recovered.length || !issues.every(issue =>
              issue.reason === "details_unavailable" && proof.recovered!.some(link => link.postId === issue.postId))) {
          results.push("unverified");
          continue;
        }
        const posts = await Promise.all(links.map(link => ctx.db.get(link.scrapedPostId)));
        if (!posts.every((post, i) => isTerminalScrapedPost(post) && post.processingOutcome !== "terminal_permanent_failure" &&
            post.handle === receipt.handle && post.postId === links[i].postId &&
            getScrapedPostSourceRevision(post) === links[i].sourceRevision &&
            matchesSavedPostUrl(links[i].instagramPostUrl, post.instagramPostUrl))) {
          results.push("incomplete");
          continue;
        }
        const last = links[links.length - 1];
        if (args.apply) await ctx.db.patch(receipt._id, {
          status: "fetched", savedPostLinks: links, persistedPostCount: links.length, processingPostIndex: links.length - 1,
          scrapedPostId: last.scrapedPostId, scrapedPostSourceRevision: last.sourceRevision,
          acquisitionIssues: undefined, outcomeDetail: "verified_recovered_details", updatedAt,
        });
        resolved++;
        results.push("fetched");
        continue;
      }
      const row = proof.row;
      const url = "https://www.instagram.com/" + proof.handle + "/";
      const exact = row?.url === url && row.inputUrl === url;
      if (!row || !proof.log || receipt.providerResultStatus || receipt.savedPostLinks?.length || receipt.scrapedPostId ||
          receipt.persistedPostCount || receipt.acquisitionIssues?.length !== 1 ||
          receipt.acquisitionIssues[0].reason !== "provider_error_row" ||
          !["provider_no_items_unverified", "provider_retry_unverified"].includes(receipt.outcomeDetail ?? "") ||
          row.errorDescription !== "Empty or private data for provided input") {
        results.push("unchanged");
      } else if ((exact || (!row.inputUrl && !row.url)) && restrictedProfileLog(proof.log, proof.handle)) {
        if (args.apply) await ctx.db.patch(receipt._id, { outcomeDetail: "profile_restricted", updatedAt });
        results.push("restricted");
      } else if (exact && confirmedEmptyProfileLog(proof.log, proof.handle, row.requestErrorMessages)) {
        if (args.apply) await ctx.db.patch(receipt._id, {
          status: "no_post", providerResultStatus: "no_post", persistedPostCount: 0,
          acquisitionIssues: undefined, outcomeDetail: "verified_no_public_posts_in_window", updatedAt,
        });
        resolved++;
        results.push("no_post");
      } else results.push("unverified");
    }
    const failedReceiptCount = progress.failedReceiptCount - resolved;
    if (failedReceiptCount < 0) throw new Error("Inconsistent daily failure count.");
    if (args.apply && resolved) {
      await ctx.db.patch(progress._id, { failedReceiptCount });
      if (run.status === "completed") await ctx.db.patch(run._id, { failedReceiptCount, updatedAt });
    }
    return results;
  },
});

export const initializeRunProgress = internalMutation({
  args: { runId: v.id("ingestionRuns") },
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get(runId);
    if (!run) throw new Error("Durable ingestion run not found.");
    if (!(await progressForRun(ctx, runId))) {
      const counts = await countLegacyReceipts(ctx, run);
      if (counts.terminalReceiptCount > run.selectedHandleCount) {
        throw new Error("Terminal receipts exceed the frozen run size.");
      }
      await ctx.db.insert("ingestionRunProgress", { runId, ...counts });
    }
    return null;
  },
});

async function finishRunIfTerminal(ctx: WriteDb, run: IngestionRun, status: TerminalStatus, now: number) {
  const counts = await applyTerminalDelta(ctx, run, status, 1);
  if (counts.terminalReceiptCount !== run.selectedHandleCount) return { complete: false, ...counts };
  await ctx.db.patch(run._id, {
    status: "completed",
    terminalReceiptCount: counts.terminalReceiptCount,
    failedReceiptCount: counts.failedReceiptCount,
    inFlightCount: 0,
    finishedAt: now,
    updatedAt: now,
  });
  return { complete: true, ...counts };
}

async function settleReceiptAfterProviderBoundary(
  ctx: MutationCtx,
  run: IngestionRun,
  receipt: RunReceipt,
  now: number,
): Promise<boolean> {
  if (receipt.providerResultStatus === "persisted") {
    await ctx.db.patch(receipt._id, {
      status: "processing_pending",
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      retryNotBeforeAt: now,
      outcomeDetail: receipt.scrapedPostId
        ? "saved_post_processing_recovered"
        : "saved_post_identity_recovery_required",
      updatedAt: now,
    });
    return true;
  }
  if (receipt.providerResultStatus === "no_post") {
    await ctx.db.patch(receipt._id, {
      status: "no_post",
      terminalAt: now,
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      retryNotBeforeAt: undefined,
      outcomeDetail: "persisted_provider_no_post",
      updatedAt: now,
    });
    await markReceiptChunkTerminal(ctx, receipt, now);
    await finishRunIfTerminal(ctx, run, "no_post", now);
    return true;
  }
  if (receipt.apifyAcquisition) return false;
  if ((receipt.providerAttemptCount ?? 0) > 0) {
    await ctx.db.patch(receipt._id, {
      status: "deferred",
      terminalAt: now,
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      retryNotBeforeAt: undefined,
      outcomeDetail: apifyFailureDetail(receipt) ?? "provider_attempt_persistence_unconfirmed",
      updatedAt: now,
    });
    await markReceiptChunkTerminal(ctx, receipt, now);
    await finishRunIfTerminal(ctx, run, "deferred", now);
    return true;
  }
  return false;
}

async function revokeReceiptScrapedPostProcessingLease(
  ctx: MutationCtx,
  receipt: RunReceipt,
  now: number,
  outcome: string,
) {
  if (!receipt.scrapedPostId || !receipt.leaseOwner) return;
  const post = await ctx.db.get(receipt.scrapedPostId);
  if (
    !post ||
    post.handle !== receipt.handle ||
    post.processingStatus !== "processing" ||
    post.processingLeaseOwner !== receipt.leaseOwner ||
    !receiptRevisionMatchesPost(receipt, post)
  ) {
    return;
  }
  await ctx.db.patch(post._id, {
    processingStatus: "retryable_failure",
    blocksPaidFetch: false,
    processingOutcome: outcome.slice(0, 160),
    processingError: "Durable receipt ownership ended before saved-post processing completed.",
    processingLeaseOwner: undefined,
    processingLeaseExpiresAt: undefined,
    processingRetryAt: now,
    lastProcessedAt: now,
    updatedAt: now,
  });
}

async function markReceiptChunkTerminal(
  ctx: MutationCtx,
  receipt: RunReceipt,
  now: number,
) {
  const chunk = await ctx.db.get(receipt.chunkId);
  if (!chunk || chunk.runId !== receipt.runId) {
    throw new Error("Processing receipt chunk is missing or foreign.");
  }
  const nextTerminalReceiptCount = Math.min(
    chunk.handleCount,
    chunk.terminalReceiptCount + 1,
  );
  await ctx.db.patch(chunk._id, {
    terminalReceiptCount: nextTerminalReceiptCount,
    status:
      nextTerminalReceiptCount === chunk.handleCount
        ? "completed"
        : "running",
    updatedAt: now,
  });
}

async function fenceExpiredProcessingForAbort(ctx: MutationCtx, run: IngestionRun, now: number) {
  const [activeFetch, processing] = await Promise.all([
    ctx.db
      .query("ingestionRunHandleReceipts")
      .withIndex("by_run_status", (q) =>
        q.eq("runId", run._id).eq("status", "running"),
      )
      .take(1),
    ctx.db
      .query("ingestionRunHandleReceipts")
      .withIndex("by_run_status", (q) =>
        q.eq("runId", run._id).eq("status", "processing"),
      )
      .first(),
  ]);
  if (activeFetch.length > 0 || (processing?.leaseExpiresAt ?? 0) > now) {
    throw new Error("Cannot abort a durable run with an active receipt lease.");
  }
  if (processing) {
    await revokeReceiptScrapedPostProcessingLease(
      ctx,
      processing,
      now,
      "durable_run_aborted",
    );
    await ctx.db.patch(processing._id, {
      status: "processing_pending",
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      retryNotBeforeAt: undefined,
      outcomeDetail: "processing_lease_fenced_by_run_abort",
      updatedAt: now,
    });
  }
}

const activeRunStatuses = ["building", "queued", "running"] as const;

async function getActiveRuns(ctx: MutationCtx): Promise<Array<Doc<"ingestionRuns">>> {
  return (await Promise.all(
    activeRunStatuses.map((status) =>
      ctx.db
        .query("ingestionRuns")
        .withIndex("by_status_createdAt", (q) => q.eq("status", status))
        .order("desc")
        .take(2),
    ),
  )).flat();
}

async function getDailyRunForDay(
  ctx: MutationCtx,
  dayKey: string,
): Promise<Doc<"ingestionRuns"> | null> {
  const runs = await ctx.db
    .query("ingestionRuns")
    .withIndex("by_mode_dailyDayKey", (q) =>
      q.eq("mode", "daily").eq("dailyDayKey", dayKey),
    )
    .take(2);
  if (runs.length > 1) {
    throw new Error(`More than one daily ingestion run exists for ${dayKey}.`);
  }
  if (runs[0]) return runs[0];

  const recentLegacyRuns = await ctx.db
    .query("ingestionRuns")
    .withIndex("by_mode_createdAt", (q) => q.eq("mode", "daily"))
    .order("desc")
    .take(8);
  const legacyRun = recentLegacyRuns.find(
    (run) => run.dailyDayKey === undefined && getBelgradeDayKey(run.createdAt) === dayKey,
  );
  if (!legacyRun) return null;
  const now = Date.now();
  await ctx.db.patch(legacyRun._id, { dailyDayKey: dayKey, updatedAt: now });
  return { ...legacyRun, dailyDayKey: dayKey, updatedAt: now };
}

async function insertDurableRun(
  ctx: MutationCtx,
  options: {
    mode: RunMode;
    sourceSnapshotKey: string;
    handles: string[];
    controls: ReturnType<typeof controlsFor>;
    createdBy: string;
    dailyDayKey?: string;
  },
) {
  const now = Date.now();
  // One indexed lookup per batch. The earliest possible previous fetch is
  // safer than a per-worker rolling cutoff when today's queue runs late.
  const previous = options.mode === "daily"
    ? await ctx.db.query("ingestionRuns")
        .withIndex("by_mode_createdAt", q => q.eq("mode", "daily")).order("desc").first()
    : null;
  const runId = await ctx.db.insert("ingestionRuns", {
    mode: options.mode,
    status: "building",
    sourceSnapshotKey: options.sourceSnapshotKey,
    ...(options.dailyDayKey ? { dailyDayKey: options.dailyDayKey } : {}),
    ...(options.mode === "daily" ? {
      dailyWindowStart: Math.max(now - 2 * DAY_MS, Math.min(now - DAY_MS, previous?.dispatchReadyAt ?? now)),
    } : {}),
    selectedHandles: options.handles,
    queueBuildCursor: 0,
    selectedHandleCount: options.handles.length,
    terminalReceiptCount: 0,
    failedReceiptCount: 0,
    inFlightCount: 0,
    reservedMicros: 0,
    chargedMicros: 0,
    controls: options.controls,
    createdBy: options.createdBy,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.insert("ingestionRunProgress", { runId, terminalReceiptCount: 0, failedReceiptCount: 0 });
  return runId;
}

function dailyAdmission(
  run: Doc<"ingestionRuns">,
  currentDayKey: string,
  currentDayQueued: boolean,
) {
  const executeRequired =
    run.status === "building" || run.status === "queued" || run.status === "running";
  return {
    runId: run._id,
    runMode: run.mode,
    runStatus: run.status,
    currentDayKey,
    runDayKey: run.dailyDayKey ?? null,
    currentDayQueued,
    followUpRequired: !currentDayQueued,
    executeRequired,
    selectedHandleCount: run.selectedHandleCount,
    builtCount: run.queueBuildCursor ?? 0,
  };
}

export const queueRun = mutation({
  args: {
    mode: modeValidator,
    sourceSnapshotKey: v.string(),
    handles: v.array(v.string()),
    resumeDaily: v.optional(v.boolean()),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.id("ingestionRuns"),
  handler: async (ctx, args) => {
    const actor = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const handles = uniqueNormalizedHandles(args.handles);
    const controls = controlsFor(args.mode);
    assertModeScope(args.mode, handles, controls);
    const sourceSnapshotKey = args.sourceSnapshotKey.trim();
    if (!sourceSnapshotKey) throw new Error("A frozen source snapshot key is required.");
    const dailyDayKey = args.mode === "daily" ? getBelgradeDayKey() : undefined;

    if (dailyDayKey) {
      const existingForDay = await getDailyRunForDay(ctx, dailyDayKey);
      if (existingForDay) return existingForDay._id;
    }

    const active = await getActiveRuns(ctx);
    if (active.length > 0) {
      const existingDaily = active.length === 1 && active[0].mode === "daily";
      const existingCanary =
        active.length === 1 &&
        active[0].mode === "canary" &&
        active[0].sourceSnapshotKey === sourceSnapshotKey &&
        active[0].selectedHandleCount === handles.length;
      const existingEquivalent =
        active.length === 1 &&
        active[0].mode === args.mode &&
        active[0].sourceSnapshotKey === sourceSnapshotKey &&
        active[0].selectedHandleCount === handles.length;
      if (args.mode === "daily" && args.resumeDaily === true && existingDaily) {
        return active[0]._id;
      }
      if (args.mode === "canary" && existingCanary) {
        return active[0]._id;
      }
      if (existingEquivalent) return active[0]._id;
      throw new Error("Another durable ingestion run is already active.");
    }

    return insertDurableRun(ctx, {
      mode: args.mode,
      sourceSnapshotKey,
      handles,
      controls,
      createdBy: actor.actor,
      dailyDayKey,
    });
  },
});

export const queueDailyRun = mutation({
  args: {
    sourceSnapshotKey: v.string(),
    handles: v.array(v.string()),
    serviceSecret: v.optional(v.string()),
  },
  returns: dailyRunAdmissionValidator,
  handler: async (ctx, args) => {
    const actor = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const currentDayKey = getBelgradeDayKey();
    let dailySnapshot = await ctx.db
      .query("ingestionDailySnapshots")
      .withIndex("by_dayKey", (q) => q.eq("dayKey", currentDayKey))
      .unique();

    if (!dailySnapshot) {
      const handles = uniqueNormalizedHandles(args.handles);
      const controls = controlsFor("daily");
      assertModeScope("daily", handles, controls);
      const sourceSnapshotKey = args.sourceSnapshotKey.trim();
      if (!sourceSnapshotKey) throw new Error("A frozen source snapshot key is required.");
      const now = Date.now();
      const snapshotId = await ctx.db.insert("ingestionDailySnapshots", {
        dayKey: currentDayKey,
        sourceSnapshotKey,
        selectedHandles: handles,
        selectedHandleCount: handles.length,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      });
      dailySnapshot = await ctx.db.get(snapshotId);
      if (!dailySnapshot) throw new Error("Daily source snapshot was not persisted.");
    }

    const [existingForCurrentDay, active] = await Promise.all([
      getDailyRunForDay(ctx, currentDayKey),
      getActiveRuns(ctx),
    ]);
    if (active.length > 1) {
      throw new Error("More than one durable ingestion run is active.");
    }

    if (existingForCurrentDay) {
      if (
        dailySnapshot.status === "assigned" &&
        dailySnapshot.runId !== undefined &&
        dailySnapshot.runId !== existingForCurrentDay._id
      ) {
        throw new Error("Daily source snapshot is assigned to a different run.");
      }
      if (dailySnapshot.status !== "assigned" || dailySnapshot.runId === undefined) {
        const now = Date.now();
        await ctx.db.patch(dailySnapshot._id, {
          status: "assigned",
          runId: existingForCurrentDay._id,
          updatedAt: now,
        });
      }
      return dailyAdmission(existingForCurrentDay, currentDayKey, true);
    }

    if (dailySnapshot.status === "assigned" || dailySnapshot.runId !== undefined) {
      throw new Error("Daily source snapshot references a missing day-owned run.");
    }

    if (active.length === 1) {
      return dailyAdmission(active[0], currentDayKey, false);
    }

    const pendingSnapshot = await ctx.db
      .query("ingestionDailySnapshots")
      .withIndex("by_status_dayKey", (q) => q.eq("status", "pending"))
      .order("asc")
      .first();
    if (!pendingSnapshot) {
      throw new Error("No pending daily source snapshot is available for admission.");
    }
    if (pendingSnapshot.selectedHandleCount !== pendingSnapshot.selectedHandles.length) {
      throw new Error("Pending daily source snapshot has inconsistent handle accounting.");
    }

    const existingForPendingDay = await getDailyRunForDay(ctx, pendingSnapshot.dayKey);
    let run = existingForPendingDay;
    if (!run) {
      const controls = controlsFor("daily");
      assertModeScope("daily", pendingSnapshot.selectedHandles, controls);
      const runId = await insertDurableRun(ctx, {
        mode: "daily",
        sourceSnapshotKey: pendingSnapshot.sourceSnapshotKey,
        handles: pendingSnapshot.selectedHandles,
        controls,
        createdBy: actor.actor,
        dailyDayKey: pendingSnapshot.dayKey,
      });
      run = await ctx.db.get(runId);
      if (!run) throw new Error("Daily ingestion run was not persisted.");
    }

    const now = Date.now();
    await ctx.db.patch(pendingSnapshot._id, {
      status: "assigned",
      runId: run._id,
      updatedAt: now,
    });
    return dailyAdmission(run, currentDayKey, pendingSnapshot.dayKey === currentDayKey);
  },
});

export const buildQueueBatch = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({ runId: v.id("ingestionRuns"), builtCount: v.number(), selectedHandleCount: v.number(), complete: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const run = await ctx.db.get(args.runId);
    if (!run) throw new Error("Durable ingestion run not found.");
    const handles = run.selectedHandles;
    if (!handles || handles.length !== run.selectedHandleCount) {
      throw new Error("Run has no valid frozen source snapshot.");
    }
    const cursor = Math.max(0, Math.min(handles.length, Math.trunc(run.queueBuildCursor ?? 0)));
    if (run.status !== "building") {
      return { runId: run._id, builtCount: cursor, selectedHandleCount: handles.length, complete: run.queueBuildCompletedAt !== undefined };
    }
    const end = Math.min(handles.length, cursor + QUEUE_BUILD_BATCH_SIZE);
    const now = Date.now();
    for (let ordinal = cursor; ordinal < end; ordinal += 1) {
      const handle = handles[ordinal];
      const chunkId = await ctx.db.insert("ingestionRunChunks", {
        runId: run._id,
        ordinal,
        handleCount: MAX_HANDLES_PER_CHUNK,
        terminalReceiptCount: 0,
        status: "queued",
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("ingestionRunHandleReceipts", {
          runId: run._id,
          chunkId,
          handle,
          status: "queued",
          attemptCount: 0,
          providerAttemptCount: 0,
          processingAttemptCount: 0,
          executionSlot: ordinal % MAX_CONCURRENCY,
          retryNotBeforeAt: now,
          createdAt: now,
          updatedAt: now,
      });
    }
    const complete = end === handles.length;
    await ctx.db.patch(run._id, {
      queueBuildCursor: end,
      ...(complete ? { status: "queued", queueBuildCompletedAt: now, dispatchReadyAt: now } : {}),
      updatedAt: now,
    });
    return { runId: run._id, builtCount: end, selectedHandleCount: handles.length, complete };
  },
});

export const probeRun = query({
  args: { runId: v.id("ingestionRuns"), serviceSecret: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    const counts = await terminalCountsForRun(ctx, run);
    const [fetchingReceipts, processingReceipts] = await Promise.all([
      ctx.db
        .query("ingestionRunHandleReceipts")
        .withIndex("by_run_status", (q) => q.eq("runId", run._id).eq("status", "running"))
        .take(run.controls.concurrency + 1),
      ctx.db
        .query("ingestionRunHandleReceipts")
        .withIndex("by_run_status", (q) => q.eq("runId", run._id).eq("status", "processing"))
        .take(2),
    ]);
    return {
      runId: run._id,
      mode: run.mode,
      status: run.status,
      selectedHandleCount: run.selectedHandleCount,
      terminalReceiptCount: counts.terminalReceiptCount,
      failedReceiptCount: counts.failedReceiptCount,
      inFlightCount: fetchingReceipts.length + processingReceipts.length,
      controls: run.controls,
      queueBuildCursor: run.queueBuildCursor ?? 0,
      queueReady: run.queueBuildCompletedAt !== undefined,
      dispatchReady: run.dispatchReadyAt !== undefined,
      complete: counts.terminalReceiptCount === run.selectedHandleCount,
    };
  },
});

export const dailyRunHealth = query({
  args: { serviceSecret: v.optional(v.string()) },
  returns: v.union(v.null(), v.object({
    day: v.string(),
    outcome: v.union(v.literal("in_progress"), v.literal("paused"), v.literal("failed"), v.literal("partial"), v.literal("success")),
    selected: v.number(), fetched: v.number(), noPost: v.number(), failed: v.number(), deferred: v.number(),
    privateProfiles: v.number(), missingProfiles: v.number(), renamedProfiles: v.number(),
    restrictedProfiles: v.number(), unverifiedRetries: v.number(),
    identityUnknown: v.number(), temporaryFailures: v.number(), unverified: v.number(), blocked: v.number(),
  })),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const run = await ctx.db.query("ingestionRuns")
      .withIndex("by_mode_createdAt", q => q.eq("mode", "daily")).order("desc").first();
    if (!run) return null;
    const receipts = await ctx.db.query("ingestionRunHandleReceipts")
      .withIndex("by_run_handle", q => q.eq("runId", run._id)).take(MAX_HANDLES_PER_RUN + 1);
    const counts = { fetched: 0, noPost: 0, failed: 0, deferred: 0, privateProfiles: 0,
      missingProfiles: 0, renamedProfiles: 0, restrictedProfiles: 0, unverifiedRetries: 0,
      identityUnknown: 0, temporaryFailures: 0, unverified: 0, blocked: 0 };
    for (const row of receipts) {
      if (row.status === "fetched") counts.fetched++;
      if (row.status === "no_post") counts.noPost++;
      if (row.status !== "failed" && row.status !== "deferred") continue;
      counts[row.status]++;
      switch (row.outcomeDetail) {
        case "profile_private": counts.privateProfiles++; break;
        case "profile_restricted": counts.restrictedProfiles++; break;
        case "provider_retry_unverified": counts.unverifiedRetries++; break;
        case "profile_not_found": counts.missingProfiles++; break;
        case "profile_renamed": counts.renamedProfiles++; break;
        case "profile_identity_unconfirmed": counts.identityUnknown++; break;
        case "provider_no_items_unverified": counts.unverified++; break;
        case "provider_log_unavailable":
        case "provider_temporarily_unavailable": counts.temporaryFailures++; break;
        case "apify_outage_deferred":
        case "provider_access_blocked": counts.blocked++; break;
      }
    }
    const verified = counts.fetched + counts.noPost;
    const complete = verified === run.selectedHandleCount && receipts.length === run.selectedHandleCount &&
      receipts.length <= MAX_HANDLES_PER_RUN && run.selectedHandleCount > 0 && !counts.failed && !counts.deferred;
    let outcome: "failed" | "success" | "partial" | "paused" | "in_progress" = "in_progress";
    if (run.status === "failed") outcome = "failed";
    else if (run.status === "completed") outcome = complete ? "success" : verified ? "partial" : "failed";
    else if ((run.apifyBlockedUntil ?? 0) > Date.now()) outcome = "paused";
    return { ...counts, selected: run.selectedHandleCount, day: run.dailyDayKey ?? getBelgradeDayKey(run.createdAt), outcome };
  },
});

export const getCanaryDeploymentIdentity = query({
  args: { serviceSecret: v.optional(v.string()) },
  returns: v.object({
    identity: v.literal(CANARY_DEPLOYMENT_IDENTITY),
    cleanupScope: v.literal("receipt_only"),
    servesOutcomeDetail: v.literal(true),
    analysisAttribution: v.literal("run_owner_and_source_revision"),
  }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    return {
      identity: CANARY_DEPLOYMENT_IDENTITY as typeof CANARY_DEPLOYMENT_IDENTITY,
      cleanupScope: "receipt_only" as const,
      servesOutcomeDetail: true as const,
      analysisAttribution: "run_owner_and_source_revision" as const,
    };
  },
});

export const getCanaryAccounting = query({
  args: { runId: v.id("ingestionRuns"), serviceSecret: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    if (run.mode !== "canary" || run.selectedHandleCount !== 16) {
      throw new Error("Detailed paid-test accounting is restricted to exact 16-profile canaries.");
    }
    const perStatus = await Promise.all(
      receiptStatuses.map((status) =>
        ctx.db
          .query("ingestionRunHandleReceipts")
          .withIndex("by_run_status", (q) => q.eq("runId", run._id).eq("status", status))
          .take(run.selectedHandleCount + 1),
      ),
    );
    const receipts = perStatus.flat();
    if (receipts.length > run.selectedHandleCount) {
      throw new Error("Canary receipt accounting exceeded the frozen selection.");
    }
    const linkedPosts = await Promise.all(
      receipts.map((receipt) =>
        receipt.scrapedPostId ? ctx.db.get(receipt.scrapedPostId) : Promise.resolve(null),
      ),
    );
    const statusCounts = Object.fromEntries(
      receiptStatuses.map((status, index) => [status, perStatus[index].length]),
    );
    let attributedInputTokens = 0;
    let attributedOutputTokens = 0;
    let attributedReasoningTokens = 0;
    let attributedTotalTokens = 0;
    let openAiAttemptsStartedDuringRun = 0;
    let openAiAnalysesCompletedDuringRun = 0;
    const analysisOwnerPrefix = `vps:${run._id}:`;
    const rows = receipts.map((receipt, index) => {
      const post = linkedPosts[index];
      const attemptOwner = post?.analysisAttemptOwner;
      const ownerSuffix = typeof attemptOwner === "string" && attemptOwner.startsWith(analysisOwnerPrefix)
        ? attemptOwner.slice(analysisOwnerPrefix.length)
        : "";
      const ownerMatchesRun =
        /^[0-5]:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          ownerSuffix,
        );
      const receiptRevision = receipt.scrapedPostSourceRevision;
      const attemptStartedAt = post?.analysisAttemptStartedAt;
      const analysisCompletedAt = post?.analysisCompletedAt;
      const attemptStartedDuringRun =
        ownerMatchesRun &&
        typeof receiptRevision === "number" &&
        post?.analysisAttemptRevision === receiptRevision &&
        typeof attemptStartedAt === "number" &&
        attemptStartedAt >= run.createdAt;
      const analysisCompletedDuringRun =
        attemptStartedDuringRun &&
        post?.analysisRevision === receiptRevision &&
        typeof post.analysisResultJson === "string" &&
        post.analysisResultJson.length > 0 &&
        typeof analysisCompletedAt === "number" &&
        typeof attemptStartedAt === "number" &&
        analysisCompletedAt >= attemptStartedAt;
      if (attemptStartedDuringRun) openAiAttemptsStartedDuringRun += post.analysisTerraReview ? 2 : 1;
      if (analysisCompletedDuringRun) {
        openAiAnalysesCompletedDuringRun += 1;
        const review = post.analysisTerraReview;
        if (review?.acceptedAt) {
          openAiAnalysesCompletedDuringRun += 1;
          attributedInputTokens += review.lunaInputTokens ?? 0;
          attributedOutputTokens += review.lunaOutputTokens ?? 0;
          attributedReasoningTokens += review.lunaReasoningTokens ?? 0;
          attributedTotalTokens += review.lunaTotalTokens ?? 0;
        }
        attributedInputTokens += post.analysisInputTokens ?? 0;
        attributedOutputTokens += post.analysisOutputTokens ?? 0;
        attributedReasoningTokens += post.analysisReasoningTokens ?? 0;
        attributedTotalTokens += post.analysisTotalTokens ?? 0;
      }
      return {
        receiptId: receipt._id,
        handle: receipt.handle,
        status: receipt.status,
        providerAttemptCount: receipt.providerAttemptCount ?? 0,
        providerResultStatus: receipt.providerResultStatus ?? null,
        chargedMicros: receipt.chargedMicros ?? 0,
        outcomeDetail: receipt.outcomeDetail ?? null,
        acquisitionIssues: receipt.acquisitionIssues ?? [],
        failedSavedPosts: receipt.failedSavedPosts ?? [],
        scrapedPostId: receipt.scrapedPostId ?? null,
        scrapedPostSourceRevision: receipt.scrapedPostSourceRevision ?? null,
        processingOutcome: post?.processingOutcome ?? null,
        analysisAttemptOwner: post?.analysisAttemptOwner ?? null,
        analysisAttemptRevision: post?.analysisAttemptRevision ?? null,
        analysisRevision: post?.analysisRevision ?? null,
        analysisModel: post?.analysisModel ?? null,
        analysisAttemptStartedAt: post?.analysisAttemptStartedAt ?? null,
        analysisCompletedAt: post?.analysisCompletedAt ?? null,
        analysisInputTokens: post?.analysisInputTokens ?? null,
        analysisOutputTokens: post?.analysisOutputTokens ?? null,
        analysisReasoningTokens: post?.analysisReasoningTokens ?? null,
        analysisTotalTokens: post?.analysisTotalTokens ?? null,
        attemptStartedDuringRun,
        analysisCompletedDuringRun,
      };
    });
    const providerAttemptCountTotal = receipts.reduce(
      (total, receipt) => total + (receipt.providerAttemptCount ?? 0),
      0,
    );
    return {
      runId: run._id,
      status: run.status,
      selectedHandleCount: run.selectedHandleCount,
      receiptCount: receipts.length,
      statusCounts,
      providerAttemptCountTotal,
      providerAttemptCountMax: receipts.reduce(
        (max, receipt) => Math.max(max, receipt.providerAttemptCount ?? 0),
        0,
      ),
      chargedMicrosTotal: receipts.reduce(
        (total, receipt) => total + (receipt.chargedMicros ?? 0),
        0,
      ),
      openAiAttemptsStartedDuringRun,
      openAiAnalysesCompletedDuringRun,
      attributedInputTokens,
      attributedOutputTokens,
      attributedReasoningTokens,
      attributedTotalTokens,
      rows,
    };
  },
});

export const abortInactiveRun = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    reason: v.string(),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({
    status: v.literal("failed"),
    terminalReceiptCount: v.number(),
    failedReceiptCount: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const run = await ctx.db.get(args.runId);
    if (!run) throw new Error("Durable ingestion run not found.");
    if (run.status !== "queued" && run.status !== "running") {
      throw new Error("Only an inactive queued or running durable run can be aborted.");
    }
    const now = Date.now();
    await fenceExpiredProcessingForAbort(ctx, run, now);
    const counts = await terminalCountsForRun(ctx, run);
    await ctx.db.patch(run._id, {
      status: "failed",
      terminalReceiptCount: counts.terminalReceiptCount,
      failedReceiptCount: counts.failedReceiptCount,
      inFlightCount: 0,
      error: args.reason.slice(0, 256),
      finishedAt: now,
      updatedAt: now,
    });
    return { status: "failed" as const, ...counts };
  },
});

export const abortOnlyInactiveCatchUpRun = mutation({
  args: {
    reason: v.string(),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({
    runId: v.id("ingestionRuns"),
    status: v.literal("failed"),
    selectedHandleCount: v.number(),
    terminalReceiptCount: v.number(),
    failedReceiptCount: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const active = (await Promise.all(
      (["queued", "running"] as const).map((status) =>
        ctx.db
          .query("ingestionRuns")
          .withIndex("by_status_createdAt", (q) => q.eq("status", status))
          .order("desc")
          .take(3),
      ),
    )).flat();
    const catchUps = active.filter((run) => run.mode === "catch_up");
    if (catchUps.length !== 1) {
      throw new Error("Expected exactly one active catch-up run to isolate.");
    }
    const run = catchUps[0];
    const now = Date.now();
    await fenceExpiredProcessingForAbort(ctx, run, now);
    const counts = await terminalCountsForRun(ctx, run);
    await ctx.db.patch(run._id, {
      status: "failed",
      terminalReceiptCount: counts.terminalReceiptCount,
      failedReceiptCount: counts.failedReceiptCount,
      inFlightCount: 0,
      error: args.reason.slice(0, 256),
      finishedAt: now,
      updatedAt: now,
    });
    return {
      runId: run._id,
      status: "failed" as const,
      selectedHandleCount: run.selectedHandleCount,
      ...counts,
    };
  },
});

export const prepareReceiptSlotsBatch = mutation({
  args: { runId: v.id("ingestionRuns"), serviceSecret: v.optional(v.string()) },
  returns: v.object({ assignedCount: v.number(), complete: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const run = await ctx.db.get(args.runId);
    if (!run) throw new Error("Durable ingestion run not found.");
    if (run.dispatchReadyAt !== undefined) return { assignedCount: run.selectedHandleCount, complete: true };
    const rows = (await Promise.all(
      (["queued", "running", "processing_pending", "processing", "fetched", "no_post", "deferred", "failed"] as const).map((status) =>
        ctx.db.query("ingestionRunHandleReceipts")
          .withIndex("by_run_status", (q) => q.eq("runId", run._id).eq("status", status))
          .take(run.selectedHandleCount + 1),
      ),
    )).flat();
    const missing = rows.filter((receipt) => receipt.executionSlot === undefined);
    const now = Date.now();
    for (const receipt of missing.slice(0, QUEUE_BUILD_BATCH_SIZE)) {
      await ctx.db.patch(receipt._id, { executionSlot: stableExecutionSlot(receipt.handle), updatedAt: now });
    }
    if (missing.length <= QUEUE_BUILD_BATCH_SIZE) {
      await ctx.db.patch(run._id, { dispatchReadyAt: now, updatedAt: now });
      return { assignedCount: rows.length, complete: true };
    }
    return { assignedCount: rows.length - missing.length + QUEUE_BUILD_BATCH_SIZE, complete: false };
  },
});

export const executeNext = mutation({
  args: { runId: v.id("ingestionRuns"), workerId: v.string(), workerSlot: v.optional(v.number()), serviceSecret: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const run = await ctx.db.get(args.runId);
    if (!run || run.status === "building" || run.status === "completed" || run.status === "failed" || run.queueBuildCompletedAt === undefined || run.dispatchReadyAt === undefined) return null;
    const workerSlot = assertExecutionSlot(args.workerSlot, args.workerId);
    const now = Date.now();
    const expired = await ctx.db
      .query("ingestionRunHandleReceipts")
      .withIndex("by_run_status_executionSlot_leaseExpiresAt", (q) =>
        q.eq("runId", args.runId).eq("status", "running").eq("executionSlot", workerSlot).lte("leaseExpiresAt", now),
      )
      .order("asc")
      .first();
    if (expired) {
      if (await settleReceiptAfterProviderBoundary(ctx, run, expired, now)) {
        return null;
      }
      if (expired.attemptCount >= MAX_ATTEMPTS) {
        await ctx.db.patch(expired._id, { status: "failed", terminalAt: now, leaseOwner: undefined, leaseExpiresAt: undefined, outcomeDetail: "lease_expired_retry_limit", updatedAt: now });
        await markReceiptChunkTerminal(ctx, expired, now);
        await finishRunIfTerminal(ctx, run, "failed", now);
      } else {
        await ctx.db.patch(expired._id, { status: "queued", leaseOwner: undefined, leaseExpiresAt: undefined, outcomeDetail: "lease_expired_requeued", updatedAt: now });
      }
      return null;
    }
    const lane = await ctx.db
      .query("ingestionRunHandleReceipts")
      .withIndex("by_run_status_executionSlot", (q) =>
        q.eq("runId", args.runId).eq("status", "queued").eq("executionSlot", workerSlot),
      )
      .take(MAX_HANDLES_PER_RUN);
    const legacyProviderBoundary = lane.find(
      (candidate) =>
        candidate.providerResultStatus !== undefined ||
        ((candidate.providerAttemptCount ?? 0) > 0 && !candidate.apifyAcquisition),
    );
    if (
      legacyProviderBoundary &&
      (await settleReceiptAfterProviderBoundary(ctx, run, legacyProviderBoundary, now))
    ) {
      return null;
    }
    const activeInLane = await ctx.db
      .query("ingestionRunHandleReceipts")
      .withIndex("by_run_status_executionSlot", (q) =>
        q.eq("runId", args.runId).eq("status", "running").eq("executionSlot", workerSlot),
      )
      .first();
    if (activeInLane) return null;
    if ((run.apifyBlockedUntil ?? 0) > now && !lane.some(
      item => item.apifyAcquisition && (item.retryNotBeforeAt ?? 0) <= now,
    )) return null;
    let receipt = await ctx.db
      .query("ingestionRunHandleReceipts")
      .withIndex("by_run_status_executionSlot_retryNotBeforeAt", (q) =>
        q.eq("runId", args.runId).eq("status", "queued").eq("executionSlot", workerSlot).lte("retryNotBeforeAt", now),
      )
      .order("asc")
      .first();
    if (!receipt) receipt = lane.find((candidate) => candidate.retryNotBeforeAt === undefined) ?? null;
    if (!receipt) {
      receipt = await ctx.db
        .query("ingestionRunHandleReceipts")
        .withIndex("by_run_status_executionSlot_leaseExpiresAt", (q) =>
          q.eq("runId", args.runId).eq("status", "running").eq("executionSlot", workerSlot).lte("leaseExpiresAt", now),
        )
        .order("asc")
        .first();
    }
    if (!receipt) return null;
    if ((run.apifyBlockedUntil ?? 0) > now && !receipt.apifyAcquisition) {
      receipt = lane.find(item => item.apifyAcquisition && (item.retryNotBeforeAt ?? 0) <= now) ?? null;
      if (!receipt) return null;
    }
    if (await settleReceiptAfterProviderBoundary(ctx, run, receipt, now)) return null;
    if (receipt.attemptCount >= MAX_ATTEMPTS) {
      await ctx.db.patch(receipt._id, { status: "failed", terminalAt: now, leaseOwner: undefined, leaseExpiresAt: undefined, outcomeDetail: apifyFailureDetail(receipt) ?? "retry_limit", updatedAt: now });
      await markReceiptChunkTerminal(ctx, receipt, now);
      await finishRunIfTerminal(ctx, run, "failed", now);
      return null;
    }
    await ctx.db.patch(receipt._id, { status: "running", leaseOwner: args.workerId, leaseExpiresAt: now + LEASE_MS, retryNotBeforeAt: undefined, attemptCount: receipt.attemptCount + 1, updatedAt: now });
    if (receipt.reservedMicros === undefined) {
      await ctx.db.patch(receipt._id, { reservedMicros: run.controls.costPerProfileMicros, updatedAt: now });
    }
    return {
      receiptId: receipt._id,
      handle: receipt.handle,
      mode: run.mode,
      ...(run.mode === "daily" && !receipt.apifyAcquisition ? {
        dailyWindowStart: new Date(run.dailyWindowStart ?? run.dispatchReadyAt - DAY_MS).toISOString(),
      } : {}),
      controls: run.controls,
      providerAttemptCount: receipt.providerAttemptCount ?? 0,
      supportsApifyRecovery: true,
      apifyAcquisition: receipt.apifyAcquisition,
      finalApifyReadAttempt: receipt.attemptCount + 1 >= MAX_ATTEMPTS,
      providerResultStatus: receipt.providerResultStatus,
    };
  },
});

export const markReceiptProviderAttemptStarted = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    receiptId: v.id("ingestionRunHandleReceipts"),
    workerId: v.string(),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({ started: v.boolean(), reason: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const [run, receipt] = await Promise.all([ctx.db.get(args.runId), ctx.db.get(args.receiptId)]);
    if (!run || !receipt || receipt.runId !== args.runId) throw new Error("Receipt does not belong to this run.");
    const now = Date.now();
    if (!ownsActiveFetchReceipt(run, receipt, args, now)) throw new Error("Receipt lease mismatch.");

    const cost = run.controls.costPerProfileMicros;
    if ((receipt.providerAttemptCount ?? 0) > 0) {
      return { started: false, reason: "provider_attempt_already_recorded" };
    }
    if ((run.apifyPauseCount ?? 0) >= MAX_APIFY_PAUSES) return { started: false, reason: "apify_outage_deferred" };
    if ((run.apifyBlockedUntil ?? 0) > now) return { started: false, reason: "apify_circuit_open" };
    await ctx.db.patch(receipt._id, {
      providerAttemptCount: (receipt.providerAttemptCount ?? 0) + 1,
      chargedMicros: (receipt.chargedMicros ?? 0) + cost,
      updatedAt: now,
    });
    return { started: true };
  },
});

// Base allowances are ring-fenced for every selected profile, including ones
// still queued. Only a leased, checkpointed daily fetch can spend the remainder.
export const reserveDetailSupplement = mutation({
  args: { runId: v.id("ingestionRuns"), receiptId: v.id("ingestionRunHandleReceipts"),
    workerId: v.string(), micros: v.number(), serviceSecret: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const [run, receipt] = await Promise.all([ctx.db.get(args.runId), ctx.db.get(args.receiptId)]);
    const now = Date.now();
    if (!run || !receipt || run.mode !== "daily" || !ownsActiveFetchReceipt(run, receipt, args, now) ||
        receipt.providerAttemptCount !== 1 || receipt.providerResultStatus || !receipt.apifyAcquisition?.basic ||
        receipt.apifyAcquisition.details || receipt.chargedMicros !== run.controls.costPerProfileMicros ||
        !Number.isSafeInteger(args.micros) || args.micros <= 0 || args.micros > 14_000 ||
        (run.apifyBlockedUntil ?? 0) > now || (run.apifyPauseCount ?? 0) >= MAX_APIFY_PAUSES) return false;
    const reservedMicros = run.reservedMicros + args.micros;
    if (reservedMicros + run.selectedHandleCount * run.controls.costPerProfileMicros > run.controls.budgetMicros) return false;
    await ctx.db.patch(run._id, { reservedMicros, updatedAt: now });
    const chargedMicros = receipt.chargedMicros + args.micros;
    await ctx.db.patch(receipt._id, { reservedMicros: chargedMicros, chargedMicros, updatedAt: now });
    return true;
  },
});

export const recordApifyAcquisitionPhase = mutation({
  args: { runId: v.id("ingestionRuns"), receiptId: v.id("ingestionRunHandleReceipts"), workerId: v.string(),
    phase: v.union(v.literal("basic"), v.literal("details")), accepted: apifyPhaseReceipt,
    onlyPostsNewerThan: v.string(), serviceSecret: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const [run, receipt] = await Promise.all([ctx.db.get(args.runId), ctx.db.get(args.receiptId)]);
    const now = Date.now();
    if (!run || !receipt || !ownsActiveFetchReceipt(run, receipt, args, now) ||
        receipt.providerAttemptCount !== 1 || receipt.providerResultStatus) {
      throw new Error("Acquisition checkpoint lease mismatch.");
    }
    const validId = /^[A-Za-z0-9_-]{1,128}$/;
    if (!validId.test(args.accepted.runId) || (args.accepted.datasetId !== undefined && !validId.test(args.accepted.datasetId)) ||
        !Number.isFinite(Date.parse(args.onlyPostsNewerThan))) throw new Error("Invalid Apify checkpoint.");
    const current = receipt.apifyAcquisition;
    const existing = current?.[args.phase];
    if (current && current.onlyPostsNewerThan !== args.onlyPostsNewerThan) throw new Error("Apify window changed.");
    if (existing) {
      if (existing.runId !== args.accepted.runId || existing.datasetId !== args.accepted.datasetId) throw new Error("Apify run identity changed.");
      return null;
    }
    if (args.phase === "details" && (!current || current.basic.runId === args.accepted.runId)) throw new Error("Missing distinct Apify basic run.");
    const apifyAcquisition = args.phase === "basic"
      ? { onlyPostsNewerThan: args.onlyPostsNewerThan, basic: args.accepted }
      : { ...current!, details: args.accepted };
    await ctx.db.patch(receipt._id, { apifyAcquisition, updatedAt: now });
    return null;
  },
});

function validateAcquisitionIssues(issues: Array<{ postId?: string }>, resultsLimit: number) {
  if (issues.length > resultsLimit + 1 || issues.some((issue) => (issue.postId?.length ?? 0) > 128)) {
    throw new Error("Invalid acquisition issues.");
  }
}

export const completeReceipt = mutation({
  args: { acquisitionIssues: v.optional(v.array(acquisitionIssue)), runId: v.id("ingestionRuns"), receiptId: v.id("ingestionRunHandleReceipts"), workerId: v.string(), outcome: outcomeValidator, detail: v.optional(v.string()), serviceSecret: v.optional(v.string()) },
  returns: receiptCompletionValidator,
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const [run, receipt] = await Promise.all([ctx.db.get(args.runId), ctx.db.get(args.receiptId)]);
    if (!run || !receipt || receipt.runId !== args.runId) throw new Error("Receipt does not belong to this run.");
    const now = Date.now();
    if (!ownsActiveFetchReceipt(run, receipt, args, now)) throw new Error("Receipt lease mismatch.");
    if (
      (receipt.providerResultStatus === "persisted" && args.outcome === "no_post") ||
      (receipt.providerResultStatus === "no_post" && args.outcome === "fetched")
    ) {
      throw new Error("Receipt outcome conflicts with the recorded provider result.");
    }
    if (args.acquisitionIssues?.length) {
      if (args.outcome !== "failed") throw new Error("Acquisition issues without persisted posts require a failed receipt.");
      validateAcquisitionIssues(args.acquisitionIssues, run.controls.resultsLimit);
      if (!apifyFailureDetail(receipt)) {
        const reason = args.detail === "provider_log_unavailable" ? "provider_temporarily_unavailable" : args.detail;
        await noteProviderFailure(ctx, run, reason, now);
      }
    }
    await ctx.db.patch(receipt._id, { ...(args.acquisitionIssues?.length ? { acquisitionIssues: args.acquisitionIssues } : {}), status: args.outcome, outcomeDetail: args.detail?.slice(0, 256), terminalAt: now, leaseOwner: undefined, leaseExpiresAt: undefined, updatedAt: now });
    await markReceiptChunkTerminal(ctx, receipt, now);
    const counts = await finishRunIfTerminal(ctx, run, args.outcome, now);
    return { complete: counts.complete, terminalReceiptCount: counts.terminalReceiptCount, selectedHandleCount: run.selectedHandleCount };
  },
});

export const markReceiptPostsPersisted = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    receiptId: v.id("ingestionRunHandleReceipts"),
    workerId: v.string(),
    postCount: v.number(),
    scrapedPostId: v.optional(v.id("scrapedPosts")),
    scrapedPostSourceRevision: v.optional(v.number()),
    postId: v.optional(v.string()),
    instagramPostUrl: v.optional(v.string()),
    savedPostLinks: v.optional(v.array(savedPostLinkValidator)),
    acquisitionIssues: v.optional(v.array(acquisitionIssue)),
    processingProtocolVersion: v.optional(v.union(v.literal(1), v.literal(2))),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({
    processingPending: v.boolean(),
    scrapedPostId: v.optional(v.id("scrapedPosts")),
  }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const [run, receipt] = await Promise.all([ctx.db.get(args.runId), ctx.db.get(args.receiptId)]);
    const now = Date.now();
    if (
      !run ||
      !receipt ||
      !ownsActiveFetchReceipt(run, receipt, args, now) ||
      (receipt.providerAttemptCount ?? 0) < 1
    ) {
      throw new Error("Receipt persistence fence mismatch.");
    }
    const postCount = args.postCount;
    if (!Number.isSafeInteger(postCount) || postCount < 0) {
      throw new Error("A durable receipt requires a nonnegative integer post count.");
    }
    if (receipt.providerResultStatus !== undefined) {
      if (receipt.providerResultStatus === "no_post" && postCount === 0) {
        return { processingPending: false };
      }
      throw new Error("Receipt provider result already recorded.");
    }
    if (args.acquisitionIssues?.length) {
      if (!postCount) throw new Error("Partial acquisition needs a saved post.");
      validateAcquisitionIssues(args.acquisitionIssues, run.controls.resultsLimit);
    }
    if (postCount > run.controls.resultsLimit) {
      throw new Error("A durable receipt exceeded its bounded provider post window.");
    }
    if (args.processingProtocolVersion !== 2 && postCount > 1) {
      throw new Error("Legacy durable receipts may persist at most one selected post.");
    }
    if (args.processingProtocolVersion === 2) {
      if (
        !args.savedPostLinks ||
        args.savedPostLinks.length !== postCount ||
        new Set(args.savedPostLinks.map((link) => link.scrapedPostId)).size !== postCount ||
        new Set(args.savedPostLinks.map((link) => link.postId)).size !== postCount
      ) {
        throw new Error("Protocol 2 requires one unique exact saved-post link per provider result.");
      }
      for (const link of args.savedPostLinks) {
        const savedPost = await ctx.db.get(link.scrapedPostId);
        if (
          !savedPost ||
          savedPost.handle !== receipt.handle ||
          savedPost.postId !== link.postId ||
          !matchesSavedPostUrl(link.instagramPostUrl, savedPost.instagramPostUrl) ||
          (savedPost.sourceRevision ?? 1) !== link.sourceRevision ||
          !Number.isSafeInteger(link.sourceRevision) ||
          link.sourceRevision < 1
        ) {
          throw new Error("Protocol 2 saved-post link is missing or changed.");
        }
      }
    }
    if (
      args.processingProtocolVersion === 1 &&
      postCount === 1 &&
      (!args.scrapedPostId ||
        args.scrapedPostSourceRevision === undefined ||
        !Number.isSafeInteger(args.scrapedPostSourceRevision) ||
        args.scrapedPostSourceRevision < 1)
    ) {
      throw new Error(
        "Processing protocol 1 requires an exact saved-post ID and positive source revision.",
      );
    }
    let scrapedPost = null;
    if (args.processingProtocolVersion === 2 && postCount > 0) {
      scrapedPost = await ctx.db.get(args.savedPostLinks![0].scrapedPostId);
    } else if (postCount === 1 && (args.scrapedPostId || args.postId || args.instagramPostUrl)) {
      const exactPost = args.scrapedPostId ? await ctx.db.get(args.scrapedPostId) : null;
      if (
        args.scrapedPostId &&
        (!exactPost ||
          exactPost.handle !== receipt.handle ||
          (args.postId && exactPost.postId !== args.postId) ||
          (args.instagramPostUrl && !matchesSavedPostUrl(args.instagramPostUrl, exactPost.instagramPostUrl)) ||
          (args.scrapedPostSourceRevision !== undefined &&
            getScrapedPostSourceRevision(exactPost) !== args.scrapedPostSourceRevision))
      ) {
        throw new Error("Persisted receipt exact post identity mismatch.");
      }
      const byPostId = !exactPost && args.postId
        ? await ctx.db
            .query("scrapedPosts")
            .withIndex("by_handle_postId", (q) =>
              q.eq("handle", receipt.handle).eq("postId", args.postId as string),
            )
            .first()
        : null;
      scrapedPost =
        exactPost ??
        byPostId ??
        (!exactPost && args.instagramPostUrl
          ? await ctx.db
              .query("scrapedPosts")
              .withIndex("by_handle_postUrl", (q) =>
                q
                  .eq("handle", receipt.handle)
                  .eq("instagramPostUrl", args.instagramPostUrl as string),
              )
              .first()
          : null);
      if (!scrapedPost) {
        throw new Error("Persisted receipt post could not be linked to durable storage.");
      }
    }
    const processingPending =
      (args.processingProtocolVersion === 1 || args.processingProtocolVersion === 2) &&
      postCount > 0 &&
      scrapedPost !== null;
    if ((run.apifyFailureStreak || run.apifyPauseCount) && !args.acquisitionIssues?.length &&
        receipt.attemptCount === 1 && (run.apifyBlockedUntil ?? 0) <= now &&
        (run.apifyPauseCount ?? 0) < MAX_APIFY_PAUSES) {
      await ctx.db.patch(run._id, {
        apifyFailureStreak: undefined, apifyBlockedUntil: undefined, apifyPauseCount: undefined, updatedAt: now,
      });
    }
    await ctx.db.patch(receipt._id, {
      providerResultStatus: postCount > 0 ? "persisted" : "no_post",
      persistedPostCount: postCount,
      ...(args.acquisitionIssues?.length ? { acquisitionIssues: args.acquisitionIssues } : {}),
      ...(args.processingProtocolVersion === 2
        ? {
            savedPostLinks: args.savedPostLinks,
            processingPostIndex: postCount > 0 ? 0 : undefined,
            processingFailedPostCount: 0,
          }
        : {}),
      ...(scrapedPost
        ? {
            scrapedPostId: scrapedPost._id,
            scrapedPostSourceRevision: scrapedPost.sourceRevision ?? 1,
          }
        : {}),
      ...(processingPending
        ? {
            status: "processing_pending" as const,
            leaseOwner: undefined,
            leaseExpiresAt: undefined,
            retryNotBeforeAt: now,
            outcomeDetail: "saved_post_processing_pending",
          }
        : {}),
      updatedAt: now,
    });
    return {
      processingPending,
      ...(scrapedPost ? { scrapedPostId: scrapedPost._id } : {}),
    };
  },
});

export const claimNextProcessingReceipt = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    workerId: v.string(),
    workerSlot: v.optional(v.number()),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.union(
    v.null(),
    v.object({
      receiptId: v.id("ingestionRunHandleReceipts"),
      handle: v.string(),
      scrapedPostId: v.id("scrapedPosts"),
      scrapedPostSourceRevision: v.number(),
      processingAttemptCount: v.number(),
      providerAttemptCount: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (
      args.workerSlot !== undefined &&
      assertExecutionSlot(args.workerSlot, args.workerId) !== 0
    ) {
      return null;
    }
    const run = await ctx.db.get(args.runId);
    if (
      !run ||
      run.status === "building" ||
      run.status === "completed" ||
      run.status === "failed" ||
      run.queueBuildCompletedAt === undefined ||
      run.dispatchReadyAt === undefined
    ) {
      return null;
    }
    const now = Date.now();

    const rejectChangedRevision = async (receipt: RunReceipt, post: SavedPost | null) => {
      if (receiptRevisionMatchesPost(receipt, post)) return false;
      if (receipt.status !== "deferred") {
        await ctx.db.patch(receipt._id, {
          status: "processing_pending",
          leaseOwner: undefined,
          leaseExpiresAt: undefined,
          retryNotBeforeAt: now + 6 * 60 * 60_000,
          outcomeDetail: "saved_post_revision_changed_recovery_required",
          updatedAt: now,
        });
      }
      return true;
    };

    const expiredCandidates = await ctx.db
      .query("ingestionRunHandleReceipts")
      .withIndex("by_run_status_leaseExpiresAt", (q) =>
        q.eq("runId", args.runId).eq("status", "processing").lte("leaseExpiresAt", now),
      )
      .order("asc")
      .take(run.selectedHandleCount + 1);
    let expired = null;
    let expiredPost = null;
    for (const candidate of expiredCandidates) {
      const candidatePost = await getLinkedReceiptScrapedPost(ctx, candidate);
      if (
        candidatePost &&
        hasDedicatedLegacyDefinitiveOutputRecoveryMarker(candidate, candidatePost)
      ) {
        continue;
      }
      expired = candidate;
      expiredPost = candidatePost;
      break;
    }
    if (expired) {
      await revokeReceiptScrapedPostProcessingLease(
        ctx,
        expired,
        now,
        "processing_receipt_lease_expired",
      );
      const post = expiredPost ?? await getLinkedReceiptScrapedPost(ctx, expired);
      if (await rejectChangedRevision(expired, post)) return null;
      if (
        !isTerminalScrapedPost(post) &&
        (expired.processingAttemptCount ?? 0) >= MAX_PROCESSING_ATTEMPTS
      ) {
        if (!(await advanceSavedPostQueue(ctx, expired, now, true, "processing_lease_expired_retry_limit"))) {
          await ctx.db.patch(expired._id, {
            status: "failed",
            processingFailedPostCount: (expired.processingFailedPostCount ?? 0) + 1,
            terminalAt: now,
            leaseOwner: undefined,
            leaseExpiresAt: undefined,
            outcomeDetail: "processing_lease_expired_retry_limit",
            updatedAt: now,
          });
          await markReceiptChunkTerminal(ctx, expired, now);
          await finishRunIfTerminal(ctx, run, "failed", now);
        }
      } else {
        await ctx.db.patch(expired._id, {
          status: "processing_pending",
          leaseOwner: undefined,
          leaseExpiresAt: undefined,
          retryNotBeforeAt: now,
          outcomeDetail: "processing_lease_expired_requeued",
          updatedAt: now,
        });
      }
      return null;
    }

    const activeCandidates = await ctx.db
      .query("ingestionRunHandleReceipts")
      .withIndex("by_run_status", (q) =>
        q.eq("runId", args.runId).eq("status", "processing"),
      )
      .take(run.selectedHandleCount + 1);
    for (const activeReceipt of activeCandidates) {
      const activePost = await getLinkedReceiptScrapedPost(ctx, activeReceipt);
      const isExpiredDedicatedRecovery =
        (activeReceipt.leaseExpiresAt ?? 0) <= now &&
        activePost &&
        hasDedicatedLegacyDefinitiveOutputRecoveryMarker(
          activeReceipt,
          activePost,
        );
      if (!isExpiredDedicatedRecovery) return null;
    }

    const pendingCandidates = await ctx.db
      .query("ingestionRunHandleReceipts")
      .withIndex("by_run_status_retryNotBeforeAt", (q) =>
        q
          .eq("runId", args.runId)
          .eq("status", "processing_pending")
          .lte("retryNotBeforeAt", now),
      )
      .order("asc")
      .take(run.selectedHandleCount + 1);
    let receipt = null;
    let scrapedPost = null;
    for (const candidate of pendingCandidates) {
      if (!candidate.scrapedPostId) continue;
      const linkedPost = await getLinkedReceiptScrapedPost(ctx, candidate);
      if (!linkedPost) {
        await ctx.db.patch(candidate._id, {
          retryNotBeforeAt: now + 6 * 60 * 60_000,
          outcomeDetail: "persisted_post_link_invalid_recovery_required",
          updatedAt: now,
        });
        return null;
      }
      if (hasDedicatedLegacyDefinitiveOutputRecoveryMarker(candidate, linkedPost)) {
        continue;
      }
      if (await rejectChangedRevision(candidate, linkedPost)) return null;
      receipt = candidate;
      scrapedPost = linkedPost;
      break;
    }

    if (!receipt) {
      const queuedCandidates = await ctx.db
        .query("ingestionRunHandleReceipts")
        .withIndex("by_run_status_providerResultStatus", (q) =>
          q
            .eq("runId", args.runId)
            .eq("status", "queued")
            .eq("providerResultStatus", "persisted"),
        )
        .take(run.selectedHandleCount + 1);
      for (const candidate of queuedCandidates) {
        if (!candidate.scrapedPostId || (candidate.retryNotBeforeAt ?? 0) > now) continue;
        const linkedPost = await getLinkedReceiptScrapedPost(ctx, candidate);
        if (!linkedPost) continue;
        if (hasDedicatedLegacyDefinitiveOutputRecoveryMarker(candidate, linkedPost)) {
          continue;
        }
        if (await rejectChangedRevision(candidate, linkedPost)) return null;
        receipt = candidate;
        scrapedPost = linkedPost;
        break;
      }
    }
    if (!receipt) {
      const deferredCandidates = await ctx.db
        .query("ingestionRunHandleReceipts")
        .withIndex("by_run_status", (q) =>
          q.eq("runId", args.runId).eq("status", "deferred"),
        )
        .take(run.selectedHandleCount + 1);
      for (const candidate of deferredCandidates) {
        if (
          !candidate.scrapedPostId ||
          (candidate.providerAttemptCount ?? 0) < 1 ||
          !/saved post processing is (busy|deferred)|openai provider execution lease (is busy|could not be acquired)/i.test(
            candidate.outcomeDetail ?? "",
          )
        ) {
          continue;
        }
        const candidatePost = await getLinkedReceiptScrapedPost(ctx, candidate);
        if (
          candidatePost &&
          !hasDedicatedLegacyDefinitiveOutputRecoveryMarker(candidate, candidatePost) &&
          !(await rejectChangedRevision(candidate, candidatePost))
        ) {
          receipt = candidate;
          scrapedPost = candidatePost;
          break;
        }
      }
    }
    if (!receipt || !scrapedPost) return null;

    const scrapedPostSourceRevision = receipt.scrapedPostSourceRevision;
    if (scrapedPostSourceRevision === undefined) return null;
    const processingAttemptCount = (receipt.processingAttemptCount ?? 0) + 1;
    await ctx.db.patch(receipt._id, {
      status: "processing",
      scrapedPostId: scrapedPost._id,
      processingAttemptCount,
      leaseOwner: args.workerId,
      leaseExpiresAt: now + LEASE_MS,
      retryNotBeforeAt: undefined,
      outcomeDetail: "saved_post_processing_claimed",
      updatedAt: now,
    });
    if (receipt.status === "deferred") {
      const chunk = await ctx.db.get(receipt.chunkId);
      if (!chunk) throw new Error("Receipt chunk not found.");
      await ctx.db.patch(chunk._id, {
        terminalReceiptCount: Math.max(0, chunk.terminalReceiptCount - 1),
        status: "running",
        updatedAt: now,
      });
      const counts = await applyTerminalDelta(ctx, run, "deferred", -1);
      await ctx.db.patch(run._id, {
        status: "running",
        ...counts,
        finishedAt: undefined,
        updatedAt: now,
      });
    }
    return {
      receiptId: receipt._id,
      handle: receipt.handle,
      scrapedPostId: scrapedPost._id,
      scrapedPostSourceRevision,
      processingAttemptCount,
      providerAttemptCount: receipt.providerAttemptCount ?? 0,
    };
  },
});

const legacyDefinitiveOutputRecoveryClaimValidator = v.object({
  claimed: v.boolean(),
  state: v.union(
    v.literal("claimed"),
    v.literal("already_terminal"),
    v.literal("transport_ambiguous"),
  ),
  runId: v.id("ingestionRuns"),
  receiptId: v.id("ingestionRunHandleReceipts"),
  handle: v.string(),
  scrapedPostId: v.id("scrapedPosts"),
  scrapedPostSourceRevision: v.number(),
  processingAttemptCount: v.number(),
  providerAttemptCount: v.number(),
});

function hasUsableCurrentEventEvidence(post: SavedPost, sourceRevision: number): boolean {
  if (
    post.analysisRevision !== sourceRevision ||
    post.analysisAttemptRevision !== sourceRevision ||
    (post.analysisAttemptProtocol !== EVENT_EXTRACTION_ANALYSIS_PROTOCOL &&
      post.analysisAttemptProtocol !==
        PREVIOUS_EVENT_EXTRACTION_ANALYSIS_PROTOCOL) ||
    post.analysisContractVersion !== "event_evidence_v2" ||
    !Number.isFinite(post.analysisCompletedAt) ||
    typeof post.analysisModel !== "string" ||
    typeof post.analysisIsEvent !== "boolean" ||
    !post.analysisResultJson
  ) {
    return false;
  }
  try {
    const parsed = JSON.parse(post.analysisResultJson) as {
      extraction_contract_version?: unknown;
    };
    return Boolean(
      parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        parsed.extraction_contract_version === "event_evidence_v2",
    );
  } catch {
    return false;
  }
}

async function terminalizeDedicatedLegacyRecoveryReceipt(
  ctx: MutationCtx,
  run: IngestionRun,
  receipt: RunReceipt,
  now: number,
  status: "fetched" | "failed",
  detail: string,
) {
  const chunk = await ctx.db.get(receipt.chunkId);
  if (!chunk || chunk.runId !== run._id) {
    throw new Error("Legacy recovery receipt chunk is missing or foreign.");
  }
  await ctx.db.patch(receipt._id, {
    status,
    terminalAt: now,
    leaseOwner: undefined,
    leaseExpiresAt: undefined,
    retryNotBeforeAt: undefined,
    outcomeDetail: detail.slice(0, 256),
    updatedAt: now,
  });
  await markReceiptChunkTerminal(ctx, receipt, now);
  await finishRunIfTerminal(ctx, run, status, now);
}

export const claimLegacyDefinitiveOutputRecoveryReceipt = mutation({
  args: {
    selectedReceiptIds: v.array(v.id("ingestionRunHandleReceipts")),
    receiptId: v.id("ingestionRunHandleReceipts"),
    workerId: v.string(),
    legacyManifestVersion: v.literal(
      LEGACY_DEFINITIVE_OUTPUT_RECOVERY_MANIFEST_VERSION,
    ),
    selectionSha256: v.literal(
      LEGACY_DEFINITIVE_OUTPUT_RECOVERY_INITIAL_SELECTION_SHA256,
    ),
    selectionVersion: v.literal(
      LEGACY_DEFINITIVE_OUTPUT_RECOVERY_INITIAL_SELECTION_VERSION,
    ),
    recoveryProtocol: v.literal(DEFINITIVE_OUTPUT_RECOVERY_PROTOCOL),
    serviceSecret: v.optional(v.string()),
  },
  returns: legacyDefinitiveOutputRecoveryClaimValidator,
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const selectedReceiptIds = args.selectedReceiptIds.map(String);
    const uniqueReceiptIds = new Set(selectedReceiptIds);
    if (
      selectedReceiptIds.length < 1 ||
      selectedReceiptIds.length >
        MAX_LEGACY_DEFINITIVE_OUTPUT_RECOVERY_BATCH_SIZE ||
      uniqueReceiptIds.size !== selectedReceiptIds.length ||
      !uniqueReceiptIds.has(String(args.receiptId)) ||
      selectedReceiptIds.some(
        (receiptId) =>
          !legacyDefinitiveOutputRecoveryInitialReceiptIds.has(receiptId),
      )
    ) {
      throw new Error(
        "Legacy recovery requires one to three unique selected receipt IDs including the target.",
      );
    }
    if (
      args.legacyManifestVersion !==
        LEGACY_DEFINITIVE_OUTPUT_RECOVERY_MANIFEST_VERSION ||
      args.selectionSha256 !==
        LEGACY_DEFINITIVE_OUTPUT_RECOVERY_INITIAL_SELECTION_SHA256 ||
      args.selectionVersion !==
        LEGACY_DEFINITIVE_OUTPUT_RECOVERY_INITIAL_SELECTION_VERSION ||
      args.recoveryProtocol !== DEFINITIVE_OUTPUT_RECOVERY_PROTOCOL
    ) {
      throw new Error("Legacy recovery protocol or manifest fence mismatch.");
    }

    const selectedEntries: LegacyDefinitiveOutputRecoveryEntry[] = [];
    for (const receiptId of selectedReceiptIds) {
      const entry = getLegacyDefinitiveOutputRecoveryEntry(receiptId);
      if (!entry) {
        throw new Error("Legacy recovery selection is not in the frozen allowlist.");
      }
      selectedEntries.push(entry);
    }
    const targetEntry = getLegacyDefinitiveOutputRecoveryEntry(args.receiptId);
    if (
      !targetEntry ||
      selectedEntries.some((entry) => entry.runId !== targetEntry.runId)
    ) {
      throw new Error("Legacy recovery selection must belong to one frozen run.");
    }

    const selectedReceipts = await Promise.all(
      args.selectedReceiptIds.map((receiptId) => ctx.db.get(receiptId)),
    );
    const selectedPosts = await Promise.all(
      selectedReceipts.map((receipt) =>
        receipt?.scrapedPostId
          ? ctx.db.get(receipt.scrapedPostId)
          : Promise.resolve(null),
      ),
    );
    for (let index = 0; index < selectedEntries.length; index += 1) {
      const entry = selectedEntries[index];
      const receipt = selectedReceipts[index];
      const post = selectedPosts[index];
      if (
        !receipt ||
        !post ||
        entry.receiptId !== receipt._id ||
        entry.runId !== receipt.runId ||
        entry.savedPostId !== receipt.scrapedPostId ||
        entry.savedPostId !== post._id ||
        receipt.handle !== post.handle ||
        entry.sourceRevision !== receipt.scrapedPostSourceRevision ||
        entry.sourceRevision !== getScrapedPostSourceRevision(post) ||
        receipt.providerAttemptCount !== 1 ||
        receipt.providerResultStatus !== "persisted" ||
        receipt.persistedPostCount !== 1 ||
        !isDedicatedLegacyDefinitiveOutputRecoveryReceipt(receipt, post)
      ) {
        throw new Error(
          "Legacy recovery selection no longer matches its exact persisted recovery fence.",
        );
      }
    }

    const targetIndex = selectedEntries.findIndex(
      (entry) => entry.receiptId === String(args.receiptId),
    );
    const receipt = selectedReceipts[targetIndex];
    const savedPost = selectedPosts[targetIndex];
    if (!receipt || !savedPost) {
      throw new Error("Legacy recovery target disappeared during validation.");
    }
    const run = await ctx.db.get(receipt.runId);
    if (!run || String(run._id) !== targetEntry.runId) {
      throw new Error("Legacy recovery run identity mismatch.");
    }
    const now = Date.now();
    if (
      selectedReceipts.some(
        (selectedReceipt, index) =>
          (selectedReceipt?.leaseExpiresAt ?? 0) > now ||
          (selectedPosts[index]?.processingLeaseExpiresAt ?? 0) > now,
      )
    ) {
      throw new Error(
        "Legacy recovery refuses an active lease anywhere in the selected batch.",
      );
    }
    const targetReceiptLeaseActive = (receipt.leaseExpiresAt ?? 0) > now;
    const targetPostLeaseActive =
      (savedPost.processingLeaseExpiresAt ?? 0) > now;
    if (targetReceiptLeaseActive || targetPostLeaseActive) {
      throw new Error("Legacy recovery refuses an active receipt or saved-post lease.");
    }
    if (!args.workerId.trim()) {
      throw new Error("Legacy recovery worker identity is required.");
    }

    const terminalReceipt = terminalStatuses.includes(
      receipt.status as (typeof terminalStatuses)[number],
    );
    if (terminalReceipt) {
      const isKnownAmbiguousRecoveryTerminal =
        receipt.status === "failed" &&
        receipt.outcomeDetail ===
          `saved_post:${savedPost._id};openai_transport_ambiguous` &&
        savedPost.processingStatus === "retryable_failure" &&
        savedPost.processingOutcome === "openai_transport_ambiguous" &&
        savedPost.analysisAttemptRevision === targetEntry.sourceRevision &&
        !hasUsableCurrentEventEvidence(savedPost, targetEntry.sourceRevision);
      if (!isTerminalScrapedPost(savedPost) && !isKnownAmbiguousRecoveryTerminal) {
        throw new Error(
          "Legacy recovery terminal receipt does not have a terminal saved post.",
        );
      }
      return {
        claimed: false,
        state: isKnownAmbiguousRecoveryTerminal
          ? ("transport_ambiguous" as const)
          : ("already_terminal" as const),
        runId: run._id,
        receiptId: receipt._id,
        handle: receipt.handle,
        scrapedPostId: savedPost._id,
        scrapedPostSourceRevision: targetEntry.sourceRevision,
        processingAttemptCount: receipt.processingAttemptCount ?? 0,
        providerAttemptCount: receipt.providerAttemptCount ?? 0,
      };
    }
    if (run.status === "building" || run.status === "completed" || run.status === "failed") {
      throw new Error("Legacy recovery run is not in a processable state.");
    }
    if (receipt.status !== "processing_pending" && receipt.status !== "processing") {
      throw new Error("Legacy recovery target is not in the processing-only lane.");
    }
    if (
      receipt.status !== "processing" &&
      (receipt.leaseOwner !== undefined || receipt.leaseExpiresAt !== undefined)
    ) {
      throw new Error("Legacy recovery target has an uncleared receipt lease.");
    }

    if (isTerminalScrapedPost(savedPost)) {
      const status =
        savedPost.processingOutcome === "terminal_permanent_failure"
          ? ("failed" as const)
          : ("fetched" as const);
      await terminalizeDedicatedLegacyRecoveryReceipt(
        ctx,
        run,
        receipt,
        now,
        status,
        `saved_post:${savedPost._id};${savedPost.processingOutcome}`,
      );
      return {
        claimed: false,
        state: "already_terminal" as const,
        runId: run._id,
        receiptId: receipt._id,
        handle: receipt.handle,
        scrapedPostId: savedPost._id,
        scrapedPostSourceRevision: targetEntry.sourceRevision,
        processingAttemptCount: receipt.processingAttemptCount ?? 0,
        providerAttemptCount: receipt.providerAttemptCount ?? 0,
      };
    }

    const hasCurrentAnalysis = hasUsableCurrentEventEvidence(
      savedPost,
      targetEntry.sourceRevision,
    );
    const hasUnresolvedTransportAttempt =
      savedPost.analysisAttemptRevision === targetEntry.sourceRevision &&
      !hasCurrentAnalysis;
    if (hasUnresolvedTransportAttempt) {
      if (
        savedPost.processingLeaseOwner !== undefined &&
        targetPostLeaseActive
      ) {
        throw new Error("Legacy recovery refuses an active saved-post lease.");
      }
      await ctx.db.patch(savedPost._id, {
        processingStatus: "retryable_failure",
        blocksPaidFetch: false,
        processingOutcome: "openai_transport_ambiguous",
        processingError:
          "A recovery OpenAI transport may have started; replay remains blocked.",
        processingLeaseOwner: undefined,
        processingLeaseExpiresAt: undefined,
        processingRetryAt: undefined,
        lastProcessedAt: now,
        updatedAt: now,
      });
      await terminalizeDedicatedLegacyRecoveryReceipt(
        ctx,
        run,
        receipt,
        now,
        "failed",
        `saved_post:${savedPost._id};openai_transport_ambiguous`,
      );
      return {
        claimed: false,
        state: "transport_ambiguous" as const,
        runId: run._id,
        receiptId: receipt._id,
        handle: receipt.handle,
        scrapedPostId: savedPost._id,
        scrapedPostSourceRevision: targetEntry.sourceRevision,
        processingAttemptCount: receipt.processingAttemptCount ?? 0,
        providerAttemptCount: receipt.providerAttemptCount ?? 0,
      };
    }
    if (
      !hasCurrentAnalysis &&
      (savedPost.analysisAttemptRevision !== undefined ||
        savedPost.analysisRevision !== undefined)
    ) {
      throw new Error("Legacy recovery analysis generation has drifted.");
    }

    const [providerLease, activeProcessingReceipts] = await Promise.all([
      ctx.db
        .query("ingestionProviderLeases")
        .withIndex("by_provider", (q) => q.eq("provider", "openai"))
        .unique(),
      ctx.db
        .query("ingestionRunHandleReceipts")
        .withIndex("by_run_status", (q) =>
          q.eq("runId", run._id).eq("status", "processing"),
        )
        .take(2),
    ]);
    if ((providerLease?.leaseExpiresAt ?? 0) > now) {
      throw new Error("Legacy recovery refuses an active OpenAI provider lease.");
    }
    if (
      activeProcessingReceipts.some(
        (activeReceipt) => activeReceipt._id !== receipt._id,
      )
    ) {
      throw new Error("Legacy recovery refuses an unrelated processing receipt.");
    }
    if (
      savedPost.processingStatus === "processing" &&
      (savedPost.processingLeaseExpiresAt ?? 0) > now
    ) {
      throw new Error("Legacy recovery refuses an active saved-post lease.");
    }
    if (
      savedPost.processingStatus !== "pending" &&
      savedPost.processingStatus !== "retryable_failure" &&
      savedPost.processingStatus !== "processing"
    ) {
      throw new Error("Legacy recovery saved post is not processable.");
    }

    await ctx.db.patch(savedPost._id, {
      processingStatus: "pending",
      blocksPaidFetch: true,
      processingOutcome: hasCurrentAnalysis
        ? "definitive_output_recovery_materialization_resume"
        : "definitive_output_requeued",
      processingError: undefined,
      processingLeaseOwner: undefined,
      processingLeaseExpiresAt: undefined,
      processingRetryAt: undefined,
      lastProcessedAt: now,
      updatedAt: now,
    });
    const processingAttemptCount = (receipt.processingAttemptCount ?? 0) + 1;
    await ctx.db.patch(receipt._id, {
      status: "processing",
      processingAttemptCount,
      leaseOwner: args.workerId.slice(0, 200),
      leaseExpiresAt: now + LEASE_MS,
      retryNotBeforeAt: undefined,
      outcomeDetail: "legacy_definitive_output_recovery_claimed",
      updatedAt: now,
    });
    return {
      claimed: true,
      state: "claimed" as const,
      runId: run._id,
      receiptId: receipt._id,
      handle: receipt.handle,
      scrapedPostId: savedPost._id,
      scrapedPostSourceRevision: targetEntry.sourceRevision,
      processingAttemptCount,
      providerAttemptCount: receipt.providerAttemptCount ?? 0,
    };
  },
});

export const releaseProcessingReceiptForRetry = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    receiptId: v.id("ingestionRunHandleReceipts"),
    workerId: v.string(),
    reason: v.string(),
    retryAfterMs: v.optional(v.number()),
    preserveAttempt: v.optional(v.boolean()),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({
    terminal: v.boolean(),
    status: v.union(
      v.literal("processing_pending"),
      v.literal("fetched"),
      v.literal("no_post"),
      v.literal("deferred"),
      v.literal("failed"),
    ),
  }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const [run, receipt] = await Promise.all([ctx.db.get(args.runId), ctx.db.get(args.receiptId)]);
    if (!run || !receipt || receipt.runId !== args.runId) {
      throw new Error("Processing receipt does not belong to this run.");
    }
    if (run.status === "failed") {
      throw new Error("Processing receipt belongs to a failed run.");
    }
    if (terminalStatuses.includes(receipt.status as (typeof terminalStatuses)[number])) {
      return {
        terminal: true,
        status: receipt.status as "fetched" | "no_post" | "deferred" | "failed",
      };
    }
    if (receipt.status === "processing_pending") {
      return { terminal: false, status: "processing_pending" as const };
    }
    const now = Date.now();
    if (
      receipt.status !== "processing" ||
      receipt.leaseOwner !== args.workerId ||
      (receipt.leaseExpiresAt ?? 0) <= now
    ) {
      throw new Error("Processing receipt lease mismatch.");
    }
    await revokeReceiptScrapedPostProcessingLease(
      ctx,
      receipt,
      now,
      "processing_receipt_released",
    );
    const attemptCount = Math.max(
      0,
      (receipt.processingAttemptCount ?? 1) - (args.preserveAttempt ? 1 : 0),
    );
    if (!args.preserveAttempt && attemptCount >= MAX_PROCESSING_ATTEMPTS) {
      if (await advanceSavedPostQueue(ctx, receipt, now, true, args.reason)) {
        return { terminal: false, status: "processing_pending" as const };
      }
      await ctx.db.patch(receipt._id, {
        status: "failed",
        processingFailedPostCount: (receipt.processingFailedPostCount ?? 0) + 1,
        processingAttemptCount: attemptCount,
        terminalAt: now,
        leaseOwner: undefined,
        leaseExpiresAt: undefined,
        outcomeDetail: args.reason.slice(0, 256),
        updatedAt: now,
      });
      await markReceiptChunkTerminal(ctx, receipt, now);
      await finishRunIfTerminal(ctx, run, "failed", now);
      return { terminal: true, status: "failed" as const };
    }
    const retryAfterMs = Math.max(
      1_000,
      Math.min(6 * 60 * 60_000, Math.trunc(args.retryAfterMs ?? 30_000)),
    );
    await ctx.db.patch(receipt._id, {
      status: "processing_pending",
      processingAttemptCount: attemptCount,
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      retryNotBeforeAt: now + retryAfterMs,
      outcomeDetail: args.reason.slice(0, 256),
      updatedAt: now,
    });
    return { terminal: false, status: "processing_pending" as const };
  },
});

export const completeProcessingReceipt = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    receiptId: v.id("ingestionRunHandleReceipts"),
    workerId: v.string(),
    detail: v.optional(v.string()),
    serviceSecret: v.optional(v.string()),
  },
  returns: processingReceiptCompletionValidator,
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const [run, receipt] = await Promise.all([ctx.db.get(args.runId), ctx.db.get(args.receiptId)]);
    if (!run || !receipt || receipt.runId !== args.runId) {
      throw new Error("Receipt does not belong to this run.");
    }
    const now = Date.now();
    if (run.status === "failed") {
      throw new Error("Processing receipt belongs to a failed run.");
    }
    if (
      receipt.status !== "processing" ||
      receipt.leaseOwner !== args.workerId ||
      (receipt.leaseExpiresAt ?? 0) <= now
    ) {
      throw new Error("Processing receipt lease mismatch.");
    }
    const scrapedPost = await getLinkedReceiptScrapedPost(ctx, receipt);
    if (!receiptRevisionMatchesPost(receipt, scrapedPost)) {
      throw new Error("Cannot complete a receipt after its saved-post source revision changed.");
    }
    if (!isTerminalScrapedPost(scrapedPost)) {
      throw new Error("Cannot complete a receipt before its selected saved post is terminal.");
    }
    const detail =
      args.detail?.slice(0, 256) ??
      `saved_post:${scrapedPost._id};${scrapedPost.processingOutcome}`;
    const currentPostFailed = scrapedPost.processingOutcome === "terminal_permanent_failure";
    if (await advanceSavedPostQueue(ctx, receipt, now, currentPostFailed, detail)) {
      const counts = await terminalCountsForRun(ctx, run);
      return {
        complete: false,
        terminalReceiptCount: counts.terminalReceiptCount,
        selectedHandleCount: run.selectedHandleCount,
        status: "processing_pending" as const,
        processingOutcome: scrapedPost.processingOutcome,
      };
    }
    const status =
      currentPostFailed || (receipt.processingFailedPostCount ?? 0) > 0 || (receipt.acquisitionIssues?.length ?? 0) > 0
        ? ("failed" as const)
        : ("fetched" as const);
    const failureDetail = receipt.failedSavedPosts?.[0]?.reason ?? receipt.acquisitionIssues?.[0]?.reason;
    await ctx.db.patch(receipt._id, {
      status,
      processingFailedPostCount: (receipt.processingFailedPostCount ?? 0) + (currentPostFailed ? 1 : 0),
      outcomeDetail: failureDetail ?? detail,
      terminalAt: now,
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      retryNotBeforeAt: undefined,
      updatedAt: now,
    });
    await markReceiptChunkTerminal(ctx, receipt, now);
    const counts = await finishRunIfTerminal(ctx, run, status, now);
    return {
      complete: counts.complete,
      terminalReceiptCount: counts.terminalReceiptCount,
      selectedHandleCount: run.selectedHandleCount,
      status,
      processingOutcome: scrapedPost.processingOutcome,
      ...(failureDetail ? { failureDetail } : {}),
    };
  },
});

const recoveredReceiptValidator = v.object({
  linked: v.boolean(),
  reopened: v.boolean(),
  status: v.literal("processing_pending"),
  scrapedPostId: v.id("scrapedPosts"),
});

async function linkPersistedReceiptPostForRecoveryHandler(
  ctx: MutationCtx,
  args: { runId: Id<"ingestionRuns">; receiptId: Id<"ingestionRunHandleReceipts">; scrapedPostId: Id<"scrapedPosts"> },
  deferredOnly: boolean,
) {
  const [run, receipt, savedPost] = await Promise.all([
    ctx.db.get(args.runId),
    ctx.db.get(args.receiptId),
    ctx.db.get(args.scrapedPostId),
  ]);
  if (!run || !receipt || receipt.runId !== args.runId) {
    throw new Error("Receipt does not belong to this run.");
  }
  if (run.status === "building" || run.status === "failed") {
    throw new Error("This durable run cannot accept saved-post recovery.");
  }
  const isUnconfirmedPersistenceBoundary =
    receipt.status === "deferred" &&
    receipt.providerResultStatus === undefined &&
    receipt.outcomeDetail === "provider_attempt_persistence_unconfirmed";
  const hasPersistedResult =
    receipt.providerResultStatus === "persisted" &&
    (receipt.persistedPostCount === undefined || receipt.persistedPostCount === 1);
  if ((receipt.providerAttemptCount ?? 0) < 1 || (!hasPersistedResult && !isUnconfirmedPersistenceBoundary)) {
    throw new Error("Only a paid receipt with one persisted result can be recovered.");
  }
  if (!savedPost || savedPost.handle !== receipt.handle) {
    throw new Error("Recovery post must exist and match the receipt handle exactly.");
  }
  if (receipt.scrapedPostId && receipt.scrapedPostId !== savedPost._id) {
    throw new Error("Receipt already has a different immutable saved-post link.");
  }
  const persistenceUpperBound = receipt.terminalAt ?? receipt.updatedAt;
  if (
    !Number.isFinite(savedPost.updatedAt) ||
    savedPost.updatedAt < run.createdAt ||
    savedPost.updatedAt > persistenceUpperBound
  ) {
    throw new Error("Recovery post was not durably updated inside the receipt's fetch window.");
  }

  const alreadyRecovered =
    receipt.status === "processing_pending" &&
    receipt.scrapedPostId === savedPost._id &&
    receipt.outcomeDetail === "saved_post_processing_recovered" &&
    receiptRevisionMatchesPost(receipt, savedPost);
  if (alreadyRecovered) {
    return {
      linked: true,
      reopened: false,
      status: "processing_pending" as const,
      scrapedPostId: savedPost._id,
    };
  }

  const wasDeferred = receipt.status === "deferred";
  if (deferredOnly && !wasDeferred) {
    throw new Error("Only a terminal deferred receipt can be reopened.");
  }
  if (
    wasDeferred &&
    !isUnconfirmedPersistenceBoundary &&
    !/saved post processing is (busy|deferred)|openai provider execution lease (is busy|could not be acquired)/i.test(
      receipt.outcomeDetail ?? "",
    )
  ) {
    throw new Error("Deferred receipt is not eligible for saved-post recovery.");
  }
  if (!wasDeferred && receipt.status !== "queued" && receipt.status !== "processing_pending") {
    throw new Error("Receipt has an active or terminal lease and cannot be relinked.");
  }

  if (wasDeferred && run.status === "completed") {
    const otherActiveRuns = (await Promise.all(
      (["building", "queued", "running"] as const).map((status) =>
        ctx.db
          .query("ingestionRuns")
          .withIndex("by_status_createdAt", (q) => q.eq("status", status))
          .order("desc")
          .take(2),
      ),
    ))
      .flat()
      .filter((activeRun) => activeRun._id !== run._id);
    if (otherActiveRuns.length > 0) {
      throw new Error(
        "Another durable ingestion run is already active; completed-run recovery cannot overlap it.",
      );
    }
  }

  const chunk = wasDeferred ? await ctx.db.get(receipt.chunkId) : null;
  if (wasDeferred && !chunk) throw new Error("Receipt chunk not found.");
  const now = Date.now();
  await ctx.db.patch(receipt._id, {
    status: "processing_pending",
    terminalAt: undefined,
    leaseOwner: undefined,
    leaseExpiresAt: undefined,
    outcomeDetail: "saved_post_processing_recovered",
    providerResultStatus: "persisted",
    persistedPostCount: 1,
    scrapedPostId: savedPost._id,
    scrapedPostSourceRevision: savedPost.sourceRevision ?? 1,
    retryNotBeforeAt: now,
    updatedAt: now,
  });
  if (wasDeferred && chunk) {
    await ctx.db.patch(chunk._id, {
      terminalReceiptCount: Math.max(0, chunk.terminalReceiptCount - 1),
      status: "running",
      updatedAt: now,
    });
    const counts = await applyTerminalDelta(ctx, run, "deferred", -1);
    await ctx.db.patch(run._id, {
      status: "queued",
      ...counts,
      finishedAt: undefined,
      updatedAt: now,
    });
  }
  return {
    linked: true,
    reopened: wasDeferred,
    status: "processing_pending" as const,
    scrapedPostId: savedPost._id,
  };
}

export const linkPersistedReceiptPostForRecovery = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    receiptId: v.id("ingestionRunHandleReceipts"),
    scrapedPostId: v.id("scrapedPosts"),
    serviceSecret: v.optional(v.string()),
  },
  returns: recoveredReceiptValidator,
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    return linkPersistedReceiptPostForRecoveryHandler(ctx, args, false);
  },
});

export const reopenDeferredReceiptFromSavedPost = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    receiptId: v.id("ingestionRunHandleReceipts"),
    scrapedPostId: v.id("scrapedPosts"),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({ reopened: v.boolean(), postCount: v.number() }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const recovered = await linkPersistedReceiptPostForRecoveryHandler(ctx, args, true);
    return { reopened: recovered.reopened, postCount: 1 };
  },
});

const definitiveOutputRequeueResultValidator = v.object({
  requeued: v.boolean(),
  reason: v.union(v.literal("requeued"), v.literal("already_requeued")),
});

export const requeueDefinitiveOutputFailure = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    receiptId: v.id("ingestionRunHandleReceipts"),
    scrapedPostId: v.id("scrapedPosts"),
    expectedSourceRevision: v.number(),
    failedAttemptProtocol: v.union(
      v.literal(EVENT_EXTRACTION_ANALYSIS_PROTOCOL),
      v.literal(PREVIOUS_EVENT_EXTRACTION_ANALYSIS_PROTOCOL),
      v.literal(LEGACY_EVENT_EXTRACTION_ANALYSIS_PROTOCOL),
    ),
    recoveryProtocol: v.literal(DEFINITIVE_OUTPUT_RECOVERY_PROTOCOL),
    legacyManifestVersion: v.optional(
      v.literal(LEGACY_DEFINITIVE_OUTPUT_RECOVERY_MANIFEST_VERSION),
    ),
    serviceSecret: v.optional(v.string()),
  },
  returns: definitiveOutputRequeueResultValidator,
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const isLegacyRecovery =
      args.failedAttemptProtocol === LEGACY_EVENT_EXTRACTION_ANALYSIS_PROTOCOL;
    let legacyEntry: LegacyDefinitiveOutputRecoveryEntry | null = null;
    if (
      args.recoveryProtocol !== DEFINITIVE_OUTPUT_RECOVERY_PROTOCOL
    ) {
      throw new Error("Definitive-output recovery protocol fence mismatch.");
    }
    if (isLegacyRecovery) {
      if (
        args.legacyManifestVersion !==
        LEGACY_DEFINITIVE_OUTPUT_RECOVERY_MANIFEST_VERSION
      ) {
        throw new Error(
          "Legacy definitive-output recovery manifest version mismatch.",
        );
      }
      legacyEntry = getLegacyDefinitiveOutputRecoveryEntry(args.receiptId);
      if (
        !legacyEntry ||
        legacyEntry.runId !== args.runId ||
        legacyEntry.savedPostId !== args.scrapedPostId ||
        legacyEntry.sourceRevision !== args.expectedSourceRevision
      ) {
        throw new Error(
          "Legacy definitive-output recovery target is not in the frozen allowlist.",
        );
      }
    } else {
      if (
        args.failedAttemptProtocol !== EVENT_EXTRACTION_ANALYSIS_PROTOCOL &&
        args.failedAttemptProtocol !==
          PREVIOUS_EVENT_EXTRACTION_ANALYSIS_PROTOCOL
      ) {
        throw new Error("Definitive-output recovery protocol fence mismatch.");
      }
      if (args.legacyManifestVersion !== undefined) {
        throw new Error(
          "Current definitive-output recovery refuses a legacy manifest version.",
        );
      }
    }
    const [run, receipt, savedPost] = await Promise.all([
      ctx.db.get(args.runId),
      ctx.db.get(args.receiptId),
      ctx.db.get(args.scrapedPostId),
    ]);
    if (!run || !receipt || receipt.runId !== args.runId) {
      throw new Error("Definitive-output recovery receipt does not belong to this run.");
    }
    if (
      !savedPost ||
      receipt.scrapedPostId !== savedPost._id ||
      savedPost.handle !== receipt.handle
    ) {
      throw new Error("Definitive-output recovery requires the exact linked saved post.");
    }
    if (
      !Number.isSafeInteger(args.expectedSourceRevision) ||
      args.expectedSourceRevision < 1 ||
      receipt.scrapedPostSourceRevision !== args.expectedSourceRevision ||
      (savedPost.sourceRevision ?? 1) !== args.expectedSourceRevision
    ) {
      throw new Error("Definitive-output recovery source revision has drifted.");
    }
    if (
      receipt.providerResultStatus !== "persisted" ||
      receipt.providerAttemptCount !== 1 ||
      receipt.persistedPostCount !== 1
    ) {
      throw new Error(
        "Definitive-output recovery requires exactly one persisted paid-fetch result.",
      );
    }

    const hasAnyRecoveryMarker =
      savedPost.analysisDefinitiveOutputRecoveryRevision !== undefined ||
      savedPost.analysisDefinitiveOutputRecoveryFromProtocol !== undefined ||
      savedPost.analysisDefinitiveOutputRecoveryProtocol !== undefined ||
      savedPost.analysisDefinitiveOutputRecoveryEvidenceSha256 !== undefined ||
      savedPost.analysisDefinitiveOutputRecoveredAt !== undefined;
    const hasMatchingRecoveryMarker =
      savedPost.analysisDefinitiveOutputRecoveryRevision ===
        args.expectedSourceRevision &&
      savedPost.analysisDefinitiveOutputRecoveryFromProtocol ===
        args.failedAttemptProtocol &&
      savedPost.analysisDefinitiveOutputRecoveryProtocol ===
        args.recoveryProtocol &&
      Number.isFinite(savedPost.analysisDefinitiveOutputRecoveredAt) &&
      (legacyEntry
        ? savedPost.analysisDefinitiveOutputRecoveryEvidenceSha256 ===
          legacyEntry.evidenceSha256
        : savedPost.analysisDefinitiveOutputRecoveryEvidenceSha256 ===
          undefined);
    if (hasMatchingRecoveryMarker) {
      return { requeued: false, reason: "already_requeued" as const };
    }
    if (hasAnyRecoveryMarker) {
      throw new Error(
        "Definitive-output recovery marker is partial, mismatched, or already consumed.",
      );
    }

    const now = Date.now();
    if (run.status === "building") {
      throw new Error("This durable run cannot accept definitive-output recovery.");
    }
    if (receipt.status !== "failed") {
      throw new Error("Only a failed durable receipt can be requeued by this recovery.");
    }
    if (
      receipt.leaseOwner !== undefined ||
      (receipt.leaseExpiresAt ?? 0) > now ||
      savedPost.processingLeaseOwner !== undefined ||
      (savedPost.processingLeaseExpiresAt ?? 0) > now
    ) {
      throw new Error("Definitive-output recovery refuses an active or uncleared lease.");
    }
    if (
      savedPost.processingStatus !== "completed" ||
      savedPost.processingOutcome !== "terminal_permanent_failure"
    ) {
      throw new Error("Saved post is not a terminal permanent extraction failure.");
    }
    if (
      savedPost.analysisRevision !== undefined ||
      Boolean(savedPost.analysisResultJson)
    ) {
      throw new Error("Definitive-output recovery refuses a post with current analysis.");
    }
    if (legacyEntry) {
      const hasCompletedAnalysis =
        savedPost.analysisRevision !== undefined ||
        savedPost.analysisResultJson !== undefined ||
        savedPost.analysisCompletedAt !== undefined ||
        savedPost.analysisModel !== undefined ||
        savedPost.analysisContractVersion !== undefined ||
        savedPost.analysisIsEvent !== undefined ||
        savedPost.analysisNonEventReason !== undefined ||
        savedPost.analysisInputTokens !== undefined ||
        savedPost.analysisOutputTokens !== undefined ||
        savedPost.analysisReasoningTokens !== undefined ||
        savedPost.analysisTotalTokens !== undefined;
      const hasPriorDefinitiveAttestation =
        savedPost.analysisDefinitiveOutputFailureRevision !== undefined ||
        savedPost.analysisDefinitiveOutputFailureProtocol !== undefined ||
        savedPost.analysisDefinitiveOutputFailureAttemptStartedAt !== undefined ||
        savedPost.analysisDefinitiveOutputFailureOwner !== undefined ||
        savedPost.analysisDefinitiveOutputFailureKind !== undefined ||
        savedPost.analysisDefinitiveOutputFailureMessage !== undefined ||
        savedPost.analysisDefinitiveOutputFailureAt !== undefined ||
        savedPost.analysisDefinitiveOutputFailureModel !== undefined ||
        savedPost.analysisDefinitiveOutputFailureInputTokens !== undefined ||
        savedPost.analysisDefinitiveOutputFailureOutputTokens !== undefined ||
        savedPost.analysisDefinitiveOutputFailureReasoningTokens !== undefined ||
        savedPost.analysisDefinitiveOutputFailureTotalTokens !== undefined ||
        savedPost.analysisDefinitiveOutputRecoveryRevision !== undefined ||
        savedPost.analysisDefinitiveOutputRecoveryFromProtocol !== undefined ||
        savedPost.analysisDefinitiveOutputRecoveryProtocol !== undefined ||
        savedPost.analysisDefinitiveOutputRecoveryEvidenceSha256 !== undefined ||
        savedPost.analysisDefinitiveOutputRecoveredAt !== undefined;
      if (
        savedPost.updatedAt !== legacyEntry.sourceUpdatedAt ||
        receipt.updatedAt !== legacyEntry.receiptUpdatedAt ||
        savedPost.analysisAttemptRevision !== legacyEntry.sourceRevision ||
        savedPost.analysisAttemptProtocol !==
          LEGACY_EVENT_EXTRACTION_ANALYSIS_PROTOCOL ||
        savedPost.analysisAttemptStartedAt !==
          legacyEntry.analysisAttemptStartedAt ||
        !savedPost.analysisAttemptOwner ||
        receipt.terminalAt !== legacyEntry.receiptTerminalAt ||
        getLegacyDefinitiveOutputRecoveryFailureAt(legacyEntry) <
          legacyEntry.analysisAttemptStartedAt ||
        getLegacyDefinitiveOutputRecoveryFailureAt(legacyEntry) >
          legacyEntry.receiptTerminalAt ||
        receipt.outcomeDetail !==
          `saved_post:${legacyEntry.savedPostId};terminal_permanent_failure` ||
        savedPost.blocksPaidFetch !== false ||
        receipt.leaseExpiresAt !== undefined ||
        savedPost.processingLeaseExpiresAt !== undefined ||
        hasCompletedAnalysis ||
        hasPriorDefinitiveAttestation
      ) {
        throw new Error(
          "Legacy definitive-output recovery current state has drifted from the frozen manifest.",
        );
      }
    } else {
      if (
        savedPost.analysisAttemptRevision !== args.expectedSourceRevision ||
        savedPost.analysisAttemptProtocol !== args.failedAttemptProtocol ||
        !savedPost.analysisAttemptOwner ||
        savedPost.analysisDefinitiveOutputFailureRevision !==
          args.expectedSourceRevision ||
        savedPost.analysisDefinitiveOutputFailureProtocol !==
          args.failedAttemptProtocol ||
        savedPost.analysisDefinitiveOutputFailureAttemptStartedAt !==
          savedPost.analysisAttemptStartedAt ||
        savedPost.analysisDefinitiveOutputFailureOwner !==
          savedPost.analysisAttemptOwner ||
        !definitiveOutputFailureKinds.has(
          savedPost.analysisDefinitiveOutputFailureKind ?? "",
        ) ||
        !savedPost.analysisDefinitiveOutputFailureAt ||
        !savedPost.analysisDefinitiveOutputFailureModel
      ) {
        throw new Error(
          "Saved post does not carry an exact definitive-output failure attestation.",
        );
      }
    }

    if (run.status === "completed" || run.status === "failed") {
      const perStatusReceipts = await Promise.all(
        receiptStatuses.map((status) =>
          ctx.db
            .query("ingestionRunHandleReceipts")
            .withIndex("by_run_status", (q) =>
              q.eq("runId", run._id).eq("status", status),
            )
            .take(run.selectedHandleCount + 1),
        ),
      );
      const allRunReceipts = perStatusReceipts.flat();
      if (allRunReceipts.length !== run.selectedHandleCount) {
        throw new Error(
          "Terminal-run recovery requires complete frozen receipt accounting.",
        );
      }
      const nonTerminalReceipts = allRunReceipts.filter(
        (candidate) =>
          !terminalStatuses.includes(
            candidate.status as (typeof terminalStatuses)[number],
          ),
      );
      const nonTerminalPosts = await Promise.all(
        nonTerminalReceipts.map((candidate) =>
          candidate.scrapedPostId
            ? ctx.db.get(candidate.scrapedPostId)
            : Promise.resolve(null),
        ),
      );
      if (
        nonTerminalReceipts.some(
          (candidate, index) =>
            candidate.providerAttemptCount !== 1 ||
            candidate.providerResultStatus !== "persisted" ||
            candidate.persistedPostCount !== 1 ||
            !candidate.scrapedPostId ||
            candidate.scrapedPostSourceRevision === undefined ||
            (candidate.leaseExpiresAt ?? 0) > now ||
            !nonTerminalPosts[index] ||
            nonTerminalPosts[index]?.handle !== candidate.handle ||
            (nonTerminalPosts[index]?.sourceRevision ?? 1) !==
              candidate.scrapedPostSourceRevision,
        )
      ) {
        throw new Error(
          "Terminal-run recovery refuses any nonterminal receipt that could re-enter paid fetch.",
        );
      }
    }

    if (run.status === "completed" || run.status === "failed") {
      const otherActiveRuns = (await Promise.all(
        activeRunStatuses.map((status) =>
          ctx.db
            .query("ingestionRuns")
            .withIndex("by_status_createdAt", (q) => q.eq("status", status))
            .order("desc")
            .take(2),
        ),
      ))
        .flat()
        .filter((activeRun) => activeRun._id !== run._id);
      if (otherActiveRuns.length > 0) {
        throw new Error(
          "Another durable ingestion run is active; completed-run recovery cannot overlap it.",
        );
      }
    }

    const chunk = await ctx.db.get(receipt.chunkId);
    if (!chunk || chunk.runId !== run._id) {
      throw new Error("Definitive-output recovery receipt chunk is missing or foreign.");
    }
    const legacyFailureAttestation = legacyEntry
      ? {
          analysisDefinitiveOutputFailureRevision: legacyEntry.sourceRevision,
          analysisDefinitiveOutputFailureProtocol:
            LEGACY_EVENT_EXTRACTION_ANALYSIS_PROTOCOL,
          analysisDefinitiveOutputFailureAttemptStartedAt:
            legacyEntry.analysisAttemptStartedAt,
          analysisDefinitiveOutputFailureOwner: savedPost.analysisAttemptOwner,
          analysisDefinitiveOutputFailureKind: legacyEntry.failureKind,
          ...(savedPost.processingError !== undefined
            ? {
                analysisDefinitiveOutputFailureMessage:
                  savedPost.processingError,
              }
            : {}),
          analysisDefinitiveOutputFailureAt:
            getLegacyDefinitiveOutputRecoveryFailureAt(legacyEntry),
        }
      : {};
    await ctx.db.patch(savedPost._id, {
      ...legacyFailureAttestation,
      processingStatus: "pending",
      blocksPaidFetch: true,
      processingOutcome: "definitive_output_requeued",
      processingError: undefined,
      processingLeaseOwner: undefined,
      processingLeaseExpiresAt: undefined,
      processingRetryAt: undefined,
      analysisAttemptRevision: undefined,
      analysisAttemptStartedAt: undefined,
      analysisAttemptOwner: undefined,
      analysisAttemptProtocol: undefined,
      analysisAttemptBudgetDayKey: undefined,
      analysisDefinitiveOutputRecoveryRevision: args.expectedSourceRevision,
      analysisDefinitiveOutputRecoveryFromProtocol: args.failedAttemptProtocol,
      analysisDefinitiveOutputRecoveryProtocol: args.recoveryProtocol,
      ...(legacyEntry
        ? {
            analysisDefinitiveOutputRecoveryEvidenceSha256:
              legacyEntry.evidenceSha256,
          }
        : {}),
      analysisDefinitiveOutputRecoveredAt: now,
      lastProcessedAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(receipt._id, {
      status: "processing_pending",
      terminalAt: undefined,
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      retryNotBeforeAt: now,
      outcomeDetail: "saved_post_definitive_output_requeued",
      updatedAt: now,
    });
    await ctx.db.patch(chunk._id, {
      terminalReceiptCount: Math.max(0, chunk.terminalReceiptCount - 1),
      status: "running",
      updatedAt: now,
    });
    const countsAfterRequeue = await applyTerminalDelta(ctx, run, "failed", -1);
    await ctx.db.patch(run._id, {
      status:
        run.status === "completed" || run.status === "failed"
          ? "queued"
          : run.status,
      terminalReceiptCount: countsAfterRequeue.terminalReceiptCount,
      failedReceiptCount: countsAfterRequeue.failedReceiptCount,
      finishedAt: undefined,
      updatedAt: now,
    });
    return { requeued: true, reason: "requeued" as const };
  },
});

export const releaseReceiptForRetry = mutation({
  args: {
    runId: v.id("ingestionRuns"),
    receiptId: v.id("ingestionRunHandleReceipts"),
    workerId: v.string(),
    reason: v.string(),
    retryAfterMs: v.optional(v.number()),
    preserveAttempt: v.optional(v.boolean()),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const [run, receipt] = await Promise.all([ctx.db.get(args.runId), ctx.db.get(args.receiptId)]);
    const now = Date.now();
    if (!run || !receipt || !ownsActiveFetchReceipt(run, receipt, args, now)) throw new Error("Receipt lease mismatch.");
    const retryAfterMs = Math.max(0, Math.min(15 * 60_000, Math.trunc(args.retryAfterMs ?? 0)));
    if (receipt.providerAttemptCount === 1 && !receipt.providerResultStatus && !apifyFailureDetail(receipt)) {
      await noteProviderFailure(ctx, run, args.reason, now);
    }
    await ctx.db.patch(receipt._id, {
      status: "queued",
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      retryNotBeforeAt: now + retryAfterMs,
      ...(args.preserveAttempt ? { attemptCount: Math.max(0, receipt.attemptCount - 1) } : {}),
      outcomeDetail: args.reason.slice(0, 256),
      updatedAt: now,
    });
    return null;
  },
});
