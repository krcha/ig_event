import assert from "node:assert/strict";
import {
  RECEIPT_COMPACTION_KEY,
  RETENTION_RECEIPT_COVERAGE_KEY,
  advanceRetentionReceiptCoverage,
  assertCompleteRetentionReceiptCoverage,
  auditRetentionReceiptCoverageBatch,
  loadCompleteRetentionReceiptReferences,
} from "../convex/internal/retentionReceiptCoverage.ts";

const receipt = (id, eventIds = ["event-1"]) => ({
  _id: id, _creationTime: 1, sourceIdentity: `source-${id}`, sourceFingerprint: `fingerprint-${id}`,
  expectedKeys: eventIds.map((_, index) => `child-${index}`),
  expectedOccurrences: eventIds.map((_, index) => ({
    key: `child-${index}`, date: "2026-09-01", time: "20:00", venue: "Venue", title: "Event", artists: [],
  })),
  satisfiedKeys: eventIds.map((_, index) => `child-${index}`),
  satisfiedOccurrences: eventIds.map((eventId, index) => ({ key: `child-${index}`, eventId })),
  deferredChildKeys: [], deferredChildCount: 0, createdAt: 1, updatedAt: 1,
});

function database(initial = {}) {
  let sequence = 1000;
  const tables = new Map(Object.entries({
    events: [{ _id: "event-1", _creationTime: 1 }],
    instagramSourceOccurrenceReceipts: [receipt("receipt-1")],
    sourceOccurrenceTopologyEpoch: [{
      _id: "epoch", key: "source-occurrence-topology-v1", currentEpoch: 10,
      verifiedEpoch: 4, lastUnverifiedEpoch: 10, createdAt: 1, updatedAt: 1,
    }],
    eventDomainMigrationState: [], eventRetentionReceiptReferences: [], ...initial,
  }).map(([name, rows]) => [name, structuredClone(rows)]));
  const writes = [];
  const pages = [];
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const get = (id) => [...tables.values()].flat().find((row) => row._id === id) ?? null;
  const db = {
    async get(id) { return structuredClone(get(id)); },
    query(name) {
      const filters = [];
      const ordered = () => table(name).filter((row) => filters.every(([key, value]) => row[key] === value))
        .sort((a, b) => a._id.localeCompare(b._id));
      const query = {
        withIndex(_index, build) {
          const q = { eq(key, value) { filters.push([key, value]); return q; } };
          build(q); return query;
        },
        order(direction) { assert.equal(direction, "asc"); return query; },
        async take(count) { return structuredClone(ordered().slice(0, count)); },
        async paginate(options) {
          const { cursor, numItems, maximumBytesRead } = options;
          pages.push({ name, ...options });
          const rows = ordered().filter((row) => !cursor || row._id.localeCompare(cursor) > 0);
          const page = rows.slice(0, numItems);
          let split = false;
          if (maximumBytesRead !== undefined) {
            let bytes = 0;
            const boundary = page.findIndex(row => (bytes += Buffer.byteLength(JSON.stringify(row))) > maximumBytesRead);
            if (boundary >= 0) {
              page.splice(boundary);
              split = true;
            }
          }
          return { page: structuredClone(page), continueCursor: page.at(-1)?._id ?? cursor ?? "", isDone: rows.length <= page.length,
            ...(split ? { pageStatus: "SplitRecommended", splitCursor: page[1]?._id } : {}) };
        },
      };
      return query;
    },
    async insert(name, value) {
      const id = `${name}-${++sequence}`;
      table(name).push({ _id: id, _creationTime: sequence, ...structuredClone(value) });
      writes.push({ table: name, operation: "insert", id }); return id;
    },
    async patch(id, value) {
      const row = get(id); assert.ok(row, `missing patch ${id}`);
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined) delete row[key]; else row[key] = structuredClone(item);
      }
      writes.push({ operation: "patch", id });
    },
    async delete(id) {
      for (const rows of tables.values()) {
        const index = rows.findIndex((row) => row._id === id);
        if (index >= 0) { rows.splice(index, 1); writes.push({ operation: "delete", id }); return; }
      }
      throw new Error(`missing delete ${id}`);
    },
  };
  return { db, table, writes, pages };
}

