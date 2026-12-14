import { getConfirmedEventSchemaFacts, readEventEvidenceRecord } from "./confirmed-event-schema-facts";
import { normalizeEventTime } from "./event-time";
import { readPersistedSourceOccurrenceBinding } from "./source-occurrence-representation";
import { readVisitorDetails } from "./visitor-details";
import type { MusicGenre } from "../taxonomy/event-discovery";

type Source = Parameters<typeof getConfirmedEventSchemaFacts>[0] & {
  artists: readonly string[];
  dateEvidenceText?: string;
  sourceCaption?: string;
  ticketPrice?: string;
};

const ticketPath = /^https:\/\/(?:(?:www\.)?tickets\.rs\/event\/[A-Za-z0-9][A-Za-z0-9_-]{2,140}|new\.gigstix\.com\/event\/[A-Za-z0-9][A-Za-z0-9_-]{2,140}|ra\.co\/events\/[1-9]\d{3,10}|app\.bilet\.rs\/show\/[1-9]\d{1,9})\/?$/u;
const unsafeNotice = /sold[\s-]*out|rasprodat|распродат|cancel[le]|postpon|reschedul|relocat|otkazan|отказан|odložen|odlozen|одложен|promena|промена|pomer[ae]|помер[ае]|перен[её]с|отмен[её]|new (?:venue|date|time)|nov[iao] (?:termin|datum|lokacija)|(?:[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069])/iu;
const priceLine = /^(?:cena (?:ulaznice|karte)|ulaz(?:nica)?|karta|ticket(?: price)?|entry|улаз(?:ница)?|цена билета)\s*:\s*([1-9]\d{1,4}|[1-9]\d?\.\d{3})\s*(?:rsd|din\.?|дин\.?|рсд)$/iu;
const freeLine = /^(?:ulaz (?:besplatan|slobodan)|besplatan ulaz|free (?:entry|admission)|улаз бесплатан)[.!]?$/iu;
const ticketLine = /^(?:tickets?|ulaznice|karte|улазнице|карте|билеты)\s*:\s*(\S+)$/iu;
const biletNotice = /^(?:ulaznice|karte) su (?:već )?dostupne on-?line preko bilet\.rs servisa\.?$/iu;
const programmeLine = /^(?:program(?:me)?|show|concert|koncert|nastup|програм|концерт|наступ)\s*:\s*((?:[01]\d|2[0-3])(?::[0-5]\d|h))\s*[-–—]\s*((?:[01]\d|2[0-3])(?::[0-5]\d|h))$/iu;
const genreLabels = new Map<string, MusicGenre>([
  ["techno", "techno"], ["tehno", "techno"], ["house", "house"], ["trance", "trance"],
  ["rock", "rock"], ["rok", "rock"], ["pop", "pop"], ["hip-hop", "hip-hop"],
  ["jazz", "jazz-blues"], ["džez", "jazz-blues"], ["џез", "jazz-blues"], ["blues", "jazz-blues"],
  ["ambient", "ambient"], ["drum & bass", "drum-and-bass"],
]);

function isBoundCaption(row: Source, facts: Record<string, unknown>) {
  const binding = readPersistedSourceOccurrenceBinding(facts);
  return Boolean(getConfirmedEventSchemaFacts(row, row.venueId) &&
    binding && binding.time === row.time && JSON.stringify(binding.artists) === JSON.stringify(row.artists) &&
    facts.sourceGroundingSourceCaption === row.sourceCaption?.trim() &&
    facts.sourceOccurrenceAmbiguousProvenance !== true &&
    (!Array.isArray(facts.sourceConflictFields) || !facts.sourceConflictFields.length) &&
    facts.extractionContractVersion === "event_evidence_v2" && facts.structuredEvidenceVerified === true &&
    facts.identityEvidenceVerified === true && facts.materialSourceConflictCount === 0 &&
    facts.dateRangeExpanded !== true &&
    facts.sourceOccurrencePlanUnverified !== true && facts.sourceConflictProvisionalStart === undefined &&
    row.sourceCaption?.trim() && row.sourceCaption.length <= 5000 && !unsafeNotice.test(row.sourceCaption));
}

