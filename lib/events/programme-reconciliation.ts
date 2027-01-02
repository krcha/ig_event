import type { Doc } from "../../convex/_generated/dataModel";
import { toSearchableText as fold } from "../domain/venues/normalization";
import { namedProgrammeSpace, organisationOnlyVenue } from "../domain/venues/programme-space";
import { auditorium } from "../domain/reconciliation/named-rooms";
import { printedDayLists } from "./printed-day-lists";
import { readEventEvidenceRecord } from "./confirmed-event-schema-facts";
import { programmeAmendment, programmeDates, programmeNotice, retrospectiveOnly, type ProgrammeAmendment } from "./programme-notice";
import { programmeFacts } from "./programme-review";
import { extractEventTimeEvidenceFromText, extractEventTimeFromText } from "./event-time";

type Event = Doc<"events">;
type Listing = Pick<Event, "title" | "artists">;
const ordinary = /^(?:(?:the|party|club|set|dj|event|program|night|muzika|live|music|svirka|nastup|koncert|vece|friday|saturday|monday|tuesday|wednesday|thursday|sunday|docek|repriza|nova|nove|godina|godine|nye|new|year|years|after|matine|pop|up|special|edition|second|zurka|novogodisnj\w*|202\d) *)+$/;
const sessions = /\b(?:sessions?|seatings?|screening|projection|projekcij\w*|matine\w*|termin\w*|predstav\w*|bioskop\w*|film|cinema|dve predstave|dva nastupa|additional show|extra show|turnus\w*)\b/;
const change = /\b(?:pomeren\w*|nova satnica|novi pocetak|umesto|izmena satnice|ispravka|promena (?:satnice|vremena|termina)|time change|new (?:start|time)|updated time)\b/;
const wrongKind = /\b(?:otkazan\w*|otkazuj\w*|odlozen\w*|odlaze se|cancelled|canceled|postponed|preseljen\w*|nova lokacija|novi datum|new date|new venue|reminder only|throwback|aftermovie|kako je bilo|bilo nam je|hvala svima koji|hvala sto ste bili|sinoc smo|recap|photo dump)\b/;
const separate = /\b(?:afterparty|after party|matine\w*|brunch|warm up|zagrejavanje|dodatni termin|additional date|extra show)\b/;
const compact = (s: string) => fold(s).replace(/\s+/g, "");
const actKey = (s: string) => fold(s).replace(/^dj /, "").replace(/\s+/g, "");
const plainD = (s: string) => actKey(s.replace(/[đĐђЂ]/gu, "d"));
const titleKey = (s: string) => fold(s).replace(/^the /, "").replace(/\s+/g, "");
const realTitle = (s: string) => titleKey(s).length >= 5 && !ordinary.test(fold(s)) &&
  !/\b(?:event|program|night|live music) at\b/.test(fold(s));
const performers = (e: Listing) => new Set(e.artists.map(actKey).filter(s => s.length >= 3 && !ordinary.test(s)));
const posted = (e: Event) => Date.parse(e.sourcePostedAt ?? "");
export const programmeUpdateText = "Details confirmed across announcements.";

export function sourceSpace(e: Event) {
  const { facts, raw, f } = evidence(e);
  const named = namedProgrammeSpace({ handle: facts.handle, caption: e.sourceCaption ?? "", row: facts.row, claim: e.venue });
  if (named || e.venueId || e.venue || !e.sourceCaption || !realTitle(e.title) ||
      f.sourceAccountRole !== "promoter" || f.sourceGroundingSourceCaption !== e.sourceCaption) return named;
  // Evidence for linking to an existing programme only. Neither a district
  // nor the name of the festival by itself establishes the physical venue.
  const caption = fold(e.sourceCaption);
  if (/\b(?:nova lokacija|novo mesto|premesten\w*|promen\w* lokacij\w*|umesto|moved to|new venue)\b/.test(caption)) return;
  if (f.splitEventTotal === 1 && /\bu (?:nekadasnjem )?beogradskom brodogradilistu\b/.test(caption) &&
      caption.includes(fold(e.title)) && (e.sourceCaption.match(/📍/gu)?.length ?? 0) <= 1) return "Beogradsko brodogradilište";
  const entries = raw.schedule_entries;
  if (Array.isArray(entries) && entries.length >= 1 && entries.length <= 8 &&
      /\b(?:na|u) (?:novoj )?zappa bar[ck]i\b/.test(caption) && caption.includes(fold(e.title)) &&
      !/\bzappa (?:bar|baza|bazi)\b/.test(caption) && entries.every(row => typeof row?.venue === "string" &&
        /^(?:nova )?zappa bar[ck]a$/.test(fold(row.venue)) && row.title === e.title) &&
      entries.some(row => row.date_evidence?.resolved_date === e.date)) return "NOVA ZAPPA BARKA";
}

function readEvidence(e: Event) {
  const f = readEventEvidenceRecord(e.normalizedFieldsJson);
  const facts = programmeFacts(e);
  const raw = readEventEvidenceRecord(e.rawExtractionJson);
  const text = [facts.row, Number(f.splitEventTotal ?? 1) === 1 ? e.sourceCaption : ""].join(" ");
  return { f, facts, raw, text, normalized: fold(text) };
}

const cache = new WeakMap<Event, ReturnType<typeof readEvidence>>();
function evidence(e: Event) {
  const previous = cache.get(e);
  if (previous) return previous;
  const value = readEvidence(e);
  cache.set(e, value);
  return value;
}

