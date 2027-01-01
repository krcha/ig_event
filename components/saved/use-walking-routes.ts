"use client";

import { useEffect, useMemo, useState } from "react";
import { useUserLocation } from "@/components/travel/user-location";
import { haversineMeters, isCoordinates, type Coordinates } from "@/lib/travel/location";
import { routingPoint, venuePoint } from "@/lib/travel/walking-network";
import { routeTables, walkingSegments, routeLines } from "@/lib/travel/walking-client";
import { planRoute } from "@/lib/user-library/plan-route";
import type { PlanEvent } from "@/lib/user-library/plan-events";

type Network<U> = {
  read: (key: string) => U | undefined;
  load: (key: string, personal: boolean) => { promise: Promise<U>; release: () => void };
};

function useNetwork<U>(input: unknown[], network: Network<U>, personal: boolean, attempt: number) {
  // Key by the rounded coordinates, not every refresh of a user's bookmarks or GPS.
  const key = input.length ? JSON.stringify(input) : "";
  const cached = useMemo(() => personal ? undefined : network.read(key), [personal, key, network]);
  const [state, setState] = useState<{ key: string; personal: boolean; attempt: number; result?: U; failed?: boolean }>();
  useEffect(() => {
    if (!key || cached) return;
    let active = true;
    let release: (() => void) | undefined;
    // Let an immediate cleanup cancel the effect without adding a timer to
    // the table request or the subsequent path request.
    queueMicrotask(() => {
      if (!active) return;
      const job = network.load(key, personal);
      release = job.release;
      void job.promise.then(result => {
        if (active) setState({ key, personal, attempt, result });
      }).catch(() => {
        if (active) setState({ key, personal, attempt, failed: true });
      });
    });
    return () => { active = false; release?.(); };
  }, [attempt, key, network, personal, cached]);
  if (cached) return { result: cached, failed: false };
  return state?.key === key && state.personal === personal && state.attempt === attempt ? state : undefined;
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
  const costs = useNetwork(points, routeTables, !!origin, attempt);
  const streets = costs?.result;
  const busy = !costs;
  const route = useMemo<ReturnType<typeof planRoute>>(() => {
    // Until the street costs arrive, render the timetable without spending a
    // second optimization pass on an empty matrix or inventing travel times.
    if (busy) return {
      stops: events.map(event => ({ event })), distanceMeters: 0, walkMinutes: 0,
      missing: events.filter(e => !isCoordinates({ latitude: e.venueLatitude, longitude: e.venueLongitude })).length,
    };
    return planRoute(events, { mode, votes, order, startMinutes, firstId, origin, streets, streetOnly: true });
  }, [busy, events, mode, votes, order, startMinutes, firstId, origin, streets]);

  const legs = route.stops.map(stop => ({ point: venuePoint(stop.event), connected: stop.distanceMeters !== undefined }));
  if (origin) legs.unshift({ point: routingPoint(origin), connected: false });
  const groups = walkingSegments(legs);
  // Once the table is ready the ordering, arrival estimates and navigation
  // links are final. Drawing the street line must never block starting.
  const lines = useNetwork(groups, routeLines, !!origin, attempt);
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
    busy, drawing: !!groups.length && !lines, failed, partial, hasDistance, retry: () => setAttempt(a => a + 1) };
}