export function isBoundDetailSource(row: Source) {
  const facts = readEventEvidenceRecord(row.normalizedFieldsJson);
  return facts.splitEventTotal === 1 && facts.multiEventSplitDetected !== true && isBoundCaption(row, facts);
}

function cleanLine(line: string) {
  return line.trim().replace(/^[🎟🎫🎧📅🥂🎆🎵⏰🏷⚫]\ufe0f?\s*/u, "");
}

const unsafeSeller = /scam|prevar[ae]|fake|invalid|do not buy|ne kupujte|не купујте|превара|ne važe|ne vaze|povraćaj|refund|obustav|nije u prodaji|nisu dostupne|(?:nisu|nema|nema više) (?:u prodaji|karata|ulaznica)|prodaja (?:je )?završena/iu;

// A named outlet is useful even when the organiser supplied no event URL.
// Return only fixed labels. Never turn a handle or a bare domain into a link.
function readTicketSeller(lines: readonly string[]) {
  const sellers = new Set<string>();
  const sales = lines.map((line) => line.normalize("NFKC").replace(/\s+/gu, " ").trim()).filter(Boolean);
  for (const [i, line] of sales.entries()) {
    if (/^(?:ulaznice|karte|tickets?)(?::\s*| (?:su )?(?:u prodaji |dostupne )(?:preko|putem|na) )(?:www\.|@)?tickets\.rs\.?$/iu.test(line) ||
        /^ulaznice (?:su )?(?:u prodaji|dostupne) na svim ticket vision prodajnim mestima, kao i putem sajta www\.tickets\.rs\.?$/iu.test(line) ||
        /^ulaznice za koncert biće u prodaji od \d{1,2}\. \p{L}+, na prodajnim mestima i onlajn putem @tickets\.rs\.?$/iu.test(line)) {
      sellers.add("Tickets.rs");
    }
    if (/^(?:ulaznice|karte)(?: za koncert)? (?:su )?u prodaji na (?:mtsdvorana\.rs i (?:na )?blagajni|blagajni i sajtu) mts dvorane\.?$/iu.test(line)) {
      sellers.add("mts Dvorana");
    }
    if (/^ulaznice za događaj obezbedite putem (?:besplatne )?aplikacije efinity, putem sajta www\.efinity\.rs i na svim prodajnim mestima\.?$/iu.test(line) ||
        (/^ulaznice(?: dostupne putem)?:$/iu.test(sales[i - 1] ?? "") &&
         /^(?:👉\p{Emoji_Modifier}? )?🌐?(?:www\.)?efinity\.rs(?: ili (?:putem )?efinity app)?$/iu.test(line)) ||
        (/^ulaznice za koncert [^!?]{1,100} dostupne su putem platforme$/iu.test(sales[i - 1] ?? "") &&
         /^efinity\.rs\.?$/iu.test(line))) {
      sellers.add("eFinity");
    }
  }
  return sellers.size === 1 ? [...sellers][0] : undefined;
}

function paidAdmission(line: string) {
  const amount = priceLine.exec(line)?.[1];
  return amount ? amount.replace(".", "") + " RSD" : undefined;
}