// Daily rows of the same short programme may use a printed range. Expansion
// is never inferred here. The day has to exist in the stored schedule.
function workshopRange(e: Event) {
  const { facts, f, raw } = evidence(e);
  if (f.dateEvidenceVerified !== true || !Array.isArray(raw.schedule_entries) || !e.dateEvidenceText ||
    !facts.handle || !facts.row || e.timeStatus !== "confirmed") return;
  const row = fold(facts.row);
  const kind = row.match(/\bradionic(?:a|e|ama) (keramike|grafike|slikanja|crtanja|fotografije|stripa)\b/)?.[1];
  const range = e.dateEvidenceText.match(/^(?:od )?(\d{1,2})\.?\s*(?:do|[-–—])\s*(\d{1,2})[. /]/iu);
  if (!kind || !range || !row.includes(fold(e.dateEvidenceText))) return;
  const start = Number(range[1]), end = Number(range[2]), day = Number(e.date.slice(-2));
  const printed = programmeDates(e.dateEvidenceText, Number(e.date.slice(0, 4)));
  if (!start || end - start > 14 || day < start || day > end || printed.size !== 1 ||
    !printed.has(e.date.slice(0, 8) + String(end).padStart(2, "0"))) return;
  if (!raw.schedule_entries.some(r => r?.date_evidence?.resolved_date === e.date &&
    typeof r.source_text === "string" && fold(r.source_text) === row)) return;
  return [facts.handle, kind, e.date.slice(0, 7), start, end, e.time].join("|");
}

function insideDatedSection(caption: string, heading: string, row: string, date: string) {
  const lines = caption.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const matches = lines.flatMap((line, i) => fold(line) === fold(heading) ? [i] : []);
  const entries = lines.flatMap((line, i) => fold(line) === fold(row) ? [i] : []);
  return matches.length === 1 && entries.length === 1 && entries[0] > matches[0] &&
    entries[0] - matches[0] <= 8 && lines.slice(matches[0] + 1, entries[0]).every(line =>
      programmeDates(line, Number(date.slice(0, 4))).size === 0);
}

// A poster row can use a month heading or shared list of dates. Require the
// venue's caption to agree independently, and an actual extracted row with
// that date, title and verbatim quote. This never expands a calendar.
function captionConfirmsRow(e: Event, days: Set<string>) {
  const { facts, f, raw } = evidence(e);
  const entry = raw.schedule_entries;
  const poster = Array.isArray(entry) && entry.length === 1 && e.dateEvidenceSource === "poster" &&
    f.sourceAccountRole === "promoter" && f.identityEvidenceVerified === true && f.venueEvidenceVerified === true &&
    days.size === 1 && Boolean(e.venueId) && e.venue === sourceSpace(e);
  if ((!facts.owner && !poster) || !e.sourceCaption || !realTitle(e.title) || titleKey(e.title).length < 6 ||
      e.sourceCaption !== f.sourceGroundingSourceCaption || f.normalizedDate !== e.date ||
      f.titleUsedFallback !== false || !Array.isArray(entry) || entry.length > 64 ||
      !entry.some(row => row?.source_text === facts.row && typeof row.title === "string" &&
        titleKey(row.title) === titleKey(e.title) && row.date_evidence?.resolved_date === e.date &&
        row.date_evidence?.exact_text === e.dateEvidenceText)) return false;
  const year = Number(e.date.slice(0, 4));
  const lines = e.sourceCaption.split(/\r?\n/).filter(Boolean);
  const namesShow = (line: string) => (" " + fold(line) + " ").includes(" " + fold(e.title) + " ");
  if (!days.size && facts.owner && e.dateEvidenceSource === "poster" && /^\d{1,2}\.?$/.test(e.dateEvidenceText ?? "") &&
      f.identityEvidenceVerified === true && f.venueEvidenceVerified === true && entry.length >= 3 &&
      fold(facts.row) === fold(e.dateEvidenceText + " " + e.title) && fold(lines[0] ?? "").split(" ").length >= 2) {
    const month = fold(lines[0]).split(" ")[0];
    return /\b(?:programski kalendar|mesecni program|raspored programa)\b/.test(fold(e.sourceCaption)) &&
      fold(e.sourceCaption).split(" ").includes(String(year)) && entry.every(row => {
        const evidence = row?.date_evidence;
        return evidence?.source === "poster" && evidence.is_relative === false && row.venue === e.venue &&
          typeof evidence.exact_text === "string" && /^\d{1,2}\.?$/.test(evidence.exact_text) &&
          programmeDates(evidence.exact_text + " " + month, year).has(evidence.resolved_date) &&
          typeof row.date === "string" && programmeDates(row.date, year).has(evidence.resolved_date);
      });
  }
  if (!lines.some(namesShow)) return false;
  if (!days.size) {
    const header = e.dateEvidenceText?.split(";");
    if (header?.length !== 2 || !fold(facts.row).startsWith(fold(header[1]) + " ") ||
      !namesShow(facts.row) || !programmeDates(e.date.slice(-2) + " " + header[0], year).has(e.date) ||
      Number(fold(header[1]).split(" ")[0]) !== Number(e.date.slice(-2))) return false;
    return lines.some(line => namesShow(line) && programmeDates(line, year).size === 1 && programmeDates(line, year).has(e.date));
  }
  if (!days.has(e.date) || days.size > 8) return false;
  if (days.size === 1) {
    const stated = programmeDates(e.sourceCaption, year);
    return stated.size === 1 && stated.has(e.date) && namesShow(facts.row) &&
      fold(facts.row).includes(fold(e.dateEvidenceText ?? ""));
  }
  return entry.length === days.size && new Set(entry.map(row => row?.date_evidence?.resolved_date)).size === days.size &&
  lines.some(line => {
    const stated = programmeDates(line, year);
    return stated.size === days.size && [...days].every(day => stated.has(day));
  }) && entry.every(row => typeof row?.title === "string" && titleKey(row.title) === titleKey(e.title) &&
    days.has(row.date_evidence?.resolved_date));
}

