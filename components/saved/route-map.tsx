"use client";

import type { LatLngBounds, LatLngTuple, Map as LeafletMap } from "leaflet";
import { Expand, LoaderCircle, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "@/i18n/client";
import { formatEventCount } from "@/lib/i18n/display";
import { publicText } from "@/lib/i18n/public-messages";
import { loadLeaflet } from "@/lib/maps/leaflet-loader";
import { isCoordinates, type Coordinates } from "@/lib/travel/location";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import "leaflet/dist/leaflet.css";
import styles from "./route-map.module.css";

type Props = {
  events: readonly PlanEvent[];
  onSelect: (id: string) => void;
  label: string;
  unavailable: string;
  origin?: Coordinates;
  originLabel?: string;
  paths?: readonly [number, number][][];
  drawing: boolean;
};

type Stop = { id: string; number: number; name: string; point: LatLngTuple };
type Route = Pick<Props, "origin" | "originLabel" | "paths"> & { stops: Stop[] };

function fit(map: LeafletMap, bounds: LatLngBounds, hasOrigin: boolean) {
  map.fitBounds(bounds, {
    paddingTopLeft: [30, hasOrigin ? 52 : 30], paddingBottomRight: [82, 48], maxZoom: 16, animate: false,
  });
}

function samePaths(a: Route["paths"] = [], b: Route["paths"] = []) {
  return a === b || (a.length === b.length && a.every((path, i) => path === b[i] ||
    (Array.isArray(path) && Array.isArray(b[i]) && path.length === b[i].length &&
      path.every((point, j) => Array.isArray(point) && point.length === 2 && b[i][j]?.length === 2 &&
        point[0] === b[i][j][0] && point[1] === b[i][j][1]))));
}

// Group overlapping tap targets at the current zoom, without moving any coordinates.
function pinGroups(map: LeafletMap, stops: Stop[]) {
  const groups: { x: number; y: number; items: Stop[] }[] = [];
  for (const stop of stops) {
    const { x, y } = map.project(stop.point);
    const match = groups.find(p => Math.abs(p.x - x) < 44 && Math.abs(p.y - y) < 44);
    if (match) match.items.push(stop);
    else groups.push({ x, y, items: [stop] });
  }
  return groups;
}

export function RouteMap({ events, label, unavailable, onSelect, origin, originLabel, paths, drawing }: Props) {
  const locale = useLocale();
  // Live plans refresh in the background. Keep the user's zoom on unchanged stops.
  const snapshot = JSON.stringify(events.flatMap((event, index) => {
    const coords = { latitude: event.venueLatitude, longitude: event.venueLongitude };
    if (!isCoordinates(coords)) return [];
    return [{ id: event._id, number: index + 1, name: [event.venue, event.title].filter(Boolean).join(" · "),
      point: [coords.latitude, coords.longitude] }];
  }));
  const stops = useMemo(() => JSON.parse(snapshot) as Stop[], [snapshot]);
  const hasStops = stops.length > 0;
  const container = useRef<HTMLDivElement>(null);
  const reset = useRef<(() => void) | null>(null);
  const drawRoute = useRef<((route: Route) => void) | null>(null);
  const route = useRef<Route>({ stops });
  const firstChoice = useRef<HTMLButtonElement>(null);
  const [choice, setChoice] = useState<{ items: Stop[]; trigger: HTMLButtonElement }>();
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const select = useRef(onSelect);
  useEffect(() => { select.current = onSelect; }, [onSelect]);

  // Only the current geometry is kept in the mounted map. An empty update
  // removes the previous path before paint, including during a new request.
  useLayoutEffect(() => {
    route.current = { origin: isCoordinates(origin) ? origin : undefined, originLabel, paths, stops };
    drawRoute.current?.(route.current);
  }, [origin, originLabel, paths, stops]);

  useLayoutEffect(() => {
    if (!hasStops || !container.current) return;
    const node = container.current;
    let cancelled = false;
    let observer: ResizeObserver | undefined;
    let map: LeafletMap | undefined;
    let deadline: number | undefined;
    setStatus("loading");
    setChoice(undefined);

    async function open() {
      const L = await loadLeaflet();
      if (cancelled) return;
      const view = L.map(node, {
        zoomControl: false, scrollWheelZoom: false, fadeAnimation: false, zoomAnimation: false,
        markerZoomAnimation: false, maxZoom: 19,
      });
      map = view;
      view.attributionControl.setPrefix(false);
      L.control.zoom({ position: "topright", zoomInTitle: publicText(locale, "Zoom in"),
        zoomOutTitle: publicText(locale, "Zoom out") }).addTo(view);
      const streets = L.layerGroup().addTo(view);
      const pins = L.layerGroup().addTo(view);
      let previous: Route | undefined;
      let bounds: LatLngBounds;
      const refit = () => fit(view, bounds, Boolean(previous?.origin));
      reset.current = refit;
      drawRoute.current = next => {
        const start = next.origin;
        // Keep the map, tiles and listeners alive when the order changes.
        const moved = previous?.stops !== next.stops;
        const same = previous && !moved && previous.origin?.latitude === start?.latitude &&
          previous.origin?.longitude === start?.longitude && samePaths(previous.paths, next.paths);
        if (same && previous?.originLabel === next.originLabel) return;
        streets.clearLayers();
        previous = next;
        bounds = L.latLngBounds(next.stops.map(stop => stop.point));
        // GeoJSON supplies longitude first. Reject an entire malformed leg
        // instead of joining points across a gap in the routing response.
        for (const path of next.paths ?? []) {
          if (!Array.isArray(path) || path.length < 2 || !path.every(point => Array.isArray(point) && point.length === 2 &&
            isCoordinates({ longitude: point[0], latitude: point[1] }))) continue;
          const street = L.polyline(path.map(([lon, lat]): LatLngTuple => [lat, lon]), {
            interactive: false, color: "var(--primary)", weight: 4, dashArray: "1 8", lineCap: "round", opacity: 1, className: styles.line,
          }).addTo(streets);
          bounds.extend(street.getBounds());
        }
        if (start) {
          const point: LatLngTuple = [start.latitude, start.longitude];
          bounds.extend(point);
          const badge = document.createElement("span");
          badge.textContent = next.originLabel?.trim() || publicText(locale, "Your location");
          badge.title = badge.textContent;
          badge.setAttribute("role", "img");
          badge.setAttribute("aria-label", badge.textContent);
          L.marker(point, {
            interactive: false, keyboard: false, zIndexOffset: -1000,
            icon: L.divIcon({ html: badge, className: styles.origin, iconSize: [18, 18] }),
          }).addTo(streets);
          if (point[1] > bounds.getCenter().lng) badge.className = styles.alignRight;
        }
        if (!same) refit();
        if (moved) {
          setChoice(undefined);
          drawPins();
        }
      };
      drawRoute.current(route.current);

      const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        maxZoom: 19, referrerPolicy: "strict-origin",
      });
      let loaded = false;
      const failed = () => { if (!cancelled && !loaded) setStatus("failed"); };
      deadline = window.setTimeout(failed, 15_000);
      tiles.once("tileload", () => {
        loaded = true;
        window.clearTimeout(deadline);
        if (!cancelled) setStatus("ready");
      });
      tiles.once("load", failed);
      tiles.addTo(view);

      function drawPins() {
        pins.clearLayers();
        for (const { items } of pinGroups(view, route.current.stops)) {
          const first = items[0];
          const shared = items.length > 1;
          const button = document.createElement("button");
          button.type = "button";
          button.className = styles.pin;
          button.textContent = String(first.number);
          if (shared) {
            const count = document.createElement("sup");
            count.textContent = "+" + (items.length - 1);
            button.append(count);
          }
          button.title = shared ? formatEventCount(locale, items.length) + " · " + publicText(locale, "Show events.")
            : first.number + " · " + first.name;
          button.setAttribute("aria-label", button.title);
          L.DomEvent.disableClickPropagation(button);
          button.onfocus = () => {
            if (button.matches(":focus-visible")) view.panInside(first.point, {
              paddingTopLeft: [28, 28], paddingBottomRight: [80, 48], animate: false,
            });
          };
          button.onclick = () => shared ? setChoice({ items, trigger: button }) : select.current(first.id);
          L.marker(first.point, { keyboard: false, riseOnHover: true,
            icon: L.divIcon({ html: button, className: styles.marker, iconSize: [44, 44] }),
          }).addTo(pins);
        }
      }
      view.on("zoomend", drawPins);
      observer = new ResizeObserver(() => {
        const { x, y } = view.getSize();
        if (cancelled || !node.clientWidth || !node.clientHeight || (x === node.clientWidth && y === node.clientHeight)) return;
        view.invalidateSize({ pan: false, animate: false });
        refit();
      });
      observer.observe(node);
    }

    void open().catch(() => { if (!cancelled) setStatus("failed"); });
    return () => {
      cancelled = true;
      window.clearTimeout(deadline);
      observer?.disconnect();
      map?.remove();
      drawRoute.current = null;
      reset.current = null;
    };
  }, [hasStops, locale]);

  useEffect(() => { if (choice) firstChoice.current?.focus({ preventScroll: true }); }, [choice]);
  function close() {
    setChoice(undefined);
    requestAnimationFrame(() => choice?.trigger.focus({ preventScroll: true }));
  }

  if (!stops.length) return <p className={styles.message} role="status">{unavailable}</p>;
  const failed = status === "failed";
  const loading = !failed && (status === "loading" || drawing);
  return <div className={styles.frame} role="group" aria-label={label} aria-busy={loading}>
    <div className={styles.map} ref={container} inert={Boolean(choice) || failed}/>
    {loading && <LoaderCircle className={styles.spinner} size={22} aria-hidden="true"/>}
    {!failed && !choice && <button type="button" className={styles.reset} aria-label={publicText(locale, "Show all pins")}
      onClick={() => reset.current?.()}><Expand size={17} aria-hidden="true"/></button>}
    {(choice || failed) && <div className={styles.options} onKeyDown={event => {
      if (choice && event.key === "Escape") { event.stopPropagation(); close(); }
    }}>
      {choice ? <button type="button" aria-label={publicText(locale, "Close details")} className={styles.close}
        onClick={close}><X size={19} aria-hidden="true"/></button> : <p className={styles.message} role="status">{unavailable}</p>}
      {(choice?.items ?? stops).map((stop, index) => <button type="button" key={stop.id} className={styles.option}
        ref={index === 0 ? firstChoice : undefined}
        onClick={() => { setChoice(undefined); onSelect(stop.id); }}>
        <b>{stop.number}</b><span>{stop.name}</span>
      </button>)}
    </div>}
  </div>;
}
