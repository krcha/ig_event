import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { applyReviewedVenueDetails, patchVenueHours, rollbackReviewedVenueHours } from "../convex/venues.ts";

const issuedAt = Date.parse("2026-12-13T05:00:00Z");
const serviceSecret = "fake-local-test-secret";
const admin = "local-admin";
process.env.CRON_SECRET = serviceSecret;
process.env.ADMIN_CLERK_USER_IDS = admin;
Date.now = () => issuedAt;
const previous = {
  hoursSource: "osm", hoursJson: '{"stale":true,"label":"muzika ž"}',
  hoursFetchedAt: 0, hoursExpiresAt: issuedAt - 7, hoursTimezone: "UTC", hoursError: "",
};
const fields = ["name", "instagramHandle", "category", "updatedAt", "location", "latitude", "longitude",
  "neighborhood", ...Object.keys(previous), "googlePlaceId", "osmElementId", "osmElementType"];
const base = {
  _id: "venue", _creationTime: 1, createdAt: 1, updatedAt: issuedAt - 10,
  name: "Fixture Club", instagramHandle: "fixture", category: "club", location: "Address",
  latitude: 44.8, longitude: 20.4, neighborhood: "District", googlePlaceId: "provider",
  osmElementType: "node", osmElementId: "osm-id", publicStatus: "published", scrapeActive: true,
  aliases: ["Fixture Hall"],
};
const patch = {
  hoursSource: "manual", hoursFetchedAt: issuedAt, hoursExpiresAt: issuedAt + 86_400_000,
  hoursTimezone: "Europe/Belgrade", hoursError: "",
  hoursJson: JSON.stringify({
    source: "manual", generatedAt: new Date(issuedAt).toISOString(), timezone: "Europe/Belgrade", version: 1,
    weekly: [{ day: 3, closed: false, windows: [{ day: 3, start: "20:00", end: "01:00", spansNextDay: true }] }],
  }),
};
const fingerprint = value => createHash("sha256").update(JSON.stringify(Object.fromEntries(
  Object.entries(value).sort(([a], [b]) => a.localeCompare(b))))).digest("hex");
const snapshot = item => Object.fromEntries(fields.map(k => [k, item[k] ?? null]));
const forward = (venue, input = patch) => ({
  id: venue._id, expected: snapshot(venue), expectedFingerprint: fingerprint(snapshot(venue)), patch: input,
  importId: "fixture-stale-rollback", reviewNote: "Local review with independently verified venue hours.",
  serviceSecret, sourceUrls: ["https://example.org/fixture/"],
});
function database(venue) {
  const state = { venue: structuredClone(venue), audits: [], protected: [{ _id: "event", status: "approved" }] };
  const writes = [];
  const test = { state, writes, actor: null, fault: null };
  test.call = async (fn, args) => {
    const draft = structuredClone(state);
    const ctx = {
      auth: { getUserIdentity: async () => test.actor ? { subject: test.actor } : null },
      db: {
        get: async id => id === draft.venue._id ? structuredClone(draft.venue) : null,
        query(table) {
          assert.equal(table, "venueAuditLog");
          const q = {
            withIndex(index, filter) {
              assert.equal(index, "by_venue");
              filter({ eq(key, value) { assert.equal(key, "venueId"); assert.equal(value, args.id); } });
              return q;
            },
            order(direction) { assert.equal(direction, "desc"); return q; },
            take: async n => {
              assert.equal(n, 1);
              return structuredClone(draft.audits.filter(a => a.venueId === args.id).slice(-1));
            },
          };
          return q;
        },
        async patch(id, changes) {
          assert.equal(id, draft.venue._id);
          writes.push({ id, changes: structuredClone(changes) });
          for (const [k, v] of Object.entries(changes)) {
            if (v === undefined) delete draft.venue[k]; else draft.venue[k] = v;
          }
          if (test.fault === "corrupt") draft.venue.aliases = [];
        },
        async insert(table, audit) {
          assert.equal(table, "venueAuditLog");
          if (test.fault === "audit") throw new Error("Injected audit failure");
          const id = "audit-" + draft.audits.length;
          writes.push({ table, id });
          draft.audits.push({ ...structuredClone(audit), _id: id, _creationTime: Date.now() });
          return id;
        },
      },
    };
    const result = await fn._handler(ctx, args);
    Object.assign(state, draft);
    return result;
  };
  return test;
}

async function imported(venue = { ...base, ...previous }, next = patch) {
  Date.now = () => issuedAt;
  const test = database(venue);
  const input = forward(venue, next);
  const result = await test.call(applyReviewedVenueDetails, input);
  assert.equal(result.updated, true);
  const expectedAfter = snapshot(test.state.venue);
  assert.equal(result.fingerprint, fingerprint(expectedAfter));
  test.args = {
    id: venue._id, auditLogId: result.auditLogId, importId: input.importId, importActor: "service:cron",
    sourceUrls: input.sourceUrls, reviewNote: "Undo exactly the original reviewed hours update.",
    expectedBefore: input.expected, expectedAfter,
    beforeFingerprint: input.expectedFingerprint, afterFingerprint: result.fingerprint, serviceSecret,
  };
  test.writes.length = 0;
  return test;
}
let checks = 0;
async function rejects(test, regex, expectNoAttempts = true) {
  const before = structuredClone(test.state);
  const attempted = test.writes.length;
  await assert.rejects(test.call(rollbackReviewedVenueHours, test.args), regex);
  assert.deepEqual(test.state, before);
  if (expectNoAttempts) assert.equal(test.writes.length, attempted);
  checks++;
}

