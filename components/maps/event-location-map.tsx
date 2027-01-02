"use client";
import { LocalizedElement, PublicText } from "@/components/i18n/public-text";
import { useLocale } from "@/i18n/client";
import { localizeHref } from "@/i18n/config";
import { publicText } from "@/lib/i18n/public-messages";
import { formatEventCount, formatVenueCount } from "@/lib/i18n/display";


import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Expand, LoaderCircle, LocateFixed, MapPin } from "lucide-react";
import type { Map as LeafletMap, Marker } from "leaflet";
import type { CityFilter } from "@/lib/events/event-city";
import type { EventMapLocation } from "@/lib/events/event-map";
import { getEventSessionLabel } from "@/lib/events/event-session";
import { resolveEventTimePresentation } from "@/lib/events/event-time-presentation";
import { OPEN_NOW_POSSIBLE_LABEL } from "@/components/events/open-now-status";
import { EventPostViewer } from "@/components/calendar/event-post-button";
import { cn } from "@/lib/utils";
import { loadLeaflet } from "@/lib/maps/leaflet-loader";
import "leaflet/dist/leaflet.css";
import "./event-map.css";

const BELGRADE_CENTER: [number, number] = [44.8125, 20.4612];
const BELGRADE_ZOOM = 14;
// Viewports only. Markers always use the venue's own coordinates.
const cityViews: Record<Exclude<CityFilter, "all" | "other">, [number, number]> = {
  belgrade: BELGRADE_CENTER, "novi-sad": [45.255, 19.845], kragujevac: [44.012, 20.911],
  krusevac: [43.584, 21.346], nis: [43.32, 21.9], arandjelovac: [44.308, 20.561],
  sombor: [45.771, 19.113], cacak: [43.892, 20.348], palic: [46.091, 19.779],
  pancevo: [44.873, 20.64], sarajevo: [43.857, 18.414], sofia: [42.697, 23.322],
  uzice: [43.856, 19.844], valjevo: [44.269, 19.887], zrenjanin: [45.378, 20.39],
  pozarevac: [44.619, 21.188], vranje: [42.547, 21.906], vrsac: [45.129, 21.311],
  "velika-gorica": [45.719, 16.072],
  sopot: [44.479, 20.528], obrenovac: [44.685, 20.202], zagreb: [45.799, 15.971], paris: [48.861, 2.351],
};

type EventLocationMapProps = {
  className?: string;
  controls?: ReactNode;
  filters?: ReactNode;
  fitSelection?: boolean;
  city?: CityFilter;
  locations: EventMapLocation[];
  selectedLocationId: string | null;
  onSelectLocation: (id: string) => void;
  possibleEventIds?: readonly string[];
  loadingEvents?: boolean;
};

// Desktop pins correspond to numbered rows. On phones tapping a circle
// opens all programmes under that finger. Zooming in separates nearby venues.
// Project in world pixels so panning doesn't reshuffle groups.
export function groupMapPins(locations: EventMapLocation[], project?: (point: [number, number]) => { x: number; y: number }) {
  type Pin = { location: EventMapLocation; number: number };
  const anchors: { x: number; y: number; pins: Pin[] }[] = [];
  const exact = new Map<string, Pin[]>();
  locations.forEach((location, index) => {
    const point: [number, number] = [location.latitude, location.longitude];
    const id = point.join(",");
    let pins = exact.get(id);
    if (!pins) {
      const pixel = project?.(point);
      const near = pixel && anchors.find(anchor => Math.hypot(anchor.x - pixel.x, anchor.y - pixel.y) < 46);
      pins = near?.pins ?? [];
      if (!near) anchors.push({ x: pixel?.x ?? 0, y: pixel?.y ?? 0, pins });
      exact.set(id, pins);
    }
    pins.push({ location, number: index + 1 });
  });
  return anchors.map(anchor => anchor.pins);
}

