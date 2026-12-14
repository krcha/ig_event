"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, CarFront, Check, Footprints, LoaderCircle, LocateFixed, MapPin, Music2, Route, Shuffle, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "@/i18n/client";
import { localizeHref } from "@/i18n/config";
import { DISCOVERY_CATEGORIES, MUSIC_GENRES } from "@/lib/taxonomy/event-discovery";
import { compassCandidates, compassPlaceAt, getCompassGenres, getCompassMusicBasis, streetTravelMinutes, type CompassMusicProfile, type CompassPlace, type CompassRouteEstimate } from "@/lib/travel/compass";
import { getNightlifeDefaultDateKey } from "@/lib/events/nightlife-date";
import { getBelgradeNow } from "@/lib/venues/venue-open-now";
import { travelText } from "@/lib/travel/copy";
import { formatTravelDuration } from "@/lib/travel/duration";
import { bearingDegrees, estimateTravel, haversineMeters } from "@/lib/travel/location";
import { useUserLocation } from "./user-location";
import { YandexTaxiButton } from "./yandex-taxi-button";
import styles from "./compass-flow.module.css";

const loadRouteMap = () => import("./route-map");
const RouteMap = dynamic(() => loadRouteMap().then((module) => module.RouteMap), { ssr: false, loading: RouteMapLoading });
function RouteMapLoading() {
  const locale = useLocale();
  return <p className={styles.mapLoading} role="status"><LoaderCircle size={17} className="motion-safe:animate-spin" aria-hidden="true" />{travelText(locale, "mapLoading")}</p>;
}
function warmRouteMap() { void loadRouteMap().then(module => module.preloadLeaflet()).catch(() => {}); }
const compassPreferenceKey = "eventzeka.compass-permission.v1";
function rememberCompassPermission(value: "granted" | "denied") {
  try { localStorage.setItem(compassPreferenceKey, value); } catch {}
}
function rememberedCompassPermission() {
  try { return localStorage.getItem(compassPreferenceKey); } catch { return null; }
}
type StreetRoute = CompassRouteEstimate & { coordinates: [number, number][]; destinationId: string };
type Orientation = DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number };
type SourceMusicContext = { musicProfile: CompassMusicProfile; event?: CompassPlace["event"] };
const musicGenreKeys = new Set<string>(MUSIC_GENRES.map(genre => genre.key));
const categoryKeys = new Set<string>(DISCOVERY_CATEGORIES.map(category => category.key));

function readSourceMusicContext(value: unknown): SourceMusicContext {
  if (!value || typeof value !== "object") throw new Error("Invalid music context");
  const context = value as SourceMusicContext;
  const profile = context.musicProfile;
  if (!profile || !Array.isArray(profile.genres) || !profile.genres.every(genre => musicGenreKeys.has(genre)) ||
    !["programme", "recent"].includes(profile.basis) || !["announcement", "research", "estimate", "unknown"].includes(profile.evidence) ||
    !Number.isInteger(profile.eventCount) || profile.eventCount < 0) throw new Error("Invalid music context");
  const event = context.event;
  if (event != null && (typeof event.id !== "string" || typeof event.title !== "string" || typeof event.date !== "string" ||
    (event.time !== undefined && typeof event.time !== "string") ||
    !event.taxonomy || !Array.isArray(event.taxonomy.categories) || !event.taxonomy.categories.every(category => categoryKeys.has(category)) ||
    !Array.isArray(event.taxonomy.genres) || !event.taxonomy.genres.every(genre => musicGenreKeys.has(genre)))) throw new Error("Invalid programme context");
  return { musicProfile: profile, ...(event ? { event } : {}) };
}

