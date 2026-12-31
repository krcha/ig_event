"use client";

import { useEffect, useState } from "react";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { useLocale } from "@/i18n/client";
import type { LiveDay } from "@/lib/user-library/live-plans";
import { planCopy } from "@/lib/user-library/plan-copy";
import { CHECKIN_TTL_MS, type Checkin } from "@/lib/user-library/shared-plan-store";
import { markStop, outingScope, readOuting, reconcileOuting, saveOuting, startOuting, type Outing, type OutingStop } from "@/lib/user-library/outing-mode";

export function useOuting(date: string, active: LiveDay | undefined, ids: string[], readOnly: boolean) {
  const { planStorageKey, plans } = useUserLibrary();
  const copy = planCopy(useLocale());
  const key = readOnly ? undefined : planStorageKey;
  const scope = outingScope(date, active?.token);
  const [record, setRecord] = useState(() => key ? readOuting(key, scope) : undefined);
  const [departure, setDeparture] = useState(record?.departure ?? "");
  const [preview, setPreview] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const checkins = readOnly ? undefined : active?.plan?.checkins;
  // LivePlans already removes expired check-ins on each poll, including offline.
  const people = (checkins ?? []).filter(person => ids.includes(person.id));
  const mine = people.find(person => person.mine);
  const progress = record ? reconcileOuting(record, ids) : undefined;

  // Opening the same plan from a second tab must not bring old marks back.
  useEffect(() => {
    if (!key) return;
    function sync(event: StorageEvent) {
      if (!key || (event.key && event.key !== key + ":outings:v1")) return;
      const stored = readOuting(key, scope);
      setRecord(stored);
      if (stored) setDeparture(stored.departure);
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key, scope]);

  function store(next?: Outing) {
    if (!key) return;
    try {
      saveOuting(key, scope, next);
      setError("");
    } catch {
      // Still usable for this session with storage disabled.
      setError(copy.storageFailed);
    }
    setRecord(next);
    setPreview(false);
    setFinished(!next);
  }

  async function publish(checkin: Checkin | null) {
    if (!active || busy || !key) return false;
    setBusy(true);
    setError("");
    try {
      await plans.checkIn(active, checkin);
      return true;
    } catch {
      setError(copy.updateFailed);
      return false;
    } finally { setBusy(false); }
  }

  async function mark(id: string, action: "visit" | "skip" | "undo") {
    if (!progress || busy || !progress.order.includes(id)) return;
    // Only a live, explicitly published check-in opts subsequent visits in.
    // A failed network update keeps the prior check-in and offers a retry.
    if (mine && mine.at + CHECKIN_TTL_MS > Date.now()) {
      if (action === "visit") {
        if (!await publish({ id, name: mine.name })) return;
      } else if (mine.id === id && !await publish(null)) return;
    }
    store(markStop(progress, id, action));
  }

  async function finish() {
    if (busy || (mine && !await publish(null))) return false;
    store();
    return true;
  }

  function start(stops: OutingStop[]) {
    if (!key || !stops.length || busy) return;
    const order = stops.map(({ event }) => event._id);
    const estimates = Object.fromEntries(stops.map(({event, arrival, conflict}) => [event._id, { arrival, conflict }]));
    store({ ...(progress ?? startOuting(order, departure)), order, departure, estimates });
  }

  return { progress, start, departure, setDeparture, preview, setPreview, finished, busy, error, people, mine,
    mark, publish, finish, available: Boolean(key) };
}

export type OutingController = ReturnType<typeof useOuting>;
