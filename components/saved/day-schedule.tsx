"use client";

import { CalendarDays, ChevronDown, LockKeyhole, Plus, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocale } from "@/i18n/client";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { formatEventCount, formatPublicDate } from "@/lib/i18n/display";
import { loadSelection, projectDay, type SharedDay } from "@/lib/user-library/day-plan";
import type { LiveDay } from "@/lib/user-library/live-plans";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { planCopy } from "@/lib/user-library/plan-copy";
import { itineraryCopy } from "@/lib/user-library/itinerary-copy";
import { PlanActions } from "./plan-share";
import { DayItinerary } from "./day-itinerary";
import styles from "./plans.module.css";

export function dayCalendar(date: string) {
  return "/?day=" + date + "&month=" + date.slice(0, 7) + "&open=all";
}

type Props = {
  date: string;
  personal?: PlanEvent[];
  active?: LiveDay;
  readOnly?: { url: string; ids: string[]; shared?: SharedDay };
  invitation?: boolean;
  picker?: { days: {date: string; label: string}[]; select: (date: string) => void };
  onLeave?: () => void;
};

export function DaySchedule({ date, personal = [], active, readOnly, invitation, onLeave, picker }: Props) {
  const locale = useLocale();
  const t = planCopy(locale);
  const { plans, planStorageKey } = useUserLibrary();
  const [data, setData] = useState<{ key: string; rows: PlanEvent[] }>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ids = active?.plan?.ids ?? readOnly?.ids;
  const key = ids?.join(".");
  useEffect(() => {
    if (key === undefined) return;
    const controller = new AbortController();
    setError(false);
    let running = false;
    async function refresh() {
      if (document.hidden || key === undefined || running) return;
      running = true;
      try {
        const rows = await loadSelection(date, key ? key.split(".") : [], controller.signal);
        if (!controller.signal.aborted) { setData({ key, rows }); setError(false); }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally { running = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 120000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
    };
  }, [key, date, attempt]);

  const count = ids?.length ?? personal.length;
  // Votes and check-ins carry new array identities but keep the same event IDs.
  const rows = useMemo(() => key === undefined ? personal
    : projectDay(data?.rows ?? [], date, key ? key.split(".") : []), [data, date, key, personal]);
  const loading = Boolean(active || readOnly) && (!data || data.key !== key);
  const missing = !loading && ids?.find(id => !rows.some(row => row._id === id));
  const label = formatPublicDate(locale, date, { weekday: "long", day: "numeric", month: "short" });
  const failed = error || active?.failed;
  return <div>
    <div className={styles.dayHead}>
      <div className={styles.daySummary}>
        <div className={styles.date} data-switchable={Boolean(picker)}>
          <CalendarDays size={17} aria-hidden/>
          <h2>{label}</h2>
          {picker && <>
            <ChevronDown size={17} aria-hidden/>
            <select aria-label={t.selectDay} value={date} onChange={e => picker.select(e.target.value)}>
              {picker.days.map(item => <option key={item.date} value={item.date}>{item.label}</option>)}
            </select>
          </>}
        </div>
        <p aria-live="polite">
          {!active && <span>{formatEventCount(locale, count)}</span>}
          {active ? <span className={styles.team}><Users size={14}/>{t.team}</span> :
            <span className={readOnly ? undefined : "sr-only"}><LockKeyhole size={13}/>{readOnly ? t.sharedRead : t.personal}</span>}
        </p>
      </div>
      <div className={styles.actions}>
        {!readOnly && <Link className={styles.calendar} href={dayCalendar(date)} prefetch={false}
          title={t.seeDay} aria-label={t.add + " · " + label}><Plus size={18} aria-hidden/>{itineraryCopy(locale).add}</Link>}
        <PlanActions date={date} events={rows} active={active} readOnlyUrl={readOnly?.url} onLeave={onLeave}/>
      </div>
    </div>
    {invitation && active && <p className={styles.note}>{t.liveSaves}</p>}
    {failed && <p className={styles.note} role="alert">{t.failed}{" "}
      <button type="button" onClick={() => { if (active) void plans.refresh(active); setAttempt(n => n + 1); }}>{t.retry}</button>
    </p>}
    {missing && <p className={styles.note}>{t.missing}{" "}
      {active && <button type="button" onClick={() => void plans.route(missing, false, date)}>{t.remove}</button>}
    </p>}
    {loading && !failed && !rows.length && <p className={styles.note} role="status">{t.loading}</p>}
    {rows.length > 0 && <DayItinerary key={planStorageKey + ":" + (active?.token ?? date)} date={date} rows={rows}
      active={active} shared={active?.plan ?? readOnly?.shared} readOnly={Boolean(readOnly)} incomplete={Boolean(loading || missing || failed)} />}
    {!rows.length && !loading && !missing && !failed && <p className={styles.note}>
      {readOnly ? t.emptySearch : <Link className={styles.emptyPlan} href={dayCalendar(date)}>{t.emptyPlan}</Link>}
    </p>}
  </div>;
}
