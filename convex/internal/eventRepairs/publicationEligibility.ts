import type { Doc } from "../../_generated/dataModel";
import { getBelgradeDayKey } from "../../../lib/pipeline/belgrade-day-key";
import { getEventTimeSortMinutes, isTbdEventTime } from "../../../lib/events/event-time";
import { isCrossPostCampaignLineageEvent } from "../../../lib/events/cross-post-campaign-aggregate-attestation";

const allowed = new Set(["venue_unresolved", "occurrence_incomplete", "canonical_source_grounding_missing"]);

export function canRecheck(event: Doc<"events">, now = Date.now()) {
  if (event.status !== "approved" || event.publicationState !== "pending_verification" ||
    !allowed.has(event.publicationReason ?? "") || event.sourceConflictFields?.length ||
    isCrossPostCampaignLineageEvent(event) || !/^\d{4}-\d{2}-\d{2}$/.test(event.date)) return false;
  const date = new Date(event.date + "T12:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== event.date) return false;
  const day = getBelgradeDayKey(now);
  if (event.date !== day) return event.date > day;
  const start = getEventTimeSortMinutes(event.time);
  // An announcement without a start time remains relevant for its local day.
  if (start === null) {
    return (!event.time?.trim() || isTbdEventTime(event.time)) &&
      (!event.timeStatus || event.timeStatus === "unknown");
  }
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Belgrade", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
  }).format(now);
  const [hour, minute] = local.split(":").map(Number);
  return start > hour * 60 + minute;
}
