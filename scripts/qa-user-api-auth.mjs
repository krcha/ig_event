import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { preflightUserApiAccess } from "../lib/auth/user-api.ts";
import { createLibraryRouteHandlers } from "../app/api/user/library/handler.ts";
import { createSavedEventRouteHandlers } from "../app/api/user/saved-events/handler.ts";
import { createFavoriteVenueRouteHandlers } from "../app/api/user/favorite-venues/handler.ts";
import { toggleMySavedEvent } from "../convex/users.ts";
import {
  failedSavedEventResult,
  requestSavedEventState,
  saveEventSelection,
} from "../lib/user-library/saved-events-client.ts";

const signedInUserId = "user_test_123";
const eventId = "event_123";
const venueId = "venue_123";

const pureHandlerPaths = [
  "app/api/user/library/handler.ts",
  "app/api/user/saved-events/handler.ts",
  "app/api/user/favorite-venues/handler.ts",
];
const routePaths = [
  "app/api/user/library/route.ts",
  "app/api/user/saved-events/route.ts",
  "app/api/user/favorite-venues/route.ts",
];

for (const handlerPath of pureHandlerPaths) {
  const source = readFileSync(handlerPath, "utf8");
  for (const serverOnlyImport of [
    '"server-only"',
    '"@clerk/nextjs/server"',
    '"@/lib/auth/user-api-server"',
    '"@/lib/convex/server"',
  ]) {
    assert.ok(
      !source.includes(serverOnlyImport),
      `${handlerPath} must remain injectable and must not import ${serverOnlyImport}.`,
    );
  }
}

