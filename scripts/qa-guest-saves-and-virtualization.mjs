import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { Virtualizer } from "@tanstack/virtual-core";
import * as opening from "../lib/venues/venue-open-now.ts";
import * as swipe from "../lib/discover/swipe-session.ts";
import * as dates from "../lib/events/public-date.ts";
import * as guests from "../lib/user-library/guest-saved-events.ts";
import * as requests from "../lib/user-library/saved-events-client.ts";
import { nextEventsByVenue } from "../lib/user-library/next-venue-events.ts";
import { virtualListRange } from "../lib/events/virtual-list-range.ts";

class MemoryStorage {
  map = new Map();
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
  getItem(key) { return this.map.get(key) ?? null; }
  setItem(key, value) { this.map.set(key, value); }
  removeItem(key) { this.map.delete(key); }
}
const event = id => ({ _id: id, title: `Event ${id}`, date: "2099-11-01", venue: "Venue", eventType: "live", time: "21:00" });
const success = id => ({ success: true, saved: true, eventId: id, event: event(id), authenticationRequired: false, error: null });
{
  const venues = [{ _id: "a", name: "Balcony" }, { _id: "b", name: "Balcony" }, { _id: "c", name: "Hall" }];
  const events = [
    { _id: "later", venueId: "a", venue: "Balcony", time: "21:00" },
    { _id: "earlier", venueId: "b", venue: "Balcony", time: "19:00" },
    { _id: "ambiguous", venue: "Balcony", time: "17:00" },
    { _id: "rejected", venueId: "a", venue: "Balcony", time: "18:00", status: "rejected" },
    { _id: "first", venueId: "a", venue: "Balcony", time: "20:00" },
    { _id: "legacy", venue: "Hall", time: "19:00" },
  ];
  const next = nextEventsByVenue(venues, events, (a, b) => a.time.localeCompare(b.time));
  assert.deepEqual(venues.map(v => next.get(v._id)?._id), ["first", "earlier", "legacy"]);
  assert.equal(nextEventsByVenue(venues.slice(0, 1), events.slice(1, 3), () => 0).has("a"), false);
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

{
  const storage = new MemoryStorage();
  storage.setItem("other-app", "keep");
  storage.setItem(guests.GUEST_SAVED_EVENT_PREFIX + "broken", "{bad");
  assert.deepEqual(guests.readGuestSavedEvents(storage), []);
  guests.writeGuestSavedEvent(storage, "one", true, { ...event("one"), rawExtractionJson: "PRIVATE", sourceCaption: "SOURCE" });
  guests.writeGuestSavedEvent(storage, "two", true, event("two"));
  assert.equal(guests.readGuestSavedEvents(storage).length, 2, "Independent event keys survive other-tab saves.");
  assert.doesNotMatch(storage.getItem(guests.GUEST_SAVED_EVENT_PREFIX + "one"), /PRIVATE|SOURCE/);
  const unknown = guests.guestEventSnapshot({ ...event("unknown"), timeStatus: "unknown", displayTimeStart: "21:00" });
  assert.equal(unknown.time, undefined); assert.equal(unknown.displayTimeStart, undefined);
  guests.writeGuestSavedEvent(storage, "one", false);
  assert.deepEqual(guests.readGuestSavedEvents(storage).map(x => x.event._id), ["two"]);
  assert.equal(storage.getItem("other-app"), "keep");
  assert.throws(() => guests.writeGuestSavedEvent(storage, "../invalid", true, event("../invalid")));
}
{
  const storage = new MemoryStorage();
  for (const id of ["one", "two", "three", "four", "five"]) guests.writeGuestSavedEvent(storage, id, true, event(id));
  let inFlight = 0, peak = 0;
  const result = await guests.syncGuestSavedEvents(storage, "A", async id => {
    inFlight++; peak = Math.max(peak, inFlight); await new Promise(r => setTimeout(r, 1)); inFlight--;
    return id === "two" ? requests.failedSavedEventResult(id, "offline") : success(id);
  }, () => true);
  assert.equal(peak, 3); assert.deepEqual(result.failedEventIds, ["two"]);
  assert.equal(guests.readGuestSavedEvents(storage, "A").length, 1);
  assert.equal(guests.readGuestSavedEvents(storage).length, 0, "Claimed account saves do not leak to a signed-out/shared session.");
  let otherCalls = 0;
  await guests.syncGuestSavedEvents(storage, "B", async id => { otherCalls++; return success(id); }, () => true);
  assert.equal(otherCalls, 0, "A failed account-A import must never be claimed by account B.");
  await guests.syncGuestSavedEvents(storage, "A", async id => success(id), () => true);
  assert.equal(guests.readGuestSavedEvents(storage, "A").length, 0, "Retry imports only failed records.");
}
{
  const storage = new MemoryStorage(); guests.writeGuestSavedEvent(storage, "one", true, event("one"));
  const wait = deferred();
  const sync = guests.syncGuestSavedEvents(storage, "A", () => wait.promise, () => true);
  guests.writeGuestSavedEvent(storage, "one", true, { ...event("one"), title: "Newer selection" });
  wait.resolve(success("one")); await sync;
  assert.equal(guests.readGuestSavedEvents(storage)[0].event.title, "Newer selection", "A late import must not delete a newer same-ID save.");
  let owner = "A"; const wait2 = deferred();
  const sync2 = guests.syncGuestSavedEvents(storage, "A", () => wait2.promise, () => owner === "A");
  owner = "B"; wait2.resolve(success("one")); await sync2;
  assert.equal(guests.readGuestSavedEvents(storage, "A").length, 1, "An account switch fences a late response and retains an idempotent retry.");
}

function providerHarness(storage, transport, initial = { isLoaded: true, isSignedIn: false, userId: null }, discoverEvents, live = {}) {
  let identity = initial, slots = [], cursor = 0, dirty = true, effects = [], snapshot, selections;
  let mobileActive = true;
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const hooks = {
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    createContext: () => ({ Provider: "provider" }), useContext: () => snapshot,
    useState(initial) {
      const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], value => { const next = typeof value === "function" ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true; } }];
    },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useMemo(make, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, value: make() }; return slots[i].value; },
    useCallback(callback, deps) { return hooks.useMemo(() => callback, deps); },
    useEffect(callback, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: callback() }; }); },
  };
  const jsx = (_type, props) => { if (props.value) snapshot = props.value; return { props }; };
  const mod = { exports: {} }, listeners = new Set();
  const compiled = ts.transpileModule(readFileSync("components/providers/user-library-provider.tsx", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = {
    localStorage: storage, window: { setInterval: () => 1, clearInterval() {}, localStorage: storage, addEventListener: (_name, fn) => listeners.add(fn), removeEventListener: (_name, fn) => listeners.delete(fn) },
    Set, Map, Date, Promise, fetch: transport,
    require(name) {
      if (name === "react") return hooks;
      if (name.endsWith("plan-feedback")) return { PlanFeedback: "feedback" };
      if (name.endsWith("live-plans")) return { LivePlans: class {
        snapshot = () => ({days: live.days ?? [], pending: new Set(), ready: true});
        serverSnapshot = this.snapshot;
        mount() {}
        find(date) { return live.days?.find(day => day.date === date); }
        route(id, saved, date) { return live.route?.(id, saved, date); }
      } };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name.endsWith("public-date")) return dates;
      if (name.endsWith("swipe-session")) return swipe;
      if (name === "@/lib/venues/venue-open-now") return opening;
      if (name.endsWith("taste-provider")) {
        const store={record(){}};
        return {useTasteStore:()=>store,useTaste:()=>store,TasteProvider:"taste"};
      }
      if(name.endsWith("travel-client")) return { sendTravelMeasurement(){} };
      if (name.endsWith("user-library-provider")) return { useUserLibrary: () => snapshot };
      if (name.endsWith("guest-saved-events")) return guests;
      if (name.endsWith("saved-events-client")) return { ...requests, requestSavedEventState: (id, saved) => requests.requestSavedEventState(id, saved, transport) };
      if (name.endsWith("use-require-auth")) return { useRequireAuth: () => identity };
      throw Error(`Unexpected provider import ${name}`);
    },
  };
  runInNewContext(compiled + "\nexports.TestProvider = LibraryStateProvider;", { ...context, exports: mod.exports });
  const discover = {};
  if (discoverEvents) {
    const source = readFileSync("components/discover/use-discover-selections.ts", "utf8");
    const hook = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    runInNewContext(hook.outputText, { ...context, exports: discover });
  }
  const renderSelections = discover.useDiscoverSelections;
  return {
    get value() { return snapshot; },
    get selections() { return selections; },
    mobile(value) { mobileActive = value; dirty = true; },
    identity(value) { identity = value; dirty = true; },
    async settle() {
      let quiet = 0;
      for (let turn = 0; turn < 100; turn++) {
        if (dirty) {
          dirty = false;
          cursor = 0;
          mod.exports.TestProvider({ children: null, identity: { ...identity, requireAuth: () => { if (identity.isSignedIn) return true; throw Error("Guest save redirected to sign-in"); } } });
          if (renderSelections) selections = renderSelections(identity, discoverEvents, mobileActive);
          for (const effect of effects.splice(0)) effect();
          quiet = 0;
        }
        await new Promise(resolve => setImmediate(resolve));
        if (!dirty && ++quiet >= 3) return snapshot;
      }
      throw Error("Provider did not stabilize");
    },
  };
}
{
  const storage = new MemoryStorage();
  for (const owner of ["A", "B"]) {
    guests.writeGuestSavedEvent(storage, "shared", true, { ...event("shared"), title: owner });
    await guests.syncGuestSavedEvents(storage, owner, async id => requests.failedSavedEventResult(id, "offline"), () => true);
  }
  guests.writeGuestSavedEvent(storage, "shared", true, event("shared"));
  guests.writeGuestSavedEvent(storage, "shared", false);
  assert.equal(guests.readGuestSavedEvents(storage).length, 0);
  for (const owner of ["A", "B"]) {
    assert.deepEqual(guests.readGuestSavedEvents(storage, owner).map(row => row.event.title), [owner]);
    const result = await guests.syncGuestSavedEvents(storage, owner, async id => success(id), () => true);
    assert.deepEqual(result.savedEventIds, ["shared"]);
  }
  assert.equal(storage.length, 0);
}
{
  const storage = new MemoryStorage();
  const key = guests.GUEST_SAVED_EVENT_PREFIX + "legacy";
  storage.setItem(key, JSON.stringify({ version: 1, ownerId: "A", event: event("legacy"), revision: "v1" }));
  guests.writeGuestSavedEvent(storage, "legacy", false);
  assert.equal(guests.readGuestSavedEvents(storage, "A").length, 1);
  guests.writeGuestSavedEvent(storage, "legacy", true, { ...event("legacy"), title: "fresh guest" });
  guests.removeGuestSavedEventForOwner(storage, "legacy", "A");
  assert.equal(guests.readGuestSavedEvents(storage)[0].event.title, "fresh guest");
}
{
  const storage = new MemoryStorage();
  for (let index = 0; index < guests.MAX_GUEST_SAVED_EVENTS; index++) {
    const id = String(index);
    storage.setItem(guests.GUEST_SAVED_EVENT_PREFIX + id, JSON.stringify({ version: 1, ownerId: "A", event: event(id), revision: id }));
  }
  guests.writeGuestSavedEvent(storage, "fresh", true, event("fresh"));
  const claimed = guests.claimGuestSavedEvents(storage, "A");
  assert.equal(claimed.claimed.length, guests.MAX_GUEST_SAVED_EVENTS);
  assert.equal(guests.readGuestSavedEvents(storage, "B").length, 0, "Older retries cannot crowd a fresh guest save out of the account claim.");
}
const account = id => ({ isLoaded: true, isSignedIn: true, userId: id });
const library = events => Response.json({ savedEventIds: events.map(e => e._id), savedEvents: events, favoriteVenueIds: [], favoriteVenues: [] });
{
  const id = "3".repeat(32), night = "2099-10-31";
  const card = { ...event(id), time: "01:30", outingDate: night, sourceCaption: "PRIVATE" };
  const choice = { eventId: id, category: "club", decision: "like" };
  const swipeLike = test => test.selections.decide(night, choice, "all", [id]);
  const storage = new MemoryStorage();
  const guestKey = swipe.discoverSessionStorageKey(null);
  const offline = () => { throw Error("Unexpected guest network request"); };
  const first = providerHarness(storage, offline, undefined, [card]);
  await first.settle();
  swipeLike(first);
  const stored = storage.getItem(guestKey);
  assert.doesNotMatch(stored, /PRIVATE/);
  assert.equal(swipe.readDiscoverSessions(stored)[night].choices[0].snapshot.date, card.date);
  const writes = [];
  const live = {
    days: [{ date: card.date, token: "secret-A", plan: { ids: [id] } }],
    route(eventId, saved, date) {
      writes.push([eventId, saved, date]);
      return Promise.resolve({ ...success(eventId), saved });
    },
  };
  const retry = providerHarness(storage, offline, undefined, [], live);
  await retry.settle();
  assert.equal(guests.readGuestSavedEvents(storage)[0]?.event.date, card.date, "An offscreen pending swipe remains private even when the new plan has the same event.");
  assert.equal(swipe.readDiscoverSessions(storage.getItem(guestKey))[night].choices[0].snapshot, undefined);
  assert.deepEqual(writes, []);
  live.days[0].plan.ids = [];
  const joined = providerHarness(storage, offline, undefined, [card], live);
  await joined.settle();
  joined.selections.restart(night, "all");
  await joined.settle();
  swipeLike(joined);
  assert.deepEqual(writes, [[id, true, card.date]], "A shared like uses the public event date immediately, even during an overnight outing.");
  await joined.settle();
  assert.doesNotMatch(storage.getItem(guestKey), /secret-A|snapshot|autoSave/);
  joined.selections.undo(night, "all");
  await joined.settle();
  assert.deepEqual(writes.at(-1), [id, false, card.date]);
  assert.equal(guests.readGuestSavedEvents(storage).length, 1, "Shared undo leaves a matching private save untouched.");
  swipeLike(joined);
  await joined.settle();
  guests.writeGuestSavedEvent(storage, id, false);
  const left = providerHarness(storage, offline, undefined, [card]);
  await left.settle();
  assert.equal(guests.readGuestSavedEvents(storage).length, 0, "A previous plan's swipe cannot become a private save.");
  assert.equal(writes.length, 3);
  for (const change of ["plan", "account"]) {
    const hold = deferred(), edits = [];
    const group = {
      days: [{ date: card.date, token: "old", plan: { ids: [] } }],
      route(eventId, saved, date) { edits.push([eventId, saved, date]); return hold.promise; },
    };
    const test = providerHarness(new MemoryStorage(), () => library([]), account("A"), [card], group);
    await test.settle();
    swipeLike(test);
    test.selections.undo(night, "all");
    if (change === "plan") group.days[0].token = "new";
    else test.identity(account("B"));
    await test.settle();
    hold.resolve(success(id));
    await test.settle();
    assert.deepEqual(edits, [[id, true, card.date]], `A late undo cannot follow a ${change} switch.`);
  }
}
{
  const storage = new MemoryStorage();
  const id = "1".repeat(32);
  const day = event(id).date;
  const session = { [day]: { choices: [{ eventId: id, category: "club", decision: "like" }], completedScopes: ["all"], acknowledgedIds: [id] } };
  const guestKey = swipe.discoverSessionStorageKey(null);
  storage.setItem(guestKey, JSON.stringify(session));
  guests.writeGuestSavedEvent(storage, id, true, event(id));
  const posts = [];
  const transport = owner => async (_url, options) => {
    if (!options?.method) return library([]);
    posts.push(owner);
    return Response.json({ saved: true, event: event(id) });
  };
  const first = providerHarness(storage, transport("A"), account("A"));
  await first.settle();
  assert.equal(storage.getItem(guestKey), null, "The first signed-in provider owns swipes even when Discover is unmounted.");
  const claimed = swipe.readDiscoverSessions(storage.getItem(swipe.discoverSessionStorageKey("A")));
  assert.deepEqual(swipe.discoverLikedIds(claimed), [id]);
  assert.deepEqual(swipe.pendingDiscoverSaveIds(claimed, new Set(), new Set()), [], "A guest save already synced by the library must not replay.");
  const second = providerHarness(storage, transport("B"), account("B"), [event(id)]);
  await second.settle();
  assert.deepEqual(swipe.discoverLikedIds(second.selections.sessions), []);
  assert.equal(second.value.savedEventIds.size, 0);
  assert.equal(swipe.claimGuestDiscoverSessions(storage, "B"), undefined);
  assert.equal(storage.getItem(swipe.discoverSessionStorageKey("B")), null);
  assert.deepEqual(posts, ["A"]);
}
{
  const storage = new MemoryStorage();
  const id = "2".repeat(32);
  const session = { [event(id).date]: { choices: [{ eventId: id, category: "club", decision: "like" }], completedScopes: [] } };
  storage.setItem(swipe.discoverSessionStorageKey("A"), JSON.stringify(session));
  let writes = 0;
  const test = providerHarness(storage, async (_url, options) => {
    if (options?.method) writes++;
    return library([event(id)]);
  }, account("A"), [event(id)]);
  test.mobile(false);
  await test.settle();
  assert.equal(test.selections.hydrated, false, "A hidden Discover deck does not hydrate or acknowledge a pending swipe.");
  assert.equal(test.selections.areConfirmed([id]), false);
  test.mobile(true);
  await test.settle();
  assert.equal(test.selections.hydrated, true);
  assert.equal(test.selections.areConfirmed([id]), true);
  assert.equal(writes, 0, "A pending swipe already saved in the library must not trigger another POST.");
}
for (const success of [true, false]) {
  const first = deferred();
  let reads = 0;
  const test = providerHarness(new MemoryStorage(), async () => ++reads === 1 ? first.promise : library([event("recent")]), account("A"));
  await test.settle();
  await test.value.refreshLibrary();
  first.resolve(success ? library([event("stale")]) : Response.json({ error: "obsolete" }, { status: 503 }));
  await test.settle();
  assert.deepEqual([...test.value.savedEventIds], ["recent"], "A late initial GET must not replace a newer refresh.");
  assert.equal(test.value.error, null);
}
{
  const storage = new MemoryStorage();
  const ids = Array.from({ length: 6 }, (_, i) => `pending-${i}`);
  for (const id of ids) guests.writeGuestSavedEvent(storage, id, true, event(id));
  const pause = deferred();
  let owner = "A";
  const started = [];
  const importing = guests.syncGuestSavedEvents(storage, owner, async id => {
    started.push(id);
    await pause.promise;
    return success(id);
  }, () => owner === "A");
  assert.equal(started.length, 3);
  owner = "B";
  pause.resolve();
  await importing;
  const second = await guests.syncGuestSavedEvents(storage, owner, async id => success(id), () => true);
  assert.deepEqual(second.savedEventIds, [], "Unstarted imports must stay with the original account.");
  assert.equal(guests.readGuestSavedEvents(storage, "A").length, ids.length);
  const retry = await guests.syncGuestSavedEvents(storage, "A", async id => success(id), () => true);
  assert.deepEqual(retry.savedEventIds.sort(), ids);
}
{
  const storage = new MemoryStorage();
  guests.writeGuestSavedEvent(storage, "before-read", true, event("before-read"));
  const pause = deferred();
  let reads = 0;
  const posts = [];
  const test = providerHarness(storage, async (_url, options) => {
    if (!options?.method) return ++reads === 1 ? pause.promise : library([]);
    posts.push(options.body);
    return Response.json({ saved: true });
  }, account("A"));
  await test.settle();
  test.identity(account("B"));
  await test.settle();
  pause.resolve(library([]));
  await test.settle();
  assert.equal(posts.length, 0, "The account that starts a library read owns its pending imports.");
  assert.equal(guests.readGuestSavedEvents(storage, "A").length, 1);
  assert.equal(test.value.savedEventIds.size, 0);
}
for (const ok of [true, false]) {
  const pause = deferred();
  const test = providerHarness(new MemoryStorage(), async (_url, options) => options?.method ? pause.promise : library([]), account("A"));
  await test.settle();
  const pending = test.value.toggleFavoriteVenue("venue-A");
  await test.settle();
  assert.equal(test.value.isVenuePending("venue-A"), true);
  test.identity(account("B"));
  await test.settle();
  assert.equal(test.value.isVenuePending("venue-A"), false);
  pause.resolve(ok ? Response.json({ favorite: true, venue: { _id: "venue-A", name: "A favorite" } })
    : Response.json({ error: "A failure" }, { status: 503 }));
  assert.equal(await pending, null);
  await test.settle();
  assert.equal(test.value.favoriteVenueIds.size, 0);
  assert.equal(test.value.favoriteVenues.length, 0);
  assert.equal(test.value.error, null);
}
{
  const pause = deferred();
  let reads = 0;
  const test = providerHarness(new MemoryStorage(), async (_url, options) => options?.method
    ? Response.json({ favorite: true, venue: { _id: "place", name: "Place" } })
    : ++reads === 1 ? library([]) : pause.promise, account("A"));
  await test.settle();
  const refresh = test.value.refreshLibrary();
  assert.equal(await test.value.toggleFavoriteVenue("place"), true);
  pause.resolve(library([]));
  await refresh;
  await test.settle();
  assert.equal(test.value.favoriteVenueIds.has("place"), true);
  assert.equal(test.value.favoriteVenues[0]._id, "place");
}
{
  const storage = new MemoryStorage(); guests.writeGuestSavedEvent(storage, "guest", true, event("guest"));
  let posts = [], server = [event("cloud")];
  const test = providerHarness(storage, async (url, options) => {
    if (!options?.method) return library(server);
    const body = JSON.parse(options.body); posts.push(body); server = [...server.filter(e => e._id !== body.eventId), ...(body.saved ? [event(body.eventId)] : [])];
    return Response.json({ saved: body.saved, event: body.saved ? event(body.eventId) : null });
  });
  await test.settle(); assert.equal(test.value.savedEventIds.has("guest"), true);
  assert.equal(await test.value.toggleSavedEvent("new", { expectedSaved: false, event: event("new") }), true);
  await test.settle(); assert.equal(posts.length, 0, "Guest actions never need a private HTTP request.");
  const reload = providerHarness(storage, async () => { throw Error("Guest requested the network"); }); await reload.settle(); assert.equal(reload.value.savedEventIds.size, 2);
  test.identity(account("A")); await test.settle();
  assert.deepEqual([...test.value.savedEventIds].sort(), ["cloud", "guest", "new"]);
  assert.equal(posts.length, 2); assert.ok(posts.every(body => body.saved === true));
  assert.equal(guests.readGuestSavedEvents(storage, "A").length, 0);
  test.identity({ isLoaded: true, isSignedIn: false, userId: null }); await test.settle();
  assert.equal(test.value.savedEventIds.size, 0, "Signing out cannot copy account saves back into guest storage.");
}
{
  const storage = new MemoryStorage(); guests.writeGuestSavedEvent(storage, "guest", true, event("guest"));
  const wait = deferred(); let postCount = 0;
  const test = providerHarness(storage, async (_url, options) => {
    if (!options?.method) return library([]);
    postCount++; return wait.promise;
  }, account("A"));
  await test.settle(); assert.equal(postCount, 1);
  test.identity(account("B")); await test.settle();
  assert.equal(test.value.savedEventIds.size, 0);
  wait.resolve(Response.json({ saved: true, event: event("guest") })); await test.settle();
  assert.equal(postCount, 1); assert.equal(test.value.savedEventIds.size, 0);
  assert.equal(guests.readGuestSavedEvents(storage, "A").length, 1);
}
{
  const storage = new MemoryStorage(); let readWait = null;
  const test = providerHarness(storage, async (_url, options) => options?.method
    ? Response.json({ saved: true, event: event("new") })
    : readWait ? readWait.promise : library([]), account("A"));
  await test.settle(); readWait = deferred();
  const refresh = test.value.refreshLibrary();
  await test.value.setSavedEvent("new", true); await test.settle();
  readWait.resolve(library([])); await refresh; await test.settle();
  assert.equal(test.value.savedEventIds.has("new"), true, "A stale library GET must not undo a confirmed write.");
}
{
  const storage = new MemoryStorage();
  guests.writeGuestSavedEvent(storage, "guest", true, event("guest"));
  let reads = 0, writes = 0;
  const test = providerHarness(storage, async (_url, options) => {
    if (!options?.method) { reads++; return library([]); }
    writes++;
    return Response.json({error:"unavailable"}, {status:404});
  }, account("A"));
  await test.settle();
  assert.equal(writes, 1);
  assert.equal(test.value.error, null, "An automatic sync failure must stay quiet.");
  assert.ok(test.value.savedEventIds.has("guest"));
  assert.equal(guests.readGuestSavedEvents(storage, "A").length, 1);
  await test.value.refreshIfStale();
  assert.equal(reads, 1, "Opening the planner with a fresh library must not refetch it.");
  await test.value.setSavedEvent("explicit", true);
  await test.settle();
  assert.equal(test.value.error, "unavailable", "An explicit write must still report a failure.");
  test.identity(account("B")); await test.settle();
  assert.equal(test.value.savedEventIds.has("guest"), false);
}
{
  const storage = new MemoryStorage(); storage.setItem = () => { throw Error("Quota exceeded"); };
  const test = providerHarness(storage, async () => { throw Error("Guest requested private data"); }); await test.settle();
  const result = await test.value.setSavedEvent("event", true, event("event")); await test.settle();
  assert.equal(result.success, false); assert.equal(result.authenticationRequired, false);
  assert.equal(test.value.savedEventIds.size, 0); assert.match(test.value.error, /browser storage/);
}

