import { affinity, tasteModel, type TasteMemory } from "./memory";
import { CLOSE_MUSIC_GENRE_PAIRS } from "../taxonomy/music-genre-relations";

type Card = {
  _id: string;
  keys?: string[];
  popularity?: number;
  venue: string;
  date: string;
  outingDate?: string;
};
export function discoverDeck<T extends Card>(
  events: readonly T[],
  memory: TasteMemory,
  now: number,
  pinned?: string,
  offset = 0,
  previous?: Card,
) {
  const target = events[0]?.outingDate ?? events[0]?.date;
  const model = tasteModel(memory, now, events.every(e => (e.outingDate ?? e.date) === target) ? target : undefined);
  const streak = new Map([...model.recent].filter(([key, count]) => count >= 2 && /^(a|g|f|t|v):/.test(key)));
  const genres = new Set(
    [...model.tonight, ...model.history]
      .filter(([k, v]) => k.startsWith("g:") && v > 0)
      .map(([k]) => k.slice(2)),
  );
  const adjacent = new Set<string>(
    CLOSE_MUSIC_GENRE_PAIRS.flatMap(([a, b]) =>
      genres.has(a) ? [b] : genres.has(b) ? [a] : [],
    ),
  );
  const pool = [...new Map(events.map((e) => [e._id, e])).values()].map(
    (event) => {
      const keys = event.keys ?? [];
      const score =
        affinity(model.tonight, keys) * 1.5 + affinity(model.history, keys) + affinity(streak, keys) * 1.2;
      const venue = keys.find((k) => k.startsWith("v:")) ?? event.venue;
      const scene = keys.find((k) => k.startsWith("c:"));
      const related = keys.some(k => k.startsWith("s:") &&
        (model.tonight.has("a:" + k.slice(2)) || model.history.has("a:" + k.slice(2)))) || keys.some(
        (k) =>
          k.startsWith("g:") &&
          adjacent.has(k.slice(2)) &&
          !genres.has(k.slice(2)),
      );
      const fresh = !model.tonight.has(venue) && !model.history.has(venue);
      return { event, score, related, fresh, venue, scene };
    },
  );
  const result: T[] = [];
  let lastVenue =
    previous?.keys?.find((k) => k.startsWith("v:")) ?? previous?.venue ?? "";
  let lastScene = previous?.keys?.find((k) => k.startsWith("c:"));
  const known = model.tonight.size || model.history.size;
  const cycle = [
    "fit",
    "fit",
    "near",
    "fit",
    "popular",
    "fit",
    "near",
    "fit",
    "new",
    "fit",
  ];
  const exposure = new Map<string, number>();
  while (pool.length) {
    const mode = cycle[(offset + result.length) % cycle.length];
    let best = -Infinity,
      index = 0;
    for (let i = 0; i < pool.length; i++) {
      const { event, venue, scene, score, related, fresh } = pool[i];
      const fit =
        mode === "popular"
          ? (event.popularity ?? 0) / 5
          : mode === "near" && related
            ? 3 + score * 0.1
            : mode === "new" && fresh
              ? 3 - (event.popularity ?? 0) * 0.035 - (exposure.get(venue) ?? 0) * 0.6 + score * 0.05
              : score;
      const value =
        event._id === pinned
          ? 100
          : fit -
            (venue === lastVenue ? 10 : 0) -
            (scene && scene === lastScene ? (known ? 0.18 : 2) : 0) -
            (model.skipped.has(event._id) ? 18 : 0);
      if (value > best) {
        best = value;
        index = i;
      }
    }
    const [next] = pool.splice(index, 1);
    result.push(next.event);
    exposure.set(next.venue, (exposure.get(next.venue) ?? 0) + 1);
    lastVenue = next.venue;
    lastScene = next.scene;
  }
  return result;
}