// Some saved split rows inherited their neighbour's date quote before
// de-duplication. Only reconcile an existing, already bound date when the
// owner's literal list and one identical bill per day prove both dates.
// Never construct another session or borrow a different time or line-up.
function repeatedBillOnListedDay(e: Event) {
  const { facts, f, raw } = evidence(e);
  const rows = raw.schedule_entries;
  if (!facts.owner || !e.dateEvidenceResolvedDate || !e.sourceCaption || !realTitle(e.title) ||
      !fold(e.sourceCaption).includes(fold(e.title)) || f.title !== e.title || f.titleUsedFallback !== false ||
      f.normalizedDate !== e.date || f.sourceGroundingSourceCaption !== e.sourceCaption || !e.venueId ||
      !Array.isArray(rows) || rows.length < 2 || rows.length > 8 || f.splitEventTotal !== rows.length - 1 ||
      !rows.some(row => row?.date_evidence?.resolved_date === e.dateEvidenceResolvedDate &&
        row.date_evidence.exact_text === e.dateEvidenceText)) return false;
  const year = Number(e.date.slice(0, 4));
  return printedDayLists(e.sourceCaption).some(list => {
    const dates = programmeDates(list.quote, year);
    if (list.year !== String(year) || dates.size !== rows.length || !dates.has(e.date) ||
        !dates.has(e.dateEvidenceResolvedDate!) || new Set(rows.map(r => r?.date_evidence?.resolved_date)).size !== dates.size) return false;
    return rows.every(row => {
      const proof = row?.date_evidence;
      return row?.source_text === facts.row && row.title === e.title && row.venue === e.venue &&
        row.time === (e.timeStatus === "confirmed" ? e.time : "") && JSON.stringify(row.artists) === JSON.stringify(e.artists) &&
        proof?.is_relative === false && proof.source === e.dateEvidenceSource && dates.has(proof.resolved_date) &&
        typeof row.date === "string" && programmeDates(row.date, year).has(proof.resolved_date) &&
        typeof proof.exact_text === "string" && programmeDates(proof.exact_text, year).has(proof.resolved_date) &&
        (proof.source === "poster" || proof.source === "caption" && e.sourceCaption!.includes(proof.exact_text));
    });
  });
}

// An unresolved performer alias is not evidence for an artist, time or price.
// It can only be retained as a copy of the same account's verbatim repost.
function unconfirmedCredits(e: Event) {
  return e.sourceConflictFields?.length === 1 && e.sourceConflictFields[0] === "artists" &&
    (e.status === "pending" || !!e.reviewedDuplicateOf) && e.timeStatus === "confirmed" &&
    evidence(e).f.splitEventTotal === 1 && evidence(e).f.venueEvidenceVerified === true;
}

function verbatimCreditCopy(main: Event, copy: Event) {
  const caption = main.sourceCaption ?? "";
  if (main.status !== "approved" || main.sourceConflictFields?.length || !unconfirmedCredits(copy) ||
      main.eventType !== copy.eventType || main.timeStatus !== "confirmed" || main.time !== copy.time ||
      posted(main) < posted(copy) || posted(main) - posted(copy) > 120_000 ||
      evidence(main).facts.handle !== evidence(copy).facts.handle || !main.venueInstagramHandle ||
      caption.length < 90 || caption !== copy.sourceCaption || !caption.includes("@" + main.venueInstagramHandle) ||
      main.artists.length < 2 || main.ticketPrice !== copy.ticketPrice) return false;
  return [main, copy].every(item => {
    const { f } = evidence(item);
    return f.sourceGroundingSourceCaption === caption && f.splitEventTotal === 1 &&
      f.timeEvidenceVerified === true && f.dateEvidenceVerified === true && f.venueEvidenceVerified === true &&
      main.artists.every(name => name.startsWith("@") && name.length >= 5 &&
        caption.includes(name) && item.artists.includes(name));
  });
}

export function programmeAnnouncement(e: Event) {
  const { f, raw, facts } = evidence(e);
  const caption = fold(e.sourceCaption ?? "");
  const additional = facts.owner && e.status === "approved" && /\b(?:sold out|rasprodat\w*)\b.*\botvorili smo novi datum\b/.test(caption);
  if (!e.instagramPostId || !e.instagramPostUrl || !e.canonicalSourceUrl || !facts.handle ||
    !Number.isFinite(posted(e)) ||
    !e.dateEvidenceText || e.dateEvidenceIsRelative || !e.sourceOccurrenceKey || raw.is_event !== true ||
    f.extractionContractVersion !== "event_evidence_v2" || f.extractionIsEvent === false ||
    f.sourceOccurrencePlanUnverified === true ||
    f.dateRangeExpanded === true || !e.title.trim() || !facts.row.trim() ||
    organisationOnlyVenue(facts.handle, e.venue, e.sourceCaption ?? "") || retrospectiveOnly(e.sourceCaption ?? "") ||
    wrongKind.test(additional ? caption.replace("otvorili smo novi datum", "") : caption) || programmeNotice(e.sourceCaption ?? "") ||
    (e.sourceConflictFields?.some(k => !["price", "ticketPrice", "time"].includes(k)) && !unconfirmedCredits(e))) return false;
  if (e.dateEvidenceResolvedDate !== e.date) return repeatedBillOnListedDay(e);
  const days = programmeDates(e.dateEvidenceText, Number(e.date.slice(0, 4)));
  if ((days.size > 1 || f.dateEvidenceVerified !== true) && captionConfirmsRow(e, days)) return true;
  const entries = raw.schedule_entries;
  const joint = days.size === 2 && days.has(e.date) && /\b\d{1,2} (?:i|and) \d{1,2} /.test(fold(e.dateEvidenceText)) &&
    Array.isArray(entries) && [...days].every(day => entries.some(r =>
      r?.date_evidence?.resolved_date === day && typeof r.source_text === "string" && fold(r.source_text) === fold(facts.row)));
  if (days.size && (days.size !== 1 || !days.has(e.date)) && !joint && !workshopRange(e)) return false;
  if (f.dateEvidenceVerified !== true && !(days.has(e.date) && e.dateEvidenceSource === "caption" &&
    fold(e.sourceCaption ?? "").includes(fold(e.dateEvidenceText)) &&
    (fold(facts.row).includes(fold(e.dateEvidenceText)) ||
      (f.splitEventTotal === 1 && programmeDates(e.sourceCaption ?? "", Number(e.date.slice(0, 4))).size === 1) ||
      insideDatedSection(e.sourceCaption ?? "", e.dateEvidenceText, facts.row, e.date)))) return false;
  return true;
}

