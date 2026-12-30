import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { loadPublicTextFixture } from "./qa-support/public-text-fixture.mjs";

import {
  TBD_EVENT_TIME,
  UNKNOWN_EVENT_TIME_LABEL,
  getDisplayEventTime,
  getEventTimeSortMinutes,
  getDayPeriodForStartTime,
  resolveEventTimeDisplay,
} from "../lib/events/event-time.ts";
import {
  BELGRADE_TIMEZONE,
  compactCompassHoursJson,
  getVenueOperatingStatus,
  getVenueHoursWindowsForDate,
  parseVenueHoursJson,
  serializeVenueHoursJson,
  formatVenueHoursWindow,
} from "../lib/venues/venue-hours-cache.ts";
import { resolveEventTimePresentation } from "../lib/events/event-time-presentation.ts";
import { getOpeningThroughArrival } from "../lib/venues/venue-open-now.ts";
import {
  createManualVenueHoursPatch,
  fetchVenueHoursPatch,
  normalizeOsmOpeningHours,
} from "../lib/venues/venue-hours-fetcher.ts";
import {
  selectVenuesForHoursRefresh,
} from "../lib/venues/venue-hours-refresh.ts";

const WEDNESDAY = "2026-06-17";
const NOW = Date.parse("2026-06-17T12:00:00.000Z");

function createHoursJson(day) {
  return serializeVenueHoursJson({
    generatedAt: "2026-06-17T12:00:00.000Z",
    source: "manual",
    timezone: BELGRADE_TIMEZONE,
    version: 1,
    weekly: [day],
  });
}

