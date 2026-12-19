"use client";

import { compassAreas, type CompassPlan } from "@/lib/travel/compass-plan";
import { LocateFixed } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale } from "@/i18n/client";
import { travelText } from "@/lib/travel/copy";
import { useUserLocation } from "./user-location";
import styles from "./compass-flow.module.css";

export function CompassLocationStep({ areas = compassAreas, onEditPlan, onArea }: { areas?: typeof compassAreas; onEditPlan: () => void; onArea?:(area:CompassPlan["area"])=>void }) {
  const locale = useLocale();
  const { status, error, requestLocation } = useUserLocation();
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  return <section className={styles.step}>
    <LocateFixed size={40} className="text-primary" aria-hidden="true" />
    <p className={styles.intro}>{travelText(locale, "locationIntro")}</p>
    <button className={styles.primary} type="button" disabled={!mounted || status === "loading"} onClick={requestLocation}><LocateFixed size={18} />{travelText(locale, status === "loading" ? "locating" : "locate")}</button>
    {error ? <p role="status" className={styles.error}>{error}</p> : null}
    {onArea && areas.length > 0 && <select disabled={!mounted} aria-label={travelText(locale, areas === compassAreas ? "areaStart" : "origin")} className={styles.areaSelect} value="" onChange={event=>{if(event.target.value)onArea(areas[Number(event.target.value)]);}}>
      <option value="">{travelText(locale, areas === compassAreas ? "areaStart" : "origin")}</option>
      {areas.map((area,index)=><option key={area.label} value={index}>{area.label}</option>)}
    </select>}
    <button type="button" className={styles.textButton} onClick={onEditPlan}>{travelText(locale, "plan")}</button>
  </section>;
}