assert.equal(rollbackReviewedVenueHours.isInternal, true);
assert.equal(rollbackReviewedVenueHours.isMutation, true);
assert.equal(JSON.parse(rollbackReviewedVenueHours.exportReturns()).type, "object");
for (let mask = 0; mask < 64; mask++) {
  const venue = { ...base, ...Object.fromEntries(Object.entries(previous).filter((_, i) => mask & (1 << i))) };
  if (mask === 5) venue.updatedAt = issuedAt + 100;
  const next = { ...patch };
  if (mask === 0) delete next.hoursError;
  const test = await imported(venue, next);
  const original = structuredClone(test.state.audits[0]);
  if (mask % 2 === 0) {
    test.actor = admin;
    delete test.args.serviceSecret;
    Date.now = () => issuedAt + 3 * 86_400_000;
  }
  const result = await test.call(rollbackReviewedVenueHours, test.args);
  const updatedAt = Math.max(test.args.expectedAfter.updatedAt + 1, Date.now());
  assert.deepEqual(test.state.venue, { ...venue, updatedAt });
  assert.equal(result.updatedAt, updatedAt);
  assert.equal(result.fingerprint, fingerprint(snapshot(test.state.venue)));
  assert.equal(result.revertedAuditLogId, original._id);
  assert.deepEqual(test.state.audits[0], original);
  assert.equal(test.state.audits.length, 2);
  const audit = test.state.audits[1];
  assert.equal(audit.actor, test.actor ?? "service:cron");
  assert.equal(audit.action, "venue.reviewed_hours_rolled_back");
  assert.equal(result.auditLogId, audit._id);
  assert.deepEqual(JSON.parse(audit.beforeJson).snapshot, test.args.expectedAfter);
  assert.deepEqual(JSON.parse(audit.afterJson).snapshot, snapshot(test.state.venue));
  assert.equal(JSON.parse(audit.afterJson).originalFingerprint, test.args.beforeFingerprint);
  assert.equal(JSON.parse(audit.afterJson).revertedAuditLogId, original._id);
  assert.ok(!JSON.stringify(test.state).includes(serviceSecret));
  assert.deepEqual(Object.keys(test.writes[0].changes).sort(), [...Object.keys(previous), "updatedAt"].sort());
  assert.equal(test.writes.length, 2);
  checks++;
  await rejects(test, /latest/);
}
for (const key of fields) {
  const test = await imported();
  const row = test.state.venue;
  row[key] = typeof row[key] === "number" ? row[key] + 1 : row[key] + "!";
  await rejects(test, /changed|matching/);
}
for (const alter of [
  t => delete t.args.serviceSecret,
  t => { t.args.serviceSecret = "invalid"; t.actor = "ordinary-user"; },
  t => t.args.id = "different",
  t => t.args.auditLogId = "other-audit",
  t => t.args.importId += "wrong",
  t => t.args.importActor = "another-actor",
  t => t.args.sourceUrls = ["https://example.org/other/"],
  t => t.args.reviewNote = "short",
  t => t.args.beforeFingerprint = t.args.afterFingerprint,
  t => t.args.afterFingerprint = t.args.beforeFingerprint,
  t => { t.args.expectedBefore.hoursJson = "forged"; t.args.beforeFingerprint = fingerprint(t.args.expectedBefore); },
  t => { t.args.expectedAfter.hoursError = "forged"; t.args.afterFingerprint = fingerprint(t.args.expectedAfter); },
  t => t.state.audits[0].beforeJson += " ",
  t => t.state.audits[0].afterJson += " ",
  t => t.state.audits[0].action = "venue.unrelated",
  t => t.state.audits[0].createdAt++,
  t => t.state.audits[0].venueId = "other",
  t => t.state.audits.push({ ...t.state.audits[0], _id: "newer" }),
  t => { t.state.venue.hoursJson = "forged"; t.args.expectedAfter.hoursJson = "forged";
    t.args.afterFingerprint = fingerprint(t.args.expectedAfter); },
]) {
  const test = await imported();
  alter(test);
  await rejects(test, /required|Rollback|changed/);
}
for (const fault of ["audit", "corrupt"]) {
  const test = await imported();
  test.fault = fault;
  await rejects(test, /Injected|readback/, false);
}
await rejects(await imported({ ...base, ...previous, hoursExpiresAt: issuedAt + 1 }), /stale/);
await rejects(await imported({ ...base, ...previous }, { ...patch, location: "Unrelated address" }), /changed/);
await rejects(await imported({ ...base, ...previous }, { hoursError: "only an error" }), /complete/);
const collision = await imported();
await assert.rejects(collision.call(patchVenueHours, {
  id: base._id, serviceSecret, patch: { hoursSource: "none" },
  expectedRefresh: { updatedAt: base.updatedAt, hoursJson: null, googlePlaceId: null, osmElementId: null, osmElementType: null },
}), /requires reviewed hours/);
await collision.call(patchVenueHours, { id: base._id, patch: { hoursError: "corrected independently" }, serviceSecret });
assert.equal(collision.state.venue.updatedAt, collision.args.expectedAfter.updatedAt);
await rejects(collision, /changed/);
console.log("Reviewed venue hours inverse passed", { checks, sparseCombinations: 64 });