{
  const proof = {
    checkedAt: "2026-06-17T11:00:00.000Z",
    sourceUrls: ["https://www.instagram.com/venue/"],
    status: "temporarily_closed",
    verified: true,
  };
  const regular = parseVenueHoursJson(createHoursJson({
    closed: false, day: 3, windows: [{ day: 3, start: "10:00", end: "22:00" }],
  }));
  const withProof = (operatingStatus, base = regular) => ({ ...base, raw: { operatingStatus } });
  for (const status of ["temporarily_closed", "permanently_closed"]) {
    assert.equal(getVenueOperatingStatus(withProof({ ...proof, status }), NOW), status);
  }
  assert.equal(getVenueOperatingStatus(withProof({ ...proof, checkedAt: "2026-06-17T13:00:00+02:00" }), NOW), "temporarily_closed",
    "Dated owner proof supports ISO timestamps with real timezone offsets.");
  for (const patch of [
    { verified: false }, { verified: "true" }, { checkedAt: undefined },
    { checkedAt: "2026-02-30T11:00:00Z" }, { checkedAt: "yesterday" },
    { checkedAt: "2026-06-17T13:00:00Z" }, { checkedAt: "2026-06-17T25:00:00Z" },
    { checkedAt: "2026-06-17T11:00:00+14:01" },
    { sourceUrls: [] }, { sourceUrls: undefined }, { sourceUrls: ["javascript:alert(1)"] },
    { sourceUrls: ["https://example.com/", "not-a-url"] },
    { sourceUrls: ["https://user:password@example.com/"] },
    { status: "closed" }, { reviewAfter: "2026-02-30T00:00:00Z" }, { reviewNote: 42 },
  ]) {
    assert.equal(getVenueOperatingStatus(withProof({ ...proof, ...patch }), NOW), null,
      `Missing, malformed, conflicting or future evidence must not establish closure: ${JSON.stringify(patch)}`);
  }
  for (const operatingStatus of [undefined, null, [], "permanently_closed", { status: "temporarily_closed" }]) {
    assert.equal(getVenueOperatingStatus(withProof(operatingStatus), NOW), null);
  }
  for (const now of [NaN, new Date("invalid")]) {
    assert.equal(getVenueOperatingStatus(withProof(proof), now), null);
  }
  const reviewAfter = "2026-06-17T12:00:00.000Z";
  const stale = withProof({ ...proof, reviewAfter });
  assert.equal(getVenueOperatingStatus(stale, NOW - 1), "temporarily_closed");
  assert.equal(getVenueOperatingStatus(stale, new Date(NOW)), "needs_review",
    "An elapsed temporary closure needs review and must not silently turn into confirmed open hours.");
  assert.equal(getVenueOperatingStatus(withProof({ ...proof, status: "permanently_closed" }), NOW + 366 * 86400000), "permanently_closed",
    "A permanent closure without a review date remains in effect until updated evidence clears it.");
  const noSchedule = withProof(proof, { ...regular, source: "none", weekly: [] });
  assert.equal(getVenueOperatingStatus(noSchedule, NOW), "temporarily_closed",
    "A verified closure does not require fabricated opening hours or a provider schedule.");

  let locale = "en";
  const publicTextComponents = loadPublicTextFixture({ react: React, jsx: jsxRuntime.jsx, getLocale: () => locale });
  const componentModule = { exports: {} };
  const compiled = ts.transpileModule(readFileSync("components/venues/venue-weekly-hours.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(compiled, {
    exports: componentModule.exports,
    require: (name) => {
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name === "@/components/i18n/public-text") return publicTextComponents;
      if (name === "@/lib/utils") return { cn: (...values) => values.filter(Boolean).join(" ") };
      if (name === "@/lib/venues/venue-hours-cache") return {
        BELGRADE_TIMEZONE, parseVenueHoursJson, formatVenueHoursWindow,
        getVenueOperatingStatus: (hours) => getVenueOperatingStatus(hours, NOW),
      };
      throw new Error(`Unexpected weekly-hours component import: ${name}`);
    },
  });
  const render = (hours) => renderToStaticMarkup(componentModule.exports.VenueWeeklyHours({
    hoursJson: serializeVenueHoursJson(hours), hoursSource: hours.source,
  }));
  const closedMarkup = render(withProof(proof));
  const eventOnly = parseVenueHoursJson(createManualVenueHoursPatch("event-only", NOW).hoursJson);
  assert.match(render(eventOnly), /Open during scheduled events/);
  assert.doesNotMatch(render(eventOnly), /<dl/);
  const seasonal = createManualVenueHoursPatch("May-Sep Mo-Su 18:00-02:00 | Oct-Apr Mo-Su 16:00-23:00", NOW);
  const markup = render(parseVenueHoursJson(seasonal.hoursJson));
  assert.match(markup, /Seasonal hours/);
  assert.match(markup, /18:00–02:00/);
  assert.match(markup, /16:00–23:00/);
  assert.equal(getVenueHoursWindowsForDate(seasonal, WEDNESDAY).windows[0].start, "18:00");
  assert.equal(getVenueHoursWindowsForDate(seasonal, "2026-12-14").windows[0].start, "16:00");
  const overnight = { ...seasonal, hoursJson: compactCompassHoursJson(seasonal.hoursJson) };
  const midnight = Date.parse("2026-10-01T00:00:00+02:00");
  assert.equal(getOpeningThroughArrival(overnight, midnight, midnight + 60_000).closingAt, midnight + 120 * 60_000);
  assert.equal(getOpeningThroughArrival(overnight, midnight, midnight + 120 * 60_000), undefined);
  assert.equal(getOpeningThroughArrival({ ...overnight, hoursSource: "google" }, midnight, midnight + 60_000), undefined);
  assert.throws(() => createManualVenueHoursPatch("Oct-Apr 18:00-02:00 | Feb-Sep 10:00-22:00", NOW));
  assert.match(closedMarkup, /Temporarily closed/);
  assert.match(closedMarkup, /Regular weekly schedule/);
  assert.match(closedMarkup, /10:00–22:00/);
  assert.match(closedMarkup, /href="https:\/\/www\.instagram\.com\/venue\/"/);
  assert.match(closedMarkup, /Status source/);
  const permanentMarkup = render(withProof({ ...proof, status: "permanently_closed" }));
  assert.match(permanentMarkup, /Permanently closed/);
  assert.match(render(stale), /Hours need confirmation/);
  assert.doesNotMatch(render(stale), /Temporarily closed/);
  const noScheduleMarkup = render(noSchedule);
  assert.match(noScheduleMarkup, /Temporarily closed/);
  assert.doesNotMatch(noScheduleMarkup, /Regular weekly schedule|Not available|<dl/,
    "Closure-only records must not display seven invented closed/unknown weekdays.");
  assert.doesNotMatch(render(withProof({ ...proof, verified: false })), /Temporarily closed|Status source/,
    "Disputed Google closures must not be presented as verified closures.");
  const localizedSchedule = {
    ...regular,
    weekly: [...regular.weekly, { closed: true, day: 1, windows: [] }],
    raw: { operatingStatus: proof, sourceUrls: ["https://www.instagram.com/venue/hours/"] },
  };
  for (const [language, heading, status, source, schedule, unknown, closed, hoursSource] of [
    ["sr", "Radno vreme", "Privremeno zatvoreno", "Izvor statusa", "Redovno nedeljno radno vreme", "Nije dostupno", "Zatvoreno", "Izvor radnog vremena"],
    ["en", "Hours", "Temporarily closed", "Status source", "Regular weekly schedule", "Not available", "Closed", "Hours source"],
    ["ru", "Часы работы", "Временно закрыто", "Источник статуса", "Обычное расписание на неделю", "Недоступно", "Закрыто", "Источник часов работы"],
  ]) {
    locale = language;
    const markup = render(localizedSchedule);
    assert.ok(markup.includes(`>${heading}</h3>`), `${language}: hours heading is localized.`);
    for (const label of [status, source, schedule, unknown, closed, hoursSource]) assert.ok(markup.includes(label), `${language}: ${label}`);
    assert.match(markup, /10:00–22:00/u, `${language}: source opening hours remain unchanged.`);
    assert.match(markup, /href="https:\/\/www\.instagram\.com\/venue\/"/u, `${language}: source URL remains unchanged.`);
    assert.equal((markup.match(/<dt /gu) ?? []).length, 7, `${language}: the same seven weekdays remain visible.`);
    assert.doesNotMatch(render(noSchedule), /<dl/u, `${language}: closure-only evidence must not invent a schedule.`);
  }
}

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
    status: 200,
  });
}

function createOverpassFetch(elements) {
  let calls = 0;
  const requests = [];
  const overpassFetch = async (url, init) => {
    calls += 1;
    requests.push({ init, url });
    return jsonResponse({ elements });
  };
  return {
    get calls() {
      return calls;
    },
    overpassFetch,
    requests,
  };
}

function createNominatimFetch(places) {
  let calls = 0;
  const requests = [];
  const nominatimFetch = async (url, init) => {
    calls += 1;
    requests.push({ init, url });
    return jsonResponse(places);
  };
  return {
    get calls() {
      return calls;
    },
    nominatimFetch,
    requests,
  };
}

function createGoogleFetch(payload, options = {}) {
  let calls = 0;
  const requests = [];
  const googleFetch = async (url, init) => {
    calls += 1;
    requests.push({ init, url });
    if (options.status && options.status !== 200) {
      return new Response(options.body ?? "Google provider error", {
        status: options.status,
      });
    }
    return jsonResponse(payload);
  };
  return {
    get calls() {
      return calls;
    },
    googleFetch,
    requests,
  };
}

