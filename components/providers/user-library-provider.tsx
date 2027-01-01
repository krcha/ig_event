"use client";

import { LivePlans, type LiveState } from "@/lib/user-library/live-plans";
import { PlanFeedback } from "@/components/saved/plan-feedback";
import { eventOutingDate } from "@/lib/venues/venue-open-now";
import { TasteProvider, useTasteStore } from "./taste-provider";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { getPublicTodayKey } from "@/lib/events/public-date";
import { claimGuestDiscoverSessions } from "@/lib/discover/swipe-session";
import { useRequireAuth } from "@/lib/auth/use-require-auth";
import {
  failedSavedEventResult,
  requestSavedEventState,
  saveEventSelection,
  type SaveEventsResult,
  type SetSavedEventResult,
} from "@/lib/user-library/saved-events-client";
import {
  claimGuestSavedEvents,
  GUEST_SAVED_EVENT_PREFIX,
  MAX_GUEST_SAVED_EVENTS,
  readGuestSavedEvents,
  removeGuestSavedEventForOwner,
  syncGuestSavedEvents,
  writeGuestSavedEvent,
} from "@/lib/user-library/guest-saved-events";

type LibraryEvent = {
  _id: string;
  title?: string;
  date?: string;
  time?: string;
  venue?: string;
  venueId?: string;
  eventType?: string;
  ticketPrice?: string;
  attendance?: number | string;
  attendanceCount?: number | string;
  attendeeCount?: number | string;
  attendees?: number | string;
  attendeesCount?: number | string;
  going?: number | string;
  goingCount?: number | string;
  status?: string;
};

type LibraryVenue = {
  _id: string;
  name?: string;
  category?: string;
};

type UserLibraryPayload = {
  savedNotices?: SavedNotices;
  favoriteVenueIds?: unknown;
  favoriteVenues?: unknown;
  savedEventIds?: unknown;
  savedEvents?: unknown;
};

type ToggleFavoriteVenuePayload = {
  favorite?: unknown;
  venue?: unknown;
};

type ToggleSavedEventOptions = {
  expectedSaved?: boolean;
  event?: unknown;
};

type ToggleFavoriteVenueOptions = {
  expectedFavorite?: boolean;
};

type UserLibraryContextValue = {
  planStorageKey?: string;
  plans: LivePlans;
  live: LiveState;
  privateSavedEventIds: ReadonlySet<string>;
  setPrivateEvent: (eventId: string, saved: boolean, event?: unknown) => Promise<SetSavedEventResult>;
  savedNotices: SavedNotices;
  error: string | null;
  favoriteVenueIds: ReadonlySet<string>;
  favoriteVenues: readonly LibraryVenue[];
  isEventPending: (eventId: string) => boolean;
  isLibraryLoaded: boolean;
  isSignedIn: boolean;
  refreshIfStale: () => Promise<void>;
  isVenuePending: (venueId: string) => boolean;
  refreshLibrary: () => Promise<void>;
  savedEventIds: ReadonlySet<string>;
  savedEvents: readonly LibraryEvent[];
  saveEvents: (eventIds: readonly string[], events?: readonly { _id: string }[]) => Promise<SaveEventsResult>;
  setSavedEvent: (eventId: string, saved: boolean, event?: unknown) => Promise<SetSavedEventResult>;
  toggleFavoriteVenue: (
    venueId: string,
    options?: ToggleFavoriteVenueOptions,
  ) => Promise<boolean | null>;
  toggleSavedEvent: (eventId: string, options?: ToggleSavedEventOptions) => Promise<boolean | null>;
  outingDate: string;
  upcomingSavedEventCount: number;
};

const emptySet = new Set<string>();
const emptyNotices = { unavailable: 0, postponed: 0, cancelled: 0 };
type SavedNotices = typeof emptyNotices;

