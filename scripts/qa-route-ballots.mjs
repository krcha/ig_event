import assert from "node:assert/strict";
import { byVotes, mergeRouteOrder, onRoute, routeRows } from "../lib/user-library/route-ballots.ts";
import { validPlanIds } from "../lib/user-library/shared-plan-store.ts";

const tally = (up, down, mine = 0) => Object.freeze({ up, down, mine });
assert.equal(onRoute(), false);
assert.equal(onRoute(tally(0, 0)), false);
assert.equal(onRoute(tally(1, 1, 1)), false);
assert.equal(onRoute(tally(1, 2, 1)), false);
assert.equal(onRoute(tally(2, 1, -1)), true);
assert.equal(onRoute(tally(1, 0)), true);

const rows = Object.freeze(["a", "b", "c", "d", "e", "f", "g"].map(_id => Object.freeze({ _id })));
const votes = Object.freeze({
  a: tally(1, 1, 1), b: tally(2, 1, -1), c: tally(1, 0), d: tally(2, 1, 1),
  e: tally(1, 2), f: tally(2, 0),
});
const ids = list => list.map(row => row._id).join("");
assert.equal(ids(routeRows(rows)), "abcdefg");
assert.deepEqual(routeRows(rows, {}), []);
assert.equal(ids(routeRows(rows, votes)), "bcdf");
assert.equal(ids(byVotes(rows, votes)), "fbdcage", "Rank every row by net votes, then upvotes, preserving ties.");
assert.equal(ids(byVotes(rows, {})), "abcdefg");
assert.equal(ids(byVotes(routeRows(rows, votes), votes)), "fbdc");
assert.equal(ids(rows), "abcdefg");

const all = Object.freeze(["a", "b", "c", "d", "e"]);
const previous = Object.freeze(["d", "c", "e", "b", "a"]);
const visible = Object.freeze(["a", "d", "b"]);
const moved = mergeRouteOrder(all, previous, visible);
assert.deepEqual(moved, ["a", "c", "e", "d", "b"]);
assert.deepEqual(mergeRouteOrder(all, moved, ["b", "a", "c", "d"]), ["b", "a", "e", "c", "d"]);
assert.deepEqual(mergeRouteOrder(all, previous, []), previous);
assert.deepEqual(mergeRouteOrder(all, undefined, visible), ["a", "d", "b", "c", "e"]);
assert.deepEqual(mergeRouteOrder(all, [], []), all);
assert.deepEqual(mergeRouteOrder([], undefined, ["gone"]), []);
assert.deepEqual(mergeRouteOrder(all, previous, ["gone", "a", "d", "d", "b"]), moved);
for (const stale of [["c"], ["b", "b", "a", "d", "e"], ["gone", "d", "a", "b", "e"]]) {
  assert.deepEqual(mergeRouteOrder(all, stale, visible), ["a", "d", "b", "c", "e"]);
}

const members = Array.from({ length: 100 }, (_, i) => i.toString(32).padStart(32, "0"));
const prior = [...members].reverse();
const eligible = members.filter((_, index) => index % 3 === 0);
const full = mergeRouteOrder(members, prior, eligible);
assert.ok(validPlanIds(full));
assert.deepEqual(full.filter(id => eligible.includes(id)), eligible);
assert.deepEqual([...full].sort(), [...members].sort());
prior.forEach((id, index) => {
  if (!eligible.includes(id)) assert.equal(full[index], id);
});

console.log("Route ballot QA passed for private and shared plans, vote ties, excluded slots and complete manual orders.");
