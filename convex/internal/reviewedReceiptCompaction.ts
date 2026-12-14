import { v } from "convex/values";
import { sha256Hex } from "../../lib/domain/reconciliation/evidence-digest";
import { buildInstagramSourceOccurrenceFingerprint } from "../../lib/domain/occurrences/source-fingerprint";
import { adaptInstagramScrapedPostToSourceDocument } from "../../lib/domain/source-documents";
import { isCrossPostCampaignLineageEvent } from "../../lib/events/cross-post-campaign-aggregate-attestation";
import { getEventExpiryCutoff } from "../../lib/events/event-retention";
import { exactJsonValue } from "../../lib/events/exact-json-value";
import type { Doc } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import {
  RECEIPT_COMPACTION_KEY, readReceiptCompaction, readRetentionReceiptAudit,
  readRetentionReceiptAuditDetails, retentionReceiptAuditComplete,
} from "./retentionReceiptCoverage";
import { type BoundedExpectedOccurrence, MAX_SOURCE_OCCURRENCE_KEYS_PER_SOURCE, MAX_SOURCE_OCCURRENCE_SERIALIZED_PAYLOAD_LENGTH,
  sourceOccurrenceBindingWithinBounds } from "./sourceOccurrenceLimits";
import { assertExistingSourceOccurrenceReceiptWithinBounds } from "./sourceOccurrenceReceipts";
import { markSourceOccurrenceTopologyMutation, readSourceOccurrenceTopologyEpoch } from "./sourceOccurrenceTopologyEpoch";

