import { getDisplayEventTime } from "../events/event-time";

export type SavedFacts = {
  date: string;
  title: string;
  venue: string;
  time: string;
  address: string;
  price: string;
  notice: string;
};

type SavedListing = {
  date: string;
  title: string;
  venue: string;
  time?: string;
  timeStatus?: string;
  displayTimeStart?: string;
  displayTimeEnd?: string;
  venueLocation?: string;
  ticketPrice?: string;
  reviewedNotice?: string;
};

function compact(value?: string) {
  return value?.trim().replace(/\s+/gu, " ").slice(0, 300) ?? "";
}

export function savedFacts(event: SavedListing): SavedFacts {
  const time = event.time || [event.displayTimeStart, event.displayTimeEnd].filter(Boolean).join("–");
  return {
    date: event.date, title: compact(event.title), venue: compact(event.venue),
    time: event.timeStatus === "unknown" ? "" : getDisplayEventTime(time) ?? "",
    address: compact(event.venueLocation), price: compact(event.ticketPrice),
    notice: compact(event.reviewedNotice),
  };
}

export type SavedChange = keyof SavedFacts | "soldOut" | "cancelled";

function noticeKind(text: string) {
  if (/^(?:sold[ -]?out|rasprodat[ao]?|распродат[ао]?|билеты распроданы|tickets sold out)[.!\s]*$/iu.test(text)) return "soldOut";
  if (/^(?:(?:event )?cancelled|(?:event )?canceled|otkazan[ao]?|отказан[ао]?|отмен[её]н[ао]?)[.!\s]*$/iu.test(text)) return "cancelled";
  return null;
}

export function compareSavedFacts(before: SavedFacts | undefined, current: SavedFacts): SavedChange[] {
  if (!before) return [];
  const changes = new Set<SavedChange>();
  for (const key of ["date", "time", "venue", "address", "price", "title", "notice"] as const) {
    const value = current[key];
    if (before[key].toLowerCase() === value.toLowerCase()) continue;
    changes.add((key === "price" || key === "notice" ? noticeKind(value) : null) ?? key);
  }
  return [...changes];
}

export const MAX_PUBLIC_SAVED_CHECK = 16;