assert.equal(getDayPeriodForStartTime("07:59"), "night", "07:59 should be night.");
assert.equal(getDayPeriodForStartTime("08:00"), "day", "08:00 should be day.");
assert.equal(getDayPeriodForStartTime("17:59"), "day", "17:59 should be day.");
assert.equal(getDayPeriodForStartTime("18:00"), "night", "18:00 should be night.");

assert.deepEqual(
  resolveEventTimeDisplay({
    date: WEDNESDAY,
    time: "21:00-02:00",
    venueHours: {
      hoursJson: createHoursJson({
        closed: false,
        day: 3,
        windows: [{ day: 3, end: "23:00", start: "12:00" }],
      }),
    },
  }),
  {
    dayPeriod: "night",
    endLabel: "02:00",
    label: "21:00–02:00",
    source: "event",
    startLabel: "21:00",
  },
  "Event time should win over venue hours and preserve after-midnight end.",
);

assert.deepEqual(
  resolveEventTimeDisplay({
    date: WEDNESDAY,
    time: "21:00",
    venueHours: {
      hoursJson: createHoursJson({
        closed: false,
        day: 3,
        windows: [{ day: 3, end: "02:00", spansNextDay: true, start: "18:00" }],
      }),
    },
  }),
  {
    dayPeriod: "night",
    label: "21:00",
    source: "event",
    startLabel: "21:00",
  },
  "Venue closing time must stay separate from a missing event end time.",
);

assert.deepEqual(
  resolveEventTimeDisplay({
    date: WEDNESDAY,
    time: "21:00",
    venueHours: {
      hoursJson: createHoursJson({
        closed: false,
        day: 3,
        windows: [
          { day: 3, end: "18:00", start: "10:00" },
          { day: 3, end: "02:00", spansNextDay: true, start: "20:00" },
        ],
      }),
    },
  }).label,
  "21:00",
  "Venue hours must not extend an event start into an unsupported range.",
);

assert.deepEqual(
  resolveEventTimeDisplay({
    date: WEDNESDAY,
    time: TBD_EVENT_TIME,
    venueHours: {
      hoursJson: createHoursJson({
        closed: false,
        day: 3,
        windows: [{ day: 3, end: "02:00", spansNextDay: true, start: "18:00" }],
      }),
    },
  }),
  {
    dayPeriod: "unknown",
    label: UNKNOWN_EVENT_TIME_LABEL,
    source: "unknown",
  },
  "Explicit TBD event time should not be replaced by venue hours.",
);

assert.deepEqual(
  resolveEventTimeDisplay({
    date: WEDNESDAY,
    venueHours: {
      hoursJson: createHoursJson({
        closed: false,
        day: 3,
        windows: [{ day: 3, end: "02:00", spansNextDay: true, start: "18:00" }],
      }),
    },
  }),
  {
    dayPeriod: "unknown",
    label: UNKNOWN_EVENT_TIME_LABEL,
    source: "unknown",
  },
  "Missing event time must remain unknown instead of using venue hours.",
);

assert.equal(
  resolveEventTimeDisplay({
    date: WEDNESDAY,
    venueHours: {
      hoursJson: createHoursJson({ closed: true, day: 3, windows: [] }),
    },
  }).label,
  UNKNOWN_EVENT_TIME_LABEL,
  "Closed venue hours must remain separate from event-time display.",
);

assert.equal(
  resolveEventTimeDisplay({ date: WEDNESDAY }).label,
  UNKNOWN_EVENT_TIME_LABEL,
  "Missing event time and missing venue hours should render the unknown fallback.",
);

