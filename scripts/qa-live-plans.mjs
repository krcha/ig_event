import assert from "node:assert/strict";
import { addDaysToDateKey, getPublicTodayKey } from "../lib/events/public-date.ts";
import { devicePlans, requestPlan } from "../lib/user-library/day-plan.ts";
import { activeDays, liveDaysStorageKey } from "../lib/user-library/live-plan-storage.ts";
import { LivePlans } from "../lib/user-library/live-plans.ts";

const date = addDaysToDateKey(getPublicTodayKey(), 2);
const otherDate = addDaysToDateKey(date, 1);
const id = n => String(n).padStart(32, "0");
const selected = Array.from({ length: 20 }, (_, n) => id(n + 1));
const aliceKey = "eventzeka:plans:v1:owner:A";
const bobKey = "eventzeka:plans:v1:guest";
const privateKey = "eventzeka:guest-saved:v1:" + id(99);
const bookmark = JSON.stringify({ version: 1, event: { _id: id(99), date, title: "Private", venue: "Private" } });
const data = new Map([[privateKey, bookmark]]);
const timerCallbacks = new Set();
const original = new Map(["window", "document", "localStorage", "navigator", "fetch"]
  .map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const mock = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, value });
const unmounts = new Set();
function mount(key) {
  const store = new LivePlans(key);
  const dispose = store.mount();
  unmounts.add(dispose);
  return { store, stop() { dispose(); unmounts.delete(dispose); } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

// Compare-and-swap server shared by two independent browser identities.
const calls = [];
const editToken = "a".repeat(43);
const viewToken = "b".repeat(43);
const link = { token: editToken, date };
let server, conflicts = 0, timeoutNextWrite = false, holdNextRead;
async function transport(url, init) {
  const body = JSON.parse(init.body);
  calls.push({ url, method: init.method, credentials: init.credentials, body });
  const { action, id, token } = body;
  const fail = status => new Response(null, { status });
  if (action === "create") {
    if (server) return fail(400);
    server = { date: body.date, version: 1, ids: body.ids, viewToken, canEdit: true };
    return Response.json({ ...server, editToken });
  }
  if (!server || (token !== viewToken && token !== editToken)) return fail(404);
  if (action === "read") {
    const result = Response.json({ ...server, canEdit: token === editToken });
    const wait = holdNextRead;
    holdNextRead = undefined;
    if (wait) await wait;
    return result;
  }
  if (token !== editToken) return fail(403);
  if (timeoutNextWrite) {
    timeoutNextWrite = false;
    throw new DOMException("Deadline reached", "TimeoutError");
  }
  if (body.version !== server.version) {
    conflicts++;
    return fail(409);
  }
  if (action === "add" && !server.ids.includes(id)) {
    server.ids.push(id);
    server.version++;
  } else if (action === "remove" && server.ids.includes(id)) {
    server.ids = server.ids.filter(value => value !== id);
    server.version++;
  } else return fail(400);
  return Response.json(server);
}

try {
  mock("window", Object.assign(new EventTarget(), {
    setInterval(callback) { timerCallbacks.add(callback); return callback; },
    clearInterval(callback) { timerCallbacks.delete(callback); },
  }));
  mock("document", Object.assign(new EventTarget(), { hidden: false }));
  mock("navigator", { locks: { request: async (_name, run) => run() } });
  mock("localStorage", {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  });
  mock("fetch", transport);

  const { store: alice } = mount(aliceKey);
  const firstBob = mount(bobKey);
  const bob = firstBob.store;
  assert.ok(alice.snapshot().ready && bob.snapshot().ready);
  assert.equal(alice.route(id(1), true, date), undefined);
  const shares = await Promise.all([alice.share(date, selected), alice.share(date, selected)]);
  assert.equal(shares[0].token, editToken);
  assert.equal(shares[1].token, editToken);
  assert.equal((await alice.share(date, [id(99)])).token, editToken);
  assert.deepEqual(calls.map(call => call.body), [{ action: "create", date, ids: selected }]);
  assert.deepEqual(alice.find(date).plan.ids, selected);
  assert.deepEqual(activeDays(aliceKey), [link]);
  assert.deepEqual(activeDays(bobKey), []);
  assert.equal(bob.route(id(21), true, date), undefined);
  assert.equal(alice.route(id(21), true, otherDate), undefined);

  const viewer = await requestPlan({ action: "read", token: viewToken });
  assert.equal(bob.join(viewToken, viewer), false);
  assert.equal(bob.join(viewToken, { ...viewer, canEdit: true }), false);
  assert.deepEqual(activeDays(bobKey), []);
  const invited = await requestPlan({ action: "read", token: editToken });
  assert.equal(bob.join(editToken, invited), true);
  assert.deepEqual(activeDays(bobKey), [link]);
  assert.deepEqual(bob.find(date).plan.ids, selected);
  assert.equal(bob.join("c".repeat(43), { ...invited, viewToken: "d".repeat(43) }), false,
    "Joining a second plan for the day needs explicit switching.");

  // Serialize local saves and resolve a concurrent collaborator's 409 without losing either change.
  const first = alice.route(id(21), true, date);
  const second = alice.route(id(22), true, date);
  assert.deepEqual([...alice.snapshot().pending], [id(21), id(22)]);
  for (const result of await Promise.all([first, second])) assert.ok(result.success && result.saved);
  assert.equal(alice.snapshot().pending.size, 0);
  assert.equal(conflicts, 0);
  assert.equal(alice.snapshot().notice.type, "added");
  const concurrent = await bob.route(id(23), true, date);
  assert.ok(concurrent.success);
  assert.equal(conflicts, 1);
  assert.deepEqual(server.ids, [...selected, id(21), id(22), id(23)]);
  await alice.refresh(link);
  assert.deepEqual(alice.find(date).plan, server);
  assert.deepEqual(bob.find(date).plan, server);

  // A delayed polling reply must not overwrite an acknowledged removal or its undo.
  let release;
  holdNextRead = new Promise(resolve => { release = resolve; });
  const latePoll = alice.refresh(link);
  const removed = await alice.route(id(1), false);
  assert.ok(removed.success && removed.saved === false);
  assert.equal(alice.snapshot().notice.type, "removed");
  release();
  await latePoll;
  assert.ok(!alice.find(date).plan.ids.includes(id(1)));
  await bob.refresh(link);
  assert.ok(!bob.find(date).plan.ids.includes(id(1)));
  assert.ok((await alice.route(id(1), true, date)).success);
  alice.dismiss();
  assert.equal(alice.snapshot().notice, undefined);
  assert.deepEqual(alice.find(date).plan, server);
  assert.ok(server.ids.includes(id(1)));

  firstBob.stop();
  const { store: restored } = mount(bobKey);
  await restored.refresh(link);
  assert.deepEqual(restored.find(date).plan, server);
  assert.deepEqual(JSON.parse(data.get(liveDaysStorageKey(bobKey))), [link]);
  const before = calls.length;
  document.hidden = true;
  for (const poll of timerCallbacks) poll();
  assert.equal(calls.length, before);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await flush();
  assert.ok(calls.length > before);

  timeoutNextWrite = true;
  const failed = await restored.route(id(24), true, date);
  assert.equal(failed.success, false, "A timed-out edit must never fall through to a private save.");
  assert.equal(restored.snapshot().notice.type, "failed");
  assert.equal(restored.snapshot().pending.size, 0);
  await restored.refresh(link);
  assert.deepEqual(restored.find(date).plan, server);
  assert.ok(!server.ids.includes(id(24)));
  assert.equal(data.get(privateKey), bookmark);

  assert.equal(restored.leave(link), true);
  assert.equal(restored.route(id(24), true, date), undefined);
  assert.deepEqual(activeDays(bobKey), []);
  assert.deepEqual(devicePlans(bobKey), [link]);
  assert.deepEqual(activeDays(aliceKey), [link]);
  assert.ok((await alice.route(id(24), true, date)).success);
  assert.equal(restored.find(date), undefined);

  // Emulate a second tab writing the scoped storage key, including an expired credential.
  const storage = item => {
    const key = liveDaysStorageKey(bobKey);
    data.set(key, JSON.stringify([item]));
    window.dispatchEvent(Object.assign(new Event("storage"), { key }));
  };
  storage(link);
  await flush();
  assert.deepEqual(restored.find(date).plan, server);
  storage({ date, token: "z".repeat(43) });
  await flush();
  assert.equal(restored.find(date), undefined);
  assert.deepEqual(alice.find(date).plan, server);
  assert.deepEqual(activeDays(aliceKey), [link]);
  assert.equal(data.get(privateKey), bookmark);
  assert.ok(!JSON.stringify(calls).includes(id(99)));
  assert.equal(calls.filter(call => call.body.action === "create").length, 1);
  assert.ok(calls.every(call => call.url === "/api/shared-plans" && call.method === "POST" && call.credentials === "omit"));
} finally {
  for (const dispose of unmounts) dispose();
  for (const [name, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
}
assert.equal(timerCallbacks.size, 0);
console.log("QA passed: shared day creation, joining, conflict recovery, undo, privacy, reload, timeout and leaving.");
