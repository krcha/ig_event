import { toSearchableText as fold } from "../domain/venues/normalization.ts";
import { normalizeEventTime } from "./event-time.ts";
import { programmeDates, retrospectiveOnly } from "./programme-notice.ts";
import { reviewedTicketDate } from "./reviewed-calendar-date.ts";
import type { EventEvidenceConflictContext as Context, EventEvidenceSourceConflict as Conflict } from "./event-evidence-conflict-policy.ts";

type Repair = {
  rule: "omit_disputed_start" | "labelled_performance" | "festival_day" | "dated_detail_slide" | "paired_room" | "reviewed_ticket_date";
  date: string;
  dateQuote?: string;
  time?: string;
  timeQuote?: string;
  title?: string;
  artists?: string[];
};
const weekdays = ["nedelja sunday", "ponedeljak monday", "utorak tuesday", "sreda wednesday",
  "cetvrtak thursday", "petak friday", "subota saturday"];
const has = (text: string, part: string) => !!fold(part) && (" " + fold(text) + " ").includes(" " + fold(part) + " ");
const uniqueDay = (text: string, date: string) => {
  const days = programmeDates(text, Number(date.slice(0, 4)));
  return days.size === 1 && days.has(date);
};
const weekday = (text: string, date: string) => {
  const mentioned = weekdays.flatMap((tokens, n) => tokens.split(" ").some(word => has(text, word)) ? [n] : []);
  return mentioned.length === 1 && mentioned[0] === new Date(date + "T12:00Z").getUTCDay();
};
const archivedOrChanged = (s: string) => retrospectiveOnly(s) ||
  /\b(?:otkaz\w*|odloz\w*|pomeren\w*|cancel\w*|postpon\w*|reschedul\w*|throwback|recap|aftermovie|prosle godine|last year|memories|umesto|ispravka|zatvoren\w*|closed)\b/.test(fold(s));
const imminent = (postedAt: string | undefined, date: string) => {
  const time = Date.parse(postedAt ?? "");
  const day = Date.parse(date + "T12:00Z");
  return Number.isFinite(time) && day >= time - 12 * 36e5 && day < time + 90 * 864e5;
};

function omitStart(c: Context, conflict: Conflict): Repair | undefined {
  if (c.sourceAccountRole !== "venue" || !c.singleOccurrenceSource || !c.identityEvidenceVerified ||
      !c.timeEvidenceVerified || !uniqueDay(c.sourceCaption, c.resolvedDate)) return;
  const poster = (c.sourcePosterTexts ?? []).join("\n");
  const words = fold(c.selectedTitle);
  const caption = c.sourceCaption;
  const row = c.occurrenceSourceText ?? "";
  if (!has(poster, words) || words.length < 6 ||
      !has(caption, words) && !has(caption, words.replaceAll(" ", "")) ||
      !uniqueDay(poster + "\n" + row, c.resolvedDate) ||
      !c.artists.every(name => has(caption, name) && has(poster, name)) ||
      !poster.toLowerCase().includes(conflict.poster_value.toLowerCase()) ||
      !caption.toLowerCase().includes(conflict.caption_value.toLowerCase())) return;
  const withoutClaims = poster.toLowerCase().replace(conflict.poster_value.toLowerCase(), "") + "\n" +
    caption.toLowerCase().replace(conflict.caption_value.toLowerCase(), "");
  if (/\b\d{1,2}(?:h\b|:\d{2}\b|\s+(?:časova|sati)\b)/iu.test(withoutClaims) ||
      /\b(?:doors?|vrata|projekcij\w*|predstav\w*|showtime\w*|termin\w*|session\w*|screening\w*|first|second|gornji|donji|bina|stage|sala|room|utc|cet|cest|gmt)\b/.test(fold(withoutClaims))) return;
  const clock = /^(?:od\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d)?h?(?:\s*(?:do|[-–—])\s*(?:[01]?\d|2[0-3])(?::[0-5]\d)?h?)?$/iu;
  if (![conflict.poster_value, conflict.caption_value].every(text => clock.test(text) && /h|:/i.test(text))) return;
  const a = normalizeEventTime(conflict.poster_value), b = normalizeEventTime(conflict.caption_value);
  if (!a.startLabel || !b.startLabel || a.startLabel === b.startLabel || a.endLabel !== b.endLabel) return;
  const minutes = (s: string) => 60 * Number(s.slice(0, 2)) + Number(s.slice(3, 5));
  if (Math.abs(minutes(a.startLabel) - minutes(b.startLabel)) > 120) return;
  return { rule: "omit_disputed_start", date: c.resolvedDate, time: "TBD" };
}

