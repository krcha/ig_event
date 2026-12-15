import assert from "node:assert/strict";
import {
  emptyTaste,
  mergeTaste,
  readTaste,
  tasteModel,
} from "../lib/taste/memory.ts";
import { eventOutingDate } from "../lib/venues/venue-open-now.ts";
import { discoverDeck } from "../lib/taste/deck.ts";
import venueRows from "../lib/taste/data/venues.ts";
import artistRows from "../lib/taste/data/artists.ts";
import { nextPlaces, placeKeys } from "../lib/taste/next.ts";
import {
  programmeKeys,
  programmeCredits,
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
const eventNight = (date,time,timeStatus="confirmed") => eventOutingDate({date, time, timeStatus});
assert.equal(eventNight("2026-12-15","00:30"),"2026-12-14");
assert.equal(eventNight("2026-12-15","06:59"),"2026-12-14");
assert.equal(eventNight("2026-12-15","07:00"),"2026-12-15");
assert.equal(eventNight("2026-12-15","00:30","unknown"),"2026-12-15");
assert.equal(eventNight("2026-10-25","02:30"),"2026-10-24");
assert.equal(eventNight("2026-03-29","03:30"),"2026-03-28");
const tomorrow = data({...like,date:eventNight("2026-12-15","21:00")});
for(const at of [now,now+1800000]) {
  const current = tasteModel(tomorrow,at);
  assert.equal(current.liked.size,0);
  assert.equal(current.tonight.size,0);
  assert.equal(current.history.size,0);
}
assert(tasteModel(tomorrow, Date.parse("2026-12-15T06:00:00Z")).liked.has(id(1)));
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
assert.equal(artistProfile("Nexie").id,artistProfile("@nexie_music").id);
assert.equal(artistProfile("Marko Nastić").id,artistProfile("@markonast").id);
assert(artistProfile("Nexie").card.genres.includes("house"));
assert(artistProfile("Nexie").card.similar.length);
assert.equal(artistProfile("Nexie").card.role,"dj");
for (const billing of [
  ["VALERON","@valeron_music","NEXIE","@nexie_music"],
  ["@valeron_music","VALERON","@nexie_music","NEXIE"],
]) {
  const credits = programmeCredits(billing);
  assert.deepEqual(credits.map(c => c.title),["VALERON (@valeron_music)","NEXIE (@nexie_music)"]);
  assert.equal(credits[1].card.role,"dj");
}
assert.equal(programmeCredits(["Ana", "@ana_live", "Ana (vokal)"]).length,3);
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
const twoLikes = data(like,{...like,id:"swipe:"+id(2)});
assert.equal(tasteModel(twoLikes,now).recent.get("g:house"),2);
const learning = [{...events[0],keys:["a:other"]},events[3]];
const mix = {...twoLikes, facts:[...twoLikes.facts,{...like,id:"swipe:"+id(3),keys:["a:other"],at:now-day,date:"2026-12-13"}]};
assert.equal(discoverDeck(learning,mix,now)[0]._id,id(4));
assert.equal(discoverDeck([events[9],events[0]],emptyTaste,now,undefined,8)[0]._id,id(1));
const monday = [1,2,3].map(i=>({...like,id:"swipe:"+id(i),at:now-7*day*i,date:new Date(Date.parse(like.date)-7*day*i).toISOString().slice(0,10)}));
const weighed = tasteModel(data(...monday),now).history.get("g:house");
assert(weighed > tasteModel(data(...monday.map(f=>({...f,date:"2026-12-01"}))),now).history.get("g:house"));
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
assert(programmeKeys({artists:["DJ Test Newcomer"]}, {...taxonomy,formats:[]}).includes("f:dj-set"));
assert(!programmeKeys({artists:["DJ Test Newcomer"]}, {...taxonomy,genres:[],formats:[]}).some(k => k.startsWith("g:")));
for (const [venueId, venue] of Object.entries(venueRows)) {
  const projected = programmeKeys({venueId,artists:["NEXIE","@nexie_music"]},taxonomy);
  const fromPlace = placeKeys({id:venueId,traits:venue.tags,venueType:venue.type});
  for(const keys of [projected,fromPlace]) {
    assert.equal(data({...like,keys}).facts.length,1,venueId);
    if(venue.tags?.includes("djNight")) assert(keys.includes("x:djnight"));
  }
}
for (const [artist,profile] of Object.entries(artistRows)) {
  for(const related of profile.similar ?? []) {
    assert(artistRows[related]);
    assert.notEqual(artist,related);
  }
}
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
const freshArea = [place(1),place(2),place(3,undefined,"pub")];
const usual = ranked(freshArea, emptyTaste,undefined,"same")[0];
const surprise = ranked(freshArea,emptyTaste,undefined,"different")[0];
assert.notEqual(usual.id, surprise.id);
assert.notEqual(usual.venueType, surprise.venueType);
assert(!ranked(freshArea,emptyTaste,undefined,"different").some(row=>row.id===usual.id));
assert.equal(ranked([usual],emptyTaste,undefined,"different").length,0);
const atThree = (venue) => nextPlaces([venue],undefined,origin,"nearby",Date.parse("2026-12-15T02:00:00Z"),new Map(),prefs,emptyTaste);
assert.equal(atThree(place(1,undefined,"restaurant/cafe")).length,0);
assert.equal(atThree({...place(1,undefined,"restaurant/cafe"),traits:["dance"]}).length,1);
assert.equal(ranked([place(1, "22:00-01:05"),place(2,"22:00-02:00")])[0].id,id(2));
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