type Ctx = QueryCtx | MutationCtx;
type Receipt = Doc<"instagramSourceOccurrenceReceipts">;
type Review = Doc<"eventDomainMigrationState">;
type Trace = {
  receiptId: Receipt["_id"];
  originalUpdatedAt: number;
  originalDigest: string;
  compactedDigest: string;
  removedIndex: number;
  evidenceDigest: string;
  initialGeneration: number;
  previewDigest: string;
};
const reportFields = {
  beforeBytes: v.number(), afterBytes: v.number(), children: v.number(), removedIndex: v.number(),
  sourceRevision: v.number(), originalDigest: v.string(), evidenceDigest: v.string(),
  receiptUpdatedAt: v.number(), approved: v.number(), publishable: v.number(),
  epoch: v.number(), generation: v.number(), digest: v.string(),
};

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Receipt compaction refused: ${message}`);
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const digest = (value: unknown) => sha256Hex(JSON.stringify(value, (_, entry) =>
  entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]])) : entry));

async function auditContext(ctx: Ctx) {
  const [state, epoch, review] = await Promise.all([
    readRetentionReceiptAudit(ctx),
    readSourceOccurrenceTopologyEpoch(ctx),
    readReceiptCompaction(ctx),
  ]);
  ensure(state && epoch && state.auditDetailsJson, "audit unavailable");
  const details = readRetentionReceiptAuditDetails(state);
  ensure(details.auditGeneration > 0, "invalid audit generation");
  return { state, epoch, review, details };
}

async function inspect(ctx: Ctx, receipt: Receipt, trace?: Trace) {
  const expected = receipt.expectedOccurrences;
  const limit = MAX_SOURCE_OCCURRENCE_KEYS_PER_SOURCE;
  ensure(expected && expected.length > 1 && expected.length <= limit &&
    receipt.satisfiedOccurrences.length === expected.length && receipt.deferredChildCount === 0 &&
    Number.isSafeInteger(receipt.updatedAt) && new Set(receipt.satisfiedOccurrences.map(x => x.eventId)).size === expected.length,
    "the schedule must have distinct, fully satisfied children");
  const [siblings, links, identities] = await Promise.all([
    ctx.db.query("sourceOccurrences").withIndex("by_source_occurrence",
      q => q.eq("sourceIdentity", receipt.sourceIdentity)).take(limit + 1),
    ctx.db.query("instagramEventSources").withIndex("by_source_occurrence",
      q => q.eq("sourceIdentity", receipt.sourceIdentity)).take(limit + 1),
    ctx.db.query("instagramSourceOccurrenceReceipts").withIndex("by_sourceIdentity",
      q => q.eq("sourceIdentity", receipt.sourceIdentity)).take(2),
  ]);
  ensure(identities.length === 1 && identities[0]!._id === receipt._id &&
    siblings.length === expected.length && links.length === expected.length,
    "ambiguous source, links or occurrence set");
  const source = await ctx.db.get(siblings[0]!.sourceDocumentId);
  ensure(source && source.processingStatus !== "processing" && source.processingLeaseOwner === undefined &&
    (source.processingLeaseExpiresAt ?? 0) <= Date.now() &&
    adaptInstagramScrapedPostToSourceDocument(source).sourceIdentity === receipt.sourceIdentity &&
    buildInstagramSourceOccurrenceFingerprint(source) === receipt.sourceFingerprint,
    "source changed or work is in flight");
  const cutoff = getEventExpiryCutoff().isoDate;
  const events = await Promise.all(receipt.satisfiedOccurrences.map(x => ctx.db.get(x.eventId)));
  const bindings = expected.map((row, index) => {
    const occurrence = siblings.find(x => x.sourceOccurrenceKey === row.key);
    const link = links.find(x => x.sourceOccurrenceKey === row.key);
    const eventId = receipt.satisfiedOccurrences.find(x => x.key === row.key)?.eventId;
    const event = events.find(x => x?._id === eventId);
    ensure(occurrence && link && event && occurrence.state === "satisfied" &&
      occurrence.sourceDocumentId === source._id && occurrence.sourceRevision === (source.sourceRevision ?? 1) &&
      occurrence.sourceFingerprint === receipt.sourceFingerprint && link.sourceFingerprint === receipt.sourceFingerprint &&
      link.sourceOccurrenceId === occurrence._id && occurrence.canonicalEventId === event._id && link.eventId === event._id &&
      occurrence.occurrenceDateKey === row.date && row.date === event.date && /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
      row.date < cutoff && event.reviewedBy === undefined && event.reviewedAt === undefined &&
      !event.reviewedDuplicateOf && (event.status === "approved" || event.status === "pending") &&
      !isCrossPostCampaignLineageEvent(event), "unverified, reviewed, active or aggregate binding");
    ensure(row.factsJson && occurrence.factsJson === row.factsJson && occurrence.canonicalEventJson &&
      (index === trace?.removedIndex ? row.canonicalEventJson === undefined :
        row.canonicalEventJson === occurrence.canonicalEventJson), "canonical evidence differs");
    const complete = { ...row, canonicalEventJson: occurrence.canonicalEventJson };
    ensure(sourceOccurrenceBindingWithinBounds(complete), "invalid occurrence payload");
    return complete;
  });
  const original = { ...receipt, updatedAt: trace?.originalUpdatedAt ?? receipt.updatedAt, expectedOccurrences: bindings };
  const beforeBytes = bytes(original);
  const excess = beforeBytes - MAX_SOURCE_OCCURRENCE_SERIALIZED_PAYLOAD_LENGTH;
  ensure(excess > 0, "receipt is already within bounds");
  const candidates = bindings.map((binding, index) => {
    const fields: BoundedExpectedOccurrence = { ...binding };
    delete fields.canonicalEventJson;
    return { index, fields, saving: bytes(binding) - bytes(fields) };
  })
    .filter(item => item.saving >= excess).sort((a, b) => a.saving - b.saving || a.index - b.index);
  const removed = candidates[0];
  ensure(removed, "a single redundant copy is insufficient");
  const compacted = {
    ...receipt,
    expectedOccurrences: bindings.map((row, i) => i === removed.index ? removed.fields : row),
  };
  assertExistingSourceOccurrenceReceiptWithinBounds(compacted);
  const originalDigest = digest(original);
  const evidenceDigest = digest({ siblings, links, source, events });
  if (trace) {
    ensure(trace.removedIndex === removed.index && trace.originalDigest === originalDigest &&
      trace.evidenceDigest === evidenceDigest && trace.compactedDigest === digest(receipt) &&
      exactJsonValue(receipt, compacted), "compacted receipt or related evidence changed");
  }
  const summary = {
    beforeBytes, afterBytes: bytes(compacted), children: bindings.length, removedIndex: removed.index,
    sourceRevision: source.sourceRevision ?? 1, originalDigest, evidenceDigest,
    receiptUpdatedAt: receipt.updatedAt, approved: events.filter(x => x?.status === "approved").length,
    publishable: events.filter(x => x?.publicationState === "publishable").length,
  };
  return { summary, original, compacted };
}

async function prepare(ctx: Ctx) {
  const { state, epoch, review, details } = await auditContext(ctx);
  const example = details.mismatchExamples[0];
  ensure(!review && state.phase === "retention_reference_blocked" && state.isDone && state.completedAt !== undefined &&
    state.topologyEpoch === epoch.currentEpoch && epoch.currentEpoch === epoch.verifiedEpoch &&
    state.mismatchCount === 1 && (state.errorCount ?? 0) === 0 && state.unchangedCount === state.scannedCount - 1 &&
    details.mismatchExamples.length === 1 && example?.reason === "receipt_shape_or_bounds",
    "expected exactly one current blocked receipt");
  const id = ctx.db.normalizeId("instagramSourceOccurrenceReceipts", example.receiptId);
  const receipt = id && await ctx.db.get(id);
  ensure(receipt, "receipt missing");
  const plan = await inspect(ctx, receipt);
  const summary = { ...plan.summary, epoch: epoch.currentEpoch, generation: details.auditGeneration };
  return { ...plan, report: { ...summary, digest: digest({ summary, state, epoch }) } };
}

async function writeReceipt(ctx: MutationCtx, row: Receipt) {
  await ctx.db.patch(row._id, { updatedAt: row.updatedAt, expectedOccurrences: row.expectedOccurrences });
  const stored = await ctx.db.get(row._id);
  ensure(exactJsonValue(stored, row), "stored receipt differs from the reviewed image");
  return markSourceOccurrenceTopologyMutation(ctx, { verified: true });
}

export const preview = internalQuery({
  args: {},
  returns: v.object(reportFields),
  handler: async (ctx) => (await prepare(ctx)).report,
});

export const apply = internalMutation({
  args: { expectedDigest: v.string() },
  returns: v.object({ held: v.boolean(), epoch: v.number(), bytes: v.number(), compactedDigest: v.string() }),
  handler: async (ctx, { expectedDigest }) => {
    const { report, compacted, original } = await prepare(ctx);
    ensure(expectedDigest === report.digest, "stale preview");
    const now = Date.now();
    const next = { ...compacted, updatedAt: Math.max(now, original.updatedAt + 1) };
    assertExistingSourceOccurrenceReceiptWithinBounds(next);
    const epoch = await writeReceipt(ctx, next);
    const trace: Trace = {
      receiptId: original._id, originalUpdatedAt: original.updatedAt, originalDigest: report.originalDigest,
      compactedDigest: digest(next), removedIndex: report.removedIndex, evidenceDigest: report.evidenceDigest,
      initialGeneration: report.generation, previewDigest: report.digest,
    };
    await ctx.db.insert("eventDomainMigrationState", {
      key: RECEIPT_COMPACTION_KEY, phase: "compaction_held", isDone: false,
      scannedCount: 1, updatedCount: 1, mismatchCount: 0, errorCount: 0,
      topologyEpoch: epoch.currentEpoch, auditDetailsJson: JSON.stringify(trace), createdAt: now, updatedAt: now,
    });
    return { held: true, epoch: epoch.currentEpoch, bytes: bytes(next), compactedDigest: trace.compactedDigest };
  },
});

async function inspectHeld(ctx: Ctx) {
  const { state, epoch, review, details } = await auditContext(ctx);
  ensure(review?.phase === "compaction_held" && review.isDone === false && review.auditDetailsJson &&
    review.errorCount === 0 && review.mismatchCount === 0 && review.completedAt === undefined &&
    review.topologyEpoch !== undefined && review.topologyEpoch <= epoch.currentEpoch, "no pending compaction review");
  const trace = JSON.parse(review.auditDetailsJson) as Trace;
  const receipt = await ctx.db.get(trace.receiptId);
  ensure(receipt, "receipt missing");
  const { original, summary } = await inspect(ctx, receipt, trace);
  const clean = retentionReceiptAuditComplete(state, epoch.currentEpoch) &&
    details.auditGeneration > trace.initialGeneration && details.mismatchExamples.length === 0;
  let references = 0;
  if (clean) {
    for (const { eventId } of receipt.satisfiedOccurrences) {
      const matches = await ctx.db.query("eventRetentionReceiptReferences").withIndex("by_receiptId_eventId",
        q => q.eq("receiptId", receipt._id).eq("eventId", eventId)).take(2);
      if (matches.length === 1 && matches[0]!.auditGeneration === details.auditGeneration) references++;
    }
  }
  const report = {
    ...summary, held: true, generation: details.auditGeneration, epoch: epoch.currentEpoch,
    references, canRelease: clean && references === summary.children && epoch.currentEpoch === epoch.verifiedEpoch,
    digest: digest({ review, state, epoch, summary, references }),
  };
  return { report, original, review };
}

export const verify = internalQuery({
  args: {},
  returns: v.object({ ...reportFields, held: v.boolean(), references: v.number(), canRelease: v.boolean() }),
  handler: async (ctx) => (await inspectHeld(ctx)).report,
});

async function finish(ctx: MutationCtx, review: Review, phase: "compaction_rolled_back" | "compaction_released") {
  const now = Date.now();
  await ctx.db.patch(review._id, { phase, isDone: true, updatedAt: now, completedAt: now });
  return { phase, held: phase !== "compaction_released" };
}

export const rollback = internalMutation({
  args: { expectedDigest: v.string() },
  returns: v.object({ phase: v.string(), held: v.boolean() }),
  handler: async (ctx, { expectedDigest }) => {
    const { report, original, review } = await inspectHeld(ctx);
    ensure(expectedDigest === report.digest && review.topologyEpoch === report.epoch, "stale rollback proof");
    await writeReceipt(ctx, original);
    return finish(ctx, review, "compaction_rolled_back");
  },
});

export const release = internalMutation({
  args: { expectedDigest: v.string(), confirmResumeExpiry: v.literal(true) },
  returns: v.object({ phase: v.string(), held: v.boolean() }),
  handler: async (ctx, { expectedDigest, confirmResumeExpiry }) => {
    const { report, review } = await inspectHeld(ctx);
    ensure(confirmResumeExpiry === true && expectedDigest === report.digest && report.canRelease,
      "expiry requires deliberate release against the current complete audit");
    return finish(ctx, review, "compaction_released");
  },
});