// An unlabelled poster clock can be the doors time. Both roles and both
// literal clocks have to be stated together by the same caption.
function labelledShow(c: Context, conflict: Conflict): Repair | undefined {
  const poster = (c.sourcePosterTexts ?? []).join("\n");
  const show = /^koncert pocinje u ([01]?\d|2[0-3]) cas(?:ova)?$/.exec(fold(conflict.caption_value));
  const doors = /^([01]?\d|2[0-3]) cas(?:ova)?$/.exec(fold(conflict.poster_value));
  const text = fold(c.sourceCaption);
  if (!show || !doors || !c.singleOccurrenceSource || !c.dateEvidenceVerified || !c.timeEvidenceVerified ||
      !uniqueDay(c.sourceCaption, c.resolvedDate) || !uniqueDay(c.occurrenceSourceText ?? "", c.resolvedDate) ||
      !has(c.sourceCaption, c.selectedTitle) || !has(c.sourceCaption, c.selectedVenue) ||
      !has(poster, c.selectedTitle) || !has(poster, c.selectedVenue) ||
      !c.artists.includes(c.selectedTitle) || fold(c.selectedTitle).length < 7 ||
      !c.sourcePosterTexts?.some(t => fold(t) === fold(conflict.poster_value)) ||
      !c.sourceCaption.includes(conflict.caption_value) ||
      (text.match(/\b\d{1,2} (?:cas(?:ova)?|sati)\b/g) ?? []).length !== 2 ||
      /\b\d{1,2}(?:h\b|:\d{2}\b)/iu.test(c.sourceCaption) ||
      Number(show[1]) <= Number(doors[1]) || Number(show[1]) - Number(doors[1]) > 3) return;
  const opening = /\bvrata(?: [a-z0-9]+){0,3} otvaraju se u (\d{1,2}) cas(?:ova)?\b/.exec(text);
  if (!opening || opening[1] !== doors[1] || !text.includes(fold(conflict.caption_value) + " a ") ||
      /\b(?:ne|nije|umesto|ako|mozda|pomer\w*|izmen\w*)\s+(?:koncert|vrata|u)\b/.test(text)) return;
  return { rule: "labelled_performance", date: c.resolvedDate,
    time: show[1].padStart(2, "0") + ":00", timeQuote: conflict.caption_value, artists: [c.selectedTitle] };
}

function festival(c: Context, conflict: Conflict): Repair | undefined {
  // Announcing an artist for a two-day festival does not assert that the
  // artist plays both days. Only the festival itself is represented.
  const name = c.selectedTitle.replace(/\s+festival$/i, "");
  const poster = /^(\p{L}{3,12})\s+(\d{1,2})\s*&\s*(\d{1,2})$/u.exec(conflict.poster_value);
  const caption = c.sourceCaption;
  if (!poster || c.singleOccurrenceSource || c.artists.length || c.selectedTime !== "TBD" ||
      c.sourceScheduleRows?.length !== 2 || c.sourceScheduleRows.some(t => !has(t, conflict.poster_value) || !has(t, c.selectedVenue)) ||
      !has(caption, c.selectedVenue) || !caption.includes(conflict.caption_value) ||
      !has(caption, name + " festivalu") || fold(name).length < 6 ||
      !c.rawPosterTitle || fold(c.rawPosterTitle) !== fold(name)) return;
  const year = Number(c.resolvedDate.slice(0, 4));
  const days = programmeDates(conflict.caption_value, year);
  if (days.size !== 2 || !days.has(c.resolvedDate) || programmeDates(caption, year).size !== 2) return;
  const [start, end] = [...days].sort();
  if (Date.parse(end) - Date.parse(start) !== 864e5 ||
      !uniqueDay(poster[2] + " " + poster[1], start) || !uniqueDay(poster[3] + " " + poster[1], end)) return;
  return { rule: "festival_day", title: name + " FESTIVAL", date: c.resolvedDate, dateQuote: conflict.caption_value };
}

