import { canonicalizeSourceUrlOrEmpty } from "../domain/source-url";
import { addDaysToDateKey, parseDateKeyToUtcNoon } from "./nightlife-date";

export const queueFilters = {
  holds: "On hold", changes: "Possible changes", times: "Start times", pairs: "Possible duplicates",
} as const;
export type ProgrammeFilter = keyof typeof queueFilters;
export function programmeReasonLabel(reason: string) {
  switch (reason) {
    case "venue_unresolved": return "Match the venue in the announcement to a place in the directory.";
    case "venue_ambiguous": return "Several places match. Check the address or room in the announcement.";
    case "venue_unavailable": return "The linked venue is hidden or unavailable. Check its profile.";
    case "occurrence_incomplete": return "Some listings in this post could not be verified. Compare the dates and acts with the programme.";
    case "reconciliation_ambiguous": return "Another listing may cover this event. Compare the dates, acts and rooms.";
    case "canonical_source_grounding_missing": return "The event could not be verified against the original post.";
    case "derived_state_refresh_deferred": return "Publication checks are queued. Refresh shortly.";
    case "verification": return "Check the date and venue against the original announcement.";
    default: return reason.replaceAll("_", " ");
  }
}
export function isProgrammeFilter(value: unknown): value is ProgrammeFilter {
  return typeof value === "string" && Object.hasOwn(queueFilters, value);
}

export type ProgrammeRow = {
  id: string;
  title: string;
  venue: string;
  day: string;
  source: string;
  handle: string;
  reason: string;
  detail: string;
  summary?: string;
};
export type ProgrammePage = { rows: ProgrammeRow[]; next: string | null };

type SourceGroup = { key: string; url: string; handle: string; listings: ProgrammeRow[] };
type ReviewDay = { day: string; priority: boolean; sources: Map<string, SourceGroup> };

export function programmeDays(rows: ProgrammeRow[], start: string) {
  const byDay = new Map<string, ReviewDay>();
  const nextWeek = addDaysToDateKey(start, 7);
  const unique = new Map(rows.map(row => [JSON.stringify([row.id, row.reason, row.detail]), row]));
  for (const row of unique.values()) {
    const day = row.day;
    const validDate = parseDateKeyToUtcNoon(day)?.toISOString().slice(0, 10) === day;
    const priority = validDate && day >= start && day < nextWeek;
    const item = byDay.get(day) ?? { day, priority, sources: new Map<string, SourceGroup>() };
    const url = canonicalizeSourceUrlOrEmpty("instagram", row.source);
    const key = url || row.id;
    const handle = row.handle.replace(/^@/u, "");
    const source = item.sources.get(key) ?? {
      key, url, handle: /^[a-z0-9._]{1,30}$/iu.test(handle) ? handle : "", listings: [],
    };
    source.listings.push(row);
    item.sources.set(key, source);
    byDay.set(day, item);
  }
  return [...byDay.values()].sort((a, b) => Number(b.priority) - Number(a.priority) || a.day.localeCompare(b.day));
}
