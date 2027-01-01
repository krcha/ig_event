import assert from "node:assert/strict";
import { programmeMonth } from "../lib/events/programme-month.ts";

import {
  getIngestionContextsByHandles,
  listLegacyVenueSourcesPage,
} from "../convex/instagramSources.ts";
import {
  buildConvexVenueSnapshot,
  getPublicVenueResolverSnapshot,
  resolveVenueClaimsForWrite,
  resolveVenueForWrite,
  resolveVenueFromSnapshot,
} from "../convex/venueResolver.ts";
import { syncVenueRecordIdentities } from "../convex/venueIdentities.ts";
import {
  getPublicVenuePage,
  listPublicVenueDirectory,
  listPublicProgrammeCities,
  listPublicCompassVenues,
  listPublicVenueFields,
  listPublicVenueFieldsByIds,
  listScrapeActiveVenues,
  updateVenue,
} from "../convex/venues.ts";
import {
  getPublicApprovedEventHandler,
  listPublicCalendarEventsWindowPaginatedHandler,
  listPublicCalendarOverviewRowsPaginatedHandler,
  listPublicRecommendationWindowPaginatedHandler,
} from "../convex/eventDomain/publicReads.ts";
import {
  buildPendingModerationVenueResolver,
  prepareHumanApprovalCandidate,
  prepareHumanApprovalCandidateFromVenueResolver,
} from "../convex/eventDomain/moderationVenue.ts";
import { buildPublicCalendarOverviewPage } from "../lib/events/public-calendar-overview-types.ts";
import { listWindow as previousOverview } from "../convex/publicCalendarOverviewAction.ts";
import { getFunctionName } from "convex/server";
import { performerSearchOccurrence, projectPublicEvent } from "../convex/publicEventProjection.ts";
import { getDisplayEventTime, resolveEventTimeProvenance } from "../lib/events/event-time.ts";
import { getEventDiscoveryTaxonomy, EVENT_DISCOVERY_VERSION } from "../lib/taxonomy/event-discovery.ts";
import { PERFORMER_GENRE_RESEARCH_VERSION } from "../lib/taxonomy/performer-genre-research.ts";
import {
  listFavoriteVenues,
  listSavedEvents,
  toggleFavoriteVenue,
} from "../convex/users.ts";
import { normalizeVenueComparableText } from "../lib/pipeline/venue-normalization.ts";

const previousSecret = process.env.CRON_SECRET;
const serviceSecret = "qa-promoter-backend-secret";
process.env.CRON_SECRET = serviceSecret;

function venue(id, overrides = {}) {
  return {
    _id: id,
    _creationTime: 1,
    aliases: [],
    category: "club",
    createdAt: 1,
    instagramHandle: id.replaceAll("-", "_"),
    normalizedInstagramHandle: id.replaceAll("-", "_"),
    latitude: 44.81,
    location: "Existing physical address",
    longitude: 20.46,
    name: `Place ${id}`,
    publicStatus: "published",
    scrapeActive: true,
    updatedAt: 1,
    ...overrides,
  };
}

function identity(id, owner, kind, rawValue, overrides = {}) {
  return {
    _id: id,
    _creationTime: 1,
    active: true,
    createdAt: 1,
    kind,
    normalizedValue: kind === "provider_account"
      ? rawValue.toLowerCase() : normalizeVenueComparableText(rawValue),
    rawValue,
    source: "manual",
    updatedAt: 1,
    venueId: owner,
    ...(kind === "provider_account" ? { provider: "instagram" } : {}),
    ...overrides,
  };
}