const emptyPlans = new LivePlans();
const UserLibraryContext = createContext<UserLibraryContextValue>({
  privateSavedEventIds: emptySet,
  setPrivateEvent: async (id) => failedSavedEventResult(id, "Authentication required.", true),
  plans: emptyPlans,
  live: emptyPlans.serverSnapshot(),
  savedNotices: emptyNotices,
  error: null,
  favoriteVenueIds: emptySet,
  favoriteVenues: [],
  isEventPending: () => false,
  isLibraryLoaded: false,
  isSignedIn: false,
  refreshIfStale: async () => {},
  isVenuePending: () => false,
  refreshLibrary: async () => {},
  savedEventIds: emptySet,
  savedEvents: [],
  saveEvents: async (eventIds) => ({
    authenticationRequired: true,
    failedEventIds: [...new Set(eventIds)],
    savedEventIds: [],
  }),
  setSavedEvent: async (eventId) => failedSavedEventResult(eventId, "Authentication required.", true),
  toggleFavoriteVenue: async () => null,
  toggleSavedEvent: async () => null,
  outingDate: getPublicTodayKey(),
  upcomingSavedEventCount: 0,
});

function idsFromPayload(value: unknown): Set<string> {
  if (!Array.isArray(value)) {
    return new Set();
  }

  return new Set(value.filter((item): item is string => typeof item === "string"));
}

function isRecordWithId(value: unknown): value is { _id: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "_id" in value &&
    typeof (value as { _id?: unknown })._id === "string"
  );
}

function eventsFromPayload(value: unknown): LibraryEvent[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(isRecordWithId) as LibraryEvent[];
}

function venuesFromPayload(value: unknown): LibraryVenue[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(isRecordWithId) as LibraryVenue[];
}

function eventFromPayload(value: unknown): LibraryEvent | null {
  return isRecordWithId(value) ? (value as LibraryEvent) : null;
}

function venueFromPayload(value: unknown): LibraryVenue | null {
  return isRecordWithId(value) ? (value as LibraryVenue) : null;
}

function toggleSetValue(values: ReadonlySet<string>, id: string, enabled: boolean): Set<string> {
  const next = new Set(values);
  if (enabled) {
    next.add(id);
  } else {
    next.delete(id);
  }
  return next;
}

function upsertById<T extends { _id: string }>(items: readonly T[], item: T): T[] {
  const next = items.filter((existing) => existing._id !== item._id);
  next.push(item);
  return next;
}

function removeById<T extends { _id: string }>(items: readonly T[], id: string): T[] {
  return items.filter((item) => item._id !== id);
}

function isUpcomingSavedEvent(event: LibraryEvent, activeIds: ReadonlySet<string>, today: string): boolean {
  if (!activeIds.has(event._id) || typeof event.date !== "string") {
    return false;
  }

  if (event.status && event.status !== "approved") {
    return false;
  }

  return event.date >= today;
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body.error === "string" ? body.error : fallback;
  } catch {
    return fallback;
  }
}

type LibraryAuth = ReturnType<typeof useRequireAuth>;

