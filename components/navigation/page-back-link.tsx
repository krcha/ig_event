"use client";

import { ArrowLeft } from "lucide-react";
import { LocalizedLink, PublicText } from "@/components/i18n/public-text";
import { canGoBackInApp } from "@/lib/navigation/page-back";

export function PageBackLink({ fallbackHref, className }: { fallbackHref: string; className?: string }) {
  return (
    <LocalizedLink
      className={className ?? "button-secondary w-fit min-h-11 gap-2 px-4 py-0"}
      data-page-back="true"
      href={fallbackHref}
      prefetch={false}
      replace
      onNavigate={event => {
        if (!canGoBackInApp()) return;
        event.preventDefault();
        window.history.back();
      }}
    >
      <ArrowLeft aria-hidden="true" className="h-4 w-4" />
      <PublicText text="Back" />
    </LocalizedLink>
  );
}
