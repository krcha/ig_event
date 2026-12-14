import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  DEFAULT_INGESTION_FETCH_PAGE_SIZE,
  DEFAULT_INGESTION_MAX_POSTS_PER_SOURCE_PER_RUN,
  evaluateFetchWindow,
  getFetchBoundary,
  isPaidIngestionEnabled,
  nextContinuationResultsLimit,
  selectSourcesFairly,
} from "../lib/pipeline/instagram-ingestion-durability.ts";
import {
  claimPaidFetchLease,
  claimProcessing,
  getBacklogStateByHandle,
  markPaidFetchRequestStarted,
  markOpenAiAnalysisAttemptStarted,
  reconcilePaidFetchFlags,
  recordOpenAiAnalysis,
  recordProcessingResult,
  recordPaidFetchWindowSaturation,
  recordPaidFetchWindowSuccess,
  requeueReviewedFabrikaRejectedOpenAiRequest,
  releasePaidFetchLease,
  MAX_SOURCE_REVISION_PUBLICATION_INVALIDATION_EVENTS,
  MAX_SOURCE_REVISION_PUBLICATION_INVALIDATION_REFERENCE_READS,
  MAX_SCRAPED_POST_UPSERT_BATCH_SIZE,
  SOURCE_REVISION_PUBLICATION_INVALIDATION_REASON,
  upsertManyByHandle,
} from "../convex/scrapedPosts.ts";
import { EVENT_EXTRACTION_ANALYSIS_PROTOCOL } from "../lib/ai/openai-analysis-protocol.ts";
import { createEvent } from "../convex/events.ts";
import { refreshAndAttach } from "../convex/mediaAssets.ts";
import {
  classifySavedPostCompletionForTesting,
  isPermanentRemoteMediaFailure,
  resolvePaidFetchLeaseAfterBacklogMaintenance,
  resolveFailedMediaAttemptPolicy,
  resolveSavedPostProcessingOutcomeForTesting,
} from "../lib/pipeline/run-instagram-ingestion.ts";
import { RemoteMediaHttpError } from "../lib/ai/prepare-image-for-openai.ts";
import { readIngestionArchitectureSource } from "./qa-support/ingestion-architecture-source.mjs";
import { processLoadedPostsForHandle } from "../lib/pipeline/ingestion/handle-processing.ts";
import { loadScrapedPostsByIds } from "../lib/pipeline/ingestion/source-documents.ts";
import { createEmptyHandleSummary } from "../lib/pipeline/ingestion/reporting.ts";
import { buildSourceOccurrenceIdentity, buildSourceOccurrenceFingerprint } from "../lib/pipeline/source-occurrence-planning.ts";

const startedAt = Date.parse("2026-07-27T10:00:00.000Z");
assert.equal(
  isPaidIngestionEnabled({}),
  false,
  "Paid ingestion must fail closed unless an enable flag is explicit.",
);
assert.equal(isPaidIngestionEnabled({ PAID_INGESTION_ENABLED: "true" }), true);
assert.equal(isPaidIngestionEnabled({ PAID_INGESTION_ENABLED: "false" }), false);
assert.equal(isPaidIngestionEnabled({ ENABLE_FRESH_APIFY_FETCH: "yes" }), true);
assert.equal(isPermanentRemoteMediaFailure(new RemoteMediaHttpError(403, "Forbidden")), true);
assert.equal(
  isPermanentRemoteMediaFailure(
    new Error("REMOTE_MEDIA_HTTP_STATUS=410; Remote image fetch failed."),
  ),
  true,
);
assert.equal(
  isPermanentRemoteMediaFailure(new Error("Control plane rejected request 403.")),
  false,
  "arbitrary control-plane messages containing an HTTP code must remain retryable",
);
assert.equal(isPermanentRemoteMediaFailure(new Error("Remote image fetch failed with status 503.")), false);

const baseSavedPostCompletion = {
  hasTerminalPermanentFailure: false,
  hasProcessingFailure: false,
  receiptInspectionFailed: false,
  receiptState: "incomplete",
  eventActivityCountBefore: 0,
  eventActivityCountAfter: 0,
  terminalNoEventSkipCountBefore: 0,
  terminalNoEventSkipCountAfter: 1,
  terminalCanonicalDuplicateCountBefore: 0,
  terminalCanonicalDuplicateCountAfter: 0,
};
assert.deepEqual(
  classifySavedPostCompletionForTesting(baseSavedPostCompletion),
  {
    hasTerminalNoEventOutcome: true,
    hasTerminalCanonicalDuplicateOutcome: false,
    hasMissingReceiptAfterEvent: false,
    hasRetryableFailure: false,
  },
  "a clear not-event skip must terminalize even when its zero-event occurrence receipt is incomplete",
);
assert.deepEqual(
  classifySavedPostCompletionForTesting({
    ...baseSavedPostCompletion,
    terminalNoEventSkipCountBefore: 4,
    terminalNoEventSkipCountAfter: 5,
  }),
  {
    hasTerminalNoEventOutcome: true,
    hasTerminalCanonicalDuplicateOutcome: false,
    hasMissingReceiptAfterEvent: false,
    hasRetryableFailure: false,
  },
  "a missing-date skip must terminalize instead of retrying a zero-event receipt",
);
assert.deepEqual(
  classifySavedPostCompletionForTesting({
    ...baseSavedPostCompletion,
    eventActivityCountAfter: 1,
  }),
  {
    hasTerminalNoEventOutcome: false,
    hasTerminalCanonicalDuplicateOutcome: false,
    hasMissingReceiptAfterEvent: false,
    hasRetryableFailure: true,
  },
  "a partial multi-event poster with a deferred child must remain retryable",
);
assert.deepEqual(
  classifySavedPostCompletionForTesting({
    ...baseSavedPostCompletion,
    hasProcessingFailure: true,
  }),
  {
    hasTerminalNoEventOutcome: false,
    hasTerminalCanonicalDuplicateOutcome: false,
    hasMissingReceiptAfterEvent: false,
    hasRetryableFailure: true,
  },
  "an extraction or persistence failure must not be hidden by a simultaneous skip",
);
assert.deepEqual(
  classifySavedPostCompletionForTesting({
    ...baseSavedPostCompletion,
    receiptState: "absent",
    eventActivityCountAfter: 1,
    terminalNoEventSkipCountAfter: 0,
    terminalCanonicalDuplicateCountAfter: 1,
  }),
  {
    hasTerminalNoEventOutcome: false,
    hasTerminalCanonicalDuplicateOutcome: true,
    hasMissingReceiptAfterEvent: false,
    hasRetryableFailure: false,
  },
  "a uniquely proven canonical duplicate must terminalize explicitly without forging a source-occurrence receipt",
);
assert.deepEqual(
  classifySavedPostCompletionForTesting({
    ...baseSavedPostCompletion,
    receiptState: "incomplete",
    eventActivityCountAfter: 1,
    terminalNoEventSkipCountAfter: 0,
    terminalCanonicalDuplicateCountAfter: 1,
  }),
  {
    hasTerminalNoEventOutcome: false,
    hasTerminalCanonicalDuplicateOutcome: false,
    hasMissingReceiptAfterEvent: false,
    hasRetryableFailure: true,
  },
  "a canonical duplicate inside an incomplete multi-occurrence receipt must remain retryable",
);
assert.equal(
  resolveSavedPostProcessingOutcomeForTesting({
    hasTerminalPermanentFailure: false,
    hasRetryableFailure: false,
    receiptInspectionFailed: false,
    receiptState: "absent",
    hasMissingReceiptAfterEvent: false,
    hasProcessingFailure: false,
    hasTerminalCanonicalDuplicateOutcome: true,
    hasTerminalNoEventOutcome: false,
  }),
  "terminal_canonical_duplicate",
  "the processing-result write must preserve the explicit canonical-duplicate terminal outcome",
);
assert.equal(
  resolveFailedMediaAttemptPolicy({
    canFallbackToCaptionOnly: true,
    errors: [new RemoteMediaHttpError(403, "Forbidden")],
  }),
  "caption_fallback",
);
assert.equal(
  resolveFailedMediaAttemptPolicy({
    canFallbackToCaptionOnly: false,
    errors: [new RemoteMediaHttpError(403, "Forbidden")],
  }),
  "terminal_permanent",
);
assert.equal(
  resolveFailedMediaAttemptPolicy({
    canFallbackToCaptionOnly: false,
    errors: [new Error("Image download failed with status 503 Service Unavailable")],
  }),
  "retryable",
);
let maintenanceClaimAttempts = 0;
const maintainedLease = await resolvePaidFetchLeaseAfterBacklogMaintenance(async () => {
  maintenanceClaimAttempts += 1;
  return maintenanceClaimAttempts === 1
    ? { claimed: false, reason: "backlog_maintenance_incomplete" }
    : { claimed: true, reason: "claimed" };
});
assert.equal(maintainedLease.claimed, true);
assert.equal(
  maintenanceClaimAttempts,
  2,
  "bounded backlog maintenance must continue to a fresh-fetch claim in the same handle step",
);
assert.deepEqual(getFetchBoundary({ fetchStartedAt: startedAt }), {
  checkpointAt: null,
  requestNewerThanAt: startedAt - 10 * 24 * 60 * 60_000,
});
assert.deepEqual(
  getFetchBoundary({ successfulFetchThroughAt: startedAt - 60_000, fetchStartedAt: startedAt }),
  {
    checkpointAt: startedAt - 60_000,
    requestNewerThanAt: startedAt - 6 * 60_000,
  },
  "Durable checkpoints must use an inclusive overlap window.",
);

