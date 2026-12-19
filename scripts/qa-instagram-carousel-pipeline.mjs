import assert from "node:assert/strict";
import "../convex/events.ts";
import { terraReviewReason, usableTerraReview } from "../lib/ai/instagram-hybrid.ts";
import { usageSample } from "../lib/ai/usage-meter.ts";
import { markOpenAiAnalysisAttemptStarted, recordOpenAiAnalysis } from "../convex/scrapedPosts.ts";
import { OpenAiProviderBlockedError, parseExtractedEventData } from "../lib/ai/extract-event-data.ts";
import { CAROUSEL_EVENT_EXTRACTION_ANALYSIS_PROTOCOL } from "../lib/ai/openai-analysis-protocol.ts";
import { processIngestionPost } from "../lib/pipeline/ingestion/post-processor.ts";
import { createEmptyHandleSummary } from "../lib/pipeline/ingestion/reporting.ts";

const urls = [0, 1].map((index) => `https://images.apifyusercontent.com/pipeline-${index}.jpg`);
const post = { username: "qa_carousel", postId: "qa-pipeline-carousel", caption: "A venue recap.", altText: null,
  postType: "Sidecar", postedAt: "2026-10-01T12:00:00.000Z", locationName: null,
  instagramPostUrl: "https://www.instagram.com/p/qa_pipeline_carousel/", imageUrl: urls[0], imageUrls: urls,
  imageSlides: urls.map((url, index) => ({ index, imageUrls: [url], mediaType: "image" })), imageSlideCount: 2 };
