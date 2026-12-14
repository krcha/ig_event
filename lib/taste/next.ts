import { getProgrammeInterval } from "../venues/venue-open-now";
import {
  compassCandidates,
  compareCompassPlaces,
  getCompassGenres,
  matchesCompassMode,
  type CompassPlace,
  type CompassRankedPlace,
  type CompassRouteEstimate,
} from "../travel/compass";
import type { Coordinates } from "../travel/location";
import { affinity, tasteModel, type TasteMemory } from "./memory";

type Intent = "same" | "different" | "nearby";
const drinks = new Set([
  "bar",
  "cocktail-bar",
  "wine-bar",
  "pub",
  "restaurant/cafe",
  "kafana",
]);
const nightlife = new Set([...drinks, "club", "live-music-venue"]);
function placeIds(place: CompassPlace) {
  return [place.id, ...(place.aliasVenueIds ?? [])];
}
export function placeKeys(place: CompassPlace) {
  return [
    ...new Set([
      "v:" + place.id,
      ...(place.event?.keys ?? []),
      ...getCompassGenres(place).map((g) => "g:" + g),
      ...(place.venueType ? ["t:" + place.venueType] : []),
      ...(place.traits ?? []).map((t) => "x:" + t),
      ...(!place.event ? (place.usualGenres ?? []) : []).map((g) => "g:" + g),
    ]),
  ].slice(0, 20);
}

function atArrival(row: CompassRankedPlace, now: number) {
  const programme = row.event;
  const interval = programme && getProgrammeInterval(programme);
  if (
    interval &&
    interval.end === undefined &&
    row.arrival - interval.start > 4 * 3600_000
  ) {
    row.event = undefined;
    row.musicProfile = undefined;
    row.preference =
      row.preference === "favoriteVenue" ? row.preference : undefined;
  }
  if (row.event || !row.programmes?.length) return;
  const next = row.programmes
    .flatMap((e) => {
      const range = getProgrammeInterval(e);
      if (
        !range ||
        range.start <= row.arrival ||
        range.start > row.arrival + 30 * 60_000 ||
        (range.end !== undefined && range.end - range.start < 30 * 60_000) ||
        (row.afterArrival &&
          row.afterArrival.minutes < 30 + (range.start - row.arrival) / 60_000)
      )
        return [];
      return [{ e, ...range }];
    })
    .sort((a, b) => a.start - b.start)[0];
  if (!next || next.start < now) return;
  row.event = next.e;
  row.musicProfile = next.e.musicProfile;
  row.startsAt = next.start;
  row.eventEndKnown = next.end !== undefined;
  const minutes = next.end && Math.floor((next.end - row.arrival) / 60_000);
  if (minutes && (!row.afterArrival || minutes < row.afterArrival.minutes))
    row.afterArrival = { minutes, until: "programmeEnds" };
}