function stage(e: Event) {
  const { normalized, facts } = evidence(e);
  const pattern = /\b(?:(?:gornj\w*|donj\w*|main|small|large|upstairs|downstairs|second|upper|lower|velik\w*|mal[aoj]\w*) (?:stage|stejdz|bina|bin[ei]|sprat\w*|sal[iau]|floor|hall|room|klub\w*)|(?:stage|floor|hall|room|sala|bina) [a-z0-9])\b/g;
  const rooms = fold(facts.row).match(pattern) ?? normalized.match(pattern);
  return [...new Set(rooms)].sort().join(",");
}

function supports(e: Event, name: string) {
  const { text, f, raw, facts } = evidence(e);
  const key = actKey(name);
  const entry = Array.isArray(raw.schedule_entries) && raw.schedule_entries[Number(f.splitEventIndex) - 1];
  if (key.length >= 4 && entry && entry.date_evidence?.resolved_date === e.date &&
      entry.source_text === facts.row && Array.isArray(entry.artists) &&
      entry.artists.some((s: unknown) => typeof s === "string" && actKey(s) === key) &&
      compact(e.sourceCaption ?? "").includes(key)) return true;
  const fullName = e.artists.find(s => actKey(s) === key);
  if (fullName && fold(fullName).length >= 10 && fold(fullName).split(" ").length === 2) {
    const [first, last] = fold(fullName).split(" ");
    if (fold(text).includes(first + "a " + last + "a")) return true;
  }
  return key.length >= 3 && (compact(text).includes(key) ||
    (f.identityEvidenceVerified === true && f.sourceGroundingArtistsVerified === true && performers(e).has(key)));
}

function matchingTitle(a: Event, b: Event) {
  const first = titleKey(a.title), second = titleKey(b.title);
  if (realTitle(a.title) && first === second) return true;
  if (identicalScheduleLine(a, b)) return true;
  if (workshopRange(a) && workshopRange(a) === workshopRange(b)) return true;
  if (programmeFacts(a).owner && programmeFacts(b).owner && a.time === b.time && a.timeStatus === "confirmed" &&
    b.timeStatus === "confirmed" && !a.artists.length && !b.artists.length &&
    [a, b].some((e, i) => realTitle(e.title) && titleKey(e.title).length >= 16 &&
      fold(e.title).split(" ").length >= 3 && fold(evidence(e).facts.row).includes(fold(e.title)) &&
      fold((i ? a : b).sourceCaption ?? "").includes(fold(e.title)))) return true;
  if (programmeFacts(a).owner && programmeFacts(b).owner && programmeFacts(a).handle === programmeFacts(b).handle &&
      a.time === b.time && a.timeStatus === "confirmed" && b.timeStatus === "confirmed" &&
      [a, b].every(e => ["nightlife", "event"].includes(e.eventType)) && !a.artists.length && !b.artists.length) {
    if (first === second && first.length >= 14 && [a,b].every(e => compact(evidence(e).text).includes(first))) return true;
    if ([a, b].every(e => /^(?:da ponovimo reprizu|repriza reprize)$/.test(fold(e.title)) &&
      compact(evidence(e).text).includes(titleKey(e.title)))) return true;
  }
  return [a, b].some((item, i) => {
    const key = titleKey(item.title);
    const other = i === 0 ? b : a;
    return realTitle(item.title) && key.length >= 8 && compact(evidence(other).text).includes(key) &&
      (compact(evidence(item).text).includes(key) || evidence(item).f.identityEvidenceVerified === true);
  });
}

// An anonymous date reminder from the venue may repeat the exact line on
// a named poster. One shared hour alone could just be the opening time.
function identicalScheduleLine(a: Event, b: Event) {
  if (a.timeStatus !== "confirmed" || a.time !== b.time || a.venueInstagramHandle !== b.venueInstagramHandle ||
      evidence(a).f.titleUsedFallback === evidence(b).f.titleUsedFallback || [a, b].some(e =>
        e.artists.length || e.eventType !== "nightlife" || !evidence(e).facts.owner ||
        e.timeStatus !== "confirmed" || !e.sourceCaption || evidence(e).f.timeEvidenceVerified !== true ||
        evidence(e).f.dateEvidenceVerified !== true || evidence(e).f.sourceGroundingSourceCaption !== e.sourceCaption)) return false;
  const year = Number(a.date.slice(0, 4));
  const other = b.sourceCaption!.split(/\r?\n/).map(fold);
  return a.sourceCaption!.split(/\r?\n/).some(line => {
    const dates = programmeDates(line, year);
    if (dates.size < 2 || dates.size > 5 || !dates.has(a.date) || !other.includes(fold(line)) ||
        extractEventTimeFromText(line)?.slice(0, 5) !== a.time?.slice(0, 5)) return false;
    return [a, b].every(event => {
      const rows = evidence(event).raw.schedule_entries;
      return Array.isArray(rows) && rows.length === dates.size && new Set(rows.map(row => row?.date_evidence?.resolved_date)).size === dates.size &&
        rows.every(row => dates.has(row?.date_evidence?.resolved_date) && row.time === event.time &&
          (!row.title && evidence(event).f.titleUsedFallback === true || row.title === event.title) &&
          Array.isArray(row.artists) && !row.artists.length);
    });
  });
}

