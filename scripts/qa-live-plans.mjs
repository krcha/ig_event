import assert from "node:assert/strict";
import { addDaysToDateKey, getPublicTodayKey } from "../lib/events/public-date.ts";
import { dayHref, devicePlans } from "../lib/user-library/day-plan.ts";
import { activeDays, liveDaysStorageKey } from "../lib/user-library/live-plan-storage.ts";
import { LivePlans } from "../lib/user-library/live-plans.ts";
import { privateOrder, privateRoute, storePrivateOrder } from "../lib/user-library/route-preferences.ts";
import { parsePlanRequest } from "../lib/user-library/shared-plan-store.ts";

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
let loseNextAck = false, holdNextAck;
const ballots = new Map();
const checkins = new Map();
function personalized(voter, canEdit = true) {
  const votes = {};
  for (const id of server.ids) {
    const row = ballots.get(id);
    const values = [...row.values()];
    votes[id] = { up: values.filter(v => v === 1).length, down: values.filter(v => v === -1).length,
      mine: canEdit ? row.get(voter) ?? 0 : 0 };
  }
  const group = canEdit ? [...checkins].map(([owner, row]) => ({ ...row, mine: owner === voter })) : [];
  return { ...server, canEdit, votes, ...(group.length && { checkins: group }) };
}
async function transport(url, init) {
  const body = JSON.parse(init.body);
  calls.push({ url, method: init.method, credentials: init.credentials, body });
  const { action, id, token, voter } = body;
  const fail = status => new Response(null, { status });
  if (!parsePlanRequest(body)) return fail(400);
  if (action === "create") {
    if (server) return fail(400);
    server = { date: body.date, version: 1, ids: [...body.ids], viewToken, mode: body.mode ?? "walk" };
    if (body.mode === "manual") server.order = [...body.ids];
    if (body.firstId) server.firstId = body.firstId;
    for (const event of server.ids) ballots.set(event, new Map([[voter, 1]]));
    return Response.json({ ...personalized(voter), editToken });
  }
  if (!server || (token !== viewToken && token !== editToken)) return fail(404);
  if (action === "read") {
    const result = Response.json(personalized(voter, token === editToken));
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
    server.order?.push(id);
    ballots.set(id, new Map([[voter, 1]]));
  } else if (action === "remove" && server.ids.includes(id)) {
    server.ids = server.ids.filter(value => value !== id);
    if (server.order) server.order = server.order.filter(value => value !== id);
    ballots.delete(id);
  } else if (action === "vote" && server.ids.includes(id)) {
    if (body.value) ballots.get(id).set(voter, body.value);
    else ballots.get(id).delete(voter);
  } else if (action === "checkin") {
    if (body.checkin === null) checkins.delete(voter);
    else {
      const stop = body.checkin.id;
      const tally = personalized(voter).votes[stop];
      if (!tally || tally.up <= tally.down) return fail(404);
      checkins.set(voter, { ...body.checkin, at: Date.now() });
    }
  } else if (action === "order") {
    if (body.mode === "manual") {
      if (body.ids.length !== server.ids.length || !body.ids.every(item => server.ids.includes(item))) return fail(400);
      server.order = [...body.ids];
    } else delete server.order;
    server.mode = body.mode;
    if (body.firstId) server.firstId = body.firstId;
    else delete server.firstId;
  } else return fail(400);
  server.version++;
  if (loseNextAck) {
    loseNextAck = false;
    throw new DOMException("Lost acknowledgement", "TimeoutError");
  }
  if (holdNextAck) {
    const pending = holdNextAck;
    holdNextAck = undefined;
    await pending;
  }
  return Response.json(personalized(voter));
}

