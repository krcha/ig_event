"use client";

import { Check, Users } from "lucide-react";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { useLocale } from "@/i18n/client";
import { planCopy } from "@/lib/user-library/plan-copy";

export function LiveDayIndicator({ date, compact = false }: { date: string; compact?: boolean }) {
  const { live } = useUserLibrary();
  const locale = useLocale();
  if (!live?.days.some(item => item.date === date)) return null;

  const t = planCopy(locale);
  const added = compact && live.notice?.type === "added" && live.notice.day.date === date;
  const Icon = added ? Check : Users;

  return (
    <Link
      className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-1 text-xs font-semibold whitespace-nowrap text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-primary max-[360px]:px-0 max-[360px]:text-[11px]"
      href={`/saved?date=${date}`}
      prefetch={false}
      aria-live={compact ? "polite" : undefined}
      aria-label={compact ? (added ? t.added + " · " : "") + t.together : undefined}
      data-day-confirmed={added || undefined}
    >
      <Icon aria-hidden="true" size={15} />
      {compact ? (added ? t.added : t.team) : t.together}
    </Link>
  );
}