// A schedule may advertise different prices on the same date. Require a complete
// local caption block for every entry before accepting its own admission line.
export function readSplitSessionPrice(row: Source) {
  if (row.ticketPrice || !row.sourceCaption || row.dateEvidenceSource !== "caption" ||
      !row.dateEvidenceText || !row.timeEvidenceText || row.timeSource !== "schedule_entry" ||
      row.artists.length !== 1) return;
  const facts = readEventEvidenceRecord(row.normalizedFieldsJson);
  if (facts.multiEventSplitDetected !== true || facts.splitSource !== "poster_schedule" ||
      typeof facts.splitEventTotal !== "number" || facts.splitEventTotal < 2 ||
      facts.splitEventTotal > 8 || facts.splitEventTotal !== facts.multiEventSplitCount ||
      typeof facts.splitEventIndex !== "number" || facts.rowSourceText !== facts.splitSourceLine ||
      !isBoundCaption(row, facts) || !getConfirmedEventSchemaFacts(row, row.venueId)?.time ||
      unsafeSeller.test(row.sourceCaption) ||
      /pretprodaj|presale|early bird|vip|guest ?list|donaci|na ulazu|at the door|popust|discount|samo za|uz uslov|members only/iu.test(row.sourceCaption)) return;
  const blocks = row.sourceCaption.split(/\r?\n\s*\r?\n/u)
    .map((block) => block.split(/\r?\n/u).map(cleanLine))
    .filter((lines) => lines.some((line) => freeLine.test(line) || paidAdmission(line)));
  if (blocks.length !== facts.splitEventTotal ||
      blocks.some((lines) => lines.length !== 4 || !lines[1].includes(" | ") ||
        !lines[0] || !lines[2] || !(freeLine.test(lines[3]) || paidAdmission(lines[3]))) ||
      new Set(blocks.map(([title]) => title)).size !== blocks.length ||
      (row.sourceCaption.match(/rsd|din\b|дин|рсд|eur|€|\$/giu)?.length ?? 0) !==
        blocks.filter((lines) => paidAdmission(lines[3])).length) return;
  const block = blocks[facts.splitEventIndex - 1];
  if (!block || block[0] !== row.title || block[2] !== row.artists[0] ||
      !block[1].startsWith(row.dateEvidenceText + " | ") ||
      block.slice(0, 3).join(" | ") !== facts.rowSourceText) return;
  const slot = block[1].slice(row.dateEvidenceText.length + 3);
  const advertised = normalizeEventTime(slot);
  const scheduled = normalizeEventTime(row.time);
  if (!slot.includes(row.timeEvidenceText) || advertised.startLabel !== scheduled.startLabel ||
      advertised.endLabel !== scheduled.endLabel) return;
  return freeLine.test(block[3]) ? "Free" : paidAdmission(block[3]);
}

function toMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

const instrument = /^(?:klavir|piano|kontrabas|bass?|(?:bas[ -]|solo[ -]|bariton[ -])?gitara|guitar|bubnjevi|drums|(?:prateći )?vokal|vocals?|saksofon|saxophone|sintisajzer|sekvencer|ritam-mašina|violina|truba|flauta|perkusije)$/iu;

function artistRoleCredits(artists: readonly string[], lines: readonly string[]) {
  if (!artists.length || artists.length > 32) return;
  const roles = new Map<string, string>();
  const add = (name: string, role: string) => {
    if (artists.includes(name)) roles.set(name, roles.has(name) && roles.get(name) !== role ? "" : role);
  };
  for (const line of lines) {
    const member = /^(?:•\s*)?([^:–—]{1,96}?)\s*(?::|[–—])\s*([^()]{1,100}?)(?:\s*\([^()]+\))?\.?$/u.exec(line);
    if (member && member[2].split(/,\s*|\s+i\s+/u).every((role) => instrument.test(role))) {
      add(member[1], member[2]);
    }
    const band = artists.find((name) => line.startsWith(name + " čine "));
    if (band) {
      const lineup = line.slice(band.length + " čine ".length);
      for (const part of lineup.split(/,\s*|\s+i\s+/u)) {
        const pair = /^([^()]+) \(([^()]+)\)\.?$/u.exec(part);
        if (!pair || !instrument.test(pair[2])) break;
        add(pair[1], pair[2]);
      }
    }
    const conductor = /(?:^|[.!?]\s+)Conducted by ([^.!?]{2,96})\.?$/iu.exec(line);
    if (conductor) add(conductor[1], "dirigent");
  }
  if (roles.size && ![...roles.values()].includes("")) {
    return artists.map((name) => roles.has(name) ? name + " (" + roles.get(name) + ")" : name);
  }
}

