import assert from "node:assert/strict";

import { getDiscoverFeed, getPublicApprovedEvent } from "../convex/events.ts";
import { getPublicEventImageSource } from "../convex/mediaAssets.ts";
import { getPublicVenuePage } from "../convex/venues.ts";

const venue = {
  _id: "venue-public-grounding",
  _creationTime: 1,
  name: "Grounding Venue",
  instagramHandle: "grounding_venue",
  normalizedInstagramHandle: "grounding_venue",
  category: "club",
  isActive: true,
  publicStatus: "published",
  scrapeActive: true,
  createdAt: 1,
  updatedAt: 1,
};
const ungrounded = {
  _id: "event-ungrounded-approved",
  _creationTime: 1,
  title: "Ungrounded approved event",
  date: "2026-08-07",
  time: "20:00",
  venue: venue.name,
  venueId: venue._id,
  venueInstagramHandle: venue.instagramHandle,
  normalizedVenueInstagramHandle: venue.normalizedInstagramHandle,
  normalizedVenueIdentity: "grounding venue",
  artists: [],
  eventType: "music",
  imageUrl: "https://example.com/ungrounded.jpg",
  imageStorageId: "storage-ungrounded",
  status: "approved",
  promotionTier: "featured",
  promotionStart: "2026-08-01",
  promotionEnd: "2026-08-31",
  createdAt: 1,
  updatedAt: 1,
};

const legacyDetailCtx = {
  db: {
    normalizeId(table, id) {
      return table === "events" && id === ungrounded._id ? id : null;
    },
    async get(id) {
      if (id === ungrounded._id) return ungrounded;
      if (id === venue._id) return venue;
      return null;
    },
    query() {
      throw new Error("Legacy detail compatibility must not require grounding reads.");
    },
  },
};
const legacyDetail = await getPublicApprovedEvent._handler(legacyDetailCtx, {
  id: ungrounded._id,
});
assert.equal(
  legacyDetail?._id,
  ungrounded._id,
  "An approved legacy event exposed by the public calendar must retain a working detail page.",
);

const materializedPendingLegacy = {
  ...ungrounded,
  _id: "event-materialized-pending",
  publicationPolicyVersion: 1,
  publicationReason: "derived_state_refresh_deferred",
  publicationState: "pending_verification",
};
const materializedPendingCtx = {
  db: {
    normalizeId(table, id) {
      return table === "events" && id === materializedPendingLegacy._id ? id : null;
    },
    async get(id) {
      return id === materializedPendingLegacy._id ? materializedPendingLegacy : null;
    },
    query() {
      throw new Error("A non-publishable materialized row must fail before grounding reads.");
    },
  },
};
assert.equal(
  await getPublicApprovedEvent._handler(materializedPendingCtx, {
    id: materializedPendingLegacy._id,
  }),
  null,
  "Approved status must not bypass a current pending publication decision.",
);

const ungroundedEvidenceV2 = {
  ...ungrounded,
  _id: "event-ungrounded-evidence-v2",
  normalizedFieldsJson: JSON.stringify({ extractionContractVersion: "event_evidence_v2" }),
};
const evidenceV2DetailCtx = {
  db: {
    normalizeId(table, id) {
      return table === "events" && id === ungroundedEvidenceV2._id ? id : null;
    },
    async get(id) {
      return id === ungroundedEvidenceV2._id ? ungroundedEvidenceV2 : null;
    },
    query() {
      throw new Error("Incomplete evidence-v2 detail must fail before canonical source reads.");
    },
  },
};
assert.equal(
  await getPublicApprovedEvent._handler(evidenceV2DetailCtx, {
    id: ungroundedEvidenceV2._id,
  }),
  null,
  "An ungrounded evidence-v2 event detail must remain hidden.",
);

function indexBuilder() {
  const builder = {
    eq() {
      return builder;
    },
    gte() {
      return builder;
    },
    lte() {
      return builder;
    },
    lt() {
      return builder;
    },
  };
  return builder;
}

const venueCtx = {
  db: {
    normalizeId(table, id) {
      return table === "venues" && id === venue._id ? id : null;
    },
    async get(id) {
      return id === venue._id ? venue : null;
    },
    query(table) {
      assert.equal(table, "events");
      return {
        withIndex(index, configure) {
          configure(indexBuilder());
          const chain = {
            order() {
              return chain;
            },
            async take() {
              return index === "by_venueId_status_date" ? [ungrounded] : [];
            },
          };
          return chain;
        },
      };
    },
  },
};
const venuePage = await getPublicVenuePage._handler(venueCtx, {
  id: venue._id,
  today: "2026-08-06",
  upcomingLimit: 12,
  historyLimit: 12,
});
assert.deepEqual(venuePage.upcomingEvents, []);
assert.deepEqual(venuePage.historyEvents, []);

