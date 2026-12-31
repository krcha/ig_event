"use client";

import { ArrowUpRight, MapPinned } from "lucide-react";
import type { ReactNode } from "react";
import { useLocale } from "@/i18n/client";
import type { Coordinates } from "@/lib/travel/location";
import { itineraryCopy } from "@/lib/user-library/itinerary-copy";
import { googleWalkingLinks } from "@/lib/user-library/plan-directions";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import ui from "./itinerary.module.css";

const external = { target: "_blank", rel: "noopener noreferrer", referrerPolicy: "no-referrer" } as const;
type Parts = ReturnType<typeof googleWalkingLinks>["parts"];

export function MapsDirections({ events, origin, launch }: { events: PlanEvent[]; origin?: Coordinates; launch?: ReactNode }) {
  const t = itineraryCopy(useLocale());
  const { parts, missing } = googleWalkingLinks(events, origin);
  const browser = googleWalkingLinks(events, origin, 3).parts;
  if (!parts.length) return launch ?? null;

  function links(list: Parts) {
    return <ol className={ui.parts}>{list.map(({ href, from, to }, i) =>
      <li key={from}>
        <a href={href} {...external}>
          <span>{t.part} {i + 1}</span>
          <span>{t.stops} {from === to ? from : from + "–" + to}</span>
          <ArrowUpRight size={16} aria-hidden />
        </a>
      </li>)}</ol>;
  }

  return <div className={ui.directions}>
    {missing.length > 0 && <p>{t.omitted} · {missing.join(", ")}</p>}
    <div className={launch ? ui.launch : undefined}>
      {launch}
      <a {...external} className={ui.mapsLink} href={parts[0].href} data-google-walk="true" title={t.openMaps}>
        <MapPinned size={18} aria-hidden/>{launch ? "Google Maps" : t.openMaps}{parts.length > 1 && " · 1/" + parts.length}
        {!launch && <ArrowUpRight size={17} aria-hidden/>}
      </a>
    </div>
    {parts.length > 1 && <div className={ui.longTrip}>
      <p>{t.appLimit}</p>{links(parts)}
    </div>}
    {browser.length > 1 && <details className={ui.shortTrips}>
      <summary>{t.mapsParts} · {browser.length}</summary>
      <p>{t.browserLimit}</p>
      {links(browser)}
    </details>}
  </div>;
}
