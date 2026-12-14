import { explicitDatesMentioned } from "./event-evidence-conflict-policy";
import { normalizeEventTime } from "./event-time";

export type VisitAmount = {
  amount: string;
  unit?: "person" | "table";
};

export type VisitorDetails = {
  doorsAt?: string;
  age?: number;
  phone?: string;
  bookingUrl?: string;
  bookingDm?: true;
  bookingRequired?: true;
  tableSeparate?: true;
  boxOffice?: true;
  allInclusive?: true;
  mealIncluded?: true;
  firstPhaseThrough?: string;
  tableTerms?: string[];
  limitedDoorSales?: true;
  admission?: VisitAmount;
  deposit?: VisitAmount;
  minimumSpend?: VisitAmount;
};

type BoundCaption = {
  venue: string;
  date: string;
  ticketPrice?: string;
};

const doorsLine = /^(?:otvaranje vrata|vrata(?: se otvaraju)?|ulaz|doors?(?: open)?|улаз|отварање врата|вход)\s*[:–—-]?\s*(?:(?:od|u|at|од|с)\s+)?((?:[01]?\d|2[0-3])(?::[0-5]\d\s*h?|\s*h))\.?$/iu;
const pairedTimes = /^start\s*:?\s*((?:[01]?\d|2[0-3]):[0-5]\dh?)\s*\(([^()]+)\)$/iu;
const changedProgramme = /otkazan|odlo[žz]en|pomeren|cancelled|canceled|postponed|rescheduled|отказан|отмен[её]н/iu;

function doorTime(line: string) {
  const text = doorsLine.exec(line)?.[1];
  return text ? normalizeEventTime(text).startLabel : undefined;
}

// Admission evidence never becomes a start time, a calendar entry or a schema fact.
export function readDoorsOnly(event: {
  status: string;
  date: string;
  dateEvidenceResolvedDate?: string;
  venueId?: string;
  reviewedSourceUpdate?: unknown;
  time?: string;
  timeStatus?: string | null;
  timeEvidenceKind?: string;
  timeSource?: string;
  timeEvidenceText?: string;
  sourceCaption?: string;
}) {
  const text = event.timeEvidenceText?.trim();
  if (!text || event.status !== "approved" || event.reviewedSourceUpdate || !event.venueId ||
      event.date !== event.dateEvidenceResolvedDate || event.timeStatus !== "unknown" ||
      event.timeEvidenceKind !== "doors_open_only" || normalizeEventTime(event.time).startLabel) return;
  if (event.sourceCaption && changedProgramme.test(event.sourceCaption)) return;
  if (event.timeSource === "caption") {
    const caption = event.sourceCaption?.trim();
    if (!caption || caption.length > 5000 || explicitDatesMentioned(caption, event.date).some((date) => date !== event.date)) return;
    const lines = caption.split(/\r?\n/u).map((line) => line.trim().replace(/^[⏰🚪]\ufe0f?\s*/u, ""));
    if (!lines.includes(text) || lines.filter(doorTime).length !== 1) return;
  } else if (event.timeSource !== "poster") return;
  return doorTime(text);
}

function doorsBeforeStart(lines: readonly string[], start?: string) {
  if (!start || lines.some((line) => /(?:[0-9]h|:\d{2})\s*[–—-]\s*\d{1,2}(?:h|:)/iu.test(line))) return;
  const doors = new Set<string>();
  for (const line of lines) {
    const pair = pairedTimes.exec(line);
    if (pair && normalizeEventTime(pair[1]).startLabel !== start) return;
    const clock = doorTime(pair?.[2] ?? line);
    if (clock) doors.add(clock);
  }
  if (doors.size !== 1) return;
  const [door] = doors;
  const minutes = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));
  const gap = minutes(start) - minutes(door);
  if (gap > 0 && gap <= 300) return door;
}