const discoverCtx = {
  db: {
    async get() {
      return null;
    },
    query(table) {
      if (
        table === "publicationMigrationState" ||
        table === "sourceOccurrenceTopologyEpoch" ||
        table === "eventDomainMigrationState"
      ) {
        return {
          withIndex(_index, configure) {
            configure(indexBuilder());
            return { async take() { return []; } };
          },
        };
      }
      assert.equal(table, "events");
      return {
        withIndex(index, configure) {
          configure(indexBuilder());
          return {
            async collect() {
              return index === "by_status_promotionTier"
                ? [materializedPendingLegacy]
                : [];
            },
            async take() {
              return index === "by_status_date" ? [materializedPendingLegacy] : [];
            },
          };
        },
      };
    },
  },
};
const discover = await getDiscoverFeed._handler(discoverCtx, { today: "2026-08-06" });
for (const group of Object.values(discover)) {
  assert.deepEqual(group, []);
}

{
  const today = "2026-08-06";
  const event = (id, fields) => ({ ...ungrounded, _id: id, title: id, date: today, promotionTier: undefined, ...fields });
  const promo = (id, fields) => event(id, { promotionTier: "promoted", ...fields });
  const prices = ["0", " Free ", "Besplatno", "Slobodan   ulaz", "Slobodne donacije", "DONACIJE"];
  const rows = [
    ...prices.map((ticketPrice, index) => event("free-" + index, { ticketPrice })),
    event("unspecified", {}), event("blank", { ticketPrice: "  " }), event("paid", { ticketPrice: "500 RSD" }),
    event("rejected", { ticketPrice: "0", status: "rejected" }),
    { ...materializedPendingLegacy, ticketPrice: "Free" },
    event("past-featured", { promotionTier: "featured", promotionPriority: 0, date: "2026-08-05" }),
    event("today-featured", { promotionTier: "featured", promotionEnd: today, ticketPrice: "0" }),
    promo("past-promoted", { date: "2026-08-05", promotionPriority: 0 }),
    promo("expired-window", { promotionEnd: "2026-08-05" }),
    promo("future-window", { promotionStart: "2026-08-07" }),
    promo("tomorrow", { date: "2026-08-07", title: "A" }),
    promo("z-title", { title: "Z" }),
    promo("tie-b", { title: "B" }),
    promo("tie-a", { title: "B" }),
    promo("second", { promotionPriority: 2, date: "2026-08-07" }),
    promo("first", { promotionPriority: 1, promotionStart: today }),
  ];
  for (const ordered of [rows, [...rows].reverse()]) {
    const ctx = { db: {
      async get(id) { return id === venue._id ? venue : null; },
      query(table) {
        if (table !== "events") return discoverCtx.db.query(table);
        return {
          withIndex(index, configure) {
            assert.ok(["by_status_promotionTier", "by_status_date"].includes(index));
            const filters = [];
            const q = {
              eq(field, value) { filters.push(row => row[field] === value); return q; },
              gte(field, value) { filters.push(row => row[field] >= value); return q; },
              lte(field, value) { filters.push(row => row[field] <= value); return q; },
            };
            configure(q);
            return {
              async take(limit) {
                assert.ok(limit > 0 && limit <= 121);
                return ordered.filter(row => filters.every(matches => matches(row))).slice(0, limit);
              },
            };
          },
        };
      },
    } };
    const feed = await getDiscoverFeed._handler(ctx, { today });
    const ids = group => feed[group].map(row => row._id);
    assert.deepEqual(ids("free"), prices.map((_, index) => "free-" + index), "Only explicit free and donation prices qualify.");
    assert.deepEqual(ids("featured"), ["today-featured"]);
    assert.deepEqual(ids("promoted"), ["first", "second", "tie-a", "tie-b", "z-title", "tomorrow"]);
    assert.ok(ids("tonight").includes("unspecified"), "An unknown price must not hide an otherwise visible event.");
    assert.ok(!ids("tonight").includes("today-featured"));
  }
}

let storageRead = false;
const mediaCtx = {
  db: {
    normalizeId(table, id) {
      return table === "events" && id === ungrounded._id ? id : null;
    },
    async get(id) {
      return id === ungrounded._id ? ungrounded : null;
    },
  },
  storage: {
    async getUrl() {
      storageRead = true;
      return "https://storage.example.com/ungrounded.jpg";
    },
  },
};
assert.deepEqual(
  await getPublicEventImageSource._handler(mediaCtx, { eventId: ungrounded._id }),
  { eventExists: false, kind: "none" },
);
assert.equal(storageRead, false, "Ungrounded image sources must fail before storage access.");

console.log("Public grounding surface QA passed: venue, discover, and media reads fail closed.");