{
  const venueHours = {
    hoursJson: createHoursJson({
      closed: false,
      day: 3,
      windows: [
        { day: 3, end: "02:00", spansNextDay: true, start: "20:00" },
        { day: 3, end: "18:00", start: "10:00" },
      ],
    }),
  };
  for (const time of [undefined, "", "TBD", "TBA"]) {
    assert.deepEqual(
      resolveEventTimePresentation({ date: WEDNESDAY, time, venueHours }),
      { heading: "Time", kind: "unknown", label: UNKNOWN_EVENT_TIME_LABEL, venueHoursLabel: "10:00–18:00, 20:00–02:00" },
      "Missing event time should display every venue window with an explicit venue label.",
    );
  }
  for (const time of ["do 03:00", "until 3:00", "–03:00", "до 3ч", "do 3h"]) {
    const display = resolveEventTimeDisplay({ date: WEDNESDAY, time, timeStatus: "unknown" });
    assert.deepEqual(display, { dayPeriod: "unknown", endLabel: "03:00", label: "–03:00", source: "event" });
    assert.equal(getDisplayEventTime(time), display.label);
    assert.equal(getEventTimeSortMinutes(display.label), null, "A finish alone cannot determine a start or an outing.");
    assert.deepEqual(resolveEventTimePresentation({ date: WEDNESDAY, time: display.label, timeStatus: "unknown", venueHours }),
      { endLabel: "03:00", heading: "Time", kind: "event", label: "–03:00" });
  }
  for (const time of ["21:00", "21:00-02:00"]) {
    assert.equal(resolveEventTimePresentation({ date: WEDNESDAY, time, timeStatus: "unknown", venueHours }).kind, "unknown",
      "Unverified starts and ranges cannot provide a confirmed start or an end-only label.");
  }
  assert.deepEqual(
    resolveEventTimePresentation({ date: WEDNESDAY, time: "21:00", venueHours }),
    { endLabel: "02:00", heading: "Time", inferredEnd: true, kind: "event", label: "21:00–02:00" },
    "A start-only event should display the closing of its matching venue opening.",
  );
  assert.deepEqual(
    resolveEventTimePresentation({ date: WEDNESDAY, time: "21:00-23:30", venueHours }),
    { heading: "Time", kind: "event", label: "21:00–23:30" },
  );
  assert.deepEqual(
    resolveEventTimePresentation({ date: WEDNESDAY, time: "17:00", venueHours }),
    { endLabel: "18:00", heading: "Time", inferredEnd: true, kind: "event", label: "17:00–18:00" },
    "Closing inference must end at the first split-session close.",
  );
  for (const time of ["18:00", "19:00", "02:00", "03:00"]) {
    assert.deepEqual(
      resolveEventTimePresentation({ date: WEDNESDAY, time, venueHours }),
      { heading: "Time", kind: "event", label: time },
      "A start outside a confirmed opening must not borrow a different session's end.",
    );
  }
  assert.deepEqual(
    resolveEventTimePresentation({ date: WEDNESDAY, time: "21:00" }),
    { heading: "Time", kind: "event", label: "21:00" },
    "An unknown venue closing must leave the announced start intact.",
  );
  assert.deepEqual(
    resolveEventTimeDisplay({ date: WEDNESDAY, time: "21:00", venueHours }),
    { dayPeriod: "night", label: "21:00", source: "event", startLabel: "21:00" },
    "Borrowed presentation closing must never become canonical event-time evidence.",
  );
  for (const date of ["2026-06-18", "2026-02-30", "not-a-date"]) {
    assert.deepEqual(
      resolveEventTimePresentation({ date, venueHours }),
      { heading: "Time", kind: "unknown", label: UNKNOWN_EVENT_TIME_LABEL },
      "Missing weekday hours or invalid dates must not borrow another day's hours.",
    );
  }
  assert.equal(
    resolveEventTimeDisplay({ date: WEDNESDAY, venueHours }).dayPeriod,
    "unknown",
    "Display fallback must leave event-time classification unknown.",
  );
}

{
  const day = (weekday, windows, closed = false) => ({ day: weekday, closed,
    windows: windows.map(([start, end, spansNextDay]) => ({ day: weekday, start, end, ...(spansNextDay ? { spansNextDay: true } : {}) })) });
  const hours = (weekly) => ({ hoursSource: "google", hoursTimezone: BELGRADE_TIMEZONE,
    hoursJson: serializeVenueHoursJson({ version: 1, source: "google", timezone: BELGRADE_TIMEZONE,
      generatedAt: "2026-11-06T12:00:00.000Z", weekly }) });
  const karmakoma = hours([
    day(0, [["00:00", "06:00"]]),
    day(5, [["23:00", "00:00", true]]),
    day(6, [["00:00", "06:00"], ["23:00", "00:00", true]]),
  ]);
  const originalHours = karmakoma.hoursJson;
  for (const date of ["2026-11-06", "2026-11-07"]) {
    for (const time of [undefined, "", "TBD", "TBA"]) {
      assert.deepEqual(resolveEventTimePresentation({ date, time, venueHours: karmakoma }),
        { heading: "Time", kind: "unknown", label: UNKNOWN_EVENT_TIME_LABEL, venueHoursLabel: "23:00–06:00" },
        "A continuous Karmakoma night must display once across midnight on both Friday and Saturday.");
    }
    assert.deepEqual(resolveEventTimeDisplay({ date, time: "TBD", venueHours: karmakoma }),
      { dayPeriod: "unknown", label: UNKNOWN_EVENT_TIME_LABEL, source: "unknown" },
      "Continuous venue-hours presentation must not manufacture canonical event-time evidence.");
    assert.equal(getEventTimeSortMinutes("TBD"), null, "Unknown canonical times retain their unknown sorting key.");
  }
  assert.equal(karmakoma.hoursJson, originalHours, "Display joining must never rewrite the stored civil-day hours.");
  assert.deepEqual(resolveEventTimePresentation({ date: "2026-11-08", time: "TBD", venueHours: karmakoma }),
    { heading: "Time", kind: "unknown", label: UNKNOWN_EVENT_TIME_LABEL, venueHoursLabel: "00:00–06:00" },
    "A standalone early-hours window must remain visible when there is no later opening.");
  for (const previous of [[], [day(5, [], true)], [day(5, [["23:00", "23:59"]])]]) {
    const unprovenCarryover = hours([...previous,
      day(6, [["00:00", "06:00"], ["23:00", "00:00", true]]), day(0, [["00:00", "06:00"]])]);
    assert.equal(resolveEventTimePresentation({ date: "2026-11-07", venueHours: unprovenCarryover }).venueHoursLabel,
      "00:00–06:00, 23:00–06:00",
      "Missing, closed or non-touching previous-day evidence must not erase an independent early opening.");
  }
  const midnightGap = hours([day(5, [["23:00", "00:00", true]]),
    day(6, [["00:30", "06:00"], ["23:00", "00:00", true]]), day(0, [["00:00", "06:00"]])]);
  assert.equal(resolveEventTimePresentation({ date: "2026-11-06", venueHours: midnightGap }).venueHoursLabel, "23:00–00:00",
    "A real closing gap at midnight must not be bridged.");
  assert.equal(resolveEventTimePresentation({ date: "2026-11-07", venueHours: midnightGap }).venueHoursLabel, "00:30–06:00, 23:00–06:00");
  const daytimeCarryover = hours([day(5, [["23:00", "00:00", true]]),
    day(6, [["00:00", "12:00"], ["23:00", "00:00", true]]), day(0, [["00:00", "06:00"]])]);
  assert.equal(resolveEventTimePresentation({ date: "2026-11-07", venueHours: daytimeCarryover }).venueHoursLabel,
    "00:00–12:00, 23:00–06:00", "Unusual daytime carryovers must not be hidden by the nightlife display rule.");
  const alwaysOpen = hours(Array.from({ length: 7 }, (_, weekday) => day(weekday, [["00:00", "00:00", true]])));
  assert.equal(resolveEventTimePresentation({ date: "2026-11-07", venueHours: alwaysOpen }).venueHoursLabel, "Open 24 hours");
  const adjacentDaytime = hours([day(6, [["10:00", "12:00"], ["12:00", "18:00"]])]);
  assert.equal(resolveEventTimePresentation({ date: "2026-11-07", venueHours: adjacentDaytime }).venueHoursLabel,
    "10:00–12:00, 12:00–18:00", "Already complete daytime ranges retain their original boundaries even when touching.");
  for (const time of ["18:30", "20:30"]) {
    assert.deepEqual(resolveEventTimePresentation({ date: "2026-11-06", time, venueHours: karmakoma }),
      { heading: "Time", kind: "event", label: time }, "Separate announced screening starts retain their own presentation.");
    assert.equal(resolveEventTimeDisplay({ date: "2026-11-06", time, venueHours: karmakoma }).startLabel, time);
  }
  assert.deepEqual(resolveEventTimePresentation({ date: "2026-11-07", time: "23:00-06:00", venueHours: karmakoma }),
    { heading: "Time", kind: "event", label: "23:00–06:00" }, "An explicit event range must remain authoritative.");
}