const audit = (ctx, args = {}) => auditRetentionReceiptCoverageBatch._handler(ctx, args);
async function finish(ctx) {
  for (let count = 0; count < 100; count += 1) {
    const result = await audit(ctx);
    if (result.isDone) return result;
  }
  throw new Error("Audit did not finish within deterministic bound");
}

assert.equal(auditRetentionReceiptCoverageBatch.isInternal, true);
assert.equal(auditRetentionReceiptCoverageBatch.isMutation, true);
assert.equal(JSON.parse(auditRetentionReceiptCoverageBatch.exportReturns()).type, "object");

{
  const rows = Array.from({ length: 87 }, (_, i) => receipt("scheduled-" + i));
  const ctx = database({ instagramSourceOccurrenceReceipts: rows });
  const first = await audit(ctx, { scheduledAudit: true });
  assert.equal(first.scannedCount, 80);
  assert.equal(first.ready, false);
  assert.equal(ctx.pages[0].maximumBytesRead, 500_000);
  assert.equal(ctx.table("eventRetentionReceiptReferences").length, 80);
  const rest = await audit(ctx, { scheduledAudit: true });
  assert.equal(rest.scannedCount, 87);
  assert.equal(rest.ready, false);
  const done = await audit(ctx, { scheduledAudit: true });
  assert.equal(done.ready, true);
  assert.equal(done.indexedReferenceCount, 87);
  const ordinary = database({ instagramSourceOccurrenceReceipts: rows });
  const baseline = await finish(ordinary);
  for (const key of ["scannedCount", "indexedReferenceCount", "mismatchCount", "missingEventReferenceCount", "ready"]) {
    assert.equal(done[key], baseline[key]);
  }
  const dense = database({ instagramSourceOccurrenceReceipts: rows.map(row => receipt(row._id, ["event-1", "missing"])) });
  await assert.rejects(audit(dense, { scheduledAudit: true }), error => error.data === "retention_page_too_dense");
  assert.equal(dense.writes.length, 0);
  assert.equal((await audit(dense)).scannedCount, 4);
  const held = database({ instagramSourceOccurrenceReceipts: rows, eventDomainMigrationState: [
    { _id: "hold", key: RECEIPT_COMPACTION_KEY, phase: "compaction_held", isDone: false },
  ] });
  assert.equal((await audit(held, { scheduledAudit: true })).scannedCount, 4);
}

{
  const ctx = database({ instagramSourceOccurrenceReceipts: [
    receipt("r-1", ["event-1", "event-1", "missing-event"]),
    ...Array.from({ length: 8 }, (_, index) => receipt(`r-${index + 2}`)),
  ] });
  const beforeReceipts = structuredClone(ctx.table("instagramSourceOccurrenceReceipts"));
  const originalEpoch = structuredClone(ctx.table("sourceOccurrenceTopologyEpoch"));
  await assert.rejects(assertCompleteRetentionReceiptCoverage(ctx), /waiting/);
  const first = await audit(ctx, { limit: 500 });
  assert.equal(first.scannedCount, 4, "native receipt work has a hard cap");
  assert.equal(first.ready, false);
  assert.equal(first.missingEventReferenceCount, 1);
  const second = await audit(ctx);
  assert.equal(second.scannedCount, 8, "new invocation resumes durable cursor");
  const receiptEnd = await audit(ctx);
  assert.equal(receiptEnd.phase, "retention_reference_sweep");
  assert.equal(receiptEnd.ready, false, "full receipt scan alone does not certify old index rows");
  const completed = await audit(ctx);
  assert.equal(completed.ready, true);
  assert.equal(completed.scannedCount, 9);
  assert.equal(completed.indexedReferenceCount, 9, "one reverse row per event/receipt, not child");
  const proof = await assertCompleteRetentionReceiptCoverage(ctx);
  const references = await loadCompleteRetentionReceiptReferences(ctx, "event-1", proof);
  assert.equal(references.receipts.length, 9);
  assert.equal(references.referenceRows.length, 9);
  assert.deepEqual(ctx.table("instagramSourceOccurrenceReceipts"), beforeReceipts);
  assert.deepEqual(ctx.table("sourceOccurrenceTopologyEpoch"), originalEpoch, "never launder semantic verification");
  assert.equal(ctx.table("eventDomainMigrationState")[0].key, RETENTION_RECEIPT_COVERAGE_KEY);
  const writes = ctx.writes.length;
  assert.equal((await audit(ctx)).ready, true);
  assert.equal(ctx.writes.length, writes, "ready exact-epoch coverage is a read-only fast path");

  ctx.table("sourceOccurrenceTopologyEpoch")[0].currentEpoch = 11;
  await advanceRetentionReceiptCoverage(ctx, proof);
  const advanced = await assertCompleteRetentionReceiptCoverage(ctx);
  assert.equal(advanced.topologyEpoch, 11);
  assert.equal(advanced.auditGeneration, proof.auditGeneration);
  assert.equal(ctx.table("sourceOccurrenceTopologyEpoch")[0].verifiedEpoch, 4);
  await assert.rejects(loadCompleteRetentionReceiptReferences(ctx, "event-1", proof), /stale/);
  assert.equal((await loadCompleteRetentionReceiptReferences(ctx, "event-1", advanced)).receipts.length, 9);
}

