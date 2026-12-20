"use client";

import { useLocalizedRouter as useRouter, PublicText, LocalizedElement } from "@/components/i18n/public-text";
import { useEffect, useRef, useTransition } from "react";
import { Check, Clock3, Loader2, Moon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OutingMode } from "@/lib/events/outing-visibility";
import type { AgendaSortMode } from "@/lib/events/agenda-sort-options";
import { copyCalendarDiscoveryFilters } from "./calendar-discovery-query";

type OpenNowFilterProps = {
  active: boolean;
  href: string;
  initialNow: number;
  selectedSort?: AgendaSortMode;
  appearance?: "default" | "map" | "chip" | "events";
};

function calendarHoursHref(href: string, selectedSort?: AgendaSortMode) {
  const target = new URL(href, window.location.origin);
  const current = new URL(window.location.href);
  copyCalendarDiscoveryFilters(target.searchParams, current.searchParams);
  for (const key of ["q", "venue", "sort"]) {
    const value = key === "sort" && selectedSort ? selectedSort : current.searchParams.get(key);
    if (value && !(key === "sort" && value === "time")) target.searchParams.set(key, value);
    else target.searchParams.delete(key);
  }
  return `${target.pathname}${target.search}`;
}

export function OutingTimeFilter({ mode, href, selectedSort, refreshAt, appearance = "calendar" }: {
  mode: OutingMode; href?: string; selectedSort?: AgendaSortMode; refreshAt: number | null; appearance?: "calendar" | "map";
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const refreshed = useRef<number | null>(null);

  useEffect(() => {
    if (refreshAt === null) return;
    // A hidden tab may miss an event cutoff or the change of outing date.
    const update = () => {
      if (document.hidden || Date.now() < refreshAt || refreshed.current === refreshAt) return;
      refreshed.current = refreshAt;
      startTransition(() => router.refresh());
    };
    const timer = setTimeout(update, Math.max(0, refreshAt - Date.now()) + 50);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pageshow", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pageshow", update);
    };
  }, [refreshAt, router]);

  if (!href) return null;
  const onMap = appearance === "map";
  const active = mode === "today" || mode === "late";
  const label = "Više od 60 min do kraja";
  const Icon = pending ? Loader2 : mode === "late" ? Moon : Clock3;
  return (
    <LocalizedElement as="div" title="Događaj se skriva kada do kraja programa ili zatvaranja mesta ostane 60 minuta ili manje."
      data-calendar-time-filter={active} className={cn("flex items-center gap-2", onMap
      ? "pointer-events-auto max-w-full rounded-2xl border border-border bg-card/95 px-2.5 text-[11px] leading-tight text-foreground shadow-lg"
      : "mt-1 min-h-10 px-1 text-xs text-muted-foreground")}>
      <Icon aria-hidden="true" size={15} className={cn("shrink-0 text-primary", pending && "animate-spin motion-reduce:animate-none")} />
      {active ? <span>
        <PublicText text={label} />
        {mode === "late" ? <span className="block"><PublicText text="Mesta rade posle 01:01" /></span> : null}
      </span> : null}
      <button type="button" aria-busy={pending}
        className={cn("min-h-10 font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-primary", active && "ml-auto shrink-0")}
        onClick={() => startTransition(() => router.replace(onMap ? href : calendarHoursHref(href, selectedSort), { scroll: false }))}>
        <PublicText text={active ? "Prikaži sve" : label} />
      </button>
    </LocalizedElement>
  );
}

export function OpenNowFilter({ active, href, appearance = "default", selectedSort }: OpenNowFilterProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!active) {
      return;
    }
    let timeout: ReturnType<typeof setTimeout>;
    let stopped = false;

    const updateClock = (refreshResults: boolean) => {
      const currentNow = Date.now();
      if (refreshResults && document.visibilityState !== "hidden") {
        startTransition(() => router.refresh());
      }
      clearTimeout(timeout);
      if (!stopped) {
        timeout = setTimeout(() => updateClock(true), 60_000 - (currentNow % 60_000) + 25);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        updateClock(true);
      }
    };

    updateClock(false);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      stopped = true;
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [active, router]);

  return (
    <LocalizedElement as="button"
      aria-busy={pending}
      aria-label={appearance === "events" ? "Otvoreno sada" : "Open now"}
      aria-pressed={active}
      className={cn(
        "inline-flex flex-none items-center whitespace-nowrap rounded-full transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4",
        appearance === "events" ? "border border-input bg-card text-foreground focus-visible:outline-primary"
        : appearance === "chip"
          ? cn("h-9 min-h-9 gap-1.5 border px-2.5 text-xs font-semibold leading-none", active
            ? "border-[#10141F]/20 bg-[#D5F56B] text-[#10141F] focus-visible:outline-[#D5F56B]"
            : "border-input bg-card text-foreground hover:border-primary/35 focus-visible:outline-primary")
          : appearance === "map"
          ? cn("h-8 min-h-8 gap-1.5 px-2.5 text-[11px] font-medium leading-none shadow-lg", active
            ? "bg-[#D5F56B] text-[#10141F] ring-2 ring-inset ring-[#10141F]/20 focus-visible:outline-[#D5F56B]"
            : "bg-primary text-primary-foreground ring-1 ring-inset ring-primary-foreground/10 focus-visible:outline-primary")
          : cn("min-h-11 gap-2 px-3.5 text-xs font-semibold leading-none shadow-[0_4px_16px_-7px_rgba(139,134,251,0.8)]", active
            ? "bg-[#D5F56B] text-[#10141F] ring-2 ring-inset ring-[#10141F]/20 shadow-[0_4px_16px_-7px_rgba(125,211,168,0.7)] focus-visible:outline-[#D5F56B]"
            : "bg-primary text-primary-foreground ring-1 ring-inset ring-primary-foreground/15 focus-visible:outline-primary"),
        pending && "cursor-wait",
      )}
      data-calendar-open-now="true"
      data-calendar-open-now-active={active ? "true" : "false"}
      onClick={() => {
        const targetHref = appearance === "chip" || appearance === "events" ? calendarHoursHref(href, selectedSort) : href;
        startTransition(() => router.replace(targetHref, { scroll: false }));
      }}
      type="button"
    >
      <span aria-hidden="true" className={cn("inline-flex flex-none items-center justify-center", appearance === "default" ? "size-4" : "size-3")}>
        {pending ? (
          <Loader2 className="size-full animate-spin motion-reduce:animate-none" />
        ) : active ? (
          <Check className="size-full" />
        ) : appearance === "map" ? (
          <span className="size-1.5 rounded-full bg-current" />
        ) : (
          <Clock3 className="size-full" />
        )}
      </span>
      <span><PublicText text={appearance === "events" ? "Otvoreno sada" : "Open now"} /></span>
    </LocalizedElement>
  );
}
