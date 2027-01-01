"use client";

import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { GoogleMapsIcon } from "@/components/travel/google-maps-icon";
import { useLocale } from "@/i18n/client";
import type { Coordinates } from "@/lib/travel/location";
import { itineraryCopy } from "@/lib/user-library/itinerary-copy";
import { googleWalkingLinks } from "@/lib/user-library/plan-directions";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import ui from "./itinerary.module.css";

export function MapsDirections({ events, origin, launch }: { events: PlanEvent[]; origin?: Coordinates; launch?: ReactNode }) {
  const t = itineraryCopy(useLocale());
  const { parts, missing } = googleWalkingLinks(events, origin);
  if (!parts.length) return launch ?? null;
  // A route beyond the Maps waypoint limit cannot fit in one URL. Label
  // the first destination explicitly and keep every stop navigable below.
  const long = parts.length > 1;
  const first = long ? events[parts[0].from - 1] : undefined;
  const link = first ? googleWalkingLinks([first], origin).parts[0] : parts[0];
  return <div className={ui.directions}>
    {missing.length > 0 && <p>{t.omitted} · {missing.join(", ")}</p>}
    <div className={launch ? ui.launch : undefined}>
      {launch}
      <a target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className={ui.mapsLink}
        href={link.href} data-google-walk="true" title={t.navigation}
        aria-label={t.navigation + " · Google Maps" + (first ? " · " + first.venue : "")}>
        <GoogleMapsIcon />{first ? t.first : launch ? "Google Maps" : t.openMaps}
        {!launch && <ArrowUpRight size={17} aria-hidden/>}
      </a>
    </div>
  </div>;
}
