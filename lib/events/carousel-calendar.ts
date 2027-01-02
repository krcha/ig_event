import { toSearchableText as fold } from "../domain/venues/normalization.ts";
import { findNamedWeekdays, weekdayOfIsoDate } from "./event-validation.ts";
import { programmeDates, retrospectiveOnly } from "./programme-notice.ts";

function range(value: unknown) {
  if (typeof value !== "string") return;
  const match = value.match(/^(?:(?:од|od|from)\s+)?(\d{1,2})\.?\s*(?:[-–—]|до|do|to)\s*(\d{1,2})\.?\s+(\p{L}{3,14})\s+(20\d\d)\.?(?:\s+(?:године|godine))?\.?$/iu);
  if (!match) return;
  const day = (n: string) => [...programmeDates(n + " " + match[3], Number(match[4]))][0];
  const start = day(match[1]), end = day(match[2]);
  if (start && end && end > start) return { start, end };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// A stale year on a shared cover can be disambiguated by the caption and
// a complete set of dated programme slides. Never expand the range into
// occurrences. This proof is repeated against the immutable source on write.
export function carouselProgrammeDays(
  raw: Record<string, unknown>, caption?: string | null, postedAt?: string | null,
): string[] | undefined {
  const entries = raw.schedule_entries;
  const images = record(raw._carouselMedia).images;
  if (raw._carouselContractVersion !== "carousel_evidence_v1" || raw._extractionPolicyVersion !== "event_quality_v1" ||
      raw.is_event !== true || !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length ||
      !Array.isArray(entries) || entries.length < 2 || entries.length > 64 ||
      !Array.isArray(images) || images.length < 3 || images.length > 64 ||
      !caption || raw.source_caption !== caption || !postedAt || retrospectiveOnly(caption) ||
      /\b(?:otkaz\w*|odloz\w*|cancel\w*|postpon\w*|pomer\w*)\b/u.test(fold(caption))) return;
  const slides = new Set(images.map(image => record(image).slideIndex));
  if (slides.size !== images.length || record(raw._carouselMedia).knownSlideCount !== slides.size ||
      images.some((_, index) => !slides.has(index))) return;
  const first = record(entries[0]);
  const conflict = record(Array.isArray(first.source_conflicts) && first.source_conflicts[0]);
  const old = range(conflict.poster_value), current = range(conflict.caption_value);
  if (!current || !old || old.start.slice(4) !== current.start.slice(4) || old.end.slice(4) !== current.end.slice(4) ||
      typeof conflict.caption_value !== "string" || !caption.includes(conflict.caption_value) ||
      typeof first.venue !== "string" || !first.venue.trim()) return;
  const year = Number(current.start.slice(0, 4));
  const ahead = Date.parse(current.start + "T12:00Z") - Date.parse(postedAt);
  if (Number(old.start.slice(0, 4)) !== year - 1 || !Number.isFinite(ahead) || ahead < 0 || ahead > 90 * 86400000 ||
      caption.match(/\b20\d{2}\b/gu)?.some(printed => Number(printed) !== year)) return;
  const days = new Map<string, number>();
  const sessions = new Set<string>();
  const result: string[] = [];
  let cover: number | undefined;
  for (const value of entries) {
    const row = record(value), date = record(row.date_evidence), time = record(row.time_evidence);
    const slide = date.slide_index;
    if (row.date || date.resolved_date || date.is_relative !== false || date.source !== "poster" ||
        typeof slide !== "number" || !slides.has(slide) || !Array.isArray(row.source_slide_indexes) ||
        row.source_slide_indexes.length !== 2 || !row.source_slide_indexes.includes(slide) || !Array.isArray(row.poster_evidence) ||
        typeof date.exact_text !== "string" || !/^\p{L}+,?\s+\d{1,2}\.?\s+\p{L}{3,14}\.?$/u.test(date.exact_text) ||
        row.venue !== first.venue || typeof row.title !== "string" || !row.title.trim() ||
        typeof row.source_text !== "string" || !fold(row.source_text).includes(fold(row.title)) ||
        time.source !== "poster" || time.slide_index !== slide || time.status !== "start_time_stated" ||
        typeof time.exact_text !== "string" || !/^(?:[01]\d|2[0-3])[.:][0-5]\d$/.test(time.exact_text) ||
        time.exact_text.replace(".", ":") !== row.time || !row.source_text.includes(time.exact_text) ||
        !Array.isArray(row.source_conflicts) || row.source_conflicts.length !== 1) return;
    const claim = record(row.source_conflicts[0]);
    if (claim.field !== "date" || claim.caption_value !== conflict.caption_value ||
        claim.poster_value !== conflict.poster_value) return;
    for (const item of row.poster_evidence) {
      const snippet = record(item);
      const period = range(snippet.text);
      if (!period) continue;
      if (period.start !== old.start || period.end !== old.end || typeof snippet.slide_index !== "number" ||
          !slides.has(snippet.slide_index) || !row.source_slide_indexes.includes(snippet.slide_index) ||
          cover !== undefined && cover !== snippet.slide_index) return;
      cover = snippet.slide_index;
    }
    const dates = programmeDates(date.exact_text, year);
    const [day] = dates;
    const weekdays = findNamedWeekdays(date.exact_text);
    const key = day + " " + row.time;
    if (dates.size !== 1 || day < current.start || day > current.end ||
        weekdays.length !== 1 || weekdays[0] !== weekdayOfIsoDate(day) ||
        weekdays[0] === weekdayOfIsoDate((year - 1) + day.slice(4)) ||
        days.has(day) && days.get(day) !== slide || sessions.has(key)) return;
    days.set(day, slide);
    sessions.add(key);
    result.push(day);
  }
  if (cover === undefined || slides.size !== days.size + 1 || new Set([cover, ...days.values()]).size !== slides.size ||
      days.size !== Number(current.end.slice(8)) - Number(current.start.slice(8)) + 1 ||
      entries.some(row => !row.source_slide_indexes.includes(cover))) return;
  return result;
}
