import assert from "node:assert/strict";
import { durableControlsFor } from "../lib/pipeline/durable-ingestion-controller.ts";

process.env.CRON_SECRET = "qa-durable-controller-secret";

const {
  queueRun,
  buildQueueBatch,
  probeRun,
  dailyRunHealth,
  initializeRunProgress,
  executeNext,
  completeReceipt,
  releaseReceiptForRetry,
  markReceiptProviderAttemptStarted,
  recordApifyAcquisitionPhase,
  reserveDetailSupplement,
  reconcileDailyEvidence,
  markReceiptPostsPersisted,
  claimNextProcessingReceipt,
  releaseProcessingReceiptForRetry,
  completeProcessingReceipt,
  prepareReceiptSlotsBatch,
  linkPersistedReceiptPostForRecovery,
  abortInactiveRun,
  abortOnlyInactiveCatchUpRun,
  getCanaryDeploymentIdentity,
  getCanaryAccounting,
} = await import("../convex/durableIngestionRuns.ts");
const { createEvent } = await import("../convex/events.ts");
const { refreshAndAttach } = await import("../convex/mediaAssets.ts");
const { claimProcessing: claimSavedPost, recordProcessingResult, upsertManyByHandle, getByHandleAndPostRef } = await import("../convex/scrapedPosts.ts");
const { persistScrapedPostsForHandle } = await import("../lib/pipeline/ingestion/source-documents.ts");

class MemoryDb {
  #tables = new Map();
  #sequence = 0;
  reads = [];

