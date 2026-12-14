import { canonicalizeSourceUrlOrEmpty } from "../domain/source-url";
import { addDaysToDateKey, parseDateKeyToUtcNoon } from "./nightlife-date";

export const queueFilters = {
  holds: "On hold", changes: "Possible changes", times: "Start times", pairs: "Possible duplicates",
} as const;
export type ProgrammeFilter = keyof typeof queueFilters;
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
