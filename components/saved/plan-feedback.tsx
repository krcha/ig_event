"use client";

import { Users, X } from "lucide-react";
import { useEffect } from "react";
import { LocalizedLink } from "@/components/i18n/public-text";
import { useLocale } from "@/i18n/client";
import { formatPublicDate } from "@/lib/i18n/display";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { LiveNotice, LivePlans } from "@/lib/user-library/live-plans";
import styles from "./plans.module.css";

export function PlanFeedback({ notice, plans }: { notice: LiveNotice; plans: LivePlans }) {
  const locale = useLocale();
  const t = planCopy(locale);
  const failed = notice.type === "failed" || notice.type === "full";
  useEffect(() => {
    const timer = window.setTimeout(plans.dismiss, failed ? 8500 : 4800);
    return () => window.clearTimeout(timer);
  }, [notice, plans, failed]);
  const { day, eventId } = notice;
  return <div className={styles.feedback} role="status">
    <Users size={18} aria-hidden />
    <span>{failed ? (notice.type === "full" ? t.full : t.updateFailed) :
      (notice.type === "removed" ? t.removed : t.savedToPlan) + " · " +
      formatPublicDate(locale, day.date, { day: "numeric", month: "short" })}</span>
    {notice.type === "removed" ? <button type="button" onClick={() => {
      plans.dismiss();
      if (plans.find(day.date)?.token === day.token) void plans.route(eventId, true, day.date);
    }}>{t.undo}</button> : <LocalizedLink href={"/saved?date=" + day.date} onClick={plans.dismiss}>{t.returnPlan}</LocalizedLink>}
    <button type="button" aria-label={t.close} onClick={plans.dismiss}><X size={16}/></button>
  </div>;
}