const bookingPhone = /^(?:(?:(?:info(?:rmacije)? i )?rezervacije(?: stolova)?|(?:table )?reservations?|резервације|бронирование)(?:\s*[:·–-]\s*|\s+na (?:broj|tel\.)\s*|\s+)|rezervišite svoje mesto na vreme pozivom na broj )((?:\+381|0)[\d /-]{8,17})\.?$/iu;
const bookingLink = /^(?:rezervacije|reservations?|резервације|бронирование)\s*:\s*(https:\/\/(?:www\.)?(?:opentable\.com\/r|sevenrooms\.com\/reservations)\/[a-z0-9][a-z0-9_-]{2,100}\/?)$/iu;
const bookingDm = /^(?:rezervacije(?: se vrše)? (?:putem|u|na) dm|rezervacije(?: za doček)?\s*[-:]\s*dm|dm us to reserve your table|reservations? (?:via|by) dm)[!.]?(?: 🫶)?$/iu;
const noBooking = /(?:bez|nema|ne prima\p{L}*|zatvorene|obustavljene) rezervacij|rezervacij\p{L}* (?:nema|ne primamo|nisu|su zatvorene)|no reservations|bookings? closed|nije (?:više )?(?:aktuel|važe)|stari broj|wrong number|privat(?:an|ni|e) (?:broj|phone|number)/iu;

function bookingDetails(lines: readonly string[], caption: string): VisitorDetails {
  if (noBooking.test(caption)) return {};
  const result: VisitorDetails = {};
  const numbers = lines.flatMap((line) => bookingPhone.exec(line)?.[1] ?? []);
  if (numbers.length === 1 && (caption.match(/(?:\+381|0)(?:[ /-]*\d){8,10}(?!\d)/gu)?.length ?? 0) === 1) {
    const phone = numbers[0].replace(/[ /-]/gu, "").replace(/^0/u, "+381");
    if (/^\+381(?:6\d|11)\d{6,7}$/u.test(phone)) result.phone = phone;
  }
  const urls = lines.flatMap((line) => bookingLink.exec(line)?.[1] ?? []);
  if (urls.length === 1 && caption.match(/https?:\/\/|www\.(?!(?:opentable|sevenrooms)\.com)/giu)?.length === 1) {
    result.bookingUrl = urls[0];
  }
  if (lines.some((line) => bookingDm.test(line))) result.bookingDm = true;
  if (lines.some((line) => /^(?:(?:ulaz je besplatan, ali je |uz kupovinu karte )?rezervacija(?: mesta)? (?:je )?obavezna|rezervacije su obavezne|reservations? required)(?:[.!]|$)/iu.test(line))) {
    result.bookingRequired = true;
  }
  return result;
}

const amountLine = /^(ulaz(?:nica)?|karta|улаз(?:ница)?|цена билета|cena (?:karte|ulaznice)|entry|ticket(?: price)?|depozit|deposit|minimalna (?:potrošnja|konzumacija)|minimum spend)\s*:\s*([1-9]\d{0,4}|[1-9]\d?\.\d{3})\s*(rsd|din(?:ara)?\.?|дин\.?|рсд|eur|€)(?:\s+(po osobi|po stolu|per person|per table))?\.?$/iu;
const freeLine = /^(?:ulaz (?:je )?(?:slobodan|besplatan)|(?:slobodan|besplatan) ulaz|free (?:entry|admission)|улаз (?:је )?(?:слободан|бесплатан)|вход свободный)[!.]?$/iu;
const condition = /early bird|presale|pretprodaj|at the door|na ulazu|vip|donaci|rezerv|reserv|guest ?list|popust|discount|samo za|members? only|do \d|until|(?:besplat|free|slobodan|бесплат|слободан|свободный)|uslov|minimum|deposit|depozit|konzumacij|potrošnj|naknad|cover charge/iu;
const restricted = /(?:\b(?:only|before|after|except|ladies|women|students?|members?|registration|registered|samo|isključivo|nakon|posle|dame|devojke|studenti|članove|prijav[au]|registracij[au])\b|только|исключиво|за даме|для девушек|уз пријаву)/iu;
const tierLine = /^(pretprodaja|presale|na ulazu|at the door|early bird|regular)\s*:\s*([1-9]\d{1,4}|[1-9]\d?\.\d{3})\s*(rsd|din(?:ara)?\.?|eur|€)$/iu;

