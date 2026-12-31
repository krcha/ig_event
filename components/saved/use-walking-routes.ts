"use client";

import { useEffect, useMemo, useState } from "react";
import { useUserLocation } from "@/components/travel/user-location";
import { haversineMeters, type Coordinates } from "@/lib/travel/location";
import { routingPoint, venuePoint } from "@/lib/travel/walking-network";
import { walkingTable, walkingSegments, walkingPaths } from "@/lib/travel/walking-client";
import { planRoute } from "@/lib/user-library/plan-route";
import type { PlanEvent } from "@/lib/user-library/plan-events";

function useNetwork<T, U>(input: T, run: (data: T, signal: AbortSignal) => Promise<U>, attempt: number) {
  // Key by the rounded coordinates, not every refresh of a user's bookmarks or GPS.
  const key = JSON.stringify(input);
  const [state, setState] = useState<{ key: string; attempt: number; result?: U; failed?: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void run(JSON.parse(key), controller.signal).then(result => {
        if (!controller.signal.aborted) setState({ key, attempt, result });
      }).catch(() => {
        if (!controller.signal.aborted) setState({ key, attempt, failed: true });
      });
    }, 130);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [attempt, key, run]);
  return state?.key === key && state.attempt === attempt ? state : undefined;
}

function fix(point: Coordinates) {
  return { latitude: Number(point.latitude.toFixed(5)), longitude: Number(point.longitude.toFixed(5)) };
}

const originKey = "eventzeka.planner.useLocation";
function preferLocation() {
  try { return sessionStorage.getItem(originKey) !== "off"; } catch { return true; }
}

type Schedule = Pick<Parameters<typeof planRoute>[1], "mode" | "votes" | "order" | "startMinutes" | "firstId">;

export function useWalkingRoutes(events: PlanEvent[], { mode, votes, order, startMinutes, firstId }: Schedule) {
  const location = useUserLocation();
  const [fromHere, setFromHere] = useState(preferLocation);
  const [position, setPosition] = useState(() => fromHere && location.position ? fix(location.position) : undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const point = location.position;
    if (point && fromHere) {
      setPosition(prev => !prev || haversineMeters(prev, point) > 40 ? fix(point) : prev);
    } else if (!fromHere || location.status !== "loading") {
      setPosition(undefined);
    }
  }, [fromHere, location.status, location.position]);

  const outside = fromHere && position && !routingPoint(position);
  const origin = fromHere && !outside && location.status !== "error" ? position : undefined;
  const points = events.map(venuePoint);
  if (origin) points.unshift(routingPoint(origin));
  const costs = useNetwork(points, walkingTable, attempt);
  const streets = costs?.result;
  const route = useMemo(() => planRoute(events, { mode, votes, order, startMinutes, firstId, origin, streets, streetOnly: true }),
    [events, mode, votes, order, startMinutes, firstId, origin, streets]);

  const legs = route.stops.map(stop => ({ point: venuePoint(stop.event), connected: stop.distanceMeters !== undefined }));
  if (origin) legs.unshift({ point: routingPoint(origin), connected: false });
  const groups = walkingSegments(legs);
  const lines = useNetwork(groups, walkingPaths, attempt);
  const busy = !costs || (!!groups.length && !lines);
  const failed = costs?.failed || lines?.failed;
  const partial = legs.slice(1).some(leg => !leg.connected);
  const hasDistance = legs.some(leg => leg.connected);

  function toggleOrigin() {
    // Only the switch survives tab changes. Never persist the fix.
    try { sessionStorage.setItem(originKey, origin ? "off" : "on"); } catch {}
    if (origin) { setFromHere(false); return; }
    setFromHere(true);
    if (location.position && !outside) setPosition(fix(location.position));
    else location.requestLocation();
  }

  return { route, origin, outside, toggleOrigin, locating: fromHere && !position && location.status === "loading",
    locationError: fromHere ? location.error : null, paths: lines?.result,
    busy, failed, partial, hasDistance, retry: () => setAttempt(a => a + 1) };
}
