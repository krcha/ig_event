import { isPlausibleConvexPublicId } from "../convex/public-id";
import { formatUtcDateKey, parseDateKeyToUtcNoon } from "../events/nightlife-date";

export const MAX_PLAN_EVENTS = 100;

export function validPlanDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = parseDateKeyToUtcNoon(value);
  return parsed !== null && formatUtcDateKey(parsed) === value;
}

export function validPlanIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_PLAN_EVENTS &&
    value.every(id => typeof id === "string" && isPlausibleConvexPublicId(id)) &&
    new Set(value).size === value.length;
}

type PlanRequest =
  | { action: "create"; date: string; ids: string[] }
  | { action: "read"; token: string }
  | { action: "add" | "remove"; token: string; version: number; id: string };

export function parsePlanRequest(input: unknown): PlanRequest | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { action, token, version, id, date, ids } = input as Record<string, unknown>;
  if (action === "create") {
    return validPlanDate(date) && validPlanIds(ids) ? { action, date, ids } : null;
  }
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  if (action === "read") return { action, token };
  if ((action !== "add" && action !== "remove") || typeof id !== "string" ||
      !isPlausibleConvexPublicId(id) || typeof version !== "number" ||
      !Number.isSafeInteger(version) || version < 1) return null;
  return { action, token, version, id };
}