function noEvent(options) {
  const date = { exact_text: "", source: "unknown", is_relative: false, resolved_date: "", slide_index: null };
  const time = { exact_text: "", source: "unknown", status: "not_stated", slide_index: null };
  const shared = { applies_to_all: false, value: "", evidence: "", source: "unknown", slide_index: null };
  return parseExtractedEventData({ extraction_contract_version: "event_evidence_v2", is_event: false,
    non_event_reason: "Past venue recap.", title: "", date: "", time: "", venue: "", city: "", country: "",
    price: "", currency: "", artists: [], category: "", description: "", confidence: 0,
    reasoning_notes: "", source_caption: post.caption, source_url: post.instagramPostUrl,
    date_evidence: date, time_evidence: time, source_conflicts: [], schedule_entries: [],
    shared_schedule_context: { venue: shared, time: shared },
    field_confirmation: Object.fromEntries(["title", "location", "location_name", "price", "start_time", "short_description", "artists"]
      .map((field) => [field, { confidence: 0, found_in: [], evidence: "", evidence_snippets: [], notes: "" }])),
    _extractionPolicyVersion: "event_quality_v1", _carouselContractVersion: "carousel_evidence_v1",
    _carouselMedia: { version: 1, knownSlideCount: options.carouselKnownSlideCount, images: options.carouselImages },
    _imageCoverage: options.imageCoverage, _openaiUsage: { model: "gpt-6-luna" } });
}
async function run({ cached, unavailableSlide, hybrid } = {}) {
  const calls = [];
  let blocked = false;
  const retained = [];
  let downloads = 0, transports = 0, partial = false, recorded;
  const summary = createEmptyHandleSummary(post.username);
  const client = {
    query: async (name) => name === "events:getInstagramSourceOccurrenceReceipt" ? null : [],
    action: async (name, args) => {
      assert.equal(name, "mediaActions:persistInstagramCarouselImage");
      retained.push(args.slideIndex);
      return { slideIndex: args.slideIndex, checksumSha256: args.expectedChecksumSha256,
        assetId: `asset-${args.slideIndex}`, storageId: `storage-${args.slideIndex}`, url: `https://stored.test/${args.slideIndex}` };
    },
    mutation: async (name, args) => {
      if (name === "scrapedPosts:markOpenAiAnalysisAttemptStarted") {
        assert.equal(args.protocol, CAROUSEL_EVENT_EXTRACTION_ANALYSIS_PROTOCOL);
        if (args.terraProviderOwner) {
          assert.equal(recorded.model, "gpt-6-luna");
          if (hybrid === "limit") return { recorded: false, reason: "budget_exhausted" };
        }
        assert.equal(retained.length, unavailableSlide === undefined ? 2 : 1);
        return { recorded: true };
      }
      if (name === "scrapedPosts:recordOpenAiAnalysis") {
        recorded = args;
        assert.equal(args.carouselImages.length, retained.length);
        assert.deepEqual(JSON.parse(args.resultJson)._carouselMedia.images.map((image) => image.slideIndex), retained.sort());
        return { recorded: true };
      }
      if ((hybrid || cached) && name === "events:reconcileInstagramSourceOccurrenceReceipt") {
        assert.deepEqual(args.plan.expectedKeys, []);
        return null;
      }
      assert.equal(name, "reconciliationIngress:reconcileIngestionPlan", "Non-events must never mutate event records.");
      return { authority: "legacy", outcomes: [] };
    },
  };
  await processIngestionPost({ client, post, handle: post.username, summary,
    requireCachedAnalysisOnly: cached !== undefined,
    canonicalVenueNamesByHandle: {}, venueNameOverridesByHandle: {}, configuredVenueNamesByHandle: {}, serviceSecret: "qa-secret",
    processingFence: { handle: post.username, scrapedPostId: "qa-source", postId: post.postId,
      instagramPostUrl: post.instagramPostUrl, owner: "qa-owner", sourceRevision: 1 },
    onSourceCoveragePartial: () => { partial = true; },
    ...(cached ? { cachedAnalysisJson: cached.resultJson, cachedAnalysisContractVersion: "event_evidence_v2",
      cachedAnalysisImageSourceUrl: cached.imageSourceUrl, cachedAnalysisImageChecksumSha256: cached.imageChecksumSha256 } : {}),
    providerExecution: { terraProviderOwner: "qa-provider", claim: async () => ({ claimed: true }),
      release: async () => {}, block: async () => { blocked = true; } },
  }, {
    downloadImage: async (url) => {
      downloads += 1;
      assert.equal(cached, undefined, "Cached retries must not download image inputs.");
      if (url === urls[unavailableSlide]) throw new Error("Unavailable sibling.");
      return { imageBuffer: Buffer.from(`original-${url}`), contentType: "image/jpeg", sourceUrl: url };
    },
    normalizeToJpeg: async (bytes) => ({ imageBuffer: bytes, mimeType: "image/jpeg", wasConverted: false }),
    extractEventDataFromPost: async (options) => {
      assert.equal(cached, undefined, "Cached retries must not call a provider.");
      assert.equal(options.imageDataUrls.length, retained.length);
      assert.equal(options.carouselImages.length, retained.length);
      assert.equal(options.carouselKnownSlideCount, 2);
      await options.beforeTransport(); options.onTransportStarted?.(); transports += 1;
      calls.push(options);
      const base = noEvent(options);
      if (!hybrid) return base;
      if (options.terraReview && hybrid === "blocked") throw new OpenAiProviderBlockedError(429, "QA");
      if (options.terraReview && hybrid === "failed") throw new Error("QA");
      if (options.terraReview && hybrid === "lost") return base;
      const title = "QA Concert";
      const venue = options.terraReview ? "QA Venue" : "";
      const exact = "17.10.2025";
      return parseExtractedEventData({ ...base, is_event: true, non_event_reason: "", venue,
        _openaiUsage: { model: options.terraReview ? "gpt-6.1-terra" : "gpt-6-luna" },
        schedule_entries: [{ title, date: "2025-10-17", venue, time: "", artists: [], category: "nightlife",
          price: "", currency: "", description: "", source_text: title, source_slide_indexes: [0],
          date_evidence: { source: "poster", is_relative: false, exact_text: exact, resolved_date: "2025-10-17", slide_index: 0 },
          time_evidence: base.time_evidence, poster_evidence: [{ slide_index: 0, text: exact + " " + title }],
          text_evidence: [], source_conflicts: [] }] });

    },
  });
  return { downloads, transports, partial, recorded, summary, calls, blocked };
}
const originalInfo = console.info, originalError = console.error;
console.info = () => {}; console.error = () => {};
try {
  const previous = process.env.OPENAI_TERRA_REVIEW_ENABLED;
  try {
    process.env.OPENAI_TERRA_REVIEW_ENABLED = "false";
    assert.equal((await run({ hybrid: "ok" })).transports, 1);
    process.env.OPENAI_TERRA_REVIEW_ENABLED = "true";
    assert.equal((await run()).transports, 1, "Two images alone cannot trigger review.");
    const accepted = await run({ hybrid: "ok" });
    assert.equal(accepted.transports, 2, JSON.stringify(accepted.summary.errors));
    assert.equal(accepted.recorded.model, "gpt-6.1-terra");
    assert.equal(accepted.recorded.finishTerra, true);
    assert.deepEqual(accepted.summary.errors, []);
    assert.equal(accepted.downloads, 2);
    assert.deepEqual(accepted.calls[0].imageDataUrls, accepted.calls[1].imageDataUrls);
    assert.equal((await run({ cached: accepted.recorded })).transports, 0);
    for (const hybrid of ["limit", "lost", "failed", "blocked"]) {
      const fallback = await run({ hybrid });
      assert.equal(fallback.transports, hybrid === "limit" ? 1 : 2);
      assert.equal(fallback.blocked, hybrid === "blocked");
      assert.equal(fallback.recorded.model, "gpt-6-luna");
      assert.equal(fallback.summary.failedExtractions, 0, JSON.stringify(fallback.summary.errors));
      assert.equal((await run({ cached: fallback.recorded })).transports, 0);
    }
  } finally {
    if (previous === undefined) delete process.env.OPENAI_TERRA_REVIEW_ENABLED;
    else process.env.OPENAI_TERRA_REVIEW_ENABLED = previous;
  }
  const full = await run();
  assert.equal(full.downloads, 2); assert.equal(full.transports, 1); assert.equal(full.partial, false);
  assert.equal(full.summary.insertedEvents, 0); assert.equal(JSON.parse(full.recorded.resultJson)._imageCoverage.complete, true);
  const replay = await run({ cached: full.recorded });
  assert.equal(replay.downloads, 0); assert.equal(replay.transports, 0); assert.equal(replay.recorded, undefined);
  assert.equal(replay.summary.insertedEvents, 0);
  const partial = await run({ unavailableSlide: 1 });
  assert.equal(partial.transports, 1); assert.equal(partial.partial, true);
  assert.equal(JSON.parse(partial.recorded.resultJson)._imageCoverage.complete, false);
  assert.deepEqual(partial.recorded.carouselImages.map((image) => image.slideIndex), [0]);
} finally { console.info = originalInfo; console.error = originalError; }
console.log("Carousel pipeline QA passed: independently retained slides precede one extraction transport, exact durable bundle, partial-source truth, zero-transport cached retries and no event writes for recaps.");
{
  const previousInfo = console.info, previousError = console.error; console.info = () => {}; console.error = () => {};
  try {
    for (const cachedOptions of [{}, { cachedAnalysisJson: "{", cachedAnalysisContractVersion: "event_evidence_v2" },
      { cachedAnalysisJson: JSON.stringify({ extraction_contract_version: "event_evidence_v2", is_event: true }), cachedAnalysisContractVersion: "event_evidence_v2" },
      { cachedAnalysisJson: "{}", cachedAnalysisContractVersion: "event_evidence_v1" }]) {
      let providerCalls = 0, dataCalls = 0;
      const rejectProvider = async () => { providerCalls++; throw new Error("No provider call is authorized for cached-only recovery."); };
      const rejectData = async () => { dataCalls++; throw new Error("Invalid cache must fail before data access."); };
      const summary = createEmptyHandleSummary(post.username);
      await assert.rejects(() => processIngestionPost({ client: { query: rejectData, action: rejectData, mutation: rejectData }, post, handle: post.username,
        summary, canonicalVenueNamesByHandle: {}, venueNameOverridesByHandle: {}, configuredVenueNamesByHandle: {}, serviceSecret: "qa-secret",
        requireCachedAnalysisOnly: true, ...cachedOptions }, { downloadImage: rejectProvider, normalizeToJpeg: rejectProvider, extractEventDataFromPost: rejectProvider }),
        /valid current cached analysis; fresh extraction is disabled/u);
      assert.equal(providerCalls, 0); assert.equal(dataCalls, 0); assert.equal(summary.insertedEvents, 0);
    }
  } finally { console.info = previousInfo; console.error = previousError; }
}
console.log("Cached-only rejection QA passed.");

