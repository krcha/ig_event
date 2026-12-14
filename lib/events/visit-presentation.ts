import type { Locale } from "../../i18n/config";
import { getVenueOperatingStatus, parseVenueHoursJson } from "../venues/venue-hours-cache";
import type { VisitAmount, VisitorDetails } from "./visitor-details";

const labels = {
  priceUnknown: ["Cena nije potvrđena", "Price unconfirmed", "Цена не подтверждена"],
  currencyUnknown: ["Valuta nije navedena", "Currency not specified", "Валюта не указана"],
  heading: ["Ulaz i rezervacije", "Admission and reservations", "Вход и бронирование"],
  person: ["po osobi", "per person", "с человека"],
  table: ["po stolu", "per table", "за стол"],
  admission: ["Ulaz", "Admission", "Вход"],
  presale: ["Pretprodaja", "Presale", "Предпродажа"],
  early: ["Rana prodaja", "Early bird", "Ранняя продажа"],
  regular: ["Redovna cena", "Regular price", "Обычная цена"],
  atDoor: ["Na ulazu", "At the door", "На входе"],
  dayAndDoor: ["Na dan događaja i na ulazu", "On the day and at the door", "В день события и на входе"],
  deposit: ["Depozit", "Deposit", "Депозит"],
  minimumSpend: ["Minimalna potrošnja", "Minimum spend", "Минимальная сумма заказа"],
  creditSnacks: ["Iznos se može iskoristiti za piće i grickalice.", "Redeemable on drinks and snacks.", "Сумму можно потратить на напитки и закуски."],
  creditFood: ["Ceo iznos se može iskoristiti za hranu i piće.", "Fully credited toward food and drinks.", "Всю сумму можно потратить на еду и напитки."],
  screening: ["Besplatna projekcija", "Free screening", "Бесплатный показ"],
  freeEntry: ["Besplatan ulaz", "Free entry", "Вход свободный"],
  conditions: ["Uslovi", "Conditions", "Условия"],
  age: ["Starosna granica", "Age limit", "Возрастное ограничение"],
  reservations: ["Rezervacije", "Reservations", "Бронирование"],
  bookOnline: ["Rezerviši onlajn", "Book online", "Забронировать онлайн"],
  bookDm: ["Rezervacije porukom na Instagramu", "Book by Instagram message", "Бронирование через сообщения в Instagram"],
  bookingRequired: ["Rezervacija je obavezna.", "Reservation required.", "Необходима бронь."],
  tableSeparate: ["Karta ne uključuje rezervaciju stola.", "Table reservation is separate.", "Бронирование стола не входит в билет."],
  boxOffice: ["Blagajna pozorišta", "Theatre box office", "Касса театра"],
  tickets: ["Ulaznice", "Tickets", "Билеты"],
  allInclusive: ["Sve uključeno", "All inclusive", "Всё включено"],
  mealIncluded: ["Cena po osobi uključuje hranu i piće.", "Price per person includes food and drinks.", "Цена за человека включает еду и напитки."],
  firstPhase: ["Prva faza do", "First tier through", "Первый этап до"],
  tableTerms: ["Uslovi za stolove", "Table conditions", "Условия для столов"],
  ifAvailable: ["Na ulazu samo ako ostane karata.", "Door sales subject to availability.", "На входе только при наличии билетов."],
  doors: ["Otvaranje vrata", "Doors open", "Открытие дверей"],
  start: ["Početak programa", "Show starts", "Начало программы"],
  closes: ["Lokal se zatvara u", "Venue closes at", "Заведение закрывается в"],
  temporarily_closed: [
    "Mesto je označeno kao privremeno zatvoreno. Proveri sa organizatorom da li se događaj održava pre kupovine ili polaska.",
    "The venue is marked as temporarily closed. Check with the organizer before buying tickets or heading out.",
    "Место отмечено как временно закрытое. Уточните у организатора, состоится ли событие, прежде чем покупать билеты или ехать.",
  ],
  permanently_closed: [
    "Mesto je označeno kao trajno zatvoreno. Proveri lokaciju sa organizatorom pre kupovine ili polaska.",
    "The venue is marked as permanently closed. Confirm the location with the organizer before buying tickets or heading out.",
    "Место отмечено как закрытое навсегда. Уточните адрес у организатора, прежде чем покупать билеты или ехать.",
  ],
  needs_review: [
    "Status mesta treba proveriti. Pre polaska se obrati organizatoru.",
    "The venue status needs confirmation. Check with the organizer before heading out.",
    "Статус места требует подтверждения. Свяжитесь с организатором перед поездкой.",
  ],
} as const;

export function visitText(locale: Locale, key: keyof typeof labels) {
  return labels[key][locale === "sr" ? 0 : locale === "en" ? 1 : 2];
}

