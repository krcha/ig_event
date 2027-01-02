import { toSearchableText } from "../domain/venues/normalization.ts";
import { printedDayLists } from "./printed-day-lists.ts";

// Full words only. A prefix match would read "02.01. Novi početak" as
// January 2 and November 1. Exclude clock times from the word-date parser.
const monthNames = [
  "jan januar januara januaru january", "feb februar februara februaru february", "mar mart marta martu march",
  "apr april aprila aprilu", "maj maja maju may", "jun juna junu june", "jul jula julu july",
  "avg avgust avgusta avgustu aug august", "sep sept septembar septembra septembru september",
  "okt oktobar oktobra oktobru oct october", "nov novembar novembra novembru november",
  "dec decembar decembra decembru december",
];
const months = new Map(monthNames.flatMap((words, index) => words.split(" ").map(word => [word, index + 1] as const)));
const month = [...months.keys()].join("|");
const names = new RegExp("\\b(\\d{1,2}) (" + month + ")(?: (20\\d\\d))?\\b", "g");
const reversed = new RegExp("\\b(" + month + ") (\\d{1,2})(?:st|nd|rd|th)?(?: (20\\d\\d))?\\b", "g");

// Only literal calendar dates, never an inferred weekday, time, or relative offset.
export function programmeDates(text: string, year: number) {
  const found = new Set<string>();
  function add(day: string, month: number, explicitYear?: string) {
    if (Number(day) < 1 || Number(day) > 31 || month < 1 || month > 12) return;
    if (new Date(Date.UTC(Number(explicitYear || year), month - 1, Number(day))).getUTCMonth() !== month - 1) return;
    found.add([explicitYear || String(year), String(month).padStart(2, "0"), day.padStart(2, "0")].join("-"));
  }
  for (const match of text.matchAll(/\b(20\d\d)-(\d{2})-(\d{2})\b/g)) add(match[3], Number(match[2]), match[1]);
  for (const match of text.matchAll(/(?<![\d.:/])(\d{1,2})[./]\s*(\d{1,2})(?:[./]\s*(20\d{2}))?(?!\d|[hч])/giu)) {
    add(match[1], Number(match[2]), match[3]);
  }
  const value = toSearchableText(text.replace(/\b(?:[01]?\d|2[0-3]):[0-5]\d(?:h)?\b/gi, " time ").replace(/января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря/giu,
    word => ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"][
      "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(" ").indexOf(word.toLowerCase())
    ]));
  const index = (s: string) => months.get(s) ?? 0;
  // Preserve punctuation until the dates in lists such as "11, 13. i 15.
  // januara" have been read. Do not expand intervening days or times.
  for (const list of printedDayLists(text)) {
    const printedYear = list.year?.length === 2 ? "20" + list.year : list.year;
    for (const day of list.days) add(day, index(toSearchableText(list.month)), printedYear);
  }
  for (const match of value.matchAll(names)) add(match[1], index(match[2]), match[3]);
  for (const match of value.matchAll(reversed)) add(match[2], index(match[1]), match[3]);
  return found;
}

// An archive can contain a complete poster, including the old date. A mixed
// recap with an invitation still needs ordinary, row-specific verification.
export function retrospectiveOnly(caption: string) {
  const text = toSearchableText(caption);
  if (!/\b(?:aftermovie|throwback|tbt|recap|photo dump|kako (?:nam )?je bilo|bilo nam je|hvala svima koji (?:su|ste) (?:dosli|bili)|hvala sto ste bili|sinoc smo|memories from|thanks for coming)\b/.test(text)) return false;
  return !/\b(?:vidimo se|sledec\w+|naredn\w+|predstojec\w+|veceras|sutra|ulaznic\w+|karte za|rezerv\w+|najavljujemo|zakaz\w+|ovog|ce nas|nastupa|save the date|see you|next|coming up|join us|tonight|tomorrow|tickets|book now|new date)\b/.test(text);
}

