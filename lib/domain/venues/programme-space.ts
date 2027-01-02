import { normalizeHandle, toSearchableText } from "./normalization";

export const PROSLOST = "Prošlost – Klub Budućnost";
export const CHERI = "Chéri Restaurant & Bar";
export const SAJAM_HALL_TWO = "Novosadski sajam – Hala 2";

const secondStage = /\b(?:proslost (?:stage|stejdz|bina)|(?:stage|stejdz|bina) proslost|u proslosti|na bini proslost)\b/;
const mainStage = /\b(?:main (?:stage|stejdz)|glavn(?:a bina|oj bini)|(?:stage|stejdz|bina) buducnost|buducnost (?:stage|stejdz|bina)(?! proslost))\b/;
const restaurant = /\b(?:cher[iy] (?:belgrade|lozionica|restaurant|restoran|bar|at lozionica)|(?:u|at|restoran|restoranu) cher[iy](?:ju|u)?)\b/;
const complex = /\b(?:lozionic[aiu]|lozionice)\b/;

// "Na programu su dela..." introduces a repertoire. A second occurrence,
// address, or actual handle remains independent evidence for the venue.
export function programmeHeadingOnly(name: string, caption: string) {
  if (!/^(?:program|program belgrade)$/.test(toSearchableText(name))) return false;
  const text = toSearchableText(caption);
  const rest = text.replace(/\b(?:na programu (?:su|je|ce biti|vas ocekuju|mozete cuti)|program (?:ce upotpuniti|upotpunjuje|obuhvata|cine|ukljucuje))\b/g, " ");
  return text !== rest && !/\bprogram(?:u|a|om)?\b/.test(rest);
}

export function organisationOnlyVenue(handle: string, claim: string, caption: string) {
  if (toSearchableText(claim) !== "kuca" || normalizeHandle(handle) === "kuca_record_store") return false;
  const text = toSearchableText(caption);
  const remainder = text.replace(/\b(?:produkcijsk|izdavack|producentsk|diskografsk|medijsk)\w* kuc[aeiu]\b/g, " ");
  return remainder !== text && !/\bkuc[aeiu]\b/.test(remainder);
}

// Only a room-level location cue can refine an existing parent claim. A mention
// of a promoter, partner, or a second stage in a different row is insufficient.
export function namedProgrammeSpace(input: {
  handle: string;
  claim: string;
  caption: string;
  row?: string | null;
}): string | undefined {
  const handle = normalizeHandle(input.handle);
  const text = toSearchableText(input.caption);
  const row = toSearchableText(input.row ?? "");
  const claim = toSearchableText(input.claim);
  if (/^((?:novosadski sajam)(?: hala ?2)?|hala ?2 novosadskog sajma)?$/.test(claim)) {
    const fair = /\b(?:novosadski sajam hala ?2|hala ?2 novosadskog sajma)\b/;
    const otherHall = /\b(?:master|hal[aiue] ?(?:[013-9]|[a-z]\b)|hala ?2 (?:i|and) \d+)\b/;
    if (fair.test(row) && !otherHall.test(row)) return SAJAM_HALL_TWO;
    if (fair.test(text) && !otherHall.test(row + " " + text) && (input.caption.match(/📍/g)?.length ?? 0) <= 1) {
      return SAJAM_HALL_TWO;
    }
  }
  if (claim && !/^(?:(?:klub |club )?buducnost(?: club)?|proslost(?: stage| klub buducnost)?|beton hala|lozionic[aiu]|cher[iy](?: lozionica| restaurant bar| belgrade)?)$/.test(claim)) return;
  const club = handle === "buducnost.belgrade" || handle === "buducnost.club" || /\bbuducnost\b/.test(text);
  if (club && !/lozionic|cher[iy]/.test(claim)) {
    if (secondStage.test(row) && !mainStage.test(row)) return PROSLOST;
    if (mainStage.test(row) || mainStage.test(text) || /\bu klubu buducnost\b/.test(text) && /\bu proslosti\b/.test(text)) return;
    if (secondStage.test(text) || /^\s*(?:📍\s*)?proslost\s*$/im.test(input.caption)) return PROSLOST;
  }
  if (!/^(?:lozionic[aiu]|cher[iy](?: lozionica| restaurant bar| belgrade)?)?$/.test(claim)) return;
  if (/\bcher[iy] events\b/.test(row)) return;
  if (restaurant.test(row) && (complex.test(row) || handle === "lozionica" || handle === "cheri_belgrade")) return CHERI;
  if (!complex.test(text) || /\b(?:velika sala|mala sala|motorna hala|cher[iy] events)\b/.test(text)) return;
  if (handle === "cheri_belgrade" && /^(?:lozionic[aiu]|cher[iy].*)$/.test(claim) &&
    /📍\s*lo[zž]ionic[aiu]\b/i.test(input.caption) && (input.caption.match(/📍/g)?.length ?? 0) === 1) return CHERI;
  if (restaurant.test(text) && /\b(?:u (?:restoranu )?cher[iy](?:ju|u)?|at cher[iy]|cher[iy] (?:at )?lozionica)\b/.test(text) &&
    (input.caption.match(/📍/g)?.length ?? 0) <= 1) return CHERI;
}