function transcribedHeadliner(poster: Event, venue: Event) {
  if (venue.artists.length !== 1 || !poster.artists.length || venue.time !== poster.time ||
      !evidence(venue).facts.owner || evidence(poster).f.sourceAccountRole !== "promoter" ||
      [poster, venue].some(e => e.timeStatus !== "confirmed" || e.eventType !== "live music" ||
        evidence(e).f.dateEvidenceVerified !== true || evidence(e).f.timeEvidenceVerified !== true)) return false;
  const name = venue.artists[0];
  const normalized = fold(name);
  // An accented Spanish full name on a venue's programme and its Serbian
  // phonetic transcription on the promoter's poster (Plácido / Plasido).
  if (!/[áéíóú]/iu.test(name) || !/^[a-z]{4,} [a-z]{5,}$/.test(normalized) ||
      fold(venue.title) !== normalized || !fold(evidence(venue).facts.row).includes(normalized)) return false;
  const phonetic = normalized.replace(/c(?=[ie])/, "s");
  return phonetic !== normalized && poster.artists.filter(s => fold(s) === phonetic).length === 1 &&
    fold(evidence(poster).facts.row).includes(phonetic) && fold(poster.sourceCaption ?? "").includes(phonetic);
}

// Serbian posters sometimes omit the stroke in Đ. Never fold "dj" globally.
// Require matching bills and a second, independently quoted identifying cue.
function matchingSpellings(a: Event, b: Event) {
  const left = evidence(a).facts, right = evidence(b).facts;
  if (!(left.owner || right.owner) || left.handle !== right.handle || left.handle !== a.venueInstagramHandle ||
      left.handle !== b.venueInstagramHandle || a.time !== b.time ||
      a.artists.length !== b.artists.length || !a.artists.length) return false;
  const keys = (e: Event) => e.artists.map(plainD).sort().join("|");
  if (keys(a) !== keys(b) || [a, b].some(e => e.artists.some(s => !supports(e, s)))) return false;
  if (a.artists.length > 1) return a.artists.some(s => actKey(s).length >= 6 && performers(b).has(actKey(s))) &&
    a.artists.every(s => plainD(s).length >= 5);
  const accented = [a, b].map(e => e.artists[0]).find(s => /[đĐђЂ]/u.test(s));
  if (!accented || plainD(accented).length < 4) return false;
  const key = actKey(accented);
  return [a, b].every(e => titleKey(e.title) === actKey(e.artists[0]) && evidence(e).f.splitEventTotal === 1 &&
    fold(e.sourceCaption ?? "").split(" ").some(word => word === key || word === key + "ja" || word === key + "a"));
}

function quotedPromoterBill(venue: Event, promo: Event) {
  if (!evidence(venue).facts.owner || evidence(promo).f.sourceAccountRole !== "promoter" ||
      venue.artists.length !== 1 || promo.artists.length || evidence(promo).f.splitEventTotal !== 1 ||
      venue.time !== promo.time || venue.eventType !== promo.eventType) return false;
  const brand = titleKey(venue.title), act = actKey(venue.artists[0]);
  return brand.length >= 5 && realTitle(venue.title) && act.length >= 8 &&
    fold(evidence(promo).facts.handle).split(" ").includes(brand) &&
    compact(evidence(venue).facts.row).includes(brand + act) &&
    compact(evidence(promo).facts.row).includes(act) && fold(promo.sourceCaption ?? "").split(" ").includes(brand);
}

// A festival may introduce a single DJ or a group of account handles in
// follow-ups. Match the exact printed hall and the poster's actual credits.
function lineupPost(bill: Event, update: Event) {
  if (bill.eventType !== "nightlife" || update.eventType !== "nightlife" ||
      bill.artists.length < 4 || !update.artists.length || update.artists.length >= bill.artists.length ||
      bill.time !== update.time || !sourceSpace(bill) || sourceSpace(bill) !== sourceSpace(update) ||
      posted(bill) >= posted(update) || [bill, update].some(item => {
        const { f } = evidence(item);
        return f.splitEventTotal !== 1 || f.identityEvidenceVerified !== true ||
          f.sourceGroundingArtistsVerified !== true || f.sourceAccountRole !== "promoter";
      })) return false;
  const names = bill.artists.filter(name => compact(evidence(bill).facts.row).includes(actKey(name))).map(actKey);
  const caption = fold(update.sourceCaption ?? "");
  if (update.artists.length === 1) {
    const key = actKey(update.artists[0]);
    return key.length >= 6 && actKey(update.title) === key && names.includes(key) &&
      /\b(?:line ?up|postav[aeiu]|predstavljamo)\b/.test(caption) && supports(update, key);
  }
  const handles = update.artists.map(handle => {
    if (!handle.startsWith("@") || !update.sourceCaption?.toLowerCase().includes(handle.toLowerCase())) return;
    const key = actKey(handle.split(/[._]/u)[0]);
    return key.length >= 6 && names.includes(key) ? key : undefined;
  });
  return handles.length >= 3 && handles.every(Boolean) && new Set(handles).size === handles.length;
}