export function programmeNotice(caption: string) {
  const text = toSearchableText(caption);
  if (/\b(?:ako|ukoliko|mozda|u slucaju|if|unless|might|maybe|may be|could be|rumou?rs?|glasine|misli\w* da|da li|nije istina)\b.{0,100}\b(?:otkaz\w*|odloz\w*|cancel\w*|postpon\w*)\b/.test(text)) return;
  if (!text || /\b(?:nije|nisu|nece|nece biti|ne|nije tacno da je|not|never|wasnt|isnt|bez|ako|ukoliko|if|unless|moguc\w*|mozda|zasto|da li) (?:se |biti |je |ce )?(?:otkaz\w*|odloz\w*|cancel\w*|postpon\w*)\b/.test(text) ||
      /[?]/.test(caption) || /\b(?:otkazivanje|otkazivanja|otkazi|otkazane rezervacije|otkazao|otkazala|otkazali|otkazuje nastup|cancellation policy|cancelled flights?|sold out|rasprodat\w*|giveaway|aftermovie|tbt|throwback|prosle godine|last year)\b/.test(text)) return;
  const action = /\b(?:otkazan[ao]?|otkazuje se|otkazujemo|se otkazuje|nece (?:biti odrzan[ao]?|se odrzati)|cancelled|canceled|odlozen[ao]?|odlaze se|se odlaze|odlazemo|postponed)\b/;
  const found = text.match(action);
  if (!found || found.index === undefined) return;
  const near = text.slice(Math.max(0, found.index - 58), found.index + found[0].length + 48);
  if (/\b(?:rezervacij\w*|del[ao]|deo programa|gostovanj\w*|let|leta|prevoz|prob[ae]|flight|booking|reservation\w*|support act|afterparty|meet and greet|warm up|prodaj\w*|sale|pretprodaj\w*|dj set|jedan od|pojedin\w*)\b/.test(near)) return;
  const subject = /\b(?:koncert|dogadjaj|dogadaj|predstava|projekcija|nastup|zur[kc]a|festival|radionica|program|koncerta|predstavu|zurku|dogadjaja|concert|event|show|performance|screening|party)\b/;
  const headline = /^(?:otkazano|odlozeno|cancelled|canceled|postponed)\b/.test(text);
  const footer = text.length <= 140 && /\b(?:otkazano|odlozeno|cancelled|canceled|postponed)$/.test(text) &&
    programmeDates(caption, 2000).size === 1;
  if (!subject.test(near) && !headline && !footer) return;
  if (/\b(?:ipak|nije otkazan|odrzace se|novi datum|new date|rescheduled|new venue|nova lokacija|as planned|still on|potvrdjen\w*)\b/.test(text)) return;
  return /odlo|postpon/.test(found[0]) ? "reviewed_venue_postponement" as const : "reviewed_venue_cancellation" as const;
}

export type ProgrammeAmendment = {
  postedAt: number;
  artists?: string[];
  start?: string;
  quote?: string;
  price?: string;
};

// Updates can be plain text without an extractable standalone event. Restrict
// patches to a literal labelled correction, one price and/or one start.
export function programmeAmendment(caption: string, postedAt: number): ProgrammeAmendment | undefined {
  const text = toSearchableText(caption);
  if (!Number.isFinite(postedAt) || caption.length > 1600 || /[?]/u.test(caption) ||
    /\b(?:ne|nije|ako|not|if|maybe|samo|povracaj|refund|recap|otkaz\w*|odloz\w*|cancel\w*|postpon\w*|rasprodat\w*|sold out|giveaway|konkurs|poklanjamo|new date|novi datum|vip|pretprodaj\w*|presale|before|early bird|na ulazu|za sto|po osobi|rezervacij\w*|doors|vrata|otvaranje|afterparty|dodatn\w* termin\w*)\b/.test(text)) return;
  if (/\b(?:ili|or|unless|moguc\w*|mozda|ukoliko|pojedin\w*|razlicit\w*|do ponoci|ranije|kasnije|earlier|later|po grupi|nova lokacija)\b/.test(text)) return;
  const literal = caption.normalize("NFKC");
  // Keep character offsets for the audit quote and punctuation for prices
  // and hours. The Serbian labels below only use single-letter equivalents.
  const value = literal.replace(/[čćšž\u0400-\u04ff]/giu, ch => {
    const letter = toSearchableText(ch);
    return letter.length === 1 ? letter : ch;
  });
  const start = [...value.matchAll(/\b(?:novi pocetak|novi start|nova satnica|pocetak (?:je )?pomeren na|pomeramo pocetak na|new start(?: time)?|updated start(?: time)?)\s*[:–—-]?\s*(?:(?:je u|je|u|at)\s+)?([01]?\d|2[0-3])(?::([0-5]\d)(?:\s*(?:h|c(?:asova)?))?|\s*(?:h|c(?:asova)?))(?![\p{L}\d:-])/giu)];
  const ticket = [...value.matchAll(/\b(?:nova cena (?:karte|ulaznice|ulaza)|cena (?:karte|ulaznice|ulaza) (?:je )?(?:sada|od sada)|new ticket price)\s*[:–—-]?\s*(?:je\s+)?([1-9]\d{0,4}|[1-9]\d?[. ]\d{3})\s*(rsd|din\.?|eur|€)(?!\p{L})/giu)];
  if (start.length > 1 || ticket.length > 1 || !start.length && !ticket.length ||
    start.length && (/\d\s*(?:h|c|:\d\d)\s*[-–—/]\s*\d/iu.test(value) ||
      (value.match(/\b(?:[01]?\d|2[0-3])(?::[0-5]\d|\s*(?:h|c(?:asova)?)\b)/giu)?.length ?? 0) !== 1) ||
    ticket.length && (value.match(/(?:rsd|din\b|eur|€)/giu)?.length !== 1 || /\d\s*(?:–|—|-|\/)\s*\d+\s*(?:rsd|din|eur|€)/iu.test(value))) return;
  return {
    postedAt,
    ...(start.length ? { start: start[0][1].padStart(2, "0") + ":" + (start[0][2] ?? "00"),
      quote: literal.slice(start[0].index, start[0].index! + start[0][0].length) } : {}),
    ...(ticket.length ? { price: ticket[0][1].replace(/[. ]/g, "") + (/rsd|din/i.test(ticket[0][2]) ? " RSD" : " EUR") } : {}),
  };
}
