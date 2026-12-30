import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import { readIngestionArchitectureSource } from "./qa-support/ingestion-architecture-source.mjs";
import { persistInstagramFollowerObservations } from "../lib/pipeline/ingestion/follower-observations.ts";

process.env.CRON_SECRET = "qa-durable-execute-route-secret";

const {
  isDurableSavedPostRevisionMismatch,
  isTransientSavedPostProcessingError,
} = await import(
  "../lib/pipeline/durable-ingestion-execute.ts"
);

assert.equal(
  isDurableSavedPostRevisionMismatch(
    new Error("Cannot complete a receipt after its saved-post source revision changed."),
  ),
  true,
);

for (const leaseContention of [
  "OpenAI provider execution lease is busy.",
  "OpenAI provider execution lease could not be acquired.",
  "Saved post processing is busy; retry this saved post later.",
  "Saved post processing is deferred.",
  "normalization warning; OpenAI provider execution lease is busy; retry this saved post later.",
  new Error("outer executor error", {
    cause: new Error("OpenAI provider execution lease could not be acquired."),
  }),
]) {
  assert.equal(
    isTransientSavedPostProcessingError(leaseContention),
    true,
    `lease contention must preserve the provider attempt: ${leaseContention}`,
  );
}

assert.equal(
  isTransientSavedPostProcessingError("Apify request failed with status 500."),
  false,
  "a real provider failure must remain an explicit retryable failure",
);