export function CompassFlow({ places, initialNow, loadFailed }: { places: CompassPlace[]; initialNow: number; loadFailed: boolean }) {
  const locale = useLocale();
  const t = (key: Parameters<typeof travelText>[1]) => travelText(locale, key);
  const router = useRouter();
  const { position, status, error, requestLocation } = useUserLocation();
  const [now, setNow] = useState(initialNow);
  const [phase, setPhase] = useState<"confirm" | "vibe" | "results">("confirm");
  const [rejectedIds, setRejectedIds] = useState<string[]>([]);
  const [sourceVenueId, setSourceVenueId] = useState<string | null>(null);
  const [sourceLookup, setSourceLookup] = useState<{ key: string; status: "loading" | "ready" | "error"; context?: SourceMusicContext }>();
  const [sourceLookupAttempt, setSourceLookupAttempt] = useState(0);
  const [vibe, setVibe] = useState<"same" | "different" | "nearby">("same");
  const [mounted, setMounted] = useState(false);
  const [index, setIndex] = useState(0);
  const [loadedRoute, setRoute] = useState<StreetRoute | null>(null);
  const [routeEstimates, setRouteEstimates] = useState<ReadonlyMap<string, CompassRouteEstimate>>(new Map());
  const [routeVisible, setRouteVisible] = useState(false);
  const [routeStatus, setRouteStatus] = useState<"idle" | "loading" | "error">("idle");
  const routeRequest = useRef<AbortController | null>(null);
  const routeButton = useRef<HTMLButtonElement>(null);
  const [heading, setHeading] = useState<number | null>(null);
  const [orientationMessage, setOrientationMessage] = useState(false);
  const orientationUnavailable = orientationMessage && heading === null;
  const orientationCleanup = useRef<(() => void) | null>(null);
  const orientationState = useRef<"idle" | "pending" | "active" | "gesture" | "denied">("idle");
  const orientationGeneration = useRef(0);
  const orientationReading = useRef(false);
  const lastHeading = useRef<number | null>(null);
  const orientationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [paused, setPaused] = useState(false);
  const [nudged, setNudged] = useState(false);
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setMounted(true);
    let civilDay = getBelgradeNow(initialNow).date;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const instant = Date.now();
      const date = getBelgradeNow(instant).date;
      if (date !== civilDay) { civilDay = date; router.refresh(); }
      setNow(instant);
      timer = setTimeout(tick, 60_000 - instant % 60_000);
    };
    tick();
    const visibility = () => { setPaused(document.hidden); tick(); };
    document.addEventListener("visibilitychange", visibility);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", visibility); if (nudgeTimer.current) clearTimeout(nudgeTimer.current); };
  }, [initialNow, router]);
  const nearest = useMemo(() => position ? places.map((place, order) => ({ place, order, meters: haversineMeters(position, place) }))
    .sort((a, b) => a.meters - b.meters || a.order - b.order).map(({ place }) => place) : [], [places, position]);
  const confirmation = nearest.find((place) => !rejectedIds.includes(place.id));
  const outing = useMemo(() => getNightlifeDefaultDateKey(new Date(now)), [now]);
  const confirmed = useMemo(() => {
    const place = places.find(place => place.id === sourceVenueId);
    return place && compassPlaceAt(place, now, outing);
  }, [places, sourceVenueId, now, outing]);
  const lookupKey = JSON.stringify([initialNow, outing, confirmed?.id, confirmed?.event?.id, sourceLookupAttempt]);
  const lookup = sourceLookup?.key === lookupKey ? sourceLookup : undefined;
  const source = useMemo(() => {
    const context = lookup?.context;
    if (!confirmed || !context || getCompassGenres(confirmed).length) return confirmed;
    if (confirmed.event && context.event?.id !== confirmed.event.id) return confirmed;
    return compassPlaceAt({ ...confirmed, ...context }, now, outing);
  }, [confirmed, lookup, now, outing]);
  const candidates = useMemo(() => phase === "results" && source && position
    ? compassCandidates(places, source, position, vibe, now, routeEstimates) : [],
    [phase, places, source, position, vibe, now, routeEstimates]);
  useEffect(() => { setIndex((current) => Math.min(current, Math.max(0, candidates.length - 1))); }, [candidates.length]);
  const destination = candidates[Math.min(index, Math.max(0, candidates.length - 1))];
  const sourceGenres = source ? getCompassGenres(source) : [];
  const lookupVenue = confirmed && !getCompassGenres(confirmed).length ? confirmed.id : undefined;
  const sourceLookupLoading = Boolean(lookupVenue && (!lookup || lookup.status === "loading"));
  const sourceLookupFailed = Boolean(lookupVenue && lookup?.status === "error");
  useEffect(() => {
    if (!lookupVenue) return;
    const controller = new AbortController();
    let cancelled = false;
    setSourceLookup({ key: lookupKey, status: "loading" });
    const deadline = setTimeout(() => {
      controller.abort();
      setSourceLookup({ key: lookupKey, status: "error" });
    }, 8_000);
    void fetch(`/api/travel/music-profile/${encodeURIComponent(lookupVenue)}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("Music context unavailable");
        const context = readSourceMusicContext(await response.json());
        if (cancelled || controller.signal.aborted) return;
        setSourceLookup({ key: lookupKey, status: "ready", context });
      }).catch(() => {
        if (!cancelled && !controller.signal.aborted) setSourceLookup({ key: lookupKey, status: "error" });
      }).finally(() => clearTimeout(deadline));
    return () => { cancelled = true; clearTimeout(deadline); controller.abort(); };
  }, [lookupVenue, lookupKey]);
  const destinationGenres = destination ? getCompassGenres(destination) : [];
  const sourceHasCategory = source?.event?.taxonomy.categories.some(category => category !== "other") ?? false;
  const genreLabel = (genres: ReturnType<typeof getCompassGenres>) => genres.map(key => MUSIC_GENRES.find(genre => genre.key === key)?.label).join(" · ");
  const musicBasisLabel = (place: CompassPlace) => t(getCompassMusicBasis(place) === "recent" ? "musicRecent"
    : place.musicProfile?.evidence === "estimate" ? "musicEstimated"
      : place.musicProfile?.evidence === "research" ? "musicResearch" : "musicProgramme");
  const destinationId = destination?.id;
  const estimate = position && destination ? estimateTravel(position, destination) : null;
  const carPreferred = (estimate?.walkMinutes ?? 0) > 10;
  const mode = carPreferred ? "car" : "foot";
  const route = loadedRoute && loadedRoute.destinationId === destinationId && loadedRoute.mode === mode &&
    loadedRoute.expiresAt > now && position && haversineMeters(loadedRoute.origin, position) <= 50 ? loadedRoute : null;
  useEffect(() => { routeRequest.current?.abort(); setRoute(null); setRouteVisible(false); setRouteStatus("idle"); return () => routeRequest.current?.abort(); }, [destinationId, vibe]);
  useEffect(() => {
    if (loadedRoute && !route) {
      setRoute(null);
      setRouteVisible(false);
      setRouteStatus("idle");
    }
  }, [loadedRoute, route]);
  const walkMinutes = estimate ? route?.mode === "foot" ? streetTravelMinutes(route) : estimate.walkMinutes : 0;
  const driveMinutes = estimate ? route?.mode === "car" ? streetTravelMinutes(route) : estimate.driveMinutes : 0;
  const navigation = destination ? `https://www.google.com/maps/dir/?api=1&destination=${destination.latitude},${destination.longitude}&travelmode=${carPreferred ? "driving" : "walking"}` : undefined;
  const bearing = position && destination ? bearingDegrees(position, destination) : 0;
  const angle = useRef(0);
  const targetAngle = bearing - (heading ?? 0);
  const delta = ((targetAngle - angle.current + 540) % 360 + 360) % 360 - 180;
  const displayedAngle = angle.current + delta;
  useEffect(() => { angle.current = displayedAngle; }, [displayedAngle]);
  function chooseVibe(next: "same" | "different" | "nearby") { void enableCompass(true); warmRouteMap(); routeRequest.current?.abort(); setNow(Date.now()); setRouteStatus("idle"); setRouteVisible(false); setVibe(next); setIndex(0); setPhase("results"); }
  function reset() { routeRequest.current?.abort(); setRouteStatus("idle"); setPhase("confirm"); setSourceVenueId(null); setSourceLookup(undefined); setRejectedIds([]); setIndex(0); setRoute(null); setRouteVisible(false); }
  function hideRoute() { void enableCompass(true); routeRequest.current?.abort(); setRouteStatus("idle"); setRouteVisible(false); requestAnimationFrame(() => routeButton.current?.focus({ preventScroll: true })); }
  function nudge() { setNudged(false); requestAnimationFrame(() => setNudged(true)); if (nudgeTimer.current) clearTimeout(nudgeTimer.current); nudgeTimer.current = setTimeout(() => setNudged(false), 800); }
  const stopCompass = useCallback(() => {
    orientationGeneration.current++;
    orientationCleanup.current?.();
    orientationCleanup.current = null;
    if (orientationTimer.current) clearTimeout(orientationTimer.current);
    orientationTimer.current = null;
    lastHeading.current = null;
    orientationState.current = "idle";
  }, []);
  const enableCompass = useCallback(async (fromGesture = false, retryDenied = false) => {
    if (document.hidden || orientationState.current === "active" || orientationState.current === "pending") return;
    if (rememberedCompassPermission() === "denied" && !retryDenied) { orientationState.current = "denied"; setOrientationMessage(true); return; }
    const OrientationEvent = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & { requestPermission?: (absolute?: boolean) => Promise<string> };
    if (!OrientationEvent) { setOrientationMessage(true); return; }
    const generation = ++orientationGeneration.current;
    orientationState.current = "pending";
    try {
      if (OrientationEvent.requestPermission) {
        if (!fromGesture && rememberedCompassPermission() !== "granted") { orientationState.current = "gesture"; return; }
        const permission = await OrientationEvent.requestPermission(true);
        if (generation !== orientationGeneration.current) return;
        if (permission !== "granted") { rememberCompassPermission("denied"); orientationState.current = "denied"; setOrientationMessage(true); return; }
        rememberCompassPermission("granted");
      }
      if (generation !== orientationGeneration.current || document.hidden) return;
      orientationCleanup.current?.();
      orientationReading.current = false;
      const listener = (event: DeviceOrientationEvent) => {
        const reading = event as Orientation;
        const value = typeof reading.webkitCompassHeading === "number" && (reading.webkitCompassAccuracy ?? 0) >= 0 ? reading.webkitCompassHeading
          : event.absolute && event.alpha !== null ? (360 - event.alpha) % 360 : null;
        if (value === null || !Number.isFinite(value)) return;
        if (!orientationReading.current) rememberCompassPermission("granted");
        orientationReading.current = true;
        const normalized = ((value % 360) + 360) % 360;
        const previous = lastHeading.current;
        if (previous === null || Math.abs(((normalized - previous + 540) % 360) - 180) >= 1) {
          lastHeading.current = normalized;
          setHeading(normalized);
        }
        setOrientationMessage(false);
      };
      window.addEventListener("deviceorientationabsolute", listener);
      window.addEventListener("deviceorientation", listener);
      orientationCleanup.current = () => { window.removeEventListener("deviceorientationabsolute", listener); window.removeEventListener("deviceorientation", listener); };
      orientationState.current = "active";
      orientationTimer.current = setTimeout(() => { if (!orientationReading.current) setOrientationMessage(true); }, 2_000);
    } catch {
      if (generation !== orientationGeneration.current) return;
      orientationState.current = "gesture";
      if (fromGesture) setOrientationMessage(true);
    }
  }, []);
  useEffect(() => {
    void enableCompass();
    const visibility = () => {
      if (document.hidden) { stopCompass(); setHeading(null); }
      else void enableCompass();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => { stopCompass(); document.removeEventListener("visibilitychange", visibility); };
  }, [enableCompass, stopCompass]);
  async function showRoute() {
    if (!position || !destination) return;
    void enableCompass(true);
    if (route && route.mode === mode && haversineMeters(route.origin, position) <= 50) { setRouteVisible(true); return; }
    routeRequest.current?.abort();
    const controller = new AbortController(); routeRequest.current = controller;
    const deadline = setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      setRouteStatus("error");
      setRouteVisible(false);
    }, 8000);
    controller.signal.addEventListener("abort", () => clearTimeout(deadline), { once: true });
    warmRouteMap();
    setRouteStatus("loading");
    setRouteVisible(true);
    try {
      const response = await fetch("/api/travel/route", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ origin: { latitude: position.latitude, longitude: position.longitude }, destination: { latitude: destination.latitude, longitude: destination.longitude }, mode }), signal: controller.signal });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.coordinates) || !Number.isFinite(result.distance) || result.distance < 0) throw new Error("route");
      if (controller.signal.aborted) return;
      const instant = Date.now();
      const summary = { distance: result.distance, origin: position, mode, expiresAt: instant + 300_000 } satisfies CompassRouteEstimate;
      setNow(instant);
      setRouteEstimates(previous => {
        const active = new Map([...previous].filter(([, value]) => value.expiresAt > instant));
        active.set(destination.id, summary);
        return active;
      });
      setRoute({ ...summary, destinationId: destination.id, coordinates: result.coordinates });
      setRouteVisible(true);
      setRouteStatus("idle");
    } catch { if (!controller.signal.aborted) { setRouteStatus("error"); setRouteVisible(false); } }
    finally { clearTimeout(deadline); }
  }
  return <main className={styles.page} data-compass-phase={!position ? "locate" : phase}>
    <div className={styles.headingRow}>
      <div><h1 className={styles.heading}>{t("next")}</h1>{position && phase === "results" ? <p className={styles.modeLabel}>{t(vibe === "same" ? "same" : vibe === "different" ? "different" : "nearby")}<small>{t("nearest")}</small></p> : null}</div>
      {position && phase === "results" ? <button type="button" className={styles.textButton} onClick={() => { routeRequest.current?.abort(); setRouteStatus("idle"); setPhase("vibe"); }}>{t("change")}</button> : position && phase === "vibe" ? <button className={styles.resetButton} type="button" onClick={reset} aria-label={t("reset")} title={t("reset")}><LocateFixed size={18} aria-hidden="true" /></button> : null}
    </div>
    {!position ? <section className={styles.step}>
      <LocateFixed size={40} className="text-primary" aria-hidden="true" />
      <p className={styles.intro}>{t("locationIntro")}</p>
      <button className={styles.primary} type="button" disabled={!mounted || status === "loading"} onClick={requestLocation}><LocateFixed size={18} />{t(status === "loading" ? "locating" : "locate")}</button>
      {error ? <p role="status" className={styles.error}>{error}</p> : null}
    </section> : phase === "confirm" ? <section className={`${styles.step} ${styles.confirm}`} key="confirm">
      <h2 className={styles.title}>{t("here")}</h2>
      <p className={styles.muted}>{t("nearest")}</p>
      {confirmation ? <>
        <div className={styles.place} key={confirmation.id}><MapPin size={24} className="text-primary" aria-hidden="true" /><h3 className={styles.name}>{confirmation.name}</h3><p className={styles.address}>{confirmation.address}</p>
          <p className={styles.muted}>≈ {formatTravelDuration(estimateTravel(position, confirmation).walkMinutes, locale)} {t("walk")}</p></div>
        <div className={styles.actions}><button type="button" className={styles.secondary} onClick={() => setRejectedIds((ids) => [...ids, confirmation.id])}>{t("no")}</button><button type="button" className={styles.primary} onClick={() => { void enableCompass(true); warmRouteMap(); setNow(Date.now()); setSourceVenueId(confirmation.id); setPhase("vibe"); }}><Check size={18} />{t("yes")}</button></div>
      </> : <><p className={styles.intro}>{t(places.length ? "end" : "noPlaces")}</p><button type="button" className={styles.secondary} onClick={() => { setRejectedIds([]); router.refresh(); }}>{t("refresh")}</button></>}
    </section> : phase === "vibe" ? <section className={`${styles.step} ${styles.vibe}`} key="vibe">
      <p className={styles.muted}>{source?.name}</p>
      {source && sourceGenres.length ? <p className={`${styles.muted} ${styles.musicSummary}`}>{genreLabel(sourceGenres)}<span className={styles.musicBasis}>{musicBasisLabel(source)}</span></p> : null}
      <h2 className={styles.title}>{t("vibe")}</h2>
      {sourceLookupLoading ? <p className={styles.lookupStatus} role="status"><LoaderCircle size={14} className="motion-safe:animate-spin" aria-hidden="true" /><span>{t("musicLookup")}</span></p> : null}
      <button type="button" className={styles.choice} disabled={sourceLookupLoading} onClick={() => chooseVibe("same")}><Music2 size={27} /><span><strong>{t("same")}</strong><small>{t("sameHint")}</small></span></button>
      <button type="button" className={styles.choice} disabled={sourceLookupLoading} onClick={() => chooseVibe("different")}><Shuffle size={27} /><span><strong>{t("different")}</strong><small>{t("differentHint")}</small></span></button>
      {sourceLookupFailed ? <>
        <p className={`${styles.muted} ${styles.vibeNote}`} role="status">{t("musicLookupFailed")}</p>
        <div className={styles.lookupActions}><button type="button" className={styles.textButton} onClick={() => setSourceLookupAttempt(attempt => attempt + 1)}>{t("refresh")}</button><button type="button" className={styles.textButton} onClick={() => chooseVibe("nearby")}>{t("nearby")}<ArrowRight size={14} /></button></div>
      </> : sourceLookupLoading ? <button type="button" className={styles.textButton} onClick={() => chooseVibe("nearby")}>{t("nearby")}<ArrowRight size={14} /></button>
        : !sourceGenres.length && !sourceHasCategory ? <><p className={`${styles.muted} ${styles.vibeNote}`}>{t("unknownVibe")}</p><button type="button" className={styles.textButton} onClick={() => chooseVibe("nearby")}>{t("nearby")}<ArrowRight size={14} /></button></>
          : !sourceGenres.length ? <p className={`${styles.muted} ${styles.vibeNote}`}>{t("musicUnknown")}</p> : null}
    </section> : <section className={`${styles.step} ${styles.results}`} key="results">
      <div className={styles.footer}>
        {destination ? <Link href={localizeHref(destination.event ? `/events/${destination.event.id}` : `/venues/${destination.id}`, locale)} className={styles.eventLink}>{t(destination.event ? "details" : "venueDetails")}<ArrowRight size={13} aria-hidden="true" /></Link> : <span />}
        <button type="button" className={styles.textButton} onClick={reset}>{t("reset")}</button>
      </div>
      {destination && estimate ? <>
        <div className={styles.resultTitle} key={destination.id}>
          <h2 className={styles.name}>{destination.name}</h2><p className={styles.address}>{destination.address}</p>
          <p className={styles.open}>{t("open")}{destination.hoursLabel ? ` · ${t("until")} ${destination.hoursLabel}` : ""}</p>
          {destination.event ? <p className={styles.eventTitle}>{destination.event.title}</p> : null}
          {destinationGenres.length ? <p className={`${styles.muted} ${styles.genreLabel}`}>{genreLabel(destinationGenres)}<span className={styles.musicBasis}>{musicBasisLabel(destination)}</span></p> : null}
        </div>
        <div className={styles.directionArea} data-compass-direction="true" data-compass-status={orientationUnavailable || routeStatus === "error" ? "true" : undefined} id="where-next-direction">
          {routeVisible ? <div className={styles.route} aria-busy={routeStatus === "loading"}>
            <RouteMap origin={route?.origin ?? position} destination={destination} coordinates={route?.coordinates} routePending={routeStatus === "loading"} />
            <button className={styles.closeRoute} type="button" onClick={hideRoute} aria-label={t("backToCompass")} title={t("backToCompass")}><X size={17} aria-hidden="true" /></button>
            <a className={styles.mapNavigation} href={navigation} target="_blank" rel="noopener noreferrer">{t("navigation")}<ArrowRight size={14} aria-hidden="true" /></a>
          </div> : <>
            <div className={`${styles.compass} ${paused ? styles.paused : ""}`}>
              <span className={styles.north}>N</span><button className={styles.needleButton} type="button" onClick={() => { nudge(); void enableCompass(true, true); }} aria-label={t("north")}>
                <svg className={styles.bearing} style={{ transform: `rotate(${displayedAngle}deg)` }} viewBox="0 0 85 104" aria-hidden="true"><g className={nudged ? styles.needleNudge : styles.needle}><path d="M42.5 5 72 88 42.5 73 13 88Z" fill="#D5F56B" /><path d="M42.5 5V73L13 88Z" fill="#C0DB69" /></g></svg>
              </button>
            </div>
            <div className={styles.bearingLabel}>
              {heading !== null ? <span className="sr-only" role="status">{t("compassOn")}</span> : null}
              {orientationUnavailable ? <p className={`${styles.muted} ${styles.orientationStatus}`} role="status">{t("compassUnavailable")}</p> : null}
              {routeStatus === "error" ? <p className={styles.routeError} role="status"><a className={styles.routeErrorLink} href={navigation} target="_blank" rel="noopener noreferrer">{t("routeError")}<ArrowRight size={13} aria-hidden="true" /></a></p> : null}
            </div>
          </>}
        </div>
        <div className={styles.travelInfo}>
          <div className={styles.eta} data-long-duration={walkMinutes > 60 || driveMinutes > 60 ? "true" : undefined}><span className={!carPreferred ? styles.preferred : ""}><Footprints size={16} aria-hidden="true" />≈ {formatTravelDuration(walkMinutes, locale)} {t("walk")}</span><span className={carPreferred ? styles.preferred : ""}><CarFront size={16} aria-hidden="true" />≈ {formatTravelDuration(driveMinutes, locale)} {t("drive")}</span></div>
          <p className={styles.estimate}>{t("estimate")}</p>
        </div>
        <div className={`${styles.actions} ${styles.routeActions}`}><button className={styles.primary} type="button" disabled={routeStatus === "loading"} onClick={showRoute} onFocus={warmRouteMap} onPointerEnter={warmRouteMap} onPointerDown={warmRouteMap} ref={routeButton} aria-controls="where-next-direction" aria-expanded={routeVisible}><Route size={17} aria-hidden="true" />{t(routeStatus === "loading" ? "routeLoading" : "route")}</button><YandexTaxiButton latitude={destination.latitude} longitude={destination.longitude} venueName={destination.name} /></div>
        <div className={styles.pagination}><button type="button" className={styles.secondary} disabled={index === 0} onClick={() => { void enableCompass(true); setIndex((value) => value - 1); }} aria-label={t("previous")}><ArrowLeft size={17} aria-hidden="true" /></button><button type="button" className={styles.secondary} disabled={index >= candidates.length - 1} onClick={() => { void enableCompass(true); setIndex((value) => value + 1); }}>{t("nextPlace")}<ArrowRight size={17} aria-hidden="true" /></button><span className={styles.muted}>{Math.min(index + 1, candidates.length)} / {candidates.length}</span></div>
      </> : <><h2 className={styles.title}>{t("empty")}</h2><p className={styles.intro}>{t("emptyHint")}</p><button className={styles.secondary} type="button" onClick={() => { setNow(Date.now()); router.refresh(); }}>{t("refresh")}</button>{vibe !== "nearby" ? <div><button type="button" className={styles.textButton} onClick={() => chooseVibe("nearby")}>{t("nearby")}<ArrowRight size={14} /></button></div> : null}</>}
    </section>}
    {loadFailed ? <p role="status" className={styles.error}>{t("loadError")}</p> : null}
  </main>;
}