for (const closed of [false, true]) {
  const venueHours = { hoursJson: createHoursJson({ closed, day: 3, windows: [] }) };
  assert.deepEqual(
    getVenueHoursWindowsForDate(venueHours, WEDNESDAY),
    { status: closed ? "closed" : "unknown" },
    "Only explicitly closed weekdays should be labeled closed.",
  );
  assert.equal(
    resolveEventTimePresentation({ date: WEDNESDAY, venueHours }).kind,
    "unknown",
    "Closed and empty schedules must not fabricate event hours.",
  );
}

assert.deepEqual(
  getVenueHoursWindowsForDate({ hoursJson: "invalid JSON" }, WEDNESDAY),
  { status: "unknown" },
);

const osmHours = normalizeOsmOpeningHours("Mo-Su 20:00-02:00", {
  generatedAt: "2026-06-17T12:00:00.000Z",
  referenceDate: new Date("2026-06-14T12:00:00"),
});
assert.equal(osmHours.weekly[3].windows[0].start, "20:00");
assert.equal(osmHours.weekly[3].windows[0].end, "02:00");
assert.equal(osmHours.weekly[3].windows[0].spansNextDay, true);
assert.equal(osmHours.weekly.every(day => day.windows.length === 1), true, "Ordinary overnight windows stay on their opening weekday.");

{
  const normalize = (value, date = "2026-06-14") => normalizeOsmOpeningHours(value, {
    generatedAt: new Date(NOW).toISOString(),
    referenceDate: new Date(date + "T12:00:00"),
  }).weekly;
  const allDay = day => ({ day, closed: false, windows: [{ day, start: "00:00", end: "00:00", spansNextDay: true }] });
  const closed = day => ({ day, closed: true, windows: [] });
  for (const value of ["24/7", "Mo-Su 00:00-24:00"]) {
    for (const date of ["2026-06-14", "2026-03-29", "2026-10-25"]) {
      assert.deepEqual(normalize(value, date), Array.from({ length: 7 }, (_, day) => allDay(day)));
    }
  }
  const midweekBreak = normalize("24/7; We off");
  assert.deepEqual(midweekBreak, Array.from({ length: 7 }, (_, day) => day === 3 ? closed(day) : allDay(day)),
    "An explicit closure beginning at midnight must have no carryover or invented opening.");
  const weekend = normalize("Fr 20:00-24:00; Sa 00:00-24:00; Su 00:00-02:00");
  assert.deepEqual(weekend[5].windows, [{ day: 5, start: "20:00", end: "00:00", spansNextDay: true }]);
  assert.deepEqual(weekend[6], allDay(6));
  assert.deepEqual(weekend[0].windows, [{ day: 0, start: "00:00", end: "02:00" }]);
  assert.deepEqual(weekend[1], closed(1));
  const linked = normalize("Mo 08:00-24:00; Tu 00:00-20:00");
  assert.deepEqual(linked[1].windows, [{ day: 1, start: "08:00", end: "00:00", spansNextDay: true }]);
  assert.deepEqual(linked[2].windows, [{ day: 2, start: "00:00", end: "20:00" }]);
  assert.deepEqual(normalize("Mo-Th 10:00-20:00; Fr-Su unknown")[5], { day: 5, closed: false, windows: [] });
  const patch = createManualVenueHoursPatch("24/7", NOW);
  assert.equal(patch.hoursSource, "manual");
  assert.equal(patch.hoursFetchedAt, NOW);
  assert.deepEqual(parseVenueHoursJson(patch.hoursJson).weekly[3], allDay(3));
}