const route = await readFile("app/api/cron/durable-ingestion/execute/route.ts", "utf8");
const ingestionPipeline = readIngestionArchitectureSource();
const processingClaimOffset = route.indexOf("convex.mutation(claimProcessing");
const fetchClaimOffset = route.indexOf("convex.mutation(claim,");
const providerCallOffset = route.indexOf("scrapeInstagramAccount({");
assert.ok(processingClaimOffset >= 0 && processingClaimOffset < fetchClaimOffset);
assert.ok(fetchClaimOffset >= 0 && fetchClaimOffset < providerCallOffset);
assert.match(
  route.slice(processingClaimOffset, fetchClaimOffset),
  /workerSlot,/,
  "the route must identify its fixed slot to the single global AI claimant",
);
assert.match(
  route.slice(processingClaimOffset, fetchClaimOffset),
  /status: released\.terminal \? 200 : 202/,
  "durably released AI contention must return 202 instead of restarting curl/systemd",
);
assert.match(
  route,
  /if \(!alreadyFetched\)[\s\S]*scrapeInstagramAccount/,
  "only a receipt with zero provider attempts may enter Apify",
);
assert.match(
  route,
  /completion\.status === "processing_pending"[\s\S]*processingPending: true[\s\S]*outcome: completion\.status/,
  "the route must keep a multi-post receipt pending and report only a terminal fetched/failed status",
);
assert.doesNotMatch(
  route.slice(processingClaimOffset, fetchClaimOffset),
  /outcome: "fetched"/,
  "the AI route must not flatten permanent failures into fetched",
);
assert.match(
  route,
  /scrapedPostSourceRevision: selectedPersistedPost\.sourceRevision/,
  "the exact upsert revision must be fenced before it is stored on the receipt",
);
assert.match(
  route,
  /savedPostLinks = posts\.map[\s\S]*scrapedPostId: persisted\.scrapedPostId[\s\S]*sourceRevision: persisted\.sourceRevision[\s\S]*postId: post\.postId[\s\S]*instagramPostUrl: post\.instagramPostUrl/,
  "every fetched post must cross the durable receipt boundary with its exact saved identity",
);
assert.match(
  route,
  /processingProtocolVersion: multiPostProtocol \? 2 : 1/,
  "daily and catch-up runs must opt into bounded multi-post processing without changing canary accounting",
);
assert.match(
  route,
  /selectAllEligiblePosts: claimed\.mode === "daily" \|\| claimed\.mode === "catch_up"/,
  "daily and catch-up fetches must retain the complete eligible paid window",
);
assert.match(
  route,
  /getInstagramScrapeRawItemCount\(posts\)/,
  "the executor must detect raw provider-window saturation before local filtering",
);
assert.doesNotMatch(
  route,
  /runInstagramIngestion\(/,
  "the AI consumer must process the linked post rather than an arbitrary handle page",
);
assert.match(
  ingestionPipeline,
  /processingReasons\.find\(isTransientSavedPostProcessingError\)/,
  "wrapped or non-first AI lease contention must preserve the durable processing attempt",
);
assert.match(
  route,
  /expectedSourceRevision: processingClaim\.scrapedPostSourceRevision/,
  "the receipt revision must reach the exact-post helper",
);
assert.match(
  ingestionPipeline,
  /scrapedPostId: processingFence\.scrapedPostId/g,
  "every scraped-post processing fence write must retain the exact durable ID",
);
assert.doesNotMatch(
  ingestionPipeline.slice(
    ingestionPipeline.indexOf("export async function processSavedScrapedPostForDurableReceipt"),
    ingestionPipeline.indexOf("async function processSavedBacklogBeforeFreshFetch"),
  ),
  /runApprovedDuplicateCleanupForIngestion\(/,
  "one saved-post receipt must not launch a full approved-event cleanup",
);
assert.match(
  route,
  /runCompletionCleanupOrDefer\(state, false\)/,
  "a completed no-claim probe must retry cleanup after a lost final response",
);
assert.match(
  route,
  /completionState\.mode === "canary"/,
  "an exact canary must skip the global approved-catalog cleanup",
);
assert.match(
  route,
  /`vps:\$\{runId\}:\$\{workerSlot\}:\$\{randomUUID\(\)\}`/,
  "the OpenAI attempt owner must be attributable to the exact durable run",
);

const transpiledRoute = ts.transpileModule(route, {
  compilerOptions: {
    esModuleInterop: true,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
  fileName: "app/api/cron/durable-ingestion/execute/route.ts",
}).outputText;

const claimProcessingReference = "durableIngestionRuns:claimNextProcessingReceipt";
const completeProcessingReference = "durableIngestionRuns:completeProcessingReceipt";
const claimFetchReference = "durableIngestionRuns:executeNext";
const releaseProcessingReference = "durableIngestionRuns:releaseProcessingReceiptForRetry";
const markProviderAttemptReference = "durableIngestionRuns:markReceiptProviderAttemptStarted";
const markPostsPersistedReference = "durableIngestionRuns:markReceiptPostsPersisted";
const retryFetchReference = "durableIngestionRuns:releaseReceiptForRetry";

const processingClaimFixture = {
  receiptId: "receipt-processing",
  handle: "qa_handle",
  scrapedPostId: "scraped-post-1",
  scrapedPostSourceRevision: 7,
  processingAttemptCount: 1,
  providerAttemptCount: 1,
};

const successfulCleanupSummary = {
  approvedCount: 0,
  finalApprovedCount: 0,
  scannedEventCount: 0,
  duplicateGroupCount: 0,
  mergedGroupCount: 0,
  mergedDuplicateCount: 0,
  remainingGroupCount: 0,
  failedCount: 0,
  failures: [],
  passes: 1,
};

function loadRouteWithMocks({
  authorized = true,
  pinnedHandles = "",
  provider = "apify",
  collectorReady = async () => ({ ready: true, paused: false }),
  mutation,
  query = async () => ({ complete: false, status: "running" }),
  processSavedPost = async () => ({
    state: "pending",
    reason: "OpenAI provider execution lease is busy.",
    retryAfterMs: 30_000,
  }),
  scrape = async () => {
    throw new Error("unexpected paid provider call in processing-route QA");
  },
  persist = async () => {
    throw new Error("unexpected persistence call in processing-route QA");
  },
  logger = console,
  cleanup = async () => {
    throw new Error("unexpected approved cleanup in processing-route QA");
  },
}) {
  const convex = { mutation, query };
  const mocks = new Map([
    ["node:crypto", { randomUUID: () => "qa-worker-id" }],
    [
      "next/server",
      {
        NextResponse: {
          json(body, init) {
            return new Response(JSON.stringify(body), {
              status: init?.status ?? 200,
              headers: { "content-type": "application/json" },
            });
          },
        },
      },
    ],
    [
      "@/lib/pipeline/cron-ingestion-config",
      { isAuthorizedCronRequestHeader: () => authorized },
    ],
    [
      "@/lib/convex/server",
      {
        createConvexHttpClient: () => convex,
        requireServiceSecret: () => "qa-service-secret",
      },
    ],
    [
      "@/lib/pipeline/run-instagram-ingestion",
      {
        persistScrapedPostsForHandle: persist,
        processSavedScrapedPostForDurableReceipt: processSavedPost,
        runApprovedDuplicateCleanupForCompletedDurableRun: cleanup,
      },
    ],
    ["@/lib/scraper/instagram-scraper", {
      scrapeInstagramAccount: scrape,
      getInstagramScrapeRawItemCount: (posts) => posts.rawItemCount ?? posts.length,
    }],
    ["@/lib/scraper/instaloader-client", {
      getInstagramScraperProvider: () => provider,
      getInstaloaderReadiness: collectorReady,
    }],
    [
      "@/lib/pipeline/durable-ingestion-execute",
      {
        isDurableSavedPostRevisionMismatch,
        isTransientSavedPostProcessingError,
      },
    ],
    ["@/lib/pipeline/ingestion/follower-observations", { persistInstagramFollowerObservations }],
  ]);
  const routeModule = { exports: {} };
  const sandbox = {
    process: { env: { APIFY_DAILY_PINNED_HANDLES: pinnedHandles } },
    Error,
    URL,
    Request,
    Response,
    console: logger,
    exports: routeModule.exports,
    module: routeModule,
    require(specifier) {
      const mocked = mocks.get(specifier);
      if (mocked) return mocked;
      throw new Error(`Unexpected route dependency in QA harness: ${specifier}`);
    },
  };
  vm.runInNewContext(transpiledRoute, sandbox, {
    filename: "app/api/cron/durable-ingestion/execute/route.ts",
  });
  return routeModule.exports.POST;
}

{
  let cleanupCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference) return processingClaimFixture;
      if (reference === completeProcessingReference) {
        return {
          complete: true,
          status: "fetched",
          processingOutcome: "receipt_complete",
        };
      }
      throw new Error(`Unexpected mutation in completed-run cleanup test: ${reference}`);
    },
    processSavedPost: async (options) => {
      assert.equal(options.durableReceiptId, processingClaimFixture.receiptId);
      return { state: "terminal", outcome: "receipt_complete", transportAttempted: false };
    },
    query: async () => ({ complete: true, status: "completed", mode: "daily" }),
    cleanup: async () => {
      cleanupCalls += 1;
      return successfulCleanupSummary;
    },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 200);
  assert.equal(cleanupCalls, 1, "the final durable receipt must trigger one cleanup");
}