try {
  mock("window", Object.assign(new EventTarget(), {
    setInterval(callback, ms) { assert.equal(ms, 15000); timerCallbacks.add(callback); return callback; },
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

  const firstAlice = mount(aliceKey);
  const alice = firstAlice.store;
  const firstBob = mount(bobKey);
  const bob = firstBob.store;
  assert.ok(alice.snapshot().ready && bob.snapshot().ready);
  assert.equal(alice.route(id(1), true, date), undefined);
  const shares = await Promise.all([alice.share(date, selected), alice.share(date, selected)]);
  assert.equal(shares[0].token, editToken);
  assert.equal(shares[1].token, editToken);
  assert.equal((await alice.share(date, [id(99)])).token, editToken);
  const voter = data.get(aliceKey + ":voter:v1");
  assert.match(voter, /^[A-Za-z0-9_-]{43}$/);
  const bobVoter = data.get(bobKey + ":voter:v1");
  assert.match(bobVoter, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(voter, bobVoter);
  assert.deepEqual(calls.map(call => call.body), [{ action: "create", date, voter, ids: selected }]);
  assert.deepEqual(alice.find(date).plan.ids, selected);
  assert.deepEqual(activeDays(aliceKey), [link]);
  assert.deepEqual(activeDays(bobKey), []);
  assert.equal(bob.route(id(21), true, date), undefined);
  assert.equal(alice.route(id(21), true, otherDate), undefined);

  const viewer = await bob.invitation(viewToken);
  assert.equal(bob.join(viewToken, viewer), false);
  assert.equal(bob.join(viewToken, { ...viewer, canEdit: true }), false);
  assert.deepEqual(activeDays(bobKey), []);
  const invited = await bob.invitation(editToken);
  assert.equal(bob.join(editToken, invited), true);
  assert.deepEqual(activeDays(bobKey), [link]);
  assert.deepEqual(bob.find(date).plan.ids, selected);
  assert.deepEqual(bob.find(date).plan.votes[id(1)], { up: 1, down: 0, mine: 0 });
  assert.deepEqual(alice.find(date).plan.votes[id(1)], { up: 1, down: 0, mine: 1 });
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
  assert.deepEqual(alice.find(date).plan, personalized(voter));
  assert.deepEqual(bob.find(date).plan, personalized(bobVoter));
  assert.deepEqual(bob.find(date).plan.votes[id(23)], { up: 1, down: 0, mine: 1 });
  assert.deepEqual(alice.find(date).plan.votes[id(23)], { up: 1, down: 0, mine: 0 });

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
  assert.deepEqual(alice.find(date).plan, personalized(voter));
  assert.ok(server.ids.includes(id(1)));

  // Concurrent ballots are explicit choices. Retrying a stale one cannot
  // erase the other participant's vote or change the plan's membership.
  const vote = (n, value) => ({ action: "vote", id: id(n), value });
  const manual = ids => ({ action: "order", mode: "manual", ids });
  const prior = [...server.ids];
  await bob.refresh(link);
  const priorConflicts = conflicts;
  await Promise.all([
    alice.updateRoute(alice.find(date), vote(1, -1)),
    bob.updateRoute(bob.find(date), vote(1, 1)),
  ]);
  assert.equal(conflicts, priorConflicts + 1);
  await Promise.all([alice.refresh(link), bob.refresh(link)]);
  assert.deepEqual(server.ids, prior);
  assert.deepEqual(alice.find(date).plan.votes[id(1)], { up: 1, down: 1, mine: -1 });
  assert.deepEqual(bob.find(date).plan.votes[id(1)], { up: 1, down: 1, mine: 1 });
  assert.deepEqual((await bob.invitation(viewToken)).votes[id(1)], { up: 1, down: 1, mine: 0 });
  const beforeNoOp = calls.length;
  await bob.updateRoute(bob.find(date), vote(1, 1));
  await assert.rejects(bob.updateRoute({ ...bob.find(date), token: viewToken }, vote(1, -1)), { status: 403 });
  assert.equal(calls.length, beforeNoOp, "No-op and mismatched plan credentials never submit a ballot.");
  await bob.updateRoute(bob.find(date), vote(1, 0));
  assert.deepEqual(bob.find(date).plan.votes[id(1)], { up: 0, down: 1, mine: 0 });

  // A manual editor must not apply a draft after another voter changes which stops qualify.
  const beforeTie = bob.find(date);
  await alice.updateRoute(alice.find(date), vote(3, 0));
  await assert.rejects(bob.updateRoute(beforeTie, manual(prior)), { status: 409 });
  assert.equal(server.order, undefined);
  await alice.updateRoute(alice.find(date), vote(3, 1));
  await bob.refresh(link);

  // A change in vote totals alone permits reordering. A competing sort or membership
  // change does not. Keep the fresh state even when the requested edit fails.
  const reversed = [...prior].reverse();
  const stale = bob.find(date);
  await alice.updateRoute(alice.find(date), manual(reversed));
  assert.deepEqual(alice.find(date).plan.votes[id(1)], { up: 0, down: 1, mine: -1 });
  const beforeReorder = calls.length;
  await assert.rejects(bob.updateRoute(stale, manual(prior)), { status: 409 });
  assert.deepEqual(calls.slice(beforeReorder).map(call => call.body.action), ["order", "read"]);
  assert.deepEqual(bob.find(date).plan.order, reversed);
  assert.deepEqual(server.order, reversed);
  await assert.rejects(bob.updateRoute(stale, manual(prior)), { status: 409 });
  assert.equal(calls.length, beforeReorder + 2);
  const queued = alice.updateRoute(alice.find(date), vote(2, -1));
  const save = alice.route(id(25), true, date);
  await queued;
  assert.ok((await save).success);
  assert.deepEqual(alice.find(date).plan.order, [...reversed, id(25)]);
  assert.deepEqual(alice.find(date).plan.votes[id(25)], { up: 1, down: 0, mine: 1 });
  assert.deepEqual(alice.find(date).plan.votes[id(2)], { up: 0, down: 1, mine: -1 });
  await assert.rejects(bob.updateRoute(bob.find(date), manual(prior)), { status: 409 });
  assert.deepEqual(bob.find(date).plan.order, [...reversed, id(25)]);
  assert.ok((await alice.route(id(25), false, date)).success);
  await assert.rejects(bob.updateRoute(bob.find(date), vote(25, 1)), { status: 409 });
  assert.equal(bob.find(date).plan.votes[id(25)], undefined);
  assert.deepEqual(bob.find(date).plan.order, reversed);
  assert.deepEqual(alice.find(date).plan, personalized(voter));
  await bob.updateRoute(bob.find(date), { action: "order", mode: "votes", ids: [] });
  assert.equal(bob.find(date).plan.mode, "votes");
  assert.equal(bob.find(date).plan.order, undefined);
  await alice.refresh(link);
  await Promise.all([
    bob.updateRoute(bob.find(date), vote(3, -1)),
    bob.updateRoute(bob.find(date), { action: "order", mode: "walk", ids: [] }),
  ]);
  assert.equal(server.mode, "walk");
  assert.deepEqual(bob.find(date).plan.votes[id(3)], { up: 1, down: 1, mine: -1 });
  firstBob.stop();
  const { store: restored } = mount(bobKey);
  await restored.refresh(link);
  assert.deepEqual(restored.find(date).plan, personalized(bobVoter));
  assert.deepEqual(restored.find(date).plan.votes[id(3)], { up: 1, down: 1, mine: -1 });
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
  assert.deepEqual(restored.find(date).plan, personalized(bobVoter));
  assert.ok(!server.ids.includes(id(24)));
  assert.equal(data.get(privateKey), bookmark);

  const atStop = (n, name) => ({ id: id(n), name });
  const here = atStop(4, "  Mila   22 ");
  const ineligible = calls.length;
  await assert.rejects(restored.checkIn(restored.find(date), atStop(1, "Mia")), { status: 409 });
  await assert.rejects(restored.checkIn(restored.find(date), atStop(30, "Mia")), { status: 409 });
  await assert.rejects(restored.checkIn(restored.find(date), atStop(4, "me@host")), { status: 400 });
  await assert.rejects(restored.checkIn({ ...restored.find(date), token: viewToken }, here), { status: 403 });
  assert.equal(calls.length, ineligible);

  // A concurrent edit triggers one serialized retry. No extra data is transmitted.
  await alice.refresh(link);
  await alice.checkIn(alice.find(date), atStop(5, "Дуња"));
  const start = calls.length;
  await restored.checkIn(restored.find(date), { ...here, latitude: 44, owner: "hidden" });
  assert.deepEqual(calls.slice(start).map(call => call.body.action), ["checkin", "read", "checkin"]);
  assert.deepEqual(calls.at(-1).body, { action: "checkin", version: server.version - 1, token: editToken,
    voter: bobVoter, checkin: atStop(4, "Mila 22") });
  assert.equal((await restored.invitation(viewToken)).checkins, undefined);
  for (const poll of timerCallbacks) poll();
  await flush();
  assert.deepEqual(alice.find(date).plan.checkins.map(row => [row.name, row.mine]), [["Дуња", true], ["Mila 22", false]]);
  assert.deepEqual(restored.find(date).plan.checkins.map(row => [row.name, row.mine]), [["Дуња", false], ["Mila 22", true]]);
  assert.ok(!JSON.stringify([...data]).includes("Mila 22"));
  await Promise.all([
    restored.checkIn(restored.find(date), atStop(6, "Mila")),
    restored.route(id(26), true, date),
    restored.checkIn(restored.find(date), atStop(7, "Mila")),
  ]);
  assert.equal(restored.find(date).plan.checkins.find(row => row.mine).id, id(7));
  assert.ok((await restored.route(id(26), false, date)).success);
  assert.equal(restored.find(date).plan.checkins.length, 2, "Regular membership edits preserve the group.");

  // Remove an approved stop between the user's click and a stale retry.
  await alice.refresh(link);
  await alice.updateRoute(alice.find(date), vote(8, 0));
  const staleCheckin = calls.length;
  await assert.rejects(restored.checkIn(restored.find(date), atStop(8, "Mila")), { status: 409 });
  assert.deepEqual(calls.slice(staleCheckin).map(call => call.body.action), ["checkin", "read"]);
  assert.equal(checkins.get(bobVoter).id, id(7));

  const lost = calls.length;
  loseNextAck = true;
  await restored.checkIn(restored.find(date), null);
  assert.deepEqual(calls.slice(lost).map(call => call.body.action), ["checkin", "read"]);
  assert.equal(checkins.has(bobVoter), false);
  assert.equal(checkins.has(voter), true);
  // An expiry can briefly shorten a response before the scheduled purge increments its version.
  checkins.clear();
  await restored.refresh(link);
  assert.equal(restored.find(date).plan.checkins, undefined);

  // Leaving with a request already on the wire must clear its result after acknowledgement.
  let finish;
  holdNextAck = new Promise(resolve => { finish = resolve; });
  const underway = restored.checkIn(restored.find(date), atStop(5, "Mila"));
  await flush();
  assert.equal(checkins.get(bobVoter).id, id(5));
  assert.equal(restored.leave(link), true);
  finish();
  await assert.rejects(underway, { status: 403 });
  await flush();
  assert.equal(checkins.size, 0);
  assert.equal(calls.at(-1).body.checkin, null);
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
  assert.deepEqual(restored.find(date).plan, personalized(bobVoter));
  storage({ date, token: "z".repeat(43) });
  await flush();
  assert.equal(restored.find(date), undefined);
  assert.deepEqual(alice.find(date).plan, personalized(voter));
  assert.deepEqual(activeDays(aliceKey), [link]);
  assert.equal(data.get(privateKey), bookmark);
  assert.ok(!JSON.stringify(calls).includes(id(99)));
  assert.equal(calls.filter(call => call.body.action === "create").length, 1);
  for (const value of [voter, bobVoter]) {
    assert.ok(!JSON.stringify([alice.snapshot(), restored.snapshot(), dayHref("sr", link)]).includes(value));
    assert.ok([...data].every(([key, raw]) => key.endsWith(":voter:v1") || !raw.includes(value)));
  }
  assert.ok(calls.every(call => [voter, bobVoter].includes(call.body.voter)));

  // Isolate a new day. A private manual sequence may contain bookmarks that
  // were later dropped. Only selected IDs, in the user's own order, may leave.
  firstAlice.stop();
  server = undefined;
  ballots.clear();
  storePrivateOrder(aliceKey, otherDate, [id(2), id(1)]);
  storePrivateOrder(bobKey, otherDate, [id(1), id(99), id(1), id(2)]);
  const previousCalls = calls.length;
  const shared = await restored.share(otherDate, [id(2), id(1), id(3)]);
  const ordered = [id(1), id(2), id(3)];
  assert.deepEqual(calls.slice(previousCalls).map(call => call.body), [
    { action: "create", mode: "manual", voter: bobVoter, ids: ordered, date: otherDate },
  ]);
  assert.deepEqual(shared.plan.order, ordered);
  assert.deepEqual(shared.plan.ids, ordered);
  assert.equal(shared.plan.mode, "manual");
  await restored.updateRoute(shared, manual([...ordered].reverse()));
  assert.equal((await restored.share(otherDate, [id(99)])).token, shared.token);
  assert.deepEqual(restored.find(otherDate).plan.order, [...ordered].reverse());
  assert.deepEqual(privateOrder(bobKey, otherDate), [id(1), id(99), id(2)]);
  assert.deepEqual(privateOrder(aliceKey, otherDate), [id(2), id(1)]);
  assert.ok(restored.leave(shared), "Release the fake server's single token before creating a third day.");
  server = undefined;
  ballots.clear();
  const thirdDate = addDaysToDateKey(date, 2);
  storePrivateOrder(bobKey, thirdDate, [], id(2));
  assert.deepEqual(privateRoute(bobKey, thirdDate), { order: [], firstId: id(2) });
  const pinned = await restored.share(thirdDate, [id(1), id(2)]);
  assert.equal(pinned.plan.firstId, id(2));
  assert.equal(pinned.plan.mode, "walk");
  assert.ok((await restored.route(id(4), true, thirdDate)).success);
  assert.equal(restored.find(thirdDate).plan.firstId, id(2));
  const beforePin = restored.find(thirdDate);
  await restored.updateRoute(beforePin, { action: "order", mode: "votes", ids: [], firstId: id(4) });
  assert.equal(restored.find(thirdDate).plan.firstId, id(4));
  await assert.rejects(restored.updateRoute(beforePin, manual([id(1), id(2), id(4)])), { status: 409 });
  await restored.updateRoute(restored.find(thirdDate), { action: "order", mode: "walk", ids: [] });
  assert.equal(restored.find(thirdDate).plan.firstId, undefined);
  storePrivateOrder(bobKey, thirdDate, []);
  assert.deepEqual(privateRoute(bobKey, thirdDate), { order: [] });
  await restored.checkIn(restored.find(thirdDate), atStop(2, "Mia"));
  const now = Date.now;
  try {
    mock("fetch", async () => { throw new Error("Offline"); });
    Date.now = () => now() + 3 * 60 * 60 * 1000;
    for (const poll of timerCallbacks) poll();
    await flush();
    assert.ok(restored.find(thirdDate).failed);
    assert.deepEqual(restored.find(thirdDate).plan.checkins, [], "An offline device drops expired check-ins.");
  } finally {
    Date.now = now;
    mock("fetch", transport);
  }
  await restored.checkIn(restored.find(thirdDate), atStop(1, "Mia"));
  await flush();
  server.version++;
  const beforeSwitch = calls.length;
  assert.ok(restored.join("c".repeat(43), { ...server, canEdit: true, viewToken: "d".repeat(43) }, true));
  await flush();
  assert.deepEqual(calls.slice(beforeSwitch).map(call => call.body.action), ["checkin", "read", "checkin"]);
  assert.ok(calls.slice(beforeSwitch).every(call => call.body.token === editToken));
  assert.equal(checkins.size, 0, "Switching a plan withdraws status on the previous plan, even after a conflict.");
  assert.equal(restored.find(thirdDate).token, "c".repeat(43));
  assert.ok(!JSON.stringify(calls).includes(id(99)));
  assert.ok(calls.every(call => call.url === "/api/shared-plans" && call.method === "POST" && call.credentials === "omit"));
} finally {
  for (const dispose of unmounts) dispose();
  for (const [name, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
}
assert.equal(timerCallbacks.size, 0);
console.log("QA passed: shared days, check-ins, private order, concurrent votes, stale edits, privacy, expiry, timeout and leaving.");