{
  const nominatim = createNominatimFetch([
    {
      display_name: "Академија 28, Немањина, Београд, Србија",
      extratags: {
        opening_hours: "Mo-Fr 08:00-24:00; Sa 09:00-24:00; Su 10:00-24:00",
      },
      name: "Академија 28",
      osm_id: 6060747670,
      osm_type: "node",
    },
  ]);
  const overpass = createOverpassFetch([]);
  const patch = await fetchVenueHoursPatch(
    { instagramHandle: "akademija28", name: "Akademija 28" },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFallback: true,
      overpassFetch: overpass.overpassFetch,
    },
  );
  assert.equal(patch?.hoursSource, "osm", "Nominatim opening_hours should be used first.");
  assert.equal(patch?.osmElementId, "6060747670");
  assert.equal(nominatim.calls, 1, "Nominatim should be queried once.");
  assert.ok(
    new URL(nominatim.requests[0].url).searchParams.get("q")?.startsWith("Akademija 28,"),
    "Display names should outrank derived handle guesses.",
  );
  assert.equal(overpass.calls, 0, "Nominatim hit should skip Overpass.");
}

{
  const nominatim = createNominatimFetch([
    {
      display_name: "Silosi, Dunavski kej, Београд, Србија",
      extratags: {
        opening_hours: "Mo-Su 12:00-23:00",
      },
      name: "Silosi",
      osm_id: 601,
      osm_type: "node",
    },
  ]);
  const patch = await fetchVenueHoursPatch(
    {
      instagramHandle: "silosibeograd",
      name: "Silosi Beograd ••••IIII Dom kulture",
    },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFetch: createOverpassFetch([]).overpassFetch,
    },
  );
  const query = new URL(nominatim.requests[0].url).searchParams.get("q") ?? "";
  assert.equal(patch?.hoursSource, "osm", "Handle aliases should repair noisy venue names.");
  assert.ok(query.startsWith("Silosi,"), "Handle alias should be the first Nominatim term.");
}

{
  const nominatim = createNominatimFetch([
    {
      display_name: "Boutique Trojka, Београд, Србија",
      extratags: {
        opening_hours: "24/7",
      },
      name: "Boutique Trojka",
      osm_id: 602,
      osm_type: "node",
    },
  ]);
  const patch = await fetchVenueHoursPatch(
    { name: "Boutique Trojka Official" },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFetch: createOverpassFetch([]).overpassFetch,
    },
  );
  const query = new URL(nominatim.requests[0].url).searchParams.get("q") ?? "";
  assert.equal(patch?.hoursSource, "osm", "Generic name suffixes should not block OSM matches.");
  const schedule = parseVenueHoursJson(patch.hoursJson);
  assert.equal(schedule.weekly.length, 7);
  assert.ok(schedule.weekly.every(day => !day.closed && day.windows.length === 1 && formatVenueHoursWindow(day.windows[0]) === "Open 24 hours"));
  assert.ok(
    query.startsWith("Boutique Trojka,"),
    "Descriptor-stripped venue name should be queried before the noisy full name.",
  );
}

{
  const nominatim = createNominatimFetch([
    {
      display_name: "ZAPPA BAR, Београд, Србија",
      extratags: {
        opening_hours: "Mo-Su 08:00-24:00",
      },
      name: "ZAPPA BAR",
      osm_id: 604,
      osm_type: "node",
    },
  ]);
  const patch = await fetchVenueHoursPatch(
    { name: "ZAPPA BAR" },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFetch: createOverpassFetch([]).overpassFetch,
    },
  );
  const query = new URL(nominatim.requests[0].url).searchParams.get("q") ?? "";
  assert.equal(patch?.hoursSource, "osm", "Category words can be part of the real OSM name.");
  assert.ok(
    query.startsWith("ZAPPA BAR,"),
    "Full venue names with Bar/Club should be tried before category-stripped fallbacks.",
  );
}

{
  const nominatim = createNominatimFetch([
    {
      display_name: "Closed Venue, Београд, Србија",
      extratags: {
        opening_hours: "off",
      },
      name: "Closed Venue",
      osm_id: 603,
      osm_type: "node",
    },
  ]);
  const patch = await fetchVenueHoursPatch(
    { name: "Closed Venue" },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFetch: createOverpassFetch([]).overpassFetch,
    },
  );
  assert.equal(
    patch?.hoursSource,
    "none",
    "OSM schedules without usable weekly windows should not be stored as hours.",
  );
}

