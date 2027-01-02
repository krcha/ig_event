import assert from "node:assert/strict";
import "../convex/events.ts";
import { apply, preview } from "../convex/internal/agapeCorrection.ts";
import { agapeProgrammeKey } from "../lib/events/reviewed-programme-occurrence-titles.ts";
import { sourceOccurrenceRepresentativeMatchesExpected as matches } from "../lib/events/source-occurrence-representation.ts";

const expected = {
  key: agapeProgrammeKey, title: "Na Bogojavljensku noć", date: "2027-01-19",
  time: "20:00", venue: "Akademija 28", artists: ["Aleksandar Praščević", "Aleksandar Gajić"],
};
function representative(patch = {}) {
  const event = { ...expected, sourceOccurrenceKey: expected.key, title: "Muzički Agape", status: "approved",
    artists: ["Aleksandar Praščević", "Aleksandar Gajšek"], ...patch };
  return { ...event, normalizedFieldsJson: JSON.stringify({
    title: event.title, normalizedDate: event.date, time: event.time, artists: event.artists, normalizedVenue: event.venue,
  }) };
}
assert.ok(matches(representative(), expected));
for (const change of [
  { sourceOccurrenceKey: "another-occurrence" }, { status: "pending" }, { status: "rejected" },
  { title: "Agape" }, { venue: "Different venue" }, { date: "2027-01-20" }, { time: "21:00" },
  { artists: ["Peca Popović", "Aleksandar Gajšek"] }, { artists: ["Aleksandar Praščević"] },
]) assert.equal(matches(representative(change), expected), false, JSON.stringify(change));
for (const change of [
  { key: "another-occurrence" }, { date: "2027-01-18" }, { time: undefined }, { title: "Other event" },
  { artists: ["Peca Popović", "Aleksandar Gajić"] }, { artists: [] }, { venue: "Other venue" },
]) assert.equal(matches(representative(), { ...expected, ...change }), false, JSON.stringify(change));

// Both entry points must reject a partial or stale group before any writes.
const now = Date.now;
try {
  Date.now = () => Date.UTC(2026, 11, 31);
  const rows = ["first", "second", "latest"].map(id => ({ id, expectedUpdatedAt: 5 }));
  const ctx = { db: { get: async id => ({ _id: id, updatedAt: 6 }) } };
  for (const endpoint of [preview, apply]) {
    await assert.rejects(endpoint._handler(ctx, { rows: rows.slice(1) }), /Invalid guest change/);
    await assert.rejects(endpoint._handler(ctx, { rows }), /Programme changed/);
  }
} finally {
  Date.now = now;
}
