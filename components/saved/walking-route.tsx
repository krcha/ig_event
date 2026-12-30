"use client";

import dynamic from "next/dynamic";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, CircleAlert, Footprints, MapPinOff, Navigation, ThumbsDown, ThumbsUp } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "@/i18n/client";
import { LocalizedLink } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { addDaysToDateKey, NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR } from "@/lib/events/nightlife-date";
import { normalizeEventTime } from "@/lib/events/event-time";
import { getBelgradeNow } from "@/lib/venues/venue-open-now";
import { isCoordinates } from "@/lib/travel/location";
import { PlanRequestError, type RouteMode } from "@/lib/user-library/day-plan";
import { itineraryCopy } from "@/lib/user-library/itinerary-copy";
import type { LiveDay } from "@/lib/user-library/live-plans";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { planRoute } from "@/lib/user-library/plan-route";
import { privateOrder, storePrivateOrder } from "@/lib/user-library/route-preferences";
import { PlanSheet } from "./plan-share";
import styles from "./plans.module.css";
import ui from "./itinerary.module.css";

const RouteMap = dynamic(() => import("./route-map").then(m => m.RouteMap), {
  ssr: false, loading: () => <div className={ui.placeholder} aria-busy="true"/>,
});

function clock(value: number) {
  return String(Math.floor(value / 60) % 24).padStart(2, "0") + ":" + String(value % 60).padStart(2, "0");
}

function distance(meters: number, locale: string) {
  if (meters < 1000) return Math.round(meters) + " m";
  return (meters / 1000).toLocaleString(locale, { maximumFractionDigits: 1 }) + " km";
}

function coords(event?: PlanEvent) {
  const p = { latitude: event?.venueLatitude, longitude: event?.venueLongitude };
  return isCoordinates(p) ? p.latitude + "," + p.longitude : undefined;
}

function directions(event: PlanEvent, previous?: PlanEvent) {
  const destination = coords(event);
  if (!destination) return;
  const origin = coords(previous);
  if (origin === destination) return;
  return "https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=" + destination +
    (origin ? "&origin=" + origin : "");
}

function timing(event: PlanEvent, t: ReturnType<typeof itineraryCopy>) {
  const raw = normalizeEventTime(event.timeStatus === "unknown" ? undefined : event.time);
  const start = event.displayTimeStart ?? raw.startLabel;
  const end = event.displayTimeEnd ?? raw.endLabel;
  const published = start || end ? (start ?? "") + (end ? "–" + end : "") : "";
  const hours = (event.routeStart ?? "") + (event.routeEnd ? "–" + event.routeEnd : "");
  return [published, hours && t.hours + " " + hours].filter(Boolean).join(" · ") || t.unknown;
}

type Props = { date: string; events: PlanEvent[]; active?: LiveDay; readOnly: boolean; incomplete: boolean };
type Draft = { rows: PlanEvent[]; original?: LiveDay; ids: string };