  table(name) {
    if (!this.#tables.has(name)) this.#tables.set(name, new Map());
    return this.#tables.get(name);
  }

  async insert(table, value) {
    const id = `${table}:${++this.#sequence}`;
    this.table(table).set(id, { _id: id, ...structuredClone(value) });
    return id;
  }

  async get(id) {
    for (const table of this.#tables.values()) {
      const row = table.get(id);
      if (row) return structuredClone(row);
    }
    return null;
  }

  async patch(id, value) {
    for (const table of this.#tables.values()) {
      const row = table.get(id);
      if (row) {
        table.set(id, { ...row, ...structuredClone(value) });
        return;
      }
    }
    throw new Error(`Unknown row ${id}`);
  }

  query(tableName) {
    const readTable = () => this.table(tableName);
    const reads = this.reads;
    const conditions = [];
    const equalities = {};
    let index;
    const query = {
      withIndex(name, callback) {
        index = name;
        const builder = {
          eq(field, value) {
            equalities[field] = value;
            conditions.push((row) => row[field] === value);
            return builder;
          },
          lte(field, value) {
            conditions.push((row) => row[field] !== undefined && row[field] <= value);
            return builder;
          },
          gte(field, value) {
            conditions.push((row) => row[field] !== undefined && row[field] >= value);
            return builder;
          },
        };
        callback(builder);
        return query;
      },
      order(direction) {
        query.direction = direction;
        return query;
      },
      rows() {
        const rows = [...readTable().values()].filter((row) => conditions.every((test) => test(row)));
        rows.sort((a, b) => String(a._id).localeCompare(String(b._id)) * (query.direction === "desc" ? -1 : 1));
        return rows.map((row) => structuredClone(row));
      },
      async take(limit) {
        reads.push({ table: tableName, index, equalities, limit });
        return query.rows().slice(0, limit);
      },
      async first() {
        reads.push({ table: tableName, index, equalities, limit: 1 });
        return query.rows()[0] ?? null;
      },
      async collect() {
        reads.push({ table: tableName, index, equalities, limit: Infinity });
        return query.rows();
      },
      async unique() {
        reads.push({ table: tableName, index, equalities, limit: 2 });
        const rows = query.rows();
        if (rows.length > 1) throw new Error(`Expected one ${tableName} row, received ${rows.length}.`);
        return rows[0] ?? null;
      },
    };
    return query;
  }

  rows(table) {
    return [...this.table(table).values()].map((row) => structuredClone(row));
  }
}

function ctx(db) {
  return { db, auth: { getUserIdentity: async () => null } };
}

{
  const deploymentIdentity = await getCanaryDeploymentIdentity._handler(ctx(new MemoryDb()), {
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.deepEqual(deploymentIdentity, {
    identity: "event-zeka-canary-protocol-v4-9be74ac5d7a04bd079c36d59b491cc8f",
    cleanupScope: "receipt_only",
    servesOutcomeDetail: true,
    analysisAttribution: "run_owner_and_source_revision",
  });
}

async function queue(db, mode, handles, { resumeDaily = false } = {}) {
  const runId = await queueRun._handler(ctx(db), {
    mode,
    sourceSnapshotKey: `snapshot:${mode}`,
    handles,
    resumeDaily,
    serviceSecret: process.env.CRON_SECRET,
  });
  for (let attempt = 0; attempt < 128; attempt += 1) {
    const result = await buildQueueBatch._handler(ctx(db), {
      runId,
      serviceSecret: process.env.CRON_SECRET,
    });
    if (result.complete) return runId;
  }
  throw new Error("Queue construction did not finish in bounded QA loop.");
}

async function createBuildingRun(db, mode, handles, { resumeDaily = false } = {}) {
  return queueRun._handler(ctx(db), {
    mode,
    sourceSnapshotKey: `snapshot:${mode}`,
    handles,
    resumeDaily,
    serviceSecret: process.env.CRON_SECRET,
  });
}

async function claim(db, runId, workerId) {
  const slot = Number(workerId.match(/(\d+)/)?.[1] ?? 0) % 6;
  return executeNext._handler(ctx(db), { runId, workerId, workerSlot: slot, serviceSecret: process.env.CRON_SECRET });
}

async function complete(db, runId, receiptId, workerId, outcome) {
  return completeReceipt._handler(ctx(db), {
    runId,
    receiptId,
    workerId,
    outcome,
    serviceSecret: process.env.CRON_SECRET,
  });
}

async function probe(db, runId) {
  return probeRun._handler(ctx(db), { runId, serviceSecret: process.env.CRON_SECRET });
}

function terminalReceiptReads(db) {
  return db.reads.filter(({ table, equalities }) =>
    table === "ingestionRunHandleReceipts" &&
    ["fetched", "no_post", "deferred", "failed"].includes(equalities.status),
  );
}

function assertBoundedCounterRead(db, message) {
  assert.deepEqual(terminalReceiptReads(db), [], message);
  const progressReads = db.reads.filter(({ table }) => table === "ingestionRunProgress");
  assert.ok(progressReads.length > 0, "The handler must read durable progress.");
  assert.ok(
    progressReads.every(({ index, equalities, limit }) => index && equalities.runId && limit <= 2),
    "The progress lookup must stay isolated to the selected run.",
  );
  assert.ok(
    db.reads.filter(({ table }) => table === "ingestionRunHandleReceipts").every(
      ({ index, equalities, limit }) => index && equalities.runId && limit <= 7,
    ),
    "A warm counter lookup must never scan beyond the bounded active-receipt probes.",
  );
}

async function claimProcessing(db, runId, workerId, workerSlot) {
  return claimNextProcessingReceipt._handler(ctx(db), {
    runId,
    workerId,
    ...(workerSlot === undefined ? {} : { workerSlot }),
    serviceSecret: process.env.CRON_SECRET,
  });
}

{
  let databaseReadCount = 0;
  const noQueueAccessDb = new Proxy(
    {},
    {
      get() {
        databaseReadCount += 1;
        throw new Error("non-primary processing worker touched shared queue state");
      },
    },
  );
  const nonPrimaryClaims = await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      claimProcessing(noQueueAccessDb, "qa-run-no-db", `ai-lane-${index + 1}`, index + 1),
    ),
  );
  assert.deepEqual(nonPrimaryClaims, [null, null, null, null, null]);
  assert.equal(databaseReadCount, 0);
}

async function startProviderAttempt(db, runId, receiptId, workerId) {
  return markReceiptProviderAttemptStarted._handler(ctx(db), {
    runId,
    receiptId,
    workerId,
    serviceSecret: process.env.CRON_SECRET,
  });
}

async function insertSavedPost(db, handle, overrides = {}) {
  const now = Date.now();
  return db.insert("scrapedPosts", {
    handle,
    postId: `${handle}-post`,
    imageUrls: [],
    instagramPostUrl: `https://www.instagram.com/p/${handle}-post/`,
    username: handle,
    sourceRevision: 1,
    processingStatus: "pending",
    processingAttempts: 0,
    blocksPaidFetch: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

async function markPersisted(db, runId, receiptId, workerId, scrapedPostId) {
  const post = await db.get(scrapedPostId);
  return markReceiptPostsPersisted._handler(ctx(db), {
    runId,
    receiptId,
    workerId,
    postCount: 1,
    scrapedPostId,
    scrapedPostSourceRevision: post.sourceRevision ?? 1,
    postId: post.postId,
    instagramPostUrl: post.instagramPostUrl,
    processingProtocolVersion: 1,
    serviceSecret: process.env.CRON_SECRET,
  });
}

async function linkPersistedPost(db, runId, receiptId, scrapedPostId) {
  return linkPersistedReceiptPostForRecovery._handler(ctx(db), {
    runId,
    receiptId,
    scrapedPostId,
    serviceSecret: process.env.CRON_SECRET,
  });
}

const handles = Array.from({ length: 632 }, (_, index) => `venue_${String(index).padStart(3, "0")}`);

{
  const originalNow = Date.now;
  try {
    const db = new MemoryDb();
    const start = Date.parse("2026-12-20T08:00:00Z");
    Date.now = () => start;
    const previous = await queue(db, "daily", ["prior"]);
    const first = await claim(db, previous, "worker");
    assert.equal(first.dailyWindowStart, "2026-12-19T08:00:00.000Z");
    await db.patch(previous, { status: "completed" });
    // Late timer, a fresh set of accounts and workers in different slots.
    Date.now = () => start + 25 * 3_600_000;
    const current = await queue(db, "daily", ["f", "g"]);
    assert.equal((await db.get(current)).dailyWindowStart, start);
    db.reads.length = 0;
    const early = await claim(db, current, "worker0");
    Date.now = () => start + 26 * 3_600_000;
    const late = await claim(db, current, "worker1");
    assert.notEqual(early.handle, late.handle);
    assert.equal(early.dailyWindowStart, new Date(start).toISOString());
    assert.equal(late.dailyWindowStart, early.dailyWindowStart);
    assert.deepEqual(early.controls, late.controls);
    assert.ok(!db.reads.some(row => row.table === "scrapedPosts" || row.index === "by_mode_createdAt"),
      "daily workers need no per-account history or previous-run lookups");
  } finally {
    Date.now = originalNow;
  }
}

{
  const db = new MemoryDb();
  const client = {
    mutation: (name, args) => {
      assert.equal(name, "scrapedPosts:upsertManyByHandle");
      return upsertManyByHandle._handler(ctx(db), args);
    },
    query: (name, args) => {
      assert.equal(name, "scrapedPosts:getByHandleAndPostRef");
      return getByHandleAndPostRef._handler(ctx(db), args);
    },
  };
  const shared = { postId: "4051959883953869586", instagramPostUrl: "https://www.instagram.com/p/Dg7dAvXNBMS/",
    imageUrls: [], collaborationAuthors: ["performer", "venue"] };
  const skipped = [];
  const save = (handle, posts) => persistScrapedPostsForHandle(client, handle,
    posts.map(post => ({ ...post, username: handle })), process.env.CRON_SECRET, undefined, id => skipped.push(id));
  const [first] = await save("venue", [shared]);
  const sibling = { postId: "other", instagramPostUrl: "https://www.instagram.com/p/other/", imageUrls: [] };
  const saved = await save("performer", [shared, sibling]);
  assert.deepEqual(saved.map(post => post.postId), ["other"]);
  assert.deepEqual(skipped, [shared.postId]);
  assert.deepEqual(await save("performer", [shared]), []);
  assert.equal(db.rows("scrapedPosts").length, 2);
  assert.equal((await db.get(first.scrapedPostId)).handle, "venue");
  await assert.rejects(save("performer", [{ ...shared, instagramPostUrl: sibling.instagramPostUrl }]), /identity/i);
  await assert.rejects(save("unrelated", [shared]), /identity/i);
}

{
  const db = new MemoryDb();
  const handle = "expired_fetch";
  const runId = await queue(db, "daily", [handle]);
  const workerId = "original-worker";
  const { receiptId } = await claim(db, runId, workerId);
  const serviceSecret = process.env.CRON_SECRET;
  const fence = { receiptId, runId, workerId };
  const original = await db.get(receiptId);
  const persist = (caption, fetchFence = fence) => persistScrapedPostsForHandle({
    mutation: async (name, args) => {
      assert.equal(name, "scrapedPosts:upsertManyByHandle");
      return upsertManyByHandle._handler(ctx(db), args);
    },
  }, handle, [{
    username: handle, postId: "published", instagramPostUrl: "https://www.instagram.com/reel/published/",
    caption, imageUrls: [], postType: "video",
  }], serviceSecret, fetchFence);
  await db.patch(receiptId, { leaseExpiresAt: Date.now() });
  await assert.rejects(startProviderAttempt(db, runId, receiptId, workerId), /lease mismatch/i);
  assert.equal((await db.get(receiptId)).providerAttemptCount, 0);
  await db.patch(receiptId, { leaseExpiresAt: original.leaseExpiresAt });
  await assert.rejects(persist("before payment"), /fetch.*fence/i);
  await startProviderAttempt(db, runId, receiptId, workerId);
  await assert.rejects(persist("wrong owner", { ...fence, workerId: "other" }), /fetch.*fence/i);
  for (const postCount of [-1, 0.5, NaN]) {
    await assert.rejects(markReceiptPostsPersisted._handler(ctx(db), {
      ...fence, postCount, serviceSecret,
    }), /nonnegative integer post count/i);
  }
  const [saved] = await persist("first");
  assert.deepEqual(await persist("first"), [saved]);
  assert.equal(saved.sourceRevision, 1);
  assert.equal(db.rows("scrapedPosts").length, 1);
  await db.patch(receiptId, { leaseExpiresAt: Date.now() });
  const expired = await db.get(receiptId);
  await assert.rejects(persist("stale response"), /fetch.*fence/i);
  await assert.rejects(markPersisted(db, runId, receiptId, workerId, saved.scrapedPostId), /fence mismatch|lease mismatch/i);
  await assert.rejects(complete(db, runId, receiptId, workerId, "no_post"), /lease mismatch/i);
  await assert.rejects(releaseReceiptForRetry._handler(ctx(db), {
    ...fence, reason: "stale", serviceSecret,
  }), /lease mismatch/i);
  assert.deepEqual(await db.get(receiptId), expired);
  assert.equal((await db.get(saved.scrapedPostId)).caption, "first");
  assert.equal(await claim(db, runId, "recovery"), null);
  assert.equal((await db.get(receiptId)).status, "deferred");
  assert.equal((await db.get(receiptId)).chargedMicros, 10_000);
  assert.equal((await db.get(original.chunkId)).terminalReceiptCount, 1);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["receipt_owner"]);
  const { handle, receiptId } = await claim(db, runId, "fetch");
  await startProviderAttempt(db, runId, receiptId, "fetch");
  const serviceSecret = process.env.CRON_SECRET;
  const canonical = "https://www.instagram.com/p/alias/";
  const original = "https://www.instagram.com/reel/alias/";
  const persist = (instagramPostUrl) => persistScrapedPostsForHandle({
    mutation: (_, args) => upsertManyByHandle._handler(ctx(db), args),
  }, handle, [{
    username: handle, postId: "alias", instagramPostUrl, caption: "Sample", imageUrls: [], postType: "video",
  }], serviceSecret, { runId, receiptId, workerId: "fetch" });
  const [saved] = await persist(original);
  assert.deepEqual(await persist(canonical), [saved]);
  assert.equal((await db.get(saved.scrapedPostId)).instagramPostUrl, original);
  const persistMarker = (instagramPostUrl) => markReceiptPostsPersisted._handler(ctx(db), {
    runId, receiptId, workerId: "fetch", processingProtocolVersion: 2, postCount: 1,
    savedPostLinks: [{ ...saved, instagramPostUrl }], serviceSecret,
  });
  await assert.rejects(persistMarker("https://www.instagram.com/p/other/"), /missing or changed/i);
  await persistMarker(canonical);
  const processing = await claimProcessing(db, runId, "primary");
  assert.equal(processing.scrapedPostId, saved.scrapedPostId);
  const identity = {
    handle, scrapedPostId: saved.scrapedPostId, postId: "alias", instagramPostUrl: original,
  };
  const claimRow = (owner, overrides = {}) => claimSavedPost._handler(ctx(db), {
    ...identity, owner, expectedSourceRevision: 1, leaseMs: 15 * 60_000,
    durableReceiptId: receiptId, serviceSecret, ...overrides,
  });
  await assert.rejects(claimRow("other"), /receipt fence/i);
  await assert.rejects(claimRow("primary", { durableReceiptId: "wrong" }), /receipt fence/i);
  assert.equal((await claimRow("primary")).claimed, true);
  const expiry = (await db.get(receiptId)).leaseExpiresAt;
  assert.equal((await db.get(saved.scrapedPostId)).processingLeaseExpiresAt, expiry);
  const realNow = Date.now;
  try {
    Date.now = () => expiry;
    const processingFence = { ...identity, owner: "primary", sourceRevision: 1 };
    await assert.rejects(createEvent._handler(ctx(db), {
      title: "Expired concert", date: "2026-12-25", venue: "Test", artists: [],
      eventType: "other", status: "pending", processingFence, serviceSecret,
    }), /processing fence is stale/i);
    assert.equal(db.rows("events").length, 0);
    await assert.rejects(recordProcessingResult._handler(ctx(db), {
      ...processingFence, status: "completed", outcome: "terminal_no_event", serviceSecret,
    }), /stale processing fence/i);
    await assert.rejects(claimRow("primary"), /receipt fence/i);
    assert.equal(await claimProcessing(db, runId, "recovery"), null);
    assert.equal((await claimProcessing(db, runId, "replacement")).scrapedPostId, saved.scrapedPostId);
    await assert.rejects(claimRow("primary"), /receipt fence/i);
    assert.equal((await claimRow("replacement")).claimed, true);
  } finally {
    Date.now = realNow;
  }
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["six_post_venue"]);
  assert.equal((await db.get(runId)).controls.resultsLimit, 6);
  const fetched = await claim(db, runId, "six-post-worker");
  await startProviderAttempt(db, runId, fetched.receiptId, "six-post-worker");
  const savedPostLinks = [];
  for (let index = 0; index < 6; index += 1) {
    const postId = `six-post-${index}`;
    const instagramPostUrl = `https://www.instagram.com/p/${postId}/`;
    const scrapedPostId = await insertSavedPost(db, fetched.handle, {
      postId,
      instagramPostUrl,
    });
    savedPostLinks.push({ scrapedPostId, sourceRevision: 1, postId, instagramPostUrl });
  }
  await markReceiptPostsPersisted._handler(ctx(db), {
    runId,
    receiptId: fetched.receiptId,
    workerId: "six-post-worker",
    postCount: 6,
    savedPostLinks,
    processingProtocolVersion: 2,
    serviceSecret: process.env.CRON_SECRET,
  });
  const persisted = await db.get(fetched.receiptId);
  assert.equal(persisted.persistedPostCount, 6);
  assert.equal(persisted.savedPostLinks.length, 6);
  assert.equal(persisted.status, "processing_pending");
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "canary", handles.slice(0, 16));
  assert.equal((await db.get(runId)).controls.resultsLimit, 4);
  const fetched = await claim(db, runId, "canary-window-worker");
  await startProviderAttempt(db, runId, fetched.receiptId, "canary-window-worker");
  await assert.rejects(
    markReceiptPostsPersisted._handler(ctx(db), {
      runId,
      receiptId: fetched.receiptId,
      workerId: "canary-window-worker",
      postCount: 5,
      processingProtocolVersion: 2,
      savedPostLinks: [],
      serviceSecret: process.env.CRON_SECRET,
    }),
    /exceeded its bounded provider post window/i,
  );
}

{
  const db = new MemoryDb();
  const fullHandles = Array.from({ length: 1000 }, (_, index) => `full_${String(index).padStart(3, "0")}`);
  const runId = await createBuildingRun(db, "catch_up", fullHandles);
  assert.equal((await db.get(runId)).status, "building");
  assert.equal(await claim(db, runId, "must-not-fetch"), null, "building run must not expose provider work");
  const first = await buildQueueBatch._handler(ctx(db), { runId, serviceSecret: process.env.CRON_SECRET });
  assert.equal(first.builtCount, 32, "construction must be bounded");
  assert.equal(db.rows("ingestionRunHandleReceipts").length, 32);
  assert.equal(await createBuildingRun(db, "catch_up", fullHandles), runId);
  let built = first;
  while (!built.complete) {
    built = await buildQueueBatch._handler(ctx(db), { runId, serviceSecret: process.env.CRON_SECRET });
  }
  assert.equal(built.builtCount, 1000);
  assert.equal(db.rows("ingestionRunHandleReceipts").length, 1000, "exact snapshot receipt coverage is required before execution");
  assert.equal((await db.get(runId)).status, "queued");
}

for (const mode of ["daily", "catch_up"]) {
  const db = new MemoryDb();
  const handles = Array.from({ length: 1000 }, (_, index) => `budget_${index}`);
  const runId = await createBuildingRun(db, mode, handles);
  assert.deepEqual((await db.get(runId)).controls, durableControlsFor(mode));
  assert.equal((await db.get(runId)).controls.budgetMicros, 10_000_000);
  const rejectedDb = new MemoryDb();
  await assert.rejects(
    () => createBuildingRun(rejectedDb, mode, [...handles, "budget_overflow"]),
    /frozen budget/,
  );
  assert.equal(rejectedDb.rows("ingestionRuns").length, 0);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "canary", handles.slice(0, 16));
  const run = await db.get(runId);
  assert.equal(run.selectedHandleCount, 16);
  assert.equal(run.controls.budgetMicros, 160_000);
  assert.equal(run.controls.daysBack, 1);
  assert.equal(db.rows("ingestionRunHandleReceipts").length, 16);
  await assert.rejects(() => queue(db, "canary", handles.slice(0, 17)), /already active|exactly 16/i);