assert.deepEqual(
  evaluateFetchWindow({
    providerSucceeded: true,
    malformed: false,
    interrupted: false,
    leaseCurrent: true,
    budgetReserved: true,
    rawItemCount: 5,
    requestedResultsLimit: 5,
    checkpointAt: 100,
    oldestFetchedAt: 101,
  }),
  { complete: false, saturated: true, reason: "result_cap_before_boundary" },
);
assert.equal(
  evaluateFetchWindow({
    providerSucceeded: true,
    malformed: false,
    interrupted: false,
    leaseCurrent: true,
    budgetReserved: true,
    rawItemCount: 4,
    requestedResultsLimit: 5,
    checkpointAt: 100,
    oldestFetchedAt: 101,
  }).complete,
  true,
);
for (const failure of [
  { budgetReserved: false, reason: "budget_blocked" },
  { leaseCurrent: false, reason: "lease_lost" },
  { interrupted: true, reason: "interrupted" },
  { providerSucceeded: false, reason: "provider_failed" },
  { malformed: true, reason: "malformed_response" },
]) {
  const result = evaluateFetchWindow({
    providerSucceeded: true,
    malformed: false,
    interrupted: false,
    leaseCurrent: true,
    budgetReserved: true,
    rawItemCount: 0,
    requestedResultsLimit: 5,
    checkpointAt: null,
    oldestFetchedAt: null,
    ...failure,
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, failure.reason);
}

const continuationLimits = [DEFAULT_INGESTION_FETCH_PAGE_SIZE];
while (continuationLimits.at(-1) < DEFAULT_INGESTION_MAX_POSTS_PER_SOURCE_PER_RUN) {
  continuationLimits.push(
    nextContinuationResultsLimit(
      continuationLimits.at(-1),
      DEFAULT_INGESTION_MAX_POSTS_PER_SOURCE_PER_RUN,
    ),
  );
}
assert.deepEqual(continuationLimits, [5, 10, 20, 40, 50]);
assert.deepEqual(
  selectSourcesFairly(
    [
      { handle: "fresh", active: true, lastFetchAttemptAt: 30 },
      { handle: "inactive", active: false, continuationActive: true },
      { handle: "continued", active: true, continuationActive: true, deferredAt: 20 },
      { handle: "old-deferred", active: true, deferredAt: 10, lastFetchAttemptAt: 50 },
    ],
    10,
  ).map((source) => source.handle),
  ["continued", "old-deferred", "fresh"],
);

const freshFetchSource = readFileSync(
  new URL("../lib/pipeline/ingestion/fresh-fetch.ts", import.meta.url),
  "utf8",
);
const freshFetchPersistenceStart = freshFetchSource.indexOf(
  "const rawItemCount = sourceBatch.rawDocumentCount",
);
const freshFetchPersistenceEnd = freshFetchSource.indexOf(
  "const fetchedSourceIdentities",
  freshFetchPersistenceStart,
);
assert.ok(
  freshFetchPersistenceStart >= 0 && freshFetchPersistenceEnd > freshFetchPersistenceStart,
  "The provider SourceDocument boundary and its durability window must remain inspectable.",
);
const freshFetchBlock = freshFetchSource.slice(
  freshFetchPersistenceStart,
  freshFetchPersistenceEnd,
);
assert.ok(
  freshFetchBlock.indexOf("await persistScrapedPostsForHandle") <
    freshFetchBlock.indexOf("recordPaidFetchWindowSaturationMutation"),
  "Every returned provider item must become durable before a saturated window is recorded.",
);
assert.match(freshFetchBlock, /if \(saturated\)[\s\S]*recordPaidFetchWindowSaturationMutation[\s\S]*else[\s\S]*recordPaidFetchWindowSuccessMutation/);
assert.match(
  readIngestionArchitectureSource(),
  /if \(input\.hasTerminalPermanentFailure\) return "terminal_permanent_failure"/,
  "explicit permanent media failures must be recorded as terminal instead of replaying forever",
);
const runnerSource = readIngestionArchitectureSource();
assert.match(
  runnerSource,
  /if \(input\.hasTerminalCanonicalDuplicateOutcome\)[\s\S]{0,120}return "terminal_canonical_duplicate"/,
  "a uniquely proven canonical duplicate must select its explicit terminal outcome before the legacy zero-event fallback",
);

function createDb(initialTables) {
  const tables = Object.fromEntries(
    Object.entries(initialTables).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]),
  );
  let nextId = 1;
  function rowsFor(name) {
    if (!tables[name]) tables[name] = [];
    return tables[name];
  }
  const db = {
    query(name) {
      let predicates = [];
      const builder = {
        withIndex(_indexName, apply) {
          const q = {
            eq(field, value) {
              predicates.push((row) => row[field] === value);
              return q;
            },
          };
          apply(q);
          return builder;
        },
        filter(apply) {
          const q = {
            field: (name) => ({ field: name }),
            eq: (fieldRef, value) => {
              predicates.push((row) => row[fieldRef.field] === value);
              return true;
            },
          };
          apply(q);
          return builder;
        },
        async unique() {
          const rows = rowsFor(name).filter((row) => predicates.every((fn) => fn(row)));
          assert.ok(rows.length <= 1, `Expected unique ${name} query, received ${rows.length}.`);
          return rows[0] ?? null;
        },
        async first() {
          return rowsFor(name).find((row) => predicates.every((fn) => fn(row))) ?? null;
        },
        async collect() {
          return rowsFor(name).filter((row) => predicates.every((fn) => fn(row)));
        },
        async take(limit) {
          return rowsFor(name)
            .filter((row) => predicates.every((fn) => fn(row)))
            .slice(0, limit);
        },
      };
      return builder;
    },
    async insert(name, value) {
      const row = { _id: `${name}-${nextId++}`, ...value };
      rowsFor(name).push(row);
      return row._id;
    },
    async patch(id, patch) {
      const row = Object.values(tables).flat().find((candidate) => candidate._id === id);
      assert.ok(row, `Missing row ${id}.`);
      Object.assign(row, patch);
    },
    async delete(id) {
      for (const rows of Object.values(tables)) {
        const index = rows.findIndex((row) => row._id === id);
        if (index >= 0) {
          rows.splice(index, 1);
          return;
        }
      }
      throw new Error(`Missing row ${id}.`);
    },
    async get(id) {
      return Object.values(tables).flat().find((row) => row._id === id) ?? null;
    },
  };
  return { db, tables };
}