function LibraryStateProvider({ children, identity }: { children: React.ReactNode; identity: Pick<LibraryAuth, "isLoaded" | "isSignedIn" | "requireAuth" | "userId"> }) {
  const { isLoaded, isSignedIn, requireAuth, userId } = identity;
  const taste = useTasteStore(!isLoaded || (isSignedIn && !userId) ? undefined : isSignedIn ? userId : null);
  const { record } = taste;
  const planStorageKey = isLoaded && (!isSignedIn || userId)
    ? "eventzeka:plans:v1:" + (isSignedIn ? "owner:" + userId : "guest") : undefined;
  const plans = useMemo(() => new LivePlans(planStorageKey), [planStorageKey]);
  useEffect(() => plans.mount(), [plans]);
  const live = useSyncExternalStore(plans.subscribe, plans.snapshot, plans.serverSnapshot);
  const [savedEventIds, setSavedEventIds] = useState<Set<string>>(new Set());
  const [favoriteVenueIds, setFavoriteVenueIds] = useState<Set<string>>(new Set());
  const [savedEvents, setSavedEvents] = useState<LibraryEvent[]>([]);
  const [savedNotices, setSavedNotices] = useState<SavedNotices>(emptyNotices);
  const [favoriteVenues, setFavoriteVenues] = useState<LibraryVenue[]>([]);
  const [pendingSavedEventIds, setPendingSavedEventIds] = useState<Set<string>>(new Set());
  const [pendingFavoriteVenueIds, setPendingFavoriteVenueIds] = useState<Set<string>>(new Set());
  const [isLibraryLoaded, setIsLibraryLoaded] = useState(false);
  const [libraryUserId, setLibraryUserId] = useState<string | null | undefined>();
  const libraryOwnerRef = useRef(libraryUserId);
  libraryOwnerRef.current = libraryUserId;
  const [error, setError] = useState<string | null>(null);
  const lastRead = useRef<{ owner: string; time: number } | null>(null);
  const [guestVersion, setGuestVersion] = useState(0);
  const syncingOwners = useRef(new Set<string>());
  const syncAgain = useRef(new Set<string>());
  const libraryRequest = useRef(0);
  const editClock = useRef(0);
  const confirmedEdits = useRef(new Map<string, { owner: string; saved: boolean; event: LibraryEvent | null; clock: number }>());
  const confirmedFavorites = useRef(new Map<string, { favorite: boolean; venue: LibraryVenue | null; clock: number }>());
  const explicitIntent = useRef(new Map<string, boolean>());
  const authRef = useRef({ isLoaded, isSignedIn, userId });
  if (authRef.current.userId !== userId || authRef.current.isSignedIn !== isSignedIn || authRef.current.isLoaded !== isLoaded) {
    authRef.current = { isLoaded, isSignedIn, userId };
  }
  const savedEventRequests = useRef(new Map<string, {
    promise: Promise<SetSavedEventResult>;
    saved: boolean;
  }>());

  const refreshLibrary = useCallback(async () => {
    const owner = authRef.current;
    if (!isLoaded || owner.userId !== userId || owner.isSignedIn !== isSignedIn) return;
    const request = ++libraryRequest.current;
    if (!isSignedIn || !userId) {
      const guest = readGuestSavedEvents(window.localStorage);
      setSavedEventIds(new Set(guest.map(record => record.event._id)));
      setFavoriteVenueIds(new Set());
      setSavedEvents(guest.map(record => record.event));
      setSavedNotices(emptyNotices);
      setFavoriteVenues([]);
      setPendingSavedEventIds(new Set());
      setPendingFavoriteVenueIds(new Set());
      setLibraryUserId(null);
      setIsLibraryLoaded(true);
      setError(null);
      return;
    }

    // Revalidation must not unmount an open route or replace a loaded schedule.
    if (libraryOwnerRef.current !== userId) setIsLibraryLoaded(false);
    setError(null);
    const startedAt = editClock.current;
    try { claimGuestDiscoverSessions(window.localStorage, userId); } catch {}
    try { claimGuestSavedEvents(window.localStorage, userId); } catch {}

    const isCurrent = () => authRef.current === owner && libraryRequest.current === request;
    let body: UserLibraryPayload;
    try {
      const response = await fetch("/api/user/library", { cache: "no-store" });
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, "Could not load your saved items."));
      }
      body = (await response.json()) as UserLibraryPayload;
    } catch (error) {
      if (!isCurrent()) return;
      throw error;
    }
    if (!isCurrent()) return;
    let guest: ReturnType<typeof readGuestSavedEvents> = [];
    try { guest = readGuestSavedEvents(window.localStorage, userId); } catch {}
    lastRead.current = { owner: userId, time: Date.now() };
    let nextIds = idsFromPayload(body.savedEventIds);
    let nextEvents = eventsFromPayload(body.savedEvents);
    for (const record of guest) {
      nextIds.add(record.event._id);
      if (!nextEvents.some(event => event._id === record.event._id)) nextEvents.push(record.event);
    }
    for (const [id, edit] of confirmedEdits.current) {
      if (edit.owner !== userId || edit.clock <= startedAt) continue;
      nextIds = toggleSetValue(nextIds, id, edit.saved);
      nextEvents = !edit.saved ? removeById(nextEvents, id) : edit.event ? upsertById(nextEvents, edit.event) : nextEvents;
    }
    let nextFavoriteIds = idsFromPayload(body.favoriteVenueIds);
    let nextVenues = venuesFromPayload(body.favoriteVenues);
    for (const [id, edit] of confirmedFavorites.current) {
      if (edit.clock <= startedAt) continue;
      nextFavoriteIds = toggleSetValue(nextFavoriteIds, id, edit.favorite);
      nextVenues = !edit.favorite ? removeById(nextVenues, id) : edit.venue ? upsertById(nextVenues, edit.venue) : nextVenues;
    }
    setSavedEventIds(nextIds);
    setSavedNotices(body.savedNotices ?? emptyNotices);
    setFavoriteVenueIds(nextFavoriteIds);
    setSavedEvents(nextEvents);
    setFavoriteVenues(nextVenues);
    setLibraryUserId(userId);
    setIsLibraryLoaded(true);
  }, [isSignedIn, userId, isLoaded]);

  useEffect(() => {
    let isCancelled = false;

    async function loadLibrary() {
      try {
        await refreshLibrary();
      } catch (caughtError) {
        if (isCancelled || authRef.current.userId !== userId) {
          return;
        }
        if (libraryOwnerRef.current !== (isSignedIn ? userId : null)) {
          setSavedNotices(emptyNotices);
          setSavedEventIds(new Set()); setSavedEvents([]);
          setFavoriteVenueIds(new Set()); setFavoriteVenues([]);
        }
        setLibraryUserId(isSignedIn ? userId : null);
        setIsLibraryLoaded(true);
        setError(caughtError instanceof Error ? caughtError.message : "Could not load your saved items.");
      }
    }

    void loadLibrary();

    return () => {
      isCancelled = true;
    };
  }, [refreshLibrary, userId, isSignedIn]);

  useEffect(() => {
    setPendingSavedEventIds(new Set());
    setPendingFavoriteVenueIds(new Set());
    explicitIntent.current.clear();
    confirmedEdits.current.clear();
    confirmedFavorites.current.clear();
    savedEventRequests.current.clear();
  }, [userId, isSignedIn, isLoaded]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && !event.key.startsWith(GUEST_SAVED_EVENT_PREFIX)) return;
      if (authRef.current.isSignedIn) setGuestVersion(value => value + 1);
      else void refreshLibrary().catch(() => setError("Could not read saved events on this device."));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [refreshLibrary]);

  const setPrivateEvent = useCallback(
    (eventId: string, saved: boolean, snapshot?: unknown, background = false): Promise<SetSavedEventResult> => {
      const owner = authRef.current;
      if (!owner.isSignedIn || !owner.userId) {
        try {
          const event = writeGuestSavedEvent(window.localStorage, eventId, saved, snapshot);
          setSavedEventIds(current => toggleSetValue(current, eventId, saved));
          setSavedEvents(current => !saved ? removeById(current, eventId) : event ? upsertById(current, event) : current);
          setLibraryUserId(null);
          setIsLibraryLoaded(true);
          setError(null);
          return Promise.resolve({ authenticationRequired: false, error: null, event, eventId, saved, success: true });
        } catch {
          const message = "Could not save on this device. Check browser storage and try again.";
          setError(message);
          return Promise.resolve(failedSavedEventResult(eventId, message));
        }
      }
      const requestKey = `${owner.userId}:${eventId}`;
      if (!background) explicitIntent.current.set(requestKey, saved);
      const previous = savedEventRequests.current.get(requestKey);
      if (previous?.saved === saved) return previous.promise;

      const promise = (async () => {
        if (previous) await previous.promise;
        if (authRef.current !== owner) {
          return failedSavedEventResult(eventId, "Authentication required.", true);
        }
        if (!background) {
          setError(null);
          setPendingSavedEventIds((current) => toggleSetValue(current, eventId, true));
        }
        const result = await requestSavedEventState(eventId, saved);
        if (authRef.current !== owner) {
          return failedSavedEventResult(eventId, "Authentication required.", true);
        }
        if (result.success) {
          const event = eventFromPayload(result.event);
          const currentId = event?._id ?? eventId;
          confirmedEdits.current.set(currentId, { owner: owner.userId!, event, saved, clock: ++editClock.current });
          if (!saved) {
            try { removeGuestSavedEventForOwner(window.localStorage, eventId, owner.userId!); } catch {}
          }
          setSavedEventIds((current) => toggleSetValue(current, currentId, saved));
          setSavedEvents((current) => !saved
            ? removeById(current, eventId)
            : event ? upsertById(current, event) : current);
        } else if (!background) {
          setError(result.error);
        }
        if (!background) setPendingSavedEventIds((current) => toggleSetValue(current, eventId, false));
        return result;
      })();
      savedEventRequests.current.set(requestKey, { promise, saved });
      void promise.then(() => {
        if (savedEventRequests.current.get(requestKey)?.promise === promise) {
          savedEventRequests.current.delete(requestKey);
        }
      });
      return promise;
    },
    [],
  );

  const setSavedEvent = useCallback(
    (id: string, saved: boolean, snapshot?: unknown): Promise<SetSavedEventResult> => {
      const event = eventFromPayload(snapshot);
      const date = event?._id === id ? event.date : undefined;
      return plans.route(id, saved, date) ?? setPrivateEvent(id, saved, snapshot);
    }, [plans, setPrivateEvent],
  );

  const saveEvents = useCallback(
    (eventIds: readonly string[], events: readonly { _id: string }[] = []) => {
      const owner = authRef.current;
      const byId = new Map(events.map(event => [event._id, event]));
      return saveEventSelection(eventIds, (id, saved) => authRef.current === owner
        ? setSavedEvent(id, saved, byId.get(id))
        : Promise.resolve(failedSavedEventResult(id, "Authentication required.", true)));
    },
    [setSavedEvent],
  );

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId || !isLibraryLoaded || libraryUserId !== userId) return;
    if (syncingOwners.current.has(userId)) { syncAgain.current.add(userId); return; }
    const owner = userId;
    syncingOwners.current.add(owner);
    const currentOwner = () => authRef.current.isSignedIn && authRef.current.userId === owner;
    void Promise.resolve().then(() => syncGuestSavedEvents(window.localStorage, owner, id => setPrivateEvent(id, true, undefined, true), currentOwner,
      id => explicitIntent.current.get(`${owner}:${id}`) !== false,
    )).then(result => {
      if (currentOwner() && result.savedEventIds.length === MAX_GUEST_SAVED_EVENTS) syncAgain.current.add(owner);
    }).catch(() => {
      // Automatic imports keep unconfirmed records locally. Explicit edits still report failures.
    }).finally(() => {
      syncingOwners.current.delete(owner);
      if (!currentOwner()) return;
      if (syncAgain.current.delete(owner)) setGuestVersion(value => value + 1);
    });
  }, [guestVersion, isLibraryLoaded, isLoaded, isSignedIn, libraryUserId, setPrivateEvent, userId]);

  useEffect(() => {
    if (!isSignedIn) return;
    const retry = () => setGuestVersion(value => value + 1);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [isSignedIn]);

  const toggleSavedEvent = useCallback(
    async (eventId: string, options: ToggleSavedEventOptions = {}) => {
      const wasSaved = options.expectedSaved ?? savedEventIds.has(eventId);
      const result = await setSavedEvent(eventId, !wasSaved, options.event);
      if (result.success && result.saved !== wasSaved) {
        const info = options.event as { keys?: string[]; venueId?: string; date?: string; outingDate?: string; time?: string; timeStatus?: string } | undefined;
        const keys = Array.isArray(info?.keys) ? info.keys : info?.venueId ? ["v:"+info.venueId] : [];
        if (result.saved) record({ id:"save:"+eventId, action:"save", keys, date:info?.outingDate ?? (info?.date ? eventOutingDate({ ...info, date:info.date }) : undefined) });
        else record({ id:"save:"+eventId, action:"undo", keys:[] }, { id:"swipe:"+eventId, action:"undo", keys:[] });
      }
      return result.success ? result.saved : wasSaved;
    },
    [savedEventIds, setSavedEvent, record],
  );

  const toggleFavoriteVenue = useCallback(
    async (venueId: string, options: ToggleFavoriteVenueOptions = {}) => {
      const owner = authRef.current;
      setError(null);
      if (!requireAuth() || !owner.isSignedIn || !owner.userId || owner.userId !== userId) {
        return null;
      }

      const wasFavorite = options.expectedFavorite ?? favoriteVenueIds.has(venueId);
      const previousFavoriteVenue = favoriteVenues.find((venue) => venue._id === venueId) ?? null;
      const optimisticFavorite = !wasFavorite;
      setFavoriteVenueIds((current) => toggleSetValue(current, venueId, optimisticFavorite));
      if (!optimisticFavorite) {
        setFavoriteVenues((current) => removeById(current, venueId));
      }
      setPendingFavoriteVenueIds((current) => toggleSetValue(current, venueId, true));

      try {
        const response = await fetch("/api/user/favorite-venues", {
          body: JSON.stringify({ favorite: optimisticFavorite, venueId }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        });

        if (!response.ok) {
          throw new Error(await readErrorMessage(response, "Could not update this venue."));
        }

        const body = (await response.json()) as ToggleFavoriteVenuePayload;
        if (authRef.current !== owner) return null;
        const favorite = typeof body.favorite === "boolean" ? body.favorite : optimisticFavorite;
        const venue = venueFromPayload(body.venue);
        confirmedFavorites.current.set(venueId, { favorite, venue, clock: ++editClock.current });
        setFavoriteVenueIds((current) => toggleSetValue(current, venueId, favorite));
        setFavoriteVenues((current) => {
          if (!favorite) {
            return removeById(current, venueId);
          }
          return venue ? upsertById(current, venue) : current;
        });
        record({id:"favorite:"+venueId,action:favorite?"favorite":"undo",keys:favorite?["v:"+venueId]:[]});
        return favorite;
      } catch (caughtError) {
        if (authRef.current !== owner) return null;
        setFavoriteVenueIds((current) => toggleSetValue(current, venueId, wasFavorite));
        setFavoriteVenues((current) => {
          if (!wasFavorite) {
            return removeById(current, venueId);
          }
          return previousFavoriteVenue ? upsertById(current, previousFavoriteVenue) : current;
        });
        setError(caughtError instanceof Error ? caughtError.message : "Could not update this venue.");
        return wasFavorite;
      } finally {
        if (authRef.current === owner) {
          setPendingFavoriteVenueIds((current) => toggleSetValue(current, venueId, false));
        }
      }
    },
    [favoriteVenueIds, favoriteVenues, requireAuth, userId, record],
  );

  const [outingDate, setOutingDate] = useState(() => getPublicTodayKey());
  useEffect(() => {
    const refresh = () => setOutingDate(getPublicTodayKey());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  // Keep private rows untouched. For an active date all screens read the
  // same collective membership, including other participants' new bookmarks.
  const visibleLibrary = useMemo(() => {
    const dates = new Set(live.days.map(day => day.date));
    const personal = savedEvents.filter(e => !e.date || !dates.has(e.date));
    const ids = new Set(savedEventIds);
    for (const event of savedEvents) if (event.date && dates.has(event.date)) ids.delete(event._id);
    let count = personal.filter(event => isUpcomingSavedEvent(event, ids, outingDate)).length;
    for (const day of live.days) {
      for (const id of day.plan?.ids ?? []) ids.add(id);
      if (day.date >= outingDate) count += day.plan?.ids.length ?? 0;
    }
    return { ids, personal, count };
  }, [live.days, savedEvents, savedEventIds, outingDate]);

  const reloadLibrary = useCallback(async () => {
    const owner = authRef.current.userId;
    try { await refreshLibrary(); }
    catch {
      if (authRef.current.userId !== owner) return;
      if (libraryOwnerRef.current !== owner) {
        setSavedNotices(emptyNotices);
        setSavedEventIds(new Set()); setSavedEvents([]); setFavoriteVenueIds(new Set()); setFavoriteVenues([]);
      }
      setLibraryUserId(owner); setIsLibraryLoaded(true);
      setError("Could not load saved items. Please try again.");
    }
  }, [refreshLibrary]);
  const refreshIfStale = useCallback(async () => {
    const last = lastRead.current;
    if (!isSignedIn || !userId || libraryOwnerRef.current !== userId ||
        (last?.owner === userId && Date.now() - last.time < 60_000)) return;
    await reloadLibrary();
  }, [isSignedIn, userId, reloadLibrary]);
  const matchingOwner = libraryUserId === (isSignedIn ? userId : null);

  const identityAtRender = authRef.current;
  const privateAction = useCallback((id: string, saved: boolean, event?: unknown) =>
    authRef.current === identityAtRender ? setPrivateEvent(id, saved, event)
      : Promise.resolve(failedSavedEventResult(id, "Authentication required.", true)),
    [identityAtRender, setPrivateEvent]);

  const value = useMemo<UserLibraryContextValue>(
    () => ({
      error,
      planStorageKey, plans, live, setPrivateEvent: privateAction,
      privateSavedEventIds: matchingOwner ? savedEventIds : emptySet,
      favoriteVenueIds: matchingOwner ? favoriteVenueIds : emptySet,
      favoriteVenues: matchingOwner ? favoriteVenues : [],
      isEventPending: (eventId: string) => pendingSavedEventIds.has(eventId) || live.pending.has(eventId),
      isLibraryLoaded: isLibraryLoaded && libraryUserId === (isSignedIn ? userId : null),
      isSignedIn,
      refreshIfStale,
      isVenuePending: (venueId: string) => pendingFavoriteVenueIds.has(venueId),
      refreshLibrary: reloadLibrary,
      savedEventIds: matchingOwner ? visibleLibrary.ids : emptySet,
      savedEvents: matchingOwner ? visibleLibrary.personal : [],
      savedNotices: matchingOwner && isSignedIn ? savedNotices : emptyNotices,
      saveEvents,
      setSavedEvent,
      toggleFavoriteVenue,
      toggleSavedEvent,
      outingDate,
      upcomingSavedEventCount: matchingOwner ? visibleLibrary.count : 0,
    }),
    [
      error,
      favoriteVenueIds,
      favoriteVenues,
      isLibraryLoaded,
      isSignedIn,
      refreshIfStale,
      libraryUserId,
      pendingFavoriteVenueIds,
      pendingSavedEventIds,
      reloadLibrary,
      matchingOwner,
      visibleLibrary,
      savedNotices,
      saveEvents,
      setSavedEvent,
      toggleFavoriteVenue,
      toggleSavedEvent,
      outingDate,
      live, plans, planStorageKey, privateAction, savedEventIds,
      userId,
    ],
  );

  return <UserLibraryContext.Provider value={value}><TasteProvider value={taste}>{children}{live.notice && <PlanFeedback notice={live.notice} plans={plans} />}</TasteProvider></UserLibraryContext.Provider>;
}

function AuthenticatedUserLibraryProvider({ children }: { children: React.ReactNode }) {
  return <LibraryStateProvider identity={useRequireAuth()}>{children}</LibraryStateProvider>;
}

const guestIdentity = { isLoaded: true, isSignedIn: false, userId: null, requireAuth: () => false };

export function UserLibraryProvider({ children, authEnabled = true }: { children: React.ReactNode; authEnabled?: boolean }) {
  return authEnabled
    ? <AuthenticatedUserLibraryProvider>{children}</AuthenticatedUserLibraryProvider>
    : <LibraryStateProvider identity={guestIdentity}>{children}</LibraryStateProvider>;
}

export function useUserLibrary() {
  return useContext(UserLibraryContext);
}
