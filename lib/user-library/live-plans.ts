import { onRoute } from "./route-ballots";
import { deviceVoter, privateRoute } from "./route-preferences";
import { type DevicePlan, type SharedDay, type Ballot, type RouteMode, requestPlan, PlanRequestError } from "./day-plan";
import { activateDay, activeDays, leaveDay, LIVE_DAYS_CHANGED, liveDaysStorageKey } from "./live-plan-storage";
import { editLivePlan } from "./live-plan-edits";
import { CHECKIN_TTL_MS, checkinName, MAX_PLAN_EVENTS, type Checkin } from "./shared-plan-store";
import { getPublicTodayKey } from "../events/public-date";
import { failedSavedEventResult, type SetSavedEventResult } from "./saved-events-client";

export type LiveDay = DevicePlan & { plan?: SharedDay; failed?: boolean };
export type LiveNotice = { type: "added" | "removed" | "failed" | "full"; eventId: string; day: DevicePlan };
export type LiveState = { days: LiveDay[]; pending: ReadonlySet<string>; ready: boolean; notice?: LiveNotice };

const initial: LiveState = { days: [], pending: new Set(), ready: false };

// A single instance lives above navigation, scoped to this device and identity.
// An invitation never imports this browser's pre-existing private bookmarks.
export class LivePlans {
  private state = initial;
  private listeners = new Set<() => void>();
  private reads = new Map<string, Promise<SharedDay>>();
  private creates = new Map<string, Promise<LiveDay>>();
  private queues = new Map<string, Promise<unknown>>();
  private writes = new Map<string, { token: string; saved: boolean; task: Promise<SetSavedEventResult> }>();
  private controller = new AbortController();

  private readonly key?: string;
  private voter?: string;
  constructor(key?: string) { this.key = key; }

  subscribe = (callback: () => void) => {
    this.listeners.add(callback);
    return () => { this.listeners.delete(callback); };
  };
  snapshot = () => this.state;
  serverSnapshot = () => initial;

  private update(patch: Partial<LiveState>) {
    if (this.controller.signal.aborted) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(callback => callback());
  }

  find = (date: string) => this.state.days.find(d => d.date === date);
  private matches = (day: DevicePlan) => this.find(day.date)?.token === day.token;
  private reload = () => {
    if (!this.key) return;
    const cutoff = Date.now() - CHECKIN_TTL_MS;
    const days = activeDays(this.key).map(item => {
      const existing = this.find(item.date);
      if (!existing || existing.token !== item.token) return item;
      // Drop expired status even when a poll fails offline.
      const plan = existing.plan;
      if (!plan?.checkins?.some(row => row.at <= cutoff)) return existing;
      return { ...existing, plan: { ...plan, checkins: plan.checkins.filter(row => row.at > cutoff) } };
    });
    if (this.state.ready && days.length === this.state.days.length &&
      days.every((d, index) => d === this.state.days[index])) return;
    this.update({ days, ready: true, notice: undefined });
  };