{
  const ctx = database({ instagramSourceOccurrenceReceipts: [
    receipt("receipt-a"), receipt("receipt-b"), receipt("receipt-c"), receipt("receipt-d"), receipt("receipt-e"),
  ] });
  const first = await audit(ctx);
  const epoch = ctx.table("sourceOccurrenceTopologyEpoch")[0];
  epoch.currentEpoch += 1;
  ctx.table("instagramSourceOccurrenceReceipts").splice(0, 1);
  const restarted = await audit(ctx);
  assert.equal(restarted.restarted, true);
  assert.equal(restarted.scannedCount, 4, "old scan count must reset after topology writes");
  assert.ok(restarted.auditGeneration > first.auditGeneration, "generation is strictly monotonic even same millisecond");
  assert.equal((await finish(ctx)).ready, true);
  assert.equal(ctx.table("eventRetentionReceiptReferences").length, 4);
  assert.ok(ctx.table("eventRetentionReceiptReferences").every((row) => row.auditGeneration === restarted.auditGeneration));
}

for (const invalid of ["shape", "duplicate_identity"]) {
  const first = receipt("a");
  const second = receipt("b");
  if (invalid === "shape") first.satisfiedKeys = [];
  else second.sourceIdentity = first.sourceIdentity;
  const ctx = database({ instagramSourceOccurrenceReceipts: [
    first, second, ...Array.from({ length: 9 }, (_, i) => receipt(`later-${i}`)),
  ] });
  const result = await finish(ctx);
  assert.equal(result.ready, false);
  assert.equal(result.phase, "retention_reference_blocked");
  assert.equal(result.scannedCount, 11);
  assert.equal(result.mismatchCount, invalid === "shape" ? 1 : 2);
  assert.equal(result.indexedReferenceCount, 11 - result.mismatchCount);
  const details = JSON.parse(ctx.table("eventDomainMigrationState")[0].auditDetailsJson);
  assert.ok(details.mismatchExamples.length > 0);
  await assert.rejects(assertCompleteRetentionReceiptCoverage(ctx), /waiting/);
  const writes = ctx.writes.length;
  assert.deepEqual(await audit(ctx), result);
  assert.equal(ctx.writes.length, writes, "Blocked ticks preserve the first diagnosis and completion time.");
  first.satisfiedKeys = ["child-0"];
  second.sourceIdentity = "source-b";
  ctx.table("instagramSourceOccurrenceReceipts").splice(0, 2, first, second);
  ctx.table("sourceOccurrenceTopologyEpoch")[0].currentEpoch++;
  const restart = await audit(ctx);
  assert.equal(restart.restarted, true);
  assert.equal(restart.ready, false);
  assert.ok(restart.auditGeneration > result.auditGeneration);
  assert.equal((await finish(ctx)).ready, true);
}

{
  const ctx = database(); await finish(ctx);
  const proof = await assertCompleteRetentionReceiptCoverage(ctx);
  ctx.table("instagramSourceOccurrenceReceipts")[0].satisfiedOccurrences = [];
  ctx.table("instagramSourceOccurrenceReceipts")[0].satisfiedKeys = [];
  await assert.rejects(loadCompleteRetentionReceiptReferences(ctx, "event-1", proof), /stale/);
}

