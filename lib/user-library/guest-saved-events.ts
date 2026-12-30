import type { SetSavedEventResult } from "./saved-events-client";

export const GUEST_SAVED_EVENT_PREFIX = "eventzeka:guest-saved:v1:";
export const MAX_GUEST_SAVED_EVENTS = 500;

export type GuestSavedEvent = {
  _id: string;
  title: string;
  date: string;
  venue: string;
  eventType: string;
  time?: string;
  venueId?: string;
  ticketPrice?: string;
  routeStart?: string;
  routeEnd?: string;
  venueLatitude?: number | null;
  venueLongitude?: number | null;
  venueLocation?: string;
  reviewedNotice?: string;
  displayTimeLabel?: string;
  displayTimeStart?: string;
  displayTimeEnd?: string;
  displayTimeSource?: string;
};

export type GuestSavedRecord = {
  version: 1;
  event: GuestSavedEvent;
  revision: string;
  ownerId?: string;
};
export type GuestSavedStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const validId = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id);

export function guestEventSnapshot(value: unknown): GuestSavedEvent | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row._id !== "string" || !validId(row._id) ||
    typeof row.title !== "string" || !row.title.trim() ||
    typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
    typeof row.venue !== "string") return null;
  const event: GuestSavedEvent = {
    _id: row._id, title: row.title.slice(0, 500), date: row.date,
    venue: row.venue.slice(0, 300),
    eventType: String(row.eventType ?? row.primaryCategory ?? "event").slice(0, 100),
  };
  if (typeof row.venueLatitude === "number" && Math.abs(row.venueLatitude) <= 90 &&
      typeof row.venueLongitude === "number" && Math.abs(row.venueLongitude) <= 180) {
    event.venueLatitude = row.venueLatitude;
    event.venueLongitude = row.venueLongitude;
  }
  for (const field of ["routeStart", "routeEnd", "time", "venueId", "ticketPrice", "venueLocation", "reviewedNotice", "displayTimeLabel", "displayTimeStart", "displayTimeEnd", "displayTimeSource"] as const) {
    const content = row[field];
    if (typeof content === "string") event[field] = content.slice(0, 300);
  }
  if (!event.displayTimeLabel && typeof row.timeLabel === "string") event.displayTimeLabel = row.timeLabel.slice(0, 300);
  if (row.timeStatus === "unknown") {
    delete event.time; delete event.displayTimeStart; delete event.displayTimeEnd;
  }
  return event;
}

function savedKey(eventId: string, ownerId?: string): string {
  return ownerId
    ? GUEST_SAVED_EVENT_PREFIX + "owner:" + encodeURIComponent(ownerId) + ":" + eventId
    : GUEST_SAVED_EVENT_PREFIX + eventId;
}

function readRecord(storage: GuestSavedStorage, eventId: string, ownerId?: string): GuestSavedRecord | null {
  const raw = storage.getItem(savedKey(eventId, ownerId));
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    const event = guestEventSnapshot(value?.event);
    if (value?.version !== 1 || !event || event._id !== eventId || typeof value.revision !== "string" ||
      (value.ownerId !== undefined && typeof value.ownerId !== "string") ||
      (ownerId && value.ownerId !== ownerId)) return null;
    return { version: 1, event, revision: value.revision, ...(value.ownerId ? { ownerId: value.ownerId } : {}) };
  } catch { return null; }
}

export function readGuestSavedEvents(storage: GuestSavedStorage, ownerId: string | null = null): GuestSavedRecord[] {
  const records = new Map<string, GuestSavedRecord>();
  const retries = new Map<string, GuestSavedRecord>();
  const ownerPrefix = ownerId ? savedKey("", ownerId) : null;
  for (let i = 0; i < storage.length && records.size < MAX_GUEST_SAVED_EVENTS; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(GUEST_SAVED_EVENT_PREFIX)) continue;
    const prefix = ownerPrefix && key.startsWith(ownerPrefix) ? ownerPrefix : GUEST_SAVED_EVENT_PREFIX;
    const id = key.slice(prefix.length);
    if (!validId(id)) continue;
    const record = readRecord(storage, id, ownerId && prefix === ownerPrefix ? ownerId : undefined);
    if (!record) continue;
    if (!record.ownerId) records.set(id, record);
    else if (record.ownerId === ownerId && retries.size < MAX_GUEST_SAVED_EVENTS) retries.set(id, record);
  }
  for (const [id, record] of retries) {
    if (records.size >= MAX_GUEST_SAVED_EVENTS) break;
    if (!records.has(id)) records.set(id, record);
  }
  return [...records.values()];
}