{
  const nominatim = createNominatimFetch([
    {
      display_name: "20/44, Карађорђева, Београд, Србија",
      extratags: {},
      name: "20/44",
      osm_id: 13111157561,
      osm_type: "node",
    },
  ]);
  const overpass = createOverpassFetch([
    {
      id: 13111157561,
      tags: { name: "20/44", opening_hours: "Mo-Su 22:00-04:00" },
      type: "node",
    },
  ]);
  const patch = await fetchVenueHoursPatch(
    { name: "20/44" },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFallback: true,
      overpassFetch: overpass.overpassFetch,
    },
  );
  assert.equal(patch?.hoursSource, "none", "Known OSM place without hours should cache none.");
  assert.equal(overpass.calls, 0, "Known no-hours OSM place should skip Overpass fallback.");
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([
    {
      id: 303,
      tags: { name: "Overpass Only", opening_hours: "Mo-Su 10:00-22:00" },
      type: "node",
    },
  ]);
  const patch = await fetchVenueHoursPatch(
    { name: "Overpass Only" },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFallback: false,
      overpassFetch: overpass.overpassFetch,
    },
  );
  assert.equal(patch?.hoursSource, "none", "Disabled Overpass fallback should cache no-match.");
  assert.equal(overpass.calls, 0, "Disabled Overpass fallback should not call Overpass.");
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([
    {
      id: 101,
      tags: { name: "Drugstore", opening_hours: "Mo-Su 18:00-02:00" },
      type: "node",
    },
  ]);
  const google = createGoogleFetch({
    regularOpeningHours: {
      periods: [
        { open: { day: 5, hour: 22, minute: 0 }, close: { day: 6, hour: 4, minute: 0 } },
      ],
    },
  });
  const patch = await fetchVenueHoursPatch(
    { googlePlaceId: "google-place-drugstore", name: "Drugstore" },
    {
      googleApiKey: "test-key",
      googleFetch: google.googleFetch,
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFallback: true,
      overpassFetch: overpass.overpassFetch,
    },
  );
  assert.equal(patch?.hoursSource, "osm", "OSM hit should be used first.");
  assert.equal(patch?.googlePlaceId, "google-place-drugstore");
  assert.equal(google.calls, 0, "OSM hits should skip Google fallback even when enabled.");
  assert.equal(overpass.calls, 1, "OSM hit should call Overpass once.");
  assert.equal(
    overpass.requests[0].init.headers["user-agent"],
    "ig-event venue-hours refresh",
    "Overpass requests should include an explicit User-Agent.",
  );
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([]);
  const patch = await fetchVenueHoursPatch(
    { name: "\"Jedno Mesto\"" },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFallback: true,
      overpassFetch: overpass.overpassFetch,
    },
  );
  const query = new URLSearchParams(overpass.requests[0].init.body).get("data") ?? "";
  assert.equal(patch?.hoursSource, "none", "OSM no-match should still cache a none result.");
  assert.ok(query.includes("Jedno Mesto"), "Quoted venue names should be searchable.");
  assert.ok(!query.includes('~""'), "Quoted venue names should not break Overpass strings.");
}

{
  const nominatimFetch = async () => jsonResponse([]);
  const overpassFetch = async () =>
    new Response("Rate limited", {
      status: 429,
    });

  await assert.rejects(
    fetchVenueHoursPatch(
      { name: "Rate Limited Venue" },
      {
        nominatimFetch,
        now: NOW,
        overpassFallback: true,
        overpassFetch,
      },
    ),
    /osm_error:overpass_429/,
    "Transient OSM failures should not be cached as no-hours results.",
  );
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([]);
  const google = createGoogleFetch({
    regularOpeningHours: {
      periods: [
        { open: { day: 5, hour: 22, minute: 0 }, close: { day: 6, hour: 4, minute: 0 } },
      ],
    },
  });
  const patch = await fetchVenueHoursPatch(
    { googlePlaceId: "google-place-drugstore", name: "Drugstore" },
    {
      googleFetch: google.googleFetch,
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFallback: true,
      overpassFetch: overpass.overpassFetch,
    },
  );
  assert.equal(patch?.hoursSource, "none", "OSM miss should store a no-match result only.");
  assert.equal(
    patch?.googlePlaceId,
    "google-place-drugstore",
    "OSM-only refresh should preserve stored Google place IDs.",
  );
  assert.equal(google.calls, 0, "Google fallback should be disabled unless a key is supplied.");
  assert.equal(overpass.calls, 1, "OSM miss should call Overpass once.");
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([]);
  const google = createGoogleFetch({
    regularOpeningHours: {
      periods: [
        { open: { day: 5, hour: 22, minute: 0 }, close: { day: 6, hour: 4, minute: 0 } },
      ],
      weekdayDescriptions: ["Friday: 10:00 PM - 4:00 AM"],
    },
  });
  const patch = await fetchVenueHoursPatch(
    { googlePlaceId: "google-place-1", name: "Google Only Venue" },
    {
      googleApiKey: "test-key",
      googleFetch: google.googleFetch,
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFallback: true,
      overpassFetch: overpass.overpassFetch,
    },
  );
  const hoursJson = JSON.parse(patch?.hoursJson ?? "{}");
  assert.equal(patch?.hoursSource, "google", "Google fallback should fill OSM misses when enabled.");
  assert.equal(patch?.googlePlaceId, "google-place-1");
  assert.deepEqual(hoursJson.weekly[5].windows, [
    { day: 5, end: "04:00", spansNextDay: true, start: "22:00" },
  ]);
  assert.equal(google.calls, 1, "Enabled Google fallback should call Place Details once.");
  assert.equal(
    google.requests[0].init.headers["X-Goog-FieldMask"],
    "id,regularOpeningHours",
    "Google hours fetch should request only the needed fields.",
  );
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([]);
  const google = createGoogleFetch({}, { body: "Rate limited", status: 429 });
  await assert.rejects(
    fetchVenueHoursPatch(
      { googlePlaceId: "google-place-error", name: "Google Error Venue" },
      {
        googleApiKey: "test-key",
        googleFetch: google.googleFetch,
        nominatimFetch: nominatim.nominatimFetch,
        now: NOW,
        overpassFallback: true,
        overpassFetch: overpass.overpassFetch,
      },
    ),
    /google_error:google_places_429/,
    "Transient Google failures should not be cached as no-hours results.",
  );
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([]);
  const patch = await fetchVenueHoursPatch(
    {
      hoursJson: serializeVenueHoursJson(
        normalizeOsmOpeningHours("Mo-Su 18:00-02:00", {
          generatedAt: "2026-06-16T12:00:00.000Z",
        }),
      ),
      hoursSource: "osm",
      name: "Existing OSM Venue",
    },
    {
      force: true,
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFetch: overpass.overpassFetch,
    },
  );
  assert.equal(
    patch,
    null,
    "Forced refresh should not overwrite existing usable OSM hours with no-match.",
  );
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([]);
  const storedGoogle = {
    _id: "google-venue", isActive: true, category: "bar", name: "Existing Google Venue",
    googlePlaceId: "google-place-existing", hoursSource: "google", hoursExpiresAt: NOW - 1,
    hoursJson: createHoursJson({
      closed: false,
      day: 3,
      windows: [{ day: 3, end: "02:00", spansNextDay: true, start: "18:00" }],
    }).replace('"manual"', '"google"'),
  };
  const storedOsm = { ...storedGoogle, _id: "osm-venue", hoursSource: "osm",
    hoursJson: storedGoogle.hoursJson.replace('"google"', '"osm"') };
  const closure = { ...storedGoogle, _id: "closed", hoursSource: "none",
    hoursJson: JSON.stringify({ ...JSON.parse(storedGoogle.hoursJson), source: "none", weekly: [],
      raw: { operatingStatus: { verified: true, status: "permanently_closed", checkedAt: new Date(NOW - 1).toISOString(),
        sourceUrls: ["https://example.com/closure"] } } }) };
  const unexpectedFetch = () => assert.fail("Stored schedules and reviewed closures must not trigger a lookup.");
  const noFetch = { now: NOW, googleApiKey: "test-key", googleFetch: unexpectedFetch, nominatimFetch: unexpectedFetch };
  const protectedVenues = [storedGoogle, storedOsm, { ...storedOsm, hoursSource: undefined }, closure];
  assert.deepEqual(selectVenuesForHoursRefresh(protectedVenues, 10, NOW), []);
  for (const venue of protectedVenues) assert.equal(await fetchVenueHoursPatch(venue, noFetch), null);
  assert.equal(await fetchVenueHoursPatch(closure, { ...noFetch, force: true }), null);
  const patch = await fetchVenueHoursPatch(
    storedGoogle,
    {
      force: true,
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFetch: overpass.overpassFetch,
    },
  );
  assert.equal(
    patch,
    null,
    "Forced OSM-only refresh should not overwrite existing usable Google hours with no-match.",
  );
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([]);
  const patch = await fetchVenueHoursPatch(
    { hoursExpiresAt: NOW + 1_000, name: "Fresh Venue" },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFallback: true,
      overpassFetch: overpass.overpassFetch,
    },
  );
  assert.equal(patch, null, "Fresh cache should skip provider calls.");
  assert.equal(overpass.calls, 0);
}

