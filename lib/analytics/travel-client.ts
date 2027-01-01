import { allowsAnalytics } from "@/lib/analytics/consent";
import type { TravelMeasurement } from "./travel-metrics";

export function sendTravelMeasurement(sample: TravelMeasurement) {
  try {
    if (document.hidden || !allowsAnalytics()) return;
    if (!window.matchMedia("(any-pointer: coarse)").matches) return;
    void fetch("/api/analytics", { method: "POST", keepalive: true, credentials: "omit", referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(sample) }).catch(() => {});
  } catch {   }
}
