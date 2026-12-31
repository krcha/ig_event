import type { Tally } from "./day-plan";
import type { PlanEvent } from "./plan-events";

function net(tally?: Tally): number {
  return tally ? tally.up - tally.down : 0;
}

export function onRoute(tally?: Tally): boolean {
  return net(tally) > 0;
}

// Private plans have no ballot. A shared plan with no votes has an empty route.
export function routeRows(rows: PlanEvent[], votes?: Record<string, Tally>): PlanEvent[] {
  return votes === undefined ? rows.slice() : rows.filter(row => onRoute(votes[row._id]));
}

export function byVotes(rows: PlanEvent[], votes: Record<string, Tally>): PlanEvent[] {
  return rows.slice().sort((a, b) => {
    const left = votes[a._id], right = votes[b._id];
    return net(right) - net(left) || (right?.up ?? 0) - (left?.up ?? 0);
  });
}

// The server requires every plan member exactly once. A valid manual order
// reserves slots for excluded events so they can return when the vote changes.
export function mergeRouteOrder(
  allIds: string[], previousOrder: string[] | undefined, visibleOrder: string[],
): string[] {
  const members = new Set(allIds);
  const excluded = new Set(members);
  const visible = visibleOrder.filter(id => excluded.delete(id));
  if (previousOrder?.length === members.size && previousOrder.every(id => members.delete(id))) {
    let next = 0;
    return previousOrder.map(id => excluded.has(id) ? id : visible[next++]);
  }
  return [...visible, ...excluded];
}
