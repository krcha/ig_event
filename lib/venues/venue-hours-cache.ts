export type VenueHoursSource = "osm" | "google" | "manual" | "none";

export type VenueHoursWindow = {
  day: number;
  end: string;
  spansNextDay?: boolean;
  start: string;
};

export type VenueHoursDay = {
  closed: boolean;
  day: number;
  windows: VenueHoursWindow[];
};

export type VenueHoursJson = {
  eventOnly?: true;
  seasons?: { from: number; through: number; weekly: VenueHoursDay[] }[];
  generatedAt: string;
  raw?: Record<string, unknown>;
  source: VenueHoursSource;
  timezone: string;
  version: 1;
  weekly: VenueHoursDay[];
};

export type VenueHoursCacheFields = {
  googlePlaceId?: string | null;
  hoursError?: string | null;
  hoursExpiresAt?: number | null;
  hoursFetchedAt?: number | null;
  hoursJson?: string | null;
  hoursSource?: VenueHoursSource | null;
  hoursTimezone?: string | null;
  osmElementId?: string | null;
  osmElementType?: string | null;
};

export type VenueHoursWindowForDate =
  | { status: "closed" }
  | { status: "open"; window: VenueHoursWindow }
  | { status: "unknown" };

export type VenueHoursWindowsForDate =
  | { status: "closed" }
  | { status: "open"; windows: VenueHoursWindow[] }
  | { status: "unknown" };

export const BELGRADE_TIMEZONE = "Europe/Belgrade";
export const VENUE_HOURS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

const TIME_LABEL_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVenueHoursSource(value: unknown): value is VenueHoursSource {
  return value === "osm" || value === "google" || value === "manual" || value === "none";
}

function isTimeLabel(value: unknown): value is string {
  return typeof value === "string" && TIME_LABEL_PATTERN.test(value);
}

function readProofTimestamp(value: unknown): number | null {
  if (typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(value)) {
    return null;
  }
  const timestamp = Date.parse(value);
  const date = value.slice(0, 10);
  const calendarDate = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || !Number.isFinite(calendarDate.getTime()) ||
    calendarDate.toISOString().slice(0, 10) !== date ||
    /[+-]14:(?!00$)/.test(value)) {
    return null;
  }
  return timestamp;
}

function isEvidenceUrl(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function getVenueOperatingStatus(
  hours: VenueHoursJson | null,
  now: Date | number = Date.now(),
): "temporarily_closed" | "permanently_closed" | "needs_review" | null {
  const proof = hours?.raw?.operatingStatus;
  const nowTimestamp = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(nowTimestamp) || !isRecord(proof) || proof.verified !== true ||
    (proof.status !== "temporarily_closed" && proof.status !== "permanently_closed") ||
    (proof.reviewNote !== undefined && typeof proof.reviewNote !== "string") ||
    !Array.isArray(proof.sourceUrls) || proof.sourceUrls.length === 0 ||
    !proof.sourceUrls.every(isEvidenceUrl)) {
    return null;
  }
  const checkedAt = readProofTimestamp(proof.checkedAt);
  if (checkedAt === null || checkedAt > nowTimestamp) {
    return null;
  }
  if (proof.reviewAfter !== undefined) {
    const reviewAfter = readProofTimestamp(proof.reviewAfter);
    if (reviewAfter === null) {
      return null;
    }
    if (reviewAfter <= nowTimestamp) {
      return "needs_review";
    }
  }
  return proof.status;
}

function readTimeMinutes(value: string): number | null {
  if (!isTimeLabel(value)) {
    return null;
  }

  const [hours, minutes] = value.split(":").map((part) => Number.parseInt(part, 10));
  return hours * 60 + minutes;
}

function normalizeWeekday(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 6) {
    return null;
  }

  return value;
}