for (const offset of [0, 2_000, 20_000, 70_000]) {
  const virtualizer = new Virtualizer({ count: 1000, getScrollElement: () => null, estimateSize: () => 80,
    initialRect: { width: 390, height: 844 }, initialOffset: offset, overscan: 4,
    scrollToFn() {}, observeElementOffset() {}, observeElementRect() {},
    rangeExtractor: range => virtualListRange(range, [2]),
  });
  const rows = virtualizer.getVirtualItems();
  assert.ok(rows.length > 0 && rows.length <= 25, "A 1000-event list must mount only a bounded viewport, including a focused off-screen row.");
  assert.equal(new Set(rows.map(row => row.index)).size, rows.length);
  assert.ok(rows.some(row => row.index === 2));
  const before = virtualizer.getTotalSize(); virtualizer.resizeItem(2, 600);
  assert.equal(virtualizer.getTotalSize(), before + 520, "Expanded posts must reserve their measured height.");
}
console.log("Guest saves and virtualization QA passed: persistence, safe snapshots, blocked storage, partial retry, account fences, additive import, stale reads, bounded DOM ranges and expanded-row sizing.");

for (const [instant, day] of [
  ["2026-12-31T23:00:00Z", "2026-12-31"],
  ["2027-01-01T05:59:59Z", "2026-12-31"],
  ["2027-01-01T06:00:00Z", "2027-01-01"],
  ["2026-03-29T04:59:59Z", "2026-03-28"],
  ["2026-03-29T05:00:00Z", "2026-03-29"],
  ["2026-10-25T05:59:59Z", "2026-10-24"],
  ["2026-10-25T06:00:00Z", "2026-10-25"],
]) assert.equal(dates.getPublicTodayKey(new Date(instant)), day);
