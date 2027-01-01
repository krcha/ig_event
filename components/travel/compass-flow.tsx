"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { EventPostButton } from "@/components/calendar/event-post-button";
import { GoogleMapsIcon } from "./google-maps-icon";
import { googleDirectionsHref } from "@/lib/travel/google-directions";
import { CompassLocationStep } from "./compass-location-step";
import { CompassPlanResults } from "./compass-plan";
import { rankCompassPlan, type CompassPlan } from "@/lib/travel/compass-plan";
import { ArrowLeft, ArrowRight, CarFront, Check, GlassWater, Footprints, LoaderCircle, LocateFixed, MapPin, Music2, Route, Shuffle, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "@/i18n/client";
import { localizeHref } from "@/i18n/config";
import { DISCOVERY_CATEGORIES, DISCOVERY_FORMATS, MUSIC_GENRES } from "@/lib/taxonomy/event-discovery";
import { compassCandidates, compassPreferences, getCompassGenres, getCompassMusicBasis, getCompassSourceAt, getCompassSourceProgrammes, type CompassRouteEstimate, type CompassMusicProfile, type CompassPlace } from "@/lib/travel/compass";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { compassVenueTypeText, travelText } from "@/lib/travel/copy";
import { getCompassView, type ProgrammeStatus } from "@/lib/travel/outing-request";
import { formatTravelDuration } from "@/lib/travel/duration";
import { bearingDegrees, estimateTravel, yandexDestinationHref, haversineMeters, type Coordinates } from "@/lib/travel/location";
import { getNightlifeDefaultDateKey } from "@/lib/events/nightlife-date";
import { getBelgradeNow } from "@/lib/venues/venue-open-now";
import { useTaste } from "@/components/providers/taste-provider";
import { nextPlaces, placeKeys } from "@/lib/taste/next";
import { sendTravelMeasurement } from "@/lib/analytics/travel-client";
import { compassRecommendationReasonText } from "@/lib/travel/copy";
import { useUserLocation } from "./user-location";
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
const formatKeys = new Set<string>(DISCOVERY_FORMATS.map(format => format.key));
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
    !Array.isArray(event.taxonomy.formats) || !event.taxonomy.formats.every(format => formatKeys.has(format)) ||
    !categoryKeys.has(event.taxonomy.primaryCategory) ||
    !Array.isArray(event.taxonomy.genres) || !event.taxonomy.genres.every(genre => musicGenreKeys.has(genre)))) throw new Error("Invalid programme context");
  return { musicProfile: profile, ...(event ? { event } : {}) };
}