function parseVenueHoursWindow(value: unknown): VenueHoursWindow | null {
  if (!isRecord(value)) {
    return null;
  }

  const day = normalizeWeekday(value.day);
  if (day === null || !isTimeLabel(value.start) || !isTimeLabel(value.end)) {
    return null;
  }

  return {
    day,
    end: value.end,
    ...(value.spansNextDay === true ? { spansNextDay: true } : {}),
    start: value.start,
  };
}

function parseVenueHoursDay(value: unknown): VenueHoursDay | null {
  if (!isRecord(value)) {
    return null;
  }

  const day = normalizeWeekday(value.day);
  if (day === null || !Array.isArray(value.windows)) {
    return null;
  }

  const windows = value.windows
    .map(parseVenueHoursWindow)
    .filter((window): window is VenueHoursWindow => Boolean(window))
    .sort((left, right) => left.start.localeCompare(right.start));

  return {
    closed: value.closed === true,
    day,
    windows,
  };
}

function parseWeek(value: unknown): VenueHoursDay[] | null {
  if (!Array.isArray(value) || value.length > 7) return null;
  const days: VenueHoursDay[] = [];
  for (const row of value) {
    const day = parseVenueHoursDay(row);
    if (!day || days.some(other => other.day === day.day) || typeof row.closed !== "boolean" ||
      row.windows.length !== day.windows.length || (day.closed && day.windows.length) ||
      day.windows.some(window => window.day !== day.day)) return null;
    days.push(day);
  }
  return days;
}

export function hoursForMonth(hours: VenueHoursJson, month: number): VenueHoursDay[] {
  if (hours.eventOnly) return [];
  if (!hours.seasons) return hours.weekly;
  return hours.seasons.find(({ from, through }) => from <= through
    ? month >= from && month <= through : month >= from || month <= through)?.weekly ?? [];
}

function parseSeasons(value: unknown): VenueHoursJson["seasons"] {
  if (!Array.isArray(value) || !value.length || value.length > 12) return;
  const occupied = new Set<number>();
  const seasons: NonNullable<VenueHoursJson["seasons"]> = [];
  for (const row of value) {
    if (!isRecord(row)) return;
    const { from, through } = row;
    const weekly = parseWeek(row.weekly);
    if (!weekly || typeof from !== "number" || typeof through !== "number" ||
      [from, through].some(n => !Number.isInteger(n) || n < 1 || n > 12)) return;
    for (let i = from; ; i = i % 12 + 1) {
      if (occupied.has(i)) return;
      occupied.add(i);
      if (i === through) break;
    }
    seasons.push({ from, through, weekly });
  }
  return seasons;
}

export function compactCompassHoursJson(value: string | null | undefined): string | undefined {
  const hours = parseVenueHoursJson(value);
  if (!hours) return;
  const { raw, ...weeklyHours } = hours;
  return JSON.stringify({ ...weeklyHours, ...(raw?.operatingStatus ? { raw: { operatingStatus: raw.operatingStatus } } : {}) });
}

export function parseVenueHoursJson(value: string | null | undefined): VenueHoursJson | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    if (!isRecord(parsed) || parsed.version !== 1 || !isVenueHoursSource(parsed.source)) {
      return null;
    }

    const timezone = typeof parsed.timezone === "string" ? parsed.timezone : BELGRADE_TIMEZONE;
    const generatedAt = typeof parsed.generatedAt === "string" ? parsed.generatedAt : "";
    const weekly = parseWeek(parsed.weekly);
    const seasons = parseSeasons(parsed.seasons);
    if (!weekly || (parsed.seasons !== undefined && !seasons) ||
      (parsed.eventOnly !== undefined && parsed.eventOnly !== true) ||
      (parsed.eventOnly && seasons) ||
      ((parsed.eventOnly || seasons) && (parsed.source !== "manual" || weekly.length))) return null;

    return {
      ...(parsed.eventOnly ? { eventOnly: true } : {}),
      ...(seasons ? { seasons } : {}),
      generatedAt,
      raw: isRecord(parsed.raw) ? parsed.raw : undefined,
      source: parsed.source,
      timezone,
      version: 1,
      weekly,
    };
  } catch {
    return null;
  }
}