{
  let cleanupCalls = 0;
  let releaseCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference) {
        return cleanupCalls === 0 ? processingClaimFixture : null;
      }
      if (reference === completeProcessingReference) {
        return {
          complete: true,
          status: "fetched",
          processingOutcome: "receipt_complete",
        };
      }
      if (reference === claimFetchReference) return null;
      if (reference === releaseProcessingReference) {
        releaseCalls += 1;
        throw new Error("completed receipt must never be released after cleanup failure");
      }
      throw new Error(`Unexpected mutation in cleanup retry test: ${reference}`);
    },
    query: async () => ({ complete: true, status: "completed", mode: "daily" }),
    processSavedPost: async () => ({
      state: "terminal",
      outcome: "receipt_complete",
      transportAttempted: false,
    }),
    cleanup: async () => {
      cleanupCalls += 1;
      return cleanupCalls === 1
        ? { ...successfulCleanupSummary, error: "temporary cleanup transport failure" }
        : successfulCleanupSummary;
    },
  });

  const failedCompletionResponse = await executeRequest(POST);
  assert.equal(failedCompletionResponse.status, 202);
  assert.deepEqual(await failedCompletionResponse.json(), {
    claimed: true,
    complete: false,
    retryDeferred: true,
    durableStateUnknown: false,
    error: "approved_duplicate_cleanup_deferred",
  });
  assert.equal(releaseCalls, 0, "cleanup failure must not release a completed receipt");

  const recoveredProbeResponse = await executeRequest(POST);
  assert.equal(recoveredProbeResponse.status, 200);
  assert.deepEqual(await recoveredProbeResponse.json(), {
    claimed: false,
    complete: true,
    status: "completed",
  });
  assert.equal(cleanupCalls, 2, "the completed no-claim probe must retry failed cleanup");
  assert.equal(releaseCalls, 0);
}