export function samePerformance(a: Event, b: Event, attached = false) {
  // The caller resolves the physical venue first. Never use the same calendar
  // slot, a shared promoter, or an approximate text score as the identity.
  if ((!attached && a._id === b._id) || !a.venueId || a.venueId !== b.venueId || a.date !== b.date ||
      a.instagramPostId === b.instagramPostId || a.canonicalSourceUrl === b.canonicalSourceUrl ||
      !programmeAnnouncement(a) || !programmeAnnouncement(b)) return false;
  const aa = evidence(a), bb = evidence(b);
  if ([a, b].some(item => sourceSpace(item) && sourceSpace(item) !== item.venue)) return false;
  const roomA = auditorium(a), roomB = auditorium(b);
  if (roomA === "mixed" || roomB === "mixed" || roomA && roomB && roomA !== roomB) return false;
  const leftRoom = stage(a), rightRoom = stage(b);
  if (leftRoom && rightRoom && leftRoom !== rightRoom || leftRoom.includes(",") || rightRoom.includes(",")) return false;
  // A lecture can mention the festival hosting it. Its name alone does
  // not make it a duplicate of the overall festival programme.
  if (titleKey(a.title) !== titleKey(b.title) && [a, b].some(row => !row.artists.length &&
      /fest(?:ival)?\b/.test(fold(row.title))) && [a, b].some(row => row.eventType === "learning" ||
      row.timeStatus !== "confirmed")) return false;
  if (unconfirmedCredits(a) || unconfirmedCredits(b)) return verbatimCreditCopy(a, b) || verbatimCreditCopy(b, a);
  if (separate.test(fold(a.title)) !== separate.test(fold(b.title))) return false;
  if (lineupPost(a, b) || lineupPost(b, a)) return true;
  if (transcribedHeadliner(a, b) || transcribedHeadliner(b, a)) return true;
  const left = performers(a), right = performers(b);
  const shared = [...left].filter(k => right.has(k) && supports(a, k) && supports(b, k));
  if ((!shared.length || shared.length < left.size && shared.length < right.size) &&
      (matchingSpellings(a, b) || quotedPromoterBill(a, b) || quotedPromoterBill(b, a))) {
    return posted(a) !== posted(b) || a.ticketPrice === b.ticketPrice;
  }
  const titleMatch = matchingTitle(a, b);
  const billMatch = shared.length >= 2 || shared.some(k => k.length >= 5 ||
    (k.length === 4 && left.size === 1 && right.size === 1 && [a, b].every(item =>
      item.artists.some(s => /^(?:[a-z]\.){3}[a-z]\.?$/i.test(s) && actKey(s) === k))));
  if (!titleMatch && !billMatch) return false;
  const quotedName = [a, b].some((e, i) => e.artists.some(name => !name.startsWith("@") && fold(name).length >= 12 &&
    fold(evidence(i ? a : b).facts.row).includes(fold(name))));
  if (left.size && right.size && !shared.length && !(titleMatch && quotedName && a.timeStatus === "confirmed" &&
    a.time === b.time && aa.facts.handle === bb.facts.handle)) return false;
  if (left.size > shared.length && right.size > shared.length && !titleMatch &&
    !(shared.length >= 2 && [...left].every(k => right.has(k)))) return false;
  if (!titleMatch && aa.facts.handle !== bb.facts.handle &&
      !(shared.length === left.size && shared.length === right.size)) return false;
  if (a.timeStatus === "confirmed" && b.timeStatus === "confirmed" && a.time?.slice(0, 5) !== b.time?.slice(0, 5)) {
    const recent = posted(b) > posted(a) ? b : a;
    const previous = recent === a ? b : a;
    if (posted(a) === posted(b) || !verifiedClock(recent) ||
      aa.facts.handle !== bb.facts.handle && !aa.facts.owner && !bb.facts.owner) return false;
    const changed = change.test(evidence(recent).normalized);
    const priorConflict = previous.sourceConflictFields?.includes("time") && previous.timeEvidenceKind === "start_time_stated";
    if (!changed && !priorConflict && (sessions.test(aa.normalized + " " + bb.normalized) ||
      [a, b].some(x => !["nightlife", "live music"].includes(x.eventType)) ||
      !billMatch || Math.abs(minutes(a) - minutes(b)) > 180)) return false;
  }
  if (posted(a) === posted(b) && a.ticketPrice && b.ticketPrice && a.ticketPrice !== b.ticketPrice) return false;
  return true;
}

function minutes(e: Event) {
  const [h, m] = (e.time ?? "").split(":").map(Number);
  return h * 60 + m;
}

function clockQuote(e: Event) {
  const { f, facts } = evidence(e);
  const valid = e.timeStatus === "confirmed" && e.timeEvidenceKind === "start_time_stated" &&
    f.timeEvidenceVerified === true && !e.sourceConflictFields?.includes("time") &&
    !!e.timeEvidenceText?.trim() && !/\b(?:doors|vrata|otvaranje|ulaz|rezervacij\w*|entry|warm up)\b/.test(fold(e.timeEvidenceText)) &&
    /^(?:[01]\d|2[0-3]):[0-5]\d(?:-(?:[01]\d|2[0-3]):[0-5]\d)?$/.test(e.time ?? "");
  if (!valid) return;
  const expected = e.time?.slice(0, 5);
  // Older extractions may have stopped in the middle of a printed date.
  // Recover the literal start from the original row for the public card.
  const quote = e.timeEvidenceText!.trim();
  if (/[-–—]\s*\d{1,2}$/u.test(quote)) {
    const at = facts.row.indexOf(quote);
    const tail = at >= 0 && facts.row.slice(at + quote.length).match(/^\s*[/.]\s*(?:0?[1-9]|1[0-2])\b/u);
    if (tail) {
      const start = extractEventTimeEvidenceFromText(quote + tail[0]);
      return start?.time === expected ? start?.evidence : undefined;
    }
  }
  if (extractEventTimeFromText(e.timeEvidenceText)?.slice(0, 5) === expected) return e.timeEvidenceText;
  const quoted = facts.row.match(/\b(?:svirka|nastup|show|concert|koncert|start|pocetak|početak|program)\s*(?:od|at|u|:)?\s*(\d{1,2}(?::\d\d)?h?)(?!\d)/iu);
  if (quoted && extractEventTimeFromText(quoted[1])?.slice(0, 5) === expected) return quoted[0];
}

function verifiedClock(e: Event) {
  return !!clockQuote(e);
}