function correctedSlide(c: Context, conflict: Conflict): Repair | undefined {
  const sources = c.sourcePosterTexts ?? [];
  const caption = c.sourceCaption;
  const title = fold(c.selectedTitle);
  const posted = c.sourcePostedAt ?? "";
  const year = Number(posted.slice(0, 4));
  const overview = c.occurrenceSourceText ?? "";
  const wrong = programmeDates(conflict.poster_value, year);
  if (c.sourceAccountRole !== "venue" || c.artists.length || c.selectedTime !== "TBD" ||
      !c.identityEvidenceVerified || !c.twoPosterSlides || !sources.includes(overview) ||
      !overview.includes(conflict.poster_value) || !has(overview, title) ||
      !caption.includes(conflict.caption_value) || !has(caption, title) ||
      wrong.size !== 1 || Date.parse([...wrong][0]) >= Date.parse(posted)) return;
  const detailTitle = title.split(" ").filter(t => !weekdays.some(day => day.split(" ").includes(t))).join(" ");
  if (detailTitle.length < 9 || detailTitle === title) return;
  for (const y of [year, year + 1]) {
    const dates = programmeDates(conflict.caption_value, y);
    const [day] = dates;
    if (dates.size !== 1 || !uniqueDay(caption, day) || day.slice(8) !== [...wrong][0].slice(8) ||
        !weekday(title, day) || !imminent(posted, day) || !uniqueDay(overview, [...wrong][0])) continue;
    const detail = sources.filter(s => s !== overview);
    if (detail.length !== 1 || !has(detail[0], detailTitle) || !uniqueDay(detail[0], day)) continue;
    return { rule: "dated_detail_slide", date: day, dateQuote: conflict.caption_value };
  }
}

function pairedRoom(c: Context, conflict: Conflict): Repair | undefined {
  const date = c.resolvedDate;
  const year = Number(date.slice(0, 4));
  const previous = (year - 1) + date.slice(4);
  const posted = c.sourcePostedAt ?? "";
  const poster = conflict.poster_value.replace(/\s*\(year inferred as \d{4}\)$/iu, "");
  if (!c.singleOccurrenceSource || !c.dateEvidenceVerified || c.identityEvidenceVerified !== true ||
      c.sourceAccountRole !== "venue" || !posted.startsWith((year - 1) + "-12-") || date.slice(5, 7) !== "01" ||
      !weekday(poster, date) || !weekday(conflict.caption_value, date) || weekday(conflict.caption_value, previous) ||
      !uniqueDay(poster, date) || !uniqueDay(c.sourceCaption, previous) || !has(c.sourceCaption, conflict.caption_value) ||
      !has(c.sourceCaption, c.selectedTitle) || !has(c.sourcePosterTexts?.join("\n") ?? "", c.selectedTitle) ||
      !has(c.occurrenceSourceText?.split(/caption:/i)[0] ?? "", poster) || !c.pairedRoomCaption ||
      !has(c.pairedRoomCaption, c.selectedTitle) ||
      !uniqueDay(c.pairedRoomCaption.replace(/\b\d{1,2}\s*h\b/giu, " time "), date) ||
      !weekday(c.pairedRoomCaption, date) || archivedOrChanged(c.pairedRoomCaption)) return;
  return { rule: "paired_room", date };
}

export function preciseReading(c: Context, conflict: Conflict): Repair | undefined {
  if (!c.selectedVenue || !c.selectedTitle || !c.venueEvidenceVerified ||
      c.sourceAccountRole !== "venue" && c.sourceAccountRole !== "promoter" ||
      !c.sourceCaption || archivedOrChanged(c.sourceCaption) || !c.sourcePostedAt) return;
  if (conflict.field === "date") {
    const detail = reviewedTicketDate(c, conflict) ?? correctedSlide(c, conflict);
    if (detail) return detail;
  }
  if (!imminent(c.sourcePostedAt, c.resolvedDate)) return;
  if (conflict.field === "time") return omitStart(c, conflict) ?? labelledShow(c, conflict);
  if (conflict.field === "date") return festival(c, conflict) ?? pairedRoom(c, conflict);
}

export function preciseReadingMatches(c: Context, conflict: Conflict) {
  if (!c.preciseRule || !c.dateEvidenceVerified || !c.identityEvidenceVerified || !c.timeEvidenceVerified) return false;
  const reading = preciseReading(c, conflict);
  return !!reading && reading.rule === c.preciseRule && reading.date === c.resolvedDate &&
    (!reading.title || reading.title === c.selectedTitle) && (!reading.time || reading.time === c.selectedTime) &&
    (!reading.artists || JSON.stringify(c.artists) === JSON.stringify(reading.artists));
}