  const claims = [];
  for (let index = 0; index < 6; index += 1) claims.push(await claim(db, runId, `worker-${index}`));
  assert.equal(claims.filter(Boolean).length, 6, "six fixed lanes must be claimable concurrently");
  assert.equal(new Set(claims.filter(Boolean).map((claim) => claim.receiptId)).size, 6, "concurrent lanes must never double-claim a receipt");
  assert.equal(await claim(db, runId, "worker-overflow"), null, "ninth worker must not exceed the semaphore");

  const expired = db.rows("ingestionRunHandleReceipts").find((row) => row.status === "running");
  await db.patch(expired._id, { leaseExpiresAt: Date.now() - 1 });
  assert.equal(await claim(db, runId, `worker-${expired.executionSlot}`), null);
  assert.equal((await db.get(expired._id)).status, "queued");
  assert.ok(await claim(db, runId, `worker-${expired.executionSlot}`));

}

{
  const db = new MemoryDb();
  const runId = await queue(db, "canary", handles.slice(0, 16));
  const receipts = db.rows("ingestionRunHandleReceipts");
  const savedPostIds = new Map();
  for (const receipt of receipts) await db.patch(receipt._id, { executionSlot: undefined });
  await db.patch(runId, { dispatchReadyAt: undefined });
  for (const receipt of receipts.slice(0, 5)) {
    savedPostIds.set(receipt._id, await insertSavedPost(db, receipt.handle));
    await db.patch(receipt._id, {
      providerAttemptCount: 1,
      chargedMicros: 10_000,
      providerResultStatus: "persisted",
      persistedPostCount: 1,
      updatedAt: Date.now() + 1,
    });
  }
  let prepared;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    prepared = await prepareReceiptSlotsBatch._handler(ctx(db), { runId, serviceSecret: process.env.CRON_SECRET });
    if (prepared.complete) break;
  }
  assert.equal(prepared.complete, true, "legacy receipt lanes must finish in bounded batches");
  assert.equal((await db.get(runId)).dispatchReadyAt !== undefined, true);
  const migrated = db.rows("ingestionRunHandleReceipts");
  assert.equal(migrated.filter((receipt) => receipt.executionSlot === undefined).length, 0);
  assert.equal(migrated.filter((receipt) => receipt.providerAttemptCount === 1).length, 5, "paid attempts must survive lane migration");
  const claims = await Promise.all(Array.from({ length: 6 }, (_, slot) => claim(db, runId, `lane-${slot}`)));
  assert.equal(
    claims.filter(Boolean).every((claimResult) => claimResult.providerAttemptCount === 0),
    true,
    "a paid persisted legacy receipt must never re-enter a fetch lane",
  );
  assert.equal(
    db.rows("ingestionRunHandleReceipts").filter((receipt) => receipt.status === "processing_pending").length,
    5,
    "fetch lanes must migrate all already-paid live receipts to the AI queue",
  );
  const processing = await claimProcessing(db, runId, "legacy-ai-consumer");
  assert.equal(processing, null, "an unlinked legacy receipt must never guess a post from timestamps");
  const recoveredReceipt = db
    .rows("ingestionRunHandleReceipts")
    .find((candidate) => candidate.providerAttemptCount === 1);
  await linkPersistedPost(
    db,
    runId,
    recoveredReceipt._id,
    savedPostIds.get(recoveredReceipt._id),
  );
  const exactProcessing = await claimProcessing(db, runId, "legacy-ai-consumer");
  assert.ok(exactProcessing, "authenticated exact-ID recovery must make legacy work claimable");
  assert.equal(exactProcessing.scrapedPostId, savedPostIds.get(recoveredReceipt._id));
  assert.equal(exactProcessing.providerAttemptCount, 1, "AI recovery must retain the original paid attempt");
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "canary", handles.slice(0, 16));
  for (const queued of db.rows("ingestionRunHandleReceipts").slice(1)) {
    await db.patch(queued._id, { retryNotBeforeAt: Date.now() + 60_000 });
  }
  const legacyQueued = db.rows("ingestionRunHandleReceipts")[0];
  const wrongCandidate = await insertSavedPost(db, legacyQueued.handle, {
    postId: "legacy-wrong-post",
    instagramPostUrl: "https://www.instagram.com/p/legacy-wrong-post/",
  });
  const exactCandidate = await insertSavedPost(db, legacyQueued.handle, {
    postId: "legacy-exact-post",
    instagramPostUrl: "https://www.instagram.com/p/legacy-exact-post/",
  });
  await db.patch(legacyQueued._id, {
    retryNotBeforeAt: undefined,
    providerAttemptCount: 1,
    providerResultStatus: "persisted",
    persistedPostCount: 1,
    chargedMicros: 10_000,
    updatedAt: Date.now() + 1,
  });
  const resumed = await claim(db, runId, "legacy-recovery");
  assert.equal(resumed, null, "the fetch selector must divert a persisted receipt to processing");
  assert.equal(
    await claimProcessing(db, runId, "legacy-processing-before-link"),
    null,
    "multiple same-handle posts must not be resolved by recency",
  );
  assert.equal((await db.get(legacyQueued._id)).scrapedPostId, undefined);
  await linkPersistedPost(db, runId, legacyQueued._id, exactCandidate);
  const processing = await claimProcessing(db, runId, "legacy-processing");
  assert.equal(processing.receiptId, legacyQueued._id);
  assert.equal(processing.scrapedPostId, exactCandidate, "only the operator-attested exact ID may be claimed");
  assert.notEqual(processing.scrapedPostId, wrongCandidate);
  assert.equal(processing.providerAttemptCount, 1, "resumed work must retain its original paid attempt");
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "canary", handles.slice(0, 16));
  for (const queued of db.rows("ingestionRunHandleReceipts").slice(1)) {
    await db.patch(queued._id, { retryNotBeforeAt: Date.now() + 60_000 });
  }
  const first = await claim(db, runId, "crash-boundary-worker");
  assert.ok(first);
  await db.patch(first.receiptId, { providerAttemptCount: 1, chargedMicros: 10_000 });
  await releaseReceiptForRetry._handler(ctx(db), {
    runId,
    receiptId: first.receiptId,
    workerId: "crash-boundary-worker",
    reason: "worker_restart",
    serviceSecret: process.env.CRON_SECRET,
  });
  const resumed = await claim(db, runId, "crash-boundary-recovery");
  assert.equal(resumed, null);
  const uncertain = await db.get(first.receiptId);
  assert.equal(uncertain.status, "deferred");
  assert.equal(uncertain.outcomeDetail, "provider_attempt_persistence_unconfirmed");
  assert.equal(uncertain.providerAttemptCount, 1);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["persistence_marker_crash"]);
  const fetched = await claim(db, runId, "marker-crash-fetch");
  await startProviderAttempt(db, runId, fetched.receiptId, "marker-crash-fetch");
  const exactSavedPostId = await insertSavedPost(db, fetched.handle);
  await complete(db, runId, fetched.receiptId, "marker-crash-fetch", "deferred");
  await db.patch(fetched.receiptId, {
    outcomeDetail: "provider_attempt_persistence_unconfirmed",
    updatedAt: Date.now() + 1,
  });
  assert.equal(await claimProcessing(db, runId, "unattested-consumer"), null);
  const attested = await linkPersistedPost(db, runId, fetched.receiptId, exactSavedPostId);
  assert.equal(attested.reopened, true);
  const recoveredState = await probe(db, runId);
  assert.equal(recoveredState.terminalReceiptCount, 0);
  assert.equal(recoveredState.complete, false);
  const duplicateAttestation = await linkPersistedPost(db, runId, fetched.receiptId, exactSavedPostId);
  assert.equal(duplicateAttestation.reopened, false);
  assert.equal((await probe(db, runId)).terminalReceiptCount, 0);
  const recovered = await claimProcessing(db, runId, "attested-consumer");
  assert.equal(recovered.scrapedPostId, exactSavedPostId);
  assert.equal(recovered.providerAttemptCount, 1);
  assert.equal(recovered.scrapedPostSourceRevision, 1);
}

for (const boundary of ["no_post", "unconfirmed"]) {
  const db = new MemoryDb();
  const runId = await queue(db, "daily", [`third_claim_${boundary}`]);
  const fetched = await claim(db, runId, `third-${boundary}-fetch`);
  await startProviderAttempt(db, runId, fetched.receiptId, `third-${boundary}-fetch`);
  if (boundary === "no_post") {
    await markReceiptPostsPersisted._handler(ctx(db), {
      runId,
      receiptId: fetched.receiptId,
      workerId: `third-${boundary}-fetch`,
      postCount: 0,
      serviceSecret: process.env.CRON_SECRET,
    });
  }
  await db.patch(fetched.receiptId, {
    attemptCount: 3,
    leaseExpiresAt: Date.now() - 1,
  });
  assert.equal(await claim(db, runId, `third-${boundary}-recovery`), null);
  const terminal = await db.get(fetched.receiptId);
  assert.equal(terminal.status, boundary === "no_post" ? "no_post" : "deferred");
  assert.equal((await db.get(terminal.chunkId)).status, "completed");
  assert.equal((await db.get(terminal.chunkId)).terminalReceiptCount, 1);
  assert.notEqual(terminal.status, "failed");
  assert.equal(terminal.providerAttemptCount, 1);
  const completed = await probe(db, runId);
  assert.equal(completed.terminalReceiptCount, 1);
  assert.equal(completed.failedReceiptCount, 0);
  assert.equal(completed.complete, true);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["legacy_deferred_ai"]);
  db.table("ingestionRunProgress").clear();
  const receipt = db.rows("ingestionRunHandleReceipts")[0];
  const savedPostId = await insertSavedPost(db, receipt.handle);
  await db.patch(receipt._id, {
    status: "deferred",
    providerAttemptCount: 1,
    providerResultStatus: "persisted",
    persistedPostCount: 1,
    chargedMicros: 10_000,
    outcomeDetail: "OpenAI provider execution lease is busy; retry this saved post later.",
    terminalAt: Date.now(),
    updatedAt: Date.now() + 1,
  });
  await db.patch(runId, {
    status: "completed",
    terminalReceiptCount: 1,
    finishedAt: Date.now(),
  });
  const recovered = await claimProcessing(db, runId, "legacy-deferred-consumer");
  assert.equal(recovered, null, "unlinked deferred work must not be reopened by timestamp inference");
  assert.equal((await db.get(receipt._id)).status, "deferred");
  await linkPersistedPost(db, runId, receipt._id, savedPostId);
  assert.equal((await probe(db, runId)).terminalReceiptCount, 0, "Legacy recovery removes the terminal receipt from the count.");
  const exactRecovered = await claimProcessing(db, runId, "legacy-deferred-consumer");
  assert.ok(exactRecovered, "the exact-ID recovery must reopen deferred saved-post work");
  assert.equal(exactRecovered.scrapedPostId, savedPostId);
  assert.equal(exactRecovered.providerAttemptCount, 1);
  assert.equal((await db.get(receipt._id)).status, "processing");
  assert.equal((await db.get(runId)).status, "queued");
}

