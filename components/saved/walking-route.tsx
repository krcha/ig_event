"use client";

import dynamic from "next/dynamic";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronDown, CircleAlert, Footprints, LocateFixed, MapPinOff, Navigation, ThumbsDown, ThumbsUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/i18n/client";
import { LocalizedLink } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { addDaysToDateKey, NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR } from "@/lib/events/nightlife-date";
import { normalizeEventTime } from "@/lib/events/event-time";
import { preloadLeaflet } from "@/lib/maps/leaflet-loader";
import { getBelgradeNow } from "@/lib/venues/venue-open-now";
import { isCoordinates, type Coordinates } from "@/lib/travel/location";
import { PlanRequestError, type RouteMode, type SharedDay } from "@/lib/user-library/day-plan";
import { itineraryCopy } from "@/lib/user-library/itinerary-copy";
import { outingCopy } from "@/lib/user-library/outing-copy";
import { outingTiming, type OutingStop } from "@/lib/user-library/outing-mode";
import type { LiveDay } from "@/lib/user-library/live-plans";
import { googlePlaceLink } from "@/lib/user-library/plan-directions";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { useWalkingRoutes } from "./use-walking-routes";
import { MapsDirections } from "./maps-directions";
import { mergeRouteOrder } from "@/lib/user-library/route-ballots";
import { privateRoute, storePrivateOrder, type PrivateRoute } from "@/lib/user-library/route-preferences";
import { PlanSheet } from "./plan-share";
import { PlanPost } from "./plan-post";
import styles from "./plans.module.css";
import ui from "./itinerary.module.css";
import view from "./walking-route.module.css";

