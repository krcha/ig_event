import { reviewUnboundOccurrence } from "../lib/pipeline/ingestion/occurrence-comparison.ts";
import { strict as reviewAssert } from "node:assert";

{
  const normalizedFields = { extractionContractVersion: "event_evidence_v2", moderationAutoApproved: true };
  const event = { status: "approved", title: "Unbound title", normalizedFieldsJson: JSON.stringify(normalizedFields) };
  const candidate = reviewUnboundOccurrence({ kind: "ok", event, normalizedFields });
  reviewAssert.equal(candidate.status, "pending");
  reviewAssert.equal(JSON.parse(candidate.normalizedFieldsJson).moderationAutoApproved, false);
  reviewAssert.equal(event.status, "approved");
  reviewAssert.equal(reviewUnboundOccurrence({ kind: "ok", event, normalizedFields: {} }), event);
}
import assert from "node:assert/strict";

import { parseExtractedEventData } from "../lib/ai/extract-event-data.ts";
import {
  bindSourceOccurrenceMetadata,
  createEmptyIngestionSummary,
  isExistingEventEligibleForDurableMediaRetry,
  processIngestionPostWithExtractionForTesting,
} from "../lib/pipeline/run-instagram-ingestion.ts";
import { isCanonicallyGroundedApprovedEvent } from "../convex/publicEventGrounding.ts";
import { assertPersistedServiceSourcePolicy } from "../convex/eventDomain/sourceApproval.ts";
import {
  assertServiceCreateEventPolicy,
  hasEventEvidenceV2AutoApproval,
} from "../lib/events/event-update-precondition.ts";
import {
  isReviewablySourceGroundedApprovedEvent,
  reviewedTitleEvidenceMatchesBoundScheduleRow,
} from "../convex/internal/eventRepairs/reviewedStructuredCorrections.ts";
import { reviewedScheduleDateMatchesEventDate } from "../convex/internal/eventRepairs/reviewedCaptionEvidence.ts";
import {
  createEvent,
  listPublicCalendarEventsWindowPaginated,
  listPublicEventsWindow,
  repairReviewedStructuredEventEvidence,
  repairReviewedStructuredEventCaptionVenue,
  repairReviewedStructuredEventVenue,
  repairReviewedMultiSourceEventVenue,
  repairTrustedV2EventVenue,
  recordInstagramSourceOccurrenceSatisfaction,
  updateEventAndRecordInstagramSourceOccurrenceSatisfaction,
} from "../convex/events.ts";
import { markOpenAiAnalysisAttemptStarted } from "../convex/scrapedPosts.ts";
import { renameReferencedVenueWithReviewedEvents } from "../convex/venues.ts";

function isoDateDaysFromNow(offsetDays) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function confirmation(evidence) {
  return {
    confidence: 0.99,
    found_in: ["caption"],
    evidence,
    evidence_snippets: [{ source: "caption", text: evidence }],
    notes: "Durability boundary QA fixture.",
  };
}

const eventDate = isoDateDaysFromNow(90);
const extractionFixture = {
  extraction_contract_version: "event_evidence_v2",
  is_event: true,
  non_event_reason: "",
  title: "Boundary QA Concert",
  date: eventDate,
  time: "20:00",
  venue: "Boundary QA Hall",
  city: "Belgrade",
  country: "Serbia",
  price: "",
  currency: "",
  artists: ["Boundary Artist"],
  category: "music",
  description: "Boundary Artist performs.",
  confidence: 0.99,
  reasoning_notes: "Exact source evidence.",
  source_caption: `Boundary QA Concert with Boundary Artist on ${eventDate} at 20:00.`,
  source_url: "https://www.instagram.com/p/BOUNDARYV2/",
  date_evidence: {
    exact_text: eventDate,
    source: "caption",
    is_relative: false,
    resolved_date: eventDate,
  },
  time_evidence: {
    status: "start_time_stated",
    exact_text: "20:00",
    source: "caption",
  },
  source_conflicts: [],
  shared_schedule_context: {
    venue: {
      applies_to_all: false,
      value: "",
      evidence: "",
      source: "unknown",
    },
    time: {
      applies_to_all: false,
      value: "",
      evidence: "",
      source: "unknown",
    },
  },
  schedule_entries: [],
  _openaiUsage: {
    model: "gpt-5-mini-2025-08-07",
    inputTokens: 1_234,
    outputTokens: 321,
    totalTokens: 1_555,
  },
  field_confirmation: {
    title: confirmation("Boundary QA Concert"),
    location: confirmation("Belgrade"),
    location_name: confirmation("Boundary QA Hall"),
    price: confirmation(""),
    start_time: confirmation("20:00"),
    short_description: confirmation("Boundary Artist performs"),
    artists: confirmation("Boundary Artist"),
  },
};

const serializedExtraction = JSON.stringify(extractionFixture);
const reviewedTitleRows = {
  schedule_entries: [
    { date: eventDate, source_text: "Monday Boundary QA Concert" },
    { date: eventDate, source_text: "Tuesday Neighboring Event" },
  ],
};
const reviewedTitleRowArgs = {
  currentFields: { splitEventIndex: 1, rowSourceText: "Monday Boundary QA Concert" },
  rawExtraction: reviewedTitleRows,
  eventDate,
  nextTitle: "Boundary QA Concert",
  titleEvidence: "Monday Boundary QA Concert",
};
assert.equal(reviewedTitleEvidenceMatchesBoundScheduleRow(reviewedTitleRowArgs), true);
assert.equal(reviewedTitleEvidenceMatchesBoundScheduleRow({
  ...reviewedTitleRowArgs,
  nextTitle: "Neighboring Event",
  titleEvidence: "Tuesday Neighboring Event",
}), false, "A neighboring schedule row cannot prove this event's title.");
assert.equal(reviewedTitleEvidenceMatchesBoundScheduleRow({
  ...reviewedTitleRowArgs,
  currentFields: { splitEventIndex: 2, rowSourceText: "Monday Boundary QA Concert" },
}), false, "The split row index and persisted row text must agree.");
assert.equal(reviewedTitleEvidenceMatchesBoundScheduleRow({
  ...reviewedTitleRowArgs,
  eventDate: isoDateDaysFromNow(91),
}), false, "A schedule row for another date cannot prove the event title.");
assert.equal(reviewedTitleEvidenceMatchesBoundScheduleRow({
  ...reviewedTitleRowArgs,
  nextTitle: "Unattested Artist",
}), false, "The replacement title must occur in the exact schedule row.");
const openingRowText = "Otvaranje kluba VIBE zakazano je za 16. oktobar od 22 \u010dasa";
const openingTitleArgs = {
  currentFields: { splitEventIndex: 1, rowSourceText: openingRowText },
  rawExtraction: { schedule_entries: [{ date: "16.10.2026", source_text: openingRowText }] },
  eventDate: "2026-10-16",
  nextTitle: "Otvaranje kluba VIBE",
  titleEvidence: openingRowText,
};
assert.equal(reviewedTitleEvidenceMatchesBoundScheduleRow(openingTitleArgs), true, "An explicit DD.MM.YYYY date must bind the same ISO event date.");
assert.equal(reviewedTitleEvidenceMatchesBoundScheduleRow({ ...openingTitleArgs, eventDate: "2026-10-17" }), false, "A differently formatted row must not bind another day.");
{
  const title = "AFTER АФТЕР";
  const caption = "Interaktivna monodrama AFTER АФТЕР postavlja pitanja.\n📅 18.01.2027. | 20.00";
  const date = "2027-01-18";
  const row = {
    title, date, source_text: "18.01.2027. | 20.00 | Be-Ge teatar, Bulevar kralja Aleksandra 77",
    date_evidence: { source: "caption", exact_text: "18.01.2027.", resolved_date: date, is_relative: false },
  };
  const fields = { splitEventIndex: 1, splitEventTotal: 1, rowSourceText: row.source_text,
    sourceGroundingSourceCaption: caption, dateEvidenceVerified: true, dateEvidenceResolvedDate: date,
    dateEvidenceText: row.date_evidence.exact_text };
  const raw = { title, date, is_event: true, source_caption: caption, schedule_entries: [row] };
  const check = patch => reviewedTitleEvidenceMatchesBoundScheduleRow({
    currentFields: fields, rawExtraction: raw, eventDate: date, nextTitle: title, titleEvidence: title, ...patch,
  });
  assert.equal(check({}), true, "A corroborated performance name can be separate from the schedule time and address.");
  for (const patch of [{ titleEvidence: row.source_text }, { eventDate: "2027-01-19" }, { nextTitle: "AFTER" }]) {
    assert.equal(check(patch), false);
  }
  for (const patch of [{ splitEventIndex: 2 }, { splitEventTotal: 2 }, { rowSourceText: "other" },
    { dateEvidenceVerified: false }, { sourceGroundingSourceCaption: "Changed" }]) {
    assert.equal(check({ currentFields: { ...fields, ...patch } }), false);
  }
  for (const patch of [{ title: "Other" }, { is_event: false }, { date: "2027-01-19" }, { source_caption: "Changed" },
    { schedule_entries: [row, { ...row, title: "Other" }] }, { schedule_entries: [{ ...row, title: "Other" }] },
    { schedule_entries: [{ ...row, date_evidence: { ...row.date_evidence, is_relative: true } }] }]) {
    assert.equal(check({ rawExtraction: { ...raw, ...patch } }), false);
  }
  for (const other of ["AFTER АФТЕРИ 18.01.2027.", "AFTER АФТЕР 19.01.2027.", "18.01.2027."]) {
    assert.equal(check({ currentFields: { ...fields, sourceGroundingSourceCaption: other },
      rawExtraction: { ...raw, source_caption: other } }), false);
  }
}
for (const [source, event, expected] of [
  ["2026-10-16", "2026-10-16", true],
  ["16.10.2026", "2026-10-16", true],
  ["29.02.2024", "2024-02-29", true],
  ["16.10.2025", "2026-10-16", false],
  ["17.10.2026", "2026-10-16", false],
  ["10/16/2026", "2026-10-16", false],
  ["16.10.26", "2026-10-16", false],
  ["16.1.2026", "2026-01-16", false],
  ["16.10.2026.", "2026-10-16", false],
  ["29.02.2026", "2026-02-29", false],
  ["2026-02-29", "2026-02-29", false],
  ["31.04.2026", "2026-04-31", false],
  ["00.10.2026", "2026-10-00", false],
  ["16.13.2026", "2026-13-16", false],
  [undefined, "2026-10-16", false],
]) {
  assert.equal(reviewedScheduleDateMatchesEventDate(source, event), expected, `Compare explicit schedule date ${source} with ${event}.`);
}
const parsedCachedExtraction = parseExtractedEventData(
  JSON.parse(serializedExtraction),
);
assert.deepEqual(parsedCachedExtraction._openaiUsage, extractionFixture._openaiUsage);
assert.equal(
  JSON.stringify(parsedCachedExtraction),
  serializedExtraction,
  "The canonical v2 fixture must preserve _openaiUsage and its existing schema order.",
);
const {
  _openaiUsage: reorderedUsage,
  field_confirmation: reorderedFieldConfirmation,
  ...reorderedExtractionFields
} = extractionFixture;
const reorderedSerializedExtraction = JSON.stringify({
  ...reorderedExtractionFields,
  field_confirmation: reorderedFieldConfirmation,
  _openaiUsage: reorderedUsage,
});
assert.notEqual(
  JSON.stringify(
    parseExtractedEventData(JSON.parse(reorderedSerializedExtraction)),
  ),
  reorderedSerializedExtraction,
  "The regression fixture must prove that valid persisted JSON can change byte order when parsed.",
);

function indexCriteria(configure) {
  const criteria = {};
  const builder = {
    eq(field, value) {
      criteria[field] = value;
      return builder;
    },
  };
  configure(builder);
  return criteria;
}

async function withoutIngestionConsole(callback) {
  const originalInfo = console.info;
  const originalError = console.error;
  console.info = () => {};
  console.error = () => {};
  try {
    return await callback();
  } finally {
    console.info = originalInfo;
    console.error = originalError;
  }
}