{
  let cleanupCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference) return processingClaimFixture;
      if (reference === completeProcessingReference) {
        return {
          complete: true,
          status: "fetched",
          processingOutcome: "receipt_complete",
        };
      }
      throw new Error(`Unexpected mutation in completed-canary cleanup test: ${reference}`);
    },
    query: async () => ({ complete: true, status: "completed", mode: "canary" }),
    processSavedPost: async () => ({
      state: "terminal",
      outcome: "receipt_complete",
      transportAttempted: false,
    }),
    cleanup: async () => {
      cleanupCalls += 1;
      return successfulCleanupSummary;
    },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 200);
  assert.equal(cleanupCalls, 0, "a completed canary must not mutate the global approved catalog");
}

{
  let cleanupCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference || reference === claimFetchReference) return null;
      throw new Error(`Unexpected mutation in completed-canary probe test: ${reference}`);
    },
    query: async () => ({ complete: true, status: "completed", mode: "canary" }),
    cleanup: async () => {
      cleanupCalls += 1;
      return successfulCleanupSummary;
    },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    claimed: false,
    complete: true,
    status: "completed",
  });
  assert.equal(cleanupCalls, 0, "a completed canary probe must not launch global cleanup");
}

{
  let cleanupCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference || reference === claimFetchReference) return null;
      throw new Error(`Unexpected mutation in non-complete probe test: ${reference}`);
    },
    query: async () => ({ complete: false, status: "running" }),
    cleanup: async () => {
      cleanupCalls += 1;
      return successfulCleanupSummary;
    },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    claimed: false,
    complete: false,
    status: "running",
  });
  assert.equal(cleanupCalls, 0, "a non-complete probe must not launch cleanup");
}

{
  const writes = [];
  let cleanupCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      writes.push(reference);
      if (reference === claimProcessingReference) return processingClaimFixture;
      if (reference === completeProcessingReference) {
        return { complete: true, status: "fetched", processingOutcome: "receipt_complete" };
      }
      assert.fail("A committed receipt cannot be released.");
    },
    processSavedPost: async () => ({ state: "terminal", outcome: "receipt_complete", transportAttempted: false }),
    query: async () => ({ complete: true, status: "failed", mode: "daily" }),
    cleanup: async () => { cleanupCalls += 1; return successfulCleanupSummary; },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).error, "approved_duplicate_cleanup_deferred");
  assert.equal(cleanupCalls, 0);
  assert.deepEqual(writes, [claimProcessingReference, completeProcessingReference]);
}

for (const state of [
  null, {}, { complete: "false", status: "running" }, { complete: true },
  { complete: false, status: "failed" }, { complete: false, status: "completed" },
  { complete: true, status: "running", mode: "daily" },
  { complete: true, status: "failed", mode: "daily" },
  { complete: false, status: "other" },
]) {
  const POST = loadRouteWithMocks({
    mutation: async () => null,
    query: async () => state,
    cleanup: async () => assert.fail("An unverifiable probe cannot start duplicate cleanup."),
  });
  await assertDeferredExecutorResponse(await executeRequest(POST), { claimed: false }, "Missing or malformed probe state must defer.");
}

function executeRequest(POST, queryString = "?runId=run-1&workerSlot=0", authorized = true) {
  return POST(new Request(`https://events.example/api/cron/durable-ingestion/execute${queryString}`, {
    method: "POST",
    headers: authorized ? { authorization: "Bearer qa" } : {},
  }));
}

async function assertDeferredExecutorResponse(response, claimState, message) {
  assert.equal(response.status, 202, message);
  assert.deepEqual(await response.json(), {
    ...claimState,
    retryDeferred: true,
    durableStateUnknown: true,
    error: "durable_executor_temporarily_unavailable",
  });
}

