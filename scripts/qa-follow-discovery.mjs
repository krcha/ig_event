import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_FOLLOW_DISCOVERY_ACTOR_ID,
  DEFAULT_FOLLOW_DISCOVERY_MAX_TOTAL_CHARGE_USD,
  DEFAULT_FOLLOW_DISCOVERY_RESULTS_LIMIT,
  DEFAULT_FOLLOW_DISCOVERY_SOURCE_HANDLE,
  MAX_FOLLOW_DISCOVERY_MAX_TOTAL_CHARGE_USD,
  MAX_FOLLOW_DISCOVERY_RESULTS_LIMIT,
  buildApifyFollowingScrapeRequest,
  getFollowDiscoveryConfig,
  normalizeInstagramHandle,
  planFollowDiscoveryVenues,
  runFollowDiscoveryWorkflow,
} from "../lib/pipeline/follow-discovery.ts";
import { isCompleteFollowingSnapshot } from "../lib/pipeline/instagram-ingestion-durability.ts";
import {
  bindDiscoveredOwners,
  getByHandle,
  getIngestionContextsByHandles,
  initialInstagramSourceOwner,
  syncFollowingSnapshot,
} from "../convex/instagramSources.ts";

const vercelConfig = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
const composeSource = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");
assert.deepEqual(
  vercelConfig.crons,
  [],
  "Vercel Cron should stay disabled; the VPS host cron owns ingestion and follow-discovery scheduling.",
);

assert.equal(DEFAULT_FOLLOW_DISCOVERY_SOURCE_HANDLE, "eventzeka");
assert.match(
  composeSource,
  /FOLLOW_DISCOVERY_SOURCE_HANDLE: \$\{FOLLOW_DISCOVERY_SOURCE_HANDLE:-eventzeka\}/,
  "Compose should default follow-discovery to the Event Zeka curator account.",
);
assert.equal(DEFAULT_FOLLOW_DISCOVERY_ACTOR_ID, "scraping_solutions/instagram-scraper-followers-following-no-cookies");
assert.equal(DEFAULT_FOLLOW_DISCOVERY_RESULTS_LIMIT, 2000);
assert.equal(DEFAULT_FOLLOW_DISCOVERY_MAX_TOTAL_CHARGE_USD, 1.5);

const defaultConfig = getFollowDiscoveryConfig({});
assert.equal(defaultConfig.sourceHandle, "eventzeka");
assert.equal(defaultConfig.actorId, DEFAULT_FOLLOW_DISCOVERY_ACTOR_ID);
assert.equal(defaultConfig.resultsLimit, DEFAULT_FOLLOW_DISCOVERY_RESULTS_LIMIT);
assert.equal(defaultConfig.maxTotalChargeUsd, DEFAULT_FOLLOW_DISCOVERY_MAX_TOTAL_CHARGE_USD);
assert.equal(defaultConfig.ingestionResultsLimit, 5);
assert.equal(defaultConfig.ingestionDaysBack, 10);

const normalizedConfig = getFollowDiscoveryConfig({
  FOLLOW_DISCOVERY_SOURCE_HANDLE: " https://www.instagram.com/EventZeka/ ",
  FOLLOW_DISCOVERY_RESULTS_LIMIT: "999999",
  FOLLOW_DISCOVERY_MAX_TOTAL_CHARGE_USD: "999",
  FOLLOW_DISCOVERY_TIMEOUT_SECONDS: "999",
});
assert.equal(normalizedConfig.sourceHandle, "eventzeka");
assert.equal(normalizedConfig.resultsLimit, MAX_FOLLOW_DISCOVERY_RESULTS_LIMIT);
assert.equal(normalizedConfig.maxTotalChargeUsd, MAX_FOLLOW_DISCOVERY_MAX_TOTAL_CHARGE_USD);
assert.ok(normalizedConfig.timeoutSeconds <= 300);

const blankOverrideConfig = getFollowDiscoveryConfig({
  FOLLOW_DISCOVERY_SOURCE_HANDLE: "   ",
  FOLLOW_DISCOVERY_RESULTS_LIMIT: "0",
  FOLLOW_DISCOVERY_MAX_TOTAL_CHARGE_USD: "free",
});
assert.equal(blankOverrideConfig.sourceHandle, "eventzeka");
assert.equal(blankOverrideConfig.resultsLimit, DEFAULT_FOLLOW_DISCOVERY_RESULTS_LIMIT);
assert.equal(blankOverrideConfig.maxTotalChargeUsd, DEFAULT_FOLLOW_DISCOVERY_MAX_TOTAL_CHARGE_USD);

