import assert from "node:assert/strict";
import {
  emptyTaste,
  mergeTaste,
  readTaste,
  tasteModel,
} from "../lib/taste/memory.ts";
import { discoverDeck } from "../lib/taste/deck.ts";
import { nextPlaces } from "../lib/taste/next.ts";
import {
  programmeKeys,
  artistProfile,
  venueCard,
} from "../lib/taste/profiles.ts";
import {
  claimGuestDiscoverSessions,
  discoverSessionStorageKey,
} from "../lib/discover/swipe-session.ts";
import { mine, update } from "../convex/outingTaste.ts";

const now = Date.parse("2026-12-14T23:30:00Z"),
  day = 86400000;
const id = (i) => String(i).padStart(32, "a");
const like = {
  id: "swipe:" + id(1),
  date: "2026-12-14",
  at: now - 5000,
  action: "like",
  keys: ["g:house", "v:" + id(2)],
};
const data = (...facts) => readTaste({ resetAt: 0, facts }, now);
const memory = data(like);
assert(tasteModel(memory, now).liked.has(id(1)));
const nextMorning = tasteModel(memory, Date.parse("2026-12-15T06:00:00Z"));
assert.equal(nextMorning.tonight.size, 0);
assert(nextMorning.history.get("g:house") > 0);
assert.equal(
  tasteModel(data({ ...like, date: "2026-12-20" }), now).tonight.size,
  0,
);
assert.equal(
  tasteModel(
    data(like, { ...like, id: "save:" + id(1), action: "save" }),
    now,
  ).tonight.get("g:house"),
  tasteModel(memory, now).tonight.get("g:house"),
);
const undone = mergeTaste(
  memory,
  data({ ...like, action: "undo", at: now, keys: [] }),
  now,
);
assert.equal(tasteModel(mergeTaste(undone, memory, now), now).tonight.size, 0);
assert.equal(
  mergeTaste({ resetAt: now, facts: [] }, memory, now).facts.length,
  0,
);
assert.equal(data({ ...like, keys: ["gps:44.8"] }).facts.length, 0);
assert.equal(
  data({ ...like, keys: ["a:foo"], latitude: 42 }).facts[0].latitude,
  undefined,
);
assert.equal(data({ ...like, at: now - 121 * day }).facts.length, 0);
const skip = { ...like, action: "skip" };
assert.equal(tasteModel(data(skip), now).history.size, 0);
assert(
  tasteModel(
    data(
      ...[1, 2, 3].map((i) => ({
        ...skip,
        id: "swipe:" + id(i),
        at: now - day * i,
      })),
    ),
    now,
  ).history.get("g:house") < 0,
);
const storage = new Map([
  [
    discoverSessionStorageKey(null),
    JSON.stringify({
      "2026-12-14": {
        choices: [
          {
            category: "club",
            eventId: id(1),
            decision: "like",
            autoSave: true,
          },
        ],
      },
    }),
  ],
]);
const claimed = claimGuestDiscoverSessions(
  {
    getItem: (k) => storage.get(k),
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  },
  "account",
);
assert(!claimed["2026-12-14"].choices[0].autoSave);
const events = Array.from({ length: 12 }, (_, i) => ({
  _id: id(i + 1),
  date: like.date,
  venue: "venue" + (i % 3),
  keys: [i === 3 ? "g:house" : "g:rock", "c:party"],
  popularity: i,
}));
assert.equal(
  discoverDeck(events, memory, now, undefined, 4)[0]._id,
  id(12),
  "The fifth swipe uses the popularity slot even when the deck is rebuilt.",
);
assert.notEqual(
  discoverDeck(events, memory, now, undefined, 1, events[0])[0].venue,
  events[0].venue,
  "The previous venue remains visible to the next ranking.",
);
const sorted = discoverDeck([...events, events[0]], memory, now);
assert.equal(sorted[0]._id, id(4));
assert.equal(sorted.length, events.length);
assert.notEqual(sorted[1].venue, sorted[0].venue);
assert.equal(discoverDeck(events, memory, now, id(3))[0]._id, id(3));
assert.equal(artistProfile(" @The_Act ").id, artistProfile("the_act").id);
assert.equal(venueCard("k17e6bhe8pb9kbs1wm2a6jy0y5897n7j", "wrong"), undefined);
for (const [id, handle, type] of [
  ["k17a8hsmtsfns08846rtrs16gn8c7frw", "agapepoollounge", "event-space"],
  ["k172shzpe5qrej18ya7fp85zf18c72vc", "bazeni_diamondgarden", "recreation"],
  ["k174sj0wgsgrt70smq94dgenth8c7ye2", "sipajnepitajkafana", "club"],
]) {
  assert.equal(venueCard(id, handle)?.type, type);
  assert.equal(venueCard(id, "unrelated"), undefined);
}
const taxonomy = {
  primaryCategory: "party",
  categories: ["party"],
  formats: ["dj-set"],
  genres: ["house"],
};
const keys = programmeKeys({ artists: ["Act", "Act"] }, taxonomy);
assert.equal(keys.filter((k) => k.startsWith("a:")).length, 1);
assert(keys.includes("g:house"));
const hours = {
  hoursSource: "manual",
  hoursTimezone: "Europe/Belgrade",
  hoursJson: JSON.stringify({
    source: "manual",
    version: 1,
    timezone: "Europe/Belgrade",
    generatedAt: "2025-11-01T00:00:00Z",
    weekly: Array.from({ length: 7 }, (_, day) => ({
      day,
      closed: false,
      windows: [{ day, start: "18:00", end: "04:00", spansNextDay: true }],
    })),
  }),
};
const origin = { latitude: 44.815, longitude: 20.46 };
const place = (i, time, venueType = "bar") => ({
  ...origin,
  latitude: origin.latitude + i * 0.0001,
  name: "spot" + i,
  id: id(i),
  venueType,
  hours,
  programmes: time
    ? [{ id: id(i + 10), date: like.date, title: "show", time, taxonomy, keys }]
    : [],
});
const prefs = {
  savedEventIds: new Set(),
  favoriteVenueIds: new Set(),
  genres: new Set(),
};
const ranked = (
  rows,
  memory = emptyTaste,
  source,
  mode = "nearby",
  routes = new Map(),
) => nextPlaces(rows, source, origin, mode, now, routes, prefs, memory);
assert.equal(ranked([place(1, "22:00-00:50")]).length, 0);
assert.equal(ranked([place(1, "22:00-01:01")]).length, 1);
assert.equal(
  ranked(
    [place(1, "22:00-01:01")],
    emptyTaste,
    undefined,
    "nearby",
    new Map([
      [id(1), { origin, mode: "foot", distance: 450, expiresAt: now + 60000 }],
    ]),
  ).length,
  0,
);
assert.equal(
  ranked(
    [place(1, "00:55-03:30")].map((p) => ({
      ...p,
      programmes: p.programmes.map((e) => ({ ...e, date: "2026-12-15" })),
    })),
  )[0].startsAt,
  now + 25 * 60000,
);
assert(!ranked([place(1, "19:00")])[0].event);
assert.equal(ranked([place(1, undefined, "club"), place(2)]).length, 1);
assert.equal(
  ranked(
    [place(1), place(2)],
    data({ id: "dismiss:" + id(1), at: now, action: "dismiss", keys: [] }),
  )[0].id,
  id(2),
);
assert.equal(
  ranked([place(1), place(2)], emptyTaste, {
    ...place(3),
    aliasVenueIds: [id(1)],
  })[0].id,
  id(2),
);
assert.equal(ranked([{ ...place(1), hours: undefined }]).length, 0);
assert.equal(
  ranked([place(1, "22:00-03:00")], data({ ...skip, id: "swipe:" + id(11) }))
    .length,
  0,
);
assert.equal(
  ranked(
    [place(1), place(2, "22:00-03:00")],
    data({ ...like, id: "swipe:" + id(12) }),
  )[0].explanation,
  "likeTonight",
);