function fixture(initial = {}, { subject = null, writable = [] } = {}) {
  const tables = {
    events: [],
    eventDomainMigrationState: [],
    favoriteVenues: [],
    instagramSources: [],
    publicationMigrationState: [],
    savedEventMigrationState: [],
    savedEvents: [],
    sourceOccurrences: [],
    sourceOccurrenceTopologyEpoch: [],
    users: [],
    userSavedEvents: [],
    venueAuditLog: [],
    venueIdentities: [],
    venues: [],
    ...structuredClone(initial),
  };
  const reads = [];
  const writes = [];
  let nextId = 0;
  const locate = (id) => Object.entries(tables)
    .map(([table, rows]) => ({ table, row: rows.find((candidate) => candidate._id === id) }))
    .find(({ row }) => row);
  const ctx = {
    auth: { async getUserIdentity() { return subject ? { subject } : null; } },
    scheduler: { async runAfter(...args) { writes.push({ scheduled: args }); } },
    db: {
      normalizeId(table, id) { return tables[table].some((row) => row._id === id) ? id : null; },
      async get(id) {
        reads.push({ id, operation: "get" });
        return structuredClone(locate(id)?.row ?? null);
      },
      async insert(table, value) {
        assert.ok(writable.includes(table), `Unexpected ${table} insert`);
        const row = { _id: `${table}-generated-${++nextId}`, _creationTime: 1, ...structuredClone(value) };
        tables[table].push(row);
        writes.push({ operation: "insert", table, row: structuredClone(row) });
        return row._id;
      },
      async patch(id, patch) {
        const found = locate(id);
        assert.ok(found, `Missing patched row ${id}`);
        assert.ok(writable.includes(found.table), `Unexpected ${found.table} patch`);
        writes.push({ operation: "patch", table: found.table, id, patch: structuredClone(patch) });
        Object.assign(found.row, structuredClone(patch));
      },
      async delete(id) {
        const found = locate(id);
        assert.ok(found && writable.includes(found.table), `Unexpected delete ${id}`);
        writes.push({ operation: "delete", table: found.table, id });
        tables[found.table] = tables[found.table].filter((row) => row._id !== id);
      },
      query(table) {
        assert.ok(Object.hasOwn(tables, table), `Unexpected query table ${table}`);
        const predicates = [];
        let index;
        let descending = false;
        const q = {};
        for (const [name, compare] of Object.entries({
          eq: (left, right) => left === right,
          gte: (left, right) => left >= right,
          gt: (left, right) => left > right,
          lte: (left, right) => left <= right,
          lt: (left, right) => left < right,
        })) {
          q[name] = (field, value) => {
            predicates.push((row) => compare(row[field], value));
            return q;
          };
        }
        const rows = () => {
          const selected = tables[table].filter((row) => predicates.every((predicate) => predicate(row)));
          return structuredClone(descending ? [...selected].reverse() : selected);
        };
        const chain = {
          withIndex(name, configure) { index = name; configure?.(q); return chain; },
          order(direction) { descending = direction === "desc"; return chain; },
          async *[Symbol.asyncIterator]() {
            for (const row of rows()) {
              reads.push({ table, index, operation: "iterate", id: row._id });
              yield row;
            }
          },
          async take(limit) {
            assert.ok(Number.isSafeInteger(limit) && limit > 0, "Reads require an explicit positive bound");
            reads.push({ table, index, operation: "take", limit });
            return rows().slice(0, limit);
          },
          async unique() {
            const selected = rows();
            assert.ok(selected.length <= 1, `Nonunique ${table} query`);
            reads.push({ table, index, operation: "unique" });
            return selected[0] ?? null;
          },
          async first() { reads.push({ table, index, operation: "first" }); return rows()[0] ?? null; },
          async paginate({ cursor, numItems }) {
            assert.ok(Number.isSafeInteger(numItems) && numItems > 0);
            reads.push({ table, index, operation: "paginate", limit: numItems });
            const selected = rows();
            const offset = Number(cursor ?? 0);
            return {
              continueCursor: String(Math.min(selected.length, offset + numItems)),
              isDone: offset + numItems >= selected.length,
              page: selected.slice(offset, offset + numItems),
            };
          },
        };
        return chain;
      },
    },
  };
  return { ctx, reads, tables, writes };
}