export function nextPlaces(
  places: readonly CompassPlace[],
  source: CompassPlace | undefined,
  origin: Coordinates,
  vibe: Intent,
  now: number,
  routes: ReadonlyMap<string, CompassRouteEstimate>,
  preferences: NonNullable<Parameters<typeof compassCandidates>[6]>,
  memory: TasteMemory,
) {
  const model = tasteModel(memory, now);
  const excluded = new Set(source ? placeIds(source) : []);
  const ranked: { row: CompassRankedPlace; score: number; priority: number }[] =
    [];
  const seen = new Set<string>();
  const local = places.filter(
    (p) =>
      !placeIds(p).some((id) => excluded.has(id) || model.dismissed.has(id)),
  );
  for (const row of compassCandidates(
    local,
    undefined,
    origin,
    "nearby",
    now,
    routes,
    preferences,
  )) {
    if (
      row.travelMinutes > 30 ||
      (row.afterArrival && row.afterArrival.minutes < 30)
    )
      continue;
    atArrival(row, now);
    const event = row.event;
    if (event && model.skipped.has(event.id)) continue;
    const type = row.venueType ?? "";
    const drink = drinks.has(type);
    if (!event && !nightlife.has(type)) continue;
    if (vibe === "nearby" && !drink) continue;
    if (placeIds(row).some((id) => seen.has(id))) continue;
    for (const id of placeIds(row)) seen.add(id);
    if (event && preferences.savedEventIds.has(event.id))
      row.preference = "savedProgramme";
    const keys = placeKeys(row);
    const liked = Boolean(event && model.liked.has(event.id));
    const tonight = liked ? 1 : affinity(model.tonight, keys);
    const history = Math.max(
      affinity(model.history, keys),
      row.preference === "savedProgramme"
        ? 0.95
        : row.preference === "favoriteVenue"
          ? 0.72
          : row.preference
            ? 0.36
            : 0,
    );
    const match =
      source && vibe !== "nearby"
        ? compareCompassPlaces(source, row, vibe)
        : undefined;
    const direct =
      match && vibe !== "nearby" && matchesCompassMode(match.score, vibe);
    const sameType = Boolean(type && type === source?.venueType);
    const different = Boolean(
      source?.venueType &&
      type &&
      !sameType &&
      drink !== drinks.has(source.venueType),
    );
    const musical = Boolean(
      event?.taxonomy.categories.some((c) => c === "party" || c === "live"),
    );
    const comparable =
      source && getCompassGenres(source).length && getCompassGenres(row).length;
    let intent = 0,
      priority = 0;
    if (vibe === "nearby") {
      intent =
        (row.traits?.includes("quiet")
          ? 1
          : row.traits?.includes("seats")
            ? 0.92
            : 0.83) - (musical ? 0.35 : 0);
      priority = 1;
    } else if (direct && match) {
      row.recommendation = match;
      intent = match.reason === "contrast-activity" ? 0.68 : 1;
      priority = 2;
    } else if (
      !comparable &&
      !match &&
      (vibe === "same" ? sameType : different)
    ) {
      intent = 0.74;
      priority = 1;
      row.recommendation = { basis: "nearby", score: null, reason: "nearby" };
    } else if (!source && (musical || nightlife.has(type))) {
      intent =
        vibe === "same"
          ? Math.max(tonight, history)
          : 1 - Math.max(tonight, history);
      priority = musical ? 2 : 1;
      if (
        !musical &&
        vibe === "same" &&
        type !== "club" &&
        type !== "live-music-venue"
      )
        row.explanation = "otherOpen";
    } else {
      if (!nightlife.has(type)) continue;
      row.explanation = "otherOpen";
    }
    const remaining = row.afterArrival
      ? Math.min(1, row.afterArrival.minutes / 60)
      : 0.8;
    const reliability = event
      ? row.eventEndKnown && row.musicProfile?.evidence !== "estimate"
        ? 1
        : 0.65
      : 0.82;
    const travel =
      Math.max(0, 1 - row.travelMinutes / 30) *
      (row.travelMode === "foot" ? 1 : 0.78);
    const withTonight = model.tonight.size > 0,
      withHistory =
        model.history.size > 0 ||
        preferences.favoriteVenueIds.size > 0 ||
        preferences.savedEventIds.size > 0;
    const novelty = !source && vibe === "different";
    const personal = novelty ? 0 : tonight * 20 + history * 20;
    const score =
      (intent * 25 +
        personal +
        travel * 15 +
        remaining * 10 +
        reliability * 10) /
      (60 +
        (withTonight && !novelty ? 20 : 0) +
        (withHistory && !novelty ? 20 : 0));
    if (!row.explanation && liked) row.explanation = "likeTonight";
    else if (
      !row.explanation &&
      !row.preference &&
      (tonight > 0.35 || history > 0.35)
    )
      row.explanation = "fitsYou";
    ranked.push({ row, score, priority });
  }
  return ranked
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        b.score - a.score ||
        a.row.travelMinutes - b.row.travelMinutes,
    )
    .map((x) => x.row);
}