function twoPriceTiers(lines: readonly string[]) {
  const tiers = lines.map((line) => tierLine.exec(line)).filter((match) => match !== null);
  if (tiers.length !== 2 || tiers[0][3].toLowerCase() !== tiers[1][3].toLowerCase() ||
      lines.some((line) => !tierLine.test(line) && (condition.test(line) || /\d\s*(?:rsd|din|eur|€|usd|\$)/iu.test(line)))) return;
  const pair = tiers.map(([, name]) => name.toLowerCase()).join("/");
  if (!["pretprodaja/na ulazu", "presale/at the door", "early bird/regular"].includes(pair)) return;
  return tiers.map(([, name, value, currency]) =>
    value.replace(".", "") + (/^(?:eur|€)$/iu.test(currency) ? " EUR " : " RSD ") + name.toLowerCase()).join("; ");
}

function readAmounts(lines: readonly string[], ticketPrice?: string): VisitorDetails & { ticketPrice?: string } {
  const result: VisitorDetails = {};
  const found = new Map<"admission" | "deposit" | "minimumSpend", VisitAmount>();
  for (const line of lines) {
    const price = amountLine.exec(line);
    if (!price) continue;
    const [, key, value, currency, unit] = price;
    const name = /^dep/iu.test(key) ? "deposit" : /^min/iu.test(key) ? "minimumSpend" : "admission";
    if (found.has(name)) return {};
    found.set(name, {
      amount: value.replace(".", "") + (/^(?:eur|€)$/iu.test(currency) ? " EUR" : " RSD"),
      ...(unit ? { unit: /stolu|table/iu.test(unit) ? "table" : "person" } : {}),
    });
  }
  if (found.size) {
    if (lines.some((line) => !amountLine.test(line) && /(?:\d\s*(?:rsd|din|eur|€|usd|\$)|\b(?:deposit|depozit|minimum spend|minimalna (?:konzumacija|potrošnja))\b)/iu.test(line))) return {};
    if (found.has("deposit")) result.deposit = found.get("deposit");
    if (found.has("minimumSpend")) result.minimumSpend = found.get("minimumSpend");
    const admission = found.get("admission");
    if (admission && !lines.some((line) => !amountLine.test(line) && !line.includes("https://") &&
        (condition.test(line) || /rsd|din\b|дин|рсд|eur|€|usd|\$|(?:ulaz|karat|karte|ticket|entry|admission|улаз|вход)\D{0,12}\d/iu.test(line))) &&
        (!ticketPrice || ticketPrice === admission.amount)) {
      if (admission.unit) result.admission = admission;
      if (!ticketPrice) {
        return { ...result, ticketPrice: admission.amount };
      }
    }
  } else if (!ticketPrice && lines.some((line) => tierLine.test(line))) {
    const tiers = twoPriceTiers(lines);
    if (tiers) return { ticketPrice: tiers };
  } else if (!ticketPrice && lines.filter((line) => freeLine.test(line)).length === 1 &&
      !lines.some((line) => !freeLine.test(line) && (condition.test(line) || restricted.test(line) ||
        /rsd|din\b|дин|рсд|eur|€|usd|\$|ulaz|karat|karte|ticket|entry|admission|улаз|вход|до \d/iu.test(line)))) {
    return { ticketPrice: "Free" };
  }
  return result;
}

const phaseDeadline = /^\(\s*(?:1|I) faza traje do ((?:0[1-9]|[12]\d|3[01])\.(?:0[1-9]|1[0-2])\.20\d\d)\s*\)$/iu;
const saleWindow = /^(?:od \d{2}\.\d{2}\. )?do \d{2}\.\d{2}\. [—–-] [1-9]\d{0,3} € [1-9]\d{0,3} karata$/iu;
const tableRule = /^(?:uslov za rezervaciju stola su prethodno kupljene ulaznice|(?:barski|sedeći) sto [–—-] minimum [1-9]\d? osob[ae]|(?:velika|mala) sedenja (?:[–—-] )?[1-9] flaš[ae]|(?:barski stolovi|šank) [–—-] bez uslova|rezervacije važe do (?:[01]\d|2[0-3]):[0-5]\dh?)\.?$/iu;

