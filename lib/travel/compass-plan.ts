import { isFreeEventAdmission } from "../taxonomy/event-categories";
import { eventMatchesMusicGenre, type MusicGenre } from "../taxonomy/event-discovery";
import type { CompassRankedPlace, CompassRouteEstimate } from "./compass";
import type { Coordinates } from "./location";

export const compassAreas = [
  { label: "Dorćol · Gospodar Jevremova 25", latitude: 44.820773, longitude: 20.459561 },
  { label: "Centar · Trg Republike 5", latitude: 44.815678, longitude: 20.460045 },
  { label: "Cetinjska 15", latitude: 44.817841, longitude: 20.465828 },
  { label: "Savamala · Karađorđeva 46", latitude: 44.813879, longitude: 20.45119 },
  { label: "Slavija · Kralja Milana 35", latitude: 44.804281, longitude: 20.465963 },
  { label: "Novi Beograd · Bulevar Arsenija Čarnojevića 58", latitude: 44.814212, longitude: 20.421503 },
  { label: "Zemun · Masarikov trg 10", latitude: 44.844959, longitude: 20.415724 },
] satisfies (Coordinates & { label: string })[];

export type CompassPlan = {
  area?: (typeof compassAreas)[number];
  budget?: number;
  maxMinutes?: number;
  genre?: MusicGenre;
  mode?: CompassRouteEstimate["mode"];
};

// Accept only explicit prices. Dates, mandatory extras, deposits, foreign currencies
// and "from" prices cannot establish a maximum admission cost.
export function admissionCeilingRsd(input?: string): number | undefined {
  const value = input?.trim().toLowerCase().replace(/\s+/gu, " ");
  if (!value || value.length > 260 || value.includes("#")) return;
  if (/^[\p{L}0 ]+$/u.test(value) && (isFreeEventAdmission(value) ||
      /^(?:бесплатан(?: улаз)?|улаз (?:је )?слободан|вход свободный)$/u.test(value))) return 0;
  const currency = /(?:rsd|din(?:ara|ar|ars)?\.?|рсд|дин(?:ара|ар)?\.?)(?!\p{L})/gu;
  if (!value.match(currency)) return;
  const amounts: number[] = [];
  const remainder = value.replace(currency, " ")
    .replace(/(?:[—–]\s*)?\b(?:early bird|regular|presale|pretprodaja|na ulazu|ulaz|entrance|at the (?:door|entrance)|on the day|online|and|or|po osobi|per person)\b/gu, " ")
    .replace(/(?<![\d.,])(?:\d{1,3}(?:[., ]\d{3})|\d{1,6})(?:[.,]00)?(?![\d.,])/gu, amount => {
      amounts.push(Number(amount.replace(/[.,]00$/, "").replace(/[., ]/g, "")));
      return "#";
    }).replace(/\s+/gu, "");
  if (!amounts.length || !/^#(?:[;\/–—-]+#)*$/u.test(remainder)) return;
  return Math.max(...amounts);
}

export type PlanChoice = CompassRankedPlace & { priceRsd?: number };

export function rankCompassPlan(places: readonly CompassRankedPlace[], plan: CompassPlan) {
  const options: PlanChoice[] = [];
  let unknownPrices = 0;
  for (const place of places) {
    if (plan.genre && (!place.event || place.musicProfile?.basis === "recent" ||
        !eventMatchesMusicGenre(place.event.taxonomy.genres, plan.genre))) continue;
    const priceRsd = admissionCeilingRsd(place.event?.ticketPrice);
    if (plan.budget !== undefined) {
      if (priceRsd === undefined) {
        if (place.event) unknownPrices++;
        continue;
      }
      if (priceRsd > plan.budget) continue;
    }
    options.push({ ...place, priceRsd });
  }
  const short = (place: PlanChoice) => Number(place.afterArrival !== undefined && place.afterArrival.minutes < 15);
  const estimated = (place: PlanChoice) => Number(Boolean(plan.genre && place.musicProfile?.evidence === "estimate"));
  options.sort((a, b) => short(a) - short(b) || Number(!a.event) - Number(!b.event) ||
    estimated(a) - estimated(b) || a.travelMinutes - b.travelMinutes ||
    Number(Boolean(b.preference)) - Number(Boolean(a.preference)) ||
    (b.afterArrival?.minutes ?? 0) - (a.afterArrival?.minutes ?? 0));
  return { choices: options.slice(0, 4), unknownPrices };
}
