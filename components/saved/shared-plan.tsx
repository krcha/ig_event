"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Users } from "lucide-react";
import { useLocale } from "@/i18n/client";
import { localizeHref } from "@/i18n/config";
import { LocalizedLink } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { parseDayLink, type DayLink, PlanRequestError, type SharedDay } from "@/lib/user-library/day-plan";
import { planCopy } from "@/lib/user-library/plan-copy";
import { DaySchedule } from "./day-schedule";
import styles from "./plans.module.css";

function PlanContent({ link }: { link: DayLink }) {
  const locale = useLocale();
  const t = planCopy(locale);
  const { plans, live } = useUserLibrary();
  const token = "token" in link ? link.token : undefined;
  const active = live.days.find(item => item.token === token);
  const [group, setGroup] = useState<SharedDay>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const tried = useRef(false);

  // Old snapshot and view-only links stay read-only. Only a verified invitation
  // can route subsequent bookmark presses into a shared day.
  useEffect(() => {
    if (!token || !live.ready) return;
    // Leaving in a different tab must not silently reactivate this invitation.
    if (active?.plan) { tried.current = true; return; }
    const controller = new AbortController();
    let timer: number | undefined;
    async function load() {
      if (!token || document.hidden || controller.signal.aborted) return;
      try {
        const result = await plans.invitation(token, controller.signal);
        if (controller.signal.aborted) return;
        setGroup(result);
        setError("");
        if (result.canEdit) {
          if (!tried.current && !plans.find(result.date) && !plans.join(token, result)) setError(t.storageFailed);
          tried.current = true;
        }
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (reason instanceof PlanRequestError && reason.status === 404) {
          setGroup(undefined);
          setError(t.unavailable);
          return;
        }
        setError(t.failed);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(load, 15000);
    }
    const resume = () => {
      if (!document.hidden) { window.clearTimeout(timer); void load(); }
    };
    void load();
    document.addEventListener("visibilitychange", resume);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [token, live.ready, active?.plan, plans, retry, t]);

  const day = "date" in link ? link : active?.plan ?? group;
  if (token && group?.canEdit && !active && error !== t.unavailable) {
    const other = plans.find(group.date);
    return <>
      <h1>{t.shared}</h1>
      <p className={styles.note}>{error || (other ? t.switchHint : t.liveHint)}</p>
      <button type="button" className={styles.primary} onClick={() => {
        if (!plans.join(token, group, true)) setError(t.storageFailed);
        else setError("");
      }}><Users size={18}/>{other ? t.switchPlan : t.join}</button>
    </>;
  }

  if (!day) return <p className={styles.note} role="status">{error || t.loading}{" "}
    {error && (error === t.unavailable ? <LocalizedLink href="/">{t.browse}</LocalizedLink> :
      <button type="button" onClick={() => setRetry(n => n + 1)}>{t.retry}</button>)}
  </p>;

  return <>
    <header className={styles.top}><h1>{t.shared}</h1></header>
    {error && <p role="status" className={styles.note}>{error}</p>}
    <DaySchedule date={day.date} active={active} invitation
      readOnly={active ? undefined : { ids: day.ids, url: window.location.href, shared: token ? group : undefined }}
      onLeave={() => window.location.replace(localizeHref("/saved?date=" + day.date, locale))}/>
  </>;
}

export function SharedPlan() {
  const t = planCopy(useLocale());
  const [hash, setHash] = useState<string>();
  const { planStorageKey } = useUserLibrary();
  useEffect(() => {
    const read = () => setHash(window.location.hash);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const link = useMemo(() => hash ? parseDayLink(hash) : null, [hash]);
  return <section className={styles.library}>
    {link ? <PlanContent link={link} key={hash + String(planStorageKey)}/> : hash === undefined ? <p role="status">{t.loading}</p>
      : <><h1>{t.unavailable}</h1><LocalizedLink href="/">{t.browse}</LocalizedLink></>}
  </section>;
}