export function writeGuestSavedEvent(storage: GuestSavedStorage, eventId: string, saved: boolean, value?: unknown): GuestSavedEvent | null {
  if (!validId(eventId)) throw new Error("This event could not be saved.");
  const previous = readRecord(storage, eventId);
  if (!saved) {
    if (!previous?.ownerId) storage.removeItem(savedKey(eventId));
    return null;
  }
  const event = guestEventSnapshot(value);
  if (!event || event._id !== eventId) throw new Error("Open this event and try saving it again.");
  if ((!previous || previous.ownerId) && readGuestSavedEvents(storage).length >= MAX_GUEST_SAVED_EVENTS) {
    throw new Error("Saved is full on this device. Remove an event and try again.");
  }
  if (previous?.ownerId) storage.setItem(savedKey(eventId, previous.ownerId), JSON.stringify(previous));
  const record: GuestSavedRecord = { version: 1, event, revision: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}` };
  storage.setItem(savedKey(eventId), JSON.stringify(record));
  return event;
}

export function removeGuestSavedEventForOwner(storage: GuestSavedStorage, eventId: string, ownerId: string) {
  storage.removeItem(savedKey(eventId, ownerId));
  if (readRecord(storage, eventId)?.ownerId === ownerId) storage.removeItem(savedKey(eventId));
}

export function claimGuestSavedEvents(storage: GuestSavedStorage, ownerId: string) {
  const claimed: GuestSavedRecord[] = [];
  const failedEventIds: string[] = [];
  for (const record of readGuestSavedEvents(storage, ownerId)) {
    const id = record.event._id;
    try {
      const guest = readRecord(storage, id);
      if (guest?.revision === record.revision && (!guest.ownerId || guest.ownerId === ownerId)) {
        const serialized = JSON.stringify({ ...guest, ownerId });
        if (!guest.ownerId) storage.setItem(savedKey(id), serialized);
        storage.setItem(savedKey(id, ownerId), serialized);
        const current = readRecord(storage, id);
        if (current?.ownerId === ownerId && current.revision === record.revision) storage.removeItem(savedKey(id));
      }
      const owned = readRecord(storage, id, ownerId);
      if (owned?.revision === record.revision) claimed.push(owned);
    } catch { failedEventIds.push(id); }
  }
  return { claimed, failedEventIds };
}

export async function syncGuestSavedEvents(
  storage: GuestSavedStorage,
  ownerId: string,
  save: (eventId: string) => Promise<SetSavedEventResult>,
  isCurrentOwner: () => boolean,
  shouldSync: (eventId: string) => boolean = () => true,
): Promise<{ failedEventIds: string[]; savedEventIds: string[] }> {
  if (!isCurrentOwner()) return { failedEventIds: [], savedEventIds: [] };
  const { claimed: records, failedEventIds } = claimGuestSavedEvents(storage, ownerId);
  const savedEventIds: string[] = [];
  let cursor = 0;
  async function next() {
    while (cursor < records.length && isCurrentOwner()) {
      const record = records[cursor++];
      const id = record.event._id;
      try {
        if (!shouldSync(id)) continue;
        const latest = readRecord(storage, id, ownerId);
        if (!latest || latest.revision !== record.revision || latest.ownerId !== ownerId) continue;
        if (!isCurrentOwner()) break;
        const result = await save(id);
        if (!isCurrentOwner()) break;
        if (result.success && result.saved === true) {
          const current = readRecord(storage, id, ownerId);
          if (current?.revision === record.revision && current.ownerId === ownerId) storage.removeItem(savedKey(id, ownerId));
          savedEventIds.push(id);
        } else failedEventIds.push(id);
      } catch { failedEventIds.push(id); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, records.length) }, next));
  return { failedEventIds, savedEventIds };
}
