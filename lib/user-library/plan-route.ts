import { normalizeEventTime } from "../events/event-time";
import { NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR } from "../events/nightlife-date";
import { estimateTravel, isCoordinates, type Coordinates } from "../travel/location";
import type { PlanEvent } from "./plan-events";

type Options = {
  mode: "walk" | "votes" | "manual";
  votes?: Record<string, { up: number; down: number; mine: -1 | 0 | 1 }>;
  order?: readonly string[];
  /** Keep this eligible stop first while optimizing all subsequent visits. */
  firstId?: string;
  startMinutes?: number;
  origin?: Coordinates;
  /** Directed rows in input order, preceded by the origin when present. */
  streets?: {
    distances: readonly (readonly (number | null)[])[];
    durations: readonly (readonly (number | null)[])[];
  };
  streetOnly?: boolean;
};

type Stop = {
  event: PlanEvent;
  walkMinutes?: number;
  distanceMeters?: number;
  arrival?: number;
  conflict?: boolean;
};

const DAY = 1440;
const ROLLOVER = NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR * 60;
const VISIT = 30;

function minutes(text?: string) {
  if (text === "24:00") return 0;
  const parts = text?.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  return parts ? Number(parts[1]) * 60 + Number(parts[2]) : undefined;
}

function outingMinute(value: number) {
  return value < ROLLOVER ? value + DAY : value;
}

function hours(event: PlanEvent) {
  const known = event.timeStatus !== "unknown";
  const raw = normalizeEventTime(known ? event.time : undefined);
  const label = normalizeEventTime(known ? event.displayTimeLabel : undefined);
  const from = (known ? minutes(event.displayTimeStart) : undefined)
    ?? minutes(raw.startLabel) ?? minutes(label.startLabel) ?? minutes(event.routeStart);
  const until = (known ? minutes(event.displayTimeEnd) : undefined)
    ?? minutes(raw.endLabel) ?? minutes(label.endLabel) ?? minutes(event.routeEnd);
  const start = from === undefined ? undefined : outingMinute(from);
  let end = until;
  if (end !== undefined) {
    if (start === undefined) {
      if (end <= ROLLOVER) end += DAY;
    } else {
      while (end <= start) end += DAY;
    }
  }
  return { start, end };
}

function position(event: PlanEvent): Coordinates | undefined {
  const point = { latitude: event.venueLatitude, longitude: event.venueLongitude };
  return isCoordinates(point) ? point : undefined;
}

type Cost = { gaps: number; conflicts: number; prefix: number; score: number; distance: number };
function better(a: Cost, b: Cost) {
  // A missing street connection must never win by looking like a free shortcut.
  if (a.gaps !== b.gaps) return a.gaps < b.gaps;
  if (a.conflicts !== b.conflicts) return a.conflicts < b.conflicts;
  if (a.prefix !== b.prefix) return a.prefix > b.prefix;
  if (Math.abs(a.score - b.score) > 1e-6) return a.score < b.score;
  return a.distance < b.distance - 1e-6;
}

function walkingCosts(visits: { point?: Coordinates; event: PlanEvent }[], options: Options) {
  const { origin, streets } = options;
  const streetOnly = options.streetOnly || streets !== undefined;
  // Keep event indices stable for manual reordering and optimizer permutations.
  // Internally the origin occupies a final source row. It is never a destination.
  const offset = origin ? 1 : 0;
  const originIndex = origin ? visits.length : -1;
  const count = visits.length + offset;
  const matrix = () => Array.from({ length: count }, () => new Float64Array(visits.length).fill(Infinity));
  const meters = matrix(), minutes = matrix();
  const table = streets?.distances.length === count && streets.durations.length === count ? streets : undefined;
  for (let from = 0; from < count; from++) {
    const source = from === originIndex ? origin : visits[from].point;
    if (!isCoordinates(source)) continue;
    const row = from === originIndex ? 0 : from + offset;
    for (let to = 0; to < visits.length; to++) {
      const destination = visits[to].point;
      if (from === to || !destination) continue;
      if (streetOnly) {
        const distance = table?.distances[row]?.[to + offset];
        const seconds = table?.durations[row]?.[to + offset];
        if (distance == null || seconds == null || !Number.isFinite(distance) || !Number.isFinite(seconds) ||
          distance < 0 || seconds < 0 || (distance === 0) !== (seconds === 0)) continue;
        meters[from][to] = distance;
        minutes[from][to] = seconds / 60;
      } else if (from > to) {
        const venue = visits[from]?.event.venueId;
        const leg = venue && venue === visits[to].event.venueId
          ? { meters: 0, walkMinutes: 0 } : estimateTravel(source, destination);
        meters[from][to] = leg.meters;
        minutes[from][to] = leg.meters === 0 ? 0 : leg.walkMinutes;
        if (from !== originIndex) {
          meters[to][from] = meters[from][to];
          minutes[to][from] = minutes[from][to];
        }
      }
    }
  }
  return { streetOnly, meters, minutes, originIndex };
}