{
  const db = new MemoryDb();
  const completedRunId = await queue(db, "daily", ["completed_recovery"]);
  const completedFetch = await claim(db, completedRunId, "completed-recovery-fetch");
  await startProviderAttempt(
    db,
    completedRunId,
    completedFetch.receiptId,
    "completed-recovery-fetch",
  );
  const completedPostId = await insertSavedPost(db, completedFetch.handle);
  await complete(
    db,
    completedRunId,
    completedFetch.receiptId,
    "completed-recovery-fetch",
    "deferred",
  );
  await db.patch(completedFetch.receiptId, {
    providerResultStatus: "persisted",
    persistedPostCount: 1,
    scrapedPostId: completedPostId,
    scrapedPostSourceRevision: 1,
    outcomeDetail: "OpenAI provider execution lease is busy; retry this saved post later.",
  });
  assert.equal((await db.get(completedRunId)).status, "completed");

  const activeRunId = await queue(db, "catch_up", ["active_recovery"]);
  assert.equal(
    await claimProcessing(db, completedRunId, "late-completed-runner"),
    null,
    "an old runner must not automatically resurrect a completed linked receipt",
  );
  assert.equal((await db.get(completedFetch.receiptId)).status, "deferred");
  assert.equal((await db.get(completedRunId)).status, "completed");
  const progressBeforeOverlap = db.rows("ingestionRunProgress");
  await assert.rejects(
    () => linkPersistedPost(
      db,
      completedRunId,
      completedFetch.receiptId,
      completedPostId,
    ),
    /another durable ingestion run is already active/i,
    "completed-run recovery must not bypass global paid-run admission",
  );
  assert.equal((await db.get(completedFetch.receiptId)).status, "deferred");
  assert.equal((await db.get(completedRunId)).status, "completed");
  assert.deepEqual(db.rows("ingestionRunProgress"), progressBeforeOverlap);
  assert.equal((await probe(db, completedRunId)).terminalReceiptCount, 1);

  const activeFetch = await claim(db, activeRunId, "active-recovery-fetch");
  await startProviderAttempt(db, activeRunId, activeFetch.receiptId, "active-recovery-fetch");
  const activePostId = await insertSavedPost(db, activeFetch.handle);
  await db.patch(activeFetch.receiptId, {
    status: "queued",
    leaseOwner: undefined,
    leaseExpiresAt: undefined,
    providerResultStatus: "persisted",
    persistedPostCount: 1,
    updatedAt: Date.now() + 1,
  });
  const queuedRecovery = await linkPersistedPost(
    db,
    activeRunId,
    activeFetch.receiptId,
    activePostId,
  );
  assert.equal(queuedRecovery.reopened, false);
  assert.equal((await db.get(activeFetch.receiptId)).status, "processing_pending");
  assert.equal((await db.get(activeFetch.receiptId)).providerAttemptCount, 1);
  assert.equal((await probe(db, activeRunId)).terminalReceiptCount, 0);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "canary", handles.slice(0, 16));
  const first = await claim(db, runId, "persisted-worker");
  assert.ok(first);
  assert.equal((await startProviderAttempt(db, runId, first.receiptId, "persisted-worker")).started, true);
  const scrapedPostId = await insertSavedPost(db, first.handle);
  const persistedPost = await db.get(scrapedPostId);
  await assert.rejects(
    () => markReceiptPostsPersisted._handler(ctx(db), {
      runId,
      receiptId: first.receiptId,
      workerId: "persisted-worker",
      postCount: 1,
      scrapedPostId,
      postId: persistedPost.postId,
      instagramPostUrl: persistedPost.instagramPostUrl,
      processingProtocolVersion: 1,
      serviceSecret: process.env.CRON_SECRET,
    }),
    /protocol 1 requires an exact saved-post ID and positive source revision/i,
    "the new lane protocol must attest the exact persisted source revision",
  );
  await markPersisted(db, runId, first.receiptId, "persisted-worker", scrapedPostId);
  const receipt = await db.get(first.receiptId);
  assert.equal(receipt.providerResultStatus, "persisted");
  assert.equal(receipt.scrapedPostId, scrapedPostId);
  assert.equal(receipt.status, "processing_pending", "persistence must stay nonterminal until AI finishes");
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["rolling_old_web"]);
  const fetched = await claim(db, runId, "old-web-worker");
  await startProviderAttempt(db, runId, fetched.receiptId, "old-web-worker");
  const scrapedPostId = await insertSavedPost(db, fetched.handle);
  const post = await db.get(scrapedPostId);
  const marker = await markReceiptPostsPersisted._handler(ctx(db), {
    runId,
    receiptId: fetched.receiptId,
    workerId: "old-web-worker",
    postCount: 1,
    postId: post.postId,
    instagramPostUrl: post.instagramPostUrl,
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(marker.processingPending, false);
  assert.equal((await db.get(fetched.receiptId)).status, "running");
  const confirmed = await db.get(fetched.receiptId);
  await assert.rejects(markReceiptPostsPersisted._handler(ctx(db), {
    runId, receiptId: fetched.receiptId, workerId: "old-web-worker",
    postCount: 0, serviceSecret: process.env.CRON_SECRET,
  }), /already recorded/i);
  await assert.rejects(complete(db, runId, fetched.receiptId, "old-web-worker", "no_post"), /provider result/i);
  assert.deepEqual(await db.get(fetched.receiptId), confirmed);
  await complete(db, runId, fetched.receiptId, "old-web-worker", "fetched");
  assert.equal((await db.get(confirmed.chunkId)).status, "completed");
  assert.equal((await db.get(fetched.receiptId)).status, "fetched");
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["durable_ai_venue"]);
  const first = await claim(db, runId, "fetch-worker");
  assert.ok(first);
  assert.equal((await startProviderAttempt(db, runId, first.receiptId, "fetch-worker")).started, true);
  const scrapedPostId = await insertSavedPost(db, first.handle);
  await markPersisted(db, runId, first.receiptId, "fetch-worker", scrapedPostId);

  const aiClaim = await claimProcessing(db, runId, "ai-worker-1");
  assert.ok(aiClaim);
  assert.equal(aiClaim.scrapedPostId, scrapedPostId, "the consumer must process the selected saved post only");
  assert.equal(await claimProcessing(db, runId, "duplicate-ai-worker"), null, "only one AI receipt may be active");
  await assert.rejects(
    () => completeProcessingReceipt._handler(ctx(db), {
      runId,
      receiptId: first.receiptId,
      workerId: "ai-worker-1",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /before its selected saved post is terminal/i,
    "a receipt must not terminalize merely because its AI worker was claimed",
  );

  await db.patch(scrapedPostId, {
    processingStatus: "processing",
    processingLeaseOwner: "ai-worker-1",
    processingLeaseExpiresAt: Date.now() + 5 * 60_000,
    updatedAt: Date.now(),
  });
  const liveReceiptBeforeForeignRelease = await db.get(first.receiptId);
  const livePostBeforeForeignRelease = await db.get(scrapedPostId);
  await assert.rejects(
    () => releaseProcessingReceiptForRetry._handler(ctx(db), {
      runId,
      receiptId: first.receiptId,
      workerId: "foreign-ai-worker",
      reason: "foreign worker must not release a live processing owner",
      retryAfterMs: 6 * 60 * 60_000,
      serviceSecret: process.env.CRON_SECRET,
    }),
    /lease mismatch/i,
    "a foreign worker must not release another live processing owner",
  );
  assert.deepEqual(
    await db.get(first.receiptId),
    liveReceiptBeforeForeignRelease,
    "a rejected foreign release must not mutate the live receipt",
  );
  assert.deepEqual(
    await db.get(scrapedPostId),
    livePostBeforeForeignRelease,
    "a rejected foreign release must not revoke the exact post fence",
  );

  const busyRelease = await releaseProcessingReceiptForRetry._handler(ctx(db), {
    runId,
    receiptId: first.receiptId,
    workerId: "ai-worker-1",
    reason: "OpenAI provider execution lease is busy; retry this saved post later.",
    retryAfterMs: 1_000,
    preserveAttempt: true,
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.deepEqual(busyRelease, { terminal: false, status: "processing_pending" });
  const pending = await db.get(first.receiptId);
  assert.equal(pending.status, "processing_pending");
  assert.equal(pending.terminalAt, undefined, "AI contention must not falsely terminalize the receipt");
  assert.equal(pending.processingAttemptCount, 0, "lease contention must not consume the AI retry limit");
  assert.equal(pending.providerAttemptCount, 1, "the original paid attempt must remain exact");
  const releasedPost = await db.get(scrapedPostId);
  const replayInvariant = {
    processingAttemptCount: pending.processingAttemptCount,
    retryNotBeforeAt: pending.retryNotBeforeAt,
    outcomeDetail: pending.outcomeDetail,
    scrapedPostId: pending.scrapedPostId,
    scrapedPostSourceRevision: pending.scrapedPostSourceRevision,
    providerAttemptCount: pending.providerAttemptCount,
  };
  const releaseReplay = await releaseProcessingReceiptForRetry._handler(ctx(db), {
    runId,
    receiptId: first.receiptId,
    workerId: "ai-worker-1",
    reason: "a replay must not replace the original release outcome",
    retryAfterMs: 6 * 60 * 60_000,
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.deepEqual(
    releaseReplay,
    { terminal: false, status: "processing_pending" },
    "a release replay after acknowledgement loss must succeed idempotently",
  );
  const replayedPending = await db.get(first.receiptId);
  assert.deepEqual(
    {
      processingAttemptCount: replayedPending.processingAttemptCount,
      retryNotBeforeAt: replayedPending.retryNotBeforeAt,
      outcomeDetail: replayedPending.outcomeDetail,
      scrapedPostId: replayedPending.scrapedPostId,
      scrapedPostSourceRevision: replayedPending.scrapedPostSourceRevision,
      providerAttemptCount: replayedPending.providerAttemptCount,
    },
    replayInvariant,
    "a processing_pending replay must not change attempts, retry timing, outcome, exact post fence, or provider count",
  );
  assert.deepEqual(
    await db.get(scrapedPostId),
    releasedPost,
    "a processing_pending replay must not mutate the already-revoked exact post fence",
  );
  assert.equal(await claim(db, runId, "fetch-worker"), null, "processing-pending work must never be claimed for Apify");
  await assert.rejects(
    () => startProviderAttempt(db, runId, first.receiptId, "fetch-worker"),
    /lease mismatch/i,
    "a processing receipt cannot cross the paid-provider boundary twice",
  );

  await db.patch(first.receiptId, { retryNotBeforeAt: Date.now() - 1 });
  const resumed = await claimProcessing(db, runId, "ai-worker-2");
  assert.ok(resumed, "the durable consumer must reclaim due pending AI work");
  assert.equal(await claimProcessing(db, runId, "duplicate-ai-worker-2"), null);
  await assert.rejects(
    () => completeProcessingReceipt._handler(ctx(db), {
      runId,
      receiptId: first.receiptId,
      workerId: "ai-worker-1",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /lease mismatch/i,
    "a stale prior consumer must not terminalize the receipt",
  );

  await db.patch(scrapedPostId, {
    processingStatus: "completed",
    processingOutcome: "terminal_no_event",
    processingLeaseOwner: undefined,
    processingLeaseExpiresAt: undefined,
    updatedAt: Date.now(),
  });
  const completion = await completeProcessingReceipt._handler(ctx(db), {
    runId,
    receiptId: first.receiptId,
    workerId: "ai-worker-2",
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(completion.complete, true);
  assert.equal(completion.status, "fetched", "terminal_no_event is a truthful processed-post skip");
  assert.equal(completion.processingOutcome, "terminal_no_event");
  const terminal = await db.get(first.receiptId);
  assert.equal(terminal.status, "fetched");
  assert.equal(terminal.providerAttemptCount, 1, "AI completion must not cause a paid refetch");
  assert.equal((await db.get(runId)).status, "completed");
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", Array.from({ length: 12 }, (_, n) => "venue_" + n));
  const serviceSecret = process.env.CRON_SECRET;
  const health = () => dailyRunHealth._handler(ctx(db), { serviceSecret });
  await assert.rejects(dailyRunHealth._handler(ctx(db), {}));
  for (let slot = 0; slot < 6; slot++) {
    const workerId = "worker-" + slot;
    const { receiptId } = await claim(db, runId, workerId);
    assert.equal((await startProviderAttempt(db, runId, receiptId, workerId)).started, true);
    await completeReceipt._handler(ctx(db), { runId, receiptId, workerId, serviceSecret,
      outcome: "failed", detail: "provider_temporarily_unavailable", acquisitionIssues: [{ reason: "provider_error_row" }] });
  }
  assert.equal((await health()).outcome, "paused");
  assert.equal((await health()).temporaryFailures, 6);
  for (let slot = 0; slot < 6; slot++) assert.equal(await claim(db, runId, "worker-" + slot), null);
  await db.patch(runId, { apifyBlockedUntil: Date.now() - 1 });
  for (let slot = 0; slot < 6; slot++) {
    const workerId = "worker-" + slot;
    const { receiptId } = await claim(db, runId, workerId);
    assert.equal((await startProviderAttempt(db, runId, receiptId, workerId)).started, true);
    await markReceiptPostsPersisted._handler(ctx(db), { runId, receiptId, workerId, serviceSecret, postCount: 0 });
    assert.equal((await db.get(runId)).apifyPauseCount, undefined);
    await complete(db, runId, receiptId, workerId, "no_post");
  }
  assert.equal((await health()).outcome, "partial");
  assert.equal((await health()).noPost, 6);
  assert.equal((await health()).failed, 6);
}

{
  const db = new MemoryDb();
  const serviceSecret = process.env.CRON_SECRET;
  const runId = await queue(db, "daily", ["a1", "a2", "a3", "a4", "a5", "a6"]);
  const race = await claim(db, runId, "worker-3");
  for (let slot = 0; slot < 3; slot++) {
    const workerId = "worker-" + slot;
    const { receiptId } = await claim(db, runId, workerId);
    assert.equal((await startProviderAttempt(db, runId, receiptId, workerId)).started, true);
    await releaseReceiptForRetry._handler(ctx(db), { runId, receiptId, workerId, serviceSecret, reason: "provider_access_blocked" });
    assert.equal(await claim(db, runId, workerId), null);
    assert.equal((await db.get(receiptId)).outcomeDetail, "provider_access_blocked");
    if (slot < 2) {
      assert.equal((await startProviderAttempt(db, runId, race.receiptId, "worker-3")).reason, "apify_circuit_open");
      await db.patch(runId, { apifyBlockedUntil: Date.now() - 1 });
    }
  }
  for (let slot = 3; slot < 6; slot++) {
    const workerId = "worker-" + slot;
    const { receiptId } = slot === 3 ? race : await claim(db, runId, workerId);
    assert.deepEqual(await startProviderAttempt(db, runId, receiptId, workerId),
      { started: false, reason: "apify_outage_deferred" });
    assert.equal((await db.get(receiptId)).chargedMicros ?? 0, 0);
    await completeReceipt._handler(ctx(db), { runId, receiptId, workerId, serviceSecret,
      outcome: "deferred", detail: "apify_outage_deferred" });
  }
  const health = await dailyRunHealth._handler(ctx(db), { serviceSecret });
  assert.equal(health.outcome, "failed");
  assert.equal(health.blocked, 6);
  assert.equal(health.deferred, 6);
  assert.equal(db.rows("ingestionRunHandleReceipts").reduce((n, row) => n + (row.chargedMicros ?? 0), 0), 30_000);
}

{
  const db = new MemoryDb();
  const serviceSecret = process.env.CRON_SECRET;
  const runId = await queue(db, "daily", ["one_profile"]);
  for (let n = 0; n < 3; n++) {
    const workerId = "worker-" + (n * 6);
    const row = await claim(db, runId, workerId);
    const args = { runId, workerId, receiptId: row.receiptId, serviceSecret };
    if (n === 0) {
      await startProviderAttempt(db, runId, row.receiptId, workerId);
      await recordApifyAcquisitionPhase._handler(ctx(db), { ...args, phase: "basic",
        onlyPostsNewerThan: new Date(Date.now() - 86_400_000).toISOString(), accepted: { runId: "paid" } });
    } else {
      assert.equal(row.apifyAcquisition.basic.runId, "paid");
      assert.equal(row.providerAttemptCount, 1);
      assert.equal(row.finalApifyReadAttempt, n === 2);
    }
    await releaseReceiptForRetry._handler(ctx(db), { ...args, reason: "provider_temporarily_unavailable" });
    assert.equal((await db.get(runId)).apifyFailureStreak, 1, "A single actor may affect the outage threshold only once.");
    assert.equal((await db.get(row.receiptId)).chargedMicros, 10_000);
  }
  assert.equal(await claim(db, runId, "worker-0"), null);
  const health = await dailyRunHealth._handler(ctx(db), { serviceSecret });
  assert.equal(health.temporaryFailures, 1);
  assert.equal(health.outcome, "failed");
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["one_profile"]);
  const workerId = "daily-detail";
  const { receiptId } = await claim(db, runId, workerId);
  await startProviderAttempt(db, runId, receiptId, workerId);
  const args = { runId, receiptId, workerId, serviceSecret: process.env.CRON_SECRET };
  const supplement = overrides => reserveDetailSupplement._handler(ctx(db), { ...args, micros: 4000, ...overrides });
  assert.equal(await supplement(), false);
  await recordApifyAcquisitionPhase._handler(ctx(db), { ...args, phase: "basic",
    onlyPostsNewerThan: new Date(Date.now() - 86_400_000).toISOString(),
    accepted: { runId: "qa-basic", datasetId: "qa-set" } });
  assert.equal(await supplement({ workerId: "stale" }), false);
  const { controls } = await db.get(runId);
  await db.patch(runId, { controls: { ...controls, budgetMicros: 13_999 } });
  assert.equal(await supplement(), false);
  await db.patch(runId, { controls: { ...controls, budgetMicros: 14_000 } });
  assert.equal(await supplement(), true);
  assert.equal(await supplement(), false);
  assert.equal((await db.get(receiptId)).chargedMicros, 14_000);
  assert.equal((await db.get(runId)).reservedMicros, 4000);
}

for (const detail of ["provider_error_row", "provider_no_items_unverified", "profile_private", "provider_log_unavailable",
  "profile_not_found", "profile_restricted", "provider_retry_unverified"]) {
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["replay_venue"]);
  const workerId = "replay-worker";
  const fetched = await claim(db, runId, workerId);
  await startProviderAttempt(db, runId, fetched.receiptId, workerId);
  const args = { runId, receiptId: fetched.receiptId, workerId, serviceSecret: process.env.CRON_SECRET,
    phase: "basic", onlyPostsNewerThan: new Date(Date.now() - 86_400_000).toISOString(),
    accepted: { runId: "accepted-run", datasetId: "accepted-dataset" } };
  await assert.rejects(() => recordApifyAcquisitionPhase._handler(ctx(db), { ...args, workerId: "wrong" }), /lease/);
  await assert.rejects(() => recordApifyAcquisitionPhase._handler(ctx(db), { ...args, phase: "details" }), /basic run/);
  const activeRun = await db.get(runId);
  await db.patch(runId, { status: "failed" });
  await assert.rejects(() => recordApifyAcquisitionPhase._handler(ctx(db), args), /lease/);
  assert.equal((await db.get(fetched.receiptId)).apifyAcquisition, undefined);
  await db.patch(runId, { status: activeRun.status });
  await recordApifyAcquisitionPhase._handler(ctx(db), args);
  await recordApifyAcquisitionPhase._handler(ctx(db), args);
  await assert.rejects(() => recordApifyAcquisitionPhase._handler(ctx(db), { ...args, accepted: { runId: "other" } }), /identity/);
  await releaseReceiptForRetry._handler(ctx(db), { runId, receiptId: fetched.receiptId, workerId, reason: "temporary dataset read", serviceSecret: process.env.CRON_SECRET });
  if (detail === "profile_private") await db.patch(runId, { apifyBlockedUntil: Date.now() + 60_000 });
  const recovered = await claim(db, runId, "read-only-worker");
  assert.deepEqual(recovered.apifyAcquisition, { onlyPostsNewerThan: args.onlyPostsNewerThan, basic: args.accepted });
  assert.equal(recovered.providerAttemptCount, 1);
  assert.equal((await db.get(fetched.receiptId)).chargedMicros, 10_000);
  await assert.rejects(() => recordApifyAcquisitionPhase._handler(ctx(db), args), /lease/);
  const failedRow = { reason: "provider_error_row" };
  await completeReceipt._handler(ctx(db), { runId, receiptId: fetched.receiptId, workerId: "read-only-worker",
    outcome: "failed", detail, acquisitionIssues: [failedRow], serviceSecret: process.env.CRON_SECRET });
  const terminal = await db.get(fetched.receiptId);
  assert.deepEqual(terminal.acquisitionIssues, [failedRow]);
  assert.equal(terminal.status, "failed");
  assert.equal(terminal.outcomeDetail, detail);
  assert.equal(terminal.providerResultStatus, undefined);
  assert.equal(terminal.providerAttemptCount, 1);
  assert.equal(terminal.chargedMicros, 10_000);
  assert.equal(await claim(db, runId, "after-error"), null);
  assert.equal((await db.get(terminal.chunkId)).terminalReceiptCount, 1);
  assert.equal((await probe(db, runId)).failedReceiptCount, 1);
  assert.equal((await db.get(runId)).apifyFailureStreak, detail === "provider_log_unavailable" ? 1 : undefined);
  const health = await dailyRunHealth._handler(ctx(db), { serviceSecret: process.env.CRON_SECRET });
  assert.equal(health.privateProfiles, Number(detail === "profile_private"));
  assert.equal(health.missingProfiles, Number(detail === "profile_not_found"));
  assert.equal(health.restrictedProfiles, Number(detail === "profile_restricted"));
  assert.equal(health.unverifiedRetries, Number(detail === "provider_retry_unverified"));
  assert.equal(health.noPost, 0);
  assert.equal(health.failed, 1);
  assert.equal(health.unverified, Number(detail === "provider_no_items_unverified"));
  if (detail === "provider_no_items_unverified") {
    const url = "https://www.instagram.com/replay_venue/";
    const proof = { receiptId: fetched.receiptId, handle: "replay_venue", basic: args.accepted,
      row: { url, inputUrl: url, requestErrorMessages: [], error: "no_items", errorDescription: "Empty or private data for provided input" },
      log: ['INFO  Resolved profile ID from route definition {"username":"replay_venue","profileId":"123"}',
        "INFO  NO RESULTS: zero public posts for " + url + " within the given requirements",
        'INFO  CheerioCrawler: Finished! Total 3 requests: 3 succeeded, 0 failed. {"terminal":true}',
        "INFO  [Status message]: Scraper finished"].join("\n") };
    const reconcile = (apply, changes) => reconcileDailyEvidence._handler(ctx(db), { runId, apply, evidence: [{ ...proof, ...changes }] });
    assert.deepEqual(await reconcile(true, { handle: "wrong" }), ["unchanged"]);
    assert.deepEqual(await reconcile(true, { log: proof.log + "\nERROR  access denied" }), ["unverified"]);
    assert.deepEqual(await reconcile(false), ["no_post"]);
    assert.equal((await probe(db, runId)).failedReceiptCount, 1);
    assert.deepEqual(await reconcile(true), ["no_post"]);
    assert.deepEqual(await reconcile(true), ["unchanged"]);
    assert.equal((await probe(db, runId)).failedReceiptCount, 0);
    assert.equal((await probe(db, runId)).terminalReceiptCount, 1);
    assert.equal((await db.get(fetched.receiptId)).chargedMicros, 10_000);
  }
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["multi_post_venue"]);
  const fetched = await claim(db, runId, "multi-fetch");
  assert.equal(fetched.mode, "daily");
  await startProviderAttempt(db, runId, fetched.receiptId, "multi-fetch");
  const postIds = [];
  for (let index = 0; index < 3; index += 1) {
    postIds.push(await insertSavedPost(db, fetched.handle, {
      postId: `multi-post-${index}`,
      instagramPostUrl: `https://www.instagram.com/p/multi-post-${index}/`,
    }));
  }
  const savedPostLinks = await Promise.all(postIds.map(async (scrapedPostId) => {
    const post = await db.get(scrapedPostId);
    return {
      scrapedPostId,
      sourceRevision: post.sourceRevision,
      postId: post.postId,
      instagramPostUrl: post.instagramPostUrl,
    };
  }));
  await db.patch(postIds[0], {
    processingStatus: "completed",
    processingOutcome: "receipt_complete",
    blocksPaidFetch: false,
  });
  await assert.rejects(
    () => markReceiptPostsPersisted._handler(ctx(db), {
      runId,
      receiptId: fetched.receiptId,
      workerId: "multi-fetch",
      postCount: 3,
      savedPostLinks: savedPostLinks.map((link, index) =>
        index === 1 ? { ...link, sourceRevision: link.sourceRevision + 1 } : link,
      ),
      processingProtocolVersion: 2,
      serviceSecret: process.env.CRON_SECRET,
    }),
    /missing or changed/i,
    "an unmatched child revision must reject the entire persisted window",
  );
  await assert.rejects(
    () => markReceiptPostsPersisted._handler(ctx(db), {
      runId,
      receiptId: fetched.receiptId,
      workerId: "multi-fetch",
      postCount: 3,
      savedPostLinks: savedPostLinks.map((link, index) =>
        index === 1 ? { ...link, instagramPostUrl: "https://www.instagram.com/p/other-post/" } : link,
      ),
      processingProtocolVersion: 2,
      serviceSecret: process.env.CRON_SECRET,
    }),
    /missing or changed/i,
    "an unmatched child URL must reject the entire persisted window",
  );
  await markReceiptPostsPersisted._handler(ctx(db), {
    runId,
    receiptId: fetched.receiptId,
    workerId: "multi-fetch",
    postCount: 3,
    savedPostLinks,
    processingProtocolVersion: 2,
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal((await db.get(fetched.receiptId)).persistedPostCount, 3);
  assert.equal((await db.get(fetched.receiptId)).providerAttemptCount, 1);
  assert.equal(await claim(db, runId, "multi-fetch"), null, "saved children must never cause another paid fetch");

  const first = await claimProcessing(db, runId, "multi-ai-0");
  assert.equal(first.scrapedPostId, postIds[0]);
  db.reads.length = 0;
  const firstCompletion = await completeProcessingReceipt._handler(ctx(db), {
    runId, receiptId: fetched.receiptId, workerId: "multi-ai-0", serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(firstCompletion.status, "processing_pending");
  assert.equal(firstCompletion.complete, false);
  assert.equal(firstCompletion.terminalReceiptCount, 0, "A child post is not a completed handle.");
  assertBoundedCounterRead(db, "Finishing a child must not enumerate terminal handle receipts.");
  assert.equal((await db.get(runId)).status !== "completed", true);
  assert.equal((await db.get(fetched.receiptId)).processingPostIndex, 1);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const workerId = `multi-ai-retry-${attempt}`;
    const claimed = await claimProcessing(db, runId, workerId);
    assert.equal(claimed.scrapedPostId, postIds[1]);
    const released = await releaseProcessingReceiptForRetry._handler(ctx(db), {
      runId,
      receiptId: fetched.receiptId,
      workerId,
      reason: "child extraction failed",
      retryAfterMs: 1_000,
      serviceSecret: process.env.CRON_SECRET,
    });
    assert.deepEqual(released, { terminal: false, status: "processing_pending" });
    await db.patch(fetched.receiptId, { retryNotBeforeAt: Date.now() - 1 });
  }
  assert.equal((await db.get(fetched.receiptId)).processingPostIndex, 2);
  assert.equal((await db.get(fetched.receiptId)).processingFailedPostCount, 1);
  await db.patch(postIds[2], { instagramPostUrl: "https://www.instagram.com/p/changed-source/" });
  assert.equal(await claimProcessing(db, runId, "tampered-link-worker"), null);
  assert.match((await db.get(fetched.receiptId)).outcomeDetail, /persisted_post_link_invalid_recovery_required/);
  await db.patch(postIds[2], { instagramPostUrl: savedPostLinks[2].instagramPostUrl });
  await db.patch(fetched.receiptId, { retryNotBeforeAt: Date.now() - 1 });
  const third = await claimProcessing(db, runId, "multi-ai-2");
  assert.equal(third.scrapedPostId, postIds[2]);
  await db.patch(postIds[2], { processingStatus: "completed", processingOutcome: "receipt_complete" });
  const lastCompletion = await completeProcessingReceipt._handler(ctx(db), {
    runId, receiptId: fetched.receiptId, workerId: "multi-ai-2", serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(lastCompletion.status, "failed", "a failed child must remain visible in run accounting");
  assert.equal(lastCompletion.failureDetail, "child extraction failed");
  assert.deepEqual((await db.get(fetched.receiptId)).failedSavedPosts,
    [{ scrapedPostId: postIds[1], reason: "child extraction failed" }]);
  assert.equal(lastCompletion.complete, true);
  assert.equal(lastCompletion.terminalReceiptCount, 1);
  assert.equal((await db.get(fetched.receiptId)).providerAttemptCount, 1);
  assert.equal((await db.get(runId)).failedReceiptCount, 1);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["valid_skip_venue"]);
  const fetched = await claim(db, runId, "valid-skip-fetch");
  await startProviderAttempt(db, runId, fetched.receiptId, "valid-skip-fetch");
  const scrapedPostId = await insertSavedPost(db, fetched.handle, {
    processingStatus: "completed",
    processingOutcome: "receipt_complete",
    blocksPaidFetch: false,
  });
  await markPersisted(db, runId, fetched.receiptId, "valid-skip-fetch", scrapedPostId);
  const consumer = await claimProcessing(db, runId, "valid-skip-consumer");
  assert.ok(consumer);
  await completeProcessingReceipt._handler(ctx(db), {
    runId,
    receiptId: fetched.receiptId,
    workerId: "valid-skip-consumer",
    serviceSecret: process.env.CRON_SECRET,
  });
  const terminal = await db.get(fetched.receiptId);
  assert.equal(terminal.status, "fetched");
  assert.equal(terminal.providerAttemptCount, 1);
  assert.equal(terminal.processingAttemptCount, 1);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["stale_ai_venue"]);
  const fetched = await claim(db, runId, "fetch-stale");
  await startProviderAttempt(db, runId, fetched.receiptId, "fetch-stale");
  const scrapedPostId = await insertSavedPost(db, fetched.handle);
  await markPersisted(db, runId, fetched.receiptId, "fetch-stale", scrapedPostId);
  assert.ok(await claimProcessing(db, runId, "crashed-ai"));
  assert.equal(await claimProcessing(db, runId, "too-early-ai"), null);
  await db.patch(fetched.receiptId, { leaseExpiresAt: Date.now() - 1 });
  assert.equal(await claimProcessing(db, runId, "recovery-probe"), null, "first pass must durably requeue the stale lease");
  const recovered = await claimProcessing(db, runId, "recovered-ai");
  assert.ok(recovered);
  await assert.rejects(
    () => completeProcessingReceipt._handler(ctx(db), {
      runId,
      receiptId: fetched.receiptId,
      workerId: "crashed-ai",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /lease mismatch/i,
  );
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["permanent_processing_failure"]);
  const fetched = await claim(db, runId, "permanent-fetch");
  await startProviderAttempt(db, runId, fetched.receiptId, "permanent-fetch");
  const scrapedPostId = await insertSavedPost(db, fetched.handle);
  await markPersisted(db, runId, fetched.receiptId, "permanent-fetch", scrapedPostId);
  await claimProcessing(db, runId, "permanent-ai");
  await db.patch(scrapedPostId, {
    processingStatus: "completed",
    processingOutcome: "terminal_permanent_failure",
  });
  const completion = await completeProcessingReceipt._handler(ctx(db), {
    runId,
    receiptId: fetched.receiptId,
    workerId: "permanent-ai",
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(completion.status, "failed");
  assert.equal(completion.processingOutcome, "terminal_permanent_failure");
  assert.equal((await db.get(fetched.receiptId)).status, "failed");
  assert.equal((await db.get(runId)).failedReceiptCount, 1);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["released_terminal_ai"]);
  const fetched = await claim(db, runId, "released-terminal-fetch");
  await startProviderAttempt(db, runId, fetched.receiptId, "released-terminal-fetch");
  const scrapedPostId = await insertSavedPost(db, fetched.handle);
  await markPersisted(db, runId, fetched.receiptId, "released-terminal-fetch", scrapedPostId);
  await claimProcessing(db, runId, "released-terminal-ai");
  const post = await db.get(scrapedPostId);
  await db.patch(scrapedPostId, {
    processingStatus: "processing",
    processingLeaseOwner: "released-terminal-ai",
    processingLeaseExpiresAt: Date.now() + 5 * 60_000,
    updatedAt: 1,
  });
  await db.patch(fetched.receiptId, { processingAttemptCount: 3 });
  const released = await releaseProcessingReceiptForRetry._handler(ctx(db), {
    runId,
    receiptId: fetched.receiptId,
    workerId: "released-terminal-ai",
    reason: "third explicit AI processing failure",
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.deepEqual(released, { terminal: true, status: "failed" });
  assert.equal((await db.get(fetched.receiptId)).status, "failed");
  assert.equal((await db.get(scrapedPostId)).processingLeaseOwner, undefined);
  assert.ok((await db.get(scrapedPostId)).updatedAt > 1);
  await assert.rejects(
    () => recordProcessingResult._handler(ctx(db), {
      handle: fetched.handle,
      scrapedPostId,
      postId: post.postId,
      instagramPostUrl: post.instagramPostUrl,
      status: "completed",
      outcome: "terminal_no_event",
      owner: "released-terminal-ai",
      sourceRevision: 1,
      serviceSecret: process.env.CRON_SECRET,
    }),
    /stale processing fence/i,
  );
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["expired_terminal_ai"]);
  const fetched = await claim(db, runId, "expired-terminal-fetch");
  await startProviderAttempt(db, runId, fetched.receiptId, "expired-terminal-fetch");
  const scrapedPostId = await insertSavedPost(db, fetched.handle);
  await markPersisted(db, runId, fetched.receiptId, "expired-terminal-fetch", scrapedPostId);
  await claimProcessing(db, runId, "expired-terminal-ai");
  const post = await db.get(scrapedPostId);
  await db.patch(scrapedPostId, {
    processingStatus: "processing",
    processingLeaseOwner: "expired-terminal-ai",
    processingLeaseExpiresAt: Date.now() + 5 * 60_000,
  });
  await db.patch(fetched.receiptId, {
    processingAttemptCount: 3,
    leaseExpiresAt: Date.now() - 1,
  });
  assert.equal(await claimProcessing(db, runId, "expired-terminal-recovery"), null);
  assert.equal((await db.get(fetched.receiptId)).status, "failed");
  assert.equal((await db.get(scrapedPostId)).processingLeaseOwner, undefined);
  await assert.rejects(
    () => recordProcessingResult._handler(ctx(db), {
      handle: fetched.handle,
      scrapedPostId,
      postId: post.postId,
      instagramPostUrl: post.instagramPostUrl,
      status: "completed",
      outcome: "terminal_no_event",
      owner: "expired-terminal-ai",
      sourceRevision: 1,
      serviceSecret: process.env.CRON_SECRET,
    }),
    /stale processing fence/i,
  );
  await assert.rejects(
    () => createEvent._handler(ctx(db), {
      title: "Must not survive retry exhaustion",
      date: "2026-08-15",
      venue: "Expired venue",
      artists: [],
      eventType: "other",
      status: "pending",
      processingFence: {
        handle: fetched.handle,
        scrapedPostId,
        postId: post.postId,
        instagramPostUrl: post.instagramPostUrl,
        owner: "expired-terminal-ai",
        sourceRevision: 1,
      },
      serviceSecret: process.env.CRON_SECRET,
    }),
    /processing fence is stale/i,
  );
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["revision_race_venue"]);
  const fetched = await claim(db, runId, "revision-fetch");
  await startProviderAttempt(db, runId, fetched.receiptId, "revision-fetch");
  const scrapedPostId = await insertSavedPost(db, fetched.handle);
  await markPersisted(db, runId, fetched.receiptId, "revision-fetch", scrapedPostId);
  const processing = await claimProcessing(db, runId, "revision-ai");
  assert.equal(processing.scrapedPostSourceRevision, 1);
  await db.patch(scrapedPostId, {
    sourceRevision: 2,
    processingStatus: "completed",
    processingOutcome: "receipt_complete",
    updatedAt: Date.now() + 10_000,
  });
  await assert.rejects(
    () => completeProcessingReceipt._handler(ctx(db), {
      runId,
      receiptId: fetched.receiptId,
      workerId: "revision-ai",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /source revision changed/i,
  );
  await releaseProcessingReceiptForRetry._handler(ctx(db), {
    runId,
    receiptId: fetched.receiptId,
    workerId: "revision-ai",
    reason: "Durable saved-post source revision changed during processing; exact recovery is required.",
    preserveAttempt: true,
    retryAfterMs: 1_000,
    serviceSecret: process.env.CRON_SECRET,
  });
  await db.patch(fetched.receiptId, { retryNotBeforeAt: Date.now() - 1 });
  assert.equal(await claimProcessing(db, runId, "revision-ai-retry"), null);
  const pending = await db.get(fetched.receiptId);
  assert.equal(pending.status, "processing_pending");
  assert.equal(pending.scrapedPostSourceRevision, 1);
  assert.equal(pending.providerAttemptCount, 1);
  assert.match(pending.outcomeDetail, /revision_changed_recovery_required/);
  await assert.rejects(
    () => linkPersistedPost(db, runId, fetched.receiptId, scrapedPostId),
    /fetch window/i,
    "a later upsert cannot be silently adopted as the originally fetched revision",
  );
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", ["abort_ai_venue"]);
  const fetched = await claim(db, runId, "abort-fetch");
  await startProviderAttempt(db, runId, fetched.receiptId, "abort-fetch");
  const scrapedPostId = await insertSavedPost(db, fetched.handle);
  await markPersisted(db, runId, fetched.receiptId, "abort-fetch", scrapedPostId);
  await claimProcessing(db, runId, "abort-ai");
  await db.patch(scrapedPostId, {
    processingStatus: "processing",
    processingLeaseOwner: "abort-ai",
    processingLeaseExpiresAt: Date.now() + 5 * 60_000,
  });
  await assert.rejects(
    () => abortInactiveRun._handler(ctx(db), {
      runId,
      reason: "qa_abort",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /active receipt lease/i,
  );
  await db.patch(fetched.receiptId, { leaseExpiresAt: Date.now() - 1 });
  const aborted = await abortInactiveRun._handler(ctx(db), {
    runId,
    reason: "qa_abort",
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.deepEqual(aborted, { status: "failed", terminalReceiptCount: 0, failedReceiptCount: 0 });
  assert.equal((await db.get(fetched.receiptId)).leaseOwner, undefined);
  const revokedPost = await db.get(scrapedPostId);
  assert.equal(revokedPost.processingStatus, "retryable_failure");
  assert.equal(revokedPost.processingLeaseOwner, undefined);
  await assert.rejects(
    () => completeProcessingReceipt._handler(ctx(db), {
      runId,
      receiptId: fetched.receiptId,
      workerId: "abort-ai",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /failed run|lease mismatch/i,
  );
  await assert.rejects(
    () => releaseProcessingReceiptForRetry._handler(ctx(db), {
      runId,
      receiptId: fetched.receiptId,
      workerId: "abort-ai",
      reason: "stale worker",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /failed run/i,
  );
  const staleFence = {
    handle: fetched.handle,
    scrapedPostId,
    postId: revokedPost.postId,
    instagramPostUrl: revokedPost.instagramPostUrl,
    owner: "abort-ai",
    sourceRevision: 1,
  };
  await assert.rejects(
    () => createEvent._handler(ctx(db), {
      title: "Must not survive abort",
      date: "2026-08-15",
      venue: "Abort venue",
      artists: [],
      eventType: "other",
      status: "pending",
      processingFence: staleFence,
      serviceSecret: process.env.CRON_SECRET,
    }),
    /processing fence is stale/i,
    "an event write cannot outlive the aborted receipt lease",
  );
  const assetId = await db.insert("mediaAssets", {
    storageId: "abort-storage",
    url: "https://example.com/abort.jpg",
    checksumSha256: "abort-checksum",
  });
  await assert.rejects(
    () => refreshAndAttach._handler(ctx(db), {
      postId: revokedPost.postId,
      instagramPostUrl: revokedPost.instagramPostUrl,
      assetId,
      storageId: "abort-storage",
      url: "https://example.com/abort-new.jpg",
      actor: "qa-abort",
      processingFence: staleFence,
    }),
    /processing fence is stale/i,
    "a media write cannot outlive the aborted receipt lease",
  );
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "catch_up", ["abort_catchup_ai"]);
  const fetched = await claim(db, runId, "abort-catchup-fetch");
  await startProviderAttempt(db, runId, fetched.receiptId, "abort-catchup-fetch");
  const scrapedPostId = await insertSavedPost(db, fetched.handle);
  await markPersisted(db, runId, fetched.receiptId, "abort-catchup-fetch", scrapedPostId);
  await claimProcessing(db, runId, "abort-catchup-ai");
  await db.patch(scrapedPostId, {
    processingStatus: "processing",
    processingLeaseOwner: "abort-catchup-ai",
    processingLeaseExpiresAt: Date.now() + 5 * 60_000,
  });
  await assert.rejects(
    () => abortOnlyInactiveCatchUpRun._handler(ctx(db), {
      reason: "qa_abort_catchup",
      serviceSecret: process.env.CRON_SECRET,
    }),
    /active receipt lease/i,
  );
  await db.patch(fetched.receiptId, { leaseExpiresAt: Date.now() - 1 });
  const aborted = await abortOnlyInactiveCatchUpRun._handler(ctx(db), {
    reason: "qa_abort_catchup",
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(aborted.status, "failed");
  assert.equal((await db.get(fetched.receiptId)).leaseOwner, undefined);
  assert.equal((await db.get(scrapedPostId)).processingLeaseOwner, undefined);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "canary", handles.slice(0, 16));
  for (let index = 0; index < 16; index += 1) {
    const workerId = `no-post-${index}`;
    const receipt = await claim(db, runId, workerId);
    assert.ok(receipt, "each selected canary profile must receive a receipt");
    await complete(db, runId, receipt.receiptId, workerId, "no_post");
  }
  const run = await db.get(runId);
  assert.equal(run.status, "completed");
  assert.equal(run.terminalReceiptCount, 16);
  assert.equal(db.rows("ingestionRunHandleReceipts").filter((row) => row.status === "no_post").length, 16);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", handles.slice(0, 4));
  const outcomes = ["failed", "fetched", "deferred", "no_post"];
  const workers = outcomes.map((_, index) => `progress-lane-${index}`);
  const claims = [];
  for (const worker of workers) claims.push(await claim(db, runId, worker));
  assert.ok(claims.every(Boolean));
  const inFlight = await probe(db, runId);
  assert.equal(inFlight.inFlightCount, 4);
  assert.equal(inFlight.terminalReceiptCount, 0);
  const runBeforeTerminalization = await db.get(runId);
  const order = [3, 0, 2, 1];
  for (const [completionIndex, index] of order.entries()) {
    db.reads.length = 0;
    const result = await complete(db, runId, claims[index].receiptId, workers[index], outcomes[index]);
    assert.equal(result.terminalReceiptCount, completionIndex + 1);
    assert.equal(result.complete, completionIndex === order.length - 1);
    assertBoundedCounterRead(db, "A terminal transition must not enumerate the completed receipts.");
    if (!result.complete) {
      assert.deepEqual(await db.get(runId), runBeforeTerminalization, "A partial completion must not write the master run.");
    }
    await assert.rejects(
      complete(db, runId, claims[index].receiptId, workers[index], outcomes[index]),
      /receipt lease mismatch/i,
    );
    db.reads.length = 0;
    const state = await probe(db, runId);
    assert.equal(state.terminalReceiptCount, completionIndex + 1);
    assert.equal(state.failedReceiptCount, Number(completionIndex > 0));
    assert.equal(state.inFlightCount, order.length - completionIndex - 1);
    assert.equal(state.complete, result.complete);
    assertBoundedCounterRead(db, "Polling a run must not enumerate its completed receipts.");
  }
  const finished = await db.get(runId);
  assert.equal(finished.status, "completed");
  assert.equal(finished.terminalReceiptCount, 4);
  assert.equal(finished.failedReceiptCount, 1);
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "daily", handles.slice(0, 4));
  const workers = [0, 1, 2, 3].map(index => `legacy-progress-${index}`);
  const claims = [];
  for (const worker of workers) claims.push(await claim(db, runId, worker));
  assert.ok(claims.every(Boolean));
  await complete(db, runId, claims[0].receiptId, workers[0], "no_post");
  await complete(db, runId, claims[1].receiptId, workers[1], "failed");
  db.table("ingestionRunProgress").clear();
  const oldState = await probe(db, runId);
  assert.equal(oldState.terminalReceiptCount, 2);
  assert.equal(oldState.failedReceiptCount, 1);
  assert.equal(oldState.complete, false);
  assert.equal(db.rows("ingestionRunProgress").length, 0, "A legacy probe remains read-only.");
  const duringHandover = await complete(db, runId, claims[2].receiptId, workers[2], "failed");
  assert.equal(duringHandover.terminalReceiptCount, 3);
  assert.equal(duringHandover.complete, false);
  assert.equal(db.rows("ingestionRunProgress").length, 0, "Legacy workers must not enable counters implicitly.");
  db.reads.length = 0;
  await initializeRunProgress._handler(ctx(db), { runId });
  const initializationReads = terminalReceiptReads(db);
  assert.ok(initializationReads.length > 0);
  assert.ok(initializationReads.every(
    ({ index, equalities, limit }) => index && equalities.runId === runId && limit <= claims.length + 1,
  ));
  const progress = db.rows("ingestionRunProgress");
  assert.equal(progress.length, 1);
  assert.equal(progress[0].runId, runId);
  assert.equal(progress[0].terminalReceiptCount, 3);
  assert.equal(progress[0].failedReceiptCount, 2);
  db.reads.length = 0;
  await initializeRunProgress._handler(ctx(db), { runId });
  assert.deepEqual(db.rows("ingestionRunProgress"), progress, "Replaying explicit initialization must be read-only.");
  assertBoundedCounterRead(db, "Replaying initialization must not rescan terminal receipts.");
  db.reads.length = 0;
  const last = await complete(db, runId, claims[3].receiptId, workers[3], "deferred");
  assert.equal(last.terminalReceiptCount, 4);
  assert.equal(last.complete, true);
  const state = await probe(db, runId);
  assert.equal(state.failedReceiptCount, 2);
  assert.equal(state.terminalReceiptCount, 4);
  assertBoundedCounterRead(db, "After initialization, terminal accounting must use the warm counter.");
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "canary", handles.slice(0, 16));
  const run = await db.get(runId);
  const claimed = await claim(db, runId, "accounting-fetch");
  await startProviderAttempt(db, runId, claimed.receiptId, "accounting-fetch");
  const scrapedPostId = await insertSavedPost(db, claimed.handle);
  await db.patch(scrapedPostId, {
    analysisAttemptRevision: 1,
    analysisAttemptStartedAt: run.createdAt + 1,
    analysisAttemptOwner: `vps:${runId}:0:00000000-0000-4000-8000-000000000000`,
    analysisRevision: 1,
    analysisResultJson: "{}",
    analysisCompletedAt: run.createdAt + 2,
    analysisModel: "gpt-5-mini-2025-08-07",
    analysisInputTokens: 1_200,
    analysisOutputTokens: 300,
    analysisReasoningTokens: 180,
    analysisTotalTokens: 1_500,
    processingOutcome: "receipt_complete",
  });
  await markPersisted(db, runId, claimed.receiptId, "accounting-fetch", scrapedPostId);
  const accounting = await getCanaryAccounting._handler(ctx(db), {
    runId,
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(accounting.receiptCount, 16);
  assert.equal(accounting.providerAttemptCountTotal, 1);
  assert.equal(accounting.providerAttemptCountMax, 1);
  assert.equal(accounting.chargedMicrosTotal, 10_000);
  assert.equal(accounting.openAiAttemptsStartedDuringRun, 1);
  assert.equal(accounting.openAiAnalysesCompletedDuringRun, 1);
  assert.equal(accounting.attributedInputTokens, 1_200);
  assert.equal(accounting.attributedOutputTokens, 300);
  assert.equal(accounting.attributedReasoningTokens, 180);
  assert.equal(accounting.attributedTotalTokens, 1_500);
  assert.match(
    accounting.rows.find((row) => row.receiptId === claimed.receiptId)?.analysisAttemptOwner ?? "",
    new RegExp(`^vps:${runId}:0:`),
    "canary accounting must expose the exact run-bound OpenAI attempt owner",
  );
  assert.equal(
    accounting.rows.find((row) => row.receiptId === claimed.receiptId)?.outcomeDetail,
    "saved_post_processing_pending",
    "canary accounting must serve the authoritative durable receipt reason",
  );
}

{
  const db = new MemoryDb();
  const runId = await queue(db, "canary", handles.slice(0, 16));
  const run = await db.get(runId);
  const claimed = await claim(db, runId, "foreign-accounting-fetch");
  await startProviderAttempt(db, runId, claimed.receiptId, "foreign-accounting-fetch");
  const scrapedPostId = await insertSavedPost(db, claimed.handle);
  await db.patch(scrapedPostId, {
    analysisAttemptRevision: 1,
    analysisAttemptStartedAt: run.createdAt + 1,
    analysisAttemptOwner: "admin:unrelated-analysis",
    analysisRevision: 1,
    analysisResultJson: "{}",
    analysisCompletedAt: run.createdAt + 2,
    analysisModel: "gpt-5-mini-2025-08-07",
    analysisInputTokens: 1_200,
    analysisOutputTokens: 300,
    analysisReasoningTokens: 180,
    analysisTotalTokens: 1_500,
  });
  await markPersisted(db, runId, claimed.receiptId, "foreign-accounting-fetch", scrapedPostId);
  const accounting = await getCanaryAccounting._handler(ctx(db), {
    runId,
    serviceSecret: process.env.CRON_SECRET,
  });
  assert.equal(accounting.openAiAttemptsStartedDuringRun, 0);
  assert.equal(accounting.openAiAnalysesCompletedDuringRun, 0);
  assert.equal(accounting.attributedTotalTokens, 0);
}

{
  const catchUpDb = new MemoryDb();
  const runId = await queue(catchUpDb, "catch_up", handles);
  const run = await catchUpDb.get(runId);
  assert.equal(run.selectedHandleCount, 632);
  assert.equal(run.controls.daysBack, undefined);
  assert.equal(run.controls.ignoreCheckpoint, true);
  assert.equal(run.controls.ignoreCooldown, true);
  assert.equal(catchUpDb.rows("ingestionRunChunks").length, 632, "each receipt must have its own durable accounting shard");

  const dailyDb = new MemoryDb();
  const dailyId = await queue(dailyDb, "daily", handles);
  const daily = await dailyDb.get(dailyId);
  assert.equal(daily.controls.daysBack, 1);
  assert.equal(daily.controls.ignoreCheckpoint, false);
  assert.equal(daily.controls.ignoreCooldown, false);
  assert.equal(
    await queue(dailyDb, "daily", [...handles].reverse(), { resumeDaily: true }),
    dailyId,
    "a restart must resume the frozen daily checklist, not create another paid run",
  );
}

const controllerSource = await (await import("node:fs/promises")).readFile("convex/durableIngestionRuns.ts", "utf8");
const executorSource = await (await import("node:fs/promises")).readFile("app/api/cron/durable-ingestion/execute/route.ts", "utf8");
assert.ok(/markReceiptProviderAttemptStarted/.test(controllerSource), "controller needs a durable pre-transport attempt receipt");
assert.ok(/convex\.mutation\(markProviderAttempt,[\s\S]{0,1800}scrapeInstagramAccount/.test(executorSource), "executor must write that receipt before Apify is called");
assert.ok(/providerAttemptCount/.test(controllerSource), "each receipt must retain its provider attempt count");
assert.ok(/executionSlot/.test(controllerSource), "receipt claims need fixed execution lanes to avoid OCC contention");
assert.ok(/workerSlot/.test(executorSource), "the VPS executor must identify its fixed lane");

assert.ok(/Selected profiles exceed this run's frozen budget/.test(controllerSource), "queue admission must reject a snapshot that exceeds budget");

console.log("Durable ingestion controller behavioral QA passed.");