export function CompassFlow({ places, programmesStatus, onRetryDirectory, onRetryProgrammes, onFirstPlace, plan, onEditPlan, area, onClearArea }: {
  area?:CompassPlan["area"]; onClearArea?:()=>void;
  places: CompassPlace[]; programmesStatus: ProgrammeStatus;
  onRetryDirectory: () => void; onRetryProgrammes: () => void; onFirstPlace: (part: "places") => void;
  plan?: CompassPlan; onEditPlan: () => void;
}) {
  const locale = useLocale();
  const t = (key: Parameters<typeof travelText>[1]) => travelText(locale, key);
  const { position: gps } = useUserLocation();
  const position = plan?.area ?? area ?? gps;
  const {memory,record}=useTaste();
  const start=useRef(0);
  const sampled=useRef(false);
  const initialPick = useRef("");
  const tapped = useRef(false);
  const accepted = useRef(false);
  const taxiOpened = useRef(false);
  const guided = useRef(new Set<string>());
  const [alternatives,setAlternatives]=useState<string[]>([]);
  const [selectedPick, setSelectedPick] = useState<{ venueId: string; eventId?: string } | null>();
  const [now, setNow] = useState(Date.now);
  const [phase, setPhase] = useState<"confirm" | "vibe" | "results">(plan ? "results" : area ? "vibe" : "confirm");
  const [rejectedIds, setRejectedIds] = useState<string[]>([]);
  const [manualVenueId, setManualVenueId] = useState("");
  const [confirmedId, setConfirmedId] = useState<string | null>(null);
  const [sourceReference, setSourceReference] = useState("");
  const [sourceLookup, setSourceLookup] = useState<{
    key: string;
    status: "loading" | "ready" | "error";
    context?: SourceMusicContext;
  }>();
  const [sourceLookupAttempt, setSourceLookupAttempt] = useState(0);
  const [vibe, setVibe] = useState<"same" | "different" | "nearby">("same");

  const [loadedRoute, setRoute] = useState<StreetRoute | null>(null);
  const [routeEstimates, setRouteEstimates] = useState<ReadonlyMap<string, CompassRouteEstimate>>(new Map());
  const [routeVisible, setRouteVisible] = useState(false);
  const [routeStatus, setRouteStatus] = useState<"idle" | "loading" | "error">("idle");
  const pendingOrigin = useRef<Coordinates | null>(null);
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
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const instant = Date.now();
      setNow(instant);
      timer = setTimeout(tick, 60_000 - instant % 60_000);
    };
    tick();
    const visibility = () => { setPaused(document.hidden); tick(); };
    document.addEventListener("visibilitychange", visibility);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", visibility); if (nudgeTimer.current) clearTimeout(nudgeTimer.current); };
  }, []);
  const civilDay = useMemo(() => getBelgradeNow(now).date, [now]);
  const outing = useMemo(() => getNightlifeDefaultDateKey(new Date(now)), [now]);
  const loadedDay = useRef(civilDay);
  useEffect(() => {
    if (loadedDay.current === civilDay) return;
    loadedDay.current = civilDay;
    onRetryDirectory();
    onRetryProgrammes();
  }, [civilDay, onRetryDirectory, onRetryProgrammes]);
  const nearest = useMemo(() => position && !plan ? places.map((place, order) => ({ place, order, meters: haversineMeters(position, place) }))
    .sort((a, b) => a.meters - b.meters || a.order - b.order).map(({ place }) => place) : [], [places, position, plan]);
  const venueOptions = useMemo(() => plan ? [] : [...places].sort((a, b) => a.name.localeCompare(b.name, locale)), [places, locale, plan]);
  const confirmation = (manualVenueId ? places.find(place => place.id === manualVenueId) : undefined)
    ?? nearest.find(place => !rejectedIds.includes(place.id));
  const hasFirstPlace = plan ? places.length > 0 : phase === "confirm" && Boolean(position && confirmation);
  useEffect(() => { if (hasFirstPlace) onFirstPlace("places"); }, [hasFirstPlace, onFirstPlace]);
  const sourcePlace = places.find(place => place.id === confirmedId);
  useEffect(() => {
    if (confirmedId && !sourcePlace) {
      setConfirmedId(null);
      setSourceReference("");
      setManualVenueId("");
      setPhase("confirm");
    }
  }, [confirmedId, sourcePlace]);
  const sourceProgrammes = useMemo(() => sourcePlace ? getCompassSourceProgrammes(sourcePlace, now) : [], [sourcePlace, now]);
  const currentReference = sourceReference === "venue" || sourceProgrammes.some(event => event.id === sourceReference) ? sourceReference : "";
  const resolvedSource = useMemo(() => sourcePlace ? getCompassSourceAt(sourcePlace, now,
    currentReference === "venue" ? "venue" : currentReference ? { eventId: currentReference } : undefined) : undefined,
  [sourcePlace, now, currentReference]);
  const sourceVenueId = resolvedSource?.id;
  const sourceLookupKey = position && programmesStatus === "ready" && resolvedSource && !currentReference && (!resolvedSource.venueType || resolvedSource.event) && !getCompassGenres(resolvedSource).length
    ? JSON.stringify([civilDay, outing, resolvedSource.id, resolvedSource.event?.id, sourceLookupAttempt]) : undefined;
  const lookup = sourceLookup?.key === sourceLookupKey ? sourceLookup : undefined;
  const sourceLookupLoading = Boolean(sourceLookupKey && (!lookup || lookup.status === "loading"));
  const sourceLookupFailed = lookup?.status === "error";
  useEffect(() => {
    if (!sourceVenueId || !sourceLookupKey) return;
    const controller = new AbortController();
    let cancelled = false;
    setSourceLookup({ key: sourceLookupKey, status: "loading" });
    const deadline = setTimeout(() => {
      controller.abort();
      setSourceLookup({ key: sourceLookupKey, status: "error" });
    }, 2_500);
    void fetch(`/api/travel/music-profile/${encodeURIComponent(sourceVenueId)}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("Music context unavailable");
        const context = readSourceMusicContext(await response.json());
        if (cancelled || controller.signal.aborted) return;
        setSourceLookup({ key: sourceLookupKey, status: "ready", context });
      }).catch(() => {
        if (!cancelled && !controller.signal.aborted) setSourceLookup({ key: sourceLookupKey, status: "error" });
      }).finally(() => clearTimeout(deadline));
    return () => { cancelled = true; clearTimeout(deadline); controller.abort(); };
  }, [sourceVenueId, sourceLookupKey]);
  const source = useMemo(() => {
    const context = lookup?.context;
    if (!resolvedSource || !context || !context.musicProfile.genres.length) return resolvedSource;
    if (context.musicProfile.basis === "recent" && sourcePlace) {
      return getCompassSourceAt({ ...sourcePlace, recentMusicProfile: context.musicProfile }, now);
    }
    return context.event && context.event.id === resolvedSource.event?.id
      ? { ...resolvedSource, musicProfile: context.musicProfile } : resolvedSource;
  }, [lookup, now, resolvedSource, sourcePlace]);
  const sourceGenres = source ? getCompassGenres(source) : [];
  const sourceVenueType = source?.venueType && compassVenueTypeText(locale, source.venueType);
  const sourceHasCategory = source?.event?.taxonomy.categories.some(category => category !== "other") ?? false;
  const sourceContextUsable = Boolean(source?.venueType || sourceGenres.length || sourceHasCategory);
  const venuePreview = !plan && phase === "results" && vibe === "same" && programmesStatus === "loading" && !!source?.venueType;
  const readyView = getCompassView(phase, !plan && (programmesStatus==="error" || vibe==="nearby" || venuePreview) ? "ready" : programmesStatus, vibe !== "nearby" && sourceLookupLoading && !sourceContextUsable);
  const { savedEventIds, favoriteVenueIds } = useUserLibrary();
  const preferences = useMemo(() => compassPreferences(places, savedEventIds, favoriteVenueIds, now), [places, savedEventIds, favoriteVenueIds, now]);
  const candidates=useMemo(()=>readyView==="results" && position && !plan ?
    nextPlaces(places,source,position,vibe,now,routeEstimates,preferences,memory):[],
    [readyView,position,plan,places,source,vibe,now,routeEstimates,preferences,memory]);
  const view = venuePreview && !candidates.length ? "programme-status" : readyView;
  const suggestions = useMemo(() => view === "results" && plan && position
    ? rankCompassPlan(compassCandidates(places, undefined, position, "nearby", now, routeEstimates, preferences, plan), plan)
    : undefined, [view, places, position, now, routeEstimates, preferences, plan]);
  const drinks = !plan && vibe === "nearby";
  const drinkIndex = drinks ? candidates.findIndex(row => row.id === selectedPick?.venueId) : -1;
  const listVisible = drinks && view === "results" && drinkIndex === -1;
  const returnTo = useRef<string | undefined>(undefined);
  const distanceFormat = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }), [locale]);
  function distanceLabel(meters: number) {
    return meters < 1000 ? Math.round(meters) + " m" : distanceFormat.format(meters / 1000) + " km";
  }
  const destination = suggestions ? suggestions.choices.find(place => place.id === selectedPick?.venueId && place.event?.id === selectedPick.eventId)
    : drinks ? candidates[drinkIndex] : candidates.find(row=>row.id===selectedPick?.venueId)??candidates[0];
  useEffect(()=>{
    if(plan || view!=="results" || sampled.current)return;
    sampled.current=true;
    const first = destination ?? candidates[0];
    initialPick.current = first?.id ?? "";
    sendTravelMeasurement({kind:"travel",stage:first?"choiceReady":"choiceEmpty",outcome:"ready",ms:Math.max(0,Date.now()-start.current)});
  },[destination,view,plan,candidates]);
  function tap(taxi = false) {
    if (plan || !destination) return;
    const ms = Math.max(0, Date.now() - start.current);
    if (!tapped.current) sendTravelMeasurement({kind:"travel",stage:"firstTap",outcome:"ready",ms});
    tapped.current = true;
    if (taxi && !taxiOpened.current) {
      taxiOpened.current = true;
      sendTravelMeasurement({kind:"travel",stage:"taxiIntent",outcome:"ready",ms});
    }
  }
  function guide() {
    if(!destination || guided.current.has(destination.id))return;
    guided.current.add(destination.id);
    setSelectedPick({venueId:destination.id,eventId:destination.event?.id});
    record({id:"guide:"+destination.id,action:"guide",keys:placeKeys(destination)});
    if(!plan && !accepted.current && initialPick.current) {
      accepted.current = true;
      sendTravelMeasurement({kind:"travel",stage:destination.id===initialPick.current?"firstRoute":"otherRoute",outcome:"ready",ms:Math.max(0,Date.now()-start.current)});
    }
  }
  function selectDrink(index: number) {
    const choice = candidates[index];
    if (!choice) return;
    setSelectedPick({ venueId: choice.id });
    setNow(Date.now());
    void enableCompass(true);
  }
  function another() {
    if (drinks) return selectDrink(drinkIndex + 1);
    if(!destination)return;
    record({id:"dismiss:"+destination.id,action:"dismiss",keys:[]});
    setAlternatives(list=>[...list,destination.id]);
    setSelectedPick(undefined);
    sendTravelMeasurement({kind:"travel",stage:"morePlaces",outcome:"ready",ms:0});
  }
  function previous(){
    if (drinks) return selectDrink(drinkIndex - 1);
    const id=alternatives.at(-1);
    if(!id)return;
    record({id:"dismiss:"+id,action:"undo",keys:[]});
    setAlternatives(list=>list.slice(0,-1));
    setSelectedPick({venueId:id});
  }
  useEffect(() => {
    if ((suggestions || listVisible) && selectedPick && !destination) setSelectedPick(null);
  }, [suggestions, selectedPick, destination, listVisible]);
  useEffect(()=>{
    if(!plan && !venuePreview && destination && selectedPick?.venueId!==destination.id)setSelectedPick({venueId:destination.id});
  },[plan,destination,selectedPick,venuePreview]);
  const destinationEvent = destination?.recommendation.basis === "venue" ? undefined : destination?.event;
  const destinationGenres = destinationEvent && destination ? getCompassGenres(destination) : [];
  const destinationVenueType = destination?.venueType && compassVenueTypeText(locale, destination.venueType);
  const genreLabel = (genres: ReturnType<typeof getCompassGenres>) => genres.map(key => MUSIC_GENRES.find(genre => genre.key === key)?.label).join(" · ");
  const musicBasisLabel = (place: CompassPlace) => t(getCompassMusicBasis(place) === "recent" ? "musicRecent"
    : place.musicProfile?.evidence === "estimate" ? "musicEstimated"
      : place.musicProfile?.evidence === "research" ? "musicResearch" : "musicProgramme");
  const destinationId = destination?.id;
  const carPreferred = destination?.travelMode === "car";
  const mode = carPreferred ? "car" : "foot";
  const route = loadedRoute && loadedRoute.destinationId === destinationId && loadedRoute.mode === mode &&
    loadedRoute.expiresAt > now && position && haversineMeters(loadedRoute.origin, position) <= 50 ? loadedRoute : null;
  useEffect(() => { routeRequest.current?.abort(); setRoute(null); setRouteVisible(false); setRouteStatus("idle"); return () => routeRequest.current?.abort(); }, [destinationId, destinationEvent?.id, mode, vibe]);
  useEffect(() => {
    if ((loadedRoute && !route) || (pendingOrigin.current && (!position || haversineMeters(pendingOrigin.current, position) > 50))) {
      routeRequest.current?.abort();
      pendingOrigin.current = null;
      setRoute(null);
      setRouteVisible(false);
      setRouteStatus("idle");
    }
  }, [loadedRoute, route, position]);
  const navigation = destination && googleDirectionsHref(destination, carPreferred ? "driving" : "walking");
  const taxi = carPreferred && destination && yandexDestinationHref(destination);
  const bearing = position && destination ? bearingDegrees(position, destination) : 0;
  const angle = useRef(0);
  const targetAngle = bearing - (heading ?? 0);
  const delta = ((targetAngle - angle.current + 540) % 360 + 360) % 360 - 180;
  const displayedAngle = angle.current + delta;
  useEffect(() => { angle.current = displayedAngle; }, [displayedAngle]);
  function chooseVibe(next: "same" | "different" | "nearby") { if (next !== "nearby") void enableCompass(true); routeRequest.current?.abort(); setNow(Date.now()); setRouteStatus("idle"); setRouteVisible(false); setVibe(next); setAlternatives([]); setSelectedPick(undefined); start.current=Date.now(); sampled.current=false; initialPick.current=""; tapped.current=false; accepted.current=false; taxiOpened.current=false; guided.current.clear(); setPhase("results"); }
  function reset() { routeRequest.current?.abort(); setRouteStatus("idle"); setPhase("confirm"); setConfirmedId(null); setSourceReference(""); setSourceLookup(undefined); setManualVenueId(""); setRejectedIds([]); setAlternatives([]); setSelectedPick(undefined); if(area)onClearArea?.(); setRoute(null); setRouteVisible(false); }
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
    if (listVisible) return;
    void enableCompass();
    const visibility = () => {
      if (document.hidden) { stopCompass(); setHeading(null); }
      else void enableCompass();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => { stopCompass(); document.removeEventListener("visibilitychange", visibility); };
  }, [enableCompass, stopCompass, listVisible]);
  async function showRoute() {
    if (!position || !destination) return;
    tap();
    const requested = Date.now();
    void enableCompass(true);
    if (route && route.expiresAt > Date.now()) { setRouteVisible(true); guide(); return; }
    routeRequest.current?.abort();
    const controller = new AbortController(); routeRequest.current = controller;
    pendingOrigin.current = position;
    const deadline = setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      if(!plan) sendTravelMeasurement({kind:"travel",stage:"streetRoute",outcome:"error"});
      setRouteStatus("error");
      setRouteVisible(false);
    }, 8000);
    controller.signal.addEventListener("abort", () => {
      clearTimeout(deadline);
      if (routeRequest.current === controller) pendingOrigin.current = null;
    }, { once: true });
    warmRouteMap();
    setRouteStatus("loading");
    setRouteVisible(true);
    try {
      const response = await fetch("/api/travel/route", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ origin: { latitude: position.latitude, longitude: position.longitude }, destination: { latitude: destination.latitude, longitude: destination.longitude }, mode }), signal: controller.signal });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.coordinates) || result.coordinates.length < 2 || result.coordinates.length > 40000 ||
        result.coordinates.some((p: unknown) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) ||
        !Number.isFinite(result.distance) || result.distance <= 0) throw new Error("route");
      if (controller.signal.aborted) return;
      const instant = Date.now();
      const summary = { distance: result.distance, origin: position, mode, expiresAt: instant + 300_000 } satisfies CompassRouteEstimate;
      setNow(instant);
      setRouteEstimates(previous => {
        const active = new Map([...previous].filter(([, value]) => value.expiresAt > instant));
        active.set(destination.id, summary);
        return active;
      });
      const checked = new Map(routeEstimates).set(destination.id, summary);
      const valid = plan
        ? rankCompassPlan(compassCandidates(places, undefined, position, "nearby", instant, checked, preferences, plan), plan).choices
        : nextPlaces(places,source,position,vibe,instant,checked,preferences,memory);
      if (!valid.some(p => p.id === destination.id && p.event?.id === destination.event?.id && p.travelMode === mode)) {
        if(!plan) sendTravelMeasurement({kind:"travel",stage:"routeRejected",outcome:"ready",ms:0});
        setRoute(null);
        setRouteVisible(false);
        setRouteStatus("idle");
        return;
      }
      if(!plan) sendTravelMeasurement({kind:"travel",stage:"streetRoute",outcome:"ready",ms:Math.max(0,instant-requested)});
      guide();
      setRoute({ ...summary, destinationId: destination.id, coordinates: result.coordinates });
      setRouteVisible(true);
      setRouteStatus("idle");
    } catch { if (!controller.signal.aborted) { if(!plan)sendTravelMeasurement({kind:"travel",stage:"streetRoute",outcome:"error"}); setRouteStatus("error"); setRouteVisible(false); } }
    finally {
      clearTimeout(deadline);
      if (routeRequest.current === controller) pendingOrigin.current = null;
    }
  }
  const programmeStatus = programmesStatus !== "ready" ? <div role="status">
    {programmesStatus === "error" ? <><p className={styles.error}>{t("programmeLoadError")}</p>
      <button className={styles.secondary} type="button" onClick={onRetryProgrammes}>{t("refresh")}</button></>
      : <p><LoaderCircle size={20} className="inline motion-safe:animate-spin" aria-hidden="true" /> {t("loadingProgrammes")}</p>}
  </div> : null;
  return <main className={styles.page} data-compass-phase={!position ? "locate" : phase}>
    <div className={styles.headingRow}>
      <div><h1 className={styles.heading}>{t(plan ? "suggestions" : "next")}</h1>{plan && destination
        ? <p className={styles.modeLabel}>{plan.area?.label ?? t("gps")} · {t("arrival")} ≈ {getBelgradeNow(destination.arrival).time}</p>
        : !plan && position && phase === "results" ? <p className={styles.modeLabel}>{t(vibe === "same" ? (source ? sourceGenres.length && destinationGenres.length ? "same" : "similarNight" : "yourMusic") : vibe === "different" ? "different" : "drinks")}<small>{area?.label ?? source?.name}</small></p> : null}</div>
      {plan ? <button type="button" className={styles.textButton} onClick={onEditPlan}>{t("editPlan")}</button>
        : position && phase === "results" ? <button type="button" className={styles.textButton} onClick={() => { routeRequest.current?.abort(); setRouteStatus("idle"); setPhase("vibe"); }}>{t("change")}</button> : position && phase === "vibe" ? <button className={styles.resetButton} type="button" onClick={reset} aria-label={t("reset")} title={t("reset")}><LocateFixed size={18} aria-hidden="true" /></button> : null}
    </div>
    {!position ? <CompassLocationStep onEditPlan={onEditPlan} /> : view === "confirm" ? <section className={`${styles.step} ${styles.confirm}`} key="confirm">
      <h2 className={styles.title}>{t("here")}</h2>
      {!manualVenueId ? <p className={styles.muted}>{t("nearest")}</p> : null}
      {confirmation ? <>
        <div className={styles.place} key={confirmation.id}><MapPin size={24} className="text-primary" aria-hidden="true" /><h3 className={styles.name}>{confirmation.name}</h3><p className={styles.address}>{confirmation.address}</p>
          <p className={styles.muted}>≈ {formatTravelDuration(estimateTravel(position, confirmation).walkMinutes, locale)} {t("walk")}</p></div>
        <div className={styles.actions}><button type="button" className={styles.secondary} onClick={() => { setManualVenueId(""); setRejectedIds(ids => [...ids, confirmation.id]); }}>{t("no")}</button><button type="button" className={styles.primary} onClick={() => { void enableCompass(true); setNow(Date.now()); setConfirmedId(confirmation.id); setPhase("vibe"); }}><Check size={18} aria-hidden="true" />{t("yes")}</button></div>
      </> : <><p className={styles.intro}>{t(places.length ? "end" : "noPlaces")}</p><button type="button" className={styles.secondary} onClick={() => { setRejectedIds([]); onRetryDirectory(); }}>{t("refresh")}</button></>}
      <button type="button" className={styles.secondary} onClick={()=>{setConfirmedId(null);setPhase("vibe");}}>{t("fromHere")}</button>
      {venueOptions.length ? <details className={styles.manualVenue}>
        <summary className={styles.textButton}>{t("chooseAnotherVenue")}</summary>
        <label className={styles.sourceReference}>
          <span>{t("venueName")}</span>
          <select value={manualVenueId} onChange={event => setManualVenueId(event.target.value)}>
            <option value="">{t("nearestVenue")}</option>
            {venueOptions.map(place => <option key={place.id} value={place.id}>{place.name}{place.aliasNames?.length ? ` (${place.aliasNames.join(", ")})` : ""}{place.address ? ` · ${place.address}` : ""}</option>)}
          </select>
        </label>
      </details> : null}
      <button type="button" className={styles.textButton} onClick={onEditPlan}>{t("plan")}</button>
    </section> : view === "vibe" ? <section className={`${styles.step} ${styles.vibe}`} key="vibe">
      {programmeStatus}
      <p className={styles.muted}>{source?.name ?? area?.label ?? t("gps")}{sourceVenueType ? ` · ${sourceVenueType}` : null}</p>
      {programmesStatus === "ready" && sourceProgrammes.length>1 ? <label className={styles.sourceReference}>
        <span>{t("sourceReference")}</span>
        <select value={currentReference} onChange={event => setSourceReference(event.target.value)}>
          <option value="">{t("sourceAutomatic")}</option>
          <option value="venue">{t("sourceVenue")}</option>
          {sourceProgrammes.map(event => <option key={event.id} value={event.id}>{event.title}{event.time ? ` · ${event.time}` : ""}</option>)}
        </select>
      </label> : null}
      {source?.event && !currentReference ? <p className={styles.sourceEvent}>{source.event.title}</p> : null}
      {source && sourceGenres.length ? <p className={`${styles.muted} ${styles.musicSummary}`}>{genreLabel(sourceGenres)}<span className={styles.musicBasis}>{musicBasisLabel(source)}</span></p> : null}
      <h2 className={styles.title}>{t("vibe")}</h2>
      {sourceLookupLoading ? <p className={styles.lookupStatus} role="status"><LoaderCircle size={14} className="motion-safe:animate-spin" aria-hidden="true" /><span>{t("musicLookup")}</span></p> : null}
      <button type="button" className={styles.choice} disabled={sourceLookupLoading && !sourceContextUsable} onClick={() => chooseVibe("same")}><Music2 size={27} aria-hidden="true" /><span><strong>{t(source ? sourceGenres.length || sourceLookupLoading ? "same" : "similarNight" : "yourMusic")}</strong></span></button>
      <button type="button" className={styles.choice} disabled={sourceLookupLoading && !sourceContextUsable} onClick={() => chooseVibe("different")}><Shuffle size={27} aria-hidden="true" /><span><strong>{t("different")}</strong></span></button>
      <button type="button" className={styles.choice} onClick={()=>chooseVibe("nearby")}><GlassWater size={27} aria-hidden="true"/><strong>{t("drinks")}</strong></button>
      {sourceLookupFailed ? <p className={`${styles.muted} ${styles.vibeNote}`} role="status">{t("musicLookupFailed")}</p>
        : source && programmesStatus === "ready" && !sourceLookupLoading && !sourceContextUsable ? <p className={`${styles.muted} ${styles.vibeNote}`}>{t("unknownVibe")}</p>
          : !sourceLookupLoading && source?.event && !sourceGenres.length ? <p className={`${styles.muted} ${styles.vibeNote}`}>{t("musicUnknown")}</p> : null}
      <div className={styles.lookupActions}>
        {sourceLookupFailed ? <button type="button" className={styles.textButton} onClick={() => setSourceLookupAttempt(attempt => attempt + 1)}>{t("refresh")}</button> : null}
      </div>
    </section> : view === "programme-status" ? <section className={styles.step}>{programmeStatus}</section>
      : view === "music-status" ? <section className={styles.step} role="status">{t("musicLookup")}</section>
      : listVisible ? <section className={styles.drinkList} aria-label={t("drinks")}>
        <div className={styles.drinkSummary}>
          <strong>{t("drinkList")} <span>{candidates.length}</span></strong>
          <span>{t("nearest")}</span>
        </div>
        {candidates.length > 0 ? <ol className={styles.drinkRows} aria-label={t("directDistance")}>
          {candidates.map((choice, index) => {
            const meters = choice.distanceMeters ?? haversineMeters(position, choice);
            return <li key={choice.id}>
              <button type="button" className={styles.drinkRow} data-drink-id={choice.id}
                data-distance-meters={Math.round(meters)} onClick={() => selectDrink(index)}
                ref={node => {
                  if (node && returnTo.current === choice.id) {
                    returnTo.current = undefined;
                    node.focus({ preventScroll: true });
                    node.scrollIntoView({ block: "nearest" });
                  }
                }}>
                <span className={styles.drinkName}>{choice.name}</span>
                <span className={styles.drinkDistance}>{distanceLabel(meters)}</span>
                {choice.address && <span className={styles.drinkAddress}>{choice.address}</span>}
                <span className={styles.drinkMeta}>
                  <span>{choice.estimatedHours ? t("checkHours") : t("drinkList")}{choice.hoursLabel ? " · " + t("until") + " " + (choice.estimatedHours ? "≈ " : "") + choice.hoursLabel : ""}</span>
                  <span>{choice.travelMode === "car" ? <CarFront size={14} aria-hidden /> : <Footprints size={14} aria-hidden />}
                    ≈ {formatTravelDuration(choice.travelMinutes, locale)}</span>
                </span>
                {choice.closesBeforeArrival && <span className={styles.closingWarning}>{t("closingWarning")}</span>}
                <ArrowRight className={styles.drinkArrow} size={17} aria-hidden />
              </button>
            </li>;
          })}
        </ol> : <p className={styles.muted} role="status">{t(programmesStatus === "loading" ? "loadingProgrammes" : "noOpenVenues")}</p>}
        <div className={styles.drinkFooter}>
          {candidates.length ? <span>{t("directDistance")}</span> :
            <button type="button" className={styles.textButton} onClick={() => { setNow(Date.now()); onRetryDirectory(); onRetryProgrammes(); }}>{t("refresh")}</button>}
          <button type="button" className={styles.textButton} onClick={reset}>{t("reset")}</button>
        </div>
      </section>
      : plan && suggestions && !destination ? <CompassPlanResults plan={plan} {...suggestions} pickChanged={selectedPick === null} onSelect={choice => {
        setSelectedPick({ venueId: choice.id, eventId: choice.event?.id }); setNow(Date.now()); void enableCompass(true);
      }} />
      : <section className={`${styles.step} ${styles.results}`} key="results">
      <div className={styles.footer}>
        {destination && destinationEvent ? <EventPostButton className={styles.eventLink} eventId={destinationEvent.id}
          title={destinationEvent.title} date={destinationEvent.date} time={destinationEvent.time} venue={destination.name}
          venueId={destination.id} venueLatitude={destination.latitude} venueLongitude={destination.longitude}>
          {t("details")}<ArrowRight size={13} aria-hidden="true" />
        </EventPostButton> : destination ? <Link href={localizeHref(`/venues/${destination.id}`, locale)}
          className={styles.eventLink}>{t("venueDetails")}<ArrowRight size={13} aria-hidden="true" /></Link> : <span />}
        {drinks ? <button type="button" className={styles.textButton} onClick={() => {
          returnTo.current = destination?.id;
          setSelectedPick(undefined);
        }}><ArrowLeft size={15} aria-hidden />{t("backToList")}</button>
          : plan ? <button type="button" className={styles.textButton} onClick={() => setSelectedPick(undefined)}><ArrowLeft size={15} aria-hidden />{t("back")}</button>
          : <button type="button" className={styles.textButton} onClick={reset}>{t("reset")}</button>}
      </div>
      {destination && position ? <>
        <div className={styles.resultTitle} aria-live="polite" aria-atomic="true">
          <h2 className={styles.name}>{destination.name}</h2><p className={styles.address}>{destination.address}</p>
          <p className={styles.open}>{destinationVenueType ? `${destinationVenueType} · ` : ""}{t(destination.estimatedHours ? "checkHours" : destination.openNow ? "open" : "openAtArrival")}{destination.hoursLabel ? ` · ${t("until")} ${destination.estimatedHours ? "≈ " : ""}${destination.hoursLabel}` : ""}</p>
          {destinationEvent ? <p className={styles.eventTitle}>{destinationEvent.title} · {t("startsAt")} {destinationEvent.time?.slice(0,5)}{destination.recommendation.programmeTiming === "unknown-start" ? <span className={styles.musicBasis}>{t("unknownStart")}</span> : null}</p> : null}
          {plan && destinationEvent ? <p className={styles.muted}>{destinationEvent.ticketPrice ?? t("priceUnknown")}</p> : null}
          {destinationGenres.length ? <p className={`${styles.muted} ${styles.genreLabel}`}>{genreLabel(destinationGenres)}<span className={styles.musicBasis}>{musicBasisLabel(destination)}</span></p> : null}
          {!plan && !destinationEvent && vibe !== "nearby" && <p className={styles.muted}>{t("noProgramme")}</p>}
          {destinationEvent && !destination.eventEndKnown && <p className={styles.muted}>{t("unverifiedEnd")}</p>}
          {!plan && <p className={styles.why}>{destination.explanation ? t(destination.explanation) : destination.preference ? t(destination.preference) :
            destination.recommendation.reason!=="nearby"?compassRecommendationReasonText(locale,destination.recommendation.reason):
            drinks && destination.distanceMeters !== undefined ? distanceLabel(destination.distanceMeters):!source?t("nearby"):t(vibe==="same"?"alsoType":"differentType")}</p>}
        </div>
        <div className={styles.directionArea} data-compass-direction="true" data-compass-status={orientationUnavailable || routeStatus === "error" ? "true" : undefined} id="where-next-direction">
          {routeVisible ? <div className={styles.route} aria-busy={routeStatus === "loading"}>
            <RouteMap origin={route?.origin ?? position} destination={destination} coordinates={route?.coordinates} routePending={routeStatus === "loading"} />
            <button className={styles.closeRoute} type="button" onClick={hideRoute} aria-label={t("backToCompass")} title={t("backToCompass")}><X size={17} aria-hidden="true" /></button>
          </div> : <>
            <div className={`${styles.compass} ${paused ? styles.paused : ""}`}>
              <span className={styles.north}>N</span><button className={styles.needleButton} type="button" onClick={() => { nudge(); void enableCompass(true, true); }} aria-label={t("north")}>
                <svg className={styles.bearing} style={{ transform: `rotate(${displayedAngle}deg)` }} viewBox="0 0 85 104" aria-hidden="true"><g className={nudged ? styles.needleNudge : styles.needle}><path d="M42.5 5 72 88 42.5 73 13 88Z" fill="var(--primary)" /><path d="M42.5 5V73L13 88Z" fill="color-mix(in srgb,var(--primary) 80%,var(--background))" /></g></svg>
              </button>
            </div>
            <button type="button" className={styles.routePreview} onClick={showRoute} onFocus={warmRouteMap}
              onPointerEnter={warmRouteMap} onPointerDown={warmRouteMap} ref={routeButton}
              aria-label={t("routePreview")} title={t("routePreview")} aria-controls="where-next-direction">
              <Route size={20} aria-hidden="true" />
            </button>
            <div className={styles.bearingLabel}>
              {heading !== null ? <span className="sr-only" role="status">{t("compassOn")}</span> : null}
              {orientationUnavailable ? <p className={`${styles.muted} ${styles.orientationStatus}`} role="status">{t("compassUnavailable")}</p> : null}
              {routeStatus === "error" && <p className={styles.routeError} role="status">{t("routeError")}</p>}
            </div>
          </>}
        </div>
        <div className={styles.travelInfo}>
          <div className={styles.eta}>
            <span className={styles.preferred}>{carPreferred ? <CarFront size={16} aria-hidden/> : <Footprints size={16} aria-hidden/>}≈ {formatTravelDuration(destination.travelMinutes,locale)} {t(carPreferred ? "taxi" : "walk")}</span>
            {carPreferred && <span>{t("taxiWait")}</span>}
          </div>
          <p className={styles.estimate}>
            {destination.closesBeforeArrival ? <span className={styles.closingWarning}>{t("closingWarning")}</span> : destination.afterArrival ? <>{t(destination.afterArrival.until)} ≈ {destination.afterArrival.minutes === 0 ? "< " : ""}{formatTravelDuration(Math.max(1, destination.afterArrival.minutes), locale)}</> : t("estimate")}
            {!plan ? ` · ${t("arrival")} ≈ ${getBelgradeNow(destination.arrival).time}` : null}
          </p>
        </div>
        <div className={[styles.actions, styles.routeActions].join(" ")}>
          {navigation && <a className={styles.primary} href={navigation} target="_blank" rel="noopener noreferrer"
            aria-label={carPreferred ? `Google Maps · ${t("drive")} · ${destination.name}` : `${t("route")} · Google Maps · ${t("walk")} · ${destination.name}`}
            onClick={() => { tap(); guide(); }}>
            <GoogleMapsIcon className={styles.travelIcon} />{carPreferred ? "Google Maps" : t("route")}
          </a>}
          {taxi && <a className={styles.secondary} href={taxi} aria-label={`Yandex Taxi · ${destination.name}`} onClick={() => tap(true)}>
            <Image unoptimized src="/images/yandex-go.webp" alt="" width={26} height={26} className={styles.travelIcon} />Yandex Taxi
          </a>}
        </div>
        {!plan && <div className={styles.pagination}>
          <button type="button" className={styles.secondary} disabled={drinks ? drinkIndex <= 0 : !alternatives.length} onClick={previous} aria-label={t("previous")}><ArrowLeft size={17} aria-hidden="true" /></button>
          <button type="button" className={styles.secondary} disabled={drinks ? drinkIndex >= candidates.length - 1 : candidates.length < 2} onClick={another}>{t("nextPlace")}<ArrowRight size={17} aria-hidden="true" /></button>
        </div>}
      </> : <><h2 className={styles.title}>{t("empty")}</h2><p className={styles.intro}>{t("emptyHint")}</p><button className={styles.secondary} type="button" onClick={() => { setNow(Date.now()); onRetryProgrammes(); }}>{t("refresh")}</button>{vibe !== "nearby" ? <div><button type="button" className={styles.textButton} onClick={() => chooseVibe("nearby")}>{t("drinks")}<ArrowRight size={14} /></button></div> : null}</>}
    </section>}
  </main>;
}
