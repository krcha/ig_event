"use client";

import { ArrowUpRight, ChevronDown, MapPinned } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useLocale } from "@/i18n/client";
import type { Coordinates } from "@/lib/travel/location";
import { itineraryCopy } from "@/lib/user-library/itinerary-copy";
import { googleWalkingLinks } from "@/lib/user-library/plan-directions";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { PlanSheet } from "./plan-share";
import ui from "./itinerary.module.css";
import view from "./walking-route.module.css";

const external = { target: "_blank", rel: "noopener noreferrer", referrerPolicy: "no-referrer" } as const;
type Parts = ReturnType<typeof googleWalkingLinks>["parts"];

export function MapsDirections({ events, origin, launch }: { events: PlanEvent[]; origin?: Coordinates; launch?: ReactNode }) {
  const t = itineraryCopy(useLocale());
  const [showParts, setShowParts] = useState(false);
  const { parts, missing } = googleWalkingLinks(events, origin);
  const browser = googleWalkingLinks(events, origin, 3).parts;
  const multiple = browser.length > 1;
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
      <div className={view.directions} data-split={multiple} data-mobile-only={parts.length === 1}>
        <a {...external} className={ui.mapsLink} href={parts[0].href} data-google-walk="true" title={t.openMaps}>
          <MapPinned size={18} aria-hidden/>{launch ? "Google Maps" : t.openMaps}{parts.length > 1 && " · 1/" + parts.length}
          {!launch && <ArrowUpRight size={17} aria-hidden/>}
        </a>
        {multiple && <button type="button" aria-label={t.mapsParts} title={t.mapsParts} aria-haspopup="dialog"
          onClick={() => setShowParts(true)}><ChevronDown size={18} aria-hidden/></button>}
      </div>
    </div>
    {showParts && multiple && <PlanSheet title={t.mapsParts} close={() => setShowParts(false)}>
      {parts.length > 1 && <><p>{t.appLimit}</p>{links(parts)}</>}
      <div className={parts.length > 1 ? ui.shortTrips : undefined}><p>{t.browserLimit}</p>{links(browser)}</div>
    </PlanSheet>}
  </div>;
}