const followingRequest = buildApifyFollowingScrapeRequest(defaultConfig);
assert.equal(followingRequest.actorId, DEFAULT_FOLLOW_DISCOVERY_ACTOR_ID);
assert.deepEqual(followingRequest.input, {
  Account: ["eventzeka"],
  resultsLimit: DEFAULT_FOLLOW_DISCOVERY_RESULTS_LIMIT,
  dataToScrape: "Followings",
});
assert.equal(followingRequest.runOptions.maxItems, DEFAULT_FOLLOW_DISCOVERY_RESULTS_LIMIT);
assert.ok(
  followingRequest.runOptions.maxTotalChargeUsd > 0 &&
    followingRequest.runOptions.maxTotalChargeUsd <= DEFAULT_FOLLOW_DISCOVERY_MAX_TOTAL_CHARGE_USD,
  "following actor should be budget capped by default",
);
assert.ok(followingRequest.runOptions.timeout <= 300);

assert.equal(normalizeInstagramHandle(" @Drugstore_Beograd "), "drugstore_beograd");
assert.equal(normalizeInstagramHandle("https://www.instagram.com/KCGrad/"), "kcgrad");
assert.equal(normalizeInstagramHandle("https://instagram.com/New.Place/?hl=en"), "new.place");
assert.equal(normalizeInstagramHandle("20_44.nightclub"), "20_44.nightclub");
assert.equal(normalizeInstagramHandle(""), "");
assert.equal(normalizeInstagramHandle("https://www.instagram.com/p/not-a-user/"), "");
assert.equal(normalizeInstagramHandle("bad handle"), "");

const planned = planFollowDiscoveryVenues({
  existingVenues: [
    { name: "Drugstore", instagramHandle: "drugstore_beograd" },
    { name: "KC Grad", instagramHandle: "@kcgrad" },
    { name: "Klub 20/44", instagramHandle: "20_44.nightclub" },
  ],
  following: [
    { username: "@Drugstore_Beograd", full_name: "Drugstore" },
    { username: "https://www.instagram.com/kcgrad/", full_name: "KC Grad" },
    { username: "20_44.nightclub", full_name: "Klub 20/44" },
    { username: "https://instagram.com/New.Place/", full_name: "New Place" },
    { username: "NEW.PLACE", full_name: "Duplicate New Place" },
    { username: " new.place ", full_name: "Duplicate New Place 2" },
    { username: "bad handle", full_name: "Invalid" },
    { username: "", full_name: "Blank" },
  ],
});
assert.deepEqual(planned.missingHandles, ["new.place"]);
assert.deepEqual(
  planned.newVenues.map((venue) => venue.instagramHandle),
  ["new.place"],
);
assert.equal(planned.newVenues[0].name, "New Place");
assert.equal(planned.newVenues[0].category, "venue");
assert.equal(planned.newVenues[0].scrapeActive, true);
assert.equal(planned.newVenues[0].publicStatus, "pending");
assert.equal(planned.skippedExisting, 3);
assert.equal(planned.skippedDuplicate, 2);
assert.equal(planned.skippedInvalid, 2);

const createdVenues = [];
const ingestionCalls = [];
const workflowResult = await runFollowDiscoveryWorkflow({
  env: {},
  deps: {
    scrapeFollowing: async (request) => {
      assert.equal(request.input.dataToScrape, "Followings");
      return [
        { username: "drugstore_beograd", full_name: "Drugstore" },
        { username: "new.place", full_name: "New Place" },
      ];
    },
    listVenues: async () => [
      { name: "Drugstore", instagramHandle: "drugstore_beograd" },
    ],
    createVenue: async (venue) => {
      createdVenues.push(venue);
      return `venue-${createdVenues.length}`;
    },
    runVenueIngestion: async (options) => {
      ingestionCalls.push(options);
      return {
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:00:01.000Z",
        handles: [],
      };
    },
  },
});
assert.equal(workflowResult.sourceHandle, "eventzeka");
assert.deepEqual(createdVenues, [
  {
    name: "New Place",
    instagramHandle: "new.place",
    category: "venue",
    publicStatus: "pending",
    scrapeActive: true,
  },
]);
assert.deepEqual(ingestionCalls, [
  {
    handles: ["new.place"],
    mode: "full_scrape",
    resultsLimit: 5,
    daysBack: 10,
  },
]);
assert.deepEqual(workflowResult.createdHandles, ["new.place"]);
assert.equal(workflowResult.ingestionTriggered, true);

