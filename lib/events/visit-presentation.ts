import type { Locale } from "../../i18n/config";
import { getVenueOperatingStatus, parseVenueHoursJson } from "../venues/venue-hours-cache";
import type { VisitAmount, VisitorDetails } from "./visitor-details";

const labels = {
  priceUnknown: { sr: "Cena nije potvrđena", en: "Price unconfirmed", ru: "Цена не подтверждена", de: "Preis unbestätigt", fr: "Prix non confirmé", es: "Precio sin confirmar", it: "Prezzo non confermato" },
  currencyUnknown: { sr: "Valuta nije navedena", en: "Currency not specified", ru: "Валюта не указана", de: "Währung nicht angegeben", fr: "Devise non précisée", es: "Moneda sin indicar", it: "Valuta non indicata" },
  heading: { sr: "Ulaz i rezervacije", en: "Admission and reservations", ru: "Вход и бронирование", de: "Eintritt und Reservierungen", fr: "Entrée et réservations", es: "Entrada y reservas", it: "Ingresso e prenotazioni" },
  person: { sr: "po osobi", en: "per person", ru: "с человека", de: "pro Person", fr: "par personne", es: "por persona", it: "a persona" },
  table: { sr: "po stolu", en: "per table", ru: "за стол", de: "pro Tisch", fr: "par table", es: "por mesa", it: "a tavolo" },
  admission: { sr: "Ulaz", en: "Admission", ru: "Вход", de: "Eintritt", fr: "Entrée", es: "Entrada", it: "Ingresso" },
  presale: { sr: "Pretprodaja", en: "Presale", ru: "Предпродажа", de: "Vorverkauf", fr: "Prévente", es: "Venta anticipada", it: "Prevendita" },
  early: { sr: "Rana prodaja", en: "Early bird", ru: "Ранняя продажа", de: "Frühbucher", fr: "Tarif anticipé", es: "Venta inicial", it: "Offerta lancio" },
  regular: { sr: "Redovna cena", en: "Regular price", ru: "Обычная цена", de: "Normalpreis", fr: "Tarif normal", es: "Precio normal", it: "Prezzo normale" },
  atDoor: { sr: "Na ulazu", en: "At the door", ru: "На входе", de: "Abendkasse", fr: "Sur place", es: "En puerta", it: "All’ingresso" },
  dayAndDoor: { sr: "Na dan događaja i na ulazu", en: "On the day and at the door", ru: "В день события и на входе", de: "Am Veranstaltungstag und an der Kasse", fr: "Le jour même et sur place", es: "El mismo día y en puerta", it: "Il giorno stesso e all’ingresso" },
  deposit: { sr: "Depozit", en: "Deposit", ru: "Депозит", de: "Anzahlung", fr: "Acompte", es: "Depósito", it: "Caparra" },
  minimumSpend: { sr: "Minimalna potrošnja", en: "Minimum spend", ru: "Минимальная сумма заказа", de: "Mindestverzehr", fr: "Consommation minimale", es: "Consumo mínimo", it: "Consumo minimo" },
  creditSnacks: {
    sr: "Iznos se može iskoristiti za piće i grickalice.",
    en: "Redeemable on drinks and snacks.",
    ru: "Сумму можно потратить на напитки и закуски.",
    de: "Für Getränke und Snacks einlösbar.",
    fr: "Déductible des boissons et encas.",
    es: "Canjeable por bebidas y aperitivos.",
    it: "Utilizzabile per bevande e spuntini.",
  },
  creditFood: {
    sr: "Ceo iznos se može iskoristiti za hranu i piće.",
    en: "Fully credited toward food and drinks.",
    ru: "Всю сумму можно потратить на еду и напитки.",
    de: "Vollständig auf Essen und Getränke anrechenbar.",
    fr: "Entièrement déductible des repas et boissons.",
    es: "Se descuenta íntegramente de la comida y bebida.",
    it: "Interamente utilizzabile per cibo e bevande.",
  },
  screening: { sr: "Besplatna projekcija", en: "Free screening", ru: "Бесплатный показ", de: "Kostenlose Vorführung", fr: "Projection gratuite", es: "Proyección gratis", it: "Proiezione gratuita" },
  freeEntry: { sr: "Besplatan ulaz", en: "Free entry", ru: "Вход свободный", de: "Eintritt frei", fr: "Entrée libre", es: "Entrada gratis", it: "Ingresso gratuito" },
  conditions: { sr: "Uslovi", en: "Conditions", ru: "Условия", de: "Bedingungen", fr: "Conditions", es: "Condiciones", it: "Condizioni" },
  age: { sr: "Starosna granica", en: "Age limit", ru: "Возрастное ограничение", de: "Altersgrenze", fr: "Limite d’âge", es: "Límite de edad", it: "Limite di età" },
  reservations: { sr: "Rezervacije", en: "Reservations", ru: "Бронирование", de: "Reservierungen", fr: "Réservations", es: "Reservas", it: "Prenotazioni" },
  bookOnline: { sr: "Rezerviši onlajn", en: "Book online", ru: "Забронировать онлайн", de: "Online buchen", fr: "Réserver en ligne", es: "Reservar en línea", it: "Prenota online" },
  bookDm: { sr: "Rezervacije porukom na Instagramu", en: "Book by Instagram message", ru: "Бронирование через сообщения в Instagram", de: "Per Instagram-Nachricht buchen", fr: "Réserver par message Instagram", es: "Reservar por mensaje de Instagram", it: "Prenota via messaggio su Instagram" },
  bookingRequired: { sr: "Rezervacija je obavezna.", en: "Reservation required.", ru: "Необходима бронь.", de: "Reservierung erforderlich.", fr: "Réservation obligatoire.", es: "Reserva obligatoria.", it: "Prenotazione obbligatoria." },
  tableSeparate: { sr: "Karta ne uključuje rezervaciju stola.", en: "Table reservation is separate.", ru: "Бронирование стола не входит в билет.", de: "Tischreservierung separat.", fr: "Table à réserver séparément.", es: "La mesa se reserva por separado.", it: "Il tavolo va prenotato a parte." },
  boxOffice: { sr: "Blagajna pozorišta", en: "Theatre box office", ru: "Касса театра", de: "Theaterkasse", fr: "Billetterie du théâtre", es: "Taquilla del teatro", it: "Biglietteria del teatro" },
  tickets: { sr: "Ulaznice", en: "Tickets", ru: "Билеты", de: "Tickets", fr: "Billets", es: "Entradas", it: "Biglietti" },
  allInclusive: { sr: "Sve uključeno", en: "All inclusive", ru: "Всё включено", de: "Alles inklusive", fr: "Tout compris", es: "Todo incluido", it: "Tutto incluso" },
  mealIncluded: {
    sr: "Cena po osobi uključuje hranu i piće.",
    en: "Price per person includes food and drinks.",
    ru: "Цена за человека включает еду и напитки.",
    de: "Preis pro Person inkl. Essen und Getränke.",
    fr: "Repas et boissons inclus dans le prix par personne.",
    es: "El precio por persona incluye comida y bebida.",
    it: "Il prezzo a persona include cibo e bevande.",
  },
  firstPhase: { sr: "Prva faza do", en: "First tier through", ru: "Первый этап до", de: "Erste Preisstufe bis", fr: "Premier tarif jusqu’au", es: "Primera tarifa hasta", it: "Prima fascia fino al" },
  tableTerms: { sr: "Uslovi za stolove", en: "Table conditions", ru: "Условия для столов", de: "Tischbedingungen", fr: "Conditions pour les tables", es: "Condiciones de las mesas", it: "Condizioni per i tavoli" },
  ifAvailable: { sr: "Na ulazu samo ako ostane karata.", en: "Door sales subject to availability.", ru: "На входе только при наличии билетов.", de: "Abendkasse nur nach Verfügbarkeit.", fr: "Vente sur place selon disponibilité.", es: "Venta en puerta según disponibilidad.", it: "Vendita all’ingresso salvo esaurimento." },
  doors: { sr: "Otvaranje vrata", en: "Doors open", ru: "Открытие дверей", de: "Einlass", fr: "Ouverture des portes", es: "Apertura de puertas", it: "Apertura porte" },
  start: { sr: "Početak programa", en: "Show starts", ru: "Начало программы", de: "Programmbeginn", fr: "Début du spectacle", es: "Inicio del espectáculo", it: "Inizio spettacolo" },
  closes: { sr: "Lokal se zatvara u", en: "Venue closes at", ru: "Заведение закрывается в", de: "Schließung um", fr: "Fermeture à", es: "Cierre a las", it: "Chiusura alle" },
  temporarily_closed: {
    sr: "Mesto je označeno kao privremeno zatvoreno. Proveri sa organizatorom da li se događaj održava pre kupovine ili polaska.",
    en: "The venue is marked as temporarily closed. Check with the organizer before buying tickets or heading out.",
    ru: "Место отмечено как временно закрытое. Уточните у организатора, состоится ли событие, прежде чем покупать билеты или ехать.",
    de: "Als vorübergehend geschlossen markiert. Frag vor Ticketkauf oder Abfahrt beim Veranstalter nach.",
    fr: "Lieu indiqué comme temporairement fermé. Vérifie auprès de l’organisateur avant d’acheter un billet ou de partir.",
    es: "El local figura como cerrado temporalmente. Consulta al organizador antes de comprar entradas o salir.",
    it: "Il locale risulta temporaneamente chiuso. Contatta l’organizzatore prima di acquistare biglietti o partire.",
  },
  permanently_closed: {
    sr: "Mesto je označeno kao trajno zatvoreno. Proveri lokaciju sa organizatorom pre kupovine ili polaska.",
    en: "The venue is marked as permanently closed. Confirm the location with the organizer before buying tickets or heading out.",
    ru: "Место отмечено как закрытое навсегда. Уточните адрес у организатора, прежде чем покупать билеты или ехать.",
    de: "Als dauerhaft geschlossen markiert. Bestätige die Adresse vor Ticketkauf oder Abfahrt beim Veranstalter.",
    fr: "Lieu indiqué comme définitivement fermé. Confirme l’adresse avec l’organisateur avant d’acheter un billet ou de partir.",
    es: "El local figura como cerrado definitivamente. Confirma la dirección con el organizador antes de comprar entradas o salir.",
    it: "Il locale risulta chiuso definitivamente. Verifica l’indirizzo con l’organizzatore prima di acquistare biglietti o partire.",
  },
  needs_review: {
    sr: "Status mesta treba proveriti. Pre polaska se obrati organizatoru.",
    en: "The venue status needs confirmation. Check with the organizer before heading out.",
    ru: "Статус места требует подтверждения. Свяжитесь с организатором перед поездкой.",
    de: "Status unbestätigt. Frag vor dem Aufbruch beim Veranstalter nach.",
    fr: "Statut du lieu à confirmer. Contacte l’organisateur avant de partir.",
    es: "Estado del local por confirmar. Consulta al organizador antes de salir.",
    it: "Stato del locale da confermare. Contatta l’organizzatore prima di partire.",
  },
} as const;

export function visitText(locale: Locale, key: keyof typeof labels) {
  return labels[key][locale];
}

export function visitWarning(locale: Locale, hoursJson?: string | null) {
  const status = getVenueOperatingStatus(parseVenueHoursJson(hoursJson));
  if (status) return visitText(locale, status);
}

type VisitRow = { label: string; value: string };

function formatAmount(locale: Locale, { amount, unit }: VisitAmount) {
  return unit ? amount + " " + visitText(locale, unit) : amount;
}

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