export function WalkingRoute({ date, events, active, readOnly, incomplete }: Props) {
  const locale = useLocale();
  const t = itineraryCopy(locale);
  const copy = planCopy(locale);
  const { plans, planStorageKey } = useUserLibrary();
  const [privateIds, setPrivateIds] = useState(() => !active && !readOnly && planStorageKey ? privateOrder(planStorageKey, date) : []);
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [highlight, setHighlight] = useState("");
  const [startNow, setStartNow] = useState(false);
  const [now, setNow] = useState(() => getBelgradeNow());
  const map = useRef<HTMLDivElement>(null);
  const editable = !readOnly && !incomplete && !!planStorageKey && events.length > 1;
  const mode = active?.plan?.mode ?? (privateIds.length ? "manual" : "walk");
  const order = active ? active.plan?.order : privateIds;
  const votes = active?.plan?.votes;
  const today = now.minuteOfDay < NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR * 60 ? addDaysToDateKey(now.date, -1) : now.date;
  const startMinutes = today === date && startNow ? now.minuteOfDay : undefined;
  const route = useMemo(() => planRoute(events, { mode, votes, order, startMinutes }), [events, mode, votes, order, startMinutes]);
  const arranged = route.stops.map(s => s.event);
  const ids = events.map(e => e._id).sort().join(".");
  const stale = draft && (ids !== draft.ids || incomplete || draft.original?.plan?.mode !== active?.plan?.mode ||
    draft.original?.plan?.order?.join(".") !== active?.plan?.order?.join("."));

  useEffect(() => {
    if (!startNow) return;
    const timer = window.setInterval(() => setNow(getBelgradeNow()), 60_000);
    return () => window.clearInterval(timer);
  }, [startNow]);

  function select(id: string) {
    const node = document.getElementById("stop-" + id);
    node?.scrollIntoView({ block: "center" });
    node?.focus({ preventScroll: true });
    setHighlight(id);
  }

  async function commit(next: RouteMode, nextIds: string[] = []) {
    if (saving || !editable || stale || !planStorageKey) return;
    setError("");
    setSaving(true);
    try {
      if (active) {
        await plans.updateRoute(draft?.original ?? active, { action: "order", mode: next, ids: nextIds });
      } else {
        storePrivateOrder(planStorageKey, date, nextIds);
        setPrivateIds(nextIds);
      }
      setHighlight("");
      setDraft(undefined);
    } catch (reason) {
      setError(reason instanceof PlanRequestError && reason.status === 409 ? copy.stale :
        active ? copy.updateFailed : copy.storageFailed);
    } finally { setSaving(false); }
  }

  const mapped = events.length - route.missing;
  const canEstimate = route.stops.some(stop => stop.walkMinutes !== undefined);
  return <div className={ui.route} aria-busy={saving}>
    {events.length > 1 && <div className={ui.tools}>
      {editable && (active || mode === "manual") ? <label className={ui.mode}>
        <select value={mode} aria-label={t.change} disabled={saving} onChange={e => void commit(e.target.value as RouteMode)}>
          <option value="walk">{t.walk}</option>
          {active && <option value="votes">{t.popular}</option>}
          {mode === "manual" && <option value="manual">{t.manual}</option>}
        </select><ChevronDown size={15} aria-hidden/>
      </label> : <span>{t.walk}</span>}
      {editable && <button type="button" className={ui.edit} disabled={saving} onClick={() => {
        setError(""); setDraft({ rows: arranged, original: active, ids });
      }}><ArrowUpDown size={15} aria-hidden/>{t.edit}</button>}
    </div>}
    {!draft && error && <p className={styles.note} role="alert">{error}</p>}
    {mapped > 0 ? <div ref={map} className={ui.map}>
      <RouteMap label={t.mapLabel} unavailable={t.mapError} events={arranged} onSelect={select}/>
    </div> : <p className={styles.note}>{t.noCoords}</p>}
    <div className={ui.summary}>
      {canEstimate && <strong><Footprints aria-hidden size={17}/>≈ {route.walkMinutes} min {t.walking}</strong>}
      {today === date && <button type="button" aria-pressed={startNow} onClick={() => {
        setNow(getBelgradeNow()); setStartNow(!startNow);
      }}>{startNow ? t.wholeDay : t.now}</button>}
    </div>
    {route.missing > 0 && mapped > 0 && <p className={styles.note}>{t.partial}</p>}
    <details className={ui.details}>
      <summary>{t.info}</summary>
      <p>{t.estimate} {active && <>{t.voteRoute} {t.groupEdit}</>}</p>
    </details>
    <ol className={ui.stops} aria-label={t.route}>
      {route.stops.map((stop, i) => {
        const { event, arrival, walkMinutes, distanceMeters, conflict } = stop;
        const url = directions(event, arranged[i - 1]);
        const tally = votes?.[event._id];
        const label = timing(event, t);
        const eta = arrival === undefined || conflict ? undefined : clock(arrival);
        return <li key={event._id} id={"stop-" + event._id} tabIndex={-1} data-highlight={event._id === highlight}
          onBlur={() => { if (highlight === event._id) setHighlight(""); }}>
          {i > 0 && walkMinutes !== undefined && <p className={ui.leg}>
            <Footprints size={14} aria-hidden/>{walkMinutes === 0 ? t.same :
              "≈ " + walkMinutes + " min · " + distance((distanceMeters ?? 0) * 1.25, locale)}
          </p>}
          <div className={ui.entry}>
            <span className={ui.num}>{i + 1}</span>
            <div className={ui.body}>
              <div className={ui.when}>
                {eta && <b title={t.arrival}><span className="sr-only">{t.arrival} </span>≈ {eta}</b>}
                {label !== eta && <span>{label}</span>}
              </div>
              <LocalizedLink prefetch={false} href={"/events/" + event._id} className={styles.eventTitle}>{event.title}</LocalizedLink>
              <p>{event.venue}</p>
              {event.venueLocation && event.venueLocation !== event.venue && <p className={styles.address}>{event.venueLocation}</p>}
              {tally && <p className={ui.tally}><ThumbsUp size={13} aria-label={t.yes}/>{tally.up}
                <ThumbsDown size={13} aria-label={t.no}/>{tally.down}</p>}
              {!coords(event) && <p className={ui.warning}><MapPinOff size={15}/>{t.locationMissing}</p>}
              {conflict && <p className={ui.warning}><CircleAlert size={15}/>{t.conflict}</p>}
            </div>
            {url && <a className={ui.navigate} target="_blank" rel="noopener noreferrer" href={url}
              title={t.navigation} aria-label={t.navigation + " · " + event.venue}><Navigation size={18}/></a>}
          </div>
        </li>;
      })}
    </ol>
    {mapped > 0 && <button className={ui.edit} type="button" onClick={() => map.current?.scrollIntoView({block:"center"})}>
      <ArrowUp size={15} />{t.backToMap}
    </button>}
    {draft && <PlanSheet title={t.edit} close={() => { if (!saving) { setDraft(undefined); setError(""); } }}>
      {active && <p className={styles.note}>{t.groupEdit}</p>}
      <OrderEditor events={draft.rows} busy={saving || !!stale} problem={stale ? copy.stale : error} onSave={next => void commit("manual", next)} />
    </PlanSheet>}
  </div>;
}