function optimize(seed: number[], cost: (path: number[]) => Cost, meters: Float64Array[]) {
  // Small outings are cheap enough to compare in full (at most 5,040 orders).
  // Sometimes two simultaneous swaps are needed to reach every venue in time.
  if (seed.length <= 7) {
    let winner = seed.slice(), best = cost(seed);
    function search(at: number) {
      if (at === seed.length) {
        const next = cost(seed);
        if (better(next, best)) {
          best = next;
          winner = seed.slice();
        }
        return;
      }
      for (let i = at; i < seed.length; i++) {
        [seed[at], seed[i]] = [seed[i], seed[at]];
        search(at + 1);
        [seed[at], seed[i]] = [seed[i], seed[at]];
      }
    }
    search(0);
    return winner;
  }
  // Cheapest insertion lets untimed stops fill gaps between appointments.
  // For large read-only plans try both ends and both sides of the nearest stop.
  let route: number[] = [];
  for (const id of seed) {
    let nearest = 0;
    if (seed.length > 100) {
      for (let i = 1; i < route.length; i++) {
        if (meters[id][route[i]] < meters[id][route[nearest]]) nearest = i;
      }
    }
    let best = route.length;
    let bestCost: Cost | undefined;
    for (let at = route.length; at >= 0; at--) {
      if (seed.length > 100 && at !== 0 && at !== route.length && at !== nearest && at !== nearest + 1) continue;
      route.splice(at, 0, id);
      const next = cost(route);
      if (!bestCost || better(next, bestCost)) {
        bestCost = next;
        best = at;
      }
      route.splice(at, 1);
    }
    route.splice(best, 0, id);
  }

  // Uncross walking legs with 2-opt. Re-evaluate the entire timetable on every
  // reversal since a shorter leg may still make a later appointment impossible.
  let best = cost(route);
  for (let pass = 0; pass < 3 && route.length <= 100; pass++) {
    let improved = false;
    for (let i = 0; i < route.length - 1; i++) {
      for (let j = i + 1; j < route.length; j++) {
        const candidate = route.slice();
        for (let a = i, b = j; a < b; a++, b--) {
          [candidate[a], candidate[b]] = [candidate[b], candidate[a]];
        }
        const next = cost(candidate);
        if (better(next, best)) {
          best = next;
          route = candidate;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return route;
}

/** A single Belgrade outing. Arrival is the estimated time of entry, including
 * waits, on a 07:00–30:59 clock. Totals include available legs from the origin
 * through the last venue. Street arrivals stop at the first missing connection. */
export function planRoute(events: readonly PlanEvent[], options: Options) {
  const visits = events.map(event => {
    const vote = options.mode === "votes" ? options.votes?.[event._id] : undefined;
    const net = vote ? vote.up - vote.down : 0;
    return { event, ...hours(event), point: position(event), votes: Number.isFinite(net) ? net : 0 };
  });
  const missing = visits.filter(visit => !visit.point).length;
  const seed = visits.map((_, index) => index);
  const { streetOnly, meters, minutes: walking, originIndex } = walkingCosts(visits, options);
  let first = Infinity;
  let deadline = Infinity;
  for (const a of visits) {
    if (a.start !== undefined) first = Math.min(first, a.start);
    else if (a.end !== undefined) deadline = Math.min(deadline, a.end);
  }

  const start = options.startMinutes;
  const anchor = start !== undefined && Number.isFinite(start) && start >= 0
    ? outingMinute(Math.floor(start))
    : Number.isFinite(first) ? Math.max(ROLLOVER, Math.min(first, deadline - VISIT)) : undefined;

  function evaluate(path: number[], stops?: Stop[]): Cost {
    let clock = anchor ?? ROLLOVER;
    let conflicts = 0, score = 0, previousPoint = originIndex;
    let gaps = 0, prefix = path.length, distance = 0;
    for (let i = 0; i < path.length; i++) {
      const index = path[i];
      const visit = visits[index];
      const previous = i ? path[i - 1] : originIndex;
      const stop: Stop | undefined = stops ? { event: visit.event } : undefined;
      const from = streetOnly ? previous : previousPoint;
      if (from !== -1 && (streetOnly || visit.point)) {
        const length = meters[from][index];
        const duration = walking[from][index];
        if (Number.isFinite(duration)) {
          const walk = Math.ceil(duration);
          clock += walk;
          distance += length;
          score += streetOnly ? duration : length / 60;
          if (stop && from === previous) {
            stop.distanceMeters = streetOnly ? length : Math.round(length);
            stop.walkMinutes = walk;
          }
        } else {
          if (!gaps) prefix = i;
          gaps++;
        }
      }
      if (visit.point) previousPoint = index;
      if (i && visit.event.venueId && visit.event.venueId === visits[previous].event.venueId) score -= 8;
      if (i && !!visit.point !== !!visits[previous].point) score += 4;

      const arrival = Math.max(clock, visit.start ?? clock);
      const closed = visit.end !== undefined && arrival >= visit.end;
      if (closed) conflicts++;
      // Compare walking, waiting, and late starts in minute-sized units. A lone
      // start is a target, whereas a published range allows a flexible arrival.
      score += (arrival - clock) * 0.2;
      if (visit.start !== undefined) score += (arrival - visit.start) * (visit.end === undefined ? 2 : 0.05);
      if (visit.end !== undefined && closed) score += arrival - visit.end;
      score += visit.votes * i * 8;
      if (stop && stops) {
        if (anchor !== undefined && !gaps) stop.arrival = arrival;
        if (closed) stop.conflict = true;
        stops.push(stop);
      }
      clock = closed ? arrival : Math.min(arrival + VISIT, visit.end ?? Infinity);
    }
    return { conflicts, score, distance, gaps, prefix };
  }

  let path: number[];
  if (options.mode === "manual") {
    const ranks = new Map<string, number>();
    for (const id of options.order ?? []) if (!ranks.has(id)) ranks.set(id, ranks.size);
    const rank = (i: number) => ranks.get(visits[i].event._id) ?? ranks.size;
    path = seed.sort((a, b) => rank(a) - rank(b));
  } else {
    seed.sort((i, j) => {
      const a = visits[i], b = visits[j];
      return (a.end ?? a.start ?? Infinity) - (b.end ?? b.start ?? Infinity) ||
        b.votes - a.votes || Number(!!b.point) - Number(!!a.point) ||
        (a.event._id < b.event._id ? -1 : a.event._id > b.event._id ? 1 : 0);
    });
    const fixed = options.firstId && seed.find(i => visits[i].event._id === options.firstId);
    // Evaluate every candidate with the fixed prefix, including its travel,
    // waiting and visit time. Moving a stop after optimization can miss a
    // deadline or strand the rest of the walk on the wrong side of a river.
    path = typeof fixed === "number"
      ? [fixed, ...optimize(seed.filter(i => i !== fixed), tail => evaluate([fixed, ...tail]), meters)]
      : optimize(seed, evaluate, meters);
  }

  const stops: Stop[] = [];
  evaluate(path, stops);
  let distanceMeters = 0, walkMinutes = 0;
  for (const stop of stops) {
    distanceMeters += stop.distanceMeters ?? 0;
    walkMinutes += stop.walkMinutes ?? 0;
  }
  return { stops, distanceMeters, walkMinutes, missing };
}
