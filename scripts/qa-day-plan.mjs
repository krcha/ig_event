import assert from "node:assert/strict";
import { viewPlan } from "../components/saved/view-plan.ts";
import { LOCALES } from "../i18n/config.ts";
import { addDaysToDateKey, getPublicTodayKey } from "../lib/events/public-date.ts";
import {
  dayHref, devicePlans, loadPlanEvents, loadSelection, orderByTime, parseDayLink, PlanRequestError,
  postLinks, projectDay, rememberPlan, requestPlan,
} from "../lib/user-library/day-plan.ts";

const today = getPublicTodayKey();
const date = addDaysToDateKey(today, 1);
const stale = addDaysToDateKey(today, -8);
const id = n => n.toString(36).padStart(32, "0");
const token = "Ab_-" + "x".repeat(39);
const snapshot = { date, ids: [id(3), id(2)] };

// The optional view-only link never opts the owner into sharing future saves.
assert.deepEqual(viewPlan(date, snapshot.ids), snapshot);
const day = { token: "e".repeat(43), date };
assert.equal(viewPlan(date, snapshot.ids, day), null);
assert.equal(viewPlan(date, snapshot.ids, { ...day, plan: { viewToken: day.token } }), null);
assert.deepEqual(viewPlan(date, snapshot.ids, { ...day, plan: { viewToken: token } }), { token });
assert.equal(viewPlan(date, []), null);

// Only public IDs or one selected credential belong in the URL fragment.
for (const locale of LOCALES) {
  const path = locale === "sr" ? "/plan" : `/${locale}/plan`;
  const privateFields = { ownerId: "private-user", title: "private-title", editToken: "y".repeat(43) };
  for (const [link, fragment] of [[snapshot, [date, ...snapshot.ids].join(".")], [{ token }, token]]) {
    const href = dayHref(locale, { ...link, ...privateFields });
    assert.equal(href, path + "#" + fragment);
    const url = new URL(href, "https://eventzeka.test");
    assert.equal(url.pathname + url.search, path);
    assert.deepEqual(parseDayLink(url.hash), link);
  }
}
assert.deepEqual(parseDayLink(`#${date}.${id(3)}.${id(2)}.${id(3)}`), snapshot);
const maximum = Array.from({ length: 500 }, (_, i) => id(i));
const fullHash = "#" + [date, ...maximum].join(".");
assert.deepEqual(parseDayLink(fullHash), { date, ids: maximum });
for (const invalid of [
  "", "#", token, "#" + token.slice(1), "#" + token + "x", "#" + token.slice(1) + "/",
  "#" + token + "." + id(1), "#2025-02-29." + id(1), "#2027-04-31." + id(1),
  "#" + date, "#" + date + ".", "#" + date + "." + id(1) + ".",
  "#" + date + "." + id(1).slice(1), "#" + date + "." + "A".repeat(32),
  "#" + date + "." + id(1) + "?edit=1", fullHash + "." + id(500),
]) assert.equal(parseDayLink(invalid), null, invalid.slice(0, 60));

const event = (n, title, time) => ({ _id: id(n), date, title, time, venue: "Hall", eventType: "live" });
const early = event(1, "Early", "19:00–20:30");
const late = event(2, "Late", "23:00–02:00");
const untimed = event(3, "B", "");
const unknown = { ...event(4, "C", "00:01"), timeStatus: "unknown" };
const endOnly = event(5, "A", "–01:30");
const otherDay = { ...late, date: today };
const events = [unknown, otherDay, late, untimed, endOnly, early];
assert.deepEqual([...events].sort(orderByTime), [otherDay, early, late, endOnly, untimed, unknown]);
assert.ok(orderByTime(event(1, "Same"), event(2, "Same")) < 0);
assert.deepEqual(projectDay([], date, snapshot.ids), []);
assert.deepEqual(projectDay(events, date, []), []);
assert.deepEqual(projectDay([...events, { ...late, title: "Duplicate" }], date,
  [late._id, early._id, late._id, id(99)]), [early, late]);

const posts = (...urls) => postLinks(urls.map(instagramPostUrl => ({ ...early, instagramPostUrl })));
assert.deepEqual(posts(
  "https://m.instagram.com/reel/Ab_c-1/?igsh=private", "https://instagram.com/p/Ab_c-1/#fragment",
  "https://www.instagram.com/tv/Second/", "https://www.instagram.com/reels/Second",
  "https://instagram.com/p/ab_c-1",
), ["https://www.instagram.com/p/Ab_c-1/", "https://www.instagram.com/p/Second/", "https://www.instagram.com/p/ab_c-1/"]);
assert.deepEqual(posts(
  undefined, null, "", "bad URL", "javascript:alert(1)", "https://instagram.com/profile/",
  "https://instagram.com.evil.test/p/X/", "https://example.test@instagram.com/p/X/",
  "https://instagram.com:1234/p/X/", "https://instagram.com/p/X/extra/", "https://instagram.com/p/%2FX/",
), []);

