"use client";
import { LocalizedElement, PublicText, PublicWeekday } from "@/components/i18n/public-text";
import { useLocale } from "@/i18n/client";
import { formatPublicDate } from "@/lib/i18n/display";


import { useEffect, useId, useRef } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useCalendarMonthOverview } from "./calendar-overview";
import styles from "./mobile-week-calendar.module.css";

type Props = {
  month: string;
  selectedDayKey: string;
  todayKey: string;
  counts: Array<{ dayKey: string; eventCount: number }>;
  onMonthChange: (month: string) => void;
  onSelect: (day: string) => void;
  onClose: () => void;
};

/** This module and its month grid are loaded only when the picker is opened. */
export default function MobileCalendarDialog({ month, selectedDayKey, todayKey, counts, onMonthChange, onSelect, onClose }: Props) {
  const locale = useLocale();
  const { days, failed } = useCalendarMonthOverview(month, todayKey);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog?.showModal();
    return () => { dialog?.close(); document.body.style.overflow = previous; };
  }, []);
  const [year, monthNumber] = month.split("-").map(Number);
  const monthDate = new Date(Date.UTC(year, monthNumber - 1, 1, 12));
  const monthLabel = formatPublicDate(locale, monthDate, { month: "long", year: "numeric", timeZone: "UTC" });
  const monthLength = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const leadingEmptyDays = (monthDate.getUTCDay() + 6) % 7;
  const countByDate = new Map(counts.map(day => [day.dayKey, day.eventCount]));
  function moveMonth(offset: number) {
    const date = new Date(Date.UTC(year, monthNumber - 1 + offset, 1, 12));
    onMonthChange(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  function closeDialog() { dialogRef.current?.close(); onClose(); }
  return <dialog aria-labelledby={titleId} className={styles.dialog} ref={dialogRef}
    onCancel={event => { event.preventDefault(); closeDialog(); }}
    onClick={event => { if (event.target === event.currentTarget) closeDialog(); }}>
    <div className={styles.dialogHeader}>
      <h2 className={styles.dialogTitle} id={titleId}>{monthLabel}</h2>
      <div className="flex items-center gap-1">
        <LocalizedElement as="button" aria-label="Prethodni mesec" className={styles.iconButton} disabled={month <= todayKey.slice(0, 7)} onClick={() => moveMonth(-1)} type="button"><ChevronLeft className="h-4 w-4" /></LocalizedElement>
        <LocalizedElement as="button" aria-label="Sledeći mesec" className={styles.iconButton} onClick={() => moveMonth(1)} type="button"><ChevronRight className="h-4 w-4" /></LocalizedElement>
        <LocalizedElement as="button" aria-label="Zatvori kalendar" className={styles.iconButton} onClick={closeDialog} type="button"><X className="h-4 w-4" /></LocalizedElement>
      </div>
    </div>
    <div className={styles.monthGrid} aria-busy={!days && !failed ? true : undefined}>
      {[1, 2, 3, 4, 5, 6, 0].map(day => <span className={styles.weekday} key={day}><PublicWeekday day={day} /></span>)}
      {Array.from({ length: leadingEmptyDays }, (_, index) => <span aria-hidden="true" key={`empty-${index}`} />)}
      {Array.from({ length: monthLength }, (_, index) => {
        const dayKey = `${month}-${String(index + 1).padStart(2, "0")}`;
        const count = days ? days.get(dayKey)?.eventCount ?? 0 : countByDate.get(dayKey);
        return <LocalizedElement as="button" aria-current={dayKey === selectedDayKey ? "date" : undefined} aria-label={dayKey} className={styles.monthDay} disabled={dayKey < todayKey} key={dayKey} onClick={() => { dialogRef.current?.close(); onSelect(dayKey); }} type="button"><span>{index + 1}</span>{count !== undefined ? <small>{count}</small> : null}</LocalizedElement>;
      })}
    </div>
    {failed ? <p className="text-xs text-muted-foreground" role="status"><PublicText text={"Calendar counts are temporarily unavailable. Events are still available."} /></p> : null}
  </dialog>;
}