{
  const ctx = database({ instagramSourceOccurrenceReceipts: Array.from({ length: 65 }, (_, index) => receipt(`r-${index}`)) });
  await finish(ctx);
  const proof = await assertCompleteRetentionReceiptCoverage(ctx);
  await assert.rejects(loadCompleteRetentionReceiptReferences(ctx, "event-1", proof), /bounded/);
}

{
  const stale = Array.from({ length: 205 }, (_, index) => ({
    _id: `stale-${String(index).padStart(3, "0")}`, receiptId: "missing", eventId: "event-1",
    auditGeneration: 1, createdAt: 1, updatedAt: 1,
  }));
  const ctx = database({ eventRetentionReceiptReferences: stale });
  await audit(ctx);
  const sweep = await audit(ctx);
  assert.equal(sweep.ready, false);
  assert.ok(sweep.sweptReferenceCount <= 100);
  const result = await finish(ctx);
  assert.equal(result.ready, true);
  assert.equal(result.sweptReferenceCount, 205);
  assert.equal(ctx.table("eventRetentionReceiptReferences").length, 1);
}

async function startHeld(receipts = Array.from({ length: 12 }, (_, i) => receipt(`r-${i}`))) {
  const ctx = database({
    instagramSourceOccurrenceReceipts: receipts,
    events: [{ _id: "event-1" }, { _id: "event-2" }],
    eventDomainMigrationState: [{
      _id: "review", key: RECEIPT_COMPACTION_KEY, phase: "compaction_held", isDone: false,
      errorCount: 0, mismatchCount: 0, topologyEpoch: 10, auditDetailsJson: '{"initialGeneration":1}',
    }],
    eventRetentionReceiptReferences: [
      { _id: "stale", eventId: "event-1", receiptId: "gone", auditGeneration: 1 },
      { _id: "prior", eventId: "event-1", receiptId: receipts[4]._id, auditGeneration: 1 },
    ],
  });
  const epoch = ctx.table("sourceOccurrenceTopologyEpoch")[0];
  epoch.verifiedEpoch = epoch.currentEpoch;
  const { topologyEpoch, auditGeneration, scannedCount } = await audit(ctx, { limit: 64 });
  assert.equal(scannedCount, 4);
  assert.equal(ctx.pages[0].maximumBytesRead, undefined);
  const [review, state] = ctx.table("eventDomainMigrationState");
  return { ctx, epoch, review, state, heldCatchUp: { topologyEpoch, auditGeneration } };
}

const mapOf = ctx => ctx.table("eventRetentionReceiptReferences")
  .map(({ eventId, receiptId }) => [eventId, receiptId]).sort();

for (const invalid of [false, true]) {
  const rows = Array.from({ length: 147 }, (_, i) => receipt(`r-${String(i).padStart(3, "0")}`,
    i % 5 === 0 ? ["event-1", "event-1", "event-2", "missing", "missing"] : ["event-1"]));
  if (invalid) {
    rows[60].satisfiedKeys = [];
    rows[78].sourceIdentity = rows[126].sourceIdentity;
  }
  const baseline = await startHeld(rows);
  const expected = await finish(baseline.ctx);
  const { ctx, heldCatchUp, review } = await startHeld(rows);
  const before = structuredClone(review);
  const counts = [];
  let result;
  do {
    result = await audit(ctx, { heldCatchUp, limit: 999 });
    assert.equal(result.ready, false);
    counts.push(result.scannedCount);
    assert.equal(ctx.pages.at(-1).numItems, 64);
    assert.equal(ctx.pages.at(-1).maximumBytesRead, 1_000_000);
  } while (result.phase === "retention_reference_receipts" && counts.length < 5);
  assert.deepEqual(counts, [68, 132, 147]);
  assert.ok(ctx.writes.every(row => row.operation !== "delete"));
  await assert.rejects(audit(ctx, { heldCatchUp }), /held compaction/);
  const completed = await finish(ctx);
  assert.deepEqual(completed, { ...expected, auditGeneration: heldCatchUp.auditGeneration });
  assert.equal(completed.mismatchCount, invalid ? 3 : 0);
  assert.deepEqual(mapOf(ctx), mapOf(baseline.ctx));
  assert.deepEqual(review, before);
  assert.deepEqual(ctx.table("instagramSourceOccurrenceReceipts"), rows);
  await assert.rejects(assertCompleteRetentionReceiptCoverage(ctx), /waiting/);
}

