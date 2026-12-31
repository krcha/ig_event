"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// One timer serves both layouts, including when the page was backgrounded at midnight.
export function DiscoverRefresh({ today, selectedDate, midnight, refreshAt }: {
  today: string; selectedDate: string; midnight: number; refreshAt: number | null;
}) {
  const router = useRouter();
  useEffect(() => {
    const due = Math.min(midnight, refreshAt ?? Infinity);
    let requested = false;
    const update = () => {
      const now = Date.now();
      if (document.hidden || requested || now < due) return;
      requested = true;
      if (now >= midnight && selectedDate === today) {
        const url = new URL(window.location.href);
        for (const key of ["date", "page", "open"]) url.searchParams.delete(key);
        if (url.search !== window.location.search) {
          router.replace(url.pathname + url.search, { scroll: false });
          return;
        }
      }
      router.refresh();
    };
    const timer = window.setTimeout(update, Math.max(0, due - Date.now()) + 100);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pageshow", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pageshow", update);
    };
  }, [midnight, refreshAt, router, selectedDate, today]);
  return null;
}