export function serializeVenueHoursJson(value: VenueHoursJson): string {
  return JSON.stringify(value);
}

export function parseEventDateWeekday(value: string | null | undefined): number | null {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const parsed = new Date(year, month - 1, day);

  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }

  return parsed.getDay();
}

export function getVenueHoursWindowsForDate(
  venueHours: VenueHoursCacheFields | null | undefined,
  eventDate: string | null | undefined,
): VenueHoursWindowsForDate {
  const hoursJson = parseVenueHoursJson(venueHours?.hoursJson);
  const weekday = parseEventDateWeekday(eventDate);
  if (!hoursJson || weekday === null || !eventDate || hoursJson.source === "none" ||
    hoursJson.timezone !== BELGRADE_TIMEZONE || getVenueOperatingStatus(hoursJson) ||
    (venueHours?.hoursSource && hoursJson.source !== venueHours.hoursSource) ||
    (venueHours?.hoursTimezone && venueHours.hoursTimezone !== BELGRADE_TIMEZONE)) {
    return { status: "unknown" };
  }

  const day = hoursForMonth(hoursJson, Number(eventDate.slice(5, 7))).find((candidate) => candidate.day === weekday);
  if (!day) {
    return { status: "unknown" };
  }
  if (day.closed) {
    return { status: "closed" };
  }
  if (day.windows.length === 0) {
    return { status: "unknown" };
  }

  return { status: "open", windows: day.windows };
}

export function getVenueHoursWindowForDate(
  venueHours: VenueHoursCacheFields | null | undefined,
  eventDate: string | null | undefined,
  preferredStartTime?: string | null,
): VenueHoursWindowForDate {
  const hoursForDate = getVenueHoursWindowsForDate(venueHours, eventDate);
  if (hoursForDate.status !== "open") {
    return hoursForDate;
  }

  const preferredStartMinutes = preferredStartTime
    ? readTimeMinutes(preferredStartTime)
    : null;
  const preferredWindow =
    preferredStartMinutes === null
      ? undefined
      : hoursForDate.windows.find((candidate) => {
          const start = readTimeMinutes(candidate.start);
          const end = readTimeMinutes(candidate.end);
          if (start === null || end === null) {
            return false;
          }

          if (candidate.spansNextDay || end <= start) {
            return preferredStartMinutes >= start || preferredStartMinutes < end;
          }

          return preferredStartMinutes >= start && preferredStartMinutes < end;
        });
  const window = preferredWindow ?? hoursForDate.windows[0];

  return { status: "open", window };
}

// Existing review receipts include a deadline even when the schedule remains in use.
export function keepsLastKnownHours(source: VenueHoursSource | null | undefined): boolean {
  return source === "manual" || source === "google" || source === "osm";
}

export function shouldRefreshVenueHoursCache(
  venueHours: VenueHoursCacheFields,
  now = Date.now(),
): boolean {
  if (venueHours.hoursJson) {
    if (keepsLastKnownHours(venueHours.hoursSource)) return false;
    const saved = parseVenueHoursJson(venueHours.hoursJson);
    if (keepsLastKnownHours(saved?.source) || saved?.raw?.operatingStatus) return false;
  }

  return !venueHours.hoursExpiresAt || venueHours.hoursExpiresAt < now;
}

export function formatVenueHoursWindow(window: VenueHoursWindow): string {
  if (window.start === "00:00" && window.end === "00:00" && window.spansNextDay) {
    return "Open 24 hours";
  }
  return `${window.start}–${window.end}`;
}

export function createEmptyVenueHoursJson(options: {
  error?: string;
  generatedAt: string;
  source?: VenueHoursSource;
  timezone?: string;
}): VenueHoursJson {
  return {
    generatedAt: options.generatedAt,
    raw: options.error ? { error: options.error } : undefined,
    source: options.source ?? "none",
    timezone: options.timezone ?? BELGRADE_TIMEZONE,
    version: 1,
    weekly: [],
  };
}
