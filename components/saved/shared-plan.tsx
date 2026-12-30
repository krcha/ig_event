"use client";

import { Bookmark, Check, Eye, Plus, Search, Users, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LocalizedLink } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { useLocale } from "@/i18n/client";
import { getDisplayEventTime } from "@/lib/events/event-time";
import { formatEventCount, formatPublicDate } from "@/lib/i18n/display";
import {
  devicePlans, loadPlanEvents, loadSelection, parseDayLink, PlanRequestError, projectDay, rememberPlan,
  requestPlan, type DayLink, type SharedDay,
} from "@/lib/user-library/day-plan";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { MAX_PLAN_EVENTS } from "@/lib/user-library/shared-plan-store";
import { ScheduleRow } from "./saved-library-panel";
import { PlanActions, PlanSheet } from "./plan-share";
import styles from "./plans.module.css";

function searchable(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("đ", "dj");
}

function EventPicker({ events, ids, busy, add, close, feedback }: {
  events: PlanEvent[]; ids: string[]; busy: boolean; add: (id: string) => void; close: () => void; feedback: string;
}) {
  const t = planCopy(useLocale());
  const { savedEventIds } = useUserLibrary();
  const [query, setQuery] = useState("");
  const rows = useMemo(() => {
    const term = searchable(query.trim());
    return events.filter(event => searchable([event.title, event.venue, event.venueLocation].join(" ")).includes(term))
      .sort((a, b) => Number(savedEventIds.has(b._id)) - Number(savedEventIds.has(a._id)));
  }, [events, query, savedEventIds]);
  return <PlanSheet title={t.add} close={close}>
    <label className={styles.search}><Search size={18} />
      <input type="search" aria-label={t.search} placeholder={t.search} value={query} onChange={e => setQuery(e.target.value)} />
    </label>
    <div className={styles.picker} aria-busy={busy}>
      {!rows.length && <p className={styles.note}>{t.emptySearch}</p>}
      {rows.map(event => {
        const added = ids.includes(event._id);
        return <button key={event._id} type="button" disabled={added || busy || ids.length >= MAX_PLAN_EVENTS}
          onClick={() => add(event._id)}>
          <span>
            <strong>{savedEventIds.has(event._id) && <Bookmark size={13} fill="currentColor" />} {event.title}</strong>
            <small>{[getDisplayEventTime(event.time), event.venue, event.venueLocation].filter(Boolean).join(" · ")}</small>
          </span>
          <span>{added ? <Check size={18} /> : <Plus size={18} />}{added ? t.added : t.addOne}</span>
        </button>;
      })}
    </div>
    <p role="status" className={styles.note}>{ids.length >= MAX_PLAN_EVENTS ? t.full : feedback}</p>
    <button type="button" className={styles.primary} onClick={close}>{t.done} · {ids.length}</button>
  </PlanSheet>;
}

