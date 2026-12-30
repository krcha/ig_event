import { addDaysToDateKey, getPublicTodayKey } from "../events/public-date";
import { rememberPlan, tokenPattern, type DevicePlan } from "./day-plan";
import { validPlanDate } from "./shared-plan-store";

export const LIVE_DAYS_CHANGED = "ez-live-days";
const MAX_DAYS = 20;

export function liveDaysStorageKey(key: string) {
  return key + ":active:v1";
}

function currentPlan(value: unknown, cutoff: string): DevicePlan | null {
  if (!value || typeof value !== "object") return null;
  const { date, token } = value as Partial<DevicePlan>;
  if (!validPlanDate(date) || date <= cutoff || typeof token !== "string" || !tokenPattern.test(token)) return null;
  return { date, token };
}

// A failed storage read must never turn an update into a write over unknown days.
function readDays(key: string, cutoff: string): DevicePlan[] {
  const raw = localStorage.getItem(liveDaysStorageKey(key));
  if (!raw) return [];
  let rows: unknown;
  try { rows = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const days: DevicePlan[] = [];
  for (const row of rows) {
    const plan = currentPlan(row, cutoff);
    if (!plan || days.some(day => day.date === plan.date || day.token === plan.token)) continue;
    days.push(plan);
    if (days.length === MAX_DAYS) break;
  }
  return days;
}

export function activeDays(key: string): DevicePlan[] {
  try {
    return key.trim() ? readDays(key, addDaysToDateKey(getPublicTodayKey(), -7)) : [];
  } catch { return []; }
}

function updateDay(key: string, item: DevicePlan, activate: boolean): boolean {
  try {
    const cutoff = addDaysToDateKey(getPublicTodayKey(), -7);
    const plan = currentPlan(item, cutoff);
    if (!key.trim() || !plan) return false;
    const days = readDays(key, cutoff);
    const existing = days.find(day => day.date === plan.date);
    if (existing?.token === plan.token && activate) return true;
    if (!activate && existing?.token !== plan.token) return false;
    if (days.some(day => day.token === plan.token && day.date !== plan.date)) return false;

    const next = days.filter(day => day.date !== plan.date);
    if (activate) next.unshift(plan);
    localStorage.setItem(liveDaysStorageKey(key), JSON.stringify(next.slice(0, MAX_DAYS)));
    // A full link history must not undo an activation already saved on this device.
    if (activate) rememberPlan(key, plan);
    window.dispatchEvent(new Event(LIVE_DAYS_CHANGED));
    return true;
  } catch { return false; }
}

// The caller must first verify canEdit and the date with the server. View and
// edit credentials have the same shape, so saved links alone never opt in.
export function activateDay(key: string, item: DevicePlan): boolean {
  return updateDay(key, item, true);
}

export function leaveDay(key: string, item: DevicePlan): boolean {
  return updateDay(key, item, false);
}