{
  let receiptState = "processing";
  let releaseCalls = 0;
  let fetchClaimCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference) return processingClaimFixture;
      if (reference === releaseProcessingReference) {
        releaseCalls += 1;
        if (releaseCalls === 1) {
          receiptState = "processing_pending";
          throw new Error("release response acknowledgement was lost after commit");
        }
        assert.equal(
          receiptState,
          "processing_pending",
          "the replay must observe the already-committed processing_pending receipt",
        );
        return { terminal: false, status: "processing_pending" };
      }
      if (reference === claimFetchReference) fetchClaimCalls += 1;
      throw new Error(`Unexpected mutation in ACK-loss test: ${reference}`);
    },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 202, "a successful release replay after ACK loss must stay retryable");
  assert.equal(releaseCalls, 2, "the route must replay a release whose acknowledgement was lost");
  assert.equal(fetchClaimCalls, 0, "a processing release replay must never fall through to paid fetch work");
}

{
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      assert.equal(reference, claimProcessingReference);
      throw new Error("temporary Convex claim transport failure");
    },
  });
  await assertDeferredExecutorResponse(
    await executeRequest(POST),
    { claimState: "unknown" },
    "a thrown Convex processing-claim failure must not escape as HTTP 5xx",
  );
}

{
  let releaseCalls = 0;
  let fetchClaimCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference) return processingClaimFixture;
      if (reference === releaseProcessingReference) {
        releaseCalls += 1;
        throw new Error("temporary Convex release transport failure");
      }
      if (reference === claimFetchReference) fetchClaimCalls += 1;
      throw new Error(`Unexpected mutation in double-release-outage test: ${reference}`);
    },
  });
  await assertDeferredExecutorResponse(
    await executeRequest(POST),
    { claimed: true },
    "a double release outage must remain behind the outer retry boundary",
  );
  assert.equal(releaseCalls, 2, "the route must try the normal release and one catch-path replay");
  assert.equal(fetchClaimCalls, 0, "release infrastructure failure must never enter the paid fetch lane");
}

{
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference || reference === claimFetchReference) return null;
      throw new Error(`Unexpected mutation in probe-outage test: ${reference}`);
    },
    query: async () => {
      throw new Error("temporary Convex probe transport failure");
    },
  });
  await assertDeferredExecutorResponse(
    await executeRequest(POST),
    { claimed: false },
    "a failed probe after both claims return null must report definitely unclaimed work",
  );
}

{
  let mutationCalls = 0;
  const POST = loadRouteWithMocks({
    authorized: false,
    mutation: async () => {
      mutationCalls += 1;
      throw new Error("unauthorized requests must not reach Convex");
    },
  });
  assert.equal((await executeRequest(POST, "?runId=run-1&workerSlot=0", false)).status, 401);
  assert.equal(mutationCalls, 0);
}

{
  let mutationCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async () => {
      mutationCalls += 1;
      throw new Error("invalid requests must not reach Convex");
    },
  });
  assert.equal((await executeRequest(POST, "?workerSlot=0")).status, 400);
  assert.equal((await executeRequest(POST, "?runId=run-1&workerSlot=6")).status, 400);
  assert.equal(mutationCalls, 0);
}

{
  let cleanupCalls = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference) return processingClaimFixture;
      if (reference === completeProcessingReference) {
        return { complete: false, status: "processing_pending", processingOutcome: "receipt_complete" };
      }
      throw new Error(`Unexpected mutation in multi-post continuation test: ${reference}`);
    },
    processSavedPost: async () => ({ state: "terminal", outcome: "receipt_complete" }),
    cleanup: async () => { cleanupCalls += 1; return successfulCleanupSummary; },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).processingPending, true);
  assert.equal(cleanupCalls, 0, "an intermediate child must not trigger run-completion cleanup");
}