// A dated nightlife calendar can leave the entire night unnamed. A later
// bill is useful only when the venue dedicates that night to the named act.
// Never use a shared address, account or phone number alone as identity.
export function namedNightSlot(calendar: Event, bill: Event) {
  if (calendar.eventType !== "nightlife" || bill.eventType !== "nightlife" ||
      !calendar.venueId || calendar.venueId !== bill.venueId || calendar.date !== bill.date ||
      calendar.venue !== bill.venue || calendar.artists.length || calendar.ticketPrice ||
      calendar.timeStatus !== "unknown" || !/^[A-Za-z]+ Night at /u.test(calendar.title) ||
      !calendar.sourceCaption || !bill.sourceCaption || !realTitle(bill.title) ||
      bill.title.length > 90 || !bill.artists.includes(bill.title) || !verifiedClock(bill) ||
      !(posted(calendar) < posted(bill)) || !programmeAnnouncement(calendar) || !programmeAnnouncement(bill)) return false;
  const week = evidence(calendar), single = evidence(bill);
  if (!week.facts.handle || week.facts.handle !== single.facts.handle || !single.facts.owner || !week.facts.owner ||
      week.f.titleUsedFallback !== true || single.f.titleUsedFallback !== false || single.f.identityEvidenceVerified !== true ||
      single.f.sourceGroundingTitleVerified !== true || single.f.splitEventTotal !== 1 ||
      Number(week.f.splitEventTotal) < 2 || !supports(bill, bill.title) ||
      !(" " + fold(bill.sourceCaption) + " ").includes(" rezervisana je za " + fold(bill.title) + " ")) return false;
  for (const event of [calendar, bill]) {
    const { raw, facts, f, normalized } = evidence(event);
    if (event.sourceConflictFields?.length || f.dateEvidenceVerified !== true || f.venueEvidenceVerified !== true ||
        f.sourceAccountRole !== "venue" || f.sourceGroundingSourceCaption !== event.sourceCaption ||
        raw.source_caption !== event.sourceCaption || raw.source_url !== event.canonicalSourceUrl ||
        sourceSpace(event) || auditorium(event) || stage(event) || sessions.test(normalized) || separate.test(normalized) ||
        /\b(?:stage|stejdz|bina|dve zurke|druga zurka|druga sala|floor|sala|sprat|gornji|donji)\b/.test(normalized) ||
        !Array.isArray(raw.schedule_entries) || raw.schedule_entries.length !== f.splitEventTotal) return false;
    const rows = raw.schedule_entries.filter(r => r?.date_evidence?.resolved_date === event.date || r?.date === event.date);
    const row = rows[0];
    if (rows.length !== 1 || row.date_evidence?.resolved_date !== event.date || row.date !== event.date ||
        row.venue !== event.venue || row.source_text !== facts.row || !Array.isArray(row.artists) ||
        (event === calendar ? row.title !== "" || row.time !== "" || row.artists.length || row.price :
          row.title !== bill.title || row.time !== bill.time || !row.artists.includes(bill.title))) return false;
  }
  const number = (text: string) => {
    const phones = text.match(/\b0\d{2}(?:[ ./-]?\d){6,7}\b/gu);
    return phones?.length === 1 ? phones[0].replace(/\D/g, "") : "";
  };
  const phone = number(calendar.sourceCaption);
  return !!phone && phone === number(bill.sourceCaption);
}

// A street printed in place of a venue is useful only for corroboration.
// It must never become a permanent alias or establish a new public listing.
export function programmeStreet(e: Event) {
  const { f, facts } = evidence(e);
  const street = fold(e.venue);
  if (e.status !== "pending" || e.venueId || e.sourceConflictFields?.length || e.ticketPrice ||
      f.splitEventTotal !== 1 || f.venueEvidenceVerified !== true || f.dateEvidenceVerified !== true ||
      f.identityEvidenceVerified !== true || !f.city || !e.sourceCaption || f.sourceGroundingSourceCaption !== e.sourceCaption ||
      !/^(?:unknown|promoter)$/.test(String(f.sourceAccountRole)) || !facts.row || !facts.handle ||
      !verifiedClock(e) || street.length < 10 || street !== fold(facts.proposedVenue) ||
      !/\b(?:ulica|ul|trg|kej|nasip|bulevar|put|avenue|street|road)\b/.test(street) ||
      !/\b(?:ulic[aiu]|ul|trg\w*|kej\w*|nasip\w*|bulevar\w*|put\w*|avenue|street|road)\b/.test(fold(facts.row)) ||
      /\b(?:selimo|promena|umesto|new venue|afterparty|warm up|matine\w*|raspored)\b/.test(fold(e.sourceCaption))) return;
  return street;
}

export function sameStreetProgramme(main: Event, item: Event, supporting: Event[]) {
  const street = programmeStreet(item);
  const bill = evidence(main), seed = evidence(item);
  const organizer = bill.facts.handle;
  if (!street || !main.venueId || main.status !== "approved" || main.publicationState !== "publishable" ||
      main.date !== item.date || main.timeStatus !== "confirmed" || main.time?.slice(0, 5) !== item.time?.slice(0, 5) ||
      !main.venueLocation || fold(main.venueLocation.split(",")[0]) !== street ||
      !organizer || bill.f.sourceAccountRole !== "promoter" || bill.f.splitEventTotal !== 1 ||
      bill.f.city !== seed.f.city || !realTitle(main.title) || !programmeAnnouncement(main) || !programmeAnnouncement(item) ||
      stage(main) || stage(item) || separate.test(fold(main.title)) || separate.test(fold(item.title))) return false;
  const own = organizer === seed.facts.handle;
  const tags = item.sourceCaption!.toLowerCase().match(/@[a-z0-9_.]+/g) ?? [];
  if (!own && !tags.some(tag => tag.replace(/\.+$/, "") === "@" + organizer)) return false;
  const sameSlot = supporting.filter(row => row.date === main.date && row.venueId === main.venueId &&
    row.timeStatus === "confirmed" && row.time?.slice(0, 5) === main.time?.slice(0, 5) &&
    !row.sourceConflictFields?.length && !stage(row) && row.canonicalSourceUrl !== item.canonicalSourceUrl);
  if (item.artists.length) {
    const headliner = titleKey(item.title);
    return item.artists.length === 1 && headliner.length >= 7 && compact(seed.facts.row).includes(headliner) &&
      compact(item.sourceCaption!).includes(headliner) && [main, ...sameSlot].some(row =>
        evidence(row).facts.handle === organizer && row.artists.some(name => actKey(name) === headliner && supports(row, name)));
  }
  if (seed.f.titleUsedFallback !== true) return false;
  if (titleKey(main.title).length >= 9 && compact(item.sourceCaption!).includes(titleKey(main.title))) return true;
  // A secondary source that only quotes the promoter must also have its
  // own independently bound, named announcement for this very programme.
  return !own && seed.f.sourceAccountRole === "promoter" && sameSlot.some(row =>
    evidence(row).facts.handle === seed.facts.handle && titleKey(row.title) === titleKey(main.title) &&
    compact(row.sourceCaption ?? "").includes(titleKey(main.title)));
}