const previousCronSecret = process.env.CRON_SECRET;
process.env.CRON_SECRET = "qa-event-evidence-v2-secret";
try {
  const now = Date.now();
  let legacyPost = {
    _id: "scraped-post-v2-upgrade",
    handle: "boundary_venue",
    username: "boundary_venue",
    postId: "BOUNDARYV2",
    instagramPostUrl: extractionFixture.source_url,
    imageUrls: [],
    sourceRevision: 7,
    processingStatus: "processing",
    processingLeaseOwner: "qa-upgrade-owner",
    processingLeaseExpiresAt: now + 60_000,
    analysisRevision: 7,
    analysisResultJson: JSON.stringify({ title: "Legacy cached result" }),
    analysisCompletedAt: now - 1_000,
    analysisModel: "gpt-4.1-mini",
    analysisAttemptRevision: 7,
    analysisAttemptStartedAt: now - 2_000,
    analysisAttemptOwner: "old-owner",
    analysisAttemptProtocol: "openai-responses:event-extraction:legacy",
    analysisAttemptBudgetDayKey: "2026-08-10",
  };
  const budgets = [];
  const upgradeCtx = {
    auth: { getUserIdentity: async () => null },
    db: {
      async get(id) {
        return id === legacyPost._id ? legacyPost : null;
      },
      async patch(id, patch) {
        assert.equal(id, legacyPost._id);
        legacyPost = { ...legacyPost, ...structuredClone(patch) };
      },
      async insert(table, value) {
        assert.equal(table, "ingestionDailyBudgets");
        budgets.push({ _id: `budget-${budgets.length + 1}`, ...structuredClone(value) });
        return budgets.at(-1)._id;
      },
      query(table) {
        assert.equal(table, "ingestionDailyBudgets");
        return {
          withIndex(_index, configure) {
            const criteria = indexCriteria(configure);
            return {
              async unique() {
                return budgets.find((budget) => budget.key === criteria.key) ?? null;
              },
            };
          },
        };
      },
    },
  };
  const upgradeArgs = {
    handle: legacyPost.handle,
    scrapedPostId: legacyPost._id,
    postId: legacyPost.postId,
    instagramPostUrl: legacyPost.instagramPostUrl,
    owner: "qa-upgrade-owner",
    sourceRevision: 7,
    protocol: "openai-responses:event-extraction:event_evidence_v2",
    budgetDayKey: "2026-08-11",
    dailyRequestLimit: 10,
    serviceSecret: process.env.CRON_SECRET,
  };
  const upgradeStarted = await markOpenAiAnalysisAttemptStarted._handler(
    upgradeCtx,
    upgradeArgs,
  );
  assert.equal(upgradeStarted.recorded, true);
  assert.equal(upgradeStarted.reason, "started");
  assert.ok(upgradeStarted.startedAt >= now);
  assert.equal(legacyPost.analysisResultJson, undefined);
  assert.equal(legacyPost.analysisRevision, undefined);
  assert.equal(legacyPost.analysisContractVersion, undefined);
  assert.equal(legacyPost.analysisAttemptRevision, 7);
  assert.equal(legacyPost.analysisAttemptOwner, upgradeArgs.owner);
  assert.equal(legacyPost.analysisAttemptProtocol, upgradeArgs.protocol);
  assert.equal(budgets.length, 1);
  assert.equal(budgets[0].chargedMicros, 1);
  assert.deepEqual(
    await markOpenAiAnalysisAttemptStarted._handler(upgradeCtx, upgradeArgs),
    { recorded: false, reason: "already_started" },
    "A same-revision legacy cache may start exactly one v2 upgrade attempt.",
  );
  assert.equal(budgets.length, 1);
  assert.equal(budgets[0].chargedMicros, 1);

  const postId = "BOUNDARYV2";
  const sourceUrl = `https://www.instagram.com/p/${postId}/`;
  const sourceCaption = extractionFixture.source_caption;
  const sourcePostedAt = new Date(now - 86_400_000).toISOString();
  const imageSourceUrl = "https://images.example.test/boundary-v2.jpg";
  const imageStorageId = "storage-boundary-v2";
  const imageChecksum = "a".repeat(64);
  const rawExtractionJson = serializedExtraction;

  function makeNormalizedFields(extractionMode, dateEvidenceSource) {
    return {
      extractionContractVersion: "event_evidence_v2",
      extractionIsEvent: true,
      extractionNonEventReason: "",
      extractionSourceConflicts: [],
      extractionSourceConflictCount: 0,
      sourceConflictFields: [],
      extractionMode,
      sourceGroundingVersion: 5,
      sourceGroundingEvidence: "persisted_openai_event_evidence_v2",
      sourceGroundingInstagramHandle: "boundary_venue",
      sourceGroundingInstagramPostId: postId,
      sourceGroundingInstagramPostUrl: sourceUrl,
      sourceGroundingSourceCaption: sourceCaption,
      dateEvidenceVerified: true,
      timeEvidenceVerified: true,
      identityEvidenceVerified: true,
      venueEvidenceVerified: true,
      structuredEvidenceVerified: true,
      dateEvidenceText: eventDate,
      dateEvidenceSource,
      dateEvidenceIsRelative: false,
      dateEvidenceResolvedDate: eventDate,
      timeEvidenceKind: "start_time_stated",
      timeSource: "caption",
      timeEvidenceText: "20:00",
      timeConfidence: 0.99,
      timeStatus: "confirmed",
      title: extractionFixture.title,
      normalizedDate: eventDate,
      time: extractionFixture.time,
      normalizedVenue: extractionFixture.venue,
      artists: extractionFixture.artists,
      approvalTitleSensible: true,
      normalizedIsValid: true,
      titleUsedFallback: false,
      dateSuspiciousYear: false,
      moderationAutoApproved: true,
      moderationAutoApproveRule: "event_evidence_v2",
      moderationPendingReasons: [],
      moderationConfidenceScore: 0.99,
    };
  }

  function makeEvent(extractionMode = "poster") {
    const dateEvidenceSource = extractionMode === "poster" ? "poster" : "caption";
    return {
      _id: `event-${extractionMode}`,
      _creationTime: now,
      title: extractionFixture.title,
      date: eventDate,
      time: extractionFixture.time,
      timeSource: "caption",
      timeEvidenceText: "20:00",
      timeConfidence: 0.99,
      timeStatus: "confirmed",
      timeEvidenceKind: "start_time_stated",
      dateEvidenceText: eventDate,
      dateEvidenceSource,
      dateEvidenceIsRelative: false,
      dateEvidenceResolvedDate: eventDate,
      sourceConflictFields: [],
      venue: extractionFixture.venue,
      artists: extractionFixture.artists,
      eventType: "music",
      status: "approved",
      createdAt: now,
      updatedAt: now,
      instagramPostId: postId,
      instagramPostUrl: sourceUrl,
      sourceCaption,
      sourcePostedAt,
      rawExtractionJson,
      normalizedFieldsJson: JSON.stringify(
        makeNormalizedFields(extractionMode, dateEvidenceSource),
      ),
      ...(extractionMode === "poster"
        ? {
            imageStorageId,
            imageUrl: "https://storage.example.test/boundary-v2.jpg",
          }
        : {}),
    };
  }

  function makePersistedPost(extractionMode = "poster") {
    return {
      _id: "persisted-boundary-v2",
      handle: "boundary_venue",
      username: "boundary_venue",
      postId,
      caption: sourceCaption,
      instagramPostUrl: sourceUrl,
      postedAt: sourcePostedAt,
      sourceRevision: 3,
      analysisRevision: 3,
      analysisResultJson: rawExtractionJson,
      analysisContractVersion: "event_evidence_v2",
      analysisIsEvent: true,
      analysisModel: "gpt-5-mini-2025-08-07",
      imageUrls: extractionMode === "poster" ? [imageSourceUrl] : [],
      ...(extractionMode === "poster"
        ? {
            analysisImageSourceUrl: imageSourceUrl,
            analysisImageChecksumSha256: imageChecksum,
            imageStorageId,
          }
        : {}),
    };
  }

  function makePosterAsset(overrides = {}) {
    return {
      _id: "asset-boundary-v2",
      sourceKey: `instagram-post:${postId}`,
      storageId: imageStorageId,
      url: "https://storage.example.test/boundary-v2.jpg",
      checksumSha256: imageChecksum,
      ...overrides,
    };
  }

  function makeGroundingCtx(persistedPost, assets) {
    let posterQueries = 0;
    return {
      ctx: {
        db: {
          query(table) {
            return {
              withIndex(_index, configure) {
                const criteria = indexCriteria(configure);
                return {
                  async take(limit) {
                    if (table === "scrapedPosts") {
                      return [persistedPost]
                        .filter(
                          (post) =>
                            post.handle === criteria.handle &&
                            post.postId === criteria.postId,
                        )
                        .slice(0, limit);
                    }
                    if (table === "mediaAssets") {
                      posterQueries += 1;
                      return assets
                        .filter((asset) => asset.sourceKey === criteria.sourceKey)
                        .slice(0, limit);
                    }
                    throw new Error(`Unexpected grounding table ${table}`);
                  },
                };
              },
            };
          },
        },
      },
      get posterQueries() {
        return posterQueries;
      },
    };
  }

  const posterEvent = makeEvent("poster");
  const posterPost = makePersistedPost("poster");
  const exactPosterGrounding = makeGroundingCtx(posterPost, [makePosterAsset()]);
  assert.equal(
    hasEventEvidenceV2AutoApproval(posterEvent.normalizedFieldsJson, posterEvent),
    true,
    "The exact poster fixture must satisfy the local v2 public-field attestation.",
  );
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(exactPosterGrounding.ctx, posterEvent),
    true,
    "Exact persisted poster storage and checksum evidence must authorize publication.",
  );
  assert.equal(exactPosterGrounding.posterQueries, 1);
  for (const model of [
    "gpt-5-mini", "gpt-5-mini-2025-08-07",
    "gpt-6-luna", "gpt-6-luna-2026-10-01",
  ]) {
    const grounding = makeGroundingCtx(
      { ...posterPost, analysisModel: model }, [makePosterAsset()],
    );
    await assert.doesNotReject(
      assertPersistedServiceSourcePolicy(grounding.ctx, posterEvent),
      `${model} must authorize service approval with exact persisted poster evidence.`,
    );
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(grounding.ctx, posterEvent),
      true,
      `${model} must authorize publication with exact persisted poster evidence.`,
    );
  }
  for (const model of [
    undefined, "gpt-4.1-mini", "gpt-5-mini-spoofed", "gpt-6-luna-spoofed",
    "gpt-6-luna-2026-02-30", "gpt-6-luna\n",
  ]) {
    const grounding = makeGroundingCtx(
      { ...posterPost, analysisModel: model }, [makePosterAsset()],
    );
    await assert.rejects(
      assertPersistedServiceSourcePolicy(grounding.ctx, posterEvent),
      /current persisted supported extraction-model event evidence/u,
      `${String(model)} must not authorize service approval.`,
    );
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(grounding.ctx, posterEvent),
      false,
      `${String(model)} must not authorize publication.`,
    );
  }
  for (const overrides of [
    { analysisRevision: posterPost.sourceRevision - 1 },
    { analysisIsEvent: false },
    { analysisResultJson: "stale result" },
    { analysisImageChecksumSha256: "b".repeat(64) },
  ]) {
    const grounding = makeGroundingCtx(
      { ...posterPost, analysisModel: "gpt-6-luna", ...overrides },
      [makePosterAsset()],
    );
    await assert.rejects(
      assertPersistedServiceSourcePolicy(grounding.ctx, posterEvent),
      /current persisted supported extraction-model event evidence/u,
      "Luna must retain source revision, result, event, and poster checksum guards.",
    );
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(grounding.ctx, posterEvent),
      false,
    );
  }
  const realDateNow = Date.now;
  Date.now = () => Date.parse(`${eventDate}T12:00:00.000Z`) + 7 * 86_400_000;
  try {
    assert.equal(
      hasEventEvidenceV2AutoApproval(posterEvent.normalizedFieldsJson, posterEvent),
      false,
      "New approval still rejects an event after its date has passed.",
    );
    assert.throws(
      () => assertServiceCreateEventPolicy(
        "approved",
        posterEvent.normalizedFieldsJson,
        posterEvent,
      ),
      /cannot approve an event/,
      "The service creation gate must keep its future-date requirement.",
    );
    assert.equal(
      hasEventEvidenceV2AutoApproval(
        posterEvent.normalizedFieldsJson,
        posterEvent,
        { requireFutureDate: false },
      ),
      true,
      "An existing event keeps its exact v2 attestation after the date passes.",
    );
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(
        makeGroundingCtx(posterPost, [makePosterAsset()]).ctx,
        posterEvent,
      ),
      true,
      "An approved event remains canonically grounded after its date passes.",
    );
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(
        makeGroundingCtx(posterPost, [makePosterAsset()]).ctx,
        { ...posterEvent, time: "22:00" },
      ),
      false,
      "Aged-event grounding still rejects changed public event fields.",
    );
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(
        makeGroundingCtx({ ...posterPost, caption: "Different source caption" }, [makePosterAsset()]).ctx,
        posterEvent,
      ),
      false,
      "Aged-event grounding still rejects drift in the persisted source.",
    );
    const impossibleDate = "2030-02-30";
    assert.equal(
      hasEventEvidenceV2AutoApproval(
        JSON.stringify({
          ...JSON.parse(posterEvent.normalizedFieldsJson),
          normalizedDate: impossibleDate,
          dateEvidenceResolvedDate: impossibleDate,
        }),
        { ...posterEvent, date: impossibleDate, dateEvidenceResolvedDate: impossibleDate },
        { requireFutureDate: false },
      ),
      false,
      "Removing the future-date requirement must still reject invalid calendar dates.",
    );
  } finally {
    Date.now = realDateNow;
  }
  const pastDate = isoDateDaysFromNow(-3);
  const pastCaption = sourceCaption.replace(eventDate, pastDate);
  const pastExtractionJson = JSON.stringify({
    ...extractionFixture,
    date: pastDate,
    source_caption: pastCaption,
    date_evidence: { ...extractionFixture.date_evidence, exact_text: pastDate, resolved_date: pastDate },
  });
  const pastEvent = {
    ...posterEvent,
    sourceOccurrenceKey: "instagram-occurrence-v2:aged-reviewed-source",
    date: pastDate,
    dateEvidenceText: pastDate,
    dateEvidenceResolvedDate: pastDate,
    sourceCaption: pastCaption,
    rawExtractionJson: pastExtractionJson,
    normalizedFieldsJson: JSON.stringify({
      ...makeNormalizedFields("poster", "poster"),
      normalizedDate: pastDate,
      dateEvidenceText: pastDate,
      dateEvidenceResolvedDate: pastDate,
      sourceGroundingSourceCaption: pastCaption,
      sourceOccurrenceKey: "instagram-occurrence-v2:aged-reviewed-source",
      sourceOccurrenceSourceFingerprint: "instagram-source-v2:aged-reviewed-source",
    }),
  };
  const pastPost = {
    ...posterPost,
    caption: pastCaption,
    analysisResultJson: pastExtractionJson,
  };
  const pastGrounding = makeGroundingCtx(pastPost, [makePosterAsset()]);
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(pastGrounding.ctx, pastEvent),
    true,
    "An exact persisted approved v2 event remains grounded after its date passes.",
  );
  assert.equal(await isReviewablySourceGroundedApprovedEvent(
    pastGrounding.ctx,
    pastEvent,
    "service:reviewed-correction-qa",
    "Human-reviewed correction of an aged approved source event.",
  ), true, "An aged approved event remains repairable with exact persisted v2 source proof.");
  assert.equal(await isReviewablySourceGroundedApprovedEvent(
    pastGrounding.ctx,
    {
      ...pastEvent,
      normalizedFieldsJson: JSON.stringify({
        ...JSON.parse(pastEvent.normalizedFieldsJson),
        dateEvidenceResolvedDate: eventDate,
      }),
    },
    "service:reviewed-correction-qa",
    "Human-reviewed correction of an aged approved source event.",
  ), false, "A past event with drifted date evidence cannot pass reviewed repair preflight.");

  const repairCanonicalVenueName = "Novi Bioskop Zvezda";
  const repairLegacyVenueAlias = "New Cinema Zvezda";
  const repairVenue = {
    _id: "venue-boundary-v2",
    _creationTime: now,
    name: repairCanonicalVenueName,
    instagramHandle: "boundary_venue",
    aliases: [repairLegacyVenueAlias],
    category: "music",
    publicStatus: "published",
    scrapeActive: true,
    createdAt: now,
    updatedAt: now,
  };
  const repairSource = {
    _id: "source-boundary-v2",
    _creationTime: now,
    handle: "boundary_venue",
    role: "venue",
    venueId: repairVenue._id,
    active: true,
    discoveredAt: now,
    activatedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const repairCurrentFields = {
    ...makeNormalizedFields("poster", "poster"),
    rawVenue: repairLegacyVenueAlias,
    normalizedVenue: "",
    trustedVenueSource: true,
  };
  const repairNextFields = {
    ...repairCurrentFields,
    normalizedVenue: repairCanonicalVenueName,
  };
  const repairEvent = {
    ...posterEvent,
    _id: "event-trusted-v2-venue-repair",
    venue: "",
    normalizedFieldsJson: JSON.stringify(repairCurrentFields),
  };
  const repairEvents = [repairEvent];
  const repairAudits = [];
  let repairPersistedPost = posterPost;
  const repairCtx = {
    auth: { getUserIdentity: async () => null },
    db: {
      async get(id) {
        return repairEvents.find((event) => event._id === id) ??
          (repairVenue._id === id ? repairVenue : null);
      },
      async patch(id, patch) {
        const event = repairEvents.find((candidate) => candidate._id === id);
        if (!event) throw new Error(`Unexpected trusted venue repair patch ${id}`);
        Object.assign(event, structuredClone(patch));
      },
      async insert(table, value) {
        assert.equal(table, "eventAuditLog");
        const id = `venue-repair-audit-${repairAudits.length + 1}`;
        repairAudits.push({ _id: id, ...structuredClone(value) });
        return id;
      },
      query(table) {
        if (table === "venues") {
          return {
            collect: async () => [repairVenue],
            take: async (limit) => [repairVenue].slice(0, limit),
          };
        }
        if (table === "venueIdentities") {
          return {
            withIndex: () => ({ take: async () => [] }),
          };
        }
        if (table === "events") {
          return {
            withIndex(_index, configure) {
              const criteria = indexCriteria(configure);
              return {
                async collect() {
                  return repairEvents.filter((event) => event.date === criteria.date);
                },
                async take(limit) {
                  return repairEvents
                    .filter((event) => event.date === criteria.date)
                    .slice(0, limit);
                },
              };
            },
          };
        }
        return {
          withIndex(_index, configure) {
            const criteria = indexCriteria(configure);
            const records =
              table === "instagramSources"
                ? [repairSource]
                : table === "scrapedPosts"
                  ? [repairPersistedPost]
                  : table === "mediaAssets"
                    ? [makePosterAsset()]
                    : [];
            return {
              async take(limit) {
                return records
                  .filter((record) =>
                    Object.entries(criteria).every(
                      ([field, value]) => record[field] === value,
                    ),
                  )
                  .slice(0, limit);
              },
            };
          },
        };
      },
    },
  };
  const conflictingRepairCurrentFields = {
    ...repairCurrentFields,
    rawVenue: "Explicit Other Physical Venue",
  };
  const conflictingRepairNextFields = {
    ...conflictingRepairCurrentFields,
    normalizedVenue: repairCanonicalVenueName,
  };
  const conflictingRepairEvent = {
    ...posterEvent,
    _id: "event-conflicting-v2-venue-repair",
    venue: "",
    normalizedFieldsJson: JSON.stringify(conflictingRepairCurrentFields),
  };
  repairEvents.push(conflictingRepairEvent);
  await assert.rejects(
    repairTrustedV2EventVenue._handler(repairCtx, {
      id: conflictingRepairEvent._id,
      expectedStatus: "approved",
      expectedUpdatedAt: conflictingRepairEvent.updatedAt,
      expectedNormalizedFieldsJson: conflictingRepairEvent.normalizedFieldsJson,
      nextVenue: repairCanonicalVenueName,
      nextNormalizedFieldsJson: JSON.stringify(conflictingRepairNextFields),
      moderationNote: "Explicit different physical venue must retain precedence over account identity.",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /model venue does not resolve/i,
  );
  assert.equal(conflictingRepairEvent.venue, "");
  assert.equal(repairEvents.pop(), conflictingRepairEvent);

  const venueRepairResult = await repairTrustedV2EventVenue._handler(repairCtx, {
    id: repairEvent._id,
    expectedStatus: "approved",
    expectedUpdatedAt: repairEvent.updatedAt,
    expectedNormalizedFieldsJson: repairEvent.normalizedFieldsJson,
    nextVenue: repairCanonicalVenueName,
    nextNormalizedFieldsJson: JSON.stringify(repairNextFields),
    moderationNote: "Exact trusted source venue restored after v2 normalization loss.",
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(venueRepairResult.updated, true);
  assert.equal(repairEvent.venue, repairCanonicalVenueName);
  assert.equal(repairEvent.venueId, repairVenue._id);
  assert.equal(repairEvent.venueInstagramHandle, repairVenue.instagramHandle);
  assert.equal(
    JSON.parse(repairEvent.normalizedFieldsJson).normalizedVenue,
    repairCanonicalVenueName,
  );
  assert.equal(repairAudits.length, 1);
  assert.equal(repairAudits[0].action, "trusted_v2_venue_repaired");

  const unsafeRepairFields = {
    ...repairCurrentFields,
    normalizedVenue: repairCanonicalVenueName,
    title: "Changed during venue repair",
  };
  const unsafeRepairEvent = {
    ...posterEvent,
    _id: "event-unsafe-v2-venue-repair",
    venue: "",
    normalizedFieldsJson: JSON.stringify(repairCurrentFields),
  };
  repairEvents.push(unsafeRepairEvent);
  await assert.rejects(
    repairTrustedV2EventVenue._handler(repairCtx, {
      id: unsafeRepairEvent._id,
      expectedStatus: "approved",
      expectedUpdatedAt: unsafeRepairEvent.updatedAt,
      expectedNormalizedFieldsJson: unsafeRepairEvent.normalizedFieldsJson,
      nextVenue: repairCanonicalVenueName,
      nextNormalizedFieldsJson: JSON.stringify(unsafeRepairFields),
      moderationNote: "Attempted unsafe venue repair must fail without any mutation.",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /may only change (?:normalizedVenue|the normalized venue)/i,
  );
  assert.equal(unsafeRepairEvent.venue, "");

  const retainedRepairEvents = repairEvents.splice(0);
  const originalRepairSource = structuredClone(repairSource);
  const originalRepairVenue = structuredClone(repairVenue);
  try {
    const accountRaw = {
      ...extractionFixture,
      venue: "",
      field_confirmation: {
        ...extractionFixture.field_confirmation,
        location_name: {
          confidence: 0,
          found_in: [],
          evidence: "",
          evidence_snippets: [],
          notes: "No physical venue stated in the source.",
        },
      },
    };
    const accountRawJson = JSON.stringify(accountRaw);
    repairPersistedPost = { ...posterPost, analysisResultJson: accountRawJson };
    const accountCurrentFields = {
      ...makeNormalizedFields("poster", "poster"),
      sourceAccountRole: "venue",
      rawVenue: "",
      normalizedVenue: "",
      trustedVenueSource: false,
      venueSource: null,
    };
    const accountNextFields = {
      ...accountCurrentFields,
      normalizedVenue: repairCanonicalVenueName,
      trustedVenueSource: true,
      venueSource: "handle_map",
      venueAccountFallbackVersion: 1,
    };
    function accountRepairCandidate(suffix, overrides = {}) {
      return {
        ...posterEvent,
        _id: `event-account-fallback-repair-${suffix}`,
        venue: "",
        rawExtractionJson: accountRawJson,
        normalizedFieldsJson: JSON.stringify(accountCurrentFields),
        ...overrides,
      };
    }
    function accountRepairArgs(candidate, nextFields = accountNextFields) {
      return {
        id: candidate._id,
        expectedStatus: "approved",
        expectedUpdatedAt: candidate.updatedAt,
        expectedNormalizedFieldsJson: candidate.normalizedFieldsJson,
        nextVenue: repairCanonicalVenueName,
        nextNormalizedFieldsJson: JSON.stringify(nextFields),
        moderationNote: "Restore the exact mapped public venue for this current known venue account.",
        serviceSecret: process.env.CRON_SECRET,
      };
    }
    async function rejectsAccountRepair(candidate, nextFields = accountNextFields) {
      repairEvents.push(candidate);
      const before = structuredClone(candidate);
      const beforeAuditCount = repairAudits.length;
      await assert.rejects(
        repairTrustedV2EventVenue._handler(repairCtx, accountRepairArgs(candidate, nextFields)),
      );
      assert.deepEqual(candidate, before, "An unsafe account fallback must not patch the event.");
      assert.equal(repairAudits.length, beforeAuditCount, "Failed fallback must not create a success audit.");
      assert.equal(repairEvents.pop(), candidate);
    }

    for (const role of ["promoter", "unknown"]) {
      repairSource.role = role;
      await rejectsAccountRepair(accountRepairCandidate(role));
    }
    Object.assign(repairSource, originalRepairSource);
    repairSource.active = false;
    await rejectsAccountRepair(accountRepairCandidate("inactive"));
    Object.assign(repairSource, originalRepairSource);
    for (const publicStatus of ["hidden", "pending"]) {
      repairVenue.publicStatus = publicStatus;
      await rejectsAccountRepair(accountRepairCandidate(publicStatus));
    }
    Object.assign(repairVenue, originalRepairVenue);

    const explicitOtherFields = { ...accountCurrentFields, rawVenue: "Other Physical Hall" };
    await rejectsAccountRepair(accountRepairCandidate("offsite", {
      normalizedFieldsJson: JSON.stringify(explicitOtherFields),
    }), { ...accountNextFields, rawVenue: explicitOtherFields.rawVenue });
    await rejectsAccountRepair(accountRepairCandidate("raw-claim-rewrite"), {
      ...accountNextFields,
      rawVenue: repairCanonicalVenueName,
    });
    await rejectsAccountRepair(accountRepairCandidate("title-rewrite"), {
      ...accountNextFields,
      title: "An invented replacement concert",
    });

    const accountRepairEvent = accountRepairCandidate("exact");
    const accountEventBefore = structuredClone(accountRepairEvent);
    repairEvents.push(accountRepairEvent);
    const accountRepairResult = await repairTrustedV2EventVenue._handler(
      repairCtx,
      accountRepairArgs(accountRepairEvent),
    );
    assert.equal(accountRepairResult.updated, true);
    assert.equal(accountRepairEvent.venue, repairCanonicalVenueName);
    assert.equal(accountRepairEvent.venueId, repairVenue._id);
    assert.equal(accountRepairEvent.status, "approved");
    assert.equal(accountRepairEvent.rawExtractionJson, accountEventBefore.rawExtractionJson,
      "Account repair must preserve the original extraction byte-for-byte.");
    assert.equal(accountRepairEvent.title, accountEventBefore.title);
    assert.equal(accountRepairEvent.date, accountEventBefore.date);
    assert.equal(accountRepairEvent.time, accountEventBefore.time);
    assert.deepEqual(JSON.parse(accountRepairEvent.normalizedFieldsJson), accountNextFields);
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(repairCtx, accountRepairEvent),
      true,
      "The exact known account fallback must retain current source grounding.",
    );
  } finally {
    repairEvents.splice(0, repairEvents.length, ...retainedRepairEvents);
    repairPersistedPost = posterPost;
    Object.assign(repairSource, originalRepairSource);
    Object.assign(repairVenue, originalRepairVenue);
  }

  const reviewedOccurrenceKey = "instagram-occurrence-v2:reviewed-correction";
  const reviewedSourceIdentity = "instagram-source-identity-v1:BOUNDARYV2";
  const reviewedSourceFingerprint = "instagram-source-v2:reviewed-correction";
  const reviewedFields = {
    ...makeNormalizedFields("poster", "poster"),
    sourceOccurrenceKey: reviewedOccurrenceKey,
    sourceOccurrenceSourceFingerprint: reviewedSourceFingerprint,
    sourceOccurrenceExpectedCount: 1,
    sourceOccurrenceExpectedKeys: [reviewedOccurrenceKey],
    sourceOccurrenceDeferredChildCount: 0,
  };
  const reviewedEvent = {
    ...posterEvent,
    _id: "event-reviewed-structured-correction",
    sourceOccurrenceKey: reviewedOccurrenceKey,
    normalizedFieldsJson: JSON.stringify(reviewedFields),
  };
  const reviewedSourceLink = {
    _id: "source-link-reviewed-correction",
    eventId: reviewedEvent._id,
    sourceIdentity: reviewedSourceIdentity,
    sourceFingerprint: reviewedSourceFingerprint,
    sourceOccurrenceKey: reviewedOccurrenceKey,
    instagramPostId: reviewedEvent.instagramPostId,
    instagramPostUrl: reviewedEvent.instagramPostUrl,
    sourceHandle: "boundary_venue",
    linkedAt: now,
    updatedAt: now,
  };
  const reviewedReceipt = {
    _id: "receipt-reviewed-correction",
    sourceIdentity: reviewedSourceIdentity,
    sourceFingerprint: reviewedSourceFingerprint,
    expectedKeys: [reviewedOccurrenceKey],
    expectedOccurrences: [
      {
        key: reviewedOccurrenceKey,
        date: reviewedEvent.date,
        time: reviewedEvent.time,
        venue: reviewedEvent.venue,
        title: reviewedEvent.title,
        artists: reviewedEvent.artists,
      },
    ],
    satisfiedKeys: [reviewedOccurrenceKey],
    satisfiedOccurrences: [{ key: reviewedOccurrenceKey, eventId: reviewedEvent._id }],
    deferredChildCount: 0,
    deferredChildKeys: [],
    createdAt: now,
    updatedAt: now,
  };
  const reviewedSourceLinks = [reviewedSourceLink];
  const reviewedReceipts = [reviewedReceipt];
  const reviewedSourceOccurrences = [];
  const multiSourceTargetVenue = {
    ...repairVenue,
    _id: "venue-multi-source-target",
    name: "Boundary QA Club",
    instagramHandle: "boundary_qa_club",
    normalizedInstagramHandle: "boundary_qa_club",
    aliases: [],
  };
  const reviewedAudits = [];
  const reviewedApprovedDatePeers = [];
  const reviewedTopologyEpoch = {
    _id: "reviewed-correction-topology-epoch",
    key: "source-occurrence-topology-v1",
    currentEpoch: 0,
    verifiedEpoch: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  const reviewedCtx = {
    auth: { getUserIdentity: async () => null },
    db: {
      async get(id) {
        if (id === reviewedEvent._id) return reviewedEvent;
        if (id === repairVenue._id) return repairVenue;
        if (id === multiSourceTargetVenue._id) return multiSourceTargetVenue;
        if (id === reviewedReceipt._id) return reviewedReceipt;
        if (id === reviewedSourceLink._id) return reviewedSourceLink;
        if (id === reviewedTopologyEpoch._id) return reviewedTopologyEpoch;
        if (reviewedReceipts.some((receipt) => receipt._id === id)) {
          return reviewedReceipts.find((receipt) => receipt._id === id);
        }
        if (reviewedSourceLinks.some((link) => link._id === id)) {
          return reviewedSourceLinks.find((link) => link._id === id);
        }
        if (reviewedSourceOccurrences.some((occurrence) => occurrence._id === id)) {
          return reviewedSourceOccurrences.find((occurrence) => occurrence._id === id);
        }
        return null;
      },
      async patch(id, patch) {
        if (id === reviewedEvent._id) Object.assign(reviewedEvent, structuredClone(patch));
        else if (id === reviewedReceipt._id) Object.assign(reviewedReceipt, structuredClone(patch));
        else if (id === reviewedTopologyEpoch._id) {
          Object.assign(reviewedTopologyEpoch, structuredClone(patch));
        }
        else if (reviewedReceipts.some((receipt) => receipt._id === id)) {
          Object.assign(reviewedReceipts.find((receipt) => receipt._id === id), structuredClone(patch));
        }
        else if (reviewedSourceOccurrences.some((occurrence) => occurrence._id === id)) {
          Object.assign(reviewedSourceOccurrences.find((occurrence) => occurrence._id === id), structuredClone(patch));
        }
        else throw new Error(`Unexpected reviewed correction patch ${id}`);
      },
      async insert(table, value) {
        assert.equal(table, "eventAuditLog");
        const id = `reviewed-correction-audit-${reviewedAudits.length + 1}`;
        reviewedAudits.push({ _id: id, ...structuredClone(value) });
        return id;
      },
      query(table) {
        if (table === "venues") {
          return { take: async (limit) => [repairVenue, multiSourceTargetVenue].slice(0, limit) };
        }
        if (table === "events") {
          return {
            withIndex(_index, configure) {
              const criteria = indexCriteria(configure);
              return {
                async take(limit) {
                  return [reviewedEvent, ...reviewedApprovedDatePeers]
                    .filter((event) => event.date === criteria.date)
                    .slice(0, limit);
                },
              };
            },
          };
        }
        return {
          withIndex(_index, configure) {
            const criteria = indexCriteria(configure);
            const records =
              table === "instagramSources"
                ? [repairSource]
                : table === "instagramEventSources"
                ? reviewedSourceLinks
                : table === "instagramSourceOccurrenceReceipts"
                  ? reviewedReceipts
                  : table === "sourceOccurrences"
                    ? reviewedSourceOccurrences
                  : table === "scrapedPosts"
                    ? [posterPost]
                    : table === "mediaAssets"
                      ? [makePosterAsset()]
                      : table === "sourceOccurrenceTopologyEpoch"
                        ? [reviewedTopologyEpoch]
                      : [];
            const matches = records.filter((record) =>
              Object.entries(criteria).every(
                ([field, value]) => record[field] === value,
              ),
            );
            return {
              async take(limit) {
                return matches.slice(0, limit);
              },
              async unique() {
                if (matches.length > 1) throw new Error("Expected unique QA row.");
                return matches[0] ?? null;
              },
            };
          },
        };
      },
    },
  };
  const originalReviewedVenue = reviewedEvent.venue;
  const originalReviewedTitle = reviewedEvent.title;
  const originalReviewedTime = reviewedEvent.time;
  const originalReviewedArtists = structuredClone(reviewedEvent.artists);
  const reviewedAmbiguousPeer = {
    _id: "reviewed-ambiguous-peer",
    status: "approved",
    title: "Afterparty",
    date: reviewedEvent.date,
    time: "TBD",
    venue: repairVenue.name,
    venueId: repairVenue._id,
    venueInstagramHandle: repairVenue.instagramHandle,
    artists: [],
    updatedAt: now + 1,
  };
  reviewedApprovedDatePeers.push(reviewedAmbiguousPeer);
  const venueOnlyArgs = {
    id: reviewedEvent._id,
    expectedUpdatedAt: reviewedEvent.updatedAt,
    expectedNormalizedFieldsJson: reviewedEvent.normalizedFieldsJson,
    expectedSourceLinkId: reviewedSourceLink._id,
    expectedSourceLinkUpdatedAt: reviewedSourceLink.updatedAt,
    expectedReceiptId: reviewedReceipt._id,
    expectedReceiptUpdatedAt: reviewedReceipt.updatedAt,
    nextVenue: repairVenue.name,
    targetVenueId: repairVenue._id,
    expectedTargetVenueUpdatedAt: repairVenue.updatedAt,
    expectedTargetVenueHandle: repairVenue.instagramHandle,
    venueEvidence: "Exact reviewed Instagram profile and poster venue name.",
    moderationNote: "Human-reviewed venue-only correction with exact source evidence.",
    serviceSecret: process.env.CRON_SECRET,
  };
  const reviewedProvenDuplicatePeer = {
    ...reviewedAmbiguousPeer,
    _id: "reviewed-proven-duplicate-peer",
    title: "Boundary QA Concert Afterparty",
    updatedAt: now + 2,
  };
  reviewedApprovedDatePeers.push(reviewedProvenDuplicatePeer);
  await assert.rejects(
    repairReviewedStructuredEventVenue._handler(reviewedCtx, {
      ...venueOnlyArgs,
      expectedAmbiguousApprovedEventVersions: [
        {
          id: reviewedProvenDuplicatePeer._id,
          updatedAt: reviewedProvenDuplicatePeer.updatedAt,
        },
      ],
    }),
    /approved event already exists/u,
  );
  reviewedApprovedDatePeers.pop();
  await assert.rejects(
    repairReviewedStructuredEventVenue._handler(reviewedCtx, venueOnlyArgs),
    /same-day occurrence is ambiguous/u,
  );
  await assert.rejects(
    repairReviewedStructuredEventVenue._handler(reviewedCtx, {
      ...venueOnlyArgs,
      expectedAmbiguousApprovedEventVersions: [
        { id: reviewedAmbiguousPeer._id, updatedAt: reviewedAmbiguousPeer.updatedAt - 1 },
      ],
    }),
    /reviewed ambiguous approved event changed/u,
  );
  const venueOnlyResult = await repairReviewedStructuredEventVenue._handler(
    reviewedCtx,
    {
      ...venueOnlyArgs,
      expectedAmbiguousApprovedEventVersions: [
        { id: reviewedAmbiguousPeer._id, updatedAt: reviewedAmbiguousPeer.updatedAt },
      ],
    },
  );
  assert.equal(venueOnlyResult.updated, true);
  assert.equal(originalReviewedVenue !== repairVenue.name, true);
  assert.equal(reviewedEvent.venue, repairVenue.name);
  assert.equal(reviewedEvent.title, originalReviewedTitle);
  assert.equal(reviewedEvent.time, originalReviewedTime);
  assert.deepEqual(reviewedEvent.artists, originalReviewedArtists);
  assert.equal(reviewedEvent.timeSource, posterEvent.timeSource);
  assert.equal(reviewedReceipt.expectedOccurrences[0].venue, repairVenue.name);
  assert.equal(reviewedAudits[0].action, "reviewed_structured_venue_corrected");
  reviewedApprovedDatePeers.length = 0;

  const reviewedResult = await repairReviewedStructuredEventEvidence._handler(
    reviewedCtx,
    {
      id: reviewedEvent._id,
      expectedUpdatedAt: reviewedEvent.updatedAt,
      expectedNormalizedFieldsJson: reviewedEvent.normalizedFieldsJson,
      expectedSourceLinkId: reviewedSourceLink._id,
      expectedSourceLinkUpdatedAt: reviewedSourceLink.updatedAt,
      expectedReceiptId: reviewedReceipt._id,
      expectedReceiptUpdatedAt: reviewedReceipt.updatedAt,
      nextTitle: "Boundary Artist & Guest",
      nextTime: "21:00-01:00",
      nextVenue: repairVenue.name,
      targetVenueId: repairVenue._id,
      expectedTargetVenueUpdatedAt: repairVenue.updatedAt,
      expectedTargetVenueHandle: repairVenue.instagramHandle,
      nextArtists: ["Boundary Artist", "Guest Artist"],
      nextDescription: "Boundary Artist and Guest Artist perform.",
      posterVenueEvidence: "NOVI BIOSKOP ZVEZDA",
      posterTimeEvidence: "21H - 01H",
      posterArtistEvidence: ["BOUNDARY ARTIST", "GUEST ARTIST"],
      moderationNote: "Human-reviewed poster correction with exact venue, time, and lineup evidence.",
      serviceSecret: process.env.CRON_SECRET,
    },
  );
  assert.equal(reviewedResult.updated, true);
  assert.equal(reviewedEvent.status, "approved");
  assert.equal(reviewedEvent.title, "Boundary Artist & Guest");
  assert.equal(reviewedEvent.time, "21:00-01:00");
  assert.equal(reviewedEvent.timeSource, "poster");
  assert.equal(reviewedEvent.venue, repairVenue.name);
  assert.equal(reviewedEvent.venueId, repairVenue._id);
  assert.deepEqual(reviewedEvent.artists, ["Boundary Artist", "Guest Artist"]);
  assert.equal(reviewedEvent.humanReviewedStructuredSourcePolicyVersion, 1);
  assert.deepEqual(reviewedReceipt.expectedOccurrences[0], {
    key: reviewedOccurrenceKey,
    date: reviewedEvent.date,
    time: "21:00-01:00",
    venue: repairVenue.name,
    title: "Boundary Artist & Guest",
    artists: ["Boundary Artist", "Guest Artist"],
  });
  assert.equal(reviewedAudits.length, 2);
  assert.equal(reviewedAudits[1].action, "reviewed_structured_evidence_corrected");

  const fallbackReviewSnapshot = {
    event: structuredClone(reviewedEvent), receipt: structuredClone(reviewedReceipt),
    post: structuredClone(posterPost), epoch: structuredClone(reviewedTopologyEpoch), audits: structuredClone(reviewedAudits),
  };
  function restoreFallbackReview() {
    for (const [record, snapshot] of [
      [reviewedEvent, fallbackReviewSnapshot.event], [reviewedReceipt, fallbackReviewSnapshot.receipt],
      [posterPost, fallbackReviewSnapshot.post], [reviewedTopologyEpoch, fallbackReviewSnapshot.epoch],
    ]) {
      for (const key of Object.keys(record)) delete record[key];
      Object.assign(record, structuredClone(snapshot));
    }
    reviewedAudits.splice(0, reviewedAudits.length, ...structuredClone(fallbackReviewSnapshot.audits));
  }
  function installReviewedAccountFallback() {
    const raw = JSON.stringify({ ...JSON.parse(reviewedEvent.rawExtractionJson), venue: "" });
    reviewedEvent.rawExtractionJson = raw;
    posterPost.analysisResultJson = raw;
    reviewedEvent.normalizedFieldsJson = JSON.stringify({
      ...JSON.parse(reviewedEvent.normalizedFieldsJson), rawVenue: "", sourceAccountRole: "venue",
      venueAccountFallbackVersion: 1, venueSource: "handle_map", trustedVenueSource: true,
    });
  }
  function reviewedFallbackArgs(target) {
    return {
      id: reviewedEvent._id, expectedUpdatedAt: reviewedEvent.updatedAt,
      expectedNormalizedFieldsJson: reviewedEvent.normalizedFieldsJson,
      expectedSourceLinkId: reviewedSourceLink._id, expectedSourceLinkUpdatedAt: reviewedSourceLink.updatedAt,
      expectedReceiptId: reviewedReceipt._id, expectedReceiptUpdatedAt: reviewedReceipt.updatedAt,
      nextVenue: target.name, targetVenueId: target._id, expectedTargetVenueUpdatedAt: target.updatedAt,
      expectedTargetVenueHandle: target.instagramHandle, nextTitle: reviewedEvent.title,
      nextTime: reviewedEvent.time, preserveExistingTime: true, nextArtists: [...reviewedEvent.artists],
      nextDescription: reviewedEvent.description, posterVenueEvidence: target.name,
      posterTimeEvidence: "", posterArtistEvidence: [...reviewedEvent.artists],
      venueEvidence: "The exact retained poster identifies this separate physical venue.",
      moderationNote: "Human-reviewed separate physical venue supersedes the original account inference without changing source or timing.",
      serviceSecret: process.env.CRON_SECRET,
    };
  }
  function assertReviewedFallbackSuperseded(before, target) {
    const fields = JSON.parse(reviewedEvent.normalizedFieldsJson);
    assert.equal(Object.hasOwn(fields, "venueAccountFallbackVersion"), false);
    assert.equal(fields.venueSource, "human_reviewed");
    assert.equal(fields.trustedVenueSource, false);
    const supersession = fields.reviewedVenueAccountFallbackSupersession;
    assert.deepEqual(supersession.previousFallback, {
      venueAccountFallbackVersion: 1, normalizedVenue: repairVenue.name, venueSource: "handle_map",
      trustedVenueSource: true, venueId: repairVenue._id, venueInstagramHandle: repairVenue.instagramHandle,
    });
    assert.equal(supersession.venue, target.name);
    assert.equal(supersession.venueId, target._id);
    assert.equal(supersession.reviewedBy, reviewedEvent.reviewedBy);
    assert.equal(supersession.reviewedAt, reviewedEvent.reviewedAt);
    assert.deepEqual(JSON.parse(reviewedAudits.at(-1).patchJson).reviewedVenueAccountFallbackSupersession, supersession);
    for (const key of ["rawExtractionJson", "sourceCaption", "instagramPostId", "instagramPostUrl", "sourcePostedAt", "date", "time"]) {
      assert.equal(reviewedEvent[key], before[key], `Reviewed fallback supersession must preserve ${key}.`);
    }
  }
  try {
    for (const repair of [repairReviewedStructuredEventEvidence, repairReviewedStructuredEventVenue]) {
      restoreFallbackReview();
      installReviewedAccountFallback();
      const before = structuredClone(reviewedEvent);
      const args = reviewedFallbackArgs(multiSourceTargetVenue);
      for (const patch of [{ serviceSecret: "invalid" }, { expectedUpdatedAt: reviewedEvent.updatedAt - 1 },
        { expectedSourceLinkUpdatedAt: reviewedSourceLink.updatedAt - 1 }, { expectedTargetVenueUpdatedAt: multiSourceTargetVenue.updatedAt - 1 }]) {
        await assert.rejects(repair._handler(reviewedCtx, { ...args, ...patch }));
        assert.deepEqual(reviewedEvent, before, "Rejected fallback repairs must not alter any event field.");
        assert.equal(reviewedAudits.length, fallbackReviewSnapshot.audits.length);
      }
      assert.equal((await repair._handler(reviewedCtx, args)).updated, true);
      assertReviewedFallbackSuperseded(before, multiSourceTargetVenue);
    }
    restoreFallbackReview();
    installReviewedAccountFallback();
    await repairReviewedStructuredEventEvidence._handler(reviewedCtx, reviewedFallbackArgs(repairVenue));
    const sameVenueFields = JSON.parse(reviewedEvent.normalizedFieldsJson);
    assert.equal(sameVenueFields.venueAccountFallbackVersion, 1, "A same-venue lineup review must retain the active fallback policy.");
    assert.equal(sameVenueFields.reviewedVenueAccountFallbackSupersession, undefined);
    assert.equal(sameVenueFields.trustedVenueSource, true);
    const sameVenueBefore = structuredClone(reviewedEvent);
    repairSource.active = false;
    try {
      await assert.rejects(repairReviewedStructuredEventEvidence._handler(reviewedCtx, reviewedFallbackArgs(repairVenue)), /one active mapped venue account/u);
      assert.deepEqual(reviewedEvent, sameVenueBefore, "A same-venue review must still enforce the live account fallback guard.");
    } finally {
      repairSource.active = true;
    }
    restoreFallbackReview();
    installReviewedAccountFallback();
    reviewedEvent.normalizedFieldsJson = JSON.stringify({ ...JSON.parse(reviewedEvent.normalizedFieldsJson), venueAccountFallbackVersion: 2 });
    const invalidBefore = structuredClone(reviewedEvent);
    await assert.rejects(repairReviewedStructuredEventEvidence._handler(reviewedCtx, reviewedFallbackArgs(multiSourceTargetVenue)), /fallback lacks exact persisted source evidence/u);
    assert.deepEqual(reviewedEvent, invalidBefore, "A reviewed venue change cannot erase an invalid fallback marker.");
  } finally {
    restoreFallbackReview();
  }

  const preserveTimeSnapshot = {
    event: structuredClone(reviewedEvent), receipt: structuredClone(reviewedReceipt),
    epoch: structuredClone(reviewedTopologyEpoch), audits: structuredClone(reviewedAudits),
  };
  try {
    for (const timing of [
      { time: "TBD", timeSource: "unknown", timeEvidenceText: "", timeConfidence: 0,
        timeStatus: "unknown", timeEvidenceKind: "not_stated" },
      { time: "18:45", timeSource: "caption", timeEvidenceText: "od 18:45", timeConfidence: 0.73,
        timeStatus: "inferred", timeEvidenceKind: "start_time_stated" },
    ]) {
      Object.assign(reviewedEvent, timing);
      const fields = { ...JSON.parse(reviewedEvent.normalizedFieldsJson), ...timing,
        moderationSignals: ["time_tbd", "requires_human_approval"],
      };
      reviewedEvent.normalizedFieldsJson = JSON.stringify(fields);
      reviewedReceipt.expectedOccurrences[0].time = timing.time;
      const expectedTimeBefore = structuredClone(reviewedReceipt.expectedOccurrences[0].time);
      const sourceBefore = { raw: reviewedEvent.rawExtractionJson, caption: reviewedEvent.sourceCaption, date: reviewedEvent.date };
      const preserveArgs = {
        id: reviewedEvent._id, expectedUpdatedAt: reviewedEvent.updatedAt,
        expectedNormalizedFieldsJson: reviewedEvent.normalizedFieldsJson,
        expectedSourceLinkId: reviewedSourceLink._id, expectedSourceLinkUpdatedAt: reviewedSourceLink.updatedAt,
        expectedReceiptId: reviewedReceipt._id, expectedReceiptUpdatedAt: reviewedReceipt.updatedAt,
        nextTitle: "Boundary Artist & Guest", nextTime: timing.time, nextVenue: repairVenue.name,
        targetVenueId: repairVenue._id, expectedTargetVenueUpdatedAt: repairVenue.updatedAt,
        expectedTargetVenueHandle: repairVenue.instagramHandle,
        nextArtists: [...reviewedEvent.artists], nextDescription: "Poster-reviewed venue and lineup; existing time retained.",
        posterVenueEvidence: "NOVI BIOSKOP ZVEZDA", posterTimeEvidence: "",
        posterArtistEvidence: ["BOUNDARY ARTIST", "GUEST ARTIST"], preserveExistingTime: true,
        moderationNote: "Human-reviewed poster venue and lineup without an announced time; preserve all existing timing facts.",
        serviceSecret: process.env.CRON_SECRET,
      };
      const auditsBefore = reviewedAudits.length;
      await assert.rejects(repairReviewedStructuredEventEvidence._handler(reviewedCtx, {
        ...preserveArgs, nextTime: "23:45",
      }), /exact existing value and no new poster time evidence/u);
      await assert.rejects(repairReviewedStructuredEventEvidence._handler(reviewedCtx, {
        ...preserveArgs, posterTimeEvidence: "23H",
      }), /exact existing value and no new poster time evidence/u);
      await assert.rejects(repairReviewedStructuredEventEvidence._handler(reviewedCtx, {
        ...preserveArgs, preserveExistingTime: false,
      }), /requires exact poster evidence/u, "Ordinary poster repair still requires stated poster timing.");
      assert.equal(reviewedAudits.length, auditsBefore, "Rejected preserve-time repairs must not write success audits.");
      const preserved = await repairReviewedStructuredEventEvidence._handler(reviewedCtx, preserveArgs);
      assert.equal(preserved.updated, true);
      const afterFields = JSON.parse(reviewedEvent.normalizedFieldsJson);
      for (const [key, value] of Object.entries(timing)) {
        assert.equal(reviewedEvent[key], value, `Poster review must preserve event ${key}.`);
        assert.equal(afterFields[key], value, `Poster review must preserve normalized ${key}.`);
      }
      assert.equal(afterFields.reviewedPosterCorrection.preservedExistingTime, true);
      assert.equal(afterFields.reviewedPosterCorrection.timeEvidence, "");
      assert.equal(afterFields.moderationSignals.includes("time_tbd"), true);
      assert.equal(reviewedReceipt.expectedOccurrences[0].time, expectedTimeBefore);
      assert.equal(reviewedEvent.rawExtractionJson, sourceBefore.raw);
      assert.equal(reviewedEvent.sourceCaption, sourceBefore.caption);
      assert.equal(reviewedEvent.date, sourceBefore.date);
      assert.equal(await isCanonicallyGroundedApprovedEvent(reviewedCtx, reviewedEvent), true);
    }
  } finally {
    for (const [record, snapshot] of [
      [reviewedEvent, preserveTimeSnapshot.event], [reviewedReceipt, preserveTimeSnapshot.receipt],
      [reviewedTopologyEpoch, preserveTimeSnapshot.epoch],
    ]) {
      for (const key of Object.keys(record)) delete record[key];
      Object.assign(record, snapshot);
    }
    reviewedAudits.splice(0, reviewedAudits.length, ...preserveTimeSnapshot.audits);
  }

  const emptyLineupSnapshot = {
    event: structuredClone(reviewedEvent),
    receipt: structuredClone(reviewedReceipt),
    epoch: structuredClone(reviewedTopologyEpoch),
    audits: structuredClone(reviewedAudits),
  };
  try {
    const emptyLineupArgs = () => ({
      id: reviewedEvent._id,
      expectedUpdatedAt: reviewedEvent.updatedAt,
      expectedNormalizedFieldsJson: reviewedEvent.normalizedFieldsJson,
      expectedSourceLinkId: reviewedSourceLink._id,
      expectedSourceLinkUpdatedAt: reviewedSourceLink.updatedAt,
      expectedReceiptId: reviewedReceipt._id,
      expectedReceiptUpdatedAt: reviewedReceipt.updatedAt,
      nextTitle: "Boundary Grand Opening",
      nextTime: "22:00",
      nextVenue: repairVenue.name,
      targetVenueId: repairVenue._id,
      expectedTargetVenueUpdatedAt: repairVenue.updatedAt,
      expectedTargetVenueHandle: repairVenue.instagramHandle,
      nextArtists: [],
      nextDescription: "Grand opening at the poster's named venue; no artists announced.",
      posterVenueEvidence: "NOVI BIOSKOP ZVEZDA",
      posterTimeEvidence: "22H",
      posterArtistEvidence: [],
      moderationNote: "Human-reviewed grand opening poster names the venue and time, with no announced performers.",
      serviceSecret: process.env.CRON_SECRET,
    });
    await assert.rejects(
      repairReviewedStructuredEventEvidence._handler(reviewedCtx, emptyLineupArgs()),
      /public fields are not canonical/u,
      "A poster venue/time repair must not erase an existing named lineup.",
    );
    reviewedEvent.artists = [];
    reviewedEvent.normalizedFieldsJson = JSON.stringify({
      ...JSON.parse(reviewedEvent.normalizedFieldsJson), artists: [],
    });
    reviewedReceipt.expectedOccurrences[0].artists = [];
    await assert.rejects(
      repairReviewedStructuredEventEvidence._handler(reviewedCtx, {
        ...emptyLineupArgs(), posterArtistEvidence: ["UNRELATED ARTIST"],
      }),
      /requires exact poster evidence/u,
      "An empty lineup must not claim poster artist evidence.",
    );
    await assert.rejects(
      repairReviewedStructuredEventEvidence._handler(reviewedCtx, {
        ...emptyLineupArgs(), nextArtists: ["Unproven Artist"],
      }),
      /requires exact poster evidence/u,
      "Adding a performer still requires artist evidence.",
    );
    const emptyLineupResult = await repairReviewedStructuredEventEvidence._handler(reviewedCtx, emptyLineupArgs());
    assert.equal(emptyLineupResult.updated, true);
    assert.equal(reviewedEvent.title, "Boundary Grand Opening");
    assert.equal(reviewedEvent.venueId, repairVenue._id);
    assert.equal(reviewedEvent.time, "22:00");
    assert.equal(reviewedEvent.timeStatus, "confirmed");
    assert.equal(reviewedEvent.timeSource, "poster");
    assert.deepEqual(reviewedEvent.artists, []);
    assert.deepEqual(reviewedReceipt.expectedOccurrences[0].artists, []);
    assert.deepEqual(JSON.parse(reviewedEvent.normalizedFieldsJson).reviewedPosterCorrection.artistEvidence, []);
    assert.equal(await isCanonicallyGroundedApprovedEvent(reviewedCtx, reviewedEvent), true);
  } finally {
    for (const [record, snapshot] of [
      [reviewedEvent, emptyLineupSnapshot.event],
      [reviewedReceipt, emptyLineupSnapshot.receipt],
      [reviewedTopologyEpoch, emptyLineupSnapshot.epoch],
    ]) {
      for (const key of Object.keys(record)) delete record[key];
      Object.assign(record, snapshot);
    }
    reviewedAudits.splice(0, reviewedAudits.length, ...emptyLineupSnapshot.audits);
  }

  const nonPerformerSnapshot = {
    event: structuredClone(reviewedEvent), receipt: structuredClone(reviewedReceipt),
    epoch: structuredClone(reviewedTopologyEpoch), audits: structuredClone(reviewedAudits),
  };
  try {
    const formerArtists = ["DOVE ATTIA", "LADISLAS CHOLLAT", "ROMAIN R.B"];
    const creditEvidence = "AUTOR: DOVE ATTIA; REDITELJ: LADISLAS CHOLLAT; KOREOGRAF: ROMAIN R.B. These are creation credits, with no billed performers.";
    const unknownTime = { time: "TBD", timeSource: "unknown", timeEvidenceText: "", timeConfidence: 0,
      timeStatus: "unknown", timeEvidenceKind: "not_stated" };
    Object.assign(reviewedEvent, unknownTime, { artists: [...formerArtists] });
    reviewedEvent.normalizedFieldsJson = JSON.stringify({ ...JSON.parse(reviewedEvent.normalizedFieldsJson),
      ...unknownTime, artists: [...formerArtists] });
    Object.assign(reviewedReceipt.expectedOccurrences[0], { time: "TBD", artists: [...formerArtists] });
    const retainedSource = { raw: reviewedEvent.rawExtractionJson, caption: reviewedEvent.sourceCaption, date: reviewedEvent.date };
    const removalArgs = {
      id: reviewedEvent._id, expectedUpdatedAt: reviewedEvent.updatedAt,
      expectedNormalizedFieldsJson: reviewedEvent.normalizedFieldsJson,
      expectedSourceLinkId: reviewedSourceLink._id, expectedSourceLinkUpdatedAt: reviewedSourceLink.updatedAt,
      expectedReceiptId: reviewedReceipt._id, expectedReceiptUpdatedAt: reviewedReceipt.updatedAt,
      nextTitle: "MOLIÈRE", nextTime: "TBD", preserveExistingTime: true, nextVenue: repairVenue.name,
      targetVenueId: repairVenue._id, expectedTargetVenueUpdatedAt: repairVenue.updatedAt,
      expectedTargetVenueHandle: repairVenue.instagramHandle, nextArtists: [],
      nextDescription: "Musical by Dove Attia, directed by Ladislas Chollat, choreography by Romain R.B.",
      posterVenueEvidence: repairVenue.name, posterTimeEvidence: "", posterArtistEvidence: [],
      reviewedNonPerformerEvidence: { expectedArtists: [...formerArtists], evidence: creditEvidence },
      moderationNote: "Reviewed the musical's poster: author, director and choreographer were misclassified as performing artists.",
      serviceSecret: process.env.CRON_SECRET,
    };
    const beforeRejected = { event: structuredClone(reviewedEvent), receipt: structuredClone(reviewedReceipt), audits: reviewedAudits.length };
    for (const [patch, expected] of [
      [{ reviewedNonPerformerEvidence: undefined }, /public fields are not canonical/u],
      [{ reviewedNonPerformerEvidence: { expectedArtists: ["Unrelated Artist"], evidence: creditEvidence } }, /non-performer removal/u],
      [{ reviewedNonPerformerEvidence: { expectedArtists: [...formerArtists].reverse(), evidence: creditEvidence } }, /non-performer removal/u],
      [{ reviewedNonPerformerEvidence: { expectedArtists: [...formerArtists], evidence: " " } }, /non-performer removal/u],
      [{ reviewedNonPerformerEvidence: { expectedArtists: [...formerArtists], evidence: "Creator credits" } }, /non-performer removal/u],
      [{ nextArtists: ["Unproven Performer"], posterArtistEvidence: ["UNPROVEN PERFORMER"] }, /non-performer removal/u],
      [{ posterArtistEvidence: ["UNRELATED PROOF"] }, /non-performer removal/u],
      [{ serviceSecret: "incorrect-service-secret" }, /Authentication required/u],
      [{ expectedUpdatedAt: reviewedEvent.updatedAt - 1 }, /changed|stale/u],
    ]) {
      await assert.rejects(repairReviewedStructuredEventEvidence._handler(reviewedCtx, { ...removalArgs, ...patch }), expected);
      assert.deepEqual(reviewedEvent, beforeRejected.event, "Rejected creator removals must not patch the event.");
      assert.deepEqual(reviewedReceipt, beforeRejected.receipt, "Rejected creator removals must not alter receipt topology.");
      assert.equal(reviewedAudits.length, beforeRejected.audits);
    }
    const removed = await repairReviewedStructuredEventEvidence._handler(reviewedCtx, removalArgs);
    assert.equal(removed.updated, true);
    assert.deepEqual(reviewedEvent.artists, []);
    assert.deepEqual(reviewedReceipt.expectedOccurrences[0].artists, []);
    const reviewedFields = JSON.parse(reviewedEvent.normalizedFieldsJson);
    assert.deepEqual(reviewedFields.reviewedPosterCorrection.nonPerformerEvidence, { removedArtists: formerArtists, evidence: creditEvidence });
    assert.deepEqual(JSON.parse(reviewedAudits.at(-1).patchJson).reviewedPosterCorrection.nonPerformerEvidence,
      { removedArtists: formerArtists, evidence: creditEvidence });
    for (const [key, value] of Object.entries(unknownTime)) {
      assert.equal(reviewedEvent[key], value, `Creator removal must preserve unknown event ${key}.`);
      assert.equal(reviewedFields[key], value, `Creator removal must preserve unknown normalized ${key}.`);
    }
    assert.equal(reviewedReceipt.expectedOccurrences[0].time, "TBD");
    assert.equal(reviewedEvent.rawExtractionJson, retainedSource.raw);
    assert.equal(reviewedEvent.sourceCaption, retainedSource.caption);
    assert.equal(reviewedEvent.date, retainedSource.date);
    assert.equal(await isCanonicallyGroundedApprovedEvent(reviewedCtx, reviewedEvent), true);
  } finally {
    for (const [record, snapshot] of [
      [reviewedEvent, nonPerformerSnapshot.event], [reviewedReceipt, nonPerformerSnapshot.receipt],
      [reviewedTopologyEpoch, nonPerformerSnapshot.epoch],
    ]) {
      for (const key of Object.keys(record)) delete record[key];
      Object.assign(record, snapshot);
    }
    reviewedAudits.splice(0, reviewedAudits.length, ...nonPerformerSnapshot.audits);
  }

  const captionReviewSnapshot = {
    event: structuredClone(reviewedEvent),
    receipt: structuredClone(reviewedReceipt),
    post: structuredClone(posterPost),
    epoch: structuredClone(reviewedTopologyEpoch),
    audits: structuredClone(reviewedAudits),
  };
  try {
    const captionOnlyCaption = `${sourceCaption} @boundary_venue`;
    const captionOnlyRaw = JSON.stringify({ ...JSON.parse(rawExtractionJson), source_caption: captionOnlyCaption });
    const unknownTiming = {
      time: "TBD",
      timeSource: "unknown",
      timeEvidenceText: "",
      timeConfidence: 0,
      timeStatus: "unknown",
      timeEvidenceKind: "not_stated",
    };
    const captionFields = {
      ...JSON.parse(reviewedEvent.normalizedFieldsJson),
      ...unknownTiming,
      title: "Wrong event title",
      normalizedVenue: "Promoter account",
      artists: [],
      sourceAccountName: "White City Soul",
      sourceGroundingSourceCaption: captionOnlyCaption,
      moderationSignals: ["time_tbd", "requires_human_approval"],
    };
    delete captionFields.reviewedPosterCorrection;
    Object.assign(reviewedEvent, {
      ...unknownTiming,
      title: captionFields.title,
      venue: captionFields.normalizedVenue,
      venueId: undefined,
      venueInstagramHandle: undefined,
      artists: [],
      description: undefined,
      sourceCaption: captionOnlyCaption,
      rawExtractionJson: captionOnlyRaw,
      normalizedFieldsJson: JSON.stringify(captionFields),
    });
    Object.assign(posterPost, { caption: captionOnlyCaption, analysisResultJson: captionOnlyRaw });
    reviewedReceipt.expectedOccurrences[0] = {
      ...reviewedReceipt.expectedOccurrences[0],
      title: reviewedEvent.title,
      venue: reviewedEvent.venue,
      time: reviewedEvent.time,
      artists: [],
    };
    const captionArgs = {
      id: reviewedEvent._id,
      expectedUpdatedAt: reviewedEvent.updatedAt,
      expectedNormalizedFieldsJson: reviewedEvent.normalizedFieldsJson,
      expectedSourceLinkId: reviewedSourceLink._id,
      expectedSourceLinkUpdatedAt: reviewedSourceLink.updatedAt,
      expectedReceiptId: reviewedReceipt._id,
      expectedReceiptUpdatedAt: reviewedReceipt.updatedAt,
      nextVenue: repairVenue.name,
      targetVenueId: repairVenue._id,
      expectedTargetVenueUpdatedAt: repairVenue.updatedAt,
      expectedTargetVenueHandle: repairVenue.instagramHandle,
      captionVenueEvidence: "@boundary_venue",
      moderationNote: "Human-reviewed caption venue and exact source account event title, with unknown time preserved.",
      serviceSecret: process.env.CRON_SECRET,
    };
    await assert.rejects(repairReviewedStructuredEventCaptionVenue._handler(reviewedCtx, {
      ...captionArgs, serviceSecret: "incorrect-service-secret",
    }), /Authentication required/u);
    await assert.rejects(repairReviewedStructuredEventCaptionVenue._handler(reviewedCtx, {
      ...captionArgs, expectedUpdatedAt: reviewedEvent.updatedAt - 1,
    }), /changed/u);
    await assert.rejects(repairReviewedStructuredEventCaptionVenue._handler(reviewedCtx, {
      ...captionArgs, expectedSourceLinkUpdatedAt: reviewedSourceLink.updatedAt - 1,
    }), /source link changed/u);
    await assert.rejects(repairReviewedStructuredEventCaptionVenue._handler(reviewedCtx, {
      ...captionArgs, expectedReceiptUpdatedAt: reviewedReceipt.updatedAt - 1,
    }), /receipt changed/u);
    await assert.rejects(repairReviewedStructuredEventCaptionVenue._handler(reviewedCtx, {
      ...captionArgs, expectedTargetVenueUpdatedAt: repairVenue.updatedAt - 1,
    }), /target venue is not exact/u);
    await assert.rejects(repairReviewedStructuredEventCaptionVenue._handler(reviewedCtx, {
      ...captionArgs, captionVenueEvidence: "@not_the_caption_venue",
    }), /exact source account title and caption venue handle/u);
    assert.equal(reviewedAudits.length, captionReviewSnapshot.audits.length, "Rejected caption repairs must not write an audit or event patch.");
    const captionResult = await repairReviewedStructuredEventCaptionVenue._handler(reviewedCtx, captionArgs);
    assert.equal(captionResult.updated, true);
    assert.equal(reviewedEvent.title, "White City Soul");
    assert.equal(reviewedEvent.venue, repairVenue.name);
    assert.equal(reviewedEvent.venueId, repairVenue._id);
    assert.deepEqual(reviewedEvent.artists, []);
    assert.equal(reviewedEvent.description, undefined);
    for (const [key, value] of Object.entries(unknownTiming)) {
      assert.equal(reviewedEvent[key], value, `Caption venue repair must preserve ${key}.`);
    }
    const afterCaptionFields = JSON.parse(reviewedEvent.normalizedFieldsJson);
    for (const [key, value] of Object.entries(unknownTiming)) {
      assert.equal(afterCaptionFields[key], value, `Normalized caption correction must preserve ${key}.`);
    }
    assert.equal(afterCaptionFields.reviewedPosterCorrection, undefined);
    assert.equal(afterCaptionFields.reviewedCaptionCorrection.venueEvidence, "@boundary_venue");
    assert.equal(afterCaptionFields.reviewedCaptionCorrection.titleEvidence, "White City Soul");
    assert.equal(afterCaptionFields.moderationSignals.includes("time_tbd"), true);
    assert.equal(reviewedReceipt.expectedOccurrences[0].title, "White City Soul");
    assert.equal(reviewedReceipt.expectedOccurrences[0].venue, repairVenue.name);
    assert.equal(reviewedReceipt.expectedOccurrences[0].time, "TBD");
    assert.deepEqual(reviewedReceipt.expectedOccurrences[0].artists, []);
    assert.equal(reviewedEvent.sourceCaption, captionOnlyCaption);
    assert.equal(reviewedEvent.rawExtractionJson, captionOnlyRaw);
    assert.equal(reviewedAudits.at(-1).action, "reviewed_structured_caption_venue_corrected");
    assert.equal(await isCanonicallyGroundedApprovedEvent(reviewedCtx, reviewedEvent), true);
  } finally {
    for (const [record, snapshot] of [
      [reviewedEvent, captionReviewSnapshot.event],
      [reviewedReceipt, captionReviewSnapshot.receipt],
      [posterPost, captionReviewSnapshot.post],
      [reviewedTopologyEpoch, captionReviewSnapshot.epoch],
    ]) {
      for (const key of Object.keys(record)) delete record[key];
      Object.assign(record, snapshot);
    }
    reviewedAudits.splice(0, reviewedAudits.length, ...captionReviewSnapshot.audits);
  }

  const renameSnapshot = {
    event: structuredClone(reviewedEvent), receipt: structuredClone(reviewedReceipt),
    venue: structuredClone(repairVenue), epoch: structuredClone(reviewedTopologyEpoch),
    audits: structuredClone(reviewedAudits),
  };
  const originalRenameDb = { ...reviewedCtx.db };
  const renameIdentities = new Map();
  const renameVenueAudits = [];
  try {
    Object.assign(repairVenue, { latitude: 44.81, longitude: 20.46, location: "Original Street 1" });
    reviewedCtx.db.get = async (id) => id === repairVenue._id
      ? structuredClone(repairVenue) : originalRenameDb.get(id);
    reviewedCtx.db.patch = async (id, patch) => {
      if (id === repairVenue._id) Object.assign(repairVenue, structuredClone(patch));
      else if (renameIdentities.has(id)) Object.assign(renameIdentities.get(id), structuredClone(patch));
      else await originalRenameDb.patch(id, patch);
    };
    reviewedCtx.db.insert = async (table, value) => {
      if (table === "venueIdentities") {
        const id = `rename-identity-${renameIdentities.size + 1}`;
        renameIdentities.set(id, { _id: id, ...structuredClone(value) });
        return id;
      }
      if (table === "venueAuditLog") {
        renameVenueAudits.push(structuredClone(value)); return `rename-venue-audit-${renameVenueAudits.length}`;
      }
      return originalRenameDb.insert(table, value);
    };
    reviewedCtx.db.query = (table) => {
      const records = table === "venues" ? [repairVenue, multiSourceTargetVenue]
        : table === "venueIdentities" ? [...renameIdentities.values()] : null;
      if (records) {
        const take = (criteria = {}) => ({ async take(limit) {
          return structuredClone(records.filter((row) => Object.entries(criteria)
            .every(([field, value]) => row[field] === value)).slice(0, limit));
        } });
        return { ...take(), withIndex(_index, configure) { return take(indexCriteria(configure)); } };
      }
      if (table === "events") return {
        withIndex(index, configure) {
          if (["by_venueId", "by_normalizedVenueHandle_status_date", "by_normalizedVenueIdentity_status_date"].includes(index)) {
            const criteria = indexCriteria(configure);
            return { async take(limit) { return [reviewedEvent].filter((row) => Object.entries(criteria)
              .every(([field, value]) => row[field] === value)).slice(0, limit); } };
          }
          return originalRenameDb.query(table).withIndex(index, configure);
        },
      };
      return originalRenameDb.query(table);
    };
    const nextLocation = "Reviewed Venue Street 8, Beograd";
    const renameResult = await renameReferencedVenueWithReviewedEvents._handler(reviewedCtx, {
      id: repairVenue._id, expectedUpdatedAt: repairVenue.updatedAt, expectedName: repairVenue.name,
      nextName: "Boundary Reviewed Venue", nextLocation,
      expectedEvents: [{ id: reviewedEvent._id, updatedAt: reviewedEvent.updatedAt,
        normalizedFieldsJson: reviewedEvent.normalizedFieldsJson, sourceLinkId: reviewedSourceLink._id,
        sourceLinkUpdatedAt: reviewedSourceLink.updatedAt, receiptId: reviewedReceipt._id,
        receiptUpdatedAt: reviewedReceipt.updatedAt }],
      venueEvidence: "Source-reviewed canonical venue name and exact street address.",
      auditNote: "Reviewed venue name and address update, preserving the complete event timing, artists and original source evidence.",
      serviceSecret: process.env.CRON_SECRET,
    });
    assert.equal(renameResult.eventCount, 1);
    assert.equal(repairVenue.location, nextLocation);
    assert.equal(reviewedEvent.venue, repairVenue.name);
    assert.equal(reviewedEvent.venueLocation, nextLocation, "Reviewed linked events must receive the same exact new venue address.");
    assert.equal(reviewedEvent.venueLatitude, repairVenue.latitude);
    assert.equal(reviewedEvent.venueLongitude, repairVenue.longitude);
    assert.equal(reviewedReceipt.expectedOccurrences[0].venue, repairVenue.name);
    for (const key of ["date", "time", "timeSource", "timeStatus", "timeConfidence", "timeEvidenceText", "timeEvidenceKind", "rawExtractionJson", "sourceCaption"]) {
      assert.equal(reviewedEvent[key], renameSnapshot.event[key], `Venue rename must preserve event ${key}.`);
    }
    assert.deepEqual(reviewedEvent.artists, renameSnapshot.event.artists);
    assert.equal(JSON.parse(renameVenueAudits[0].afterJson).location, nextLocation);
    assert.equal(await isCanonicallyGroundedApprovedEvent(reviewedCtx, reviewedEvent), true);
  } finally {
    Object.assign(reviewedCtx.db, originalRenameDb);
    for (const [record, snapshot] of [
      [reviewedEvent, renameSnapshot.event], [reviewedReceipt, renameSnapshot.receipt],
      [repairVenue, renameSnapshot.venue], [reviewedTopologyEpoch, renameSnapshot.epoch],
    ]) {
      for (const key of Object.keys(record)) delete record[key];
      Object.assign(record, snapshot);
    }
    reviewedAudits.splice(0, reviewedAudits.length, ...renameSnapshot.audits);
  }

  const secondaryOccurrenceKey = "instagram-occurrence-v2:reviewed-second-source";
  const secondarySourceLink = {
    ...reviewedSourceLink,
    _id: "source-link-reviewed-second-source",
    sourceIdentity: "instagram-source-identity-v1:BOUNDARYV2-SECOND",
    sourceFingerprint: "instagram-source-v2:reviewed-second-source",
    sourceOccurrenceKey: secondaryOccurrenceKey,
    sourceOccurrenceId: "occurrence-reviewed-second-source",
  };
  const secondaryReceipt = {
    ...structuredClone(reviewedReceipt),
    _id: "receipt-reviewed-second-source",
    sourceIdentity: secondarySourceLink.sourceIdentity,
    sourceFingerprint: secondarySourceLink.sourceFingerprint,
    expectedKeys: [secondaryOccurrenceKey],
    expectedOccurrences: [{
      ...reviewedReceipt.expectedOccurrences[0],
      key: secondaryOccurrenceKey,
    }],
    satisfiedKeys: [secondaryOccurrenceKey],
    satisfiedOccurrences: [{ key: secondaryOccurrenceKey, eventId: reviewedEvent._id }],
  };
  reviewedSourceLink.sourceOccurrenceId = "occurrence-reviewed-primary-source";
  reviewedSourceLinks.push(secondarySourceLink);
  reviewedReceipts.push(secondaryReceipt);
  for (const [link, expected] of [
    [reviewedSourceLink, reviewedReceipt.expectedOccurrences[0]],
    [secondarySourceLink, secondaryReceipt.expectedOccurrences[0]],
  ]) {
    reviewedSourceOccurrences.push({
      _id: link.sourceOccurrenceId,
      sourceIdentity: link.sourceIdentity,
      sourceOccurrenceKey: link.sourceOccurrenceKey,
      sourceFingerprint: link.sourceFingerprint,
      canonicalEventId: reviewedEvent._id,
      venueId: reviewedEvent.venueId,
      venueResolutionStatus: "resolved",
      state: "satisfied",
      factsJson: "{}",
      normalizedOccurrenceJson: JSON.stringify({
        ...expected,
        eventType: reviewedEvent.eventType,
        venueId: reviewedEvent.venueId,
      }),
      updatedAt: now,
    });
  }
  const originalReviewNote = reviewedEvent.moderationNote;
  installReviewedAccountFallback();
  const multiSourceFallbackBefore = structuredClone(reviewedEvent);
  const multiSourceVenueArgs = {
    id: reviewedEvent._id,
    expectedUpdatedAt: reviewedEvent.updatedAt,
    expectedNormalizedFieldsJson: reviewedEvent.normalizedFieldsJson,
    expectedSources: reviewedSourceLinks.map((link, index) => ({
      sourceLinkId: link._id,
      sourceLinkUpdatedAt: link.updatedAt,
      receiptId: reviewedReceipts[index]._id,
      receiptUpdatedAt: reviewedReceipts[index].updatedAt,
    })),
    nextVenue: multiSourceTargetVenue.name,
    targetVenueId: multiSourceTargetVenue._id,
    expectedTargetVenueUpdatedAt: multiSourceTargetVenue.updatedAt,
    expectedTargetVenueHandle: multiSourceTargetVenue.instagramHandle,
    venueEvidence: "Both reviewed source posts name the physical Boundary QA Club.",
    moderationNote: "Human-reviewed two-source venue correction with exact receipts.",
    serviceSecret: process.env.CRON_SECRET,
  };
  await assert.rejects(
    repairReviewedMultiSourceEventVenue._handler(reviewedCtx, {
      ...multiSourceVenueArgs,
      expectedSources: multiSourceVenueArgs.expectedSources.map((source, index) =>
        index === 1 ? { ...source, receiptUpdatedAt: source.receiptUpdatedAt - 1 } : source),
    }),
    /source receipt changed/u,
  );
  assert.equal(reviewedEvent.venue, repairVenue.name);
  const multiSourceResult = await repairReviewedMultiSourceEventVenue._handler(
    reviewedCtx,
    multiSourceVenueArgs,
  );
  assert.equal(multiSourceResult.sourceCount, 2);
  assert.equal(reviewedEvent.venue, multiSourceTargetVenue.name);
  assert.equal(reviewedEvent.venueId, multiSourceTargetVenue._id);
  assert.equal(reviewedEvent.moderationNote, originalReviewNote);
  assertReviewedFallbackSuperseded(multiSourceFallbackBefore, multiSourceTargetVenue);
  for (const receipt of reviewedReceipts) {
    assert.equal(receipt.expectedOccurrences[0].venue, multiSourceTargetVenue.name);
  }
  for (const occurrence of reviewedSourceOccurrences) {
    assert.equal(occurrence.venueId, multiSourceTargetVenue._id);
    assert.equal(JSON.parse(occurrence.normalizedOccurrenceJson).venue, multiSourceTargetVenue.name);
  }
  assert.equal(reviewedAudits.at(-1).action, "reviewed_multi_source_venue_corrected");
  Object.assign(posterPost, structuredClone(fallbackReviewSnapshot.post));

  for (const [label, persistedPost, assets] of [
    ["missing media asset", posterPost, []],
    [
      "wrong media source key",
      posterPost,
      [makePosterAsset({ sourceKey: "instagram-post:another-post" })],
    ],
    [
      "mismatched storage id",
      posterPost,
      [makePosterAsset({ storageId: "storage-mismatch" })],
    ],
    [
      "mismatched checksum",
      posterPost,
      [makePosterAsset({ checksumSha256: "b".repeat(64) })],
    ],
    [
      "missing persisted storage id",
      { ...posterPost, imageStorageId: undefined },
      [makePosterAsset()],
    ],
    ["ambiguous duplicate assets", posterPost, [makePosterAsset(), makePosterAsset({ _id: "asset-duplicate" })]],
  ]) {
    const grounding = makeGroundingCtx(persistedPost, assets);
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(grounding.ctx, posterEvent),
      false,
      `Poster evidence must reject ${label}.`,
    );
  }

  const rotatedPosterGrounding = makeGroundingCtx(
    {
      ...posterPost,
      imageUrls: ["https://scontent.cdninstagram.com/re-signed-poster.jpg"],
    },
    [makePosterAsset()],
  );
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(rotatedPosterGrounding.ctx, posterEvent),
    true,
    "A rotating upstream signed URL must not invalidate exact durable poster bytes/checksum.",
  );
  const unrelatedDisplayedImageGrounding = makeGroundingCtx(
    posterPost,
    [makePosterAsset()],
  );
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(unrelatedDisplayedImageGrounding.ctx, {
      ...posterEvent,
      imageStorageId: "unrelated-storage",
      imageUrl: "https://storage.example.test/unrelated.jpg",
    }),
    false,
    "Poster publication must reject a displayed image that is not the exact attested asset.",
  );
  for (const partialImage of [
    { imageStorageId },
    { imageUrl: "https://storage.example.test/boundary-v2.jpg" },
  ]) {
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(
        makeGroundingCtx(posterPost, [makePosterAsset()]).ctx,
        {
          ...posterEvent,
          imageStorageId: undefined,
          imageUrl: undefined,
          ...partialImage,
        },
      ),
      false,
      "Poster publication must reject a partial displayed-image identity.",
    );
  }
  const mismatchedSourceUsernameGrounding = makeGroundingCtx(
    { ...posterPost, username: "different_account" },
    [makePosterAsset()],
  );
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(
      mismatchedSourceUsernameGrounding.ctx,
      posterEvent,
    ),
    false,
    "Public v2 grounding must reject a persisted username outside the exact source handle.",
  );

  function makePublicWindowCtx(events, persistedPost, assets) {
    const chain = {
      eq() {
        return chain;
      },
      gte() {
        return chain;
      },
      lt() {
        return chain;
      },
    };
    return {
      db: {
        async get() {
          return null;
        },
        query(table) {
          return {
            withIndex(_index, configure) {
              configure(chain);
              return {
                async paginate() {
                  if (table !== "events") {
                    throw new Error(`Unexpected pagination table ${table}`);
                  }
                  return {
                    page: events,
                    continueCursor: "",
                    isDone: true,
                  };
                },
                async take(limit) {
                  if (table === "scrapedPosts") return [persistedPost].slice(0, limit);
                  if (table === "mediaAssets") return assets.slice(0, limit);
                  if (table === "venueIdentities") return [];
                  if (table === "eventDomainMigrationState") return [];
                  if (table === "publicationMigrationState") return [];
                  if (table === "sourceOccurrenceTopologyEpoch") return [];
                  throw new Error(`Unexpected public grounding table ${table}`);
                },
              };
            },
          };
        },
      },
    };
  }

  const invalidStructuredEvent = {
    ...posterEvent,
    _id: "invalid-structured-v2",
    time: "23:59",
  };
  const legacyApprovedEvent = {
    ...posterEvent,
    _id: "legacy-approved-event",
    rawExtractionJson: JSON.stringify({ legacy: true }),
    normalizedFieldsJson: JSON.stringify({ legacy: true }),
  };
  for (const [label, queryObject, args] of [
    [
      "list",
      listPublicEventsWindow,
      {
        fromDate: eventDate,
        beforeDate: isoDateDaysFromNow(91),
        paginationOpts: { cursor: null, numItems: 10 },
      },
    ],
    [
      "calendar",
      listPublicCalendarEventsWindowPaginated,
      {
        fromDate: eventDate,
        beforeDate: isoDateDaysFromNow(91),
        cursor: null,
      },
    ],
  ]) {
    const result = await queryObject._handler(
      makePublicWindowCtx(
        [posterEvent, invalidStructuredEvent, legacyApprovedEvent],
        posterPost,
        [makePosterAsset()],
      ),
      args,
    );
    assert.deepEqual(
      result.page.map((event) => event._id),
      [posterEvent._id, legacyApprovedEvent._id],
      `The public ${label} must revalidate v2 rows without hiding approved legacy rows.`,
    );
  }

  const captionEvent = makeEvent("caption_only");
  const captionPost = makePersistedPost("caption_only");
  const captionGrounding = makeGroundingCtx(captionPost, []);
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(captionGrounding.ctx, captionEvent),
    true,
    "Caption-only v2 evidence must not require a poster asset.",
  );
  assert.equal(
    captionGrounding.posterQueries,
    0,
    "Caption-only grounding must not query poster assets.",
  );

  const tamperedTimeGrounding = makeGroundingCtx(captionPost, []);
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(tamperedTimeGrounding.ctx, {
      ...captionEvent,
      time: "21:30",
    }),
    false,
    "A public time that differs from the v2 attestation must fail closed.",
  );

  const unresolvedBoundaryDefects = [];

  function makeOfflinePipelineClient(options = {}) {
    const creates = [];
    const receiptWrites = [];
    const otherMutations = [];
    const actions = [];
    const queries = [];
    return {
      creates,
      receiptWrites,
      otherMutations,
      actions,
      queries,
      client: {
        async query(_reference, args) {
          queries.push(structuredClone(args));
          if ("sourceIdentity" in args) return options.sourceReceipt ?? null;
          if ("instagramPostId" in args) {
            return (options.sourceMatches ?? []).map((match) => match.existingEvent);
          }
          if ("instagramPostUrl" in args) {
            return (options.sourceMatches ?? []).map((match) => match.existingEvent);
          }
          if ("artists" in args && "limit" in args) {
            return {
              candidates: [],
              complete: true,
              venueResolutionStatus: "unresolved",
            };
          }
          if ("date" in args) return [];
          if ("id" in args) {
            return creates.find((event) => event._id === args.id) ?? null;
          }
          return [];
        },
        async mutation(_reference, args) {
          if ("representativeEventId" in args) {
            receiptWrites.push(structuredClone(args));
            return { recorded: true };
          }
          if ("title" in args && "date" in args) {
            const created = {
              _id: `pipeline-event-${creates.length + 1}`,
              ...structuredClone(args),
              updatedAt: now + creates.length + 1,
            };
            creates.push(created);
            return {
              eventId: created._id,
              created: true,
              updatedAt: created.updatedAt,
            };
          }
          otherMutations.push(structuredClone(args));
          return { recorded: true, updatedAt: now + 1 };
        },
        async action(_reference, args) {
          actions.push(structuredClone(args));
          if (options.actionHandler) return options.actionHandler(args);
          if (options.actionError) throw options.actionError;
          return { persisted: true };
        },
      },
    };
  }

  const cachedPosterExtraction = parseExtractedEventData({
    ...structuredClone(extractionFixture),
    date_evidence: {
      ...structuredClone(extractionFixture.date_evidence),
      source: "poster",
    },
    time_evidence: {
      ...structuredClone(extractionFixture.time_evidence),
      source: "poster",
    },
  });
  const cachedPosterClient = makeOfflinePipelineClient({
    actionError: new Error("REMOTE_MEDIA_HTTP_STATUS=403; cached poster expired"),
  });
  const cachedPosterSummary = createEmptyIngestionSummary([
    "cached_poster_boundary",
  ]).handles[0];
  const cachedPosterUrl = "https://scontent.cdninstagram.com/cached-poster.jpg";
  await withoutIngestionConsole(() =>
    processIngestionPostWithExtractionForTesting({
      client: cachedPosterClient.client,
      handle: "cached_poster_boundary",
      post: {
        postId: "CACHEDPOSTER",
        caption: extractionFixture.source_caption,
        altText: null,
        imageUrl: cachedPosterUrl,
        imageUrls: [cachedPosterUrl],
        postType: "image",
        locationName: null,
        instagramPostUrl: "https://www.instagram.com/p/CACHEDPOSTER/",
        postedAt: sourcePostedAt,
        username: "cached_poster_boundary",
      },
      summary: cachedPosterSummary,
      canonicalVenueNamesByHandle: {},
      venueNameOverridesByHandle: {},
      configuredVenueNamesByHandle: {},
      sourceRolesByHandle: { cached_poster_boundary: "unknown" },
      serviceSecret: process.env.CRON_SECRET,
      cachedAnalysisJson: JSON.stringify(cachedPosterExtraction),
      cachedAnalysisContractVersion: "event_evidence_v2",
      cachedAnalysisImageSourceUrl: cachedPosterUrl,
      cachedAnalysisImageChecksumSha256: "c".repeat(64),
      providerExecution: {
        claim: async () => {
          throw new Error("A valid cached poster must not claim a new provider request.");
        },
        block: async () => {},
        release: async () => {},
      },
      extracted: cachedPosterExtraction,
      dependencies: {
        downloadImage: async () => {
          throw new Error("A cached poster must use its persisted analyzed-image binding.");
        },
      },
    }),
  );
  if (cachedPosterClient.creates.length !== 0) {
    const createdFields = JSON.parse(
      cachedPosterClient.creates[0].normalizedFieldsJson ?? "{}",
    );
    unresolvedBoundaryDefects.push(
      `cached poster + CDN failure created ${cachedPosterClient.creates[0].status} event as ${createdFields.extractionMode ?? "unknown"} (pending: ${JSON.stringify(createdFields.moderationPendingReasons ?? [])}, occurrence plan: ${Boolean(cachedPosterClient.creates[0].sourceOccurrencePlan)}) instead of deferring the unavailable poster-bound cache`,
    );
  }
  if (cachedPosterClient.receiptWrites.length !== 0) {
    unresolvedBoundaryDefects.push(
      "cached poster + CDN failure marked a source occurrence satisfied without recoverable poster evidence",
    );
  }
  if (cachedPosterClient.actions.length !== 1) {
    unresolvedBoundaryDefects.push(
      `cached poster + CDN failure attempted ${cachedPosterClient.actions.length} durable poster recoveries instead of exactly one`,
    );
  }


  const rotatedCachedPosterClient = makeOfflinePipelineClient({
    actionHandler: async (args) => {
      if (args.upstreamUrl === cachedPosterUrl) {
        throw new Error("REMOTE_MEDIA_HTTP_STATUS=403; old signed URL expired");
      }
      assert.equal(args.upstreamUrl, rotatedCurrentPosterUrl);
      if (args.expectedChecksumSha256 !== undefined) {
        assert.equal(args.expectedChecksumSha256, "c".repeat(64));
      }
      return { persisted: true };
    },
  });
  const rotatedCachedPosterSummary = createEmptyIngestionSummary([
    "rotated_cached_poster_boundary",
  ]).handles[0];
  const rotatedCurrentPosterUrl =
    "https://scontent.cdninstagram.com/re-signed-cached-poster.jpg";
  const {
    _openaiUsage: rotatedCachedUsage,
    field_confirmation: rotatedCachedFieldConfirmation,
    ...rotatedCachedFields
  } = cachedPosterExtraction;
  const rotatedCachedAnalysisJson = JSON.stringify({
    ...rotatedCachedFields,
    source_url: "https://www.instagram.com/p/ROTATEDCACHEDPOSTER/",
    field_confirmation: rotatedCachedFieldConfirmation,
    _openaiUsage: rotatedCachedUsage,
  });
  assert.notEqual(
    JSON.stringify(
      parseExtractedEventData(JSON.parse(rotatedCachedAnalysisJson)),
    ),
    rotatedCachedAnalysisJson,
    "The cached-poster retry fixture must exercise byte-changing parser order.",
  );
  await withoutIngestionConsole(() =>
    processIngestionPostWithExtractionForTesting({
      client: rotatedCachedPosterClient.client,
      handle: "rotated_cached_poster_boundary",
      post: {
        postId: "ROTATEDCACHEDPOSTER",
        caption: extractionFixture.source_caption,
        altText: null,
        imageUrl: rotatedCurrentPosterUrl,
        imageUrls: [rotatedCurrentPosterUrl],
        postType: "image",
        locationName: null,
        instagramPostUrl: "https://www.instagram.com/p/ROTATEDCACHEDPOSTER/",
        postedAt: sourcePostedAt,
        username: "rotated_cached_poster_boundary",
      },
      summary: rotatedCachedPosterSummary,
      canonicalVenueNamesByHandle: {},
      venueNameOverridesByHandle: {},
      configuredVenueNamesByHandle: {},
      sourceRolesByHandle: { rotated_cached_poster_boundary: "unknown" },
      serviceSecret: process.env.CRON_SECRET,
      cachedAnalysisJson: rotatedCachedAnalysisJson,
      cachedAnalysisContractVersion: "event_evidence_v2",
      cachedAnalysisImageSourceUrl: cachedPosterUrl,
      cachedAnalysisImageChecksumSha256: "c".repeat(64),
      providerExecution: {
        claim: async () => {
          throw new Error("A rotated cached poster must not claim a new provider request.");
        },
        block: async () => {},
        release: async () => {},
      },
      extracted: cachedPosterExtraction,
      dependencies: {
        downloadImage: async () => {
          throw new Error("Exact durable poster recovery must not refetch a rotated signed URL.");
        },
      },
    }),
  );
  if (rotatedCachedPosterClient.creates.length !== 1) {
    unresolvedBoundaryDefects.push(
      `rotated cached poster with an exact durable asset created ${rotatedCachedPosterClient.creates.length} events instead of continuing without OpenAI/refetch (${JSON.stringify({ errors: rotatedCachedPosterSummary.errors, queries: rotatedCachedPosterClient.queries })})`,
    );
  }
  assert.equal(
    rotatedCachedPosterClient.creates[0]?.rawExtractionJson,
    rotatedCachedAnalysisJson,
    "A cached retry must carry the exact persisted analysis bytes through event creation.",
  );
  if (
    JSON.stringify(rotatedCachedPosterClient.actions.slice(0, 2).map((args) => args.upstreamUrl)) !==
    JSON.stringify([cachedPosterUrl, rotatedCurrentPosterUrl])
  ) {
    unresolvedBoundaryDefects.push(
      `rotated cached poster did not try the old binding then the current exact-checksum candidate: ${JSON.stringify(rotatedCachedPosterClient.actions.map((args) => args.upstreamUrl))}`,
    );
  }
  if (
    rotatedCachedPosterSummary.failedImagePersistence !== 0 ||
    (rotatedCachedPosterSummary.permanentImagePersistenceFailures ?? 0) !== 0
  ) {
    unresolvedBoundaryDefects.push(
      `a successful checksum-bound rotated poster recovery retained failed-candidate counters (${rotatedCachedPosterSummary.failedImagePersistence}/${rotatedCachedPosterSummary.permanentImagePersistenceFailures ?? 0})`,
    );
  }

  const mismatchedRotatedPosterClient = makeOfflinePipelineClient({
    actionHandler: async () => {
      throw new Error("Fetched Instagram image checksum does not match the analyzed poster.");
    },
  });
  const mismatchedRotatedPosterSummary = createEmptyIngestionSummary([
    "mismatched_rotated_poster_boundary",
  ]).handles[0];
  await withoutIngestionConsole(() =>
    processIngestionPostWithExtractionForTesting({
      client: mismatchedRotatedPosterClient.client,
      handle: "mismatched_rotated_poster_boundary",
      post: {
        postId: "MISMATCHEDROTATEDPOSTER",
        caption: extractionFixture.source_caption,
        altText: null,
        imageUrl: rotatedCurrentPosterUrl,
        imageUrls: [rotatedCurrentPosterUrl],
        postType: "image",
        locationName: null,
        instagramPostUrl: "https://www.instagram.com/p/MISMATCHEDROTATEDPOSTER/",
        postedAt: sourcePostedAt,
        username: "mismatched_rotated_poster_boundary",
      },
      summary: mismatchedRotatedPosterSummary,
      canonicalVenueNamesByHandle: {},
      venueNameOverridesByHandle: {},
      configuredVenueNamesByHandle: {},
      sourceRolesByHandle: { mismatched_rotated_poster_boundary: "unknown" },
      serviceSecret: process.env.CRON_SECRET,
      cachedAnalysisJson: JSON.stringify({
        ...cachedPosterExtraction,
        source_url: "https://www.instagram.com/p/MISMATCHEDROTATEDPOSTER/",
      }),
      cachedAnalysisContractVersion: "event_evidence_v2",
      cachedAnalysisImageSourceUrl: cachedPosterUrl,
      cachedAnalysisImageChecksumSha256: "c".repeat(64),
      providerExecution: {
        claim: async () => {
          throw new Error("A mismatched cached poster must not claim a new provider request.");
        },
        block: async () => {},
        release: async () => {},
      },
      extracted: cachedPosterExtraction,
    }),
  );
  if (
    mismatchedRotatedPosterClient.creates.length !== 0 ||
    mismatchedRotatedPosterClient.receiptWrites.length !== 0
  ) {
    unresolvedBoundaryDefects.push(
      "a rotated poster whose current bytes miss the recorded checksum wrote an event/receipt",
    );
  }

  function makeEarlyReturnRecoveryFixture(suffix) {
    const handle = `early_return_${suffix}`;
    const fixturePostId = `EARLYRETURN${suffix.toUpperCase()}`;
    const fixturePost = {
      postId: fixturePostId,
      caption: extractionFixture.source_caption,
      altText: null,
      imageUrl: rotatedCurrentPosterUrl,
      imageUrls: [rotatedCurrentPosterUrl],
      postType: "image",
      locationName: null,
      instagramPostUrl: `https://www.instagram.com/p/${fixturePostId}/`,
      postedAt: sourcePostedAt,
      username: handle,
    };
    const [bound] = bindSourceOccurrenceMetadata(fixturePost, [
      {
        kind: "ok",
        event: {
          ...posterEvent,
          instagramPostId: fixturePostId,
          instagramPostUrl: fixturePost.instagramPostUrl,
          sourceCaption: fixturePost.caption,
          sourcePostedAt: fixturePost.postedAt,
          imageUrl: undefined,
          imageStorageId: undefined,
        },
        normalizedFields: {
          normalizedDate: eventDate,
          time: extractionFixture.time,
        },
      },
    ]);
    assert.equal(bound?.kind, "ok");
    const sourceOccurrenceKey = bound.normalizedFields.sourceOccurrenceKey;
    const sourceFingerprint =
      bound.normalizedFields.sourceOccurrenceSourceFingerprint;
    assert.equal(typeof sourceOccurrenceKey, "string");
    assert.equal(typeof sourceFingerprint, "string");
    const normalizedFieldsJson = JSON.stringify({
      ...bound.normalizedFields,
      normalizedIsValid: true,
      extractionContractVersion: "event_evidence_v2",
      extractionIsEvent: true,
      extractionMode: "poster",
      structuredEvidenceVerified: true,
    });
    return {
      handle,
      post: fixturePost,
      sourceMatch: {
        existingEvent: {
          ...posterEvent,
          _id: `existing-${suffix}`,
          instagramPostId: fixturePostId,
          instagramPostUrl: fixturePost.instagramPostUrl,
          sourceCaption: fixturePost.caption,
          sourcePostedAt: fixturePost.postedAt,
          imageUrl: undefined,
          imageStorageId: undefined,
          sourceOccurrenceKey,
          normalizedFieldsJson,
        },
        matchedBy: "post_id",
        matchedValue: fixturePostId,
      },
      receipt: {
        sourceIdentity: `instagram-source-identity-v1:${fixturePostId}`,
        sourceFingerprint,
        expectedKeys: [sourceOccurrenceKey],
        satisfiedKeys: [sourceOccurrenceKey],
        satisfiedOccurrences: [
          { key: sourceOccurrenceKey, eventId: `existing-${suffix}` },
        ],
        deferredChildCount: 0,
        deferredChildKeys: [],
      },
    };
  }

  async function runEarlyReturnRecovery(
    fixture,
    offlineClient,
    providerMessage,
    { withCachedPoster = true } = {},
  ) {
    let providerClaims = 0;
    const summary = createEmptyIngestionSummary([fixture.handle]).handles[0];
    await withoutIngestionConsole(() =>
      processIngestionPostWithExtractionForTesting({
        client: offlineClient.client,
        handle: fixture.handle,
        post: fixture.post,
        summary,
        canonicalVenueNamesByHandle: {},
        venueNameOverridesByHandle: {},
        configuredVenueNamesByHandle: {},
        sourceRolesByHandle: { [fixture.handle]: "unknown" },
        serviceSecret: process.env.CRON_SECRET,
        ...(withCachedPoster
          ? {
              cachedAnalysisJson: JSON.stringify(cachedPosterExtraction),
              cachedAnalysisContractVersion: "event_evidence_v2",
              cachedAnalysisImageSourceUrl: cachedPosterUrl,
              cachedAnalysisImageChecksumSha256: "c".repeat(64),
            }
          : {}),
        providerExecution: {
          claim: async () => {
            providerClaims += 1;
            throw new Error(providerMessage);
          },
          block: async () => {},
          release: async () => {},
        },
        extracted: cachedPosterExtraction,
        dependencies: {
          downloadImage: async () => {
            throw new Error("An early-return media retry must not download or re-analyze the post.");
          },
        },
      }),
    );
    assert.equal(providerClaims, 0, providerMessage);
    return summary;
  }

  const completeRecoveryFixture = makeEarlyReturnRecoveryFixture("complete");
  assert.equal(
    isExistingEventEligibleForDurableMediaRetry(
      completeRecoveryFixture.sourceMatch.existingEvent,
    ),
    true,
    "the completed-receipt fixture must represent a verified event missing its durable image",
  );
  const completeRecoveryClient = makeOfflinePipelineClient({
    sourceReceipt: completeRecoveryFixture.receipt,
    sourceMatches: [completeRecoveryFixture.sourceMatch],
    actionHandler: async (args) => {
      assert.equal(args.expectedChecksumSha256, "c".repeat(64));
      if (args.upstreamUrl === cachedPosterUrl) {
        throw new Error("REMOTE_MEDIA_HTTP_STATUS=403; completed receipt URL expired");
      }
      assert.equal(args.upstreamUrl, rotatedCurrentPosterUrl);
      return { persisted: true };
    },
  });
  const completeRecoverySummary = await runEarlyReturnRecovery(
    completeRecoveryFixture,
    completeRecoveryClient,
    "A completed occurrence receipt must not claim OpenAI while repairing its exact media.",
  );
  assert.deepEqual(
    completeRecoveryClient.actions.map((args) => args.upstreamUrl),
    [cachedPosterUrl, rotatedCurrentPosterUrl],
    `completed-receipt recovery must try the analyzed URL, then the current signed candidate (${JSON.stringify({ summary: completeRecoverySummary, queries: completeRecoveryClient.queries })})`,
  );
  assert.equal(completeRecoveryClient.creates.length, 0);
  assert.equal(completeRecoveryClient.receiptWrites.length, 0);

  const duplicateRecoveryFixture = makeEarlyReturnRecoveryFixture("duplicate");
  const duplicateRecoveryClient = makeOfflinePipelineClient({
    sourceMatches: [duplicateRecoveryFixture.sourceMatch],
    actionHandler: async (args) => {
      assert.equal(args.expectedChecksumSha256, "c".repeat(64));
      if (args.upstreamUrl === cachedPosterUrl) {
        throw new Error("REMOTE_MEDIA_HTTP_STATUS=403; duplicate source URL expired");
      }
      assert.equal(args.upstreamUrl, rotatedCurrentPosterUrl);
      throw new Error("Fetched Instagram image checksum does not match the analyzed poster.");
    },
  });
  await runEarlyReturnRecovery(
    duplicateRecoveryFixture,
    duplicateRecoveryClient,
    "A source-duplicate media retry must not claim OpenAI or refetch the provider.",
  );
  assert.deepEqual(
    duplicateRecoveryClient.actions.map((args) => args.upstreamUrl),
    [cachedPosterUrl, rotatedCurrentPosterUrl],
    "source-duplicate recovery must checksum-fence the old and current media candidates",
  );
  assert.equal(duplicateRecoveryClient.creates.length, 0);
  assert.equal(duplicateRecoveryClient.receiptWrites.length, 0);
  assert.equal(
    duplicateRecoveryClient.otherMutations.length,
    0,
    "a checksum-mismatched duplicate retry must not attach or write media state",
  );

  const unboundPosterRecoveryClient = makeOfflinePipelineClient({
    sourceMatches: [duplicateRecoveryFixture.sourceMatch],
  });
  const unboundPosterRecoverySummary = await runEarlyReturnRecovery(
    duplicateRecoveryFixture,
    unboundPosterRecoveryClient,
    "An unbound v2 poster retry must not claim OpenAI while failing closed.",
    { withCachedPoster: false },
  );
  assert.equal(unboundPosterRecoveryClient.actions.length, 0);
  assert.equal(unboundPosterRecoverySummary.failedImagePersistence, 1);
  assert.match(
    unboundPosterRecoverySummary.errors.join("\n"),
    /requires the cached analyzed-image checksum/i,
    "a v2 poster retry without an exact cache binding must remain explicitly unrepaired",
  );

  const cachedCaptionExtraction = parseExtractedEventData(
    structuredClone(extractionFixture),
  );
  const cachedCaptionClient = makeOfflinePipelineClient();
  const cachedCaptionSummary = createEmptyIngestionSummary([
    "cached_caption_boundary",
  ]).handles[0];
  const recoveredImageUrl = "https://images.example.test/recovered-caption.jpg";
  await withoutIngestionConsole(() =>
    processIngestionPostWithExtractionForTesting({
      client: cachedCaptionClient.client,
      handle: "cached_caption_boundary",
      post: {
        postId: "CACHEDCAPTION",
        caption: extractionFixture.source_caption,
        altText: null,
        imageUrl: recoveredImageUrl,
        imageUrls: [recoveredImageUrl],
        postType: "image",
        locationName: null,
        instagramPostUrl: "https://www.instagram.com/p/CACHEDCAPTION/",
        postedAt: sourcePostedAt,
        username: "cached_caption_boundary",
      },
      summary: cachedCaptionSummary,
      canonicalVenueNamesByHandle: {},
      venueNameOverridesByHandle: {},
      configuredVenueNamesByHandle: {},
      sourceRolesByHandle: { cached_caption_boundary: "unknown" },
      serviceSecret: process.env.CRON_SECRET,
      cachedAnalysisJson: JSON.stringify(cachedCaptionExtraction),
      cachedAnalysisContractVersion: "event_evidence_v2",
      providerExecution: {
        claim: async () => {
          throw new Error("A valid cached caption analysis must not claim a new provider request.");
        },
        block: async () => {},
        release: async () => {},
      },
      extracted: cachedCaptionExtraction,
      dependencies: {
        downloadImage: async () => {
          throw new Error("Caption-cache recovery must not relabel the analysis as poster-derived.");
        },
        normalizeToJpeg: async (imageBuffer) => ({
          imageBuffer,
          mimeType: "image/jpeg",
        }),
      },
    }),
  );
  if (cachedCaptionClient.creates.length !== 1) {
    unresolvedBoundaryDefects.push(
      `cached caption-only analysis + recovered image created ${cachedCaptionClient.creates.length} events instead of preserving caption provenance and continuing (${JSON.stringify({ errors: cachedCaptionSummary.errors, queries: cachedCaptionClient.queries })})`,
    );
  } else {
    const createdFields = JSON.parse(
      cachedCaptionClient.creates[0].normalizedFieldsJson ?? "{}",
    );
    if (createdFields.extractionMode !== "caption_only") {
      unresolvedBoundaryDefects.push(
        `cached caption-only analysis was relabeled ${createdFields.extractionMode ?? "unknown"} after image recovery`,
      );
    }
  }
  if (cachedCaptionClient.actions.length !== 1) {
    const createdFields = JSON.parse(
      cachedCaptionClient.creates[0]?.normalizedFieldsJson ?? "{}",
    );
    unresolvedBoundaryDefects.push(
      `cached caption-only analysis + recovered image performed ${cachedCaptionClient.actions.length} durable media recoveries instead of one post-analysis attachment (status: ${cachedCaptionClient.creates[0]?.status ?? "missing"}, valid: ${String(createdFields.normalizedIsValid)}, structured: ${String(createdFields.structuredEvidenceVerified)}, date/time/identity/venue: ${[createdFields.dateEvidenceVerified, createdFields.timeEvidenceVerified, createdFields.identityEvidenceVerified, createdFields.venueEvidenceVerified].map(String).join("/")}, pending: ${JSON.stringify(createdFields.moderationPendingReasons ?? [])}, legacy grounding: ${String(createdFields.sourceGroundingVerified)})`,
    );
  }

  const carouselClient = makeOfflinePipelineClient();
  const carouselSummary = createEmptyIngestionSummary([
    "single_bound_poster",
  ]).handles[0];
  const carouselUrls = [
    "https://images.example.test/carousel-first.jpg",
    "https://images.example.test/carousel-second.jpg",
  ];
  const downloadedCarouselUrls = [];
  let providerClaims = 0;
  let providerReleases = 0;
  const freshCarouselExtraction = parseExtractedEventData({
    ...structuredClone(extractionFixture),
    source_caption: extractionFixture.source_caption,
    source_url: "https://www.instagram.com/p/SINGLEBOUNDPOSTER/",
    date_evidence: {
      ...structuredClone(extractionFixture.date_evidence),
      source: "poster",
    },
    time_evidence: {
      ...structuredClone(extractionFixture.time_evidence),
      source: "poster",
    },
  });
  await withoutIngestionConsole(() =>
    processIngestionPostWithExtractionForTesting({
      client: carouselClient.client,
      handle: "single_bound_poster",
      post: {
        postId: "SINGLEBOUNDPOSTER",
        caption: extractionFixture.source_caption,
        altText: null,
        imageUrl: carouselUrls[0],
        imageUrls: carouselUrls,
        postType: "carousel",
        locationName: null,
        instagramPostUrl: "https://www.instagram.com/p/SINGLEBOUNDPOSTER/",
        postedAt: sourcePostedAt,
        username: "single_bound_poster",
      },
      summary: carouselSummary,
      canonicalVenueNamesByHandle: {},
      venueNameOverridesByHandle: {},
      configuredVenueNamesByHandle: {},
      sourceRolesByHandle: { single_bound_poster: "unknown" },
      serviceSecret: process.env.CRON_SECRET,
      providerExecution: {
        claim: async () => {
          providerClaims += 1;
          return { claimed: true, reason: "claimed" };
        },
        block: async () => {},
        release: async () => {
          providerReleases += 1;
        },
      },
      extracted: freshCarouselExtraction,
      dependencies: {
        downloadImage: async (url) => {
          downloadedCarouselUrls.push(url);
          return {
            imageBuffer: Buffer.from(`offline-${url}`),
            contentType: "image/jpeg",
          };
        },
        normalizeToJpeg: async (imageBuffer) => ({
          imageBuffer,
          mimeType: "image/jpeg",
          wasConverted: false,
        }),
      },
    }),
  );
  if (
    JSON.stringify(downloadedCarouselUrls) !== JSON.stringify([carouselUrls[0]])
  ) {
    unresolvedBoundaryDefects.push(
      `fresh carousel analysis decoded ${JSON.stringify(downloadedCarouselUrls)} instead of binding exactly the first successful image`,
    );
  }
  const recordedCarouselAnalysis = carouselClient.otherMutations.find(
    (args) => args.resultJson && args.imageSourceUrl,
  );
  if (
    providerClaims !== 1 ||
    providerReleases !== 1 ||
    recordedCarouselAnalysis?.imageSourceUrl !== carouselUrls[0] ||
    !/^[a-f0-9]{64}$/u.test(recordedCarouselAnalysis?.imageChecksumSha256 ?? "")
  ) {
    unresolvedBoundaryDefects.push(
      "fresh carousel analysis did not persist one provider attempt bound to exactly one source URL/checksum",
    );
  }

  function makeMissingVenueSource({ handle, postId, suffix }) {
    const instagramPostUrl = `https://www.instagram.com/p/${postId}/`;
    const caption = `${extractionFixture.source_caption} ${suffix}`;
    const rawExtractionJson = JSON.stringify({
      ...structuredClone(extractionFixture),
      venue: "",
      source_caption: caption,
      source_url: instagramPostUrl,
    });
    const normalizedFields = {
      ...makeNormalizedFields("caption_only", "caption"),
      normalizedVenue: "",
      sourceGroundingInstagramHandle: handle,
      sourceGroundingInstagramPostId: postId,
      sourceGroundingInstagramPostUrl: instagramPostUrl,
      sourceGroundingSourceCaption: caption,
    };
    const sourceOccurrenceKey = `instagram-occurrence-v2:${suffix.repeat(64).slice(0, 64)}`;
    const sourceIdentity = `instagram-source-identity-v1:${postId.toLowerCase()}`;
    const sourceFingerprint = `instagram-source-v2:${suffix.repeat(64).slice(0, 64)}`;
    const scrapedPostId = `scraped-${postId.toLowerCase()}`;
    const persistedPost = {
      _id: scrapedPostId,
      handle,
      username: handle,
      postId,
      caption,
      instagramPostUrl,
      postedAt: sourcePostedAt,
      imageUrls: [],
      sourceRevision: 1,
      processingStatus: "processing",
      processingLeaseOwner: `owner-${suffix}`,
      processingLeaseExpiresAt: now + 60_000,
      analysisRevision: 1,
      analysisResultJson: rawExtractionJson,
      analysisContractVersion: "event_evidence_v2",
      analysisIsEvent: true,
      analysisModel: "gpt-5-mini-2025-08-07",
    };
    const eventArgs = {
      title: extractionFixture.title,
      date: eventDate,
      time: extractionFixture.time,
      timeSource: "caption",
      timeEvidenceText: "20:00",
      timeConfidence: 0.99,
      timeStatus: "confirmed",
      timeEvidenceKind: "start_time_stated",
      dateEvidenceText: eventDate,
      dateEvidenceSource: "caption",
      dateEvidenceIsRelative: false,
      dateEvidenceResolvedDate: eventDate,
      sourceConflictFields: [],
      venue: "",
      artists: extractionFixture.artists,
      eventType: "music",
      status: "approved",
      instagramPostId: postId,
      instagramPostUrl,
      sourceCaption: caption,
      sourcePostedAt,
      rawExtractionJson,
      normalizedFieldsJson: JSON.stringify(normalizedFields),
    };
    const processingFence = {
      scrapedPostId,
      handle,
      postId,
      instagramPostUrl,
      owner: persistedPost.processingLeaseOwner,
      sourceRevision: 1,
    };
    const sourceOccurrencePlan = {
      sourceIdentity,
      sourceFingerprint,
      expectedKeys: [sourceOccurrenceKey],
      expectedOccurrences: [
        {
          key: sourceOccurrenceKey,
          date: eventDate,
          time: extractionFixture.time,
          venue: "",
          title: extractionFixture.title,
          artists: extractionFixture.artists,
        },
      ],
      deferredChildCount: 0,
      deferredChildKeys: [],
      observedChildKeys: [`instagram-source-child-v1:${suffix}`],
    };
    return {
      eventArgs,
      persistedPost,
      processingFence,
      sourceOccurrenceKey,
      sourceOccurrencePlan,
    };
  }

  const firstMissingVenue = makeMissingVenueSource({
    handle: "unknown_source_a",
    postId: "UNKNOWNVENUEA",
    suffix: "a",
  });
  const secondMissingVenue = makeMissingVenueSource({
    handle: "unknown_source_b",
    postId: "UNKNOWNVENUEB",
    suffix: "b",
  });
  const missingVenueState = {
    posts: [
      firstMissingVenue.persistedPost,
      secondMissingVenue.persistedPost,
      posterPost,
    ],
    mediaAssets: [makePosterAsset()],
    events: [],
    receipts: [],
    sourceLinks: [],
    sourceOccurrences: [],
    topologyEpochs: [{
      _id: "missing-venue-topology-epoch",
      key: "source-occurrence-topology-v1",
      currentEpoch: 0,
      verifiedEpoch: 0,
      createdAt: 1,
      updatedAt: 1,
    }],
    audits: [],
  };
  const missingVenueCtx = {
    auth: { getUserIdentity: async () => null },
    db: {
      async get(id) {
        return (
          missingVenueState.posts.find((item) => item._id === id) ??
          missingVenueState.events.find((item) => item._id === id) ??
          missingVenueState.receipts.find((item) => item._id === id) ??
          null
        );
      },
      async patch(id, patch) {
        const record = [
          ...missingVenueState.posts,
          ...missingVenueState.events,
          ...missingVenueState.receipts,
          ...missingVenueState.sourceLinks,
          ...missingVenueState.sourceOccurrences,
          ...missingVenueState.topologyEpochs,
          ...missingVenueState.mediaAssets,
        ].find((item) => item._id === id);
        if (!record) throw new Error(`Unexpected missing-venue patch ${id}`);
        Object.assign(record, structuredClone(patch));
      },
      async insert(table, value) {
        const targets = {
          events: missingVenueState.events,
          instagramSourceOccurrenceReceipts: missingVenueState.receipts,
          instagramEventSources: missingVenueState.sourceLinks,
          sourceOccurrences: missingVenueState.sourceOccurrences,
          sourceOccurrenceTopologyEpoch: missingVenueState.topologyEpochs,
          eventAuditLog: missingVenueState.audits,
        };
        const target = targets[table];
        if (!target) throw new Error(`Unexpected missing-venue insert ${table}`);
        const id = `${table}-${target.length + 1}`;
        target.push({ _id: id, _creationTime: now, ...structuredClone(value) });
        return id;
      },
      query(table) {
        if (table === "venues") {
          return { collect: async () => [], take: async () => [] };
        }
        return {
          withIndex(_index, configure) {
            const criteria = indexCriteria(configure);
            const matching = () => {
              if (table === "eventDomainMigrationState") return [];
              if (table === "venueIdentities") return [];
              if (table === "instagramSources") {
                assert.equal(_index, "by_role_active");
                assert.deepEqual(criteria, { role: "promoter" });
                return [];
              }
              if (table === "scrapedPosts") return missingVenueState.posts;
              if (table === "events") return missingVenueState.events;
              if (table === "instagramSourceOccurrenceReceipts") {
                return missingVenueState.receipts;
              }
              if (table === "instagramEventSources") {
                return missingVenueState.sourceLinks;
              }
              if (table === "sourceOccurrences") {
                return missingVenueState.sourceOccurrences;
              }
              if (table === "sourceOccurrenceTopologyEpoch") {
                return missingVenueState.topologyEpochs;
              }
              if (table === "mediaAssets") return missingVenueState.mediaAssets;
              throw new Error(`Unexpected missing-venue table ${table}`);
            };
            const filtered = () =>
              matching().filter((record) =>
                Object.entries(criteria).every(
                  ([field, value]) => record[field] === value,
                ),
              );
            return {
              async take(limit) {
                return filtered().slice(0, limit);
              },
              async unique() {
                const values = filtered();
                if (values.length > 1) throw new Error("Expected unique QA record.");
                return values[0] ?? null;
              },
              async collect() {
                return filtered();
              },
            };
          },
        };
      },
    },
  };

  await assert.rejects(
    createEvent._handler(missingVenueCtx, {
      title: posterEvent.title,
      date: posterEvent.date,
      time: posterEvent.time,
      timeSource: posterEvent.timeSource,
      timeEvidenceText: posterEvent.timeEvidenceText,
      timeConfidence: posterEvent.timeConfidence,
      timeStatus: posterEvent.timeStatus,
      timeEvidenceKind: posterEvent.timeEvidenceKind,
      dateEvidenceText: posterEvent.dateEvidenceText,
      dateEvidenceSource: posterEvent.dateEvidenceSource,
      dateEvidenceIsRelative: posterEvent.dateEvidenceIsRelative,
      dateEvidenceResolvedDate: posterEvent.dateEvidenceResolvedDate,
      sourceConflictFields: [],
      venue: posterEvent.venue,
      artists: posterEvent.artists,
      eventType: posterEvent.eventType,
      status: "approved",
      instagramPostId: posterEvent.instagramPostId,
      instagramPostUrl: posterEvent.instagramPostUrl,
      sourceCaption: posterEvent.sourceCaption,
      sourcePostedAt: posterEvent.sourcePostedAt,
      rawExtractionJson: posterEvent.rawExtractionJson,
      normalizedFieldsJson: posterEvent.normalizedFieldsJson,
      imageStorageId: "unrelated-storage",
      imageUrl: "https://storage.example.test/unrelated.jpg",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /exact source revision/i,
    "The Convex write boundary must reject a poster event displaying an unrelated asset.",
  );

  const createResult = await createEvent._handler(missingVenueCtx, {
    ...firstMissingVenue.eventArgs,
    sourceOccurrenceKey: firstMissingVenue.sourceOccurrenceKey,
    sourceOccurrencePlan: firstMissingVenue.sourceOccurrencePlan,
    processingFence: firstMissingVenue.processingFence,
    returnCreateDisposition: true,
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(createResult.status, "pending", "Ingestion must count the actual held status.");
  const missingVenueCreatedEvent = missingVenueState.events.find(
    (event) => event._id === createResult.eventId,
  );
  assert.ok(missingVenueCreatedEvent, "Missing-venue creation must persist the event.");
  assert.equal(missingVenueState.receipts.length, 1);
  assert.deepEqual(missingVenueState.receipts[0].satisfiedKeys, [firstMissingVenue.sourceOccurrenceKey]);
  assert.deepEqual(missingVenueState.receipts[0].satisfiedOccurrences, [
    { key: firstMissingVenue.sourceOccurrenceKey, eventId: createResult.eventId },
  ]);
  assert.equal(missingVenueCreatedEvent.status, "pending",
    "Source-grounded creation must hold the event until a physical venue is bound.");
  assert.equal(await isCanonicallyGroundedApprovedEvent(missingVenueCtx, missingVenueCreatedEvent), false);
  assert.deepEqual(JSON.parse(missingVenueCreatedEvent.normalizedFieldsJson).moderationPendingReasons,
    ["unresolved_venue_identity"]);
  const heldUpdate = await updateEventAndRecordInstagramSourceOccurrenceSatisfaction._handler(missingVenueCtx, {
    id: missingVenueCreatedEvent._id,
    expectedStatus: "pending",
    expectedUpdatedAt: missingVenueCreatedEvent.updatedAt,
    patch: { status: "approved", normalizedFieldsJson: firstMissingVenue.eventArgs.normalizedFieldsJson },
    plan: firstMissingVenue.sourceOccurrencePlan,
    satisfiedKey: firstMissingVenue.sourceOccurrenceKey,
    processingFence: firstMissingVenue.processingFence,
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(heldUpdate.status, "pending", "Re-ingesting the same source must report the actual held status.");
  assert.equal(missingVenueCreatedEvent.status, "pending");
  assert.equal(missingVenueState.receipts.length, 1);
  assert.deepEqual(missingVenueState.receipts[0].satisfiedKeys, [firstMissingVenue.sourceOccurrenceKey]);

  await assert.rejects(
    createEvent._handler(missingVenueCtx, {
      ...secondMissingVenue.eventArgs,
      returnCreateDisposition: true,
      serviceSecret: process.env.CRON_SECRET,
    }),
    /source occurrence receipt to hold an unresolved venue/i,
    "An unlinked requested approval without a source occurrence receipt must fail closed.",
  );
  assert.equal(missingVenueState.events.length, 1);

  const occurrencePost = {
    postId: "BOUNDARYOCCURRENCE",
    caption: `Boundary QA Concert with Boundary Artist on ${eventDate} at 20:00.`,
    altText: null,
    imageUrl: null,
    imageUrls: [],
    postType: "image",
    locationName: null,
    instagramPostUrl: "https://www.instagram.com/p/BOUNDARYOCCURRENCE/",
    postedAt: sourcePostedAt,
    username: "boundary_venue",
  };
  const occurrencePrepared = bindSourceOccurrenceMetadata(occurrencePost, [
    {
      kind: "ok",
      event: {
        title: extractionFixture.title,
        date: eventDate,
        time: extractionFixture.time,
        venue: extractionFixture.venue,
        artists: extractionFixture.artists,
        eventType: "music",
        status: "pending",
        normalizedFieldsJson: "{}",
      },
      normalizedFields: {
        normalizedDate: eventDate,
        time: extractionFixture.time,
      },
    },
  ])[0];
  assert.equal(occurrencePrepared.kind, "ok");
  const currentFingerprint =
    occurrencePrepared.normalizedFields.sourceOccurrenceSourceFingerprint;
  const currentOccurrenceKey = occurrencePrepared.event.sourceOccurrenceKey;
  const oldFingerprint = `instagram-source-v1:${"c".repeat(64)}`;
  const oldOccurrenceKey = `instagram-occurrence-v2:${"d".repeat(64)}`;
  assert.match(currentFingerprint, /^instagram-source-v2:/);
  assert.notEqual(currentFingerprint, oldFingerprint);
  assert.notEqual(currentOccurrenceKey, oldOccurrenceKey);

  const processingFence = {
    scrapedPostId: "scraped-post-occurrence",
    handle: occurrencePost.username,
    postId: occurrencePost.postId,
    instagramPostUrl: occurrencePost.instagramPostUrl,
    owner: "qa-occurrence-owner",
    sourceRevision: 1,
  };
  const sourceFenceRecord = {
    _id: processingFence.scrapedPostId,
    ...processingFence,
    processingStatus: "processing",
    processingLeaseOwner: processingFence.owner,
    processingLeaseExpiresAt: now + 60_000,
  };
  let representativeEvent = {
    _id: "event-occurrence",
    title: extractionFixture.title,
    date: eventDate,
    time: extractionFixture.time,
    venue: extractionFixture.venue,
    artists: extractionFixture.artists,
    status: "pending",
    sourceOccurrenceKey: currentOccurrenceKey,
    instagramPostId: occurrencePost.postId,
    instagramPostUrl: occurrencePost.instagramPostUrl,
  };
  let receipt = {
    _id: "receipt-occurrence",
    sourceIdentity: "instagram-source-identity-v1:boundaryoccurrence",
    sourceFingerprint: oldFingerprint,
    expectedKeys: [oldOccurrenceKey],
    expectedOccurrences: [
      {
        key: oldOccurrenceKey,
        title: representativeEvent.title,
        date: representativeEvent.date,
        time: representativeEvent.time,
        venue: representativeEvent.venue,
        artists: representativeEvent.artists,
      },
    ],
    deferredChildCount: 0,
    deferredChildKeys: [],
    satisfiedKeys: [oldOccurrenceKey],
    satisfiedOccurrences: [
      { key: oldOccurrenceKey, eventId: representativeEvent._id },
    ],
  };
  let sourceLink = {
    _id: "source-link-occurrence",
    eventId: representativeEvent._id,
    sourceIdentity: receipt.sourceIdentity,
    sourceFingerprint: oldFingerprint,
    sourceOccurrenceKey: oldOccurrenceKey,
  };
  let sourceOccurrences = [];
  let occurrenceTopologyEpoch = {
    _id: "occurrence-topology-epoch",
    key: "source-occurrence-topology-v1",
    currentEpoch: 0,
    verifiedEpoch: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  const occurrenceCtx = {
    auth: { getUserIdentity: async () => null },
    db: {
      async get(id) {
        if (id === sourceFenceRecord._id) return sourceFenceRecord;
        if (id === representativeEvent._id) return representativeEvent;
        if (id === receipt._id) return receipt;
        if (id === occurrenceTopologyEpoch._id) return occurrenceTopologyEpoch;
        return null;
      },
      async patch(id, patch) {
        if (id === representativeEvent._id) {
          representativeEvent = { ...representativeEvent, ...structuredClone(patch) };
          return;
        }
        if (id === receipt._id) {
          receipt = { ...receipt, ...structuredClone(patch) };
          return;
        }
        if (sourceLink && id === sourceLink._id) {
          sourceLink = { ...sourceLink, ...structuredClone(patch) };
          return;
        }
        const sourceOccurrence = sourceOccurrences.find((item) => item._id === id);
        if (sourceOccurrence) {
          Object.assign(sourceOccurrence, structuredClone(patch));
          return;
        }
        if (id === occurrenceTopologyEpoch._id) {
          occurrenceTopologyEpoch = {
            ...occurrenceTopologyEpoch,
            ...structuredClone(patch),
          };
          return;
        }
        throw new Error(`Unexpected occurrence patch ${id}`);
      },
      async insert(table, value) {
        if (table === "sourceOccurrences") {
          const sourceOccurrence = {
            _id: `source-occurrence-${sourceOccurrences.length + 1}`,
            ...structuredClone(value),
          };
          sourceOccurrences.push(sourceOccurrence);
          return sourceOccurrence._id;
        }
        if (table === "instagramEventSources") {
          sourceLink = {
            _id: "source-link-occurrence-rebound",
            ...structuredClone(value),
          };
          return sourceLink._id;
        }
        throw new Error(`Unexpected occurrence insert into ${table}`);
      },
      async delete(id) {
        if (sourceLink && id === sourceLink._id) {
          sourceLink = null;
          return;
        }
        throw new Error(`Unexpected occurrence delete ${id}`);
      },
      query(table) {
        return {
          async take() {
            if (table === "venues") return [];
            throw new Error(`Unexpected direct occurrence table ${table}`);
          },
          withIndex(_index, configure) {
            const criteria = indexCriteria(configure);
            const matchingRecords = () => {
              if (table === "eventDomainMigrationState") return [];
              if (table === "venueIdentities") return [];
              if (table === "instagramSources") {
                assert.equal(_index, "by_role_active");
                assert.deepEqual(criteria, { role: "promoter" });
                return [];
              }
              if (table === "instagramSourceOccurrenceReceipts") {
                return criteria.sourceIdentity === receipt.sourceIdentity ? [receipt] : [];
              }
              if (table === "instagramEventSources") {
                return sourceLink &&
                  criteria.sourceIdentity === sourceLink.sourceIdentity &&
                  criteria.sourceOccurrenceKey === sourceLink.sourceOccurrenceKey
                  ? [sourceLink]
                  : [];
              }
              if (table === "sourceOccurrences") {
                return sourceOccurrences.filter((item) =>
                  Object.entries(criteria).every(
                    ([field, value]) => item[field] === value,
                  ),
                );
              }
              if (table === "sourceOccurrenceTopologyEpoch") {
                return criteria.key === occurrenceTopologyEpoch.key
                  ? [occurrenceTopologyEpoch]
                  : [];
              }
              throw new Error(`Unexpected occurrence table ${table}`);
            };
            return {
              async take(limit) {
                return matchingRecords().slice(0, limit);
              },
              async unique() {
                const matches = matchingRecords();
                if (matches.length > 1) {
                  throw new Error("Expected unique occurrence QA record.");
                }
                return matches[0] ?? null;
              },
            };
          },
        };
      },
    },
  };
  await recordInstagramSourceOccurrenceSatisfaction._handler(occurrenceCtx, {
    plan: {
      sourceIdentity: receipt.sourceIdentity,
      sourceFingerprint: currentFingerprint,
      previousSourceFingerprint: oldFingerprint,
      expectedKeys: [currentOccurrenceKey],
      expectedOccurrences: [
        {
          key: currentOccurrenceKey,
          title: representativeEvent.title,
          date: representativeEvent.date,
          time: representativeEvent.time,
          venue: representativeEvent.venue,
          artists: representativeEvent.artists,
        },
      ],
      deferredChildCount: 0,
      deferredChildKeys: [],
      observedChildKeys: ["instagram-source-child-v1:boundary-current"],
    },
    satisfiedKey: currentOccurrenceKey,
    representativeEventId: representativeEvent._id,
    supersededKey: oldOccurrenceKey,
    processingFence,
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(receipt.sourceFingerprint, currentFingerprint);
  assert.deepEqual(receipt.expectedKeys, [currentOccurrenceKey]);
  assert.deepEqual(receipt.satisfiedKeys, [currentOccurrenceKey]);
  assert.deepEqual(receipt.satisfiedOccurrences, [
    { key: currentOccurrenceKey, eventId: representativeEvent._id },
  ]);
  assert.equal(sourceLink.sourceFingerprint, currentFingerprint);
  assert.equal(sourceLink.sourceOccurrenceKey, currentOccurrenceKey);
  assert.deepEqual(
    unresolvedBoundaryDefects,
    [],
    `Event evidence v2 runtime boundary defects:\n${unresolvedBoundaryDefects
      .map((defect) => `- ${defect}`)
      .join("\n")}`,
  );
} finally {
  if (previousCronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = previousCronSecret;
}

console.log(
  "Event evidence v2 durability QA passed: cache usage, one-shot upgrade, exact media grounding, cache provenance/recovery, single-image binding, missing venue, time binding, and occurrence protocol migration.",
);