  mount = () => {
    if (!this.key) return;
    const key = this.key;
    this.voter = deviceVoter(key);
    this.controller = new AbortController();
    this.reload();
    let tick = 0;
    const refresh = () => {
      if (document.hidden) return;
      this.reload();
      // Recently used days update promptly. Bound background work for older trips.
      const today = getPublicTodayKey();
      for (const [i, item] of this.state.days.entries()) {
        if (i < 3 || tick % 4 === 0 || !item.plan || item.plan.checkins?.length || item.date === today) void this.refresh(item);
      }
      tick++;
    };
    const changed = () => { this.reload(); refresh(); };
    const storage = (e: StorageEvent) => {
      if (e.key === null || e.key === liveDaysStorageKey(key)) changed();
    };
    window.addEventListener("storage", storage);
    window.addEventListener(LIVE_DAYS_CHANGED, this.reload);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => {
      this.controller.abort();
      this.reads.clear();
      window.clearInterval(timer);
      window.removeEventListener("storage", storage);
      window.removeEventListener(LIVE_DAYS_CHANGED, this.reload);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  };

  private accept(item: DevicePlan, result: SharedDay) {
    if (!result.canEdit || result.date !== item.date || result.viewToken === item.token) throw new PlanRequestError(403);
    const day = this.find(item.date);
    if (!day || day.token !== item.token) return;
    if (day.plan && day.plan.version > result.version) return;
    if (day.plan?.version === result.version) {
      // A server read may expire names just before cleanup advances the version.
      const delta = (result.checkins?.length ?? 0) - (day.plan.checkins?.length ?? 0);
      if (delta > 0 || (!day.failed && delta === 0)) return;
    }
    this.update({ days: this.state.days.map(d => d !== day ? d : { ...item, plan: result, failed: false }) });
  }

  invitation = (token: string, signal?: AbortSignal) =>
    requestPlan({ action: "read", token, voter: this.voter }, signal);

  private read(item: DevicePlan) {
    const existing = this.reads.get(item.token);
    if (existing) return existing;
    const signal = this.controller.signal;
    const task = this.invitation(item.token, signal).then(plan => {
      signal.throwIfAborted();
      this.accept(item, plan);
      return plan;
    }).catch(error => {
      if (!signal.aborted && this.matches(item)) {
        if (error instanceof PlanRequestError && [403, 404].includes(error.status)) this.leave(item);
        else this.update({ days: this.state.days.map(d => d.token === item.token ? { ...d, failed: true } : d) });
      }
      throw error;
    }).finally(() => { if (!signal.aborted) this.reads.delete(item.token); });
    this.reads.set(item.token, task);
    return task;
  }

  refresh = async (item: DevicePlan) => {
    try { await this.read(item); } catch { /* The affected day exposes retry or expires. */ }
  };

  join = (token: string, plan: SharedDay, switchDay = false): boolean => {
    if (!this.key || !plan.canEdit || token === plan.viewToken || this.controller.signal.aborted) return false;
    const item = { date: plan.date, token };
    this.reload();
    if (!this.matches(item)) {
      const previous = this.find(item.date);
      if (previous && !switchDay) return false;
      if (!activateDay(this.key, item)) return false;
      this.reload();
      if (previous) void this.clearOnExit(previous);
    }
    this.accept(item, plan);
    return this.matches(item);
  };

  leave = (item: DevicePlan) => {
    const previous = this.find(item.date);
    if (!this.key || !leaveDay(this.key, item)) return false;
    this.reload();
    if (previous?.token === item.token) void this.clearOnExit(previous);
    return true;
  };

  // Leaving is local and must work offline. Wait for any in-flight check-in,
  // then withdraw it without reactivating the plan. Expiry remains the fallback.
  private async clearOnExit(item: LiveDay) {
    const voter = this.voter;
    const pending = this.queues.get(item.token);
    if (!voter || (!pending && item.plan && !item.failed && !item.plan.checkins?.some(row => row.mine))) return;
    const signal = this.controller.signal;
    try {
      await pending;
      let plan = pending || item.failed ? undefined : item.plan;
      for (let attempt = 0; attempt < 3 && !signal.aborted && !this.matches(item); attempt++) {
        plan ??= await this.invitation(item.token, signal);
        if (this.matches(item) || plan.date !== item.date || !plan.canEdit || !plan.checkins?.some(row => row.mine)) return;
        try {
          await requestPlan({ action: "checkin", token: item.token, voter, version: plan.version, checkin: null }, signal);
          return;
        } catch (err) {
          if (!(err instanceof PlanRequestError) || err.status !== 409) return;
          plan = undefined;
        }
      }
    } catch { /* Leaving never depends on connectivity. */ }
  }

  // Open the share sheet as often as desired. Only an explicit share/copy
  // creates the plan, and subsequent requests for this day reuse its link.
  share = (date: string, ids: string[]): Promise<LiveDay> => {
    this.reload();
    const current = this.find(date);
    if (current) return Promise.resolve(current);
    const previous = this.creates.get(date);
    if (previous) return previous;
    if (!this.key) return Promise.reject(new Error("Storage unavailable"));
    const signal = this.controller.signal;
    const create = async () => {
      this.reload();
      const bound = this.find(date);
      if (bound) return bound;
      const prefs = privateRoute(this.key!, date);
      const order = prefs.order.filter(id => ids.includes(id));
      const manual = order.length > 0 && !!this.voter;
      const plan = await requestPlan({ action: "create", date, voter: this.voter,
        ...(this.voter && prefs.firstId && ids.includes(prefs.firstId) && { firstId: prefs.firstId }),
        ...(manual ? { mode: "manual" as const, ids: [...order, ...ids.filter(id => !order.includes(id))] } : { ids }),
      }, signal);
      signal.throwIfAborted();
      if (!plan.editToken || !this.join(plan.editToken, plan)) throw new Error("Unable to connect plan");
      return this.find(date)!;
    };
    const task = (typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks.request(this.key + ":" + date, create).then(plan => plan)
      : create()).finally(() => this.creates.delete(date));
    this.creates.set(date, task);
    return task;
  };

  checkIn = (item: LiveDay, checkin: Checkin | null): Promise<void> => {
    if (checkin === null) return this.updateRoute(item, { action: "checkin", checkin: null });
    const name = checkinName(checkin.name);
    if (!name) return Promise.reject(new PlanRequestError(400));
    return this.updateRoute(item, { action: "checkin", checkin: { id: checkin.id, name } });
  };

  // Serialize edits with saves on this device. A stale ballot can safely
  // reapply its explicit value. A stale order must never overwrite a friend's edit.
  updateRoute = (item: LiveDay, change:
    | { action: "vote"; id: string; value: Ballot }
    | { action: "checkin"; checkin: Checkin | null }
    | { action: "order"; mode: RouteMode; ids: string[]; firstId?: string }
  ): Promise<void> => {
    const token = item.token;
    const signal = this.controller.signal;
    const voter = this.voter;
    const work = async () => {
      if (!voter || !item.plan) throw new PlanRequestError(400);
      for (let attempt = 0; attempt < 3; attempt++) {
        const current = this.find(item.date)?.plan;
        if (signal.aborted || !this.matches(item) || !current) throw new PlanRequestError(403);
        if (change.action === "checkin") {
          const stop = change.checkin?.id;
          if (change.checkin && (!stop || !current.ids.includes(stop) || !onRoute(current.votes?.[stop]))) {
            throw new PlanRequestError(409);
          }
        } else if (change.action === "vote") {
          if (!current.ids.includes(change.id)) throw new PlanRequestError(409);
          if (current.votes?.[change.id]?.mine === change.value) return;
        } else if (current.mode !== item.plan.mode || current.firstId !== item.plan.firstId ||
            (change.firstId && !onRoute(current.votes?.[change.firstId])) ||
            current.order?.join(".") !== item.plan.order?.join(".") ||
            current.ids.join(".") !== item.plan.ids.join(".") ||
            (change.mode === "manual" && current.ids.some(id =>
              onRoute(current.votes?.[id]) !== onRoute(item.plan?.votes?.[id])))) throw new PlanRequestError(409);
        try {
          const response = await requestPlan({ ...change, token, voter, version: current.version }, signal);
          if (signal.aborted || !this.matches(item)) throw new PlanRequestError(403);
          this.accept(item, response);
          return;
        } catch (err) {
          if (signal.aborted || !this.matches(item)) throw err;
          await this.refresh(item);
          if (change.action === "checkin" && this.matches(item) && !signal.aborted) {
            // A lost acknowledgement may hide a successful write. Confirm the
            // requested state without replaying a check-in or extending its TTL.
            const latest = this.find(item.date)?.plan;
            const mine = latest?.checkins?.find(row => row.mine);
            if (latest && latest.version > current.version && (change.checkin === null ? !mine :
              mine?.id === change.checkin.id && mine.name === change.checkin.name)) return;
          }
          if (!(err instanceof PlanRequestError) || err.status !== 409) throw err;
        }
      }
      throw new PlanRequestError(409);
    };
    const result = Promise.resolve(this.queues.get(token)).then(work);
    const settled = result.catch(() => {}).finally(() => {
      if (this.queues.get(token) === settled) this.queues.delete(token);
    });
    this.queues.set(token, settled);
    return result;
  };

  dismiss = () => this.update({ notice: undefined });

  // A save is either private or shared. Failed shared writes never fall
  // through to a private save that would look successful to the participant.
  route = (id: string, saved: boolean, date?: string): Promise<SetSavedEventResult> | undefined => {
    const item = date ? this.find(date) : this.state.days.find(d => d.plan?.ids.includes(id));
    if (!item) return;
    const previous = this.writes.get(id);
    if (previous?.token === item.token && previous.saved === saved) return previous.task;
    const signal = this.controller.signal;
    const failure = () => failedSavedEventResult(id, "Could not update the shared plan.");
    const work = async (): Promise<SetSavedEventResult> => {
      try {
        const plan = this.find(item.date)?.plan ?? await this.read(item);
        if (signal.aborted || !this.matches(item)) return failure();
        const result = await editLivePlan(item.token, plan, id, saved, signal, this.voter);
        if (signal.aborted || !this.matches(item)) return failure();
        this.accept(item, result);
        this.update({ notice: { type: saved ? "added" : "removed", eventId: id, day: item } });
        return { authenticationRequired: false, eventId: id, saved, success: true, error: null };
      } catch (err) {
        if (this.matches(item) && !signal.aborted) {
          const full = err instanceof PlanRequestError && err.status === 429 &&
            (this.find(item.date)?.plan?.ids.length ?? 0) >= MAX_PLAN_EVENTS;
          this.update({ notice: { type: full ? "full" : "failed", eventId: id, day: item } });
          void this.refresh(item);
        }
        return failure();
      }
    };
    this.update({ pending: new Set([...this.state.pending, id]) });
    const task = Promise.resolve(this.queues.get(item.token)).then(work).finally(() => {
      if (this.writes.get(id)?.task === task) this.writes.delete(id);
      if (this.queues.get(item.token) === task) this.queues.delete(item.token);
      this.update({ pending: new Set(this.writes.keys()) });
    });
    this.queues.set(item.token, task);
    this.writes.set(id, { token: item.token, saved, task });
    return task;
  };
}
