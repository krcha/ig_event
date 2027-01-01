"use client";

import dynamic from "next/dynamic";
import { LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSelectedCity } from "@/components/providers/city-provider";
import type { CityFilter } from "@/lib/events/event-city";
import { sendTravelMeasurement } from "@/lib/analytics/travel-client";
import { useLocale } from "@/i18n/client";
import { attachOutingProgrammes, requestOutingPart, type OutingPart, type OutingParts } from "@/lib/travel/outing-request";
import { compassAreas, type CompassPlan } from "@/lib/travel/compass-plan";
import { travelText } from "@/lib/travel/copy";
import { CompassLocationStep } from "./compass-location-step";
import { useUserLocation } from "./user-location";
import styles from "./compass-flow.module.css";

const importFlow = () => import("./compass-flow");
const CompassFlow = dynamic(() => importFlow().then(module => module.CompassFlow), { loading: LoadingFlow });
const CompassPlanForm = dynamic(() => import("./compass-plan").then(module => module.CompassPlanForm));

function LoadingFlow() {
  const locale = useLocale();
  return <main className={styles.page} data-compass-phase="confirm">
    <div className={styles.headingRow}><div><h1 className={styles.heading}>{travelText(locale, "next")}</h1></div></div>
    <LoadingPlaces />
  </main>;
}

function LoadingPlaces() {
  const locale = useLocale();
  return <section className={styles.step} role="status"><LoaderCircle size={22} className="motion-safe:animate-spin" aria-hidden="true" />{travelText(locale, "loadingPlaces")}</section>;
}

function useOutingPart<K extends OutingPart>(part: K, city: CityFilter, enabled: boolean, denied: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ value?: OutingParts[K]; status: "loading" | "ready" | "error" }>({ status: "loading" });
  useEffect(() => {
    if (!enabled) {
      if (denied) setState({ status: "loading" });
      return;
    }
    setState(previous => ({ ...previous, status: "loading" }));
    return requestOutingPart(part, value => setState({ value, status: "ready" }), () => {
      sendTravelMeasurement({ kind: "travel", stage: part, outcome: "error" });
      setState({ status: "error" });
    }, { city, refresh: attempt > 0 });
  }, [enabled, denied, attempt, part, city]);
  const refresh = useCallback(() => {
    if (state.status === "error") sendTravelMeasurement({ kind: "travel", stage: part, outcome: "retry" });
    setAttempt(previous => previous + 1);
  }, [part, state.status]);
  return { ...state, refresh };
}

export function CompassEntry() {
  const city = useSelectedCity();
  return <CityCompass key={city} city={city} />;
}

function CityCompass({ city }: { city: CityFilter }) {
  const locale = useLocale();
  const { position, status } = useUserLocation();
  const [editing, setEditing] = useState(false);
  const [plan, setPlan] = useState<CompassPlan>();
  const [area,setArea]=useState<CompassPlan["area"]>();
  const hasLocation = Boolean(position || plan?.area || (!plan && area));
  const clock = useRef<{ start: number; reported: Set<OutingPart> } | null>(null);
  useEffect(() => {
    if (!hasLocation) { clock.current = null; return; }
    clock.current ??= { start: performance.now(), reported: new Set() };
  }, [hasLocation]);
  const markReady = useCallback((part: OutingPart) => {
    const visit = clock.current;
    if (!visit || visit.reported.has(part)) return;
    visit.reported.add(part);
    sendTravelMeasurement({ kind: "travel", stage: part, outcome: "ready", ms: Math.round(performance.now() - visit.start) });
  }, []);
  const localOrigins = city !== "belgrade" && city !== "all";
  // The two public requests need only a city. Overlap both with GPS acquisition.
  const preparing = hasLocation || status === "loading";
  const directory = useOutingPart("places", city, preparing || localOrigins, status === "error");
  const lineup = useOutingPart("programmes", city, preparing, status === "error");
  const areas = useMemo(() => localOrigins
    ? (directory.value ?? []).map(({ name, latitude, longitude, address }) => ({
      label: [name, address].filter(Boolean).join(" · "), latitude, longitude,
    }))
    : compassAreas, [localOrigins, directory.value]);
  useEffect(() => { if (preparing) void importFlow().catch(() => {}); }, [preparing]);
  useEffect(() => { if (hasLocation && lineup.status === "ready") markReady("programmes"); }, [hasLocation, lineup.status, markReady]);
  const places = useMemo(() => {
    if (!directory.value) return;
    return attachOutingProgrammes(directory.value, lineup.value);
  }, [directory.value, lineup.value]);

  if (editing || (plan && !hasLocation)) return <CompassPlanForm areas={areas} plan={plan}
    onSubmit={next => { setPlan(next); setEditing(false); }}
    onBack={() => { setPlan(undefined); setEditing(false); }} />;
  const edit = () => setEditing(true);
  if (hasLocation && places) return <CompassFlow area={area} onClearArea={()=>setArea(undefined)} places={places} programmesStatus={lineup.status} onRetryDirectory={directory.refresh}
    onRetryProgrammes={lineup.refresh} onFirstPlace={markReady} plan={plan} onEditPlan={edit} />;
  return <main className={styles.page} data-compass-phase={hasLocation ? "confirm" : "locate"}>
    <div className={styles.headingRow}><div><h1 className={styles.heading}>{travelText(locale, "next")}</h1></div></div>
    {!hasLocation ? <CompassLocationStep areas={areas} onArea={setArea} onEditPlan={edit} /> : directory.status === "error" ? <section className={styles.step}>
      <p role="status" className={styles.error}>{travelText(locale, "placesLoadError")}</p>
      <button className={styles.secondary} type="button" onClick={directory.refresh}>{travelText(locale, "refresh")}</button>
      {plan ? <button className={styles.textButton} type="button" onClick={edit}>{travelText(locale, "editPlan")}</button> : null}
    </section> : <LoadingPlaces />}
  </main>;
}