for (const routePath of routePaths) {
  const source = readFileSync(routePath, "utf8");
  assert.match(source, /create[A-Za-z]+RouteHandlers\(\{/);
  assert.ok(source.includes('"@/lib/auth/user-api-server"'));
  assert.ok(source.includes('"@/lib/convex/server"'));
}

assert.ok(
  readFileSync("lib/auth/user-api-server.ts", "utf8").startsWith('import "server-only";'),
  "The Clerk-backed user API guard must be explicitly server-only.",
);

await assert.rejects(preflightUserApiAccess({
  authConfigured: false, guestOnly: true,
  getUserId: async () => { throw new Error("Guest deployments must never read Clerk sessions."); },
}), { status: 401 });

function configuredAccess(userId = signedInUserId) {
  return () =>
    preflightUserApiAccess({
      authConfigured: true,
      getUserId: async () => userId,
    });
}

function unconfiguredAccess(onAuth = () => {}) {
  return () =>
    preflightUserApiAccess({
      authConfigured: false,
      getUserId: async () => {
        onAuth();
        return signedInUserId;
      },
    });
}

async function expectJson(response, status, body) {
  assert.equal(response.status, status);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/i);
  assert.deepEqual(await response.json(), body);
}

function postRequest(body) {
  return new Request("http://localhost/api/user/test", {
    body,
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

function postJson(body) {
  return postRequest(JSON.stringify(body));
}

const routeCases = [
  {
    label: "library GET",
    makeHandlers(requireAccess, onDataClient) {
      return createLibraryRouteHandlers({
        createDataClient: async () => {
          onDataClient();
          return { getLibrary: async () => ({}) };
        },
        requireAccess,
      });
    },
    run: (handlers) => handlers.GET(),
  },
  {
    label: "saved-events GET",
    makeHandlers(requireAccess, onDataClient) {
      return createSavedEventRouteHandlers({
        createDataClient: async () => {
          onDataClient();
          return {
            getEvent: async () => null,
            getLibrary: async () => ({}),
            toggleSavedEvent: async () => ({ saved: false }),
          };
        },
        requireAccess,
      });
    },
    run: (handlers) => handlers.GET(),
  },
  {
    label: "saved-events POST",
    makeHandlers(requireAccess, onDataClient) {
      return createSavedEventRouteHandlers({
        createDataClient: async () => {
          onDataClient();
          return {
            getEvent: async () => null,
            getLibrary: async () => ({}),
            toggleSavedEvent: async () => ({ saved: false }),
          };
        },
        requireAccess,
      });
    },
    run: (handlers) => handlers.POST(postRequest("not valid json")),
    runDependency: (handlers) =>
      handlers.POST(postJson({ eventId, saved: true })),
  },
  {
    label: "favorite-venues GET",
    makeHandlers(requireAccess, onDataClient) {
      return createFavoriteVenueRouteHandlers({
        createDataClient: async () => {
          onDataClient();
          return {
            getLibrary: async () => ({}),
            getVenues: async () => [],
            toggleFavoriteVenue: async () => ({ favorite: false }),
          };
        },
        requireAccess,
      });
    },
    run: (handlers) => handlers.GET(),
  },
  {
    label: "favorite-venues POST",
    makeHandlers(requireAccess, onDataClient) {
      return createFavoriteVenueRouteHandlers({
        createDataClient: async () => {
          onDataClient();
          return {
            getLibrary: async () => ({}),
            getVenues: async () => [],
            toggleFavoriteVenue: async () => ({ favorite: false }),
          };
        },
        requireAccess,
      });
    },
    run: (handlers) => handlers.POST(postRequest("not valid json")),
    runDependency: (handlers) =>
      handlers.POST(postJson({ favorite: true, venueId })),
  },
];

for (const routeCase of routeCases) {
  let dataClientCalls = 0;
  const signedOutHandlers = routeCase.makeHandlers(
    configuredAccess(null),
    () => dataClientCalls++,
  );
  await expectJson(await routeCase.run(signedOutHandlers), 401, {
    error: "Unauthorized",
  });
  assert.equal(
    dataClientCalls,
    0,
    `${routeCase.label} must not create an authenticated data client when signed out.`,
  );

  let authCalls = 0;
  const unconfiguredHandlers = routeCase.makeHandlers(
    unconfiguredAccess(() => authCalls++),
    () => dataClientCalls++,
  );
  await expectJson(await routeCase.run(unconfiguredHandlers), 503, {
    error: "Authentication is not configured.",
  });
  assert.equal(authCalls, 0, `${routeCase.label} must not call Clerk when auth is unconfigured.`);
  assert.equal(
    dataClientCalls,
    0,
    `${routeCase.label} must not create an authenticated data client when auth is unconfigured.`,
  );
}

{
  let dataClientCalls = 0;
  const handlers = createSavedEventRouteHandlers({
    createDataClient: async () => {
      dataClientCalls++;
      throw new Error("must not be called");
    },
    requireAccess: configuredAccess(),
  });
  await expectJson(await handlers.POST(postRequest("not valid json")), 400, {
    error: "Invalid JSON body.",
  });
  await expectJson(await handlers.POST(postRequest("null")), 400, {
    error: "A valid eventId is required.",
  });
  assert.equal(dataClientCalls, 0, "Malformed saved-event input must not call Convex.");
}

{
  let dataClientCalls = 0;
  const handlers = createFavoriteVenueRouteHandlers({
    createDataClient: async () => {
      dataClientCalls++;
      throw new Error("must not be called");
    },
    requireAccess: configuredAccess(),
  });
  await expectJson(await handlers.POST(postRequest("not valid json")), 400, {
    error: "Invalid JSON body.",
  });
  await expectJson(await handlers.POST(postRequest("{}")), 400, {
    error: "A valid venueId is required.",
  });
  assert.equal(dataClientCalls, 0, "Malformed favorite-venue input must not call Convex.");
}

const library = {
  favoriteVenueIds: [venueId],
  favoriteVenues: [{ _id: venueId, name: "Test Venue" }],
  savedEventIds: [eventId],
  savedEvents: [{ _id: eventId, title: "Test Event" }],
  userId: signedInUserId,
};

{
  const handlers = createLibraryRouteHandlers({
    createDataClient: async () => ({ getLibrary: async () => library }),
    requireAccess: configuredAccess(),
  });
  await expectJson(await handlers.GET(), 200, library);
}

{
  const handlers = createSavedEventRouteHandlers({
    createDataClient: async () => ({
      getEvent: async (id) => ({ _id: id, title: "Test Event" }),
      getLibrary: async () => library,
      toggleSavedEvent: async (id, saved) => ({ eventId: id, saved }),
    }),
    requireAccess: configuredAccess(),
  });
  await expectJson(await handlers.GET(), 200, library);
  await expectJson(
    await handlers.POST(postJson({ eventId, saved: true })),
    200,
    {
      event: { _id: eventId, title: "Test Event" },
      eventId,
      saved: true,
      userId: signedInUserId,
    },
  );
}

{
  const handlers = createFavoriteVenueRouteHandlers({
    createDataClient: async () => ({
      getLibrary: async () => library,
      getVenues: async (ids) => ids.map((id) => ({ _id: id, name: "Test Venue" })),
      toggleFavoriteVenue: async (id, favorite) => ({ favorite, venueId: id }),
    }),
    requireAccess: configuredAccess(),
  });
  await expectJson(await handlers.GET(), 200, library);
  await expectJson(
    await handlers.POST(postJson({ favorite: true, venueId })),
    200,
    {
      favorite: true,
      userId: signedInUserId,
      venue: { _id: venueId, name: "Test Venue" },
      venueId,
    },
  );
}

{
  let receivedSaved = true;
  const handlers = createSavedEventRouteHandlers({
    createDataClient: async () => ({
      getEvent: async () => {
        throw new Error("getEvent must not run when the event is unsaved");
      },
      getLibrary: async () => library,
      toggleSavedEvent: async (id, saved) => {
        receivedSaved = saved;
        return { eventId: id, saved: false };
      },
    }),
    requireAccess: configuredAccess(),
  });
  await expectJson(await handlers.POST(postJson({ eventId })), 200, {
    event: null,
    eventId,
    saved: false,
    userId: signedInUserId,
  });
  assert.equal(receivedSaved, undefined, "Omitting saved must preserve toggle semantics.");
}

{
  let receivedFavorite = true;
  const handlers = createFavoriteVenueRouteHandlers({
    createDataClient: async () => ({
      getLibrary: async () => library,
      getVenues: async () => {
        throw new Error("getVenues must not run when the venue is unfavorited");
      },
      toggleFavoriteVenue: async (id, favorite) => {
        receivedFavorite = favorite;
        return { favorite: false, venueId: id };
      },
    }),
    requireAccess: configuredAccess(),
  });
  await expectJson(await handlers.POST(postJson({ venueId })), 200, {
    favorite: false,
    userId: signedInUserId,
    venue: null,
    venueId,
  });
  assert.equal(
    receivedFavorite,
    undefined,
    "Omitting favorite must preserve toggle semantics.",
  );
}

{
  const handlers = createSavedEventRouteHandlers({
    createDataClient: async () => ({
      getEvent: async () => null,
      getLibrary: async () => library,
      toggleSavedEvent: async () => {
        throw new Error("Approved event not found. secret provider detail");
      },
    }),
    requireAccess: configuredAccess(),
  });
  await expectJson(
    await handlers.POST(postJson({ eventId, saved: true })),
    404,
    { error: "Approved event not found." },
  );
}

{
  const handlers = createFavoriteVenueRouteHandlers({
    createDataClient: async () => ({
      getLibrary: async () => library,
      getVenues: async () => [],
      toggleFavoriteVenue: async () => {
        throw new Error("Venue not found. secret provider detail");
      },
    }),
    requireAccess: configuredAccess(),
  });
  await expectJson(
    await handlers.POST(postJson({ favorite: true, venueId })),
    404,
    { error: "Venue not found." },
  );
}

for (const routeCase of routeCases) {
  const handlers = routeCase.makeHandlers(configuredAccess(), () => {
    throw new Error("provider secret must never be returned");
  });
  const runDependency = routeCase.runDependency ?? routeCase.run;
  await expectJson(await runDependency(handlers), 502, {
    error: "User data service is unavailable.",
  });
}

{
  const handlers = createLibraryRouteHandlers({
    createDataClient: async () => ({ getLibrary: async () => library }),
    requireAccess: async () => {
      throw new Error("unexpected secret must never be returned");
    },
  });
  await expectJson(await handlers.GET(), 500, {
    error: "Unexpected user API failure.",
  });
}

{
  const tables = {
    users: new Map([
      ["legacy-user-row", {
        _id: "legacy-user-row",
        clerkId: signedInUserId,
        createdAt: 1,
        updatedAt: 1,
      }],
    ]),
    savedEvents: new Map(),
    userSavedEvents: new Map([
      ["legacy-save-row", {
        _id: "legacy-save-row",
        userId: "legacy-user-row",
        eventId,
        savedAt: 1,
      }],
    ]),
  };
  const db = {
    query(table) {
      return {
        withIndex(_index, apply) {
          const filters = {};
          const builder = {
            eq(field, value) {
              filters[field] = value;
              return builder;
            },
          };
          apply(builder);
          return {
            async take(limit) {
              return [...tables[table].values()]
                .filter((row) =>
                  Object.entries(filters).every(([field, value]) => row[field] === value),
                )
                .slice(0, limit);
            },
            async unique() {
              return [...tables[table].values()].find((row) =>
                Object.entries(filters).every(([field, value]) => row[field] === value),
              ) ?? null;
            },
          };
        },
      };
    },
    async get(id) {
      return tables.users.get(id) ?? null;
    },
    async patch(id, patch) {
      const row = tables.users.get(id);
      if (row) tables.users.set(id, { ...row, ...patch });
    },
    async delete(id) {
      for (const table of Object.values(tables)) table.delete(id);
    },
    async insert() {
      throw new Error("Legacy unsave must not insert a replacement row.");
    },
  };
  const result = await toggleMySavedEvent._handler(
    {
      auth: { getUserIdentity: async () => ({ subject: signedInUserId }) },
      db,
    },
    { eventId, saved: false },
  );
  assert.deepEqual(result, { eventId, saved: false });
  assert.equal(tables.userSavedEvents.size, 0, "Legacy-only saves must be durably removed.");
}

{
  const backendSaved = new Set(["already-saved-unrelated"]);
  const requests = [];
  let failAfterCommit = true;
  const fetcher = async (url, options) => {
    assert.equal(url, "/api/user/saved-events");
    assert.equal(options.method, "POST");
    const body = JSON.parse(options.body);
    requests.push(body);
    assert.equal(body.saved, true);
    backendSaved.add(body.eventId);
    if (body.eventId === "retry-me" && failAfterCommit) {
      failAfterCommit = false;
      throw new Error("Response lost after commit");
    }
    return Response.json({ saved: true, event: { _id: body.eventId } });
  };
  const setter = (id, saved) => requestSavedEventState(id, saved, fetcher);
  const first = await saveEventSelection(["first", "retry-me", "first"], setter);
  assert.deepEqual(first.savedEventIds, ["first"]);
  assert.deepEqual(first.failedEventIds, ["retry-me"]);
  const retried = await saveEventSelection(first.failedEventIds, setter);
  assert.deepEqual(retried.savedEventIds, ["retry-me"]);
  assert.deepEqual(retried.failedEventIds, []);
  assert.equal(requests.length, 3, "Duplicate IDs must not dispatch extra requests.");
  assert.deepEqual([...backendSaved].sort(), ["already-saved-unrelated", "first", "retry-me"]);
}

{
  const wrongState = await requestSavedEventState("event", true, async () =>
    Response.json({ saved: false }));
  const missingState = await requestSavedEventState("event", true, async () =>
    Response.json({ event: { _id: "event" } }));
  const invalidBody = await requestSavedEventState("event", true, async () =>
    new Response("not JSON"));
  const signedOut = await requestSavedEventState("event", true, async () =>
    Response.json({ error: "Unauthorized" }, { status: 401 }));
  for (const result of [wrongState, missingState, invalidBody, signedOut]) {
    assert.equal(result.success, false, "Only an explicit saved:true response confirms a save.");
    assert.equal(result.saved, null);
  }
  assert.equal(signedOut.authenticationRequired, true);
  const removed = await requestSavedEventState("event", false, async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body), { eventId: "event", saved: false });
    return Response.json({ saved: false });
  });
  assert.equal(removed.success, true);
  assert.equal(removed.saved, false);
}

{
  let running = 0;
  let peak = 0;
  const result = await saveEventSelection(["one", "two", "three", "four", "five"], async (id, saved) => {
    assert.equal(saved, true);
    running++;
    peak = Math.max(peak, running);
    await new Promise(resolve => setTimeout(resolve, 1));
    running--;
    if (id === "two") throw new Error("Transport failure");
    return { authenticationRequired: false, error: null, eventId: id, saved: true, success: true };
  });
  assert.equal(peak, 3, "Selection saves must bound concurrent authenticated writes.");
  assert.deepEqual(result.failedEventIds, ["two"]);
  assert.deepEqual(result.savedEventIds, ["one", "three", "four", "five"]);

  let calls = 0;
  const expired = await saveEventSelection(["one", "two", "three", "four", "five"], async id => {
    calls++;
    return failedSavedEventResult(id, "Authentication required.", true);
  });
  assert.equal(expired.authenticationRequired, true);
  assert.deepEqual(expired.savedEventIds, []);
  assert.equal(expired.failedEventIds.length, 5, "Undispatched IDs must remain retryable after auth expires.");
  assert.ok(calls <= 3, "Stop dispatching after authentication fails.");
}

console.log(
  `User API auth QA passed (${routeCases.length} methods; auth boundaries, legacy unsave, confirmed additive saves, partial retry, and bounded batching).`,
);
