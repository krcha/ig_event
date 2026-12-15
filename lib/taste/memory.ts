import { getNightlifeDefaultDateKey } from "../events/nightlife-date";

export type TasteAction =
  | "like"
  | "skip"
  | "detail"
  | "guide"
  | "dismiss"
  | "save"
  | "favorite"
  | "undo";
export type TasteFact = {
  id: string;
  action: TasteAction;
  at: number;
  date?: string;
  keys: string[];
};
export type TasteMemory = { resetAt: number; facts: TasteFact[] };
export const emptyTaste: TasteMemory = { resetAt: 0, facts: [] };
export const tasteLimit = 256;
const day = 86_400_000;
const actions = new Set([
  "like",
  "skip",
  "detail",
  "guide",
  "dismiss",
  "save",
  "favorite",
  "undo",
]);
const feature = /^(?:a|v|g|f|c|t|x|s|p):[a-z0-9/-]{1,42}$/;
const identity = /^(?:swipe|detail|guide|dismiss|save|favorite):[a-z0-9]{32}$/;

export function readTaste(data: unknown, now = Date.now()): TasteMemory {
  if (!data || typeof data !== "object") return emptyTaste;
  const { resetAt, facts } = data as TasteMemory;
  if (
    !Number.isSafeInteger(resetAt) ||
    resetAt < 0 ||
    resetAt > now + 300_000 ||
    !Array.isArray(facts) ||
    facts.length > tasteLimit
  )
    return emptyTaste;
  const result: TasteFact[] = [];
  for (const f of facts) {
    if (
      !f ||
      typeof f.id !== "string" ||
      !identity.test(f.id) ||
      !actions.has(f.action) ||
      !Number.isSafeInteger(f.at) ||
      f.at <= resetAt ||
      f.at > now + 300_000 ||
      f.at < now - day * 120 ||
      !Array.isArray(f.keys) ||
      f.keys.length > 20 ||
      f.keys.some((k) => typeof k !== "string" || !feature.test(k))
    )
      continue;
    const prefix =
      f.action === "like" || f.action === "skip" ? "swipe" : f.action;
    if (prefix !== "undo" && !f.id.startsWith(prefix + ":")) continue;
    const date =
      typeof f.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(f.date)
        ? f.date
        : undefined;
    result.push({
      id: f.id,
      at: f.at,
      action: f.action,
      keys: [...new Set(f.keys)],
      ...(date ? { date } : {}),
    });
  }
  return { resetAt, facts: result };
}

export function mergeTaste(
  a: TasteMemory,
  b: TasteMemory,
  now = Date.now(),
): TasteMemory {
  const resetAt = Math.max(a.resetAt, b.resetAt);
  const rows = new Map<string, TasteFact>();
  for (const f of [...a.facts, ...b.facts]) {
    if (f.at <= resetAt || f.at < now - 120 * day) continue;
    const old = rows.get(f.id);
    if (!old || f.at > old.at || (f.at === old.at && f.action === "undo"))
      rows.set(f.id, f);
  }
  return {
    resetAt,
    facts: [...rows.values()]
      .sort((x, y) => y.at - x.at || x.id.localeCompare(y.id))
      .slice(0, tasteLimit),
  };
}

export function tasteModel(memory: TasteMemory, now: number, targetDate?: string) {
  const today = getNightlifeDefaultDateKey(new Date(now));
  const outing = targetDate ?? today;
  const weekday = new Date(outing).getUTCDay();
  const priorNights = new Set(memory.facts.filter(f => f.action === "like" || f.action === "save")
    .map(f => f.date ?? getNightlifeDefaultDateKey(new Date(f.at)))
    .filter(date => date < outing && new Date(date).getUTCDay() === weekday));
  const recent = new Map<string, number>();
  const tonight = new Map<string, number>(),
    history = new Map<string, number>();
  const skipped = new Set<string>(),
    dismissed = new Set<string>(),
    liked = new Set<string>();
  const negatives = new Map<string, Set<string>>();
  const swiped = new Set(
    memory.facts
      .filter((f) => f.action === "skip" || f.action === "like")
      .map((f) => f.id.split(":")[1]),
  );
  const saved = new Set(
    memory.facts
      .filter((f) => f.action === "save")
      .map((f) => f.id.split(":")[1]),
  );
  for (const f of memory.facts) {
    const id = f.id.split(":")[1];
    if (
      f.action === "undo" ||
      f.at < now - day * 120 ||
      (f.action === "detail" && (swiped.has(id) || saved.has(id))) ||
      (f.action === "save" && swiped.has(id))
    )
      continue;
    const when = getNightlifeDefaultDateKey(new Date(f.at));
    const current = f.date ? f.date === outing : when === outing;
    const future = Boolean(f.date && f.date > outing);
    if (f.action === "dismiss") {
      if (when === outing) dismissed.add(id);
      continue;
    }
    if (f.action === "skip") {
      if (current) skipped.add(id);
      if (future) continue;
      for (const k of f.keys)
        if (k.startsWith("g:")) {
          const dates = negatives.get(k) ?? new Set<string>();
          dates.add(when);
          negatives.set(k, dates);
        }
      continue;
    }
    if (current && (f.action === "save" || f.action === "like")) liked.add(id);
    const weight =
      f.action === "detail"
        ? 0.12
        : f.action === "guide"
          ? 0.65
          : f.action === "favorite"
            ? 1.3
            : 1;
    for (const key of f.keys) {
      if (current && f.action === "like" && when === today && now - f.at < 45 * 60_000)
        recent.set(key, (recent.get(key) ?? 0) + 1);
      const scores = current ? tonight : history;
      const context = future ? 0 : !current && priorNights.size >= 3 && new Date(f.date ?? when).getUTCDay() === weekday ? 1.35 : 1;
      if (!context) continue;
      scores.set(
        key,
        (scores.get(key) ?? 0) +
          context * weight * Math.pow(0.5, Math.max(0, now - f.at) / (35 * day)),
      );
    }
  }
  for (const [key, dates] of negatives)
    if (dates.size >= 3)
      history.set(
        key,
        (history.get(key) ?? 0) - Math.min(0.6, dates.size * 0.08),
      );
  return { tonight, history, recent, skipped, dismissed, liked, outing };
}

export function affinity(scores: Map<string, number>, keys: string[]) {
  const weights: Record<string, number> = {
    v: 0.68,
    a: 0.78,
    g: 0.62,
    f: 0.26,
    t: 0.29,
    c: 0.14,
    x: 0.1,
    s: 0.26,
    p: 0.07,
  };
  let score = 0;
  for (const k of keys) {
    const value =
      scores.get(k) ??
      (k.startsWith("s:") ? scores.get("a:" + k.slice(2)) : 0) ??
      0;
    score += (weights[k[0]] ?? 0) * Math.min(1.4, value);
  }
  return Math.max(-0.35, Math.min(1, score));
}
