import { isPlausibleConvexPublicId } from "../convex/public-id";
import { formatUtcDateKey, parseDateKeyToUtcNoon } from "../events/nightlife-date";

export const MAX_PLAN_EVENTS = 100;
export const MAX_PLAN_VOTERS = 100;
const credential = /^[A-Za-z0-9_-]{43}$/;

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

export type PlanRequest =
  | { action: "create"; date: string; ids: string[]; voter?: string; mode?: "manual"; firstId?: string }
  | { action: "read"; token: string; voter?: string }
  | { action: "add" | "remove"; token: string; version: number; id: string; voter?: string }
  | { action: "vote"; token: string; version: number; id: string; value: -1 | 0 | 1; voter: string }
  | { action: "order"; token: string; version: number; mode: "walk" | "votes" | "manual"; ids: string[]; voter: string; firstId?: string };

export function parsePlanRequest(input: unknown): PlanRequest | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { action, token, version, id, date, ids, voter, value, mode, firstId } = input as Record<string, unknown>;
  if (voter !== undefined && (typeof voter !== "string" || !credential.test(voter))) return null;
  if (firstId !== undefined && (typeof firstId !== "string" || !isPlausibleConvexPublicId(firstId) ||
      !voter || mode === "manual" || (action !== "create" && action !== "order"))) return null;
  if (action === "create") {
    if (mode !== undefined && mode !== "manual") return null;
    return validPlanDate(date) && validPlanIds(ids) && (!firstId || ids.includes(firstId))
      ? { action, date, ids, voter, mode, firstId } : null;
  }
  if (typeof token !== "string" || !credential.test(token)) return null;
  if (action === "read") return { action, token, voter };
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return null;
  if (action === "order") {
    if (!voter || (mode !== "walk" && mode !== "votes" && mode !== "manual") || !Array.isArray(ids) ||
        (ids.length && (mode !== "manual" || !validPlanIds(ids)))) return null;
    return { action, token, version, mode, ids, voter, firstId };
  }
  if (typeof id !== "string" || !isPlausibleConvexPublicId(id)) return null;
  if (action === "vote" && voter && (value === 1 || value === -1 || value === 0)) {
    return { action, token, version, id, value, voter };
  }
  return action === "add" || action === "remove" ? { action, token, version, id, voter } : null;
}