const rows = new Map();
const ctx = (subject) => ({
  auth: { getUserIdentity: async () => (subject ? { subject } : null) },
  db: {
    query: () => ({
      withIndex: (_, cb) => ({
        unique: async () => rows.get(cb({ eq: (_, v) => v })),
      }),
    }),
    insert: async (_, r) => rows.set(r.owner, { ...r, _id: r.owner }),
    patch: async (id, fields) => Object.assign(rows.get(id), fields),
  },
});
const changes = JSON.stringify({
  resetAt: 0,
  facts: [{ ...like, at: Date.now() - 1000 }],
});
await assert.rejects(update._handler(ctx(null), { changes }));
await update._handler(ctx("A"), { changes });
assert.equal(JSON.parse(await mine._handler(ctx("A"), {})).facts.length, 1);
assert.equal(JSON.parse(await mine._handler(ctx("B"), {})).facts.length, 0);
await update._handler(ctx("A"), {
  changes: JSON.stringify({ resetAt: Date.now(), facts: [] }),
});
await update._handler(ctx("A"), { changes });
assert.equal(JSON.parse(await mine._handler(ctx("A"), {})).facts.length, 0);
console.log(
  "Outing QA passed: taste isolation, undo, resets, late arrivals, routes, dedupe, recommendations and overnight rollover.",
);