const noNewResult = await runFollowDiscoveryWorkflow({
  env: {},
  deps: {
    scrapeFollowing: async () => [{ username: "drugstore_beograd", full_name: "Drugstore" }],
    listVenues: async () => [
      { name: "Drugstore", instagramHandle: "drugstore_beograd" },
    ],
    createVenue: async () => {
      throw new Error("createVenue should not be called when nothing is missing");
    },
    runVenueIngestion: async () => {
      throw new Error("runVenueIngestion should not be called when nothing is missing");
    },
  },
});
assert.deepEqual(noNewResult.createdHandles, []);
assert.equal(noNewResult.ingestionTriggered, false);

const routeSource = readFileSync(
  new URL("../app/api/cron/discover-following/route.ts", import.meta.url),
  "utf8",
);
const venuesSource = readFileSync(
  new URL("../convex/venues.ts", import.meta.url),
  "utf8",
);
assert.match(routeSource, /isAuthorizedCronRequestHeader/);
assert.match(routeSource, /scrapeInstagramFollowingAccountsDetailed/);
assert.match(routeSource, /instagramSources:syncFollowingSnapshot/);
assert.match(
  routeSource,
  /const serviceSecret = requireServiceSecret\(\)/,
  "following discovery must use the same CRON_SECRET contract as Convex authorization",
);
assert.match(routeSource, /const client = createConvexHttpClient\(\)/);
assert.doesNotMatch(
  routeSource,
  /CONVEX_INGEST_SECRET/,
  "following discovery must not use the unrelated Convex deploy/ingest credential",
);
assert.doesNotMatch(
  routeSource,
  /runInstagramIngestion/,
  "following discovery must not start post scraping; durable ingestion owns that separately",
);
assert.match(routeSource, /bootstrapDeferred: synchronization\.activatedHandles\.length/);
assert.match(
  routeSource,
  /if \(!synchronization\.complete\)[\s\S]*?success: false[\s\S]*?status: 502/,
  "an incomplete provider snapshot must fail the scheduler-visible HTTP request",
);
assert.match(
  routeSource,
  /instagram\.following\.snapshot_incomplete/,
  "an incomplete provider snapshot must emit a distinct operational event",
);
assert.match(venuesSource, /listVenueIngestionFieldsPaginated/);
assert.match(venuesSource, /listActiveVenueIngestionFieldsPaginated/);
assert.match(
  venuesSource,
  /withIndex\("by_instagramHandle"[\s\S]*?return existingVenue\._id/,
  "venue creation should be idempotent by normalized Instagram handle",
);

assert.equal(
  isCompleteFollowingSnapshot({
    providerSucceeded: true,
    rawItemCount: 2,
    validItemCount: 2,
    malformedItemCount: 0,
    maxItems: 10,
  }),
  true,
);
assert.equal(
  isCompleteFollowingSnapshot({
    providerSucceeded: true,
    rawItemCount: 10,
    validItemCount: 10,
    malformedItemCount: 0,
    maxItems: 10,
  }),
  false,
  "A capped provider response must never authorize deactivation.",
);
assert.equal(
  isCompleteFollowingSnapshot({
    providerSucceeded: true,
    rawItemCount: 3,
    validItemCount: 2,
    malformedItemCount: 1,
    maxItems: 10,
  }),
  false,
  "Malformed rows must make the snapshot partial.",
);

const previousCronSecret = process.env.CRON_SECRET;
process.env.CRON_SECRET = "qa-follow-secret";
try {
  const tables = {
    instagramSources: [
      {
        _id: "source-a",
        handle: "source.a",
        observedDisplayName: "Source A Before Partial",
        observedDisplayNameUpdatedAt: 123,
        role: "unknown",
        active: true,
      },
      { _id: "source-gone", handle: "source.gone", role: "venue", active: true },
    ],
    instagramFollowingSyncState: [],
    venues: [],
    venueIdentities: [],
  };
  let nextId = 1;
  const ctx = {
    auth: { getUserIdentity: async () => null },
    db: {
      query: (tableName) => {
        let predicates = [];
        const builder = {
          withIndex: (_indexName, apply) => {
            const q = {
              eq: (field, value) => {
                predicates.push((row) => row[field] === value);
                return q;
              },
            };
            apply(q);
            return builder;
          },
          collect: async () => tables[tableName].filter((row) => predicates.every((fn) => fn(row))),
          take: async (limit) =>
            tables[tableName]
              .filter((row) => predicates.every((fn) => fn(row)))
              .slice(0, limit),
          unique: async () => {
            const rows = tables[tableName].filter((row) => predicates.every((fn) => fn(row)));
            assert.ok(rows.length <= 1, `Expected unique ${tableName} query.`);
            return rows[0] ?? null;
          },
        };
        return builder;
      },
      insert: async (tableName, value) => {
        const row = { _id: `${tableName}-${nextId++}`, ...value };
        tables[tableName].push(row);
        return row._id;
      },
      patch: async (id, patch) => {
        const row = Object.values(tables).flat().find((candidate) => candidate._id === id);
        assert.ok(row, `Missing row ${id}`);
        Object.assign(row, patch);
      },
      get: async id => Object.values(tables).flat().find(row => row._id === id) ?? null,
    },
  };
  const baseArgs = {
    sourceHandle: "eventzeka",
    providerSucceeded: true,
    startedAt: 1,
    serviceSecret: "qa-follow-secret",
  };

  const partial = await syncFollowingSnapshot._handler(ctx, {
    ...baseArgs,
    accounts: [
      { handle: "source.a", displayName: "Partial Source A" },
      { handle: "source.new", displayName: "Partial New Source" },
    ],
    snapshotComplete: true,
    rawItemCount: 2,
    malformedItemCount: 0,
    maxItems: 2,
  });
  assert.equal(partial.complete, false);
  assert.equal(tables.instagramSources.find((row) => row.handle === "source.gone").active, true);
  assert.equal(
    tables.instagramSources.find((row) => row.handle === "source.new"),
    undefined,
    "a partial snapshot must not add or activate sources",
  );
  assert.equal(
    tables.instagramSources.find((row) => row.handle === "source.a").observedDisplayName,
    "Source A Before Partial",
    "a partial snapshot must not refresh observed profile names",
  );
  assert.equal(
    tables.instagramSources.find((row) => row.handle === "source.a")
      .observedDisplayNameUpdatedAt,
    123,
  );

  const complete = await syncFollowingSnapshot._handler(ctx, {
    ...baseArgs,
    accounts: [
      { handle: "source.a", displayName: "  Source   A   Live  " },
      { handle: "source.new", displayName: "  Source   New  " },
    ],
    snapshotComplete: true,
    rawItemCount: 2,
    malformedItemCount: 0,
    maxItems: 10,
  });
  assert.equal(complete.complete, true);
  assert.equal(complete.deactivatedCount, 1);
  assert.equal(tables.instagramSources.find((row) => row.handle === "source.new").active, true);
  assert.equal(tables.instagramSources.find((row) => row.handle === "source.gone").active, false);
  const refreshedSource = tables.instagramSources.find((row) => row.handle === "source.a");
  assert.equal(refreshedSource.observedDisplayName, "Source A Live");
  assert.equal(typeof refreshedSource.observedDisplayNameUpdatedAt, "number");
  const discoveredSource = tables.instagramSources.find((row) => row.handle === "source.new");
  assert.equal(discoveredSource.observedDisplayName, "Source New");
  assert.equal(typeof discoveredSource.observedDisplayNameUpdatedAt, "number");

  const sourceView = await getByHandle._handler(ctx, {
    handle: "source.a",
    serviceSecret: "qa-follow-secret",
  });
  assert.equal(sourceView.observedDisplayName, "Source A Live");
  assert.equal(sourceView.observedDisplayNameUpdatedAt, refreshedSource.observedDisplayNameUpdatedAt);

  const ingestionContexts = await getIngestionContextsByHandles._handler(ctx, {
    handles: ["source.a"],
    serviceSecret: "qa-follow-secret",
  });
  assert.equal(ingestionContexts[0].observedDisplayName, "Source A Live");
  assert.equal(
    ingestionContexts[0].observedDisplayNameUpdatedAt,
    refreshedSource.observedDisplayNameUpdatedAt,
  );

  const reactivated = await syncFollowingSnapshot._handler(ctx, {
    ...baseArgs,
    accounts: [
      { handle: "source.a", displayName: "   " },
      { handle: "source.new" },
      { handle: "source.gone" },
    ],
    snapshotComplete: true,
    rawItemCount: 3,
    malformedItemCount: 0,
    maxItems: 10,
  });
  assert.deepEqual(reactivated.activatedHandles, ["source.gone"]);
  const restored = tables.instagramSources.find((row) => row.handle === "source.gone");
  assert.equal(restored.active, true);
  assert.equal(typeof restored.lastSeenFollowingAt, "number");
  assert.equal(
    tables.instagramSources.find((row) => row.handle === "source.a").observedDisplayName,
    "Source A Live",
    "a blank display name must not clear the last complete observed value",
  );

  const completedState = tables.instagramFollowingSyncState.find(
    (row) => row.sourceHandle === "eventzeka",
  );
  assert.equal(completedState.status, "completed");
  assert.equal(completedState.snapshotComplete, true);
  assert.equal(typeof completedState.lastCompleteSyncAt, "number");
  const lastCompleteSyncAt = completedState.lastCompleteSyncAt;
  const sourceStateBeforeEmptySnapshot = tables.instagramSources.map((row) => ({
    handle: row.handle,
    active: row.active,
    observedDisplayName: row.observedDisplayName,
  }));

  const empty = await syncFollowingSnapshot._handler(ctx, {
    ...baseArgs,
    accounts: [],
    snapshotComplete: false,
    rawItemCount: 0,
    malformedItemCount: 0,
    maxItems: 10,
  });
  assert.equal(empty.complete, false);
  assert.deepEqual(
    tables.instagramSources.map((row) => ({
      handle: row.handle,
      active: row.active,
      observedDisplayName: row.observedDisplayName,
    })),
    sourceStateBeforeEmptySnapshot,
    "an empty provider snapshot must not change the active source registry",
  );
  const emptyState = tables.instagramFollowingSyncState.find(
    (row) => row.sourceHandle === "eventzeka",
  );
  assert.equal(emptyState.status, "partial");
  assert.equal(emptyState.snapshotComplete, false);
  assert.equal(emptyState.rawItemCount, 0);
  assert.equal(emptyState.validItemCount, 0);
  assert.equal(
    emptyState.lastCompleteSyncAt,
    lastCompleteSyncAt,
    "an empty snapshot must retain the last complete synchronization watermark",
  );
  const catalog = handle => {
    const venue = { _id: "venue-" + handle, instagramHandle: handle, normalizedInstagramHandle: handle,
      category: "bar", name: "Catalogue " + handle, location: "QA 14, Beograd", publicStatus: "published", scrapeActive: true };
    const identity = { kind: "provider_account", provider: "instagram", normalizedValue: handle, active: true, venueId: venue._id };
    tables.venues.push(venue);
    tables.venueIdentities.push(identity);
    return { venue, identity };
  };
  const { venue, identity } = catalog("new.bar");
  for (const patch of [{ publicStatus: "hidden" }, { category: "promoter" }, { location: "" },
    { scrapeActive: false }, { instagramHandle: "other" }]) {
    const original = { ...venue };
    Object.assign(venue, patch);
    assert.deepEqual(await initialInstagramSourceOwner(ctx, "new.bar"), { role: "unknown" });
    Object.assign(venue, original);
  }
  tables.venues.push({ ...venue, _id: "second-owner" });
  assert.deepEqual(await initialInstagramSourceOwner(ctx, "new.bar"), { role: "unknown" });
  tables.venues.pop();
  tables.venueIdentities.push({ ...identity, venueId: "different" });
  assert.deepEqual(await initialInstagramSourceOwner(ctx, "new.bar"), { role: "unknown" });
  tables.venueIdentities.pop();
  identity.active = false;
  assert.deepEqual(await initialInstagramSourceOwner(ctx, "new.bar"), { role: "unknown" });
  identity.active = true;
  catalog("source.a");
  catalog("source.new");
  discoveredSource.role = "promoter";
  catalog("later.bar");
  catalog("changed.bar");
  const scheduled = [];
  ctx.scheduler = { runAfter: async (_delay, _ref, args) => { scheduled.push(args); } };
  const handles = ["source.a", "source.new", "new.bar", ...Array.from({ length: 24 }, (_, i) => "blank." + i),
    "later.bar", "changed.bar"];
  await syncFollowingSnapshot._handler(ctx, { ...baseArgs, accounts: handles.map(handle => ({ handle })),
    snapshotComplete: true, rawItemCount: handles.length, malformedItemCount: 0, maxItems: 100 });
  const find = handle => tables.instagramSources.find(row => row.handle === handle);
  assert.equal(find("source.a").role, "unknown", "Existing role decisions remain unchanged.");
  assert.equal(find("source.new").role, "promoter");
  assert.equal(find("new.bar").role, "venue");
  assert.equal(find("new.bar").venueId, venue._id);
  assert.equal(find("blank.0").role, "unknown");
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ids.length, 2);
  find("changed.bar").updatedAt++;
  await bindDiscoveredOwners._handler(ctx, scheduled[0]);
  assert.equal(find("changed.bar").role, "unknown", "An intervening edit invalidates delayed ownership.");
  assert.equal(find("later.bar").venueId, "venue-later.bar");
  assert.equal(find("later.bar").role, "venue");
} finally {
  if (previousCronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = previousCronSecret;
}

console.log("Follow-discovery QA passed.");
