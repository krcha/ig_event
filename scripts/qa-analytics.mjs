import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import { NextRequest } from "next/server.js";
import { buildAnalyticsReport } from "../lib/analytics/aggregate.ts";
import { getAnalyticsOwnerId, isAnalyticsOwner } from "../lib/analytics/access.ts";
import { bucketKey, cleanPath, getAnalyticsRange, localDay, localMidnight } from "../lib/analytics/model.ts";
import { cleanup, readPage, record, recordTravel, report, travelReport } from "../convex/analytics.ts";
import * as travelMetrics from "../lib/analytics/travel-metrics.ts";
import * as consent from "../lib/analytics/consent.ts";
import * as localeConfig from "../i18n/config.ts";

const require = createRequire(import.meta.url);
const savedEnv = { ...process.env };
const originalNow = Date.now;
const now = Date.parse("2026-10-31T12:00:00Z");
Date.now = () => now;
process.env.ADMIN_CLERK_USER_IDS = "user_owner,user_other";
process.env.ANALYTICS_OWNER_CLERK_USER_ID = "user_owner";
process.env.CRON_SECRET = "analytics-qa-service-value";
delete process.env.VERCEL;
delete process.env.ANALYTICS_COUNTRY_HEADER;

function compile(file, mocks, extra = "") {
  const source = ts.transpileModule(readFileSync(file, "utf8") + extra, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const vmModule = { exports: {} };
  new Function("require", "exports", "module", source)((name) => mocks[name] ?? require(name), vmModule.exports, vmModule);
  return vmModule.exports;
}

function database() {
  const rows = [], days = [];
  return {
    rows, days,
    db: {
      query(table) {
        assert.ok(["analyticsEvents", "travelDailyMetrics"].includes(table));
        const source = table === "analyticsEvents" ? rows : days;
        const filters = [];
        const index = {
          eq: (key, value) => { filters.push((row) => row[key] === value); return index; },
          gte: (key, value) => { filters.push((row) => row[key] >= value); return index; },
          lte: (key, value) => { filters.push(row => row[key] <= value); return index; },
          lt: (key, value) => { filters.push((row) => row[key] < value); return index; },
        };
        const selected = () => source.filter((row) => filters.every((filter) => filter(row))).sort((a, b) => a.at - b.at);
        const query = {
          withIndex(_name, build) { build(index); return query; },
          unique: async () => selected()[0] ?? null,
          first: async () => selected()[0] ?? null,
          take: async (limit) => selected().slice(0, limit),
          paginate: async ({ cursor, numItems }) => {
            const from = Number(cursor ?? 0);
            const values = selected();
            return { page: values.slice(from, from + numItems), continueCursor: String(from + numItems), isDone: from + numItems >= values.length };
          },
        };
        return query;
      },
      async insert(table, row) {
        const source = table === "analyticsEvents" ? rows : days;
        source.push({ ...row, _id: `${table}-${source.length}`, _creationTime: now });
      },
      async patch(id, changes) { Object.assign(days.find(row => row._id === id), changes); },
      async delete(id) { for (const source of [rows, days]) { const index = source.findIndex(row => row._id === id); if (index >= 0) source.splice(index, 1); } },
    },
  };
}

const base = {
  eventId: "event-a", visitorId: "visitor-a", sessionId: "session-a", kind: "pageview", path: "/calendar", target: "",
  source: "Instagram", medium: "social", campaign: "weekend", country: "RS", device: "Mobile", browser: "Safari", os: "iOS", at: now - 60_000,
};

try {
  assert.equal(getAnalyticsOwnerId({ ADMIN_CLERK_USER_IDS: "one" }), "one");
  assert.equal(getAnalyticsOwnerId({ ADMIN_CLERK_USER_IDS: "one,two" }), null);
  assert.equal(getAnalyticsOwnerId({ ADMIN_CLERK_USER_IDS: "one", ANALYTICS_OWNER_CLERK_USER_ID: "two" }), null);
  assert.equal(isAnalyticsOwner("user_other", process.env), false);
  assert.equal(isAnalyticsOwner("user_owner", process.env), true);
  assert.equal(isAnalyticsOwner(null, process.env), false);
  assert.equal(localDay(Date.parse("2026-10-30T23:30:00Z")), "2026-10-31");
  assert.equal(localMidnight("2026-03-30") - localMidnight("2026-03-29"), 23 * 3_600_000);
  assert.equal(localMidnight("2026-10-26") - localMidnight("2026-10-25"), 25 * 3_600_000);
  assert.notEqual(bucketKey(Date.parse("2026-10-25T00:30:00Z"), "hour"), bucketKey(Date.parse("2026-10-25T01:30:00Z"), "hour"));
  assert.throws(() => getAnalyticsRange("2026-02-30", "2026-03-01", "day", now));
  assert.throws(() => getAnalyticsRange("2026-10-01", "2026-10-31", "hour", now));
  assert.throws(() => getAnalyticsRange("2026-11-01", "2026-11-02", "day", now));
  assert.equal(cleanPath("/calendar?email=private@example.com"), "/calendar");
  assert.equal(cleanPath("//outside.example/events"), null);
  assert.equal(cleanPath("/admin"), null);
  assert.equal(cleanPath("/sign-in"), null);

  const savedGlobals = new Map(["localStorage", "sessionStorage", "document", "location", "navigator", "fetch", "Element", "HTMLAnchorElement"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  try {
    const unavailableStorage = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } };
    for (const [key, value] of Object.entries({ localStorage: unavailableStorage, sessionStorage: unavailableStorage, document: { referrer: "https://instagram.com/profile?private=not-stored" }, location: { origin: "https://eventzeka.com" } })) {
      Object.defineProperty(globalThis, key, { value, configurable: true });
    }
    const tracker = compile("components/analytics/visitor-tracker.tsx", {
      "next/navigation": {}, "@/lib/analytics/model": await import("../lib/analytics/model.ts"),
      "@/i18n/config": localeConfig, "@/lib/analytics/consent": consent,
    }, "\nexport { identity as qaIdentity };\n");
    const first = tracker.qaIdentity(new URLSearchParams("utm_medium=social"));
    const second = tracker.qaIdentity(new URLSearchParams("utm_source=internal-navigation"));
    assert.equal(first.visitorId, second.visitorId, "write-blocked storage must retain the in-memory visitor");
    assert.equal(first.sessionId, second.sessionId, "write-blocked storage must retain the in-memory session");
    assert.equal(second.source, "instagram.com", "session entry attribution must survive navigation");
    Date.now = () => now + 31 * 60_000;
    const afterIdle = tracker.qaIdentity(new URLSearchParams("utm_source=newsletter"));
    assert.equal(afterIdle.visitorId, first.visitorId);
    assert.notEqual(afterIdle.sessionId, first.sessionId);
    assert.equal(afterIdle.source, "newsletter");

    Date.now = () => now;
    const sent = [];
    const listeners = new Map();
    class AnalyticsElement {
      closest(selector) { return selector === "a[href],button" ? this : null; }
      hasAttribute() { return false; }
    }
    class AnalyticsAnchor extends AnalyticsElement {
      constructor(href) { super(); this.href = href; }
    }
    Object.defineProperty(globalThis, "Element", { configurable: true, value: AnalyticsElement });
    Object.defineProperty(globalThis, "HTMLAnchorElement", { configurable: true, value: AnalyticsAnchor });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { doNotTrack: "0" } });
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      referrer: "",
      addEventListener: (name, callback) => listeners.set(name, callback),
      removeEventListener: (name) => listeners.delete(name),
    } });
    Object.defineProperty(globalThis, "fetch", { configurable: true, value: (url, options) => {
      assert.equal(url, "/api/analytics");
      sent.push(JSON.parse(options.body));
      return Promise.resolve(new Response(null, { status: 204 }));
    } });
    for (const locale of localeConfig.LOCALES) {
      const cleanupCallbacks = [];
      const prefix = locale === "sr" ? "" : `/${locale}`;
      const localizedTracker = compile("components/analytics/visitor-tracker.tsx", {
        "next/navigation": { usePathname: () => `${prefix}/discover`, useSearchParams: () => new URLSearchParams("q=private") },
        "@/lib/analytics/model": await import("../lib/analytics/model.ts"),
        "@/i18n/config": localeConfig, "@/lib/analytics/consent": consent,
        react: { useRef: (current) => ({ current }), useEffect: (callback) => { cleanupCallbacks.push(callback()); } },
      });
      localizedTracker.VisitorTracker();
      assert.equal(sent.at(-1).path, "/discover");
      assert.equal(sent.at(-1).kind, "pageview");
      const click = listeners.get("click");
      click({ target: new AnalyticsAnchor(`https://eventzeka.com${prefix}/map?secret=never-store`) });
      assert.equal(sent.at(-1).target, "/map");
      const beforePrivate = sent.length;
      click({ target: new AnalyticsAnchor(`https://eventzeka.com${prefix}/saved`) });
      click({ target: new AnalyticsAnchor(`https://eventzeka.com${prefix}/admin`) });
      assert.equal(sent.length, beforePrivate);
      click({ target: new AnalyticsAnchor("https://www.instagram.com/eventzeka/") });
      assert.equal(sent.at(-1).target, "www.instagram.com/eventzeka/");
      const beforeOptOut = sent.length;
      consent.setAnalytics(false);
      click({ target: new AnalyticsAnchor("https://eventzeka.com/map") });
      assert.equal(sent.length, beforeOptOut);
      consent.setAnalytics(true);
      cleanupCallbacks.forEach((callback) => callback?.());
      assert.equal(listeners.size, 0);
    }
    assert.equal(sent.some((event) => event.path.includes("?") || event.target.includes("secret=")), false);
  } finally {
    Date.now = () => now;
    for (const [key, descriptor] of savedGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }

  const events = [base, { ...base, eventId: "b", at: now - 86_400_000 }, { ...base, eventId: "c", kind: "click", target: "instagram.com/eventzeka/" }, { ...base, eventId: "d", visitorId: "visitor-b", sessionId: "session-b", country: "Unknown", source: "Direct" }];
  const month = buildAnalyticsReport(events, "2026-10-01", "2026-10-31", "day", now);
  assert.deepEqual(month.totals, { views: 3, clicks: 1, visitors: 2, sessions: 2, clickers: 1, conversion: 50 });
  assert.equal(month.series.length, 31);
  assert.equal(month.series.reduce((sum, point) => sum + point.views, 0), 3);
  assert.equal(month.countries.find((row) => row.name === "Unknown").views, 1);
  assert.equal(month.sources.every((row) => row.visitors <= row.views), true);
  assert.equal(buildAnalyticsReport([], "2026-10-01", "2026-10-31", "day", now).totals.conversion, 0);
  assert.equal(buildAnalyticsReport(events, "2026-10-01", "2026-10-31", "month", now).series.length, 1);
  const autumn = buildAnalyticsReport([], "2026-10-25", "2026-10-25", "hour", now);
  const spring = buildAnalyticsReport([], "2026-03-29", "2026-03-29", "hour", now);
  assert.equal(autumn.series.length, 25);
  assert.equal(spring.series.length, 23);
  const partialAutumn = getAnalyticsRange("2026-10-25", "2026-10-25", "hour", Date.parse("2026-10-24T22:30:00Z"));
  assert.equal(partialAutumn.previousTo - partialAutumn.previousFrom, 30 * 60_000 + 1);

  const store = database();
  const ctx = { db: store.db };
  await assert.rejects(record._handler(ctx, { event: base, serviceSecret: "wrong" }), /not authorized/);
  await record._handler(ctx, { event: base, serviceSecret: process.env.CRON_SECRET });
  await record._handler(ctx, { event: base, serviceSecret: process.env.CRON_SECRET });
  assert.equal(store.rows.length, 1, "retrying one event must not count it twice");
  await assert.rejects(record._handler(ctx, { event: { ...base, path: "/admin", eventId: "bad" }, serviceSecret: process.env.CRON_SECRET }), /Invalid/);
  await assert.rejects(record._handler(ctx, { event: { ...base, at: now - 120_000, eventId: "old" }, serviceSecret: process.env.CRON_SECRET }), /timestamp/);
  for (let i = 0; i < 65; i++) await record._handler(ctx, { event: { ...base, eventId: `limit-${i}` }, serviceSecret: process.env.CRON_SECRET });
  assert.equal(store.rows.length, 60, "collection must be rate limited per visitor");

  const actionCtx = (subject) => ({
    auth: { getUserIdentity: async () => subject ? { subject } : null },
    runQuery: (_ref, args) => readPage._handler(ctx, args),
  });
  await assert.rejects(report._handler(actionCtx(null), { start: "2026-10-01", end: "2026-10-31", group: "day" }), /Authentication/);
  await assert.rejects(report._handler(actionCtx("user_other"), { start: "2026-10-01", end: "2026-10-31", group: "day" }), /owner/);
  const ownerReport = await report._handler(actionCtx("user_owner"), { start: "2026-10-01", end: "2026-10-31", group: "day" });
  assert.equal(ownerReport.totals.views, 60);
  assert.equal(JSON.stringify(ownerReport).includes("visitor-a"), false);
  const historic = await report._handler(actionCtx("user_owner"), { start: "2026-10-29", end: "2026-10-29", group: "day" });
  assert.equal(historic.totals.views, 0);
  assert.equal(historic.activeVisitors, 1, "live activity remains current for historical periods");

  // Read disjoint periods with independent cursors. Force a click and the same
  // visitor's first view onto different pages on both sides of the comparison.
  const paged = database();
  const today = localDay(now);
  const args = { start: today, end: today, group: "hour" };
  const range = getAnalyticsRange(today, today, args.group, now);
  for (const start of [range.previousFrom, range.from]) {
    for (let i = 0; i < 2_005; i++) {
      paged.rows.push({ ...base, kind: i === 0 ? "click" : "pageview", at: start + i,
        visitorId: i === 0 || i === 2_004 ? "across-pages" : "other" });
    }
  }
  paged.rows.push({ ...base, at: range.previousTo + 1 });
  const reads = [];
  const pagedReport = await report._handler({
    ...actionCtx("user_owner"),
    runQuery: (_ref, options) => {
      reads.push(options);
      return readPage._handler(paged, options);
    },
  }, args);
  assert.equal(reads.length, 4);
  assert.ok(reads.every(({ from, to }) => to <= range.previousTo || from >= range.from), "skip incomparable traffic");
  assert.deepEqual(pagedReport.previous, pagedReport.totals);
  assert.deepEqual(pagedReport.totals, { views: 2_004, clicks: 1, visitors: 2, sessions: 1, clickers: 1, conversion: 50 });
  assert.equal(pagedReport.buttons[0].visitors, 1);
  assert.equal(pagedReport.series[0].visitors, 2);
  assert.equal(pagedReport.pages[0].visitors, 2);
  assert.equal(JSON.stringify(pagedReport).includes("across-pages"), false);
  await assert.rejects(report._handler({
    ...actionCtx("user_owner"),
    runQuery: async (_ref, { from, paginationOpts }) => {
      const page = Number(paginationOpts.cursor ?? 0) + 1;
      const events = Array(paginationOpts.numItems).fill({ ...base, at: from });
      return { events, cursor: String(page), done: page === 26 };
    },
  }, args), /shorter date range/, "the traffic cap is shared across concurrent windows");
  try {
    Date.now = () => range.from + 60_000;
    const midnight = database();
    midnight.rows.push({ ...base, at: range.from - 1 }, { ...base, visitorId: "after", at: range.from });
    const result = await report._handler({
      ...actionCtx("user_owner"),
      runQuery: (_ref, options) => readPage._handler(midnight, options),
    }, args);
    assert.equal(result.totals.views, 1);
    assert.equal(result.previous.views, 0);
    assert.equal(result.activeVisitors, 2);
    assert.equal(result.activity.at(-1).views, 2, "the live hour crosses midnight");
  } finally { Date.now = () => now; }

  // Exercise the streamed owner page with the real dashboard and mocked auth.
  const css = { "./analytics.module.css": {} };
  const model = await import("../lib/analytics/model.ts");
  const dashboard = compile("components/admin/analytics-dashboard.tsx", {
    ...css, "next/dynamic": () => () => null,
    "./analytics-charts": compile("components/admin/analytics-charts.tsx", css),
    "./travel-metrics": compile("components/admin/travel-metrics.tsx", css),
    "@/lib/analytics/model": model,
  });
  let userId = "user_other";
  let clients = 0;
  const calls = [];
  const page = compile("app/(dashboard)/admin/analytics/page.tsx", {
    "next/navigation": { notFound() { throw new Error("not found"); } },
    "@clerk/nextjs/server": { auth: async () => ({ userId }) },
    "@/lib/utils/env": { hasClerkEnv: () => true },
    "@/components/admin/admin-page-shell": { AdminPageShell: ({ children }) => children },
    "@/components/admin/analytics-dashboard": dashboard,
    "@/lib/analytics/access": await import("../lib/analytics/access.ts"),
    "@/lib/analytics/model": model,
    "@/convex/_generated/api": { api: { analytics: { report: "traffic", travelReport: "travel" } } },
    "@/lib/convex/server": { createAuthenticatedConvexHttpClient: async () => {
      clients++;
      return {
        action: async (ref, params) => { calls.push([ref, params]); return report._handler(actionCtx(userId), params); },
        query: async (ref, params) => { calls.push([ref, params]); return []; },
      };
    } },
  });
  await assert.rejects(page.default(), /not found/);
  assert.equal(clients, 0);
  userId = "user_owner";
  const stream = await require("react-dom/server").renderToReadableStream(await page.default());
  await stream.allReady;
  const html = await new Response(stream).text();
  assert.equal(clients, 1, "both panels share a request-scoped authenticated client");
  assert.deepEqual(calls, [
    ["travel", { start: "2026-10-01", end: today }],
    ["traffic", { start: "2026-10-01", end: today, group: "day" }],
  ]);
  assert.ok(html.includes("Traffic summary") && html.includes("Mobile performance"), "dashboard arrives in HTML");
  assert.ok(!html.includes("visitor-a") && !html.includes("session-a"));

  let apiAccess = { ok: true, userId: "user_owner" };
  let backendCalls = 0;
  const adminApi = compile("app/api/admin/analytics/route.ts", {
    "@/convex/_generated/api": { api: { analytics: { report: "analytics:report" } } },
    "@/lib/auth/admin-api": { requireAdminApiAccess: async () => apiAccess },
    "@/lib/convex/server": { createAuthenticatedConvexHttpClient: async () => ({ action: (_ref, args) => { backendCalls++; return report._handler(actionCtx(apiAccess.userId), args); } }) },
    "@/lib/analytics/access": await import("../lib/analytics/access.ts"),
    "@/lib/analytics/model": await import("../lib/analytics/model.ts"),
  });
  const reportRequest = new NextRequest("https://eventzeka.com/api/admin/analytics?start=2026-10-01&end=2026-10-31&group=day");
  const response = await adminApi.GET(reportRequest);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal((await response.json()).totals.views, 60);
  apiAccess = { ok: true, userId: "user_other" };
  assert.equal((await adminApi.GET(reportRequest)).status, 403);
  assert.equal(backendCalls, 1, "another admin must be denied before the backend call");
  apiAccess = { ok: false, response: new Response("Unauthorized", { status: 401 }) };
  assert.equal((await adminApi.GET(reportRequest)).status, 401);
  assert.equal(apiAccess.response.headers.get("cache-control"), "private, no-store");
  apiAccess = { ok: true, userId: "user_owner" };
  assert.equal((await adminApi.GET(new NextRequest("https://eventzeka.com/api/admin/analytics?start=bad&end=bad&group=day"))).status, 400);

  const collected = database();
  const serbiaIp = "203.0.113.5";
  const chinaIp = "198.51.100.7";
  const hongKongIp = "192.0.2.10";
  const geoCountries = new Map([[serbiaIp, "RS"], [chinaIp, "CN"], [hongKongIp, "HK"]]);
  let geoReads = 0;
  const geo = compile("lib/analytics/geolocation.ts", {
    "server-only": {},
    "node:fs/promises": { readFile: async () => { geoReads++; return Buffer.from("geo-fixture"); } },
    "mmdb-lib": {
      Reader: class {
        get(ip) {
          const country = geoCountries.get(ip);
          return country ? { country_code: country } : null;
        }
      },
    },
  });
  const forwarded = new Headers({ "x-forwarded-for": chinaIp + ", " + serbiaIp });
  assert.equal(geo.getTrustedVisitorIp(forwarded, false), null);
  assert.equal(geo.getTrustedVisitorIp(forwarded, true), serbiaIp);
  assert.equal(geo.getTrustedVisitorIp(new Headers({ "x-forwarded-for": serbiaIp + ", invalid" }), true), null);
  assert.equal(await geo.getVisitorCountry(forwarded, { ANALYTICS_COUNTRY_DB_PATH: "/country.mmdb" }), "Unknown");
  assert.equal(geoReads, 0, "untrusted proxy headers must not reach a lookup");
  assert.equal(await geo.getVisitorCountry(forwarded, { ANALYTICS_COUNTRY_DB_PATH: "/country.mmdb", ANALYTICS_TRUST_PROXY: "true" }), "RS");
  assert.equal(await geo.getVisitorCountry(forwarded, { ANALYTICS_COUNTRY_DB_PATH: "/country.mmdb", ANALYTICS_TRUST_PROXY: "true" }), "RS");
  assert.equal(geoReads, 1, "the immutable country database is loaded once");
  const collector = compile("app/api/analytics/route.ts", {
    "@/lib/http/primary-api": await import("../lib/http/primary-api.ts"),
    "@/convex/_generated/api": { api: { analytics: { record: "analytics:record", recordTravel: "analytics:recordTravel" } } },
    "@/lib/convex/server": {
      requireServiceSecret: () => process.env.CRON_SECRET,
      createConvexHttpClient: () => ({ mutation: (ref, args) => (ref === "analytics:recordTravel" ? recordTravel : record)._handler({ db: collected.db }, args) }),
    },
    "@/lib/analytics/model": await import("../lib/analytics/model.ts"),
    "@/lib/analytics/geolocation": geo,
    "@/lib/analytics/travel-metrics": travelMetrics,
  });
  const payload = { eventId: "d26ed1ac-31ee-4c4e-88b0-062db05e3312", visitorId: "d26ed1ac-31ee-4c4e-88b0-062db05e3313", sessionId: "d26ed1ac-31ee-4c4e-88b0-062db05e3314", kind: "pageview", path: "/calendar?token=do-not-store", source: "instagram.com" };
  const request = (body = payload, headers = {}) => new NextRequest("https://eventzeka.com/api/analytics", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://eventzeka.com", "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1", ...headers }, body: JSON.stringify(body) });
  const travelSample = { kind: "travel", stage: "places", outcome: "ready", ms: 511 };
  const originalFetch = globalThis.fetch;
  const hostedCalls = [];
  try {
    process.env.VERCEL = "1";
    globalThis.fetch = async (url, init) => {
      hostedCalls.push({ url, headers: new Headers(init.headers), body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    };
    const origin = "https://ig-event.vercel.app";
    const hostedRequest = (body, headers) => new NextRequest(origin + "/api/analytics", {
      method: "POST", body: JSON.stringify(body),
      headers: { origin, "Content-Type": "application/json", "User-Agent": request().headers.get("user-agent"),
        cookie: "private", "x-forwarded-for": "192.0.2.1", ...headers },
    });
    assert.equal((await collector.POST(hostedRequest(payload, { DNT: "1" }))).status, 204);
    assert.equal((await collector.POST(hostedRequest(travelSample, { "Sec-GPC": "1" }))).status, 204);
    assert.equal((await collector.POST(hostedRequest({ ...travelSample, latitude: 44 }))).status, 400);
    assert.equal(hostedCalls.length, 0);
    assert.equal((await collector.POST(hostedRequest({ ...payload, extra: "private" }))).status, 204);
    assert.equal((await collector.POST(hostedRequest(travelSample))).status, 204);
    assert.equal(hostedCalls.length, 2);
    assert.equal(hostedCalls[0].url, "https://eventzeka.com/api/analytics");
    assert.equal(hostedCalls[0].body.path, "/calendar");
    assert.equal(hostedCalls[0].body.extra, undefined);
    assert.equal(hostedCalls[0].headers.get("cookie"), null);
    assert.equal(hostedCalls[0].headers.get("x-forwarded-for"), null);
    assert.deepEqual(hostedCalls[1].body, travelSample);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.VERCEL;
  }
  for (const headers of [{ DNT: "1" }, { "Sec-GPC": "1" }, { "User-Agent": "Googlebot/2.1" }, { "User-Agent": "Desktop" }]) {
    assert.equal((await collector.POST(request(travelSample, headers))).status, 204);
  }
  assert.equal(collected.days.length, 0);
  for (const extra of [{ latitude: 44 }, { path: "/next/event/private" }, { sessionId: "private" }, { ms: -1 }]) {
    assert.equal((await collector.POST(request({ ...travelSample, ...extra }))).status, 400);
  }
  for (const ms of [511, 201, 501, 100_001]) assert.equal((await collector.POST(request({ ...travelSample, ms }))).status, 204);
  for (const outcome of ["error", "retry"]) await collector.POST(request({ kind: "travel", stage: "programmes", outcome }));
  assert.deepEqual(collected.days.map(row => Object.keys(row).filter(key => key !== "_id" && key !== "_creationTime").sort()),
    Array(2).fill(["buckets", "day", "errors", "retries", "stage"]));
  const reportCtx = { db: collected.db, auth: { getUserIdentity: async () => ({ subject: "user_owner" }) } };
  const travelRows = await travelReport._handler(reportCtx, { start: "2026-10-31", end: "2026-10-31" });
  assert.deepEqual(travelRows[0], { stage: "places", samples: 4, errors: 0, retries: 0, p75Ms: 750, overflow: false });
  assert.deepEqual(travelRows[1], { stage: "programmes", samples: 0, errors: 1, retries: 1, p75Ms: null, overflow: false });
  for (const stage of ["choiceReady","choiceEmpty","firstTap","firstRoute","otherRoute","morePlaces","taxiIntent","streetRoute","routeRejected"]) {
    assert(travelRows.some(row => row.stage === stage));
    assert(travelMetrics.isTravelMeasurement({...travelSample,stage}));
    assert(!travelMetrics.isTravelMeasurement({...travelSample,stage,position:[44,20]}));
  }
  const verySlow = travelMetrics.addTravelTiming([], 400_000);
  assert.equal(travelMetrics.summarizeTravelTimings([{ stage: "places", buckets: verySlow, errors: 0, retries: 0 }])[0].overflow, true);
  await assert.rejects(travelReport._handler({ ...reportCtx, auth: { getUserIdentity: async () => ({ subject: "user_other" }) } },
    { start: "2026-10-31", end: "2026-10-31" }), /owner/);
  assert.equal(collected.rows.length, 0);
  assert.equal((await collector.POST(request())).status, 204);
  assert.equal(collected.rows.length, 1);
  assert.equal(collected.rows[0].path, "/calendar");
  assert.equal(collected.rows[0].device, "Mobile");
  assert.equal(collected.rows[0].browser, "Mobile Safari");
  assert.equal(collected.rows[0].country, "Unknown");
  assert.notEqual(collected.rows[0].visitorId, payload.visitorId);
  assert.equal((await collector.POST(request(payload, { Origin: "https://attacker.example" }))).status, 403);
  assert.equal((await collector.POST(request(payload, { DNT: "1" }))).status, 204);
  assert.equal((await collector.POST(request(payload, { "Sec-GPC": "1" }))).status, 204);
  assert.equal((await collector.POST(request(payload, { "User-Agent": "Googlebot/2.1" }))).status, 204);
  assert.equal(collected.rows.length, 1, "privacy signals and bots must not be recorded");
  assert.equal((await collector.POST(request({ ...payload, path: "/admin" }))).status, 400);
  assert.equal((await collector.POST(request({ ...payload, visitorId: "bad" }))).status, 400);
  assert.equal((await collector.POST(request({ ...payload, extra: "x".repeat(5000) }))).status, 413);
  await collector.POST(request({ ...payload, eventId: "d26ed1ac-31ee-4c4e-88b0-062db05e3315" }, { "CF-IPCountry": "US" }));
  assert.equal(collected.rows.at(-1).country, "Unknown", "unconfigured client country headers are untrusted");
  process.env.ANALYTICS_COUNTRY_HEADER = "CF-IPCountry";
  await collector.POST(request({ ...payload, eventId: "d26ed1ac-31ee-4c4e-88b0-062db05e3316" }, { "CF-IPCountry": "RS" }));
  assert.equal(collected.rows.at(-1).country, "RS");
  const proxiedRequest = new NextRequest("http://0.0.0.0:3000/api/analytics", {
    method: "POST", headers: { Origin: "https://eventzeka.com", Host: "eventzeka.com", "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
    body: JSON.stringify({ ...payload, eventId: "d26ed1ac-31ee-4c4e-88b0-062db05e3317" }),
  });
  assert.equal((await collector.POST(proxiedRequest)).status, 204, "standalone container URLs must accept the same public Host");

  const countryAccess = compile("app/api/internal/country-access/route.ts", {
    "@/lib/analytics/geolocation": geo,
    "@/lib/analytics/travel-metrics": travelMetrics,
  });
  process.env.ANALYTICS_COUNTRY_DB_PATH = "/country.mmdb";
  process.env.ANALYTICS_COUNTRY_HEADER = "CF-IPCountry";
  const accessCases = [
    { peer: chinaIp, claimedIp: serbiaIp, claimedCountry: "RS", trusted: "true", status: 403, label: "deny a trusted CN peer despite claims of RS" },
    { peer: serbiaIp, claimedIp: chinaIp, claimedCountry: "CN", trusted: "true", status: 204, label: "ignore forged CN on a trusted RS peer" },
    { peer: hongKongIp, claimedIp: chinaIp, claimedCountry: "CN", trusted: "true", status: 204, label: "allow HK separately from CN" },
    { peer: "192.0.2.33", claimedIp: chinaIp, claimedCountry: "CN", trusted: "true", status: 204, label: "allow an unmapped peer" },
    { peer: "invalid", claimedIp: chinaIp, claimedCountry: "CN", trusted: "true", status: 204, label: "do not fall back to a client-supplied IP" },
    { peer: chinaIp, claimedIp: serbiaIp, claimedCountry: "CN", trusted: "false", status: 204, label: "ignore forwarded IPs when proxy trust is off" },
  ];
  for (const { peer, claimedIp, claimedCountry, trusted, status, label } of accessCases) {
    process.env.ANALYTICS_TRUST_PROXY = trusted;
    const accessResponse = await countryAccess.GET(new Request("http://web:3000/api/internal/country-access", {
      headers: { "X-Forwarded-For": claimedIp + ", " + peer, "CF-IPCountry": claimedCountry },
    }));
    assert.equal(accessResponse.status, status, label);
    assert.match(accessResponse.headers.get("cache-control") ?? "", /(?:^|,\s*)no-store(?:,|$)/, label);
  }

  let nextCleanup = false;
  store.rows.push({ ...base, _id: "expired", at: now - 401 * 86_400_000 });
  await cleanup._handler({ db: store.db, scheduler: { runAfter: async () => { nextCleanup = true; } } }, {});
  assert.equal(store.rows.some((row) => row._id === "expired"), false);
  assert.equal(store.rows.length, 60);
  assert.equal(nextCleanup, false);
  for (let i = 0; i < 501; i++) store.rows.push({ ...base, _id: `expired-${i}`, at: now - 401 * 86_400_000 });
  await cleanup._handler({ db: store.db, scheduler: { runAfter: async () => { nextCleanup = true; } } }, {});
  assert.equal(nextCleanup, true, "large cleanup batches must schedule bounded continuation");
  assert.equal(store.rows.length, 61);
} finally {
  Date.now = originalNow;
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
}
console.log("Visitor analytics QA passed for streamed owner reports, pagination, DST, distinct counts, collection, privacy, deduplication, rate limits, country access and retention.");