function packageFacts(lines: readonly string[], price?: string) {
  const details: VisitorDetails = {};
  if (!price) return details;
  const deadlines = lines.flatMap((line) => phaseDeadline.exec(line)?.[1] ?? []);
  if (deadlines.length === 1 && /^I faza:/iu.test(price)) details.firstPhaseThrough = deadlines[0];
  if (lines.some((line) => /^(?:💰 )?cena karte po osobi:$/iu.test(line)) &&
      lines.some((line) => /^\(?u cenu je uključeno sve [–—-] hrana i piće!\)?$/iu.test(line)) &&
      !lines.some((line) => /nije uključ|ne uključ|not included/iu.test(line))) details.mealIncluded = true;
  const tableTerms = lines.filter((line) => tableRule.test(line));
  if (tableTerms.length && tableTerms.length <= 6 &&
      lines.some((line) => /uslovi rezervacija:|napomene za rezervacije:/iu.test(line))) details.tableTerms = tableTerms;
  if (lines.some((line) => /^na ulazu: [\d.]+ (?:dinara|rsd) \(ukoliko ostane ulaznica\)$/iu.test(line))) {
    details.limitedDoorSales = true;
  }
  return details;
}

// Only the revision-checked, single-occurrence caption may supply actionable contacts.
export function readVisitorDetails(source: BoundCaption, lines: readonly string[], start?: string) {
  const cleaned = lines.map((line) => line.replace(/^(?:[📲📱📞🚪⚠]\ufe0f?|[-•])\s*/u, "").replace(/\s+/gu, " ").trim());
  const caption = cleaned.join("\n");
  const scope = cleaned.filter((line) => !phaseDeadline.test(line) && !saleWindow.test(line) &&
    !amountLine.test(line) && !tierLine.test(line)).join("\n");
  if (explicitDatesMentioned(scope, source.date).some((date) => date !== source.date) ||
      /\b\d{1,2}\.?\s+(?:i|and|&|–)\s+\d{1,2}\.?\s+\p{L}{3,}/iu.test(caption) ||
      cleaned.some((line) => {
        const place = /^(?:📍\s*)?(?:venue|lokacija|mesto|место|локација)\s*:\s*(.+)$/iu.exec(line);
        return place && place[1].toLowerCase() !== source.venue.toLowerCase();
      })) return {};
  const { ticketPrice, ...amounts } = readAmounts(cleaned, source.ticketPrice);
  const details: VisitorDetails = { ...amounts, ...bookingDetails(cleaned, caption), ...packageFacts(cleaned, source.ticketPrice) };
  const doorsAt = doorsBeforeStart(cleaned, start);
  if (doorsAt) details.doorsAt = doorsAt;
  const ages = cleaned.map((line) =>
    /^(?:(?:rezervacija nema, ulaz je slobodan, )?(?:age limit|starosna granica|uzrast)\s*:?\s*|minimalna starosna granica za ulazak (\d\d) godina \()([12]\d|30)\+\)?\.?(?: \| dress code: [\p{L} ]+)?$/iu.exec(line)).filter((match) => match !== null);
  const age = ages[0];
  if (ages.length === 1 && (!age[1] || age[1] === age[2]) && Number(age[2]) >= 16) details.age = Number(age[2]);
  if (cleaned.some((line) => /^cena ulaznice ne uključuje rezervaciju stola\.?$/iu.test(line))) details.tableSeparate = true;
  if (cleaned.some((line) => /^karte mo[žz]ete kupiti online i na blagajni pozorišta[.…]*$/iu.test(line))) details.boxOffice = true;
  const inclusive = cleaned.flatMap((line) => /^cena karte: ([1-9]\d{0,3}) € [–—-] all inclusive$/iu.exec(line)?.[1] ?? []);
  if (inclusive.length === 1 && source.ticketPrice === inclusive[0] + " EUR" &&
      caption.includes(inclusive[0] + " € po osobi") && !/nije uključ|ne uključ|not included/iu.test(caption)) {
    details.admission = { amount: source.ticketPrice, unit: "person" };
    details.allInclusive = true;
  }
  return {
    ...(ticketPrice ? { ticketPrice } : {}),
    ...(Object.values(details).some(Boolean) ? { visitorDetails: details } : {}),
  };
}
