import { isPlausibleConvexPublicId } from "../convex/public-id";
import { PlanRequestError, requestPlan, tokenPattern, type SharedDay } from "./day-plan";
import { MAX_PLAN_EVENTS, validPlanDate, validPlanIds } from "./shared-plan-store";

const MAX_WRITES = 3;

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Plan edit cancelled", "AbortError");
}

function checkedDay(day: SharedDay, expected?: SharedDay): SharedDay {
  if (day.canEdit !== true || (expected && (day.date !== expected.date || day.viewToken !== expected.viewToken))) {
    throw new PlanRequestError(403);
  }
  if (!validPlanDate(day.date) || typeof day.viewToken !== "string" || !tokenPattern.test(day.viewToken) ||
      !Number.isSafeInteger(day.version) || day.version < 1 || !Array.isArray(day.ids) ||
      (day.ids.length !== 0 && !validPlanIds(day.ids))) {
    throw new PlanRequestError(expected ? 502 : 400);
  }
  // Only create returns an edit credential. Never propagate it into plan state.
  const { votes, order, mode, firstId, checkins } = day;
  return { ...(votes && { votes }), ...(order && { order }), ...(mode && { mode }), ...(firstId && { firstId }),
    ...(checkins && { checkins }),
    date: day.date, viewToken: day.viewToken, ids: [...day.ids], version: day.version, canEdit: true };
}

export async function editLivePlan(
  token: string, base: SharedDay, id: string, saved: boolean, signal?: AbortSignal, voter?: string,
): Promise<SharedDay> {
  checkAbort(signal);
  if (typeof token !== "string" || !tokenPattern.test(token) || typeof id !== "string" ||
      !isPlausibleConvexPublicId(id) || typeof saved !== "boolean") throw new PlanRequestError(400);
  if (token === base.viewToken || (base.editToken !== undefined && token !== base.editToken)) {
    throw new PlanRequestError(403);
  }
  let current = checkedDay(base);
  const action = saved ? "add" : "remove";
  for (let attempt = 1; ; attempt++) {
    if (current.ids.includes(id) === saved) return current;
    if (saved && current.ids.length >= MAX_PLAN_EVENTS) throw new PlanRequestError(429);

    let response: SharedDay;
    try {
      response = await requestPlan({ action, token, id, voter, version: current.version }, signal);
    } catch (reason) {
      checkAbort(signal);
      const status = reason instanceof PlanRequestError ? reason.status : 503;
      if (status !== 409 && status !== 408 && status < 500) throw new PlanRequestError(status);
      // A lost acknowledgement can hide a committed edit. Only an explicit
      // version conflict proves that this write did not commit and can be retried.
      let latest: SharedDay;
      try {
        latest = await requestPlan({ action: "read", token, voter }, signal);
      } catch (readError) {
        checkAbort(signal);
        throw new PlanRequestError(readError instanceof PlanRequestError ? readError.status : 503);
      }
      checkAbort(signal);
      const fresh = checkedDay(latest, current);
      if (fresh.version <= current.version) throw new PlanRequestError(status);
      if (fresh.ids.includes(id) === saved) return fresh;
      if (status !== 409 || attempt >= MAX_WRITES) throw new PlanRequestError(status);
      current = fresh;
      continue;
    }

    checkAbort(signal);
    const result = checkedDay(response, current);
    if (result.version !== current.version + 1 || result.ids.includes(id) !== saved ||
        result.ids.length !== current.ids.length + (saved ? 1 : -1) ||
        current.ids.some(other => other !== id && !result.ids.includes(other))) {
      throw new PlanRequestError(502);
    }
    return result;
  }
}