const original = new Map(["fetch", "window", "localStorage"].map(key =>
  [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
function mock(key, value) {
  Object.defineProperty(globalThis, key, { value, configurable: true });
}
try {
  const signal = new AbortController().signal;
  mock("fetch", async (url, init) => {
    assert.equal(init.credentials, "omit");
    assert.equal(init.cache, "no-store");
    if (url === "/api/shared-plans") {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(init.body), { action: "read", token });
      return new Response(null, { status: 404 });
    }
    if (url === "/api/plan-events?date=" + stale) return new Response(null, { status: 400 });
    assert.equal(url, "/api/plan-events?date=" + date);
    return Response.json({ events });
  });
  assert.deepEqual(await loadPlanEvents(date, signal), [early, late, endOnly, untimed, unknown]);
  await assert.rejects(loadPlanEvents(stale, signal), /Plan listings unavailable/);
  await assert.rejects(requestPlan({ action: "read", token }, signal),
    error => error instanceof PlanRequestError && error.status === 404);

  const visitor = { action: "read", token, voter: "A".repeat(43) };
  const checkin = { id: id(3), name: "Mina", mine: true, at: Date.now() };
  const trip = { ...snapshot, canEdit: true, viewToken: "b".repeat(43), version: 3, checkins: [checkin],
    votes: { [id(3)]: { up: 1, down: 0, mine: 1 } } };
  mock("fetch", async () => Response.json(trip));
  assert.deepEqual(await requestPlan(visitor), trip);
  await assert.rejects(requestPlan({ action: "read", token }), /Invalid response/);
  await assert.rejects(requestPlan({ ...visitor, token: trip.viewToken }), /Invalid response/);
  for (const patch of [
    { canEdit: false }, { votes: {} }, { checkins: [checkin, checkin] },
    ...[{ id: id(75) }, { name: "A@b" }, { at: 0 }, { voterHash: "secret" }, { mine: 1 }, { latitude: 44 }]
      .map(row => ({ checkins: [{ ...checkin, ...row }] })),
  ]) {
    mock("fetch", async () => Response.json({ ...trip, ...patch }));
    await assert.rejects(requestPlan(visitor), /Invalid response/);
  }
  mock("fetch", async () => Response.json({ ...trip, checkins: [{ ...checkin, at: 1 }] }));
  assert.deepEqual((await requestPlan(visitor)).checkins, []);

  const selectedIds = maximum.slice(0, 33);
  let calls = 0;
  mock("fetch", async (url, init) => {
    assert.equal(url, "/api/events/saved-check");
    const batch = JSON.parse(init.body);
    assert.ok(batch.length <= 16);
    assert.equal(init.credentials, "omit");
    calls++;
    return Response.json(batch.map(key => key === id(0) ? null : {
      ...early, _id: key, date: key === id(1) ? today : date,
    }));
  });
  const day = await loadSelection(date, selectedIds, signal);
  assert.equal(calls, 3);
  assert.deepEqual(day.map(row => row._id), selectedIds.slice(2));
  mock("fetch", async () => Response.json([{ ...late, _id: id(20) }]));
  assert.deepEqual(await loadSelection(date, [early._id], signal), []);
  mock("fetch", async () => Response.json([]));
  await assert.rejects(loadSelection(date, [early._id], signal), /Invalid listings/);

  const storage = new Map();
  mock("localStorage", { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) });
  mock("window", new EventTarget());
  const key = "plans-for-A";
  const current = { date, token };
  storage.set(key, JSON.stringify([null, { date: stale, token }, { date, token: "invalid" }, current]));
  assert.deepEqual(devicePlans(key), [current]);
  assert.deepEqual(devicePlans("plans-for-B"), []);
  let updates = 0;
  window.addEventListener("ez-device-plans", () => updates++);
  const other = { date, token: "b".repeat(43) };
  assert.ok(rememberPlan(key, other));
  assert.ok(rememberPlan(key, { ...current, plan: trip }));
  assert.deepEqual(devicePlans(key), [current, other]);
  assert.deepEqual(JSON.parse(storage.get(key)), [current, other], "History must never persist a check-in.");
  assert.equal(updates, 2);
  storage.set(key, JSON.stringify(Array.from({ length: 21 }, (_, n) => ({ date, token: id(n) + "x".repeat(11) }))));
  assert.equal(devicePlans(key).length, 20);
  storage.set(key, "{");
  assert.deepEqual(devicePlans(key), []);
} finally {
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
}

console.log("Day plan QA passed for localized links, event selection, time ordering, Instagram posts and device plans.");