export function EventLocationMap({ className, controls, filters, fitSelection, city = "belgrade", locations, selectedLocationId, onSelectLocation, possibleEventIds = [], loadingEvents = false }: EventLocationMapProps) {
  const locale = useLocale();
  const center = city === "other" || city === "all" ? BELGRADE_CENTER : cityViews[city];
  const locationsSnapshot = useMemo(() => JSON.stringify(locations), [locations]);
  const mapLocations = useMemo(() => JSON.parse(locationsSnapshot) as EventMapLocation[], [locationsSnapshot]);
  const possibleIdsSnapshot = JSON.stringify(possibleEventIds);
  const possibleIds = useMemo(() => new Set<string>(JSON.parse(possibleIdsSnapshot)), [possibleIdsSnapshot]);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapInstanceId = useId();
  const mapRef = useRef<LeafletMap | null>(null);
  const markersRef = useRef(new Map<string, Marker>());
  const popupButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const resetMapRef = useRef<(() => void) | null>(null);
  const locateUserRef = useRef<(() => void) | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [tilesUnavailable, setTilesUnavailable] = useState(false);
  const [locationStatus, setLocationStatus] = useState<"idle" | "locating" | "ready" | "error">("idle");
  const [locationMessage, setLocationMessage] = useState("");
  const [postId, setPostId] = useState<string>();
  const postTrigger = useRef<HTMLButtonElement>(null);
  const post = postId ? mapLocations.flatMap(location => location.events).find(event => event._id === postId) : undefined;

  useEffect(() => {
    let cancelled = false;
    let resizeObserver: ResizeObserver | undefined;
    let removeViewportListener: (() => void) | undefined;
    let locationWatchId: number | undefined;
    const markers = markersRef.current;
    const popupButtons = popupButtonsRef.current;
    setStatus("loading");
    setTilesUnavailable(false);
    setLocationStatus("idle");
    setLocationMessage("");

    async function initializeMap() {
      const L = await loadLeaflet();
      if (cancelled || !containerRef.current) return;
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const desktopViewport = window.matchMedia("(min-width: 1024px)");
      const map = L.map(containerRef.current, {
        center,
        zoom: BELGRADE_ZOOM,
        scrollWheelZoom: false,
        zoomControl: false,
        dragging: !loadingEvents,
        touchZoom: !loadingEvents,
        doubleClickZoom: !loadingEvents,
        keyboard: !loadingEvents,
        zoomAnimation: !reducedMotion,
        fadeAnimation: !reducedMotion,
        markerZoomAnimation: !reducedMotion,
      });
      mapRef.current = map;
      const locationPane = map.createPane("user-location");
      locationPane.style.zIndex = "625";
      locationPane.style.pointerEvents = "none";
      let userMarker: ReturnType<typeof L.circleMarker> | undefined;
      let accuracyCircle: ReturnType<typeof L.circle> | undefined;
      let locationRequest = 0;
      locateUserRef.current = () => {
        if (!navigator.geolocation) {
          setLocationStatus("error");
          setLocationMessage("Your browser does not support location. Try another browser.");
          return;
        }
        if (locationWatchId !== undefined) navigator.geolocation.clearWatch(locationWatchId);
        const request = ++locationRequest;
        let centerOnNextFix = true;
        setLocationStatus("locating");
        setLocationMessage("");
        locationWatchId = navigator.geolocation.watchPosition((position) => {
          if (cancelled || request !== locationRequest) return;
          const { latitude, longitude, accuracy } = position.coords;
          if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy)) return;
          const point: [number, number] = [latitude, longitude];
          if (accuracyCircle) {
            accuracyCircle.setLatLng(point).setRadius(Math.max(accuracy, 0));
            userMarker?.setLatLng(point);
          } else {
            accuracyCircle = L.circle(point, {
              radius: Math.max(accuracy, 0),
              pane: "user-location",
              color: "var(--info, #60a5fa)",
              weight: 1,
              fillColor: "var(--info, #3b82f6)",
              fillOpacity: 0.12,
              interactive: false,
            }).addTo(map);
            userMarker = L.circleMarker(point, {
              radius: 8,
              pane: "user-location",
              className: "event-map-user-location",
              color: "#ffffff",
              weight: 3,
              fillColor: "var(--info, #3b82f6)",
              fillOpacity: 1,
              interactive: false,
            }).addTo(map);
            userMarker.getElement()?.setAttribute("role", "img");
            userMarker.getElement()?.setAttribute("aria-label", publicText(locale, "Your location"));
          }
          if (centerOnNextFix) {
            centerOnNextFix = false;
            map.closePopup();
            map.setView(point, 15, { animate: !reducedMotion });
          }
          setLocationStatus("ready");
          setLocationMessage("Your location is shown in blue.");
        }, (error) => {
          if (cancelled || request !== locationRequest) return;
          if (locationWatchId !== undefined) navigator.geolocation.clearWatch(locationWatchId);
          locationWatchId = undefined;
          accuracyCircle?.remove();
          userMarker?.remove();
          accuracyCircle = undefined;
          userMarker = undefined;
          setLocationStatus("error");
          setLocationMessage(error.code === 1
            ? "Location is blocked. Allow it in your browser settings and try again."
            : error.code === 3
              ? "Finding your location took too long. Try again."
              : "Your location is unavailable. Check location services and try again.");
        }, { enableHighAccuracy: true, maximumAge: 30_000, timeout: 20_000 });
      };
      if (!loadingEvents) L.control.zoom({ position: "bottomright", zoomInTitle: publicText(locale, "Zoom in"), zoomOutTitle: publicText(locale, "Zoom out") }).addTo(map);
      let loadedTiles = 0;
      const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        maxZoom: 19,
      });
      tiles.on("tileload", () => {
        loadedTiles += 1;
        if (!cancelled) setTilesUnavailable(false);
      });
      tiles.on("tileerror", () => {
        if (!cancelled && loadedTiles === 0) setTilesUnavailable(true);
      });
      tiles.addTo(map);

      function renderPins() {
        map.closePopup();
        new Set(markers.values()).forEach(marker => marker.remove());
        markers.clear();
        popupButtons.clear();
        const groups = groupMapPins(mapLocations, desktopViewport.matches ? undefined : point => map.project(point));
        groups.forEach(placePin);
      }

      function placePin(group: ReturnType<typeof groupMapPins>[number], groupIndex: number) {
        const { location, number } = group[0];
        const shared = group.length > 1;
        const sharedLocationLabel = formatVenueCount(locale, group.length);
        const markerLabel = shared
          ? `${sharedLocationLabel}. ${publicText(locale, "Show events.")}`
          : `${location.name}, ${formatEventCount(locale, location.events.length)}. ${publicText(locale, "Show events.")}`;
        const marker = L.marker([location.latitude, location.longitude], {
          icon: L.divIcon({
            className: shared ? "event-map-pin is-shared" : "event-map-pin",
            html: !desktopViewport.matches
              ? `<span class="event-map-spot">${shared ? group.length : ""}</span>`
              : shared
              ? `<span class="event-map-pin-number">${group.length}<span class="event-map-pin-caption">${publicText(locale, "venues")}</span></span><span class="event-map-pin-dot"></span>`
              : `<span class="event-map-pin-number">${number}</span><span class="event-map-pin-dot"></span>`,
            iconSize: !desktopViewport.matches ? [44, 44] : shared ? [56, 54] : [40, 48],
            iconAnchor: !desktopViewport.matches ? [22, 22] : shared ? [28, 50] : [20, 44],
          }),
          title: markerLabel,
          alt: shared ? formatVenueCount(locale, group.length) : location.name,
          keyboard: true,
          riseOnHover: true,
        }).addTo(map);
        const tooltip = document.createElement("span");
        tooltip.textContent = shared ? sharedLocationLabel : location.name;
        marker.bindTooltip(tooltip, { direction: "top", offset: [0, shared ? -50 : -42] });
        const element = marker.getElement();

        const popupContent = document.createElement("div");
        popupContent.id = `${mapInstanceId}-events-${groupIndex}`;
        popupContent.setAttribute("role", "dialog");
        const mobileEvents = document.createElement("div");
        mobileEvents.className = "event-map-mobile-events";
        group.forEach((entry) => {
          entry.location.events.forEach((event) => {
            const time = event.popupTime ?? event.mapTime ?? resolveEventTimePresentation(event, { inferEnd: !possibleIds.has(event._id) });
            const eventRow = document.createElement("article");
            eventRow.className = "event-map-popup-event";
            eventRow.dataset.eventMapPopupEventId = event._id;
            const eventTime = document.createElement("p");
            eventTime.className = "event-map-popup-event-time";
            eventTime.textContent = time.venueHoursLabel
              ? publicText(locale, `Radno vreme mesta: ${time.venueHoursLabel}`)
              : publicText(locale, time.label);
            const eventTitle = document.createElement("p");
            eventTitle.className = "event-map-popup-event-title";
            const session = getEventSessionLabel(event);
            eventTitle.textContent = session ? `${event.title} \u00b7 ${session}` : event.title;
            const showPost = document.createElement("button");
            showPost.type = "button";
            showPost.className = "block min-h-11 w-full cursor-pointer text-left focus-visible:outline-primary";
            showPost.dataset.postTrigger = event._id;
            showPost.setAttribute("aria-haspopup", "dialog");
            showPost.append(eventTime, eventTitle);
            showPost.addEventListener("click", () => {
              postTrigger.current = showPost;
              setPostId(event._id);
            });
            eventRow.append(showPost);
            const venueId = event.venueId ?? entry.location.venueId;
            if (venueId) {
              const venue = document.createElement("a");
              venue.className = "event-map-popup-event-venue";
              venue.href = localizeHref(`/venues/${encodeURIComponent(venueId)}`, locale);
              venue.textContent = event.venue;
              eventRow.append(venue);
            } else {
              const name = document.createElement("span");
              name.textContent = event.venue;
              eventRow.append(name);
            }
            if (possibleIds.has(event._id)) {
              const possibleLabel = document.createElement("p");
              possibleLabel.className = "event-map-possible";
              possibleLabel.dataset.openNowStatus = "possible";
              possibleLabel.dataset.openNowEventId = event._id;
              possibleLabel.textContent = publicText(locale, OPEN_NOW_POSSIBLE_LABEL);
              eventRow.append(possibleLabel);
            }
            mobileEvents.append(eventRow);
          });
        });
        popupContent.append(mobileEvents);
        const popup = L.popup({
          className: "event-map-shared-popup event-map-events-popup",
          minWidth: 210,
          maxWidth: 280,
          offset: [0, desktopViewport.matches ? -42 : -20],
          autoPanPaddingTopLeft: [12, 64],
          autoPanPaddingBottomRight: [12, 24],
          autoClose: true,
          closeOnClick: true,
        }, marker).setContent(popupContent);

        function activateMarker() {
          if (desktopViewport.matches && !shared) {
            onSelectLocation(location.id);
            return;
          }
          if (map.hasLayer(popup)) {
            map.closePopup(popup);
            return;
          }
          popupContent.setAttribute("aria-label", publicText(locale, desktopViewport.matches ? "Choose a venue at this location" : "Events at this location"));
          marker.closeTooltip();
          popup.setLatLng(marker.getLatLng()).openOn(map);
        }

        marker.on("click", activateMarker);
        if (element) {
          element.setAttribute("role", "button");
          element.setAttribute("aria-label", markerLabel);
          element.addEventListener("keydown", (event) => {
            if (event.key === " " || event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              activateMarker();
            }
          });
        }

        if (shared && desktopViewport.matches) {
          const desktopVenues = document.createElement("div");
          desktopVenues.className = "event-map-shared-venues";
          const heading = document.createElement("p");
          heading.className = "event-map-shared-heading";
          heading.textContent = sharedLocationLabel;
          desktopVenues.append(heading);

          group.forEach((entry) => {
            const button = document.createElement("button");
            button.className = "event-map-venue-choice";
            button.type = "button";
            button.setAttribute("aria-label", `${entry.number}. ${entry.location.name}, ${formatEventCount(locale, entry.location.events.length)}. ${publicText(locale, "Show lineup.")}`);
            const venueNumber = document.createElement("span");
            venueNumber.className = "event-map-venue-number";
            venueNumber.setAttribute("aria-hidden", "true");
            venueNumber.textContent = String(entry.number);
            const venueLabel = document.createElement("span");
            venueLabel.className = "event-map-venue-label";
            const venueName = document.createElement("span");
            venueName.className = "event-map-venue-name";
            venueName.textContent = entry.location.name;
            const eventCount = document.createElement("span");
            eventCount.className = "event-map-venue-count";
            eventCount.textContent = formatEventCount(locale, entry.location.events.length);
            venueLabel.append(venueName, eventCount);
            button.append(venueNumber, venueLabel);
            button.addEventListener("click", () => {
              map.closePopup(popup);
              onSelectLocation(entry.location.id);
            });
            popupButtons.set(entry.location.id, button);
            desktopVenues.append(button);
          });
          popupContent.append(desktopVenues);
        }
        function updatePopupSemantics() {
          if (shared || !desktopViewport.matches) {
            element?.setAttribute("aria-haspopup", "dialog");
            element?.setAttribute("aria-controls", popupContent.id);
            element?.setAttribute("aria-expanded", "false");
          } else {
            element?.removeAttribute("aria-haspopup");
            element?.removeAttribute("aria-controls");
            element?.removeAttribute("aria-expanded");
          }
        }
        updatePopupSemantics();
        popupContent.addEventListener("keydown", (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            map.closePopup(popup);
          }
        });
        marker.on("popupopen", () => {
          element?.setAttribute("aria-expanded", "true");
          if (desktopViewport.matches) {
            const selected = group.find((entry) => popupButtons.get(entry.location.id)?.getAttribute("aria-pressed") === "true");
            popupButtons.get((selected ?? group[0]).location.id)?.focus({ preventScroll: true });
          } else {
            mobileEvents.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
          }
        });
        marker.on("popupclose", () => {
          element?.setAttribute("aria-expanded", "false");
          if (!cancelled && (popupContent.contains(document.activeElement) || document.activeElement === document.body)) {
            element?.focus({ preventScroll: true });
          }
        });
        group.forEach((entry) => markers.set(entry.location.id, marker));
      }

      function resetMap() {
        map.setView(center, BELGRADE_ZOOM, { animate: false });
      }
      resetMapRef.current = showSelection;
      function showSelection() {
        if (fitSelection && mapLocations.length) {
          map.fitBounds(mapLocations.map(point => [point.latitude, point.longitude] as [number, number]),
            { animate: false, maxZoom: BELGRADE_ZOOM, paddingTopLeft: [36, 140], paddingBottomRight: [36, 50] });
        } else resetMap();
      }
      showSelection();
      renderPins();
      const regroup = () => { if (!desktopViewport.matches) renderPins(); };
      map.on("zoomend", regroup);
      const updateViewport = () => {
        map.closePopup();
        map.invalidateSize({ pan: false });
        map.off("zoomend", regroup);
        showSelection();
        renderPins();
        map.on("zoomend", regroup);
      };
      desktopViewport.addEventListener("change", updateViewport);
      removeViewportListener = () => {
        desktopViewport.removeEventListener("change", updateViewport);
        map.off("zoomend", regroup);
      };
      resizeObserver = new ResizeObserver(() => map.invalidateSize({ pan: false }));
      resizeObserver.observe(containerRef.current);
      setStatus("ready");
    }

    initializeMap().catch(() => {
      if (!cancelled) setStatus("failed");
    });

    return () => {
      cancelled = true;
      if (locationWatchId !== undefined) navigator.geolocation.clearWatch(locationWatchId);
      locateUserRef.current = null;
      resizeObserver?.disconnect();
      removeViewportListener?.();
      markers.clear();
      popupButtons.clear();
      resetMapRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [mapLocations, mapInstanceId, onSelectLocation, possibleIds, locale, loadingEvents, fitSelection, center]);

  useEffect(() => {
    if (status !== "ready") return;
    const selectedMarker = selectedLocationId ? markersRef.current.get(selectedLocationId) : undefined;
    new Set(markersRef.current.values()).forEach((marker) => {
      const selected = marker === selectedMarker;
      marker.getElement()?.classList.toggle("is-selected", selected);
      marker.getElement()?.setAttribute("aria-pressed", String(selected));
      marker.setZIndexOffset(selected ? 1000 : 0);
      if (selected) {
        mapRef.current?.setView(marker.getLatLng(), Math.max(mapRef.current.getZoom(), 14), {
          animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        });
      }
    });
    popupButtonsRef.current.forEach((button, id) => {
      button.setAttribute("aria-pressed", String(id === selectedLocationId));
    });
  }, [selectedLocationId, status]);

  return (
    <div className={cn("event-map-shell relative isolate h-full min-w-0 overflow-hidden rounded-[1.25rem] border border-border lg:h-auto", className)}>
      <LocalizedElement as="div" aria-label="Event locations. Use arrow keys to pan and plus or minus to zoom." className="event-location-map h-full w-full lg:h-[620px]" ref={containerRef} />
      {post && <EventPostViewer key={post._id} eventId={post._id} title={post.title} snapshot={post}
        venue={post.venue} venueId={post.venueId} date={post.date} venueLatitude={post.venueLatitude} venueLongitude={post.venueLongitude}
        time={post.timeStatus === "unknown" ? undefined : post.displayTimeLabel ?? post.time}
        returnFocus={postTrigger} onClose={() => setPostId(undefined)} />}
      {status === "loading" || status === "failed" ? (
        <div className="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center bg-card/90 px-6 text-center">
          <div>
            {status === "loading" ? <LoaderCircle aria-hidden="true" className="mx-auto mb-3 h-6 w-6 animate-spin text-primary" /> : <MapPin aria-hidden="true" className="mx-auto mb-3 h-6 w-6 text-primary" />}
            <p role="status" className="text-sm text-muted-foreground"><PublicText text={status === "loading" ? "Loading map..." : "Map unavailable. Please reload to try again."} /></p>
          </div>
        </div>
      ) : null}
      <div className="pointer-events-none absolute inset-x-2 top-3 z-[600] flex flex-col items-start gap-2 sm:inset-x-3">
        <div className="pointer-events-auto flex w-full items-center gap-1.5 sm:w-auto sm:gap-2">
          {controls}
          {status === "ready" && !loadingEvents ? (
            <>
              <LocalizedElement as="button" aria-label={locationStatus === "locating" ? "Finding your location" : "Show my location"} aria-busy={locationStatus === "locating"} className="button-secondary ml-auto sm:ml-0 h-10 min-h-10 min-w-10 shrink-0 gap-1.5 whitespace-nowrap bg-card/95 px-2 py-0 text-[11px] leading-none shadow-lg disabled:cursor-wait sm:px-2.5" disabled={locationStatus === "locating"} onClick={() => locateUserRef.current?.()} type="button">
                {locationStatus === "locating" ? <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" /> : <LocateFixed aria-hidden="true" className={cn("size-3.5", locationStatus === "ready" && "text-[var(--info)]")} />}
                <span className="max-[479px]:sr-only"><PublicText text={locationStatus === "locating" ? "Locating..." : "My location"} /></span>
              </LocalizedElement>
              <LocalizedElement as="button" aria-label={fitSelection ? "Show all pins" : "Reset map to Belgrade"} className="button-secondary h-10 min-h-10 min-w-10 shrink-0 gap-1.5 whitespace-nowrap bg-card/95 px-2 py-0 text-[11px] leading-none shadow-lg sm:px-2.5" onClick={() => { mapRef.current?.closePopup(); resetMapRef.current?.(); }} type="button">
                <Expand aria-hidden="true" className="size-3.5" /><span className="max-[479px]:sr-only"><PublicText text={fitSelection ? "Show all pins" : "Belgrade"} /></span></LocalizedElement>
            </>
          ) : null}
        </div>
        {filters}
        {status === "ready" && !loadingEvents ? (
          <span className="hidden rounded-full border border-border bg-card/95 px-3 py-2 text-xs font-semibold text-foreground shadow-lg lg:inline">
            {mapLocations.length} <PublicText text={mapLocations.length === 1 ? "venue" : "venues"} /><PublicText text={" on the map"} /></span>
        ) : null}
      </div>
      <p role="status" aria-live="polite" className={locationStatus === "error" ? "pointer-events-none absolute bottom-28 left-3 right-14 z-[500] rounded-xl border border-border bg-card/95 px-3 py-2 text-xs text-foreground" : "sr-only"}>
        <PublicText text={locationStatus === "locating" ? "Finding your location. Allow location access when your browser asks." : locationMessage} />
      </p>
      {tilesUnavailable && status === "ready" ? (
        <p role="status" className="pointer-events-none absolute bottom-14 left-3 right-14 z-[500] rounded-xl border border-border bg-card/95 px-3 py-2 text-xs text-muted-foreground"><PublicText text={"The street map could not load. Venue pins and event details are still available."} /></p>
      ) : null}
      {loadingEvents && status === "ready" ? (
        <p role="status" className="pointer-events-none absolute bottom-14 left-3 z-[500] flex max-w-[85%] items-center gap-2 rounded-xl border border-border bg-card/95 px-3 py-2 text-xs text-foreground"><LoaderCircle aria-hidden="true" className="size-3.5 flex-none motion-safe:animate-spin" /><PublicText text="Loading events..." /></p>
      ) : null}
      {mapLocations.length === 0 && status === "ready" && !tilesUnavailable && !loadingEvents ? (
        <p className="pointer-events-none absolute bottom-14 left-3 z-[500] max-w-[75%] rounded-xl border border-border bg-card/95 px-3 py-2 text-xs text-muted-foreground"><PublicText text={"No mapped locations for this day."} /></p>
      ) : null}
    </div>
  );
}
