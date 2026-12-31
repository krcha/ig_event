"use client";

import { useLocalizedRouter as useRouter, PublicText, LocalizedElement } from "@/components/i18n/public-text";
import { useEffect, useRef, useTransition } from "react";
import { Check, Clock3, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AgendaSortMode } from "@/lib/events/agenda-sort-options";
import { copyCalendarDiscoveryFilters } from "./calendar-discovery-query";

export type OpenNowFilterProps = {
  active: boolean;
  href: string;
  refreshAt: number | null;
  selectedSort?: AgendaSortMode;
  appearance?: "map" | "events" | "discover";
  disabled?: boolean;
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

export function OpenNowFilter({ active, href, appearance = "events", disabled, selectedSort, refreshAt }: OpenNowFilterProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const button = useRef<HTMLButtonElement>(null);
  const refreshed = useRef<number | null>(null);

  useEffect(() => {
    if (refreshAt === null) return;
    // A hidden tab may miss an event cutoff or the change of outing date.
    const update = () => {
      if (document.hidden || Date.now() < refreshAt || refreshed.current === refreshAt) return;
      // Discover renders separate mobile and desktop controls. Only the visible one refreshes.
      if (!button.current?.getClientRects().length) return;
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

  const onMap = appearance === "map";
  return (
    <LocalizedElement as="button"
      ref={button}
      disabled={disabled}
      aria-busy={pending}
      aria-pressed={active}
      className={cn(
        "inline-flex items-center rounded-full transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4",
        appearance === "discover"
          ? cn("h-8 flex-none gap-1.5 border px-3 text-xs font-semibold focus-visible:outline-primary md:h-11 md:rounded-xl",
            active ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card text-foreground")
          : onMap
          ? cn("min-h-8 gap-1.5 px-2.5 py-1 text-[11px] font-medium leading-tight shadow-lg", active
            ? "bg-primary text-primary-foreground ring-2 ring-inset ring-primary-foreground/20 focus-visible:outline-primary"
            : "bg-primary text-primary-foreground ring-1 ring-inset ring-primary-foreground/10 focus-visible:outline-primary")
          : "border border-input bg-card text-foreground focus-visible:outline-primary",
        pending && "cursor-wait",
      )}
      data-calendar-open-now="true"
      data-calendar-open-now-active={active ? "true" : "false"}
      onClick={() => {
        const targetHref = appearance === "events" ? calendarHoursHref(href, selectedSort) : href;
        startTransition(() => router.replace(targetHref, { scroll: false }));
      }}
      type="button"
    >
      <span aria-hidden="true" className="inline-flex size-3.5 flex-none items-center justify-center">
        {pending ? <Loader2 className="size-full animate-spin motion-reduce:animate-none" />
          : active ? <Check className="size-full" /> : <Clock3 className="size-full" />}
      </span>
      <span className="text-left leading-tight">
        <PublicText text="Otvoreno sada" />
      </span>
    </LocalizedElement>
  );
}
