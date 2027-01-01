import { getBelgradeNow, getProgrammeInterval } from "../venues/venue-open-now";
import { compareMusicGenres } from "../taxonomy/music-genre-relations";
import {
  compassCandidates,
  compareCompassPlaces,
  getCompassGenres,
  matchesCompassMode,
  openPlacesByDistance,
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
const distinctiveTraits = new Set(["dance", "live", "djnight", "beer", "cocktails", "winelist", "quiet", "romantic"]);

// Use the venue's character when tonight's programme is unknown. Generic
// amenities (seats, service, outdoor tables) aren't a reason to switch venues.
function venueStyle(place: CompassPlace) {
  const traits = new Set(place.traits?.map(tag => tag.toLowerCase()).filter(tag => distinctiveTraits.has(tag)));
  const formats = place.event?.taxonomy.formats;
  if (formats?.includes("dj-set")) traits.add("djnight");
  if (formats?.some(f => f === "concert" || f === "live-performance")) traits.add("live");
  return traits;
}

function similarVenue(source: CompassPlace, row: CompassRankedPlace, traits: Set<string>, sameType: boolean) {
  if (!nightlife.has(row.venueType ?? "")) return;
  const other = venueStyle(row);
  const party = (tags: Set<string>) => tags.has("dance") || tags.has("djnight");
  if ((party(traits) && other.has("quiet") && !party(other)) ||
      (party(other) && traits.has("quiet") && !party(traits))) return;
  const common = [...traits].filter(tag => other.has(tag)).length;
  const bothBars = drinks.has(source.venueType ?? "") && drinks.has(row.venueType ?? "") &&
    source.venueType !== "kafana" && row.venueType !== "kafana";
  if (!sameType && !(bothBars && common) && !(party(traits) && party(other) &&
      source.venueType !== "kafana" && row.venueType !== "kafana")) return;
  const usual = (place: CompassPlace) => getCompassGenres(place).length
    ? getCompassGenres(place) : place.event ? [] : place.usualGenres ?? [];
  const relation = compareMusicGenres(usual(source), usual(row));
  if (relation.kind === "contrast") return;
  const style = relation.kind === "same" || relation.kind === "close";
  return (sameType ? 1 : 0) + Math.min(2, common) + Number(style);
}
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
      ...(place.traits ?? []).map((t) => "x:" + t.toLowerCase()),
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
  if (vibe === "nearby") return openPlacesByDistance(places, source, origin, now, routes);
  const model = tasteModel(memory, now);
  const sourceTraits = source && venueStyle(source);
  const clock = getBelgradeNow(now).minuteOfDay;
  const excluded = new Set(source ? placeIds(source) : []);
  const local = places.filter(
    (p) =>
      !placeIds(p).some((id) => excluded.has(id) || model.dismissed.has(id)),
  );
  const available = compassCandidates(
    local,
    undefined,
    origin,
    "nearby",
    now,
    routes,
    preferences,
    { maxMinutes: 30 },
  );
  function rank(vibe: "same" | "different") {
    const ranked: {
      row: CompassRankedPlace;
      score: number;
      priority: number;
    }[] = [];
    const seen = new Set<string>();
    for (const candidate of available) {
      const row = { ...candidate };
      if (
        row.travelMinutes > 30 ||
        (row.afterArrival && row.afterArrival.minutes < 30)
      )
        continue;
      atArrival(row, now);
      if (row.afterArrival && row.afterArrival.minutes < 30) continue;
      const event = row.event;
      if (event && model.skipped.has(event.id)) continue;
      const type = row.venueType ?? "";
      const drink = drinks.has(type);
      if (!event && !nightlife.has(type)) continue;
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
        source
          ? compareCompassPlaces(source, row, vibe)
          : undefined;
      const direct =
        match && matchesCompassMode(match.score, vibe);
      const sameType = Boolean(type && type === source?.venueType);
      const different = Boolean(
        source?.venueType &&
        type &&
        !sameType &&
        drink !== drinks.has(source.venueType),
      );
      const musical = Boolean(
        event?.taxonomy.genres.length || event?.taxonomy.categories.some((c) => c === "party" || c === "live"),
      );
      const hour = (clock + row.travelMinutes) % 1440;
      const late = (hour >= 120 && hour < 420) || (clock >= 120 && clock < 420);
      const nightTraits = row.traits?.some(
        (t) =>
          ["dance", "live", "djNight"].includes(t),
      );
      if (late && !musical && type === "restaurant/cafe" && !nightTraits)
        continue;
      if (
        event &&
        !musical &&
        vibe === "same" &&
        source &&
        (getCompassGenres(source).length ||
          source.event?.taxonomy.categories.some(
            (c) => c === "party" || c === "live",
          ))
      )
        continue;
      const comparable =
        source &&
        getCompassGenres(source).length &&
        getCompassGenres(row).length;
      let intent = 0,
        priority = 0;
      if (source && sourceTraits && vibe === "same") {
        if (direct && match && match.basis === "programme") {
          // An exact programme is stronger evidence than distance, generic
          // favourites or a merely related genre. Break ties by setting.
          const sameFormat = source.event?.taxonomy.formats.some(f => event?.taxonomy.formats.includes(f));
          priority = 5 + match.score / 10 + Number(sameType) + Number(Boolean(sameFormat));
          intent = match.score / 100;
          row.recommendation = match;
        } else {
          if (comparable || (match && !direct)) continue;
          if (event && !musical && event.taxonomy.primaryCategory !== "food") continue;
          const similarity = similarVenue(source, row, sourceTraits, sameType);
          if (similarity === undefined) continue;
          priority = 1 + similarity;
          intent = 0.74;
          row.explanation = sameType ? "alsoType" : "similarAtmosphere";
        }
      } else if (direct && match) {
        row.recommendation = match;
        intent = match.reason === "contrast-activity" ? 0.68 : 1;
        priority = 2;
      } else if (
        !comparable &&
        !match &&
        different
      ) {
        intent = musical ? 0.88 : 0.74;
        priority = 1;
        row.recommendation = { basis: "nearby", score: null, reason: "nearby" };
      } else if (!source && (musical || nightlife.has(type))) {
        intent =
          vibe === "same"
            ? Math.max(tonight, history)
            : 1 - Math.max(tonight, history);
        const musicVenue =
          type === "club" ||
          type === "live-music-venue" ||
          row.traits?.some((t) => ["djNight", "dance", "live"].includes(t));
        priority = musical
          ? 2
          : musicVenue && vibe === "same" && (hour >= 1200 || hour < 420)
            ? 1.5
            : 1;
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
      if (
        row.travelMinutes > 20 &&
        !liked &&
        row.preference !== "savedProgramme"
      )
        priority -= 1;
      if (row.afterArrival && row.afterArrival.minutes < 45) priority -= 0.5;
      const remaining = row.afterArrival
        ? Math.min(1, Math.max(0, row.afterArrival.minutes - 30) / 30)
        : 0.45;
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
          travel * 20 +
          remaining * 15 +
          reliability * 10) /
        (70 +
          (withTonight && !novelty ? 20 : 0) +
          (withHistory && !novelty ? 20 : 0));
      if (novelty) row.preference = undefined;
      else if (!row.explanation && liked) row.explanation = "likeTonight";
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
  const results = rank(vibe);
  if (vibe !== "different" || !results.length) return results;
  const usual = rank("same")[0];
  if (
    !usual ||
    (results.length === 1 && results[0].recommendation.reason !== "nearby")
  )
    return results;
  const skip = new Set(placeIds(usual));
  const alternatives = results.filter(
    (row) => !placeIds(row).some((id) => skip.has(id)),
  );
  if (source || !usual.venueType) return alternatives;
  const contrast = alternatives.findIndex(
    (row) =>
      row.venueType &&
      row.venueType !== usual.venueType &&
      row.travelMinutes <= Math.min(20, alternatives[0].travelMinutes + 5) &&
      (!row.afterArrival || row.afterArrival.minutes >= 60),
  );
  if (contrast > 0) alternatives.unshift(...alternatives.splice(contrast, 1));
  return alternatives;
}