for (const change of [
  t => t.ctx.table("eventDomainMigrationState").shift(),
  t => t.review.phase = "compaction_released",
  t => t.review.phase = "compaction_rolled_back",
  t => t.review.isDone = true,
  t => t.review.completedAt = 1,
  t => t.review.errorCount++,
  t => t.review.mismatchCount++,
  t => t.review.topologyEpoch++,
  t => t.review.auditDetailsJson = JSON.stringify({ initialGeneration: t.heldCatchUp.auditGeneration }),
  t => t.epoch.verifiedEpoch--,
  t => t.epoch.currentEpoch++,
  t => t.heldCatchUp.topologyEpoch--,
  t => t.heldCatchUp.auditGeneration--,
  t => t.state.topologyEpoch--,
  t => t.state.cursor = undefined,
  t => t.state.isDone = true,
  t => t.state.errorCount++,
  t => t.state.unchangedCount--,
]) {
  const test = await startHeld();
  change(test);
  const writes = test.ctx.writes.length;
  await assert.rejects(audit(test.ctx, { heldCatchUp: test.heldCatchUp }), /held compaction/);
  assert.equal(test.ctx.writes.length, writes);
  assert.equal(test.ctx.pages.length, 1);
}

{
  const { ctx, epoch, heldCatchUp } = await startHeld();
  epoch.currentEpoch = epoch.verifiedEpoch = 11;
  await assert.rejects(audit(ctx, { heldCatchUp }), /held compaction/);
  const { topologyEpoch, auditGeneration, restarted } = await audit(ctx);
  assert.ok(restarted && topologyEpoch === 11 && auditGeneration > heldCatchUp.auditGeneration);
  await assert.rejects(audit(ctx, { heldCatchUp }), /held compaction/);
  assert.equal((await audit(ctx, { heldCatchUp: { topologyEpoch, auditGeneration } })).scannedCount, 12);
}

{
  const rows = Array.from({ length: 13 }, (_, i) => receipt(`r-${String(i).padStart(2, "0")}`));
  for (const row of rows.slice(4)) row.expectedOccurrences[0].artists = Array(60).fill("x".repeat(3500));
  const { ctx, state, heldCatchUp } = await startHeld(rows);
  for (const count of [8, 12, 13]) {
    const cursor = state.cursor;
    const result = await audit(ctx, { heldCatchUp });
    assert.equal(result.scannedCount, count);
    assert.equal(result.indexedReferenceCount, count);
    assert.equal(ctx.pages.at(-1).cursor, cursor);
    assert.equal(state.cursor, count === 13 ? undefined : rows[count - 1]._id);
  }
  assert.equal(state.phase, "retention_reference_sweep");
  await finish(ctx);
  assert.deepEqual(mapOf(ctx), rows.map(row => ["event-1", row._id]));
}

for (const status of ["SplitRequired", "stalled", "fanout"]) {
  const rows = Array.from({ length: 10 }, (_, i) => receipt(`r-${i}`,
    status === "fanout" ? Array(64).fill("event-1") : ["event-1"]));
  const { ctx, state, heldCatchUp } = await startHeld(rows);
  const query = ctx.db.query;
  if (status !== "fanout") ctx.db.query = name => {
    const request = query(name);
    if (name === "instagramSourceOccurrenceReceipts") request.paginate = async ({ cursor }) => ({
      page: rows.slice(4, 6), isDone: status === "SplitRequired", pageStatus: status,
      continueCursor: status === "stalled" ? cursor : "r-9",
    });
    return request;
  };
  const before = structuredClone(state);
  const writes = ctx.writes.length;
  await assert.rejects(audit(ctx, { heldCatchUp }), /smaller limit/);
  assert.deepEqual(state, before);
  assert.equal(ctx.writes.length, writes);
  ctx.db.query = query;
  assert.equal((await audit(ctx, { heldCatchUp, limit: 1 })).scannedCount, 5);
  assert.equal((await finish(ctx)).indexedReferenceCount, 10);
}

console.log("Retention reverse-receipt coverage QA passed (bounded, epoch-fenced, no network or production writes).");
