"use client";

import { Bookmark, Check, Users } from "lucide-react";
import { LocalizedLink as Link, PublicText } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { useLocale } from "@/i18n/client";
import { planCopy } from "@/lib/user-library/plan-copy";

export function LiveDayIndicator({ date, compact = false }: { date: string; compact?: boolean }) {
  const { live, savedEvents, savedEventIds, outingDate } = useUserLibrary();
  const locale = useLocale();
  const shared = live?.days.find(item => item.date === date);
  const count = shared ? shared.plan?.ids.length : savedEvents?.filter(event =>
    event.date === date && date >= outingDate && (!event.status || event.status === "approved") && savedEventIds.has(event._id)).length;
  if (!shared && !count) return null;

  const t = planCopy(locale);
  const added = shared && compact && live.notice?.type === "added" && live.notice.day.date === date;
  const Icon = added ? Check : shared ? Users : Bookmark;

  return (
    <Link
      className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-1 text-xs font-semibold whitespace-nowrap text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-primary max-[360px]:px-0 max-[360px]:text-[11px]"
      href={`/saved?date=${date}`}
      prefetch={false}
      aria-live={compact ? "polite" : undefined}
      aria-label={shared && compact ? (added ? t.added + " · " : "") + t.together : undefined}
      data-day-confirmed={added || undefined}
    >
      <Icon aria-hidden="true" size={15} />
      {shared ? compact ? (added ? t.added : t.team) : t.together : <PublicText text="Planner"/>}
      {count && !added ? <span className="tabular-nums">{count}</span> : null}
    </Link>
  );
}
