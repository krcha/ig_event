"use client";

import { useLocale } from "@/i18n/client";
import { googleDirectionsHref } from "@/lib/travel/google-directions";
import { travelText } from "@/lib/travel/copy";
import { GoogleMapsIcon } from "./google-maps-icon";

export function GoogleWalkButton({ latitude, longitude, venueName }: {
  latitude: number; longitude: number; venueName?: string;
}) {
  const locale = useLocale();
  const href = googleDirectionsHref({ latitude, longitude });
  if (!href) return null;
  const label = ["Google Maps", travelText(locale, "walk"), venueName].filter(Boolean).join(" · ");
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label}
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
      <span className="inline-grid size-8 place-items-center rounded-[7px] bg-white">
        <GoogleMapsIcon className="size-6" />
      </span>
    </a>
  );
}