const previousCronSecret = process.env.CRON_SECRET;
process.env.CRON_SECRET = "qa-durability-secret";
try {
  const horizonCutoffMs = Date.parse("2026-07-20T00:00:00.000Z");
  const mutationFetchStartedAt = Date.now() - 1_000;
  const checkpointBefore = mutationFetchStartedAt - 3_600_000;
  const { db, tables } = createDb({
    instagramPaidFetchControl: [
      {
        _id: "control-apify",
        key: "apify",
        backlogIndexReady: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    scrapedPosts: [
      {
        _id: "terminal-stale-blocker",
        handle: "source.one",
        postId: "terminal-post",
        blocksPaidFetch: true,
        processingStatus: "completed",
        processingOutcome: "receipt_complete",
      },
      {
        _id: "retryable-stale-blocker",
        handle: "source.one",
        postId: "retry-post",
        blocksPaidFetch: true,
        processingStatus: "retryable_failure",
        processingAttempts: 2,
      },
      {
        _id: "expired-processing-blocker",
        handle: "source.one",
        postId: "expired-post",
        blocksPaidFetch: true,
        processingStatus: "processing",
        processingAttempts: 1,
        processingLeaseOwner: "dead-owner",
        processingLeaseExpiresAt: mutationFetchStartedAt - 1,
      },
      {
        _id: "old-out-of-horizon-blocker",
        handle: "source.one",
        postId: "old-post",
        postedAtMs: horizonCutoffMs - 1,
        blocksPaidFetch: true,
        processingStatus: "pending",
      },
    ],
    instagramSources: [
      {
        _id: "source-one",
        handle: "source.one",
        role: "unknown",
        active: true,
        lastSuccessfulFetchThroughAt: checkpointBefore,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    ingestionCostReservations: [],
    ingestionDailyBudgets: [],
    instagramHandleFetchStates: [],
  });
  const ctx = { auth: { getUserIdentity: async () => null }, db };
  const common = {
    handle: "source.one",
    requestedResultsLimit: 5,
    fetchStartedAt: mutationFetchStartedAt,
    dayKey: "2026-07-27",
    dailyBudgetUsd: 0.05,
    maxChargeUsd: 0.04,
    horizonCutoffMs,
    attemptCooldownMs: 0,
    requestBoundaryVersion: 1,
    serviceSecret: "qa-durability-secret",
  };

  const firstClaim = await claimPaidFetchLease._handler(ctx, { ...common, owner: "owner-a" });
  assert.equal(firstClaim.claimed, true);
  assert.equal(
    tables.instagramSources[0].lastFetchAttemptAt,
    undefined,
    "claiming budget and a lease must not record a provider attempt before the network boundary",
  );
  assert.equal(
    tables.ingestionCostReservations[0].requestStartedAt,
    undefined,
    "boundary-aware claims must leave the budget reservation explicitly pre-request",
  );
  assert.equal(
    tables.scrapedPosts.filter((post) => post.blocksPaidFetch === true).length,
    0,
    "terminal, retryable, expired-lease, and out-of-horizon poison rows must all be reconciled before evaluating the paid-fetch gate",
  );
  assert.equal(
    tables.scrapedPosts.find((post) => post._id === "expired-processing-blocker").processingStatus,
    "retryable_failure",
  );
  assert.ok(
    tables.scrapedPosts.find((post) => post._id === "retryable-stale-blocker").processingRetryAt >
      mutationFetchStartedAt,
  );
  assert.equal(firstClaim.resultsLimit, 5);
  assert.equal(Date.parse(firstClaim.onlyPostsNewerThan), checkpointBefore - 5 * 60_000);
  const lostClaimAcknowledgementRetry = await claimPaidFetchLease._handler(ctx, {
    ...common,
    owner: "owner-a",
  });
  assert.equal(lostClaimAcknowledgementRetry.claimed, true);
  assert.equal(lostClaimAcknowledgementRetry.reason, "resumed_claim");
  assert.equal(lostClaimAcknowledgementRetry.reservationId, firstClaim.reservationId);
  assert.equal(
    tables.ingestionCostReservations.length,
    1,
    "a lost claim acknowledgement must resume the exact reservation without double spending",
  );
  const busyClaim = await claimPaidFetchLease._handler(ctx, { ...common, owner: "owner-b" });
  assert.deepEqual(busyClaim, { claimed: false, reason: "busy" });
  const releasedUnused = await releasePaidFetchLease._handler(ctx, {
    owner: "owner-a",
    requestStarted: false,
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(releasedUnused.chargedMicros, 0);
  assert.equal(releasedUnused.releasedMicros, 40_000);
  assert.equal(
    tables.instagramSources[0].lastFetchAttemptAt,
    undefined,
    "a claim released before transport starts must not create source cooldown",
  );

  const secondClaim = await claimPaidFetchLease._handler(ctx, { ...common, owner: "owner-b" });
  assert.equal(secondClaim.claimed, true);
  const requestReceipt = await markPaidFetchRequestStarted._handler(ctx, {
    handle: "source.one",
    owner: "owner-b",
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(requestReceipt.marked, true);
  assert.equal(
    tables.instagramSources[0].lastFetchAttemptAt,
    requestReceipt.requestStartedAt,
    "the source attempt receipt must appear exactly when provider execution begins",
  );
  assert.equal(
    tables.ingestionCostReservations.find((row) => row.owner === "owner-b").requestStartedAt,
    requestReceipt.requestStartedAt,
    "the budget reservation must durably record the same provider request boundary",
  );
  const saturated = await recordPaidFetchWindowSaturation._handler(ctx, {
    handle: "source.one",
    owner: "owner-b",
    rawItemCount: 5,
    serviceSecret: "qa-durability-secret",
  });
  assert.deepEqual(saturated, {
    recorded: true,
    nextResultsLimit: 10,
    hardBlocked: false,
    checkpointAdvanced: false,
  });
  assert.equal(tables.instagramSources[0].lastSuccessfulFetchThroughAt, checkpointBefore);
  assert.equal(tables.instagramPaidFetchControl[0].leaseWindowStatus, "saturated");
  await assert.rejects(
    recordPaidFetchWindowSuccess._handler(ctx, {
      handle: "source.one",
      owner: "owner-b",
      serviceSecret: "qa-durability-secret",
    }),
    /stale paid-fetch lease/i,
  );
  const charged = await releasePaidFetchLease._handler(ctx, {
    owner: "owner-b",
    requestStarted: true,
    actualChargeUsd: 0.01,
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(charged.chargedMicros, 10_000);
  assert.equal(charged.releasedMicros, 30_000);

  const thirdClaim = await claimPaidFetchLease._handler(ctx, { ...common, owner: "owner-c" });
  assert.equal(thirdClaim.claimed, true);
  assert.equal(thirdClaim.resultsLimit, 10, "Continuation state must increase the next bounded window.");
  await markPaidFetchRequestStarted._handler(ctx, {
    handle: "source.one",
    owner: "owner-c",
    serviceSecret: "qa-durability-secret",
  });
  const success = await recordPaidFetchWindowSuccess._handler(ctx, {
    handle: "source.one",
    owner: "owner-c",
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(success.checkpointAt, mutationFetchStartedAt);
  assert.equal(tables.instagramSources[0].lastSuccessfulFetchThroughAt, mutationFetchStartedAt);
  assert.equal(tables.instagramSources[0].continuationActive, false);
  await releasePaidFetchLease._handler(ctx, {
    owner: "owner-c",
    requestStarted: true,
    serviceSecret: "qa-durability-secret",
  });

  const exhausted = await claimPaidFetchLease._handler(ctx, { ...common, owner: "owner-d" });
  assert.equal(exhausted.claimed, false);
  assert.equal(exhausted.reason, "budget_exhausted");
  assert.equal(tables.ingestionDailyBudgets[0].chargedMicros, 50_000);
  assert.equal(tables.ingestionDailyBudgets[0].reservedMicros, 0);

  const targetedPostUrl = "https://www.instagram.com/p/targeted-direct-post/";
  const targetedFixture = createDb({
    instagramPaidFetchControl: [{
      _id: "targeted-control",
      key: "apify",
      backlogIndexReady: true,
      createdAt: 1,
      updatedAt: 1,
    }],
    instagramSources: [{
      _id: "targeted-source",
      handle: "source.direct",
      role: "venue",
      active: true,
      lastSuccessfulFetchThroughAt: checkpointBefore,
      createdAt: 1,
      updatedAt: 1,
    }],
    scrapedPosts: [{
      _id: "targeted-post",
      handle: "source.direct",
      postId: "targeted-post-id",
      instagramPostUrl: targetedPostUrl,
      blocksPaidFetch: false,
      processingStatus: "completed",
      processingOutcome: "receipt_complete",
    }],
    ingestionCostReservations: [],
    ingestionDailyBudgets: [],
    instagramHandleFetchStates: [],
  });
  const targetedCtx = { auth: { getUserIdentity: async () => null }, db: targetedFixture.db };
  const targetedClaim = await claimPaidFetchLease._handler(targetedCtx, {
    handle: "source.direct",
    owner: "targeted-owner",
    requestedResultsLimit: 1,
    fetchStartedAt: mutationFetchStartedAt,
    dayKey: "2026-07-28",
    dailyBudgetUsd: 0.01,
    maxChargeUsd: 0.01,
    attemptCooldownMs: 0,
    ignoreCheckpoint: true,
    requestBoundaryVersion: 1,
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(targetedClaim.claimed, true);
  await assert.rejects(
    releasePaidFetchLease._handler(targetedCtx, {
      owner: "targeted-owner",
      requestStarted: true,
      targetedPostResult: {
        handle: "source.direct",
        instagramPostUrl: targetedPostUrl,
        status: "persisted",
        scrapedPostId: "targeted-post",
      },
      serviceSecret: "qa-durability-secret",
    }),
    /durable provider-request receipt/u,
    "a caller-supplied requestStarted flag is not proof of provider transport",
  );
  await markPaidFetchRequestStarted._handler(targetedCtx, {
    handle: "source.direct",
    owner: "targeted-owner",
    serviceSecret: "qa-durability-secret",
  });
  await assert.rejects(
    releasePaidFetchLease._handler(targetedCtx, {
      owner: "targeted-owner",
      requestStarted: true,
      targetedPostResult: {
        handle: "source.direct",
        instagramPostUrl: "https://www.instagram.com/p/different-post/",
        status: "persisted",
        scrapedPostId: "targeted-post",
      },
      serviceSecret: "qa-durability-secret",
    }),
    /does not match the saved source document/u,
    "the targeted completion may only attest its exact persisted source document",
  );
  const targetedRelease = await releasePaidFetchLease._handler(targetedCtx, {
    owner: "targeted-owner",
    requestStarted: true,
    targetedPostResult: {
      handle: "source.direct",
      instagramPostUrl: targetedPostUrl,
      status: "persisted",
      scrapedPostId: "targeted-post",
    },
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(targetedRelease.chargedMicros, 10_000);
  assert.equal(targetedFixture.tables.instagramSources[0].lastFetchStatus, "targeted_post_completed");
  assert.equal(
    targetedFixture.tables.instagramSources[0].lastSuccessfulFetchThroughAt,
    checkpointBefore,
    "an exact-post recovery must not advance the complete-profile checkpoint",
  );
  assert.equal(targetedFixture.tables.ingestionDailyBudgets[0].chargedMicros, 10_000);

  const createPaidFetchCrashFixture = (handle) => {
    const fixture = createDb({
      instagramPaidFetchControl: [
        {
          _id: `control-${handle}`,
          key: "apify",
          backlogIndexReady: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      scrapedPosts: [],
      instagramSources: [
        { _id: `source-${handle}`, handle, active: true, createdAt: 1, updatedAt: 1 },
      ],
      ingestionCostReservations: [],
      ingestionDailyBudgets: [],
      instagramHandleFetchStates: [],
    });
    return {
      ...fixture,
      ctx: { auth: { getUserIdentity: async () => null }, db: fixture.db },
    };
  };

  const preBoundary = createPaidFetchCrashFixture("source.pre-boundary");
  const preBoundaryArgs = {
    ...common,
    handle: "source.pre-boundary",
    owner: "pre-boundary-owner-a",
    dayKey: "2026-07-29",
    attemptCooldownMs: 23 * 60 * 60_000,
  };
  const preBoundaryClaim = await claimPaidFetchLease._handler(preBoundary.ctx, preBoundaryArgs);
  assert.equal(preBoundaryClaim.claimed, true);
  assert.equal(preBoundary.tables.ingestionCostReservations[0].requestStartedAt, undefined);
  preBoundary.tables.instagramPaidFetchControl[0].leaseExpiresAt = Date.now() - 1;
  const preBoundaryRetry = await claimPaidFetchLease._handler(preBoundary.ctx, {
    ...preBoundaryArgs,
    owner: "pre-boundary-owner-b",
    fetchStartedAt: Date.now(),
  });
  assert.equal(preBoundaryRetry.claimed, true, "a pre-boundary crash may safely retry");
  assert.equal(preBoundary.tables.ingestionCostReservations[0].status, "released");
  assert.equal(preBoundary.tables.ingestionCostReservations[0].chargedMicros, 0);
  assert.equal(preBoundary.tables.ingestionCostReservations[0].releasedMicros, 40_000);
  assert.equal(preBoundary.tables.ingestionDailyBudgets[0].chargedMicros, 0);
  assert.equal(preBoundary.tables.ingestionDailyBudgets[0].releasedMicros, 40_000);
  assert.equal(
    preBoundary.tables.instagramSources[0].lastFetchAttemptAt,
    undefined,
    "a pre-transport crash must not create a false provider cooldown receipt",
  );
  await releasePaidFetchLease._handler(preBoundary.ctx, {
    owner: "pre-boundary-owner-b",
    requestStarted: false,
    serviceSecret: "qa-durability-secret",
  });

  const postBoundary = createPaidFetchCrashFixture("source.post-boundary");
  const postBoundaryArgs = {
    ...common,
    handle: "source.post-boundary",
    owner: "post-boundary-owner-a",
    dayKey: "2026-07-30",
    attemptCooldownMs: 23 * 60 * 60_000,
  };
  assert.equal(
    (await claimPaidFetchLease._handler(postBoundary.ctx, postBoundaryArgs)).claimed,
    true,
  );
  await markPaidFetchRequestStarted._handler(postBoundary.ctx, {
    handle: "source.post-boundary",
    owner: "post-boundary-owner-a",
    serviceSecret: "qa-durability-secret",
  });
  const sameOwnerRetry = await claimPaidFetchLease._handler(postBoundary.ctx, postBoundaryArgs);
  assert.equal(sameOwnerRetry.claimed, false);
  assert.equal(sameOwnerRetry.reason, "recent_provider_attempt");
  assert.equal(postBoundary.tables.ingestionCostReservations.length, 1);
  postBoundary.tables.instagramPaidFetchControl[0].leaseExpiresAt = Date.now() - 1;
  const postBoundaryRetry = await claimPaidFetchLease._handler(postBoundary.ctx, {
    ...postBoundaryArgs,
    owner: "post-boundary-owner-b",
    fetchStartedAt: Date.now(),
  });
  assert.equal(postBoundaryRetry.claimed, false);
  assert.equal(postBoundaryRetry.reason, "recent_provider_attempt");
  assert.equal(
    postBoundary.tables.ingestionCostReservations.length,
    1,
    "a post-boundary crash must not create a second paid reservation inside cooldown",
  );
  assert.equal(postBoundary.tables.ingestionCostReservations[0].status, "reconciled");
  assert.equal(postBoundary.tables.ingestionDailyBudgets[0].chargedMicros, 40_000);
  assert.equal(postBoundary.tables.ingestionDailyBudgets[0].reservedMicros, 0);

  const boundaryAwareFinalize = createPaidFetchCrashFixture("source.boundary-aware-finalize");
  const boundaryAwareFinalizeArgs = {
    ...common,
    handle: "source.boundary-aware-finalize",
    owner: "boundary-aware-finalize-owner",
    dayKey: "2026-07-30-finalize",
  };
  assert.equal(
    (await claimPaidFetchLease._handler(boundaryAwareFinalize.ctx, boundaryAwareFinalizeArgs)).claimed,
    true,
  );
  await markPaidFetchRequestStarted._handler(boundaryAwareFinalize.ctx, {
    handle: boundaryAwareFinalizeArgs.handle,
    owner: boundaryAwareFinalizeArgs.owner,
    serviceSecret: "qa-durability-secret",
  });
  const provenNoTransportRelease = await releasePaidFetchLease._handler(
    boundaryAwareFinalize.ctx,
    {
      owner: boundaryAwareFinalizeArgs.owner,
      requestStarted: false,
      serviceSecret: "qa-durability-secret",
    },
  );
  assert.equal(
    provenNoTransportRelease.chargedMicros,
    0,
    "a surviving boundary-aware worker must retract a marker when transport was never invoked",
  );
  assert.equal(provenNoTransportRelease.releasedMicros, 40_000);
  assert.equal(
    boundaryAwareFinalize.tables.instagramSources[0].lastFetchAttemptAt,
    undefined,
    "marker retraction must remove the false source cooldown receipt",
  );
  assert.equal(
    boundaryAwareFinalize.tables.instagramSources[0].lastFetchStatus,
    "preflight_released",
  );

  const legacyBridge = createPaidFetchCrashFixture("source.legacy-bridge");
  const legacyClaim = await claimPaidFetchLease._handler(legacyBridge.ctx, {
    ...common,
    handle: "source.legacy-bridge",
    owner: "legacy-owner",
    dayKey: "2026-07-31",
    attemptCooldownMs: 0,
    requestBoundaryVersion: undefined,
  });
  assert.equal(legacyClaim.claimed, true);
  assert.equal(
    typeof legacyBridge.tables.instagramSources[0].lastFetchAttemptAt,
    "number",
    "older web images must retain a conservative source-level cooldown receipt",
  );
  assert.equal(
    legacyBridge.tables.ingestionCostReservations[0].requestStartedAt,
    legacyBridge.tables.instagramSources[0].lastFetchAttemptAt,
    "older web claims must remain crash-conservative during mixed-version rollout",
  );
  const legacyPreflightRelease = await releasePaidFetchLease._handler(legacyBridge.ctx, {
    owner: "legacy-owner",
    requestStarted: false,
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(legacyPreflightRelease.chargedMicros, 0);
  assert.equal(legacyPreflightRelease.releasedMicros, 40_000);
  assert.equal(
    legacyBridge.tables.instagramSources[0].lastFetchAttemptAt,
    undefined,
    "an older web caller's clean preflight release must remove its conservative claim receipt",
  );
  assert.equal(legacyBridge.tables.instagramSources[0].lastFetchStatus, "preflight_released");

  const legacyCrashBridge = createPaidFetchCrashFixture("source.legacy-crash");
  const legacyCrashArgs = {
    ...common,
    handle: "source.legacy-crash",
    owner: "legacy-crash-owner",
    dayKey: "2026-08-01",
    attemptCooldownMs: 23 * 60 * 60_000,
    requestBoundaryVersion: undefined,
  };
  assert.equal((await claimPaidFetchLease._handler(legacyCrashBridge.ctx, legacyCrashArgs)).claimed, true);
  legacyCrashBridge.tables.instagramPaidFetchControl[0].leaseExpiresAt = Date.now() - 1;
  const afterWebCutoverRetry = await claimPaidFetchLease._handler(legacyCrashBridge.ctx, {
    ...legacyCrashArgs,
    owner: "boundary-aware-owner-after-cutover",
    requestBoundaryVersion: 1,
    fetchStartedAt: Date.now(),
  });
  assert.equal(afterWebCutoverRetry.claimed, false);
  assert.equal(afterWebCutoverRetry.reason, "recent_provider_attempt");
  assert.equal(legacyCrashBridge.tables.ingestionCostReservations.length, 1);
  assert.equal(legacyCrashBridge.tables.ingestionCostReservations[0].status, "reconciled");
  assert.equal(legacyCrashBridge.tables.ingestionDailyBudgets[0].chargedMicros, 40_000);

  const nPlusOneOldPosts = [
    ...Array.from({ length: 101 }, (_, index) => ({
      _id: `old-blocker-${index}`,
      handle: "source.n1",
      postId: `old-post-${index}`,
      postedAtMs: horizonCutoffMs - index - 1,
      blocksPaidFetch: true,
      processingStatus: "pending",
    })),
    {
      _id: "unrelated-inactive-blocker",
      handle: "inactive.source",
      postId: "unrelated-post",
      postedAtMs: horizonCutoffMs + 1,
      blocksPaidFetch: true,
      processingStatus: "pending",
    },
  ];
  const { db: nPlusOneDb, tables: nPlusOneTables } = createDb({
    instagramPaidFetchControl: [
      { _id: "control-apify-n1", key: "apify", backlogIndexReady: true, createdAt: 1, updatedAt: 1 },
    ],
    scrapedPosts: nPlusOneOldPosts,
    instagramSources: [
      { _id: "source-n1", handle: "source.n1", active: true, createdAt: 1, updatedAt: 1 },
    ],
    ingestionCostReservations: [],
    ingestionDailyBudgets: [],
    instagramHandleFetchStates: [],
  });
  const nPlusOneCtx = { auth: { getUserIdentity: async () => null }, db: nPlusOneDb };
  const nPlusOneArgs = {
    ...common,
    handle: "source.n1",
    owner: "owner-n1",
    dayKey: "2026-07-28",
  };
  const maintenanceBatch = await claimPaidFetchLease._handler(nPlusOneCtx, nPlusOneArgs);
  assert.equal(maintenanceBatch.claimed, false);
  assert.equal(maintenanceBatch.reason, "backlog_maintenance_incomplete");
  assert.equal(
    nPlusOneTables.scrapedPosts.filter(
      (post) => post.handle === "source.n1" && post.blocksPaidFetch,
    ).length,
    1,
    "the first bounded mutation should leave exactly the N+1 row for same-step maintenance",
  );
  const nPlusOneClaim = await claimPaidFetchLease._handler(nPlusOneCtx, nPlusOneArgs);
  assert.equal(nPlusOneClaim.claimed, true);
  assert.equal(
    nPlusOneTables.scrapedPosts.some(
      (post) => post.handle === "source.n1" && post.blocksPaidFetch,
    ),
    false,
  );
  assert.equal(
    nPlusOneTables.scrapedPosts.some(
      (post) => post.handle === "inactive.source" && post.blocksPaidFetch,
    ),
    true,
    "an unrelated inactive source may retain backlog without starving this handle's paid fetch",
  );

  const { db: mediaRefreshDb, tables: mediaRefreshTables } = createDb({
    scrapedPosts: [
      {
        _id: "terminal-media-post",
        handle: "source.media",
        postId: "post-media",
        username: "source.media",
        instagramPostUrl: "https://www.instagram.com/p/post-media/",
        imageUrls: ["https://example.com/expired.jpg"],
        sourceRevision: 4,
        blocksPaidFetch: false,
        processingStatus: "completed",
        processingOutcome: "terminal_permanent_failure",
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
  const mediaRefreshCtx = { auth: { getUserIdentity: async () => null }, db: mediaRefreshDb };
  await assert.rejects(
    upsertManyByHandle._handler(mediaRefreshCtx, {
      handle: "source.media",
      posts: Array.from(
        { length: MAX_SCRAPED_POST_UPSERT_BATCH_SIZE + 1 },
        (_, index) => ({
          handle: "source.media",
          imageUrls: [],
          instagramPostUrl: `https://www.instagram.com/p/batch-${index}/`,
          postId: `batch-${index}`,
          username: "source.media",
        }),
      ),
      serviceSecret: "qa-durability-secret",
    }),
    /upsert batch exceeds the safe limit/i,
    "A direct caller cannot bypass the established 25-post persistence batch.",
  );
  await upsertManyByHandle._handler(mediaRefreshCtx, {
    handle: "source.media",
    posts: [
      {
        handle: "source.media",
        postId: "post-media",
        username: "source.media",
        instagramPostUrl: "https://www.instagram.com/p/post-media/",
        imageUrls: ["https://example.com/current.jpg"],
      },
    ],
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(mediaRefreshTables.scrapedPosts[0].processingStatus, "pending");
  assert.equal(mediaRefreshTables.scrapedPosts[0].processingOutcome, undefined);
  assert.equal(mediaRefreshTables.scrapedPosts[0].blocksPaidFetch, true);
  assert.equal(mediaRefreshTables.scrapedPosts[0].sourceRevision, 5);

  await upsertManyByHandle._handler(mediaRefreshCtx, {
    handle: "source.media",
    posts: [
      {
        handle: "source.media",
        postId: "post-media",
        username: "source.media",
        instagramPostUrl: "https://instagram.com/p/post-media/?utm_source=qa",
        imageUrls: ["https://example.com/current.jpg"],
      },
    ],
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(
    mediaRefreshTables.scrapedPosts[0].sourceRevision,
    5,
    "a raw Instagram URL variant with the same canonical identity must not invalidate the source",
  );
  assert.equal(
    mediaRefreshTables.scrapedPosts[0].normalizedInstagramPostUrl,
    "https://www.instagram.com/p/post-media/",
  );

  await assert.rejects(
    upsertManyByHandle._handler(mediaRefreshCtx, {
      handle: "source.media",
      posts: [
        {
          handle: "source.media",
          postId: "post-media",
          username: "different.account",
          instagramPostUrl: "https://www.instagram.com/p/post-media/",
          imageUrls: ["https://example.com/current.jpg"],
        },
      ],
      serviceSecret: "qa-durability-secret",
    }),
    /source identity must match/i,
    "a provider row from another username must not replace or reuse this handle's durable source",
  );
  await assert.rejects(
    upsertManyByHandle._handler(mediaRefreshCtx, {
      handle: "source.media",
      posts: [
        {
          handle: "source.media",
          postId: "post-media",
          username: "source.media",
          instagramPostUrl: "https://www.instagram.com/p/different-shortcode/",
          imageUrls: ["https://example.com/current.jpg"],
        },
      ],
      serviceSecret: "qa-durability-secret",
    }),
    /durable identity cannot change/i,
    "a stable post ID must not be rebound to a materially different Instagram URL",
  );
  await assert.rejects(
    upsertManyByHandle._handler(mediaRefreshCtx, {
      handle: "source.media",
      posts: [
        {
          handle: "source.media",
          postId: "different-post-id",
          username: "source.media",
          instagramPostUrl: "https://www.instagram.com/p/post-media/",
          imageUrls: ["https://example.com/current.jpg"],
        },
      ],
      serviceSecret: "qa-durability-secret",
    }),
    /durable identity cannot change/i,
    "a stable Instagram URL must not be rebound to a different post ID",
  );
  await assert.rejects(
    upsertManyByHandle._handler(mediaRefreshCtx, {
      handle: "different.source",
      posts: [
        {
          handle: "different.source",
          postId: "post-media",
          username: "different.source",
          instagramPostUrl: "https://www.instagram.com/p/post-media/",
          imageUrls: ["https://example.com/current.jpg"],
        },
      ],
      serviceSecret: "qa-durability-secret",
    }),
    /durable identity cannot change/i,
    "a globally unique post must not be rebound to a different source handle",
  );
  assert.equal(
    mediaRefreshTables.scrapedPosts[0].sourceRevision,
    5,
    "rejected source-identity drift must leave the durable revision unchanged",
  );

  const makeGroundedEvent = ({
    campaign = false,
    handle,
    id,
    postId,
  }) => ({
    _id: id,
    artists: [],
    canonicalSourceUrl: `https://www.instagram.com/p/${postId}/`,
    createdAt: 1,
    date: "2026-08-29",
    eventType: "music",
    instagramPostId: postId,
    instagramPostUrl: `https://www.instagram.com/p/${postId}/`,
    ...(campaign
      ? { moderationNote: "[cross_post_campaign_primary:v1] reviewed" }
      : {}),
    normalizedFieldsJson: JSON.stringify({
      sourceGroundingInstagramHandle: handle,
    }),
    normalizedInstagramPostUrl: `https://www.instagram.com/p/${postId}/`,
    publicationPolicyVersion: 1,
    publicationReason: "grounded",
    publicationState: "publishable",
    status: "approved",
    title: id,
    updatedAt: 1,
    venue: "QA Venue",
  });
  const directPost = {
    _id: "source-revision-direct-post",
    altText: "Old alt text",
    blocksPaidFetch: false,
    caption: "Old caption",
    createdAt: 1,
    handle: "source.revision.direct",
    imageUrls: [],
    instagramPostUrl: "https://www.instagram.com/p/revision-direct/",
    postId: "revision-direct",
    postedAt: "2026-08-20T18:00:00.000Z",
    processingOutcome: "receipt_complete",
    processingStatus: "completed",
    sourceRevision: 3,
    updatedAt: 1,
    username: "source.revision.direct",
  };
  const directEvent = makeGroundedEvent({
    handle: directPost.handle,
    id: "source-revision-direct-event",
    postId: directPost.postId,
  });
  const campaignEvent = makeGroundedEvent({
    campaign: true,
    handle: directPost.handle,
    id: "source-revision-campaign-event",
    postId: directPost.postId,
  });
  const { db: directDb, tables: directTables } = createDb({
    events: [directEvent, campaignEvent],
    scrapedPosts: [directPost],
  });
  const directCtx = { auth: { getUserIdentity: async () => null }, db: directDb };
  await upsertManyByHandle._handler(directCtx, {
    handle: directPost.handle,
    posts: [{
      altText: directPost.altText,
      caption: "Edited caption",
      handle: directPost.handle,
      imageUrls: [],
      instagramPostUrl: directPost.instagramPostUrl,
      postId: directPost.postId,
      postedAt: directPost.postedAt,
      username: directPost.username,
    }],
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(directTables.scrapedPosts[0].sourceRevision, 4);
  assert.equal(directTables.events[0].publicationState, "pending_verification");
  assert.equal(
    directTables.events[0].publicationReason,
    SOURCE_REVISION_PUBLICATION_INVALIDATION_REASON,
    "A direct-event-only legacy grounding must be hidden when its source revision advances.",
  );
  assert.equal(
    directTables.events[1].publicationState,
    "publishable",
    "Audited campaign grounding is immutable and must ignore mutable scraped-post edits.",
  );
  directTables.events[0].publicationState = "publishable";
  directTables.events[0].publicationReason = "grounded-again";
  await upsertManyByHandle._handler(directCtx, {
    handle: directPost.handle,
    posts: [{
      altText: directPost.altText,
      caption: "Edited caption",
      handle: directPost.handle,
      imageUrls: [],
      instagramPostUrl: directPost.instagramPostUrl,
      postId: directPost.postId,
      postedAt: "2026-08-20T20:00:00+02:00",
      username: directPost.username,
    }],
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(directTables.scrapedPosts[0].sourceRevision, 4);
  assert.equal(directTables.scrapedPosts[0].postedAt, directPost.postedAt,
    "an equivalent timestamp must preserve the source fingerprint and paid analysis revision");
  assert.equal(
    directTables.events[0].publicationState,
    "publishable",
    "An unchanged scrape must not invalidate linked event publication.",
  );

  const provenancePost = {
    ...directPost,
    _id: "source-revision-provenance-post",
    handle: "source.revision.provenance",
    instagramPostUrl: "https://www.instagram.com/p/revision-provenance/",
    postId: "revision-provenance",
    sourceRevision: 7,
    username: "source.revision.provenance",
  };
  const provenanceEvents = [
    "source-revision-occurrence-event",
    "source-revision-link-event",
    "source-revision-receipt-event",
  ].map((id) => ({
    _id: id,
    artists: [],
    createdAt: 1,
    date: "2026-08-29",
    eventType: "music",
    publicationPolicyVersion: 1,
    publicationReason: "grounded",
    publicationState: "publishable",
    status: "approved",
    title: id,
    updatedAt: 1,
    venue: "QA Venue",
  }));
  const provenanceSourceIdentity = "instagram:source.revision.provenance:revision-provenance";
  const { db: provenanceDb, tables: provenanceTables } = createDb({
    events: provenanceEvents,
    instagramEventSources: [{
      _id: "source-revision-link",
      canonicalSourceUrl: provenancePost.instagramPostUrl,
      eventId: provenanceEvents[1]._id,
      instagramPostId: provenancePost.postId,
      instagramPostUrl: provenancePost.instagramPostUrl,
      linkedAt: 1,
      sourceFingerprint: "source-revision-fingerprint",
      sourceHandle: provenancePost.handle,
      sourceIdentity: provenanceSourceIdentity,
      sourceOccurrenceKey: "source-revision-key",
      updatedAt: 1,
    }],
    instagramSourceOccurrenceReceipts: [{
      _id: "source-revision-receipt",
      createdAt: 1,
      deferredChildCount: 0,
      deferredChildKeys: [],
      expectedKeys: ["source-revision-key"],
      expectedOccurrences: [{
        artists: [],
        date: "2026-08-29",
        key: "source-revision-key",
        title: "Receipt representative",
        venue: "QA Venue",
      }],
      satisfiedKeys: ["source-revision-key"],
      satisfiedOccurrences: [{
        eventId: provenanceEvents[2]._id,
        key: "source-revision-key",
      }],
      sourceFingerprint: "source-revision-fingerprint",
      sourceIdentity: provenanceSourceIdentity,
      updatedAt: 1,
    }],
    scrapedPosts: [provenancePost],
    sourceOccurrences: [{
      _id: "source-revision-occurrence",
      canonicalEventId: provenanceEvents[0]._id,
      sourceDocumentId: provenancePost._id,
      sourceIdentity: provenanceSourceIdentity,
    }],
  });
  await upsertManyByHandle._handler(
    { auth: { getUserIdentity: async () => null }, db: provenanceDb },
    {
      handle: provenancePost.handle,
      posts: [{
        caption: "Edited provenance caption",
        handle: provenancePost.handle,
        imageUrls: [],
        instagramPostUrl: provenancePost.instagramPostUrl,
        postId: provenancePost.postId,
        postedAt: provenancePost.postedAt,
        username: provenancePost.username,
      }],
      serviceSecret: "qa-durability-secret",
    },
  );
  assert.deepEqual(
    provenanceTables.events.map((event) => event.publicationState),
    ["pending_verification", "pending_verification", "pending_verification"],
    "Occurrence, provenance-link, and receipt representatives must all fail closed together.",
  );

  const overflowPosts = [0, 1].map((index) => ({
    ...directPost,
    _id: `source-revision-overflow-post-${index}`,
    caption: `Old overflow caption ${index}`,
    handle: "source.revision.overflow",
    instagramPostUrl: `https://www.instagram.com/p/revision-overflow-${index}/`,
    postId: `revision-overflow-${index}`,
    username: "source.revision.overflow",
  }));
  const overflowEvents = overflowPosts.flatMap((post, postIndex) =>
    Array.from(
      { length: MAX_SOURCE_REVISION_PUBLICATION_INVALIDATION_EVENTS / 2 + 1 },
      (_, eventIndex) =>
        makeGroundedEvent({
          handle: post.handle,
          id: `source-revision-overflow-event-${postIndex}-${eventIndex}`,
          postId: post.postId,
        }),
    ),
  );
  const { db: overflowDb, tables: overflowTables } = createDb({
    events: overflowEvents,
    scrapedPosts: overflowPosts,
  });
  await assert.rejects(
    upsertManyByHandle._handler(
      { auth: { getUserIdentity: async () => null }, db: overflowDb },
      {
        handle: overflowPosts[0].handle,
        posts: overflowPosts.map((post, index) => ({
          caption: `Edited overflow caption ${index}`,
          handle: post.handle,
          imageUrls: [],
          instagramPostUrl: post.instagramPostUrl,
          postId: post.postId,
          postedAt: post.postedAt,
          username: post.username,
        })),
        serviceSecret: "qa-durability-secret",
      },
    ),
    /event union exceeds its hard bound/i,
    "The invalidation event cap must apply across the complete multi-post mutation.",
  );
  assert.deepEqual(
    overflowTables.scrapedPosts.map((post) => [post.caption, post.sourceRevision]),
    overflowPosts.map((post) => [post.caption, post.sourceRevision]),
    "Union overflow must fail before any scraped-post revision is written.",
  );
  assert.equal(
    overflowTables.events.every((event) => event.publicationState === "publishable"),
    true,
    "Union overflow must fail before any event publication state is patched.",
  );

  const readBudgetPostCount = 5;
  const readBudgetRowsPerPost = 60;
  assert.ok(
    readBudgetPostCount * readBudgetRowsPerPost * 4 >
      MAX_SOURCE_REVISION_PUBLICATION_INVALIDATION_REFERENCE_READS,
  );
  const readBudgetPosts = Array.from(
    { length: readBudgetPostCount },
    (_, index) => ({
      ...directPost,
      _id: `source-revision-read-budget-post-${index}`,
      caption: `Old read-budget caption ${index}`,
      handle: "source.revision.readbudget",
      instagramPostUrl: `https://www.instagram.com/p/revision-read-budget-${index}/`,
      postId: `revision-read-budget-${index}`,
      username: "source.revision.readbudget",
    }),
  );
  const readBudgetEvents = readBudgetPosts.flatMap((post, postIndex) =>
    Array.from({ length: readBudgetRowsPerPost }, (_, eventIndex) =>
      makeGroundedEvent({
        handle: "unrelated.source",
        id: `source-revision-read-budget-event-${postIndex}-${eventIndex}`,
        postId: post.postId,
      }),
    ),
  );
  const { db: readBudgetDb, tables: readBudgetTables } = createDb({
    events: readBudgetEvents,
    scrapedPosts: readBudgetPosts,
  });
  await assert.rejects(
    upsertManyByHandle._handler(
      { auth: { getUserIdentity: async () => null }, db: readBudgetDb },
      {
        handle: readBudgetPosts[0].handle,
        posts: readBudgetPosts.map((post, index) => ({
          caption: `Edited read-budget caption ${index}`,
          handle: post.handle,
          imageUrls: [],
          instagramPostUrl: post.instagramPostUrl,
          postId: post.postId,
          postedAt: post.postedAt,
          username: post.username,
        })),
        serviceSecret: "qa-durability-secret",
      },
    ),
    /reference read budget was exceeded/i,
    "Filtered collisions must not bypass the aggregate bounded-read budget.",
  );
  assert.deepEqual(
    readBudgetTables.scrapedPosts.map((post) => [post.caption, post.sourceRevision]),
    readBudgetPosts.map((post) => [post.caption, post.sourceRevision]),
    "Read-budget overflow must fail before any source revision write.",
  );

  const { db: analysisDb, tables: analysisTables } = createDb({
    scrapedPosts: [
      {
        _id: "saved-post-one",
        handle: "source.one",
        postId: "post-one",
        instagramPostUrl: "https://www.instagram.com/p/post-one/",
        sourceRevision: 3,
        processingStatus: "processing",
        processingLeaseOwner: "analysis-owner",
        processingLeaseExpiresAt: Date.now() + 60_000,
      },
    ],
    ingestionDailyBudgets: [],
  });
  const analysisCtx = { auth: { getUserIdentity: async () => null }, db: analysisDb };
  const analysisArgs = {
    handle: "source.one",
    postId: "post-one",
    owner: "analysis-owner",
    sourceRevision: 3,
    resultJson: JSON.stringify({ date: "2026-07-28", title: "Durable analysis" }),
    model: "qa-model",
    inputTokens: 10,
    outputTokens: 20,
    totalTokens: 30,
    serviceSecret: "qa-durability-secret",
  };
  const startArgs = {
    handle: "source.one",
    postId: "post-one",
    owner: "analysis-owner",
    sourceRevision: 3,
    protocol: "qa-protocol-v1",
    budgetDayKey: "2026-07-28",
    dailyRequestLimit: 2,
    serviceSecret: "qa-durability-secret",
  };
  assert.equal(
    (await markOpenAiAnalysisAttemptStarted._handler(analysisCtx, startArgs)).recorded,
    true,
  );
  assert.equal(analysisTables.ingestionDailyBudgets[0].chargedMicros, 1);
  const activeAnalysis = structuredClone(analysisTables.scrapedPosts[0]);
  for (const owner of ["concurrent-owner", startArgs.owner]) {
    assert.deepEqual(await claimProcessing._handler(analysisCtx, {
      handle: startArgs.handle, owner, scrapedPostId: activeAnalysis._id,
      expectedSourceRevision: 3, serviceSecret: process.env.CRON_SECRET,
    }), { claimed: false, reason: "busy" });
    assert.deepEqual(analysisTables.scrapedPosts[0], activeAnalysis);
  }
  assert.deepEqual(
    await markOpenAiAnalysisAttemptStarted._handler(analysisCtx, startArgs),
    { recorded: false, reason: "already_started" },
    "a repeated start marker must not create a second daily charge",
  );
  assert.equal(analysisTables.ingestionDailyBudgets[0].chargedMicros, 1);
  assert.deepEqual(await recordOpenAiAnalysis._handler(analysisCtx, analysisArgs), {
    recorded: true,
    reason: "recorded",
  });
  assert.equal(analysisTables.scrapedPosts[0].analysisRevision, 3);
  assert.equal(analysisTables.scrapedPosts[0].analysisTotalTokens, 30);
  assert.deepEqual(await recordOpenAiAnalysis._handler(analysisCtx, analysisArgs), {
    recorded: false,
    reason: "already_recorded",
  });
  analysisTables.scrapedPosts[0].analysisResultJson = "not-json";
  assert.deepEqual(await recordOpenAiAnalysis._handler(analysisCtx, analysisArgs), {
    recorded: true,
    reason: "recorded",
  });
  assert.deepEqual(JSON.parse(analysisTables.scrapedPosts[0].analysisResultJson), {
    date: "2026-07-28",
    title: "Durable analysis",
  });
  await assert.rejects(
    recordOpenAiAnalysis._handler(analysisCtx, { ...analysisArgs, resultJson: "not-json" }),
    /json/i,
  );
  analysisTables.scrapedPosts[0].sourceRevision = 4;
  await assert.rejects(
    recordOpenAiAnalysis._handler(analysisCtx, analysisArgs),
    /stale processing fence/i,
  );
  analysisTables.scrapedPosts[0].processingLeaseExpiresAt = Date.now() - 1;
  await assert.rejects(
    recordOpenAiAnalysis._handler(analysisCtx, { ...analysisArgs, sourceRevision: 4 }),
    /stale processing fence/i,
  );

  const retryStartedAt = Date.now();
  const { db: retryDb, tables: retryTables } = createDb({
    scrapedPosts: [
      {
        _id: "saved-post-retry",
        handle: "source.retry",
        postId: "post-retry",
        instagramPostUrl: "https://www.instagram.com/p/post-retry/",
        sourceRevision: 2,
        processingStatus: "processing",
        processingAttempts: 3,
        processingLeaseOwner: "retry-owner",
        processingLeaseExpiresAt: retryStartedAt + 60_000,
        blocksPaidFetch: true,
      },
    ],
  });
  const retryCtx = { auth: { getUserIdentity: async () => null }, db: retryDb };
  await recordProcessingResult._handler(retryCtx, {
    handle: "source.retry",
    postId: "post-retry",
    status: "retryable_failure",
    outcome: "processing_exception",
    error: "transient failure",
    owner: "retry-owner",
    sourceRevision: 2,
    serviceSecret: "qa-durability-secret",
  });
  const retryPost = retryTables.scrapedPosts[0];
  assert.equal(retryPost.blocksPaidFetch, false);
  assert.ok(retryPost.processingRetryAt > retryStartedAt);
  assert.deepEqual(
    await getBacklogStateByHandle._handler(retryCtx, {
      handle: "source.retry",
      horizonCutoffMs: retryStartedAt - 10 * 24 * 60 * 60_000,
      serviceSecret: "qa-durability-secret",
    }),
    { actionable: 0, busy: 0, total: 1 },
    "circuit-delayed retryable rows must not block a fresh fetch for the same handle",
  );
  assert.deepEqual(
    await claimProcessing._handler(retryCtx, {
      handle: "source.retry",
      postId: "post-retry",
      owner: "next-owner",
      serviceSecret: "qa-durability-secret",
    }),
    {
      claimed: false,
      reason: "deferred",
      retryAt: retryPost.processingRetryAt,
    },
  );
  retryPost.processingRetryAt = Date.now() - 1;
  const dueClaim = await claimProcessing._handler(retryCtx, {
    handle: "source.retry",
    postId: "post-retry",
    owner: "next-owner",
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(dueClaim.claimed, true);
  assert.equal(retryPost.blocksPaidFetch, true);
  assert.equal(retryPost.processingRetryAt, undefined);

  for (const instagramPostUrl of ["https://www.instagram.com/reel/abc/", "https://instagram.com/p/abc/?igsh=fixture"]) {
    const handle = "saved_url";
    const saved = {
      _id: "saved-url", handle, username: handle, postId: "abc", instagramPostUrl, createdAt: 100,
      sourceRevision: 2, processingStatus: "pending", imageUrls: [], caption: "Synthetic announcement",
    };
    const { db: savedDb, tables: savedTables } = createDb({ scrapedPosts: [saved] });
    const row = savedTables.scrapedPosts[0];
    const posts = await loadScrapedPostsByIds({
      query: async () => [structuredClone(saved)],
    }, [saved._id], process.env.CRON_SECRET);
    assert.equal(posts[0].instagramPostUrl, "https://www.instagram.com/p/abc/");
    const receipt = {
      sourceIdentity: buildSourceOccurrenceIdentity(posts[0]), sourceFingerprint: buildSourceOccurrenceFingerprint(posts[0]),
      expectedKeys: ["event"], satisfiedKeys: ["event"], satisfiedOccurrences: [{ key: "event", eventId: "abc-1" }],
      deferredChildCount: 0, deferredChildKeys: [],
    };
    let writes = 0;
    const processSaved = async (exact) => processLoadedPostsForHandle({
      client: {
        query: async (name) => name === "events:getInstagramSourceOccurrenceReceipt" ? receipt : [],
        mutation: async (name, args) => {
          assert.equal(args.scrapedPostId, saved._id);
          assert.equal(args.instagramPostUrl, instagramPostUrl);
          if (name === "scrapedPosts:claimProcessing") {
            assert.equal(args.expectedSourceRevision, 2);
            return claimProcessing._handler({ db: savedDb }, args);
          }
          assert.equal(name, "scrapedPosts:recordProcessingResult");
          writes++;
          return recordProcessingResult._handler({ db: savedDb }, args);
        },
      },
      handle, posts, summary: createEmptyHandleSummary(handle), seenSourceKeys: [],
      canonicalVenueNamesByHandle: {}, configuredVenueNamesByHandle: {}, venueNameOverridesByHandle: {},
      serviceSecret: process.env.CRON_SECRET, workOwner: "fixture",
      ...(exact ? { scrapedPostId: saved._id, expectedSourceRevision: 2 } : {}),
    });
    row.sourceRevision = 3;
    await processSaved(false);
    assert.equal(row.processingStatus, "pending");
    assert.equal(writes, 0);
    row.sourceRevision = 2;
    await processSaved(true);
    await processSaved(false);
    assert.equal(writes, 1);
    assert.equal(row.processingOutcome, "receipt_complete");
    assert.equal(row.processingAttempts, 1);
    assert.equal((await claimProcessing._handler({ db: savedDb }, {
      handle, scrapedPostId: saved._id, expectedSourceRevision: 1, owner: "stale", serviceSecret: process.env.CRON_SECRET,
    })).reason, "source_revision_mismatch");
  }

  const { db: duplicateDb, tables: duplicateTables } = createDb({
    scrapedPosts: [
      {
        _id: "duplicate-wrong-row",
        handle: "source.duplicate",
        postId: "duplicate-post",
        instagramPostUrl: "https://www.instagram.com/p/duplicate-post/",
        sourceRevision: 1,
        processingStatus: "pending",
        processingAttempts: 0,
        blocksPaidFetch: true,
      },
      {
        _id: "duplicate-exact-row",
        handle: "source.duplicate",
        postId: "duplicate-post",
        instagramPostUrl: "https://www.instagram.com/p/duplicate-post/",
        sourceRevision: 2,
        processingStatus: "pending",
        processingAttempts: 0,
        blocksPaidFetch: true,
      },
    ],
    mediaAssets: [
      {
        _id: "duplicate-media-asset",
        storageId: "duplicate-storage",
        url: "https://example.com/original.jpg",
        checksumSha256: "duplicate-checksum",
      },
    ],
    events: [],
    eventAuditLog: [],
    venues: [],
  });
  const duplicateCtx = { auth: { getUserIdentity: async () => null }, db: duplicateDb };
  assert.deepEqual(
    await claimProcessing._handler(duplicateCtx, {
      handle: "source.duplicate",
      scrapedPostId: "duplicate-exact-row",
      postId: "duplicate-post",
      instagramPostUrl: "https://www.instagram.com/p/duplicate-post/",
      owner: "duplicate-exact-owner",
      expectedSourceRevision: 1,
      serviceSecret: "qa-durability-secret",
    }),
    { claimed: false, reason: "source_revision_mismatch", sourceRevision: 2 },
    "an intervening upsert must be rejected before an older loaded payload can claim the row",
  );
  const exactDuplicateClaim = await claimProcessing._handler(duplicateCtx, {
    handle: "source.duplicate",
    scrapedPostId: "duplicate-exact-row",
    postId: "duplicate-post",
    instagramPostUrl: "https://www.instagram.com/p/duplicate-post/",
    owner: "duplicate-exact-owner",
    expectedSourceRevision: 2,
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(exactDuplicateClaim.claimed, true);
  assert.equal(duplicateTables.scrapedPosts[0].processingStatus, "pending");
  assert.equal(duplicateTables.scrapedPosts[1].processingStatus, "processing");
  const exactFence = {
    handle: "source.duplicate",
    scrapedPostId: "duplicate-exact-row",
    postId: "duplicate-post",
    instagramPostUrl: "https://www.instagram.com/p/duplicate-post/",
    owner: "duplicate-exact-owner",
    sourceRevision: 2,
  };
  await createEvent._handler(duplicateCtx, {
    title: "Exact duplicate-row event",
    date: "2026-08-15",
    venue: "Duplicate venue",
    artists: [],
    eventType: "other",
    instagramPostId: "duplicate-post",
    instagramPostUrl: "https://www.instagram.com/p/duplicate-post/",
    status: "pending",
    processingFence: exactFence,
    serviceSecret: "qa-durability-secret",
  });
  await refreshAndAttach._handler(duplicateCtx, {
    postId: "duplicate-post",
    instagramPostUrl: "https://www.instagram.com/p/duplicate-post/",
    assetId: "duplicate-media-asset",
    storageId: "duplicate-storage",
    url: "https://example.com/exact.jpg",
    actor: "qa-exact-fence",
    processingFence: exactFence,
  });
  assert.equal(
    duplicateTables.scrapedPosts[0].imageStorageId,
    undefined,
    "media fence must not mutate a legacy duplicate row",
  );
  assert.equal(duplicateTables.scrapedPosts[1].imageStorageId, "duplicate-storage");
  await recordProcessingResult._handler(duplicateCtx, {
    handle: "source.duplicate",
    scrapedPostId: "duplicate-exact-row",
    postId: "duplicate-post",
    instagramPostUrl: "https://www.instagram.com/p/duplicate-post/",
    status: "completed",
    outcome: "terminal_no_event",
    owner: "duplicate-exact-owner",
    sourceRevision: 2,
    serviceSecret: "qa-durability-secret",
  });
  assert.equal(duplicateTables.scrapedPosts[0].processingStatus, "pending");
  assert.equal(duplicateTables.scrapedPosts[1].processingStatus, "completed");
  assert.equal(duplicateTables.scrapedPosts[1].processingOutcome, "terminal_no_event");

  const now = Date.now();
  const cutoff = now - 10 * 24 * 60 * 60_000;
  const { db: reconcileDb, tables: reconcileTables } = createDb({
    scrapedPosts: [
      { _id: "retryable", processingStatus: "retryable_failure", processingAttempts: 2, blocksPaidFetch: true },
      { _id: "old-pending", processingStatus: "pending", postedAtMs: cutoff - 1, blocksPaidFetch: true },
      { _id: "expired", processingStatus: "processing", processingLeaseExpiresAt: now - 1, blocksPaidFetch: true },
      { _id: "active", processingStatus: "processing", processingLeaseExpiresAt: now + 60_000, blocksPaidFetch: true },
      { _id: "terminal", processingStatus: "completed", processingOutcome: "terminal_no_event", blocksPaidFetch: true },
      { _id: "recent", processingStatus: "pending", postedAtMs: cutoff + 1, blocksPaidFetch: true },
    ],
  });
  const reconcileCtx = { auth: { getUserIdentity: async () => null }, db: reconcileDb };
  assert.deepEqual(
    await reconcilePaidFetchFlags._handler(reconcileCtx, {
      ids: reconcileTables.scrapedPosts.map((post) => post._id),
      horizonCutoffMs: cutoff,
      serviceSecret: "qa-durability-secret",
    }),
    {
      scanned: 6,
      releasedTerminal: 1,
      releasedRetryable: 1,
      releasedOutOfHorizon: 1,
      releasedExpiredLease: 1,
    },
  );
  assert.equal(reconcileTables.scrapedPosts.find((post) => post._id === "active").blocksPaidFetch, true);
  assert.equal(reconcileTables.scrapedPosts.find((post) => post._id === "recent").blocksPaidFetch, true);
  assert.equal(reconcileTables.scrapedPosts.find((post) => post._id === "expired").processingStatus, "retryable_failure");

  const reviewedError =
    'OpenAI extraction failed: 400 Bad Request - {"error":{"message":"Unsupported parameter: \'reasoning.effort\' is not supported with this model.","type":"invalid_request_error","param":"reasoning.effort","code":"unsupported_parameter"}}';
  const operatorEvidence = readFileSync(
    new URL("./recovery-evidence/fabrika-ddo4-openai-rejected-request-20260924.json", import.meta.url),
  );
  const operatorEvidenceSha256 = createHash("sha256").update(operatorEvidence).digest("hex");
  assert.equal(operatorEvidenceSha256, "2d9e751127d249ad115c1c18b7ca6c96771b0e963199e607d89a91d1f7292cd2");
  const operatorEvidenceRecord = JSON.parse(operatorEvidence.toString("utf8"));
  assert.equal(operatorEvidenceRecord.savedPostId, "jn79z8b64q8jkt89a5frcthjg58f0bd8");
  assert.equal(operatorEvidenceRecord.httpStatus, 400);
  assert.equal(operatorEvidenceRecord.code, "unsupported_parameter");
  assert.equal(operatorEvidenceRecord.parameter, "reasoning.effort");
  assert.equal(operatorEvidenceRecord.model, "gpt-4.1-mini");
  const reviewedSource = {
    _id: "jn79z8b64q8jkt89a5frcthjg58f0bd8",
    handle: "faks_beograd",
    username: "faks_beograd",
    postId: "provider-post-id",
    instagramPostUrl: "https://www.instagram.com/p/Ddo4DGsNlYf/",
    canonicalSourceUrl: "https://www.instagram.com/p/Ddo4DGsNlYf/",
    caption: "Thursday DJ Night",
    imageUrls: ["https://example.com/poster.jpg"],
    sourceRevision: 1,
    blocksPaidFetch: false,
    processingStatus: "completed",
    processingOutcome: "terminal_permanent_failure",
    processingAttempts: 1,
    analysisAttemptRevision: 1,
    analysisAttemptStartedAt: 1_000,
    analysisAttemptOwner: "reviewed-first-owner",
    analysisAttemptProtocol: EVENT_EXTRACTION_ANALYSIS_PROTOCOL,
    analysisAttemptBudgetDayKey: "2026-09-24",
    createdAt: 100,
    updatedAt: 1_100,
  };
  const makeReviewedContext = (overrides = {}) => {
    const state = createDb({
      scrapedPosts: [{ ...reviewedSource, ...overrides }],
      ingestionDailyBudgets: [{ _id: "openai-budget", chargedMicros: 1 }],
      instagramSources: [{ _id: "fabrika-source", handle: "faks_beograd", lastSuccessfulFetchThroughAt: 500 }],
    });
    return { ...state, ctx: { auth: { getUserIdentity: async () => null }, db: state.db } };
  };
  const recoveryArgs = {
    scrapedPostId: reviewedSource._id,
    expectedSourceRevision: 1,
    expectedUpdatedAt: reviewedSource.updatedAt,
    expectedAnalysisAttemptStartedAt: reviewedSource.analysisAttemptStartedAt,
    expectedAnalysisAttemptOwner: reviewedSource.analysisAttemptOwner,
    expectedPostId: reviewedSource.postId,
    operatorEvidenceSha256,
    serviceSecret: "qa-durability-secret",
  };
  const recoveryState = makeReviewedContext();
  assert.deepEqual(
    await requeueReviewedFabrikaRejectedOpenAiRequest._handler(recoveryState.ctx, recoveryArgs),
    { requeued: true, sourceRevision: 1 },
  );
  const recovered = recoveryState.tables.scrapedPosts[0];
  assert.equal(recovered.processingStatus, "pending");
  assert.equal(recovered.blocksPaidFetch, true);
  assert.equal(recovered.processingError, undefined);
  assert.equal(recovered.analysisAttemptRevision, undefined);
  assert.equal(recovered.analysisRejectedRequestRecoveryError, reviewedError);
  assert.equal(recovered.analysisRejectedRequestRecoveryAttemptStartedAt, 1_000);
  assert.equal(recovered.analysisRejectedRequestRecoveryAttemptOwner, "reviewed-first-owner");
  assert.equal(recovered.analysisRejectedRequestRecoveryAttemptProtocol, EVENT_EXTRACTION_ANALYSIS_PROTOCOL);
  assert.equal(recovered.analysisRejectedRequestRecoveryEvidenceSha256, recoveryArgs.operatorEvidenceSha256);
  assert.equal(recovered.sourceRevision, reviewedSource.sourceRevision);
  assert.equal(recovered.caption, reviewedSource.caption);
  assert.deepEqual(recovered.imageUrls, reviewedSource.imageUrls);
  assert.equal(recoveryState.tables.ingestionDailyBudgets[0].chargedMicros, 1);
  assert.equal(recoveryState.tables.instagramSources[0].lastSuccessfulFetchThroughAt, 500);
  await assert.rejects(
    requeueReviewedFabrikaRejectedOpenAiRequest._handler(recoveryState.ctx, {
      ...recoveryArgs,
      expectedUpdatedAt: recovered.updatedAt,
    }),
    /not the exact reviewed rejected-request failure/i,
    "The reviewed request may be requeued only once.",
  );
  for (const [overrides, args, error] of [
    [{}, { serviceSecret: "incorrect" }, /explicit service secret/i],
    [{}, { scrapedPostId: "other-post" }, /bound to one reviewed Fabrika post ID/i],
    [{}, { operatorEvidenceSha256: "0".repeat(64) }, /evidence digest changed/i],
    [{}, { expectedAnalysisAttemptOwner: "wrong-owner" }, /not the exact reviewed rejected-request failure/i],
    [{}, { expectedSourceRevision: 2 }, /identity or revision changed/i],
    [{ processingError: reviewedError }, {}, /not the exact reviewed rejected-request failure/i],
    [{ processingAttempts: 2 }, {}, /not the exact reviewed rejected-request failure/i],
    [{ processingOutcome: "openai_transport_ambiguous" }, {}, /not the exact reviewed rejected-request failure/i],
    [{ analysisResultJson: "{}", analysisRevision: 1 }, {}, /not the exact reviewed rejected-request failure/i],
    [{ analysisDefinitiveOutputFailureRevision: 1 }, {}, /not the exact reviewed rejected-request failure/i],
  ]) {
    const state = makeReviewedContext(overrides);
    await assert.rejects(
      requeueReviewedFabrikaRejectedOpenAiRequest._handler(state.ctx, {
        ...recoveryArgs,
        ...args,
      }),
      error,
    );
    assert.equal(state.tables.scrapedPosts[0].processingStatus, overrides.processingStatus ?? "completed");
  }

  const scrapedPostsSource = readFileSync(
    new URL("../convex/scrapedPosts.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    scrapedPostsSource,
    /hasSourceContentChanged[\s\S]*analysisRevision: undefined[\s\S]*analysisResultJson: undefined/,
    "A changed source revision must invalidate durable cached analysis.",
  );
  assert.match(
    runnerSource,
    /cachedAnalysisJson[\s\S]*JSON\.parse[\s\S]*cached_analysis_invalid/,
    "Malformed cached analysis must fail safely into a fresh analysis attempt.",
  );
} finally {
  if (previousCronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = previousCronSecret;
}

console.log("Instagram ingestion durability QA passed.");
