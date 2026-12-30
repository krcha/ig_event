"use client";

import type { LatLngTuple, Map as LeafletMap } from "leaflet";
import { Expand, LoaderCircle, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "@/i18n/client";
import { formatEventCount } from "@/lib/i18n/display";
import { publicText } from "@/lib/i18n/public-messages";
import { loadLeaflet } from "@/lib/maps/leaflet-loader";
import { isCoordinates } from "@/lib/travel/location";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import "leaflet/dist/leaflet.css";
import styles from "./route-map.module.css";

type Props = {
  events: readonly PlanEvent[];
  onSelect: (id: string) => void;
  label: string;
  unavailable: string;
};

type Stop = { id: string; number: number; name: string; point: LatLngTuple };

function fit(map: LeafletMap, stops: Stop[]) {
  map.fitBounds(stops.map(stop => stop.point), {
    paddingTopLeft: [30, 30], paddingBottomRight: [82, 48], maxZoom: 16, animate: false,
  });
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

export function RouteMap({ events, label, unavailable, onSelect }: Props) {
  const locale = useLocale();
  // Live plans refresh in the background. Keep the user's zoom on unchanged stops.
  const snapshot = JSON.stringify(events.flatMap((event, index) => {
    const coords = { latitude: event.venueLatitude, longitude: event.venueLongitude };
    if (!isCoordinates(coords)) return [];
    return [{ id: event._id, number: index + 1, name: [event.venue, event.title].filter(Boolean).join(" · "),
      point: [coords.latitude, coords.longitude] }];
  }));
  const stops = useMemo(() => JSON.parse(snapshot) as Stop[], [snapshot]);
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<LeafletMap | null>(null);
  const firstChoice = useRef<HTMLButtonElement>(null);
  const [choice, setChoice] = useState<{ items: Stop[]; trigger: HTMLButtonElement }>();
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const select = useRef(onSelect);
  useEffect(() => { select.current = onSelect; }, [onSelect]);

  useEffect(() => {
    if (!stops.length || !container.current) return;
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
      map = instance.current = view;
      view.attributionControl.setPrefix(false);
      L.control.zoom({ position: "topright", zoomInTitle: publicText(locale, "Zoom in"),
        zoomOutTitle: publicText(locale, "Zoom out") }).addTo(view);
      fit(view, stops);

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

      // Each segment is an estimate between two consecutive stops. A missing
      // location breaks the chain and keeps its number in the timeline.
      const legs: LatLngTuple[][] = [];
      stops.forEach((stop, i) => {
        const previous = stops[i - 1];
        if (previous && stop.number === previous.number + 1 &&
          (stop.point[0] !== previous.point[0] || stop.point[1] !== previous.point[1])) {
          legs.push([previous.point, stop.point]);
        }
      });
      if (legs.length) L.polyline(legs, {
        interactive: false, color: "var(--primary)", weight: 3, opacity: 1, dashArray: "5 7", className: styles.line,
      }).addTo(view);

      const pins = L.layerGroup().addTo(view);
      function drawPins() {
        pins.clearLayers();
        for (const { items } of pinGroups(view, stops)) {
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
      drawPins();
      view.on("zoomend", drawPins);
      observer = new ResizeObserver(() => {
        const { x, y } = view.getSize();
        if (cancelled || !node.clientWidth || !node.clientHeight || (x === node.clientWidth && y === node.clientHeight)) return;
        view.invalidateSize({ pan: false, animate: false });
        fit(view, stops);
      });
      observer.observe(node);
    }

    void open().catch(() => { if (!cancelled) setStatus("failed"); });
    return () => {
      cancelled = true;
      window.clearTimeout(deadline);
      observer?.disconnect();
      map?.remove();
      instance.current = null;
    };
  }, [stops, locale]);

  useEffect(() => { if (choice) firstChoice.current?.focus({ preventScroll: true }); }, [choice]);
  function close() {
    setChoice(undefined);
    requestAnimationFrame(() => choice?.trigger.focus({ preventScroll: true }));
  }

  if (!stops.length) return <p className={styles.message} role="status">{unavailable}</p>;
  const failed = status === "failed";
  return <div className={styles.frame} role="group" aria-label={label} aria-busy={status === "loading"}>
    <div className={styles.map} ref={container} inert={Boolean(choice) || failed}/>
    {status === "loading" && <LoaderCircle className={styles.spinner} size={22} aria-hidden="true"/>}
    {!failed && !choice && <button type="button" className={styles.reset} aria-label={publicText(locale, "Show all pins")}
      onClick={() => { if (instance.current) fit(instance.current, stops); }}><Expand size={17} aria-hidden="true"/></button>}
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