{
  const nominatim = createNominatimFetch([]);
  const overpass = createOverpassFetch([
    {
      id: 202,
      tags: { name: "Expired Venue", opening_hours: "Mo-Su 10:00-22:00" },
      type: "way",
    },
  ]);
  const patch = await fetchVenueHoursPatch(
    { hoursExpiresAt: NOW - 1, name: "Expired Venue" },
    {
      nominatimFetch: nominatim.nominatimFetch,
      now: NOW,
      overpassFallback: true,
      overpassFetch: overpass.overpassFetch,
    },
  );
  assert.equal(patch?.hoursSource, "osm", "Expired cache should refresh from providers.");
  assert.equal(patch?.hoursFetchedAt, NOW, "Refresh patch should carry the fetch timestamp.");
  assert.equal(patch?.osmElementId, "202");
}

{
  const patch = createManualVenueHoursPatch("Mo-Su 18:00-02:00", NOW);
  const hoursJson = JSON.parse(patch.hoursJson);
  assert.equal(patch.hoursSource, "manual", "Manual hours should be stored with manual source.");
  assert.equal(hoursJson.source, "manual", "Manual hours JSON should keep manual provenance.");
  assert.equal(hoursJson.weekly[3].windows[0].start, "18:00");
  assert.equal(hoursJson.weekly[3].windows[0].end, "02:00");
  assert.equal(patch.googlePlaceId, "", "Manual hours must not persist Google place IDs.");
}

{
  const selected = selectVenuesForHoursRefresh(
    [
      {
        _id: "fresh",
        hoursExpiresAt: NOW + 1_000,
        hoursFetchedAt: NOW - 1_000,
        hoursJson: createHoursJson({ closed: true, day: 3, windows: [] }).replace('"manual"', '"osm"'),
        hoursSource: "osm",
        isActive: true,
        name: "Fresh Venue",
      },
      {
        _id: "missing",
        isActive: true,
        name: "Missing Venue",
      },
      {
        _id: "expired-none",
        hoursExpiresAt: NOW - 1,
        hoursFetchedAt: NOW - 10_000,
        hoursJson: JSON.stringify({ version: 1, source: "none", timezone: BELGRADE_TIMEZONE, weekly: [] }),
        hoursSource: "none",
        isActive: true,
        name: "Expired None Venue",
      },
      {
        _id: "inactive",
        isActive: false,
        name: "Inactive Venue",
      },
    ],
    2,
    NOW,
  );

  assert.deepEqual(
    selected.map((venue) => venue._id),
    ["missing", "expired-none"],
    "Refresh selection should prioritize missing/stale hours before fresh venues.",
  );
}

{
  const stalled = Array.from({ length: 31 }, (_, i) => ({ _id: String(i), name: "Place " + i, isActive: true }));
  const attempted = Array.from({ length: 4 }, (_, day) =>
    selectVenuesForHoursRefresh(stalled, 10, NOW + day * 86400000)).flat();
  assert.equal(new Set(attempted.map(v => v._id)).size, 31);
}
console.log("QA passed: venue hours fallback, cache, and provider behavior.");