function OrderEditor({ events, busy, problem, onSave }: {
  events: PlanEvent[]; busy: boolean; problem: string; onSave: (ids: string[]) => void;
}) {
  const t = itineraryCopy(useLocale());
  const [list, setList] = useState(events);
  function move(from: number, to: number) {
    const next = [...list];
    const [event] = next.splice(from, 1);
    next.splice(to, 0, event);
    setList(next);
    window.requestAnimationFrame(() => document.getElementById("move-" + event._id)?.scrollIntoView({block:"nearest"}));
  }
  return <>
    <ol className={ui.sortList}>
      {list.map((event, i) => <li key={event._id} id={"move-" + event._id}>
        <label className={ui.position}><input type="number" inputMode="numeric" min={1} max={list.length}
          key={i} defaultValue={i + 1} disabled={busy} aria-label={t.position + " · " + event.title}
          onFocus={e => e.target.select()} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
          onBlur={e => {
            const n = e.target.valueAsNumber;
            if (Number.isInteger(n) && n > 0 && n <= list.length && n !== i + 1) move(i, n - 1);
            else e.target.value = String(i + 1);
          }}/></label>
        <div><strong>{event.title}</strong><small>{event.venue}</small></div>
        <button type="button" aria-label={t.up + " · " + event.title} disabled={busy || !i} onClick={() => move(i, i - 1)}><ArrowUp size={18}/></button>
        <button type="button" aria-label={t.down + " · " + event.title} disabled={busy || i === list.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={18}/></button>
      </li>)}
    </ol>
    {problem && <p className={styles.note} role="alert">{problem}</p>}
    <button className={styles.primary} type="button" disabled={busy} onClick={() => onSave(list.map(e => e._id))}>{t.save}</button>
  </>;
}
