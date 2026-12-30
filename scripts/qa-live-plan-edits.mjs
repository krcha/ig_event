import assert from "node:assert/strict";
import { PlanRequestError } from "../lib/user-library/day-plan.ts";
import { editLivePlan } from "../lib/user-library/live-plan-edits.ts";
import { MAX_PLAN_EVENTS } from "../lib/user-library/shared-plan-store.ts";

const id = n => n.toString(36).padStart(32, "0");
const token = "edit-" + "a".repeat(38);
const viewToken = "view-" + "b".repeat(38);
const day = (version, ...numbers) => ({
  date: "2027-02-03", ids: numbers.map(id), viewToken, version, canEdit: true,
});
const base = Object.freeze({ ...day(1, 1), ids: Object.freeze([id(1)]) });
const full = { ...base, ids: Array.from({ length: MAX_PLAN_EVENTS }, (_, i) => id(i + 10)) };
const add = version => ({ action: "add", token, version, id: id(2) });
const remove = version => ({ action: "remove", token, version, id: id(1) });
const read = { action: "read", token };
const save = (plan = base, signal) => editLivePlan(token, plan, id(2), true, signal);
const drop = (plan = base) => editLivePlan(token, plan, id(1), false);
const original = globalThis.fetch;
const requests = [];
let steps = [];
function respond(...queue) {
  assert.equal(steps.length, 0);
  requests.length = 0;
  steps = queue;
}
function calls(...expected) {
  assert.equal(steps.length, 0);
  assert.deepEqual(requests.map(({ init }) => JSON.parse(init.body)), expected);
  for (const { url, init } of requests) {
    assert.equal(url, "/api/shared-plans");
    assert.equal(init.method, "POST");
    assert.equal(init.cache, "no-store");
    assert.equal(init.credentials, "omit");
    assert.ok(init.signal instanceof AbortSignal);
    assert.ok(!JSON.stringify(init.headers).includes(token));
  }
}
async function fails(task, status) {
  await assert.rejects(task, error => {
    assert.ok(!String(error).includes(token) && !JSON.stringify(error).includes(token));
    return status === "abort" ? error.name === "AbortError"
      : error instanceof PlanRequestError && error.status === status;
  });
}
try {
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    const next = steps.shift();
    if (next === undefined) throw new Error("Unexpected request");
    if (typeof next === "function") return next();
    if (next instanceof Error) throw next;
    return typeof next === "number" ? new Response(null, { status: next }) : Response.json(next);
  };

  respond(day(2, 1, 2));
  assert.deepEqual(await save({ ...base, editToken: token }), day(2, 1, 2));
  calls(add(1));
  respond(day(2));
  assert.deepEqual(await drop(), day(2), "Removing the last listing leaves an editable plan.");
  calls(remove(1));

  respond();
  assert.deepEqual(await save({ ...day(2, 2), editToken: token }), day(2, 2));
  assert.deepEqual(await drop(day(2)), day(2));
  await fails(save(full), 429);
  await fails(save({ ...base, canEdit: false }), 403);
  await fails(save({ ...base, editToken: "z".repeat(43) }), 403);
  await fails(editLivePlan(viewToken, base, id(2), true), 403);
  await fails(editLivePlan("invalid", base, id(2), true), 400);
  await fails(editLivePlan(token, base, "bad", false), 400);
  for (const patch of [{ version: 0 }, { version: 1.1 }, { date: "2027-02-29" },
    { ids: [id(1), id(1)] }, { ids: [...full.ids, id(1)] }, { viewToken: "bad" }]) {
    await fails(save({ ...base, ...patch }), 400);
  }
  calls();

  // A concurrent editor both removed our original item and added another.
  // Rebase the single intended operation. Never submit a replacement array.
  respond(409, day(3, 3), day(4, 3, 2));
  assert.deepEqual(await save(), day(4, 3, 2));
  calls(add(1), read, add(3));
  respond(409, day(2, 1, 3), day(3, 3));
  assert.deepEqual(await drop(), day(3, 3));
  calls(remove(1), read, remove(2));
  respond(409, day(3, 3, 2));
  assert.deepEqual(await save(), day(3, 3, 2));
  calls(add(1), read);
  respond(409, { ...full, version: 2 });
  await fails(save(), 429);
  calls(add(1), read);
  respond(409, day(2, 1, 3), 409, day(3, 1, 3, 4), 409, day(4, 1, 3, 4, 5));
  await fails(save(), 409);
  calls(add(1), read, add(2), read, add(3), read);
  respond(409, base);
  await fails(save(), 409);
  calls(add(1), read);

  for (const status of [400, 403, 404, 429]) {
    respond(status);
    await fails(save(), status);
    calls(add(1));
    respond(409, status);
    await fails(save(), status);
    calls(add(1), read);
  }
  for (const patch of [{ canEdit: false }, { viewToken: "other" + "z".repeat(38) }, { date: "2027-02-04" }]) {
    const foreign = { ...day(2, 1, 2), ...patch };
    respond(foreign);
    await fails(save(), 403);
    calls(add(1));
    respond(409, foreign);
    await fails(save(), 403);
    calls(add(1), read);
  }
  for (const bad of [day(1, 1, 2), day(2, 1), day(2, 3, 2), day(2, 1, 2, 2), day(3, 1, 2)]) {
    respond(bad);
    await fails(save(), 502);
    calls(add(1));
  }

  const offline = new TypeError("Failed fetch of " + token);
  for (const failure of [offline, 503, 408]) {
    respond(failure, day(3, 1, 2, 3));
    assert.deepEqual(await save(), day(3, 1, 2, 3));
    calls(add(1), read);
  }
  respond(offline, day(3, 3));
  assert.deepEqual(await drop(), day(3, 3));
  calls(remove(1), read);
  respond(offline, day(3, 1, 3));
  await fails(save(), 503);
  calls(add(1), read);
  respond(offline, offline);
  await fails(save(), 503);
  calls(add(1), read);

  const controller = new AbortController();
  respond(() => { controller.abort(token); throw offline; });
  await fails(save(base, controller.signal), "abort");
  calls(add(1));
  respond();
  await fails(save(base, controller.signal), "abort");
  calls();
} finally {
  globalThis.fetch = original;
}
console.log("QA passed: live plan edits, concurrent updates, lost responses, cancellation and access checks.");