function verifiedPrice(e: Event) {
  const { raw, f } = evidence(e);
  const value = e.ticketPrice?.trim();
  if (!value || value.length > 320 || value !== raw.price || Number(f.splitEventTotal ?? 1) !== 1 ||
    e.sourceConflictFields?.some(k => k === "price" || k === "ticketPrice")) return;
  const info = raw.field_confirmation as { price?: { evidence_snippets?: { text?: string; source?: string }[] } } | undefined;
  const quotes = info?.price?.evidence_snippets;
  if (!Array.isArray(quotes)) return;
  const proof = quotes.filter(q => typeof q?.text === "string" &&
    (q.source === "poster" || q.source === "caption" && e.sourceCaption?.includes(q.text))).map(q => q.text).join(" ");
  const amounts = (str: string): string[] => str.replace(/(\d)[.,\s](?=\d{3}\b)/g, "$1").match(/\b\d+\b/g) ?? [];
  const numbers = amounts(value);
  if (!numbers.length) return /\b(?:free|besplatan|slobodan)\b/.test(fold(proof)) && fold(proof).includes(fold(value)) ? value : undefined;
  if (numbers.every(n => amounts(proof).includes(n)) && /rsd|din|eur|€|рсд|дин/i.test(proof)) return value;
}

export function reconcileProgramme(main: Event, others: readonly Event[], changes: ProgrammeAmendment[] = []): Event {
  const sources = [main, ...others.filter(e => !unconfirmedCredits(e))]
    .sort((a, b) => posted(b) - posted(a) || String(a._id).localeCompare(String(b._id)));
  const clock = sources.find(item => item === main
    ? item.timeStatus === "confirmed" || item.timeStatus === "inferred" && item.reviewedBy === "service:reviewed-source-start"
    : verifiedClock(item));
  const price = sources.find(item => item === main ? !!item.ticketPrice : !!verifiedPrice(item));
  const edits = [...changes].sort((a, b) => b.postedAt - a.postedAt);
  const timeEdit = edits.find(edit => edit.start && (!clock || edit.postedAt > posted(clock)));
  const priceEdit = edits.find(edit => edit.price && (!price || edit.postedAt > posted(price)));
  const range = timeEdit ? [clock?.time, main.time].find(t => t?.startsWith(timeEdit.start + "-")) : undefined;
  const artists = [...main.artists];
  for (const edit of edits) {
    for (const name of edit.artists ?? []) {
      if (artists.length < 16 && !artists.some(current => actKey(current) === actKey(name))) artists.push(name);
    }
  }
  for (const item of sources) {
    if (item === main || item.sourceConflictFields?.length || evidence(item).f.identityEvidenceVerified !== true) continue;
    for (const name of item.artists) {
      if (artists.length >= 16 || name.length > 85 || /^@/.test(name) || !supports(item, name)) continue;
      if (!artists.some(artist => actKey(artist) === actKey(name) ||
        plainD(artist) === plainD(name) && matchingSpellings(main, item) ||
        fold(artist) === fold(name).replace(/c(?=[ie])/, "s") && transcribedHeadliner(main, item) ||
        fold(name) === fold(artist).replace(/c(?=[ie])/, "s") && transcribedHeadliner(item, main))) artists.push(name);
    }
  }
  const workshop = evidence(main).f.titleUsedFallback === true && workshopRange(main);
  const named = workshop ? sources.find(e => workshopRange(e) === workshop && evidence(e).f.sourceGroundingTitleVerified === true &&
    evidence(e).f.titleUsedFallback === false && e.title.length <= 120) :
    sources.find(e => e !== main && namedNightSlot(main, e));
  return {
    ...main, artists, ...(named ? { title: named.title } : {}),
    ...(clock && clock !== main ? {
      time: clock.time?.length === 5 && main.time?.startsWith(clock.time + "-") ? main.time : clock.time,
      timeSource: clock.timeSource, timeStatus: clock.timeStatus, timeEvidenceKind: clock.timeEvidenceKind,
      timeConfidence: clock.timeConfidence, timeEvidenceText: clockQuote(clock),
    } : {}),
    ...(price && price !== main ? { ticketPrice: price.ticketPrice, programmePriceFloorAt: undefined } : {}),
    ...(timeEdit ? {
      time: range ?? timeEdit.start, timeEvidenceText: timeEdit.quote, timeSource: "caption", timeConfidence: undefined,
      timeStatus: "confirmed", timeEvidenceKind: "start_time_stated",
    } as const : {}),
    ...(priceEdit ? { ticketPrice: priceEdit.price, programmePriceFloorAt: undefined } : {}),
  };
}

export function noticeIdentifies(e: Event, caption: string) {
  const dates = programmeDates(caption, Number(e.date.slice(0, 4)));
  if (!(programmeNotice(caption) || programmeAmendment(caption, 0)) || dates.size !== 1 || !dates.has(e.date)) return false;
  const haystack = " " + fold(caption) + " ";
  const name = fold(e.title);
  if (realTitle(e.title) && name.length >= 6 && haystack.includes(" " + name + " ")) return true;
  const names = [...performers(e)];
  return names.length === 1 && names[0].length >= 6 && compact(caption).includes(names[0]);
}
