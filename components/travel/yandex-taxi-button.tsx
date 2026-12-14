"use client";

import { yandexDestinationHref } from "@/lib/travel/location";

export function YandexTaxiButton({ latitude, longitude, venueName = "", className = "", onChoose }: {
  latitude: number; longitude: number; venueName?: string; className?: string; onChoose?: () => void;
}) {
  const href = yandexDestinationHref({ latitude, longitude });
  if (!href) return null;
  return <a onClick={onChoose} href={href} aria-label={`Yandex Taxi${venueName ? ` · ${venueName}` : ""}`} title={`Yandex Taxi${venueName ? ` · ${venueName}` : ""}`}
    className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${className}`}>
    <img src="/images/yandex-go.webp" alt="" width={32} height={32} className="h-8 w-8 rounded-[7px] object-contain transition-[filter] hover:brightness-110" />
  </a>;
}
