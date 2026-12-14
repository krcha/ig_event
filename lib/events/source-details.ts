import { getConfirmedEventSchemaFacts, readEventEvidenceRecord } from "./confirmed-event-schema-facts";
import { normalizeEventTime } from "./event-time";
import { readPersistedSourceOccurrenceBinding } from "./source-occurrence-representation";
import type { MusicGenre } from "../taxonomy/event-discovery";

type Source = Parameters<typeof getConfirmedEventSchemaFacts>[0] & {
  artists: readonly string[];
  sourceCaption?: string;
  ticketPrice?: string;
};

const ticketPath = /^https:\/\/(?:(?:www\.)?tickets\.rs\/event\/[A-Za-z0-9][A-Za-z0-9_-]{2,140}|new\.gigstix\.com\/event\/[A-Za-z0-9][A-Za-z0-9_-]{2,140}|ra\.co\/events\/[1-9]\d{3,10})\/?$/u;
const unsafeNotice = /sold[\s-]*out|rasprodat|распродат|cancel[le]|postpon|reschedul|relocat|otkazan|отказан|odložen|odlozen|одложен|promena|промена|pomer[ae]|помер[ае]|перен[её]с|отмен[её]|new (?:venue|date|time)|nov[iao] (?:termin|datum|lokacija)|(?:[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069])/iu;
const priceLine = /^(?:cena (?:ulaznice|karte)|ulaz(?:nica)?|karta|ticket(?: price)?|entry|улаз(?:ница)?|цена билета)\s*:\s*([1-9]\d{1,4})\s*(?:rsd|din\.?|дин\.?|рсд)$/iu;
const ticketLine = /^(?:tickets?|ulaznice|karte|улазнице|карте|билеты)\s*:\s*(\S+)$/iu;
const programmeLine = /^(?:program(?:me)?|show|concert|koncert|nastup|програм|концерт|наступ)\s*:\s*((?:[01]\d|2[0-3]):[0-5]\d)\s*[-–—]\s*((?:[01]\d|2[0-3]):[0-5]\d)$/iu;
const genreLabels = new Map<string, MusicGenre>([
  ["techno", "techno"], ["tehno", "techno"], ["house", "house"], ["trance", "trance"],
  ["rock", "rock"], ["rok", "rock"], ["pop", "pop"], ["hip-hop", "hip-hop"],
  ["jazz", "jazz-blues"], ["džez", "jazz-blues"], ["џез", "jazz-blues"], ["blues", "jazz-blues"],
  ["ambient", "ambient"], ["drum & bass", "drum-and-bass"],
]);

export function isBoundDetailSource(row: Source) {
  const facts = readEventEvidenceRecord(row.normalizedFieldsJson);
  const binding = readPersistedSourceOccurrenceBinding(facts);
  return Boolean(getConfirmedEventSchemaFacts(row, row.venueId) &&
    binding && binding.time === row.time && JSON.stringify(binding.artists) === JSON.stringify(row.artists) &&
    facts.sourceGroundingSourceCaption === row.sourceCaption?.trim() &&
    facts.sourceOccurrenceAmbiguousProvenance !== true &&
    (!Array.isArray(facts.sourceConflictFields) || !facts.sourceConflictFields.length) &&
    facts.extractionContractVersion === "event_evidence_v2" && facts.structuredEvidenceVerified === true &&
    facts.identityEvidenceVerified === true && facts.materialSourceConflictCount === 0 &&
    facts.splitEventTotal === 1 && facts.multiEventSplitDetected !== true && facts.dateRangeExpanded !== true &&
    facts.sourceOccurrencePlanUnverified !== true && facts.sourceConflictProvisionalStart === undefined &&
    row.sourceCaption?.trim() && row.sourceCaption.length <= 5000 && !unsafeNotice.test(row.sourceCaption));
}

function toMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function readSourceDetails(primary: Source, others: readonly Source[] = []) {
  const sources = [primary, ...others];
  if (sources.length > 4 || !sources.every((row) => isBoundDetailSource(row) &&
      row.venueId === primary.venueId && row.date === primary.date && row.title === primary.title &&
      row.venue === primary.venue && row.time === primary.time &&
      JSON.stringify(row.artists) === JSON.stringify(primary.artists))) return {};
  const caption = sources.map((row) => row.sourceCaption).join("\n");
  const lines = caption.split(/\r?\n/u).map((line) => line.trim());
  const urls = lines.flatMap((line) => ticketLine.exec(line)?.[1] ?? []);
  const ticketUrl = urls.length === 1 && ticketPath.test(urls[0]) &&
    caption.match(/https?:\/\/|www\.(?!tickets\.rs)/giu)?.length === 1 &&
    !/scam|prevar[ae]|fake|invalid|do not buy|ne kupujte|не купујте|превара/iu.test(caption)
    ? urls[0] : undefined;
  const prices = lines.flatMap((line) => priceLine.exec(line)?.[1] ?? []);
  const ticketPrice = prices.length === 1 && !sources.some((row) => row.ticketPrice) &&
    caption.match(/rsd|din\b|дин|рсд|eur|€|\$/giu)?.length === 1 &&
    !/free|besplat|бесплат|pretprodaj|na ulazu|early bird|presale|donaci|vip|slobodan|guestlist|guest list|at the door/iu.test(caption)
    ? prices[0] + " RSD" : undefined;
  const genres = lines.flatMap((line) => /^(?:genre|žanr|zanr|жанр)\s*:\s*(.+)$/iu.exec(line)?.[1].toLowerCase() ?? []);
  const genre = genres.length === 1 ? genreLabels.get(genres[0]) : undefined;
  const credits = lines.flatMap((line) => {
    const billed = /^(?:lineup|nastupa|performer|наступа)\s*:\s*([^@()]+?)\s+\((@[a-z0-9._]{1,30})\)$/iu.exec(line);
    return billed && primary.artists.includes(billed[1]) && !primary.artists.includes(billed[2]) ? [billed] : [];
  });
  const artistDisplayCredits = credits.length === 1 && !primary.artists.some((name) => name.includes("@"))
    ? primary.artists.map((name) => name === credits[0][1] ? name + " (" + credits[0][2] + ")" : name)
    : undefined;
  const schedules = lines.flatMap((line) => {
    const match = programmeLine.exec(line);
    return match ? [match] : [];
  });
  const start = getConfirmedEventSchemaFacts(primary, primary.venueId)?.time;
  const range = schedules[0];
  const duration = range && (toMinutes(range[2]) - toMinutes(range[1]) + 1440) % 1440;
  const confirmedSchedule = start && range && range[1] === start &&
    schedules.length === 1 && duration >= 15 && duration <= 720 &&
    !normalizeEventTime(primary.time).endLabel &&
    sources.every((source) => getConfirmedEventSchemaFacts(source, source.venueId)?.time === start) &&
    caption.match(/\d{1,2}:\d{2}/gu)?.length === 2
    ? start + "–" + range[2] : undefined;
  return {
    ...(ticketUrl ? { ticketUrl } : {}),
    ...(ticketPrice ? { ticketPrice } : {}),
    ...(confirmedSchedule ? { confirmedSchedule } : {}),
    ...(genre ? { genre } : {}),
    ...(artistDisplayCredits ? { artistDisplayCredits } : {}),
  };
}