function PlanContent({ link }: { link: DayLink }) {
  const locale = useLocale();
  const t = planCopy(locale);
  const { planStorageKey } = useUserLibrary();
  const token = "token" in link ? link.token : undefined;
  const [group, setGroup] = useState<SharedDay>();
  const [catalog, setCatalog] = useState<PlanEvent[]>();
  const [picker, setPicker] = useState<PlanEvent[]>();
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [undo, setUndo] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [remembered, setRemembered] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const version = useRef(0);
  const day = "date" in link ? link : group;
  const accept = useCallback((result: SharedDay) => {
    if (result.version <= version.current) return;
    version.current = result.version;
    setGroup(result);
  }, []);

  // Poll just a small list of public IDs, and only while someone is viewing it.
  // An older response cannot replace a newer local edit.
  useEffect(() => {
    let stopped = false;
    let running = false;
    let loadedAt = 0;
    const controller = new AbortController();
    async function sync() {
      if (document.hidden || running || stopped) return;
      running = true;
      try {
        const result = token ? await requestPlan({ action: "read", token }, controller.signal) : undefined;
        const date = result?.date ?? ("date" in link ? link.date : "");
        if (stopped) return;
        const changed = result && result.version > version.current;
        if (result) accept(result);
        if (changed || Date.now() - loadedAt > 120_000) {
          const ids = result?.ids ?? ("ids" in link ? link.ids : []);
          const rows = await loadSelection(date, ids, controller.signal);
          if (result && result.version < version.current) return;
          if (!stopped) { setCatalog(rows); loadedAt = Date.now(); }
        }
        if (!stopped) setError("");
      } catch (reason) {
        if (stopped) return;
        if (reason instanceof PlanRequestError && reason.status === 404) {
          setCatalog(undefined);
          setError(t.unavailable);
          stopped = true;
        } else setError(t.failed);
      } finally { running = false; }
    }
    void sync();
    const timer = window.setInterval(sync, token ? 15_000 : 150_000);
    document.addEventListener("visibilitychange", sync);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [link, token, accept, attempt, t.failed, t.unavailable]);

  useEffect(() => {
    setRemembered(!!token && !!planStorageKey && devicePlans(planStorageKey).some(item => item.token === token));
  }, [planStorageKey, token]);

  async function openPicker(date: string) {
    setFeedback("");
    setLoading(true);
    try {
      const options = await loadPlanEvents(date, new AbortController().signal);
      setPicker(options);
      setEditing(true);
    } catch { setFeedback(t.failed); }
    finally { setLoading(false); }
  }

  async function change(action: "add" | "remove", id: string) {
    if (!token || !group?.canEdit || busy) return;
    setBusy(true);
    setFeedback("");
    setUndo(undefined);
    try {
      const result = await requestPlan({ action, token, version: group.version, id });
      accept(result);
      if (action === "add" && picker) {
        const added = picker.find(event => event._id === id);
        if (added) setCatalog(current => [...(current ?? []).filter(row => row._id !== id), added]);
      }
      if (action === "remove") setUndo(id);
      setFeedback(action === "add" ? t.added : t.removed);
    } catch (reason) {
      const status = reason instanceof PlanRequestError ? reason.status : 0;
      setFeedback(status === 409 ? t.stale : t.updateFailed);
      setAttempt(n => n + 1);
    } finally { setBusy(false); }
  }

  const warning = error && <p className={styles.note} role="alert">{error}{" "}
    {error !== t.unavailable && <button type="button" className="underline" onClick={() => setAttempt(n => n + 1)}>{t.retry}</button>}
  </p>;
  if (!day || !catalog) return warning || <p role="status">{t.loading}</p>;
  const rows = projectDay(catalog, day.date, day.ids);
  const canEdit = group?.canEdit && !!token;
  const missing = day.ids.filter(id => !rows.some(row => row._id === id));
  return <>
    <header className={styles.top}>
      <h1>{t.shared}</h1>
      <span className={styles.access}>{canEdit ? <Users size={17} /> : <Eye size={17}/>}{canEdit ? t.together : t.sharedRead}</span>
    </header>
    <div className={styles.dayHead}>
      <div>
        <h2>{formatPublicDate(locale, day.date, { weekday: "long", day: "numeric", month: "long" })}</h2>
        <p aria-live="polite">{formatEventCount(locale, rows.length)}</p>
      </div>
      {(group || rows.length > 0) && <PlanActions date={day.date} events={rows} publicPage
        group={group && { viewToken: group.viewToken, editToken: canEdit ? token : undefined }} />}
    </div>
    {warning}
    {missing.length > 0 && <p className={styles.note}>{t.missing}{" "}
      {canEdit && <button type="button" className="underline" disabled={busy} onClick={() => change("remove", missing[0])}>{t.remove}</button>}
    </p>}
    {canEdit && <button type="button" className={styles.add} disabled={loading} onClick={() => void openPicker(day.date)}>
      <Plus size={18}/>{loading ? t.loading : t.add}
    </button>}
    {editing && canEdit && picker && <EventPicker events={picker} ids={day.ids} busy={busy}
      feedback={feedback} add={id => void change("add", id)} close={() => setEditing(false)}/>}
    {!editing && feedback && <p className={styles.note} role="status">{feedback}{" "}
      {undo && !day.ids.includes(undo) && catalog.some(event => event._id === undo) &&
        <button type="button" disabled={busy} className="underline" onClick={() => change("add", undo)}>{t.undo}</button>}
    </p>}
    {rows.length ? <ol className={styles.timeline} aria-label={t.schedule}>
      {rows.map(event => <ScheduleRow event={event} key={event._id} action={canEdit ?
        <button className={styles.icon} type="button" aria-label={t.remove + " · " + event.title} disabled={busy}
          onClick={() => change("remove", event._id)}><X size={19}/></button> : undefined}/>)}
    </ol> : !missing.length && <p className={styles.note}>{canEdit ? t.emptyPlan : t.emptySearch}</p>}
    {token && planStorageKey && <button type="button" className={styles.secondary} disabled={remembered}
      onClick={() => {
        if (rememberPlan(planStorageKey, { token, date: day.date })) setRemembered(true);
        else setFeedback(t.updateFailed);
      }}>
      {remembered ? <Check size={17}/> : <Bookmark size={17}/>}{remembered ? t.savedOnDevice : t.saveToDevice}
    </button>}
    <LocalizedLink href={"/?day=" + day.date + "&month=" + day.date.slice(0, 7)} className={styles.browse}>{t.browse}</LocalizedLink>
  </>;
}

export function SharedPlan() {
  const t = planCopy(useLocale());
  const [hash, setHash] = useState<string>();
  useEffect(() => {
    const read = () => setHash(window.location.hash);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const link = useMemo(() => hash ? parseDayLink(hash) : null, [hash]);
  return <section className={styles.library}>
    {link ? <PlanContent link={link} key={hash}/> : hash === undefined ? <p role="status">{t.loading}</p>
      : <><h1>{t.unavailable}</h1><LocalizedLink href="/" className={styles.browse}>{t.browse}</LocalizedLink></>}
  </section>;
}
