import { CHECKIN_TTL_MS, checkinName, MAX_PLAN_VOTERS, type Checkin, type PlanRequest } from "./shared-plan-store";
import type { Locale } from "@/i18n/config";
import { localizeHref } from "@/i18n/config";
import { isPlausibleConvexPublicId } from "../convex/public-id";
import { addDaysToDateKey, getPublicTodayKey } from "../events/public-date";
import { getEventTimeSortMinutes } from "../events/event-time";
import { canonicalizeSourceUrlOrEmpty } from "../domain/source-url";
import { MAX_PUBLIC_SAVED_CHECK } from "./saved-changes";
import { onRoute } from "./route-ballots";
import type { PlanEvent } from "./plan-events";

export type RouteMode = "walk" | "votes" | "manual";
export type Ballot = -1 | 0 | 1;
export type Tally = { up: number; down: number; mine: Ballot };
export type SharedDay = {
  votes?: Record<string, Tally>;
  checkins?: Array<Checkin & { mine: boolean; at: number }>;
  order?: string[];
  firstId?: string;
  mode?: RouteMode;
  date: string;
  ids: string[];
  version: number;
  viewToken: string;
  canEdit: boolean;
  editToken?: string;
};
export type DayLink = { token: string } | { date: string; ids: string[] };
export type DevicePlan = { token: string; date: string };
export const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;

function isDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

// Fragments are never sent with the page request. A snapshot has only public
// identifiers, and a live plan has exactly one read or edit credential.
export function dayHref(locale: Locale, link: DayLink) {
  const fragment = "token" in link ? link.token : [link.date, ...link.ids].join(".");
  return localizeHref("/plan#" + fragment, locale);
}

export function parseDayLink(hash: string): DayLink | null {
  if (!hash.startsWith("#") || hash.length > 16511) return null;
  const fragment = hash.slice(1);
  if (tokenPattern.test(fragment)) return { token: fragment };
  const [date, ...ids] = fragment.split(".");
  if (!isDate(date) || !ids.length || ids.length > 500 || !ids.every(isPlausibleConvexPublicId)) return null;
  return { date, ids: [...new Set(ids)] };
}

export function orderByTime(left: PlanEvent, right: PlanEvent) {
  const time = (event: PlanEvent) => event.timeStatus === "unknown" ? Infinity : getEventTimeSortMinutes(event.time) ?? Infinity;
  return left.date.localeCompare(right.date) || time(left) - time(right) ||
    left.title.localeCompare(right.title, "sr-Latn", { sensitivity: "base" }) || left._id.localeCompare(right._id);
}

export function projectDay(events: PlanEvent[], date: string, ids: readonly string[]) {
  const selected = new Set(ids);
  return events.filter(event => event.date === date && selected.delete(event._id)).sort(orderByTime);
}

export function postLinks(events: readonly PlanEvent[]) {
  const links = new Map<string, string>();
  for (const event of events) {
    const url = canonicalizeSourceUrlOrEmpty("instagram", event.instagramPostUrl ?? "");
    const code = /^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\/([a-zA-Z0-9_-]+)\/?$/u.exec(url)?.[1];
    if (code && !links.has(code)) links.set(code, url);
  }
  return [...links.values()];
}

// Read only selected listings. The entire calendar is needed solely for the editor's picker.
export async function loadSelection(date: string, ids: readonly string[], signal: AbortSignal): Promise<PlanEvent[]> {
  const events: PlanEvent[] = [];
  let cursor = 0;
  async function batch() {
    while (cursor < ids.length) {
      const page = ids.slice(cursor, cursor + MAX_PUBLIC_SAVED_CHECK);
      cursor += page.length;
      const response = await fetch("/api/events/saved-check", {
        method: "POST", body: JSON.stringify(page), headers: { "Content-Type": "application/json" },
        cache: "no-store", credentials: "omit", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) throw new Error("Listings unavailable");
      const rows: (PlanEvent | null)[] = await response.json();
      if (!Array.isArray(rows) || rows.length !== page.length) throw new Error("Invalid listings");
      rows.forEach((event, i) => { if (event && event._id === page[i] && event.date === date) events.push(event); });
    }
  }
  await Promise.all([batch(), batch()]);
  return projectDay(events, date, ids);
}

export async function loadPlanEvents(date: string, signal: AbortSignal): Promise<PlanEvent[]> {
  const response = await fetch("/api/plan-events?date=" + encodeURIComponent(date), {
    cache: "no-store", credentials: "omit", signal: AbortSignal.any([signal, AbortSignal.timeout(50_000)]),
  });
  if (!response.ok) throw new Error("Plan listings unavailable");
  const body = await response.json();
  if (!Array.isArray(body?.events)) throw new Error("Invalid plan listings");
  return body.events.filter((event: PlanEvent) => event.date === date).sort(orderByTime);
}

export class PlanRequestError extends Error {
  readonly status: number;
  constructor(status: number) { super("Plan request failed"); this.status = status; }
}

export async function requestPlan(body: PlanRequest, signal?: AbortSignal,
): Promise<SharedDay> {
  const deadline = AbortSignal.timeout(15_000);
  const response = await fetch("/api/shared-plans", {
    method: "POST", headers: { "Content-Type": "application/json" }, credentials: "omit", cache: "no-store",
    body: JSON.stringify(body), signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
  });
  if (!response.ok) throw new PlanRequestError(response.status);
  const result: SharedDay = await response.json();
  if (!isDate(result.date) || !Array.isArray(result.ids) || !result.ids.every(isPlausibleConvexPublicId) ||
    (result.firstId !== undefined && (!result.ids.includes(result.firstId) || result.mode === "manual")) ||
    !tokenPattern.test(result.viewToken) || (body.action === "create" && !tokenPattern.test(result.editToken ?? ""))) {
    throw new Error("Invalid response");
  }
  if (result.checkins !== undefined) {
    const rows = result.checkins;
    if (result.canEdit !== true || !body.voter || ("token" in body && body.token === result.viewToken) ||
        !Array.isArray(rows) || rows.length > MAX_PLAN_VOTERS ||
        rows.some(row => !row || !result.ids.includes(row.id) || !onRoute(result.votes?.[row.id]) ||
          !row.name || checkinName(row.name) !== row.name ||
          typeof row.mine !== "boolean" || !Number.isSafeInteger(row.at) || row.at <= 0 ||
          Object.keys(row).some(key => !["id", "name", "mine", "at"].includes(key))) ||
        rows.filter(row => row.mine).length > 1) throw new Error("Invalid response");
    result.checkins = rows.filter(row => row.at > Date.now() - CHECKIN_TTL_MS);
  }
  return result;
}

export function devicePlans(key: string): DevicePlan[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "[]");
    const cutoff = addDaysToDateKey(getPublicTodayKey(), -7);
    return Array.isArray(raw) ? raw.filter(p => p && typeof p.date === "string" && isDate(p.date) &&
      p.date > cutoff && typeof p.token === "string" && tokenPattern.test(p.token)).slice(0, 20)
      .map(({ date, token }) => ({ date, token })) : [];
  } catch { return []; }
}

export function rememberPlan(key: string, plan: DevicePlan) {
  try {
    const others = devicePlans(key).filter(item => item.token !== plan.token);
    localStorage.setItem(key, JSON.stringify([{ date: plan.date, token: plan.token }, ...others].slice(0, 20)));
    window.dispatchEvent(new Event("ez-device-plans"));
    return true;
  } catch { return false; }
}