{
  const luna = { extraction_contract_version: "event_evidence_v2", _openaiUsage: { model: "gpt-6-luna" },
    is_event: true, non_event_reason: "", venue: "", schedule_entries: [{ venue: "A" }] };
  const multi = { ...luna, schedule_entries: [{ venue: "A" }, { venue: "B" }] };
  const terra = { ...multi, _openaiUsage: { model: "gpt-6.1-terra" } };
  assert.equal(terraReviewReason(luna), null);
  assert.equal(terraReviewReason(multi), "multiple_events");
  assert.equal(terraReviewReason({ ...multi, is_event: false }), null);
  assert.equal(terraReviewReason(terra), null);
  assert.equal(terraReviewReason({ ...luna, source_conflicts: [{ field: "venue" }] }), "venue_conflict");
  assert.equal(terraReviewReason({ ...luna, schedule_entries: [{ venue: "A", source_conflicts: [{ field: "location" }] }] }), "venue_conflict");
  assert.equal(terraReviewReason({ ...luna, schedule_entries: [{ venue: " " }] }), "missing_venue");
  assert.equal(terraReviewReason({ ...luna, source_conflicts: [{ field: "date" }] }), null);
  assert.equal(usableTerraReview(multi, { ...terra, schedule_entries: [{}] }), false);
  assert.equal(usableTerraReview(multi, { ...terra, schedule_entries: [{}, {}] }), false);
  assert.equal(usageSample({ usage: { input_tokens: 1000, output_tokens: 100,
    input_tokens_details: { cached_tokens: 200, cache_write_tokens: 100 } } }, "gpt-6.1-terra").micros, 1335);

  const previousSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "qa-hybrid-secret";
  try {
    const source = { _id: "saved", handle: "qa", sourceRevision: 1, processingStatus: "processing",
      processingLeaseOwner: "owner", processingLeaseExpiresAt: Date.now() + 300_000 };
    const budget = { _id: "budget", chargedMicros: 0, reservedMicros: 0, reconciledCount: 0 };
    const lease = { owner: "provider", leaseExpiresAt: Date.now() + 300_000 };
    const ctx = { db: {
      get: async id => id === source._id ? source : null,
      patch: async (id, patch) => Object.assign(id === source._id ? source : budget, patch),
      query: table => ({ withIndex: () => ({ unique: async () =>
        table === "ingestionProviderLeases" ? lease : budget }) }),
    } };
    const fence = { handle: "qa", scrapedPostId: "saved", sourceRevision: 1, owner: "owner", serviceSecret: process.env.CRON_SECRET };
    const attempt = { ...fence, protocol: "qa", dailyRequestLimit: 2, budgetDayKey: "2026-12-19" };
    const review = { ...attempt, terraProviderOwner: "provider" };
    const save = { ...fence, model: "gpt-6-luna", resultJson: JSON.stringify(multi), inputTokens: 10 };
    const finish = { ...fence, model: "gpt-6.1-terra", resultJson: JSON.stringify(terra), finishTerra: true };
    const start = args => markOpenAiAnalysisAttemptStarted._handler(ctx, args);
    const record = args => recordOpenAiAnalysis._handler(ctx, args);
    assert.equal((await start(attempt)).recorded, true);
    assert.equal((await start(review)).recorded, false);
    assert.equal((await record(save)).recorded, true);
    await assert.rejects(record(finish), /reserved Luna/u);
    assert.equal((await start({ ...review, dailyRequestLimit: 1 })).reason, "budget_exhausted");
    assert.equal((await start({ ...review, terraProviderOwner: "other" })).reason, "insufficient_lease");
    assert.equal(budget.chargedMicros, 1);
    assert.equal((await start(review)).recorded, true);
    assert.equal((await start(review)).recorded, false);
    assert.equal((await start(attempt)).recorded, false);
    assert.equal(source.analysisResultJson, save.resultJson);
    assert.equal(source.analysisTerraReview.lunaInputTokens, 10);
    await assert.rejects(record({ ...finish, sourceRevision: 2 }), /stale/u);
    await assert.rejects(record({ ...finish, resultJson: save.resultJson }), /reserved Luna/u);
    assert.equal((await record(finish)).recorded, true);
    assert.equal((await record(finish)).recorded, false);
    assert.equal((await record(save)).recorded, false);
    assert.equal(source.analysisResultJson, finish.resultJson);
    assert.equal(budget.chargedMicros, 2);
  } finally {
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
  }
}
console.log("Hybrid QA passed for routing, durable Luna fallback, replay, model pricing and shared budget.");