try {
  const physical = venue("physical");
  const organizer = venue("organizer", {
    aliases: ["Series Alias"], category: "promoter", name: "Series Organizer",
  });
  const hiddenOrganizer = venue("hidden-organizer", {
    category: "promoter", name: "Hidden Organizer", publicStatus: "hidden",
  });
  const pendingOrganizer = venue("pending-organizer", {
    category: "promoter", name: "Pending Organizer", publicStatus: "pending",
  });

  for (const [label, candidate, source, expected] of [
    ["legacy venue role", organizer, { role: "venue", active: true }, "promoter"],
    ["unknown discovered role", organizer, { role: "unknown", active: true }, "promoter"],
    ["paused explicit source", organizer, { role: "venue", active: false }, "unknown"],
    ["explicit promoter", physical, { role: "promoter", active: true }, "promoter"],
    ["published physical account", physical, { role: "unknown", active: true }, "venue"],
    ["hidden physical account", { ...physical, publicStatus: "hidden" }, { role: "unknown", active: true }, "unknown"],
    ["legacy active promoter", organizer, null, "promoter"],
    ["legacy paused promoter", { ...organizer, scrapeActive: false }, null, "unknown"],
  ]) {
    const context = fixture({
      venues: [candidate],
      instagramSources: source ? [{ _id: "source", handle: candidate.instagramHandle, ...source }] : [],
    });
    const [result] = await getIngestionContextsByHandles._handler(context.ctx, {
      handles: [candidate.instagramHandle], serviceSecret,
    });
    assert.equal(result.role, expected, label);
    assert.equal(context.writes.length, 0, "Role projection must not rewrite source records");
  }
  const legacy = fixture({ venues: [organizer, physical] });
  const legacySources = await listLegacyVenueSourcesPage._handler(legacy.ctx, {
    paginationOpts: { cursor: null, numItems: 25 }, serviceSecret,
  });
  assert.equal(legacySources.page.find((source) => source.handle === organizer.instagramHandle).role, "promoter");
  assert.equal(legacySources.page.find((source) => source.handle === organizer.instagramHandle).venueId, undefined);
  assert.equal(legacySources.page.find((source) => source.handle === physical.instagramHandle).venueId, physical._id);

  const venues = [physical, organizer, hiddenOrganizer, pendingOrganizer];
  const identities = [
    identity("organizer-name", organizer._id, "canonical_name", organizer.name),
    identity("organizer-alias", organizer._id, "alias", organizer.aliases[0]),
    identity("organizer-history", organizer._id, "historical_alias", "Former Series"),
    identity("organizer-provider", organizer._id, "provider_account", "series_secondary"),
    identity("organizer-handle", organizer._id, "provider_account", organizer.instagramHandle),
    identity("physical-name", physical._id, "canonical_name", physical.name),
    identity("misleading-provider", physical._id, "provider_account", organizer.instagramHandle),
    identity("hidden-name", hiddenOrganizer._id, "canonical_name", hiddenOrganizer.name),
    identity("pending-name", pendingOrganizer._id, "canonical_name", pendingOrganizer.name),
  ];
  const excludedClaims = [organizer.name, organizer.aliases[0], "Former Series", "series_secondary", organizer.instagramHandle,
    hiddenOrganizer.name, pendingOrganizer.name];
  const snapshot = buildConvexVenueSnapshot(venues, identities, { includePending: true });
  assert.deepEqual([...snapshot.venueById.keys()], [physical._id]);
  for (const claim of excludedClaims) {
    const result = resolveVenueFromSnapshot(snapshot, claim);
    assert.equal(result.resolution.status, "unresolved", `${claim} must not resolve as a physical place`);
    assert.equal(result.excludedVenueClaim, true, `${claim} must not survive as a proposed venue`);
    assert.equal(result.resolution.proposedName, undefined);
  }
  const resolverFixture = fixture({
    venues, venueIdentities: identities,
    eventDomainMigrationState: [{
      _id: "identity-migration", key: "venue-identities-v1", completedAt: 1, mismatchCount: 0, errorCount: 0,
    }],
  });
  const publicSnapshot = await getPublicVenueResolverSnapshot._handler(resolverFixture.ctx, { serviceSecret });
  assert.deepEqual(publicSnapshot.venues.map((row) => row.id), [physical._id]);
  assert.ok(publicSnapshot.identities.every((row) => row.value !== organizer.instagramHandle),
    "A promoter handle cannot remain a secondary provider identity for another physical venue");
  for (const claim of excludedClaims) assert.ok(publicSnapshot.excludedVenueClaims.includes(claim));
  const indexedResults = await resolveVenueClaimsForWrite(resolverFixture.ctx, [...excludedClaims, physical.name]);
  for (const claim of excludedClaims) {
    assert.equal(indexedResults.get(claim).lookupMode, "indexed_identity");
    assert.equal(indexedResults.get(claim).excludedVenueClaim, true);
    assert.equal(indexedResults.get(claim).resolution.status, "unresolved");
    const single = await resolveVenueForWrite(resolverFixture.ctx, claim, { includePending: true });
    assert.equal(single.excludedVenueClaim, true);
  }
  assert.equal(indexedResults.get(physical.name).venueFields.venueId, physical._id);

  async function referencedFixture(category = "club") {
    const candidate = { ...physical, category };
    const context = fixture({
      venues: [candidate],
      events: [{ _id: "protected-event", venueId: candidate._id, status: "approved", venue: candidate.name, updatedAt: 7 }],
      sourceOccurrences: [{ _id: "protected-occurrence", venueId: candidate._id, factsJson: "immutable source facts", updatedAt: 8 }],
    }, { writable: ["venues", "venueIdentities"] });
    await syncVenueRecordIdentities(context.ctx, candidate);
    context.writes.length = 0;
    return context;
  }
  const transition = await referencedFixture();
  const originalFacts = structuredClone({ events: transition.tables.events, occurrences: transition.tables.sourceOccurrences });
  const beforeVenue = structuredClone(transition.tables.venues[0]);
  const changed = await updateVenue._handler(transition.ctx, {
    id: physical._id, expectedUpdatedAt: beforeVenue.updatedAt, patch: { category: "promoter" }, serviceSecret,
  });
  assert.equal(changed.updated, true);
  assert.deepEqual(transition.tables.venues[0], { ...beforeVenue, category: "promoter", updatedAt: changed.updatedAt });
  assert.deepEqual({ events: transition.tables.events, occurrences: transition.tables.sourceOccurrences }, originalFacts);
  assert.ok(transition.writes.every((write) => ["venues", "venueIdentities"].includes(write.table)),
    "Classifying a referenced promoter must never rewrite or refresh event facts");
  for (const patch of [
    { category: "promoter", location: "Changed address" },
    { category: "promoter", latitude: 44.9 },
    { category: "promoter", longitude: 20.5 },
    { category: "promoter", instagramHandle: "different_account" },
    { category: "bar" },
  ]) {
    const blocked = await referencedFixture(patch.category === "bar" ? "promoter" : "club");
    const before = structuredClone(blocked.tables);
    await assert.rejects(updateVenue._handler(blocked.ctx, {
      id: physical._id, patch, serviceSecret,
    }), /bounded venue-rebind migration/u);
    assert.deepEqual(blocked.tables, before, "A rejected mixed physical edit must be atomic");
    assert.equal(blocked.writes.length, 0);
  }

  const publicFixture = fixture({ venues });
  for (const query of [listPublicVenueFields, listPublicVenueDirectory, listPublicCompassVenues]) {
    const rows = await query._handler(publicFixture.ctx, { today: "2026-10-18" });
    assert.deepEqual(rows.map((row) => row._id), [physical._id]);
  }
  const byIds = await listPublicVenueFieldsByIds._handler(publicFixture.ctx, { ids: venues.map((row) => row._id) });
  assert.deepEqual(byIds.map((row) => row._id), [physical._id]);
  for (const candidate of [organizer, hiddenOrganizer, pendingOrganizer]) {
    assert.equal(await getPublicVenuePage._handler(publicFixture.ctx, {
      id: candidate._id, today: "2026-10-18",
    }), null, "Promoters do not expose physical-place profiles");
  }
  const scrapeRows = await listScrapeActiveVenues._handler(publicFixture.ctx, { serviceSecret });
  assert.ok(scrapeRows.some((row) => row._id === organizer._id), "Promoter classification must preserve scraping activation");

  const event = (id, linkedVenue, overrides = {}) => ({
    _id: id, _creationTime: 1, artists: [], createdAt: 1, date: "2026-10-18", eventType: "nightlife",
    instagramPostId: `post-${id}`, instagramPostUrl: `https://www.instagram.com/p/${id}/`,
    sourceCaption: "Actual source caption", status: "approved", time: "22:00", title: `Actual title ${id}`, updatedAt: 1,
    venue: "Actual source venue name", venueCategory: linkedVenue.category, venueId: linkedVenue._id,
    venueInstagramHandle: linkedVenue.instagramHandle, venueLatitude: linkedVenue.latitude,
    venueLocation: linkedVenue.location, venueLongitude: linkedVenue.longitude,
    publicationPolicyVersion: 1, publicationReason: "canonical_source_grounding_verified", publicationState: "publishable",
    ...overrides,
  });
  const promoterEvent = event("promoter-event", organizer);
  {
    const events = Array.from({ length: 12 }, (_, i) => {
      const row = event(`preview-${i}`, physical, {
        time: `${11 + i}:30`, humanReviewedLegacySourcePolicyVersion: 1, reviewedAt: 1,
        reviewedBy: "qa-operator", moderationNote: "Reviewed against original Instagram source.",
        sourcePostedAt: "2026-10-01T12:00:00.000Z",
      });
      row.normalizedFieldsJson = JSON.stringify({
        sourceGroundingVersion: 4, sourceGroundingEvidence: "instagram_caption",
        sourceGroundingSourceKind: "caption", sourceGroundingSourceCaption: row.sourceCaption,
        sourceGroundingInstagramPostId: row.instagramPostId, sourceGroundingInstagramPostUrl: row.instagramPostUrl,
        sourceGroundingInstagramHandle: physical.instagramHandle, humanReviewedLegacySourcePolicyVersion: 1,
        normalizedIsValid: true, titleUsedFallback: false, dateSuspiciousYear: false,
        title: row.title, normalizedDate: row.date, time: row.time,
      });
      return row;
    });
    const preview = fixture({ venues: [physical], events: [...events].reverse(),
      scrapedPosts: events.map(row => ({
        _id: `source-${row._id}`, handle: physical.instagramHandle, username: physical.instagramHandle,
        postId: row.instagramPostId, instagramPostUrl: row.instagramPostUrl,
        caption: row.sourceCaption, postedAt: row.sourcePostedAt,
      })),
    });
    const getPreview = () => getPublicVenuePage._handler(preview.ctx, {
      id: physical._id, today: events[0].date, upcomingLimit: 1, historyLimit: 1,
    });
    assert.deepEqual((await getPreview()).upcomingEvents.map(row => row._id), ["preview-0"]);
    assert.equal(preview.reads.filter(read => read.table === "scrapedPosts").length, 1,
      "An eligible first preview must not read the other eleven source posts.");
    preview.tables.scrapedPosts[0].caption = "Changed after initial read";
    assert.deepEqual((await getPreview()).upcomingEvents.map(row => row._id), ["preview-1"]);
  }
  const promoterNamedEvent = event("promoter-named-event", organizer, { venue: organizer.name });
  const physicalEvent = event("physical-event", physical, {
    venueLocation: "Belgrade", venueLatitude: 44.5, venueLongitude: 20.1,
  });
  const withoutLocation = projectPublicEvent(physicalEvent, true, {
    ...physical, location: undefined, latitude: undefined, longitude: undefined,
  });
  for (const key of ["venueLocation", "venueLatitude", "venueLongitude"]) {
    assert.equal(withoutLocation[key], undefined, "Removed location details must not reappear from the original event");
    assert.equal(projectPublicEvent(physicalEvent, false, physical)[key], undefined, "Private locations stay hidden");
  }
  const hiddenEvent = event("hidden-event", hiddenOrganizer);
  const moderationResolver = buildPendingModerationVenueResolver(venues, identities);
  for (const claim of [organizer.name, organizer.aliases[0], `@${organizer.instagramHandle}`]) {
    const sourceEvent = { ...promoterNamedEvent, venue: claim, status: "pending" };
    const original = structuredClone(sourceEvent);
    const prepared = prepareHumanApprovalCandidateFromVenueResolver(sourceEvent, moderationResolver);
    assert.equal(prepared.candidate.venueId, undefined, "Pending moderation cannot restore a linked promoter as a place");
    assert.equal(prepared.candidate.venueLatitude, undefined);
    assert.equal(prepared.candidate.venue, claim, "Moderator preparation preserves the original source claim");
    const asynchronous = await prepareHumanApprovalCandidate(resolverFixture.ctx, sourceEvent);
    assert.equal(asynchronous.candidate.venueId, undefined, "Approval preparation clears stale promoter bindings");
    assert.equal(asynchronous.candidate.venueLatitude, undefined);
    assert.equal(asynchronous.candidate.venue, claim);
    const projected = projectPublicEvent(sourceEvent, false, organizer);
    assert.equal(projected.venue, "Venue to be announced");
    assert.equal(projected.sourceCaption, sourceEvent.sourceCaption);
    assert.equal(projectPublicEvent(sourceEvent, true, organizer).venueId, undefined,
      "A public organizer is still not a physical venue");
    assert.deepEqual(sourceEvent, original, "Role guards must not mutate stored source facts");
  }
  const physicalClaim = prepareHumanApprovalCandidateFromVenueResolver(
    { ...promoterEvent, venue: physical.name, status: "pending" }, moderationResolver,
  );
  assert.equal(physicalClaim.candidate.venueId, physical._id,
    "A stale organizer binding must not override a source-confirmed physical venue");
  const unresolvedPhysicalClaim = await prepareHumanApprovalCandidate(resolverFixture.ctx, {
    ...promoterEvent, status: "pending",
  });
  assert.equal(unresolvedPhysicalClaim.candidate.venue, promoterEvent.venue);
  assert.equal(unresolvedPhysicalClaim.candidate.venueId, undefined,
    "An unresolved physical label keeps its source text without the organizer's physical metadata");
  const materialized = fixture({
    venues, events: [promoterEvent, physicalEvent, hiddenEvent, promoterNamedEvent],
    publicationMigrationState: [{
      _id: "publication-migration", key: "materialized-publication-v1", policyVersion: 1,
      auditDone: true, auditDriftCount: 0, auditScannedCount: 3, auditStartedAt: 100,
      backfillDone: true, completedAt: 200, mismatchCount: 0, phase: "cutover_enabled",
      readCutoverEnabled: true, reviewedAt: 201, reviewedBy: "qa-operator", reviewNote: "Promoter visibility QA",
      scannedCount: 3, sourceTopologyEpoch: 7,
    }],
    sourceOccurrenceTopologyEpoch: [{ _id: "topology", key: "source-occurrence-topology-v1", currentEpoch: 7, verifiedEpoch: 7 }],
    eventDomainMigrationState: [{
      _id: "binding-migration", key: "event-venue-bindings-v1", completedAt: 1, errorCount: 0, isDone: true,
      mismatchCount: 0, quarantinedLineageMarkerCount: 0, scannedCount: 3, skippedCount: 0, unchangedCount: 3, updatedCount: 0,
    }],
  });
  const originalMaterializedFacts = structuredClone(materialized.tables);
  {
    const day = "2026-12-01";
    const a = venue("one", { location: "Ulica 1, Novi Sad", isActive: true });
    const b = venue("two", { location: "Ulica 2, Novi Sad" });
    const dense = fixture({
      ...originalMaterializedFacts, venues: [a, b],
      events: Array.from({ length: 10 }, (_, i) => event(`dense-${i}`, i < 6 ? a : b, { date: day })),
    });
    assert.deepEqual(await listPublicProgrammeCities._handler(dense.ctx, { month: "2026-12" }), ["novi-sad"]);
    assert.deepEqual(dense.reads.filter(read => read.table === "events").map(read => read.index), ["by_status_date"],
      "When the initial ten events qualify, do not read them again by venue.");
    const city = fixture({
      ...originalMaterializedFacts, venues: [a, b, physical],
      events: [
        ...Array.from({ length: 9 }, (_, i) => event(`item-${i}`, i < 6 ? a : b, { date: day })),
        event("previous-month", a, { date: "2026-11-30" }),
        event("following-month", b, { date: "2027-01-01" }),
        event("pending", b, { date: day, status: "pending" }),
        event("duplicate", b, { date: day, reviewedDuplicateOf: "item-3" }),
        event("hidden", b, { date: day, publicationState: "hidden" }),
        event("different-city", physical, { date: day }),
      ],
    });
    const choices = (month = "2026-12") => listPublicProgrammeCities._handler(city.ctx, { month });
    assert.deepEqual(await choices(), [], "Nine December events cannot combine with November or January");
    assert.deepEqual(await choices("2026-13"), []);
    city.tables.events.push(event("ten", b, { date: "2026-12-31" }));
    assert.deepEqual(await choices(), ["novi-sad"], "Exactly ten across venues in the same month qualifies");
    assert.deepEqual(await choices("2027-01"), [], "The count resets in January");
    city.tables.events.push(event("eleven", b, { date: "2026-12-31" }));
    assert.deepEqual(await choices(), ["novi-sad"]);
    assert.ok(!city.reads.some(read => read.id === "eleven"), "Stop when the city qualifies");
    const monthOf = query => programmeMonth(new URLSearchParams(query), new Date("2026-12-17T11:00:00Z"));
    assert.equal(monthOf("month=2027-01&day=2027-01-03&q=jazz&city=nis"), "2027-01");
    assert.equal(monthOf("date=2028-02-29"), "2028-02");
    assert.equal(monthOf("day=2027-01-31"), "2027-01");
    assert.equal(monthOf("month=2027-01&open=now"), "2026-12");
    assert.equal(monthOf("date=2027-02-29"), "2026-12");
  }
  const calendar = await listPublicCalendarEventsWindowPaginatedHandler(materialized.ctx, {
    fromDate: "2026-10-18", beforeDate: "2026-10-19", cursor: null,
  });
  assert.deepEqual(calendar.page.map((row) => row._id), [promoterEvent._id, physicalEvent._id, promoterNamedEvent._id],
    "Physical metadata exclusion must not hide lifecycle-public promoter events");
  const sanitized = calendar.page.find((row) => row._id === promoterEvent._id);
  for (const field of ["venueId", "venueCategory", "venueInstagramHandle", "venueLatitude", "venueLocation", "venueLongitude"]) {
    assert.equal(sanitized[field], undefined, `Promoter event must omit ${field}`);
  }
  for (const field of ["venue", "title", "time", "instagramPostId", "instagramPostUrl"]) {
    assert.equal(sanitized[field], promoterEvent[field], `Physical metadata exclusion must preserve ${field}`);
  }
  const current = calendar.page.find((row) => row._id === physicalEvent._id);
  assert.equal(current.venueLatitude, physical.latitude);
  assert.equal(current.venueLongitude, physical.longitude);
  assert.equal(current.venueLocation, physical.location);
  assert.equal(current.venue, physicalEvent.venue, "A location correction must preserve the source venue name");
  assert.equal(physicalEvent.venueLocation, "Belgrade");
  assert.equal(calendar.page.find((row) => row._id === promoterNamedEvent._id).venue, "Venue to be announced",
    "A linked promoter name must not appear as an event location");
  for (const candidate of [physical, organizer, hiddenOrganizer]) {
    assert.equal(materialized.reads.filter((read) => read.operation === "get" && read.id === candidate._id).length, 1,
      "A page must derive both lifecycle and physical metadata sets from the same unique venue read");
  }
  assert.deepEqual(materialized.tables, originalMaterializedFacts);
  assert.equal(materialized.writes.length, 0);

  const window = { fromDate: "2026-10-18", beforeDate: "2026-10-19", cursor: null };
  const live = { primaryCategory: "live", categories: ["live"], formats: ["concert"], genres: [] };
  const billed = [
    event("estimated", physical, { time: "21:00-23:00", timeStatus: "confirmed", timeSource: "caption" }),
    event("researched", physical, { time: "TBA" }),
    event("direct", physical),
    event("stale", physical, { title: "Kviz znanja", eventType: "event", timeStatus: "confirmed" }),
    promoterNamedEvent,
  ];
  billed[0].directorySearchCredits = { revision: billed[0].updatedAt, occurrence: performerSearchOccurrence(billed[0]), names: ["Darija Popović"] };
  billed[1].directorySearchCredits = { revision: billed[1].updatedAt - 1, occurrence: performerSearchOccurrence(billed[1]), names: ["Unconfirmed Name"] };
  const labels = ["estimated", "researched", "direct", "stale"].map((id) => ({
    _id: `label-${id}`, eventId: id, eventUpdatedAt: id === "stale" ? 0 : 1, version: EVENT_DISCOVERY_VERSION,
    taxonomy: id === "direct" ? { ...live, genres: ["pop"] } : live,
    auditJson: JSON.stringify({ estimatedGenres: ["rock"] }),
  }));
  const matches = [{ performer: "QA artist", genre: "jazz-blues", url: "https://example.org/bio", identityUrl: "https://example.org/artist" }];
  for (const mode of ["materialized", "compatibility"]) {
    const pageSize = mode === "materialized" ? 50 : 10;
    const hiddenRows = Array.from({ length: pageSize }, (_, index) =>
      event(`hidden-${index}`, hiddenOrganizer));
    const events = [...hiddenRows, ...billed, event("outside", physical, { date: window.beforeDate })]
      .map((row) => mode === "materialized" ? row : {
        ...row, publicationPolicyVersion: undefined, publicationState: undefined, publicationReason: undefined,
      });
    const comparison = fixture({
      ...(mode === "materialized" ? originalMaterializedFacts : {}), events, venues,
      eventDiscoveryLabels: labels,
      eventPerformerGenreResearch: [{
        _id: "verified", eventId: "researched", eventUpdatedAt: 1, version: PERFORMER_GENRE_RESEARCH_VERSION, matches,
      }],
    });
    const empty = await listPublicRecommendationWindowPaginatedHandler(comparison.ctx, window);
    assert.deepEqual(empty.page, []);
    assert.equal(empty.isDone, false);
    assert.equal(comparison.reads.filter(({ id }) => id === hiddenOrganizer._id).length, 1,
      "All hidden appearances at one venue share one eligibility read");
    assert.equal(comparison.reads.some(({ table }) => table === "eventDiscoveryLabels"), false);
    const page = await listPublicRecommendationWindowPaginatedHandler(comparison.ctx, { ...window, cursor: empty.continueCursor });
    assert.equal(page.isDone, true);
    assert.deepEqual(page.page.map(({ _id }) => _id), billed.map(({ _id }) => _id));
    assert.deepEqual(page.page.map(({ eventTaxonomy }) => eventTaxonomy.genres), [["rock"], ["jazz-blues"], ["pop"], [], []]);
    assert.deepEqual(page.page.map(({ genreEstimated }) => genreEstimated), [true, false, false, false, false]);
    assert.equal(page.page[3].eventTaxonomy.primaryCategory, "participate");
    assert.equal(page.page[0].time, "21:00–23:00");
    assert.equal(page.page[0].timeStatus, "confirmed");
    assert.equal("time" in page.page[1], false);
    assert.equal(page.page[3].timeStatus, "unknown", "Legacy times without provenance remain unknown");
    assert.deepEqual(comparison.reads.filter(({ operation }) => operation === "paginate").map(({ index, limit }) => [index, limit]),
      Array.from({ length: 2 }, () => [mode === "materialized" ? "by_publicationState_date" : "by_status_date", pageSize]));
    assert.equal(comparison.reads.filter(({ id }) => id === physical._id).length, 1,
      "Lifecycle and canonical display share the same physical venue read");
    assert.equal(comparison.reads.filter(({ table }) => table === "eventDiscoveryLabels").length, billed.length);
    assert.equal(comparison.reads.filter(({ table }) => table === "eventPerformerGenreResearch").length, 2,
      "Only current eligible music labels without a direct genre need a research read");

    const ordinary = await listPublicCalendarEventsWindowPaginatedHandler(comparison.ctx, {
      ...window, cursor: empty.continueCursor, includeEventTaxonomy: true, includePerformerGenreResearch: true,
    });
    assert.deepEqual(page.page, ordinary.page.map((row) => {
      const venue = row.venueId === physical._id ? physical.name : row.venue;
      const time = getDisplayEventTime(row.time);
      return {
        _id: row._id, title: row.title, venue, date: row.date, ...(time ? { time } : {}),
        ...(row.venueId ? { venueId: row.venueId } : {}),
        ...(row.performerGenreResearch?.sources.length ? { genreResearched: true } : {}),
        timeStatus: resolveEventTimeProvenance(row).status, status: row.status,
        artists: row.artists.slice(0,12), eventTaxonomy: getEventDiscoveryTaxonomy({ ...row, venue }), genreEstimated: Boolean(row.performerGenreResearch?.estimated),
      };
    }), "Compact rows must preserve exactly the public ranking inputs of the enriched calendar");
    const firstSearch = await listPublicCalendarOverviewRowsPaginatedHandler(comparison.ctx, window);
    assert.deepEqual(firstSearch, empty);
    const nextWindow = { ...window, cursor: empty.continueCursor };
    const searchPage = await listPublicCalendarOverviewRowsPaginatedHandler(comparison.ctx, nextWindow);
    for (const row of searchPage.page) {
      for (const forbidden of ["description", "sourceCaption", "instagramPostId", "normalizedFieldsJson", "hoursJson", "latitude", "_id"]) {
        assert.ok(!Object.hasOwn(row, forbidden), "Search rows retain only counter and matching fields");
      }
    }
    assert.equal(searchPage.page.some(row => row.performerSearchNames?.includes("Unconfirmed Name")), false);
    const approvedNameHits = searchPage.page.filter(row => row.performerSearchNames?.includes("Darija Popović"));
    assert.equal(approvedNameHits.length, mode === "materialized" ? 1 : 0);
    const publicCtx = {runQuery(ref, args) {
      const name = getFunctionName(ref);
      if (name === "events:listPublicCalendarEventsWindowPaginated") return listPublicCalendarEventsWindowPaginatedHandler(comparison.ctx, args);
      assert.equal(name, "venues:listPublicVenueFieldsByIds");
      return listPublicVenueFieldsByIds._handler(comparison.ctx, args);
    }};
    for (const filters of [{}, {q:"Darija Popovic"}, {q:"Unconfirmed Name"}, {q:physical.name}, {venue:"id:" + physical._id}]) {
      const old = await previousOverview._handler(publicCtx, { ...nextWindow, ...filters });
      const {page:groups,venues:venueOptions} = buildPublicCalendarOverviewPage(searchPage.page,filters);
      // The compact projection now retains the GPS-derived city when the
      // address lacks one. All other fields must match the legacy projection.
      const expectedVenues = old.venues.map(v => v.value === "id:" + physical._id
        ? { ...v, location: "Existing physical address, Beograd" } : v);
      assert.deepEqual({ ...searchPage, page:groups, venues:venueOptions }, { ...old, venues:expectedVenues });
    }
    assert.equal(comparison.writes.length, 0);
    await assert.rejects(() => listPublicRecommendationWindowPaginatedHandler(comparison.ctx, {
      fromDate: "2026-09-01", beforeDate: "2026-11-01",
    }), /date window/iu);
  }

  const compatibilityEvent = event("legacy-promoter-event", organizer, {
    publicationPolicyVersion: undefined, publicationState: undefined, publicationReason: undefined,
  });
  const compatibility = fixture({ venues: [organizer], events: [compatibilityEvent] });
  const detail = await getPublicApprovedEventHandler(compatibility.ctx, { id: compatibilityEvent._id });
  assert.ok(detail, "Legacy-compatible promoter event detail must remain visible");
  assert.equal(detail.venueLatitude, undefined);
  assert.equal(detail.venueId, undefined);
  assert.equal(detail.venue, compatibilityEvent.venue);
  assert.equal(detail.sourceCaption, compatibilityEvent.sourceCaption);
  const namedCompatibility = fixture({
    venues: [organizer], events: [{ ...compatibilityEvent, venue: organizer.aliases[0] }],
  });
  const namedDetail = await getPublicApprovedEventHandler(namedCompatibility.ctx, { id: compatibilityEvent._id });
  assert.equal(namedDetail.venue, "Venue to be announced", "Compatibility detail uses the same promoter location rule");

  const groundedSavedEvents = [compatibilityEvent, { ...compatibilityEvent, _id: "saved-named", venue: organizer.name }]
    .map((candidate) => ({
      ...candidate, humanReviewedLegacySourcePolicyVersion: 1, reviewedAt: 1, reviewedBy: "qa-operator",
      moderationNote: "Reviewed the original persisted Instagram source event.", sourcePostedAt: "2026-10-01T12:00:00.000Z",
      normalizedFieldsJson: JSON.stringify({
        sourceGroundingVersion: 4, sourceGroundingEvidence: "instagram_caption", sourceGroundingSourceKind: "caption",
        sourceGroundingSourceCaption: candidate.sourceCaption, sourceGroundingInstagramPostId: candidate.instagramPostId,
        sourceGroundingInstagramPostUrl: candidate.instagramPostUrl, sourceGroundingInstagramHandle: organizer.instagramHandle,
        humanReviewedLegacySourcePolicyVersion: 1, normalizedIsValid: true, titleUsedFallback: false,
        dateSuspiciousYear: false, title: candidate.title, normalizedDate: candidate.date, time: candidate.time,
      }),
    }));
  const saved = fixture({
    venues: [organizer], events: groundedSavedEvents,
    scrapedPosts: [{
      _id: "saved-source-post", handle: organizer.instagramHandle, username: organizer.instagramHandle,
      postId: compatibilityEvent.instagramPostId, instagramPostUrl: compatibilityEvent.instagramPostUrl,
      caption: compatibilityEvent.sourceCaption, postedAt: groundedSavedEvents[0].sourcePostedAt,
    }],
    savedEvents: [
      { _id: "saved-source-venue", userId: "qa-user", eventId: compatibilityEvent._id, createdAt: 1 },
      { _id: "saved-promoter-claim", userId: "qa-user", eventId: "saved-named", createdAt: 2 },
    ],
  }, { subject: "qa-user" });
  const library = await listSavedEvents._handler(saved.ctx, { userId: "qa-user" });
  assert.equal(library.savedEvents.find((row) => row._id === "saved-named").venue, "Venue to be announced");
  assert.equal(library.savedEvents.find((row) => row._id === compatibilityEvent._id).venue, compatibilityEvent.venue);
  assert.ok(library.savedEvents.every((row) => row.venueId === undefined && row.venueLatitude === undefined),
    "Saved event locations must omit promoter IDs and physical metadata too");
  assert.equal(saved.writes.length, 0);

  const favorites = fixture({
    venues: [physical, organizer],
    favoriteVenues: [
      { _id: "favorite-physical", userId: "qa-user", venueId: physical._id, createdAt: 1 },
      { _id: "favorite-promoter", userId: "qa-user", venueId: organizer._id, createdAt: 1 },
    ],
  }, { subject: "qa-user", writable: ["favoriteVenues"] });
  const favoriteList = await listFavoriteVenues._handler(favorites.ctx, { userId: "qa-user" });
  assert.deepEqual(favoriteList.favoriteVenueIds, [physical._id]);
  await assert.rejects(toggleFavoriteVenue._handler(favorites.ctx, {
    userId: "qa-user", venueId: organizer._id, favorite: true,
  }), /Venue not found/u);
  const removed = await toggleFavoriteVenue._handler(favorites.ctx, {
    userId: "qa-user", venueId: organizer._id, favorite: false,
  });
  assert.equal(removed.favorite, false, "A stale promoter favorite must remain removable");
  assert.deepEqual(favorites.tables.favoriteVenues.map((row) => row._id), ["favorite-physical"]);

  console.log("Promoter backend QA passed: source roles, resolver exclusions, bounded type transitions, physical directories, event visibility, and favorites.");
} finally {
  if (previousSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = previousSecret;
}