{
  const providerPosts = Array.from({ length: 3 }, (_, index) => ({
    postId: `multi-${index}`,
    instagramPostUrl: `https://www.instagram.com/p/multi-${index}/`,
  }));
  const fetchedPosts = [{ postId: "shared", instagramPostUrl: "https://www.instagram.com/p/shared/" }, ...providerPosts];
  Object.defineProperty(fetchedPosts, "rawItemCount", { value: 6 });
  let providerCalls = 0;
  let markerCalls = 0;
  const followerWrites = [];
  const followerObservation = { handle: "multi_venue", count: 0, observedAt: 1_789_000_000_000 };
  const warnings = [];
  const POST = loadRouteWithMocks({
    logger: { ...console, warn: (message) => warnings.push(JSON.parse(message)) },
    mutation: async (reference, args) => {
      if (reference === claimProcessingReference) return null;
      if (reference === claimFetchReference) return {
        receiptId: "multi-fetch-receipt",
        handle: "multi_venue",
        mode: "daily",
        controls: {
          resultsLimit: 6,
          daysBack: 1,
          skipPinnedPosts: false,
          pinnedPostPolicy: "include_recent",
          costPerProfileMicros: 10_000,
        },
        providerAttemptCount: 0,
      };
      if (reference === markProviderAttemptReference) return { started: true };
      if (reference === markPostsPersistedReference) {
        markerCalls += 1;
        assert.equal(args.postCount, 3);
        assert.equal(args.processingProtocolVersion, 2);
        assert.deepEqual(Array.from(args.savedPostLinks, (link) => link.postId), providerPosts.map((post) => post.postId));
        assert.deepEqual(Array.from(args.savedPostLinks, (link) => link.sourceRevision), [1, 1, 1]);
        return { processingPending: true };
      }
      if (reference === "venues:recordInstagramFollowerCounts") {
        assert.equal(markerCalls, 1, "optional follower metadata must follow the durable post receipt");
        followerWrites.push(args);
        return { written: 1, existing: 0, unresolved: 0 };
      }
      throw new Error(`Unexpected mutation in multi-post fetch test: ${reference}`);
    },
    scrape: async (request) => {
      providerCalls += 1;
      assert.equal(request.selectAllEligiblePosts, true);
      assert.equal(request.resultsLimit, 6);
      assert.equal(request.maxTotalChargeUsd, 0.01);
      request.onFollowerObservation(followerObservation);
      return fetchedPosts;
    },
    persist: async (_client, _handle, posts, _secret, fence, onSharedPost) => {
      assert.equal(fence.runId, "run-1");
      assert.equal(fence.receiptId, "multi-fetch-receipt");
      assert.equal(fence.workerId, "vps:run-1:0:qa-worker-id");
      onSharedPost(posts[0].postId);
      return posts.slice(1).map((post, index) => ({
        scrapedPostId: `saved-${index}`,
        postId: post.postId,
        sourceRevision: 1,
      }));
    },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).processingPending, true);
  assert.equal(providerCalls, 1, "three saved posts share one paid provider request");
  assert.equal(markerCalls, 1, "three identities cross one durable persistence marker");
  assert.deepEqual(followerWrites, [{ observations: [followerObservation], serviceSecret: "qa-service-secret" }]);
  assert.deepEqual(warnings.map((warning) => ({
    event: warning.event,
    rawItemCount: warning.rawItemCount,
    resultsLimit: warning.resultsLimit,
  })), [{
    event: "durable_ingestion.provider_window_saturated",
    rawItemCount: 6,
    resultsLimit: 6,
  }], "a full raw window must emit a visible warning even if local filters retain fewer posts");
}