export function readSourceDetails(primary: Source, others: readonly Source[] = []) {
  const sources = [primary, ...others];
  if (sources.length > 4 || !sources.every((row) => isBoundDetailSource(row) &&
      row.venueId === primary.venueId && row.date === primary.date && row.title === primary.title &&
      row.venue === primary.venue && row.time === primary.time &&
      JSON.stringify(row.artists) === JSON.stringify(primary.artists))) return {};
  const caption = sources.map((row) => row.sourceCaption).join("\n");
  const lines = caption.split(/\r?\n/u).map(cleanLine);
  const urls = sources.flatMap((source) => {
    const local = (source.sourceCaption ?? "").split(/\r?\n/u).map(cleanLine).filter(Boolean);
    return local.flatMap((line, i) => {
      if (i && biletNotice.test(local[i - 1]) && line.startsWith("https://app.bilet.rs/")) return [line];
      return ticketLine.exec(line)?.[1] ?? [];
    });
  });
  const ticketUrl = urls.length === 1 && ticketPath.test(urls[0]) &&
    caption.match(/https?:\/\/|www\.(?!tickets\.rs)/giu)?.length === 1 &&
    !unsafeSeller.test(caption)
    ? urls[0] : undefined;
  const ticketSeller = sources.length === 1 && !ticketUrl &&
    !unsafeSeller.test(caption) && !/https?:\/\//iu.test(caption)
    ? readTicketSeller(lines) : undefined;
  const prices = lines.flatMap((line) => paidAdmission(line) ?? []);
  const ticketPrice = sources.length > 1 && prices.length === 1 && !sources.some((row) => row.ticketPrice) &&
    caption.match(/rsd|din\b|дин|рсд|eur|€|\$/giu)?.length === 1 &&
    !/free|besplat|бесплат|pretprodaj|na ulazu|early bird|presale|donaci|vip|slobodan|guestlist|guest list|at the door/iu.test(caption)
    ? prices[0] : undefined;
  const genres = lines.flatMap((line) => /^(?:genre|music genre|žanr|zanr|жанр)\s*:\s*(.+)$/iu.exec(line)?.[1].toLowerCase() ?? []);
  const genre = genres.length === 1 ? genreLabels.get(genres[0]) : undefined;
  const credits = lines.flatMap((line) => {
    const billed = /^(?:lineup|nastupa|performer|наступа)\s*:\s*([^@()]+?)\s+\((@[a-z0-9._]{1,30})\)$/iu.exec(line);
    return billed && primary.artists.includes(billed[1]) && !primary.artists.includes(billed[2]) ? [billed] : [];
  });
  const artistDisplayCredits = credits.length === 1 && !primary.artists.some((name) => name.includes("@"))
    ? primary.artists.map((name) => name === credits[0][1] ? name + " (" + credits[0][2] + ")" : name)
    : artistRoleCredits(primary.artists, lines);
  const schedules = lines.flatMap((line) => {
    const match = programmeLine.exec(line);
    return match ? [match.map((value) => value.replace(/h$/iu, ":00"))] : [];
  });
  const start = getConfirmedEventSchemaFacts(primary, primary.venueId)?.time;
  const visitor = sources.length === 1 && !unsafeSeller.test(caption)
    ? readVisitorDetails(primary, lines, start) : {};
  const range = schedules[0];
  const duration = range && (toMinutes(range[2]) - toMinutes(range[1]) + 1440) % 1440;
  const confirmedSchedule = start && range && range[1] === start &&
    schedules.length === 1 && duration >= 15 && duration <= 720 &&
    !normalizeEventTime(primary.time).endLabel &&
    sources.every((source) => getConfirmedEventSchemaFacts(source, source.venueId)?.time === start) &&
    caption.match(/\d{1,2}(?::\d{2}|h\b)/giu)?.length === 2
    ? start + "–" + range[2] : undefined;
  return {
    ...visitor,
    ...(ticketUrl ? { ticketUrl } : {}),
    ...(ticketSeller ? { ticketSeller } : {}),
    ...(ticketPrice ? { ticketPrice } : {}),
    ...(confirmedSchedule ? { confirmedSchedule } : {}),
    ...(genre ? { genre } : {}),
    ...(artistDisplayCredits ? { artistDisplayCredits } : {}),
  };
}