export function visitWarning(locale: Locale, hoursJson?: string | null) {
  const status = getVenueOperatingStatus(parseVenueHoursJson(hoursJson));
  if (status) return visitText(locale, status);
}

type VisitRow = { label: string; value: string };

function formatAmount(locale: Locale, { amount, unit }: VisitAmount) {
  return unit ? amount + " " + visitText(locale, unit) : amount;
}

// Translate only complete known price descriptions. Preserve every qualifier for all others.
function priceBreakdown(locale: Locale, price: string): VisitRow[] {
  const text = (key: keyof typeof labels) => visitText(locale, key);
  const screening = /^Free screening; ([\d,.]+ RSD) reservation deposit per person, redeemable on drinks and snacks$/iu.exec(price);
  const entry = /^Free entry; reservation ([\d,.]+ RSD) per person, fully credited toward food and drinks$/iu.exec(price);
  const credit = screening ?? entry;
  if (credit) return [
    { label: text("admission"), value: text(screening ? "screening" : "freeEntry") },
    { label: text(screening ? "deposit" : "reservations"), value: credit[1] + " " + text("person") + " · " + text(screening ? "creditSnacks" : "creditFood") },
  ];
  const [tickets, terms, extra] = price.split(/\. Reservation conditions: /iu);
  const prices = tickets.split(/\s*;\s*|\s+\/\s+/u);
  if (extra !== undefined) return [];
  if (prices.length < 2 || prices.length > 8 || prices.some((part) => !/\d\s*(?:rsd|din(?:ara)?|eur|€)/iu.test(part))) return [];
  const rows: VisitRow[] = prices.map((part) => {
    const tier = /^(?:(presale|pretprodaja|na ulazu|at the door)\s*:?\s*)?(\d+(?:[,.]\d{3})? (?:RSD|dinara|EUR|€))(?:\s+(?:[—–-] )?(presale|pretprodaja|early bird|regular|at the door|at the entrance|na ulazu|on the day and at the door))?$/iu.exec(part);
    if (tier && Boolean(tier[1]) !== Boolean(tier[3])) {
      const kind = (tier[1] ?? tier[3]).toLowerCase();
      const label = kind === "early bird" ? "early" : kind === "regular" ? "regular" :
        kind === "on the day and at the door" ? "dayAndDoor" :
        kind === "presale" || kind === "pretprodaja" ? "presale" : "atDoor";
      return { label: text(label), value: tier[2] };
    }
    return { label: text("tickets"), value: part };
  });
  if (terms) rows.push({ label: text("tableTerms"), value: terms });
  return rows;
}

export function describeVisit(locale: Locale, rawPrice?: string, details?: VisitorDetails) {
  const text = (key: keyof typeof labels) => visitText(locale, key);
  const price = rawPrice?.trim();
  const knownPrice = price && !/^(?:tbd|n\/a|unknown|rsd|din(?:ara)?|eur|€|[-–—])$/iu.test(price) ? price : undefined;
  const rows = knownPrice ? priceBreakdown(locale, knownPrice) : [];
  const breakdown = rows.length > 0;
  let chip = breakdown ? undefined : knownPrice;
  if (chip && details?.admission?.amount === chip) chip = formatAmount(locale, details.admission);
  if (chip && details?.allInclusive) chip += " · " + text("allInclusive");
  if (chip && /^\d+(?:\s*[-–/]\s*\d+)*$/u.test(chip) && chip !== "0") chip += " · " + text("currencyUnknown");
  if (details?.firstPhaseThrough) rows.unshift({ label: text("firstPhase"), value: details.firstPhaseThrough });
  if (details?.limitedDoorSales) rows.push({ label: text("conditions"), value: text("ifAvailable") });
  if (details?.mealIncluded) rows.push({ label: text("conditions"), value: text("mealIncluded") });
  if (details?.deposit) rows.push({ label: text("deposit"), value: formatAmount(locale, details.deposit) });
  if (details?.minimumSpend) rows.push({ label: text("minimumSpend"), value: formatAmount(locale, details.minimumSpend) });
  if (details?.age) rows.push({ label: text("age"), value: details.age + "+" });
  if (details?.boxOffice) rows.push({ label: text("tickets"), value: text("boxOffice") });
  if (details?.bookingRequired) rows.push({ label: text("reservations"), value: text("bookingRequired") });
  if (details?.tableSeparate) rows.push({ label: text("conditions"), value: text("tableSeparate") });
  if (details?.tableTerms) rows.push({ label: text("tableTerms"), value: details.tableTerms.join(" · ") });
  return { chip, rows, priceUnknown: !knownPrice };
}
