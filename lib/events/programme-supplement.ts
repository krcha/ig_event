import type { Doc } from "../../convex/_generated/dataModel";
import { toSearchableText as fold } from "../domain/venues/normalization";
import { readEventEvidenceRecord } from "./confirmed-event-schema-facts";
import { extractEventTimeFromText } from "./event-time";
import { programmeDates, programmeNotice, retrospectiveOnly, type ProgrammeAmendment } from "./programme-notice";

type Event = Doc<"events">;
type Post = Doc<"scrapedPosts">;
type Evidence = Record<string, unknown>;
const object = (x: unknown): Evidence => x && typeof x === "object" && !Array.isArray(x) ? x as Evidence : {};
const line = (s: string) => s.trim().replace(/\s+/gu, " ");
const mentions = (text: string, name: string) => (" " + fold(text) + " ").includes(" " + fold(name) + " ");
const isolated = /\b(?:giveaway|poklanjamo|delimo karte|recap|throwback|aftermovie|rasprodat\w*|sold out|umesto|otkaz\w*|odloz\w*|cancel\w*|postpone\w*|nova lokacija|novi datum|brunch|matine\w*|afterparty|after party|dodatni termin|stage|stejdz|bin[aei]|sprat\w*|(?:gornj\w*|donj\w*) klub)\b/;

function snippets(raw: Evidence, key: string, source: "poster" | "caption", caption: string) {
  const quotes = object(object(raw.field_confirmation)[key]).evidence_snippets;
  if (!Array.isArray(quotes)) return "";
  return quotes.map(object).flatMap(q => q.source === source && typeof q.text === "string" &&
    (source === "poster" || line(caption).includes(line(q.text))) ? [q.text] : []).join(" ");
}

function confirmedPrice(raw: Evidence, caption: string) {
  if (typeof raw.price !== "string" || !raw.price.trim() || raw.price.length > 240) return;
  const quote = snippets(raw, "price", "caption", caption);
  // Keep the original conditions for advance sales and door prices.
  // A bare number from a model must never invent a currency or a tier.
  const amounts = (s: string) => s.replace(/(\d)[., ](?=\d{3}(?!\d))/g, "$1").match(/\d+/g) ?? [];
  const numbers = amounts(raw.price);
  const currency = (s: string) => /\d\s*(?:rsd|din(?:ara)?|дин(?:ара)?|рсд)(?!\p{L})/iu.test(s)
    ? "RSD" : /\d\s*(?:€|eur)(?!\p{L})/iu.test(s) ? "EUR" : undefined;
  const unit = currency(quote);
  if (!unit || numbers.length === 0 || numbers.length > 3 ||
      numbers.join() !== amounts(quote).join() || /(?:eur|€)/iu.test(quote) && unit === "RSD") return;
  if (/^\d+$/.test(raw.price)) return raw.price + " " + unit;
  if (currency(raw.price) !== unit) return;
  const description = fold(raw.price);
  if (numbers.length > 1 && ![/\b(?:pretprodaj\w*|presale)\b/, /\b(?:na ulazu|entrance|door)\b/].every(pattern =>
    pattern.test(description) && pattern.test(fold(quote)))) return;
  return raw.price;
}

// A terminal duplicate has no occurrence receipt of its own. It can only
// supplement an existing event, with one dated line and a matching headline
// in the physical venue's own caption. Never turn it into an event.
export function terminalSupplement(main: Event, post: Post): ProgrammeAmendment | undefined {
  if (post.processingOutcome !== "terminal_canonical_duplicate" || post.processingStatus !== "completed" ||
      post.analysisIsEvent !== true || post.analysisContractVersion !== "event_evidence_v2" ||
      post.analysisRevision !== (post.sourceRevision ?? 1) || !post.postedAt || !post.caption ||
      post.handle !== main.venueInstagramHandle || !main.venueId || !post.handle ||
      post.handle !== post.username.toLowerCase().replace(/^@/, "") || !post.canonicalSourceUrl ||
      post.canonicalSourceUrl === main.canonicalSourceUrl || post.postId === main.instagramPostId) return;
  const caption = post.caption;
  const postedAt = Date.parse(post.postedAt);
  if (!(postedAt > Date.parse(main.sourcePostedAt ?? "")) || retrospectiveOnly(caption) ||
      programmeNotice(caption) || isolated.test(fold(caption + " " + main.title))) return;
  const raw = readEventEvidenceRecord(post.analysisResultJson);
  const proof = object(raw.date_evidence);
  if (raw.extraction_contract_version !== "event_evidence_v2" || raw.is_event !== true ||
      raw.source_caption !== caption || raw.source_url !== post.canonicalSourceUrl ||
      !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length ||
      !Array.isArray(raw.schedule_entries) || raw.schedule_entries.length !== 1 ||
      typeof raw.title !== "string" || raw.date !== main.date || proof.resolved_date !== main.date ||
      proof.is_relative !== false || typeof proof.exact_text !== "string" ||
      !["caption", "poster"].includes(String(proof.source)) ||
      proof.source === "caption" && !caption.includes(proof.exact_text) ||
      typeof raw.venue !== "string" || fold(raw.venue) !== fold(main.venue)) return;
  const row = object(raw.schedule_entries[0]);
  if (row.title !== raw.title || row.date !== raw.date || row.venue !== raw.venue ||
      row.time !== raw.time || !Array.isArray(raw.artists) || raw.artists.length > 12 ||
      JSON.stringify(row.artists) !== JSON.stringify(raw.artists)) return;
  const year = Number(main.date.slice(0, 4));
  for (const text of [proof.exact_text, caption]) {
    const dates = programmeDates(text, year);
    if (dates.size !== 1 || !dates.has(main.date)) return;
  }
  const title = fold(raw.title);
  if (title.length < 6 || !mentions(caption, title) ||
      /^(?:koncert|program|party|live music|muzika|event|repriza|saturday night|dj night|subota|nova godina)$/.test(title) ||
      !(title === fold(main.title) || fold(main.title).startsWith(title + " ") &&
        main.artists.some(name => fold(name) === title) && raw.artists.some(name => typeof name === "string" && fold(name) === title))) return;
  const poster = snippets(raw, "artists", "poster", caption);
  const artists = raw.artists.filter((name): name is string => typeof name === "string" &&
    name.length >= 4 && name.length < 85 && !name.includes("@") && (mentions(caption, name) || mentions(poster, name)));
  const time = object(raw.time_evidence);
  const quote = typeof time.exact_text === "string" ? time.exact_text : "";
  const start = typeof raw.time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.time) &&
    time.status === "start_time_stated" && caption.includes(quote) &&
    extractEventTimeFromText(quote) === raw.time &&
    !/\b(?:doors|vrata|otvaranje|warm up|od do|ulaz od|drugi termin|prvi termin|kraj programa)\b/.test(fold(caption)) &&
    (caption.match(/\b(?:[01]?\d|2[0-3])(?::[0-5]\d|\s*h\b)/giu)?.length ?? 0) === 1 ? raw.time : undefined;
  if (start && main.timeStatus === "confirmed" && main.time?.slice(0, 5) !== start &&
      !/\b(?:novi pocetak|nova satnica|pomeren\w*|updated start|new start|time change)\b/.test(fold(caption))) {
    const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
    if (!main.time || !["live music", "nightlife"].includes(main.eventType) ||
        Math.abs(minutes(main.time) - minutes(start)) > 180) return;
  }
  const price = confirmedPrice(raw, caption);
  if (!start && !price && !artists.length) return;
  return { postedAt, artists, ...(start ? { start, quote } : {}), ...(price ? { price } : {}) };
}
