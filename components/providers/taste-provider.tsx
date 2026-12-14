"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  emptyTaste,
  mergeTaste,
  readTaste,
  type TasteFact,
  type TasteMemory,
} from "@/lib/taste/memory";
import { useLocale } from "@/i18n/client";
import { travelText } from "@/lib/travel/copy";

type Change = Omit<TasteFact, "at">;
const TasteContext = createContext({
  memory: emptyTaste,
  ready: false,
  pending: false,
  record: (() => {}) as (...changes: Change[]) => void,
  reset: () => {},
});
export const useTaste = () => useContext(TasteContext);

function load(key: string) {
  try {
    return readTaste(JSON.parse(localStorage.getItem(key) || "null"));
  } catch {
    return emptyTaste;
  }
}
function persist(key: string, value: TasteMemory) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function useTasteStore(owner: string | null | undefined) {
  const key =
    owner === undefined ? "" : "eventzeka-taste-v1:" + (owner ?? "guest");
  const [state, setState] = useState({
    key: "",
    memory: emptyTaste,
    pending: false,
  });
  const active = useRef<{
    key: string;
    change: (items: Change[], reset: boolean) => void;
  } | null>(null);
  useEffect(() => {
    if (!key) return;
    let memory = load(key);
    const queueKey = key + ":pending";
    let queue = owner ? load(queueKey) : emptyTaste;
    memory = mergeTaste(memory, queue);
    let stopped = false,
      sending = false,
      failed = 0;
    let timer: ReturnType<typeof setTimeout>;
    const pending = () => Boolean(queue.resetAt || queue.facts.length);
    function publish() {
      persist(key, memory);
      if (owner) persist(queueKey, queue);
      setState({ key, memory, pending: pending() });
    }
    async function sync() {
      if (!owner || stopped || sending) return;
      sending = true;
      const batch = pending()
        ? { ...queue, facts: queue.facts.slice(0, 32) }
        : undefined;
      try {
        const r = await fetch("/api/user/taste", {
          method: batch ? "POST" : "GET",
          cache: "no-store",
          credentials: "same-origin",
          keepalive: Boolean(batch),
          headers: {
            "x-taste-owner": owner,
            "content-type": "application/json",
          },
          ...(batch ? { body: JSON.stringify(batch) } : {}),
        });
        if (!r.ok || stopped) throw Error();
        const server = readTaste(await r.json());
        if (stopped) return;
        if (batch)
          queue = {
            resetAt: queue.resetAt === batch.resetAt ? 0 : queue.resetAt,
            facts: queue.facts.filter(
              (f) =>
                !batch.facts.some((row) => row.id === f.id && row.at === f.at),
            ),
          };
        memory = mergeTaste(memory, server);
        failed = 0;
        publish();
      } catch {
        failed++;
      } finally {
        sending = false;
        if (!stopped && (pending() || failed) && failed < 4)
          timer = setTimeout(sync, failed ? 2000 * failed : 250);
      }
    }
    function change(items: Change[], reset: boolean) {
      if (stopped) return;
      const at = Math.max(
        Date.now(),
        memory.resetAt + 1,
        (memory.facts[0]?.at ?? 0) + 1,
      );
      const delta = readTaste({
        resetAt: reset ? at : 0,
        facts: items.slice(-256).map((item) => ({ ...item, at })),
      });
      memory = mergeTaste(memory, delta);
      if (owner) queue = mergeTaste(queue, delta);
      publish();
      if (owner) {
        clearTimeout(timer);
        timer = setTimeout(sync, reset ? 0 : 300);
      }
    }
    active.current = { key, change };
    const storage = (event: StorageEvent) => {
      if (event.key !== key && event.key !== queueKey) return;
      memory = mergeTaste(memory, load(key));
      if (owner && event.key === queueKey)
        queue = mergeTaste(queue, load(queueKey));
      setState({ key, memory, pending: pending() });
    };
    const resume = () => {
      if (owner && (pending() || failed)) void sync();
    };
    window.addEventListener("storage", storage);
    window.addEventListener("online", resume);
    window.addEventListener("pagehide", resume);
    setState({ key, memory, pending: pending() });
    if (owner) void sync();
    return () => {
      clearTimeout(timer);
      resume();
      stopped = true;
      active.current = null;
      window.removeEventListener("storage", storage);
      window.removeEventListener("online", resume);
      window.removeEventListener("pagehide", resume);
    };
  }, [key, owner]);
  const record = useCallback(
    (...items: Change[]) => {
      if (active.current?.key === key) active.current.change(items, false);
    },
    [key],
  );
  const reset = useCallback(() => {
    if (active.current?.key === key) active.current.change([], true);
  }, [key]);
  return useMemo(
    () => ({
      ready: Boolean(key) && state.key === key,
      memory: state.key === key ? state.memory : emptyTaste,
      pending: state.key === key && state.pending,
      record,
      reset,
    }),
    [state, key, record, reset],
  );
}

export const TasteProvider = TasteContext.Provider;

export function TasteReset() {
  const { ready, memory, reset, pending } = useTaste();
  const locale = useLocale();
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState(false);
  if (!ready || (!done && !memory.facts.length)) return null;
  return (
    <div className="mt-3 text-sm text-muted-foreground">
      <p>
        {travelText(
          locale,
          done && !memory.facts.length
            ? pending
              ? "tasteSync"
              : "tasteCleared"
            : "tasteInfo",
        )}
      </p>
      {memory.facts.length > 0 && (
        <button
          type="button"
          className="min-h-11 font-semibold underline"
          onClick={() => {
            if (!confirm) {
              setConfirm(true);
              return;
            }
            reset();
            setConfirm(false);
            setDone(true);
          }}
        >
          {travelText(locale, confirm ? "tasteConfirm" : "tasteReset")}
        </button>
      )}
      {confirm && (
        <button
          type="button"
          className="ml-4 min-h-11"
          onClick={() => setConfirm(false)}
        >
          {travelText(locale, "back")}
        </button>
      )}
    </div>
  );
}