{
  const fetchClaim = {
    receiptId: "receipt-fetch",
    handle: "qa_fetch_handle",
    controls: {
      resultsLimit: 1,
      skipPinnedPosts: true,
      ignoreCheckpoint: true,
      ignoreCooldown: true,
      costPerProfileMicros: 10_000,
    },
    providerAttemptCount: 0,
  };
  const POST = loadRouteWithMocks({
    mutation: async (reference) => {
      if (reference === claimProcessingReference) return null;
      if (reference === claimFetchReference) return fetchClaim;
      if (reference === markProviderAttemptReference) return { started: true };
      if (reference === retryFetchReference) return { terminal: false };
      throw new Error(`Unexpected mutation in paid-fetch failure test: ${reference}`);
    },
    scrape: async () => {
      throw new Error("Apify request failed with status 500.");
    },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 503, "the outer thrown-error boundary must preserve deliberate paid-fetch 503 responses");
}

for (const state of [
  { ready: false, paused: false },
  { ready: false, paused: true },
  null,
]) {
  let attempts = 0, crawls = 0, releases = 0;
  const POST = loadRouteWithMocks({
    provider: "instaloader",
    collectorReady: async () => { if (state === null) throw new Error("collector offline"); return state; },
    mutation: async (reference, args) => {
      if (reference === claimProcessingReference) return null;
      if (reference === claimFetchReference) return {
        receiptId: "receipt-instaloader", handle: "fixture_venue", providerAttemptCount: 0,
        controls: { resultsLimit: 6, skipPinnedPosts: false, daysBack: 1 },
      };
      if (reference === markProviderAttemptReference) { attempts++; return { started: true }; }
      if (reference === retryFetchReference) {
        releases++;
        assert.equal(args.preserveAttempt, true);
        assert.equal(args.retryAfterMs, state?.paused ? 900_000 : 60_000);
        return { terminal: false };
      }
      throw new Error(`Unexpected readiness mutation: ${reference}`);
    },
    scrape: async () => { crawls++; throw new Error("must not crawl"); },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).work, "collector_wait");
  assert.equal(attempts, 0, "unready collector must not consume a durable acquisition attempt");
  assert.equal(crawls, 0);
  assert.equal(releases, 1);
}

for (const [mode, handle, enabled] of [
  ["daily", "target", true], ["daily", "target_other", false],
  ["canary", "target", false], ["catch_up", "target", false],
]) {
  const calls = [];
  const POST = loadRouteWithMocks({
    pinnedHandles: "other, @Target",
    query: async (ref, args) => {
      assert.equal(ref, "scrapedPosts:getLatestIngestionBoundaryByHandle");
      assert.equal(args.handle, handle);
      assert.equal(args.serviceSecret, "qa-service-secret");
      calls.push("boundary");
      return "2000-01-01T00:00:00.000Z";
    },
    mutation: async ref => {
      if (ref === claimProcessingReference) return null;
      if (ref === claimFetchReference) return { receiptId: "pin-receipt", handle, mode,
        supportsApifyRecovery: true, providerAttemptCount: 0,
        controls: { resultsLimit: 6, daysBack: 1, costPerProfileMicros: 10_000,
          skipPinnedPosts: false, pinnedPostPolicy: "include_recent" } };
      if (ref === markProviderAttemptReference) { calls.push("reserve"); return { started: true }; }
      if (ref === markPostsPersistedReference || ref === "durableIngestionRuns:completeReceipt") return { complete: false };
      assert.fail("Unexpected pin test mutation: " + ref);
    },
    scrape: async options => {
      calls.push("fetch");
      assert.equal(!!options.dailyPinCoverage, enabled);
      assert.equal(options.onlyPostsNewerThan, enabled ? "2000-01-01T00:00:00.001Z" : undefined);
      assert.equal(options.maxTotalChargeUsd, 0.01);
      return [];
    },
    persist: async () => [],
  });
  assert.equal((await executeRequest(POST)).status, 200);
  assert.deepEqual(calls, enabled ? ["boundary", "reserve", "fetch"] : ["reserve", "fetch"]);
}

for (const test of ["provider_log_unavailable", "apify_circuit_open"]) {
  let released = 0;
  const POST = loadRouteWithMocks({
    mutation: async (reference, args) => {
      if (reference === claimProcessingReference) return null;
      if (reference === claimFetchReference) return { receiptId: "receipt", handle: "qa", mode: "daily",
        supportsApifyRecovery: true, providerAttemptCount: 0,
        controls: { resultsLimit: 6, daysBack: 1, costPerProfileMicros: 10_000, skipPinnedPosts: true } };
      if (reference === markProviderAttemptReference) return test === "apify_circuit_open"
        ? { started: false, reason: test } : { started: true };
      if (reference === "durableIngestionRuns:recordApifyAcquisitionPhase") return null;
      if (reference === retryFetchReference) {
        assert.equal(args.reason, test);
        assert.equal(args.retryAfterMs, 30_000);
        assert.equal(Boolean(args.preserveAttempt), test === "apify_circuit_open");
        released++;
        return { terminal: false };
      }
      assert.fail("Unexpected retry mutation: " + reference);
    },
    scrape: async options => {
      assert.notEqual(test, "apify_circuit_open");
      await options.onApifyRunAccepted("basic", { runId: "accepted" }, "2026-10-16T12:00:00.000Z");
      options.onProviderSignal(test);
      options.onAcquisitionIssue({ reason: "provider_error_row" }, "no_items");
      return [];
    },
  });
  const response = await executeRequest(POST);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).work, test === "apify_circuit_open" ? "provider_wait" : "verification_retry");
  assert.equal(released, 1);
}

