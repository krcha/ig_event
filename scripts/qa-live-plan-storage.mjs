import assert from "node:assert/strict";
import { addDaysToDateKey, getPublicTodayKey } from "../lib/events/public-date.ts";
import { devicePlans, rememberPlan } from "../lib/user-library/day-plan.ts";
import {
  activateDay, activeDays, leaveDay, liveDaysStorageKey, LIVE_DAYS_CHANGED,
} from "../lib/user-library/live-plan-storage.ts";

const today = getPublicTodayKey();
const plan = (days, n) => ({ date: addDaysToDateKey(today, days), token: n.toString(36).padStart(43, "_") });
const guest = "eventzeka:plans:v1:guest";
const owner = "eventzeka:plans:v1:owner:A";
const activeKey = liveDaysStorageKey(guest);
const oldLink = plan(0, 1);
const first = plan(0, 2);
const second = plan(0, 3);
const tomorrow = plan(1, 4);
const data = new Map();
const original = new Map(["window", "localStorage"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const mock = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true });
const storage = {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, value),
};
const deny = () => { throw new Error("Storage unavailable"); };

try {
  mock("window", new EventTarget());
  mock("localStorage", storage);
  const changes = [];
  window.addEventListener(LIVE_DAYS_CHANGED, event => changes.push({ detail: event.detail, days: activeDays(guest) }));
  assert.notEqual(activeKey, guest);
  assert.notEqual(activeKey, liveDaysStorageKey(owner));

  // Existing read and edit links stay available without starting synchronization.
  assert.ok(rememberPlan(guest, oldLink));
  assert.ok(rememberPlan(guest, first));
  assert.deepEqual(activeDays(guest), []);
  assert.equal(changes.length, 0);
  assert.ok(activateDay(guest, { ...first, privateField: "never store", ids: ["private"] }));
  assert.deepEqual(changes, [{ detail: undefined, days: [first] }]);
  assert.deepEqual(JSON.parse(data.get(activeKey)), [first]);
  assert.deepEqual(devicePlans(guest), [first, oldLink]);
  assert.deepEqual(activeDays(owner), []);
  assert.ok(activateDay(guest, first));
  assert.equal(changes.length, 1);

  assert.ok(activateDay(guest, tomorrow));
  assert.ok(activateDay(guest, second));
  assert.deepEqual(activeDays(guest), [second, tomorrow]);
  assert.deepEqual(devicePlans(guest), [second, tomorrow, first, oldLink]);
  const links = data.get(guest);
  assert.equal(leaveDay(guest, first), false, "A stale tab cannot leave the replacement plan");
  assert.equal(leaveDay(guest, { ...tomorrow, date: today }), false);
  assert.equal(activateDay(guest, { ...tomorrow, date: today }), false);
  assert.equal(changes.length, 3);
  assert.deepEqual(activeDays(guest), [second, tomorrow]);
  assert.ok(leaveDay(guest, second));
  assert.deepEqual(activeDays(guest), [tomorrow]);
  assert.equal(data.get(activeKey).includes(second.token), false);
  assert.equal(data.get(guest), links);
  assert.ok(leaveDay(guest, tomorrow));
  assert.deepEqual(activeDays(guest), []);
  assert.equal(data.get(activeKey).includes(tomorrow.token), false);
  assert.equal(changes.length, 5);
  assert.equal(leaveDay(guest, tomorrow), false);
  assert.ok(activateDay(owner, first));
  assert.deepEqual(activeDays(owner), [first]);
  assert.deepEqual(activeDays(guest), []);
  assert.deepEqual(activeDays("eventzeka:plans:v1:owner:B"), []);
  assert.equal(data.get(guest), links);

  // The same seven-day cutoff as devicePlans, strict calendar dates and credentials.
  const invalid = [null, [], {}, 1, { date: [today], token: first.token }, plan(-7, 5), plan(-8, 6),
    { ...second, date: "2099-02-29" }, { ...first, date: "2099-13-01" }, { ...first, token: [first.token] },
    { ...first, token: "x".repeat(42) }, { ...first, token: "x".repeat(44) }, { ...first, token: "x".repeat(42) + "/" }];
  const latestValid = plan(-6, 7);
  for (const raw of ["{", "null", "{}", "false", JSON.stringify(invalid)]) {
    data.set(activeKey, raw);
    assert.deepEqual(activeDays(guest), []);
  }
  data.set(activeKey, JSON.stringify([...invalid, { ...first, privateField: "discard" }, second,
    { ...tomorrow, token: first.token }, latestValid]));
  const before = changes.length;
  for (const item of invalid) {
    assert.equal(activateDay(guest, item), false);
    assert.equal(leaveDay(guest, item), false);
  }
  assert.equal(activateDay(" ", first), false);
  assert.equal(changes.length, before);
  assert.deepEqual(activeDays(guest), [first, latestValid]);
  assert.ok(leaveDay(guest, first));
  assert.deepEqual(activeDays(guest), [latestValid], "A hidden duplicate cannot reactivate when leaving");

  const many = Array.from({ length: 22 }, (_, i) => plan(i, 10 + i));
  for (const day of many) assert.ok(activateDay(guest, day));
  const expected = many.slice(-20).reverse();
  assert.deepEqual(activeDays(guest), expected);
  assert.deepEqual(JSON.parse(data.get(activeKey)), expected);
  assert.deepEqual(devicePlans(guest), expected);
  data.set(activeKey, JSON.stringify(many));
  assert.deepEqual(activeDays(guest), many.slice(0, 20));

  // A denied read or quota error must not erase other days or report a success.
  const snapshot = new Map(data);
  const count = changes.length;
  mock("localStorage", { ...storage, getItem: deny });
  assert.deepEqual(activeDays(guest), []);
  assert.equal(activateDay(guest, second), false);
  assert.equal(leaveDay(guest, many[0]), false);
  mock("localStorage", { ...storage, setItem: deny });
  assert.equal(activateDay(guest, second), false);
  assert.equal(leaveDay(guest, many[0]), false);
  assert.deepEqual(data, snapshot);
  assert.equal(changes.length, count);
  mock("localStorage", { ...storage, setItem: (key, value) => key === guest ? deny() : storage.setItem(key, value) });
  assert.ok(activateDay(guest, second));
  assert.deepEqual(activeDays(guest)[0], second);
  assert.equal(data.get(guest), snapshot.get(guest));
  assert.equal(changes.length, count + 1);
} finally {
  for (const [name, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
}

console.log("Live day storage QA passed for scope, replacement, leaving, link history, expiry and storage errors.");
