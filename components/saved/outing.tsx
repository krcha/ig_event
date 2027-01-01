"use client";

import { Check, CheckCircle2, ChevronRight, CircleAlert, Footprints, Map as MapIcon, MapPin, Minus, RotateCcw, Users } from "lucide-react";
import Image from "next/image";
import { useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "@/i18n/client";
import { LocalizedLink } from "@/components/i18n/public-text";
import { itineraryCopy } from "@/lib/user-library/itinerary-copy";
import { outingCopy } from "@/lib/user-library/outing-copy";
import { nextDirections, nextStop, outingTiming } from "@/lib/user-library/outing-mode";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { checkinName } from "@/lib/user-library/shared-plan-store";
import { PlanPost } from "./plan-post";
import { PlanSheet } from "./plan-share";
import type { OutingController } from "./use-outing";
import styles from "./plans.module.css";
import ui from "./outing.module.css";

type Props = { outing: OutingController; stops: PlanEvent[] };

export function TeamCheckins({ outing, stops }: Props) {
  const locale = useLocale();
  const t = outingCopy(locale);
  const { people, mine, busy, publish } = outing;
  if (!people.length) return null;
  const time = new Intl.DateTimeFormat(locale, { timeZone: "Europe/Belgrade", hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
  return <div className={ui.team}>
    <details open={people.length <= 2}>
      <summary><Users size={16} aria-hidden/>{planCopy(locale).team} · {people.length}<ChevronRight size={15} aria-hidden/></summary>
      <ul>{people.map((person, i) => <li key={i}>
        <span><strong>{person.name}{person.mine && " (" + t.me + ")"}</strong> · {stops.find(event => event._id === person.id)?.venue}</span>
        <time dateTime={new Date(person.at).toISOString()}>{time.format(person.at)}</time>
      </li>)}</ul>
    </details>
    {mine && <button type="button" data-checkin-stop="" disabled={busy} onClick={() => void publish(null)}>{t.stop}</button>}
  </div>;
}

function Destination({ event, timing }: { event: PlanEvent; timing: ReturnType<typeof outingTiming> }) {
  const locale = useLocale();
  const t = itineraryCopy(locale);
  const links = nextDirections(event);
  const { time, eta, late, conflict, end } = timing;
  return <>
    <h3 data-next-stop={event._id}>{event.venueId
      ? <LocalizedLink prefetch={false} href={"/venues/" + event.venueId}>{event.venue}</LocalizedLink>
      : event.venue}</h3>
    <div className={ui.event}>
      {time && <b>{time}</b>}<PlanPost event={event} className={ui.title}/>
    </div>
    {event.venueLocation && event.venue !== event.venueLocation && <p>{event.venueLocation}</p>}
    {conflict || late ? <p className={ui.warning} data-outing-warning="">
      <CircleAlert size={16} aria-hidden/><span>{conflict ? t.conflict : outingCopy(locale).late}
        {conflict && !event.displayTimeEnd && end && " · " + t.hours + " –" + end}
        {eta && " · ≈ " + eta}</span>
    </p> : eta && eta !== time && <p className={ui.eta}>{t.arrival} · ≈ {eta}</p>}
    {links ? <div className={ui.links}>
      <a href={links.walk} target="_blank" rel="noopener noreferrer" title={t.navigation} aria-label={t.navigation + " · " + event.venue}>
        <Footprints size={19} aria-hidden/>{t.walking}
      </a>
      {links.taxi && <a href={links.taxi} rel="noreferrer" aria-label={"Yandex Go · " + event.venue}>
        <Image src="/images/yandex-go.webp" alt="" width={23} height={23} unoptimized/>Yandex Go
      </a>}
    </div> : <p>{t.locationMissing}</p>}
  </>;
}

function PublishLocation({ event, outing, close }: { event: PlanEvent; outing: OutingController; close: () => void }) {
  const t = outingCopy(useLocale());
  const [name, setName] = useState("");
  const nickname = checkinName(name);
  return <PlanSheet title={t.share} close={close}>
    <form className={ui.form} onSubmit={async e => {
      e.preventDefault();
      if (nickname && await outing.publish({ id: event._id, name: nickname })) close();
    }}>
      <strong><MapPin size={17} aria-hidden/>{event.venue}</strong>
      <p>{t.privacy}</p>
      <label>{t.nickname}
        <input type="text" required value={name} maxLength={20} autoComplete="off" autoCapitalize="words"
          aria-invalid={Boolean(name && !nickname)} aria-describedby="checkin-help" onChange={e => setName(e.target.value)}/>
      </label>
      <p id="checkin-help">{t.nameHint}</p>
      {outing.error && <p role="alert">{outing.error}</p>}
      <button className={styles.primary} disabled={outing.busy || !nickname} type="submit"><Users size={17} aria-hidden/>{t.share}</button>
    </form>
  </PlanSheet>;
}

export function OutingChecklist({ outing, stops, canShare, focus }: Props & { canShare: boolean; focus: () => void }) {
  const locale = useLocale();
  const t = outingCopy(locale);
  const route = itineraryCopy(locale);
  const [sheet, setSheet] = useState<"finish" | "share">();
  const { progress, mark, busy, mine } = outing;
  const destination = useRef<HTMLDivElement>(null);
  const nextId = progress && nextStop(progress);
  useLayoutEffect(() => {
    // On short screens the bottom navigation can cover the check-in buttons.
    // Reveal them when advancing, leaving manual scrolling alone otherwise.
    const node = destination.current;
    if (!node || !window.matchMedia("(max-width: 767px)").matches) return;
    const { bottom, top } = node.getBoundingClientRect();
    if (bottom > window.innerHeight - 115 || top < 67) {
      node.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }, [nextId]);
  if (!progress) return null;
  const { order, visited, skipped } = progress;
  const byId = new Map(stops.map(event => [event._id, event]));
  const events = new Map(order.map(id => [id, byId.get(id)!]));
  const current = events.get(visited[visited.length - 1]);
  const next = events.get(nextId ?? "");
  const close = () => { if (!busy) setSheet(undefined); };
  const finish = <button type="button" disabled={busy} className={next ? ui.finish : styles.primary}
    onClick={() => setSheet("finish")}>{t.finish}</button>;
  return <div className={ui.outing} aria-busy={busy}>
    <div className={ui.top}>
      <span>{t.visited} <b>{visited.length}/{order.length}</b></span>
      <button type="button" disabled={busy} onClick={() => { outing.setPreview(true); focus(); }}>
        <MapIcon size={16} aria-hidden/>{t.overview}
      </button>
    </div>
    {current && <div className={ui.present}>
      <strong><CheckCircle2 size={17} aria-hidden/>{t.here} · {current.venue}</strong>
      {canShare && !mine && <button type="button" data-checkin-share="" disabled={busy}
        onClick={() => setSheet("share")}><Users size={16} aria-hidden/>{t.share}</button>}
    </div>}
    <div className={ui.target} ref={destination} aria-live="polite" aria-atomic="true">
      {next ? <>
        <span className={ui.nextLabel}>{t.next}</span>
        <Destination event={next} timing={outingTiming(next, progress.estimates?.[next._id])}/>
        <div className={ui.actions}>
          <button className={styles.primary} type="button" data-outing-here="" disabled={busy}
            onClick={() => void mark(next._id, "visit")}>
            <MapPin size={17} aria-hidden/>{t.here}{mine && <Users size={16} aria-label={planCopy(locale).team}/>}
          </button>
          <button className={styles.secondary} type="button" data-outing-skip="" disabled={busy}
            onClick={() => void mark(next._id, "skip")}>{t.skip}</button>
        </div>
      </> : <div className={ui.complete}><h3>{t.complete}</h3>{finish}</div>}
    </div>
    <TeamCheckins outing={outing} stops={stops}/>
    <details className={ui.allStops} open={!next}>
      <summary><ChevronRight size={16} aria-hidden/>{route.stops} · {order.length}</summary>
    <ol className={ui.stops} aria-label={route.stops}>
      {Array.from(events.values(), (event, i) => {
        const id = event._id;
        const done = visited.includes(id);
        const passed = skipped.includes(id);
        const upcoming = next?._id === id;
        const { conflict, late, eta } = outingTiming(event, progress.estimates?.[id]);
        const label = done || passed ? t.undo : t.here;
        return <li key={id} data-outing-stop={id} data-state={done ? "visited" : passed ? "skipped" : upcoming ? "next" : "pending"}>
          <span className={ui.index}>{done ? <Check size={15} aria-label={t.visited}/> : passed ? <Minus size={15} aria-label={t.skipped}/> : i + 1}</span>
          <div><strong>{event.venue}</strong>
            <PlanPost event={event} className={ui.post}/>
            {!done && !passed && !upcoming && (conflict || late) && <span className={ui.warning}>
              <CircleAlert size={15} aria-hidden/>{conflict ? route.conflict : t.late}{eta && " · ≈ " + eta}
            </span>}
          </div>
          {upcoming ? <span>{t.next}</span> : <button type="button" disabled={busy} aria-label={label + " · " + event.venue}
            onClick={() => void mark(id, done || passed ? "undo" : "visit")}>
            {done || passed ? <RotateCcw size={16} aria-hidden/> : <MapPin size={15} aria-hidden/>}
            {label}
          </button>}
        </li>;
      })}
    </ol>
    </details>
    {next && finish}
    {sheet === "share" && current && canShare && !mine && <PublishLocation event={current} outing={outing} close={close}/>}
    {sheet === "finish" && <PlanSheet title={t.finish} close={close}>
      <p className={styles.note}>{mine ? t.finishHint : t.privateEnd}</p>
      {outing.error && <p role="alert" className={styles.note}>{outing.error}</p>}
      <div className={styles.commands}>
        <button className={styles.primary} type="button" disabled={busy}
          onClick={async () => { if (await outing.finish()) focus(); }}>{t.finish}</button>
        <button className={styles.secondary} type="button" disabled={busy} onClick={close}>{t.resume}</button>
      </div>
    </PlanSheet>}
  </div>;
}