for (const outcome of ["error", "no_items", "mixed_errors", "verified_empty", "empty", "partial",
  "profile_private", "provider_log_unavailable"]) {
  const savedReceipt = { basic: { runId: "accepted", datasetId: "known" }, onlyPostsNewerThan: "2026-10-16T12:00:00.000Z" };
  const issue = { reason: "provider_error_row" };
  const submitted = [];
  const post = { postId: "123", instagramPostUrl: "https://www.instagram.com/p/QA123/" };
  const POST = loadRouteWithMocks({
    mutation: async (reference, args) => {
      if (reference === claimProcessingReference) return null;
      if (reference === claimFetchReference) return { receiptId: "retry-receipt", handle: "qa", mode: "daily",
        supportsApifyRecovery: true, providerAttemptCount: 1, apifyAcquisition: savedReceipt,
        controls: { resultsLimit: 6, daysBack: 1, costPerProfileMicros: 10_000, skipPinnedPosts: true } };
      assert.notEqual(reference, markProviderAttemptReference, "A read-only replay must never reserve another paid start.");
      if (reference === markPostsPersistedReference || reference === "durableIngestionRuns:completeReceipt") {
        submitted.push({ reference, args });
        return { complete: false };
      }
      assert.fail("Unexpected mutation during replay: " + reference);
    },
    scrape: async (options) => {
      assert.deepEqual(options.resumeApify, savedReceipt);
      if (outcome === "verified_empty") options.onVerifiedEmptyWindow();
      if (outcome === "profile_private" || outcome === "provider_log_unavailable") {
        options.onProviderSignal(outcome);
        options.onAcquisitionIssue(issue, "no_items");
      }
      if (outcome === "no_items" || outcome === "mixed_errors") options.onAcquisitionIssue(issue, "no_items");
      if (outcome === "mixed_errors") options.onAcquisitionIssue({ reason: "details_unavailable" });
      if (outcome === "error" || outcome === "partial") options.onAcquisitionIssue(issue);
      return outcome === "partial" ? [post] : [];
    },
    persist: async (_client, _handle, posts) => posts.map((p) => ({ ...p, scrapedPostId: "saved", sourceRevision: 1 })),
  });
  const response = await (await executeRequest(POST)).json();
  if (outcome === "empty" || outcome === "verified_empty") {
    if (outcome === "verified_empty") assert.equal(submitted.at(-1).args.detail, "verified_no_public_posts_in_window");
    assert.equal(response.outcome, "no_post");
    assert.equal(submitted.at(-1).args.outcome, "no_post");
  } else if (outcome !== "partial") {
    const expectedDetail = ["profile_private", "provider_log_unavailable"].includes(outcome) ? outcome :
      outcome === "no_items" ? "provider_no_items_unverified" : "provider_error_row";
    assert.equal(response.outcome, "failed");
    assert.equal(response.detail, expectedDetail);
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].reference, "durableIngestionRuns:completeReceipt");
    assert.equal(submitted[0].args.outcome, "failed");
    assert.equal(submitted[0].args.detail, expectedDetail);
    assert.deepEqual(Array.from(submitted[0].args.acquisitionIssues),
      outcome === "mixed_errors" ? [issue, { reason: "details_unavailable" }] : [issue]);
  } else {
    assert.equal(response.processingPending, true);
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].args.savedPostLinks.length, 1);
    assert.equal(submitted[0].args.acquisitionIssues[0].reason, issue.reason);
  }
}

console.log("durable execute-route lease classification and resilience QA passed");