const RouteMap = dynamic(() => {
  preloadLeaflet();
  return import("./route-map").then(m => m.RouteMap);
}, {
  ssr: false, loading: () => <div className={view.placeholder} aria-busy="true"/>,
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

function directions(event: PlanEvent, previous?: PlanEvent, here?: Coordinates) {
  const destination = coords(event);
  if (!destination) return;
  const origin = here ? here.latitude + "," + here.longitude : coords(previous);
  if (!origin) return googlePlaceLink(destination);
  if (origin === destination) return;
  return "https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=" + destination +
    "&origin=" + origin;
}

function timing(event: PlanEvent, t: ReturnType<typeof itineraryCopy>) {
  const raw = normalizeEventTime(event.timeStatus === "unknown" ? undefined : event.time);
  const start = event.displayTimeStart ?? raw.startLabel;
  const end = event.displayTimeEnd ?? raw.endLabel;
  const published = start || end ? (start ?? "") + (end ? "–" + end : "") : "";
  return published || t.unknown;
}

type Props = {
  date: string; events: PlanEvent[]; active?: LiveDay; readOnly: boolean; incomplete: boolean;
  departure: string; setDeparture: (value: string) => void;
  start?: (stops: OutingStop[]) => void; resume: boolean; finished: boolean;
  shared?: Pick<SharedDay, "votes" | "order" | "mode" | "firstId">;
};
type Draft = { kind: "first" | "manual"; rows: PlanEvent[]; original?: LiveDay; ids: string };

export function WalkingRoute({ date, events, active, shared, readOnly, incomplete, departure, setDeparture, start, resume, finished }: Props) {
  const locale = useLocale();
  const t = itineraryCopy(locale);
  const copy = planCopy(locale);
  const { plans, planStorageKey } = useUserLibrary();
  const [personal, setPersonal] = useState<PrivateRoute>(() =>
    !active && !readOnly && planStorageKey ? privateRoute(planStorageKey, date) : { order: [] });
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [highlight, setHighlight] = useState("");
  const startNow = departure === "now";
  const [requested, setRequested] = useState(false);
  const [now, setNow] = useState(() => getBelgradeNow());
  const map = useRef<HTMLDivElement>(null);
  const editable = !readOnly && !incomplete && !!planStorageKey && events.length > 1;
  const mode = shared?.mode ?? (personal.order.some(id => events.some(e => e._id === id)) ? "manual" : "walk");
  const order = shared ? shared.order : personal.order;
  const first = events.find(e => e._id === (shared ? shared.firstId : personal.firstId));
  const votes = shared?.votes;
  const today = now.minuteOfDay < NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR * 60 ? addDaysToDateKey(now.date, -1) : now.date;
  const startMinutes = today === date && startNow ? now.minuteOfDay :
    departure && !startNow ? Number(departure.slice(0, 2)) * 60 + Number(departure.slice(3, 5)) : undefined;
  const walking = useWalkingRoutes(events, { mode, votes, order, startMinutes, firstId: first?._id });
  const { route, origin } = walking;
  const arranged = route.stops.map(s => s.event);
  const ids = events.map(e => e._id).sort().join(".");
  const stale = draft && (ids !== draft.ids || incomplete || draft.original?.plan?.mode !== active?.plan?.mode ||
    draft.original?.plan?.firstId !== active?.plan?.firstId ||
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

  async function commit(next: RouteMode, nextIds: string[] = [], firstId?: string) {
    if (saving || !editable || stale || !planStorageKey) return;
    setError("");
    setSaving(true);
    try {
      if (active) {
        const source = draft?.original ?? active;
        if (!source.plan) return;
        // Manual edits affect visible stops only. Keep excluded proposals in the shared order.
        const ids = next === "manual" ? mergeRouteOrder(source.plan.ids, source.plan.order, nextIds) : [];
        await plans.updateRoute(source, { action: "order", mode: next, ids, firstId });
      } else {
        storePrivateOrder(planStorageKey, date, nextIds, firstId);
        setPersonal({ order: nextIds, firstId });
      }
      setHighlight("");
      setDraft(undefined);
    } catch (reason) {
      setError(reason instanceof PlanRequestError && reason.status === 409 ? copy.stale :
        active ? copy.updateFailed : copy.storageFailed);
    } finally { setSaving(false); }
  }

  const mapped = events.length - route.missing;
  const currentFirst = mode === "manual" ? arranged[0] : first;
  const firstVenue = currentFirst?.venue || (!walking.busy && arranged[0]?.venue) || t.auto;
  const pickFirst = (id?: string) => void commit(mode === "votes" ? "votes" : "walk", [], id);
  const outing = outingCopy(locale);
  const launch = start && <button type="button" data-outing-start="" className={styles.primary}
    disabled={saving || incomplete || walking.busy} onClick={() => start(route.stops)}>
    <Navigation size={17} aria-hidden/>{resume ? outing.resume : finished ? outing.restart : outing.start}
  </button>;

  return <div className={ui.route} aria-busy={saving}>
    {finished && <p className={styles.note} role="status">{outing.finished}</p>}
    <div className={ui.tools}>
      {editable ? <button className={ui.start} type="button" aria-haspopup="dialog" disabled={saving}
        data-plan-first="" onClick={() => { setError(""); setDraft({ kind: "first", rows: events, original: active, ids }); }}>
        <span>{t.first}</span><strong>{firstVenue}</strong><ChevronDown size={17} aria-hidden/>
      </button> : <div className={ui.start}><span>{t.first}</span><strong>{firstVenue}</strong></div>}
      <label className={ui.departure}>
        <span>{t.departure}</span>
        <select aria-label={t.departure} value={startNow && today !== date ? "" : departure}
          onChange={e => { setNow(getBelgradeNow()); setDeparture(e.target.value); }}>
          <option value="">{t.auto}</option>
          {today === date && <option value="now">{t.now}</option>}
          {Array.from({ length: 48 }, (_, i) => {
            const time = clock(NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR * 60 + i * 30);
            return <option key={time} value={time}>{time}</option>;
          })}
        </select>
        <ChevronDown size={17} aria-hidden/>
      </label>
    </div>
    {!draft && error && <p className={styles.note} role="alert">{error}</p>}
    <div className={ui.routeLayout} data-mapped={mapped > 0}>
    <div className={ui.overview}>
    {mapped > 0 ? <>
      {walking.busy ? <div className={ui.loadingLink + " " + view.loading} role="status">
        <Footprints aria-hidden size={16}/>{t.calculating}
      </div> :
        <MapsDirections events={arranged} origin={origin} launch={launch}/>}
      <div className={ui.summary}>
        <span aria-live="polite">
          {walking.hasDistance ?
            <strong><Footprints aria-hidden size={16}/>{distance(route.distanceMeters, locale)} · ≈ {route.walkMinutes} min</strong> : null}
        </span>
        <button className={ui.origin} type="button" aria-pressed={!!origin} onClick={() => { setRequested(true); walking.toggleOrigin(); }}
          disabled={walking.locating} title={t.locateHint}>
          <LocateFixed size={15} aria-hidden/>{origin ? t.here : walking.locating ? t.locating : t.locate}
        </button>
      </div>
      {!origin && !walking.locating && (walking.outside || (requested && walking.locationError)) && <p className={styles.note}>
        {walking.outside ? t.outside : walking.locationError} {t.notLocated}
      </p>}
      {walking.failed && <p className={styles.note} role="alert">{t.unavailable}{" "}
        <button type="button" onClick={walking.retry}>{copy.retry}</button>
      </p>}
      {!walking.failed && !walking.busy && walking.partial && <p className={styles.note}>{t.partial}</p>}
      <div ref={map} className={ui.map}>
        <RouteMap label={t.mapLabel} unavailable={t.mapError} events={arranged} onSelect={select}
          drawing={walking.busy || walking.drawing} paths={walking.paths} origin={origin} originLabel={t.here}/>
      </div>
    </> : <><p className={styles.note}>{t.noCoords}</p>{launch}</>}
    </div>
    <div>
    {events.length > 1 && <div className={ui.routeFooter}>
      {editable && (active || mode === "manual") ? <label className={ui.mode}>
        <select value={mode} aria-label={t.change} disabled={saving} onChange={e => void commit(e.target.value as RouteMode, [], first?._id)}>
          <option value="walk">{t.walk}</option>
          {active && <option value="votes">{t.popular}</option>}
          {mode === "manual" && <option value="manual">{t.manual}</option>}
        </select><ChevronDown size={15} aria-hidden/>
      </label> : <span>{t.stops} · {arranged.length}</span>}
      {editable && <button type="button" className={ui.edit} disabled={saving || walking.busy} onClick={() => {
        setError(""); setDraft({ kind: "manual", rows: arranged, original: active, ids });
      }}><ArrowUpDown size={15} aria-hidden/>{t.edit}</button>}
    </div>}
    <ol className={ui.stops} aria-label={t.route}>
      {route.stops.map((stop, i) => {
        const { event, walkMinutes, distanceMeters, conflict } = stop;
        const url = walking.busy ? undefined : directions(event, arranged[i - 1], i === 0 ? origin : undefined);
        const tally = mode === "votes" && votes?.[event._id];
        const { eta, late, time } = outingTiming(event, stop);
        const hours = [event.routeStart, event.routeEnd].filter(Boolean).join("–");
        const published = !eta || late || conflict ? time || (hours && t.hours + " " + hours) : undefined;
        return <li key={event._id} id={"stop-" + event._id} tabIndex={-1} data-highlight={event._id === highlight}
          onBlur={() => { if (highlight === event._id) setHighlight(""); }}>
          {walkMinutes !== undefined && <p className={ui.leg}
            title={distanceMeters === undefined ? undefined : distance(distanceMeters, locale)}>
            {i === 0 && <span>{t.fromHere} · </span>}
            <Footprints size={14} aria-hidden/>{walkMinutes === 0 ? t.same :
              "≈ " + walkMinutes + " min"}
          </p>}
          <div className={ui.entry}>
            <span className={ui.num}>{i + 1}</span>
            <div className={ui.body}>
              <div className={ui.when + " " + view.when}>
                {event.venueId ? <LocalizedLink className={styles.eventTitle} prefetch={false}
                  href={"/venues/" + event.venueId}>{event.venue}</LocalizedLink> : <strong>{event.venue}</strong>}
                {eta && <b title={t.arrival}><span className="sr-only">{t.arrival} </span>≈ {eta}</b>}
              </div>
              <PlanPost event={event} className={ui.eventName + " " + view.event}>
                {published && <span>{published} · </span>}{event.title}
              </PlanPost>
              {!coords(event) && event.venueLocation && event.venueLocation !== event.venue &&
                <p className={styles.address}>{event.venueLocation}</p>}
              {tally && <p className={ui.tally}><ThumbsUp size={13} aria-label={t.yes}/>{tally.up}
                <ThumbsDown size={13} aria-label={t.no}/>{tally.down}</p>}
              {!coords(event) && <p className={ui.warning}><MapPinOff size={15}/>{t.locationMissing}</p>}
              {(conflict || late) && <p className={ui.warning}><CircleAlert size={15}/>{conflict ? t.conflict : outing.late}</p>}
            </div>
            {url && <a className={ui.navigate} target="_blank" rel="noopener noreferrer" href={url}
              title={event.venueLocation || t.navigation} aria-label={t.navigation + " · " + event.venue}><Navigation size={18}/></a>}
          </div>
        </li>;
      })}
    </ol>
    {mapped > 0 && events.length > 3 && <button className={ui.edit} type="button" onClick={() => map.current?.scrollIntoView({block:"center"})}>
      <ArrowUp size={15} />{t.backToMap}
    </button>}
      <details className={ui.details}>
        <summary>{t.info}</summary>
        <p>{shared && t.routeRule} {t.estimate} {t.locateHint} {mode === "votes" && t.voteRoute} {active && t.groupEdit}</p>
        <a target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/fixthemap">{t.fixMap}</a>
      </details>
    </div>
    </div>
    {draft && <PlanSheet title={draft.kind === "first" ? t.choose : t.edit} close={() => { if (!saving) { setDraft(undefined); setError(""); } }}>
      {active && <p className={styles.note}>{t.groupEdit}</p>}
      {draft.kind === "first" ? <>
        <p className={styles.note}>{t.recalculate}</p>
        <div className={ui.choices} role="group" aria-label={t.first} aria-busy={saving}>
          <button type="button" aria-pressed={!currentFirst} disabled={saving || !!stale} onClick={() => pickFirst()}>
            <strong>{t.auto}</strong>{!currentFirst && <Check size={18} aria-hidden/>}
          </button>
          {draft.rows.map(event => <button type="button" key={event._id} aria-pressed={currentFirst?._id === event._id}
            disabled={saving || !!stale} onClick={() => pickFirst(event._id)}>
            <span><strong>{event.venue}</strong><small>{event.title}</small></span>
            <small>{timing(event, t)}</small>
            {currentFirst?._id === event._id && <Check size={18} aria-hidden/>}
          </button>)}
        </div>
        {(stale || error) && <p className={styles.note} role="alert">{stale ? copy.stale : error}</p>}
      </> : <OrderEditor events={draft.rows} busy={saving || !!stale} problem={stale ? copy.stale : error} onSave={next => void commit("manual", next)} />}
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
