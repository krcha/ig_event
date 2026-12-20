import assert from "node:assert/strict";
import {
  getBelgradeNow,
  getLateOutingSchedule,
  getOpenNowEventState,
  getOpenNowEventWindow,
  getVenueClosingForEventStart,
  isVenueOpenNow,
  matchesOpenNowEvent,
} from "../lib/venues/venue-open-now.ts";

import { getOutingView, selectOutingEvents } from "../lib/events/outing-visibility.ts";

function visibleAt(instant, event, open) {
  return selectOutingEvents([event], getOutingView(Date.parse(instant), undefined, open)).events.length === 1;
}

function venue(weekly, source = "manual") {
  return {
    hoursJson: JSON.stringify({
      generatedAt: "2026-10-17T12:00:00.000Z",
      source,
      timezone: "Europe/Belgrade",
      version: 1,
      weekly,
    }),
  };
}

function day(weekday, windows, closed = false) {
  return {
    closed,
    day: weekday,
    windows: windows.map(([start, end, spansNextDay]) => ({
      day: weekday,
      end,
      ...(spansNextDay ? { spansNextDay: true } : {}),
      start,
    })),
  };
}

const summer = getBelgradeNow(Date.parse("2026-06-17T12:34:00Z"));
assert.deepEqual(summer, {
  date: "2026-06-17", minuteOfDay: 14 * 60 + 34, month: "2026-06", time: "14:34", weekday: 3,
});
assert.equal(getBelgradeNow(Date.parse("2026-12-17T12:34:00Z")).time, "13:34");
assert.equal(getBelgradeNow(Date.parse("2026-03-29T00:30:00Z")).time, "01:30");
assert.equal(getBelgradeNow(Date.parse("2026-03-29T01:30:00Z")).time, "03:30");
assert.equal(getBelgradeNow(Date.parse("2026-10-25T00:30:00Z")).time, "02:30");
assert.equal(getBelgradeNow(Date.parse("2026-10-25T01:30:00Z")).time, "02:30");
assert.deepEqual(getBelgradeNow(Date.parse("2026-10-31T23:15:00Z")), {
  date: "2026-11-01", minuteOfDay: 15, month: "2026-11", time: "00:15", weekday: 0,
});

const saturdaySplit = venue([day(6, [["10:00", "14:00"], ["18:00", "23:00"]])]);
assert.equal(isVenueOpenNow(saturdaySplit, Date.parse("2026-10-17T07:59:59Z")), false);
assert.equal(isVenueOpenNow(saturdaySplit, Date.parse("2026-10-17T08:00:00Z")), true);
assert.equal(isVenueOpenNow(saturdaySplit, Date.parse("2026-10-17T11:59:59Z")), true);
assert.equal(isVenueOpenNow(saturdaySplit, Date.parse("2026-10-17T12:00:00Z")), false);
assert.equal(isVenueOpenNow(saturdaySplit, Date.parse("2026-10-17T15:59:59Z")), false);
assert.equal(isVenueOpenNow(saturdaySplit, Date.parse("2026-10-17T16:00:00Z")), true);
assert.equal(isVenueOpenNow(saturdaySplit, Date.parse("2026-10-17T21:00:00Z")), false);

const fridayOvernight = venue([
  day(5, [["23:00", "04:00", true]]),
  day(6, [], true),
]);
assert.equal(isVenueOpenNow(fridayOvernight, Date.parse("2026-10-16T21:00:00Z")), true);
assert.equal(isVenueOpenNow(fridayOvernight, Date.parse("2026-10-16T23:59:00Z")), true);
assert.equal(isVenueOpenNow(fridayOvernight, Date.parse("2026-10-17T01:59:59Z")), true);
assert.equal(isVenueOpenNow(fridayOvernight, Date.parse("2026-10-17T02:00:00Z")), false);
assert.equal(isVenueOpenNow(fridayOvernight, Date.parse("2026-10-17T21:00:00Z")), false);

const saturdayOvernight = venue([day(6, [["23:00", "04:00"]])]);
assert.equal(isVenueOpenNow(saturdayOvernight, Date.parse("2026-10-17T00:00:00Z")), false,
  "Tonight's hours must not leak into this morning before opening.");
assert.equal(isVenueOpenNow(saturdayOvernight, Date.parse("2026-10-17T21:00:00Z")), true);
assert.equal(isVenueOpenNow(saturdayOvernight, Date.parse("2026-10-18T00:00:00Z")), true);
assert.equal(isVenueOpenNow(saturdayOvernight, Date.parse("2026-10-18T02:00:00Z")), false);

const sundayOvernight = venue([day(0, [["20:00", "02:00", true]])]);
assert.equal(isVenueOpenNow(sundayOvernight, Date.parse("2026-10-18T23:00:00Z")), true,
  "Previous weekday must wrap from Monday back to Sunday.");

const allDay = venue([day(6, [["00:00", "00:00", true]])]);
assert.equal(isVenueOpenNow(allDay, Date.parse("2026-10-16T22:00:00Z")), true);
assert.equal(isVenueOpenNow(allDay, Date.parse("2026-10-17T21:59:59Z")), true);
assert.equal(isVenueOpenNow(allDay, Date.parse("2026-10-17T22:00:00Z")), false);

const clippedGoogleWindows = venue([day(6, [["00:00", "06:00"], ["23:00", "00:00", true]])], "google");
assert.equal(isVenueOpenNow(clippedGoogleWindows, Date.parse("2026-10-17T01:00:00Z")), true);
assert.equal(isVenueOpenNow(clippedGoogleWindows, Date.parse("2026-10-17T12:00:00Z")), false);
assert.equal(isVenueOpenNow(clippedGoogleWindows, Date.parse("2026-10-17T21:00:00Z")), true);

for (const unknown of [null, {}, { hoursJson: "invalid" }, venue([]), venue([day(6, [])]), venue([day(6, [], true)])]) {
  assert.equal(isVenueOpenNow(unknown, Date.parse("2026-10-17T12:00:00Z")), false);
}
assert.equal(isVenueOpenNow(venue([day(6, [["00:00", "00:00", true]])], "none"), Date.parse("2026-10-17T12:00:00Z")), false);
assert.equal(isVenueOpenNow(allDay, new Date("invalid")), false);
assert.equal(isVenueOpenNow(allDay, Number.NaN), false);

const saturdayEvening = Date.parse("2026-10-17T16:30:00Z");
{
  const proof = {
    checkedAt: "2026-10-17T12:00:00.000Z", sourceUrls: ["https://www.instagram.com/venue/"],
    status: "temporarily_closed", verified: true,
  };
  const withStatus = (operatingStatus, base = saturdaySplit) => ({
    ...base, hoursJson: JSON.stringify({ ...JSON.parse(base.hoursJson), raw: { operatingStatus } }),
  });
  for (const status of ["temporarily_closed", "permanently_closed"]) {
    assert.equal(visibleAt("2026-10-17T23:31:00+02:00", {
      date: "2026-10-17", venueHours: withStatus({ ...proof, status }, saturdayOvernight),
    }), false);
    for (const base of [saturdaySplit, venue([], "none")]) {
      const venueHours = withStatus({ ...proof, status }, base);
      const event = { date: "2026-10-17", time: "18:00-23:00", venueHours };
      assert.equal(isVenueOpenNow(venueHours, saturdayEvening), false);
      assert.equal(getOpenNowEventState(event, saturdayEvening), "inactive",
        "A verified current closure overrides regular opening clocks, even without a weekly schedule.");
      assert.equal(matchesOpenNowEvent(event, saturdayEvening), false,
        "Verified closures must never enter public Open now results.");
    }
  }
  for (const patch of [{ verified: false }, { sourceUrls: [] }, { checkedAt: "2026-02-30T12:00:00Z" }]) {
    const event = { date: "2026-10-17", venueHours: withStatus({ ...proof, ...patch }) };
    assert.equal(getOpenNowEventState(event, saturdayEvening), "active",
      "An unverified or malformed listing claim must not override confirmed weekly hours.");
  }
  const staleHours = withStatus({ ...proof, reviewAfter: "2026-10-17T16:30:00.000Z" });
  for (const time of [undefined, "TBD", "18:00-23:00"]) {
    const event = { date: "2026-10-17", time, venueHours: staleHours };
    assert.equal(isVenueOpenNow(staleHours, saturdayEvening), false);
    assert.equal(getOpenNowEventState(event, saturdayEvening), "possible");
    assert.equal(matchesOpenNowEvent(event, saturdayEvening), false,
      "Expired closure proof needs review; normal clocks cannot silently return it to public Open now.");
  }
  for (const date of ["2026-10-16", "2026-10-18"]) {
    assert.equal(getOpenNowEventState({ date, time: "23:00", venueHours: staleHours }, saturdayEvening), "inactive",
      "A closure needing review must not revive events from another outing.");
  }
}
for (const time of ["21:00", "21:00-22:00", "10:00-12:00", "12:00", "TBD", "", undefined]) {
  assert.equal(matchesOpenNowEvent({ date: "2026-10-17", time, venueHours: saturdaySplit }, saturdayEvening), true,
    `A currently open venue qualifies before/after its announced event time: ${time}.`);
}
for (const [date, time, venueHours, instant] of [
  ["2026-10-17", "12:00-22:00", saturdaySplit, "2026-10-17T13:00:00Z"],
  ["2026-10-17", "21:00-02:00", saturdaySplit, "2026-10-17T21:30:00Z"],
  ["2026-10-17", "18:00-23:00", venue([day(6, [], true)]), "2026-10-17T16:30:00Z"],
  ["2026-10-16", "22:00", saturdaySplit, "2026-10-17T16:30:00Z"],
  ["2026-10-18", "22:00", saturdaySplit, "2026-10-17T16:30:00Z"],
]) {
  assert.equal(matchesOpenNowEvent({ date, time, venueHours }, Date.parse(instant)), false,
    "Announced ranges cannot override venue closing gaps/closures, or revive another outing.");
}
const fridayEvent = { date: "2026-10-16", time: "23:30", venueHours: fridayOvernight };
for (const [instant, expected] of [["2026-10-16T21:00:00Z", true], ["2026-10-17T01:59:59Z", true], ["2026-10-17T02:00:00Z", false]]) {
  assert.equal(matchesOpenNowEvent(fridayEvent, Date.parse(instant)), expected,
    "The venue's opening is inclusive and closing exclusive, independently of event time.");
}
const saturday02 = Date.parse("2026-10-17T00:00:00Z");
assert.equal(matchesOpenNowEvent({ ...fridayEvent, time: "23:00-01:00" }, saturday02), true,
  "A venue still open at 02:00 stays available after the event's announced end.");
assert.equal(matchesOpenNowEvent({ date: "2026-10-17", time: "01:00", venueHours: fridayOvernight }, saturday02), true,
  "Saturday 01:00 belongs to Friday's ongoing outing.");
for (const event of [{ date: "2026-10-17" }, { date: "2026-10-16", time: "01:00" }, { date: "2026-10-15" }]) {
  assert.equal(matchesOpenNowEvent({ ...event, venueHours: fridayOvernight }, saturday02), false,
    "The following outing and old early-morning listings cannot borrow the current outing.");
}
assert.equal(matchesOpenNowEvent({ date: "2026-10-16", venueHours: clippedGoogleWindows }, saturday02), true,
  "A verified Google midnight opening establishes current venue availability.");
const alwaysOpen = venue(Array.from({ length: 7 }, (_, weekday) => day(weekday, [["00:00", "00:00", true]])));
for (const [instant, active, next, cutoff] of [
  ["2026-12-19T22:30:59Z", false, "2026-12-19T22:31:00Z"],
  ["2026-12-19T22:31:00Z", true, "2026-12-20T06:00:00Z", "2026-12-20T00:01:00Z"],
  ["2026-12-19T23:45:00Z", true, "2026-12-20T06:00:00Z", "2026-12-20T00:01:00Z"],
  ["2026-12-20T05:59:59Z", true, "2026-12-20T06:00:00Z", "2026-12-20T00:01:00Z"],
  ["2026-12-20T06:00:00Z", false, "2026-12-20T22:31:00Z"],
  ["2026-03-28T22:31:00Z", true, "2026-03-29T05:00:00Z", "2026-03-29T00:01:00Z"],
  ["2026-10-24T21:31:00Z", true, "2026-10-25T06:00:00Z", "2026-10-24T23:01:00Z"],
]) {
  assert.deepEqual(getLateOutingSchedule(Date.parse(instant)), { active, refreshAt: Date.parse(next), venueCutoff: cutoff ? Date.parse(cutoff) : null }, instant);
}
{
  const date = "2026-10-17";
  const at = time => date + "T" + time + ":00+02:00";
  const closes = end => venue([day(6, [["10:00", end, end < "10:00"]])]);
  for (const [end, expected] of [["19:00", false], ["19:01", false], ["19:02", true]]) {
    const event = { date, time: "17:00-" + end };
    assert.equal(visibleAt(at("18:01"), event), expected);
    assert.equal(visibleAt(at("18:01"), { ...event, venueHours: alwaysOpen }, "now"), expected);
    assert.equal(visibleAt(at("18:01"), { date, displayTimeStart: "17:00", displayTimeEnd: end }), expected);
    assert.equal(visibleAt(at("18:01"), event, "all"), true);
  }
  for (const [end, expected] of [["22:00", false], ["22:01", false], ["22:02", true]]) {
    for (const time of ["18:00-23:00", "19:00", undefined]) {
      assert.equal(visibleAt(at("21:01"), { date, time, venueHours: closes(end) }), expected);
    }
  }
  const now = Date.parse(at("18:01"));
  const result = selectOutingEvents([
    { date, time: "18:00-20:00" }, { date, time: "17:00-19:01" },
    { date, time: "17:00-22:00", venueHours: closes("19:09") },
  ], getOutingView(now));
  assert.equal(result.events.length, 2);
  assert.equal(result.refreshAt, Date.parse(at("18:09")));
  assert.equal(visibleAt(at("13:10"), { date, time: "12:00", venueHours: saturdaySplit }), false);
  assert.equal(visibleAt(at("13:10"), { date, time: "18:00", venueHours: saturdaySplit }), true);
  assert.equal(visibleAt(at("13:10"), { date, time: "15:00-16:30", venueHours: saturdaySplit }), false);
  assert.equal(visibleAt(at("13:10"), { date, venueHours: venue([day(6, [], true)]) }), false);
  assert.equal(visibleAt(at("13:10"), { date }), true);
  const night = at("23:31");
  for (const [end, expected] of [["00:00", false], ["00:31", false], ["00:32", true], ["03:00", true]]) {
    assert.equal(visibleAt(night, { date, time: "22:00-" + end, venueHours: alwaysOpen }), expected);
  }
  for (const [end, expected] of [["00:32", false], ["01:00", false], ["01:01", false], ["01:02", true], ["03:00", true]]) {
    for (const time of [undefined, "22:00", "22:00-03:00"]) {
      const event = { date, time, venueHours: closes(end) };
      assert.equal(visibleAt("2026-10-17T23:30:59+02:00", event), true);
      assert.equal(visibleAt(night, event), expected);
      assert.equal(visibleAt(night, event, "now"), expected);
      assert.equal(visibleAt(night, event, "all"), true);
      assert.equal(visibleAt("2026-10-18T00:00:00+02:00", event), expected);
    }
  }
  {
    const event = { date, time: "22:00", venueHours: closes("01:02") };
    assert.equal(visibleAt("2026-10-18T00:01:59+02:00", event), true);
    assert.equal(visibleAt("2026-10-18T00:02:00+02:00", event), false);
    assert.equal(visibleAt(night, { ...event, time: "22:00-00:31" }), false);
    assert.equal(visibleAt(night, { ...event, time: "22:00-00:32" }), true);
    assert.equal(visibleAt(night, { date, time: "22:00", venueHours: venue([
      day(6, [["19:00", "00:00", true]]), day(0, [["00:00", "01:01"]]),
    ]) }), false, "A continuous shift split at midnight must still pass the venue cutoff.");
  }
  assert.equal(visibleAt(night, { date, time: "14:00", venueHours: alwaysOpen }), false);
  assert.equal(visibleAt(night, { date, time: "22:00" }), false);
  assert.equal(visibleAt(night, { date, time: "22:00-02:00" }), true);
  assert.equal(visibleAt(night, { date, time: "22:00-01:00", venueHours: closes("00:31") }), false);
  assert.equal(visibleAt(night, { date, time: "22:00", venueHours: venue([
    day(6, [["19:00", "00:00", true]]), day(0, [["00:00", "03:00"]]),
  ]) }), true);
  for (const [end, expected] of [["01:45", false], ["01:46", true]]) {
    assert.equal(visibleAt("2026-10-18T00:45:00+02:00",
      { date: "2026-10-18", time: "00:10-" + end, venueHours: saturdayOvernight }), expected);
  }
  for (const [end, expected] of [["03:45", false], ["03:46", true]]) {
    assert.equal(visibleAt("2026-03-29T01:45:00+01:00",
      { date: "2026-03-28", time: "22:00-" + end }), expected, "Use elapsed minutes across a DST change.");
  }
}
for (const time of [undefined, "TBD", "23:00", "09:00-10:00"]) {
  assert.equal(matchesOpenNowEvent({ date: "2026-10-17", time, venueHours: alwaysOpen }, saturdayEvening), true,
    "A 24/7 venue needs no finite event ending to establish availability.");
}
assert.equal(matchesOpenNowEvent({ date: "2026-10-16", venueHours: alwaysOpen }, saturdayEvening), false);
assert.equal(matchesOpenNowEvent({ date: "2026-10-16", venueHours: alwaysOpen }, saturday02), true);
assert.equal(matchesOpenNowEvent({ date: "2026-10-17", venueHours: alwaysOpen }, saturday02), false);
const unknownSchedules = [undefined, null, {}, { hoursJson: "bad" }, venue([]), venue([day(6, [])]),
  venue([day(6, [], true)], "none"), venue([day(1, [["20:00", "23:00"]])]),
  { ...alwaysOpen, hoursSource: "none" }, { ...alwaysOpen, hoursSource: "google" }, { ...alwaysOpen, hoursTimezone: "UTC" },
  { hoursJson: JSON.stringify({ ...JSON.parse(alwaysOpen.hoursJson), timezone: "UTC" }) }];
for (const venueHours of unknownSchedules) {
  const event = { date: "2026-10-17", time: "18:00-23:00", venueHours };
  assert.equal(visibleAt("2026-10-17T23:31:00+02:00", { ...event, time: undefined }), false);
  assert.equal(isVenueOpenNow(venueHours, saturdayEvening), false);
  assert.equal(getOpenNowEventState(event, saturdayEvening), "possible",
    "Missing or contradictory venue evidence stays unknown even with a complete event range.");
  assert.equal(matchesOpenNowEvent(event, saturdayEvening), false,
    "Unknown venue hours never become public Open now results.");
}
assert.equal(getOpenNowEventState({ date: "2026-10-17", venueHours: venue([day(6, [], true)]) }, saturdayEvening), "inactive");
assert.equal(isVenueOpenNow({ ...alwaysOpen, hoursSource: "manual", hoursExpiresAt: 1 }, saturdayEvening), true,
  "Manual schedules remain nonexpiring under the existing refresh policy.");
assert.equal(isVenueOpenNow({ ...clippedGoogleWindows, hoursSource: "google", hoursExpiresAt: 1 }, saturday02), true,
  "The original import deadline does not remove a stored schedule.");
assert.equal(isVenueOpenNow({ ...alwaysOpen, hoursSource: undefined }, saturdayEvening), true,
  "Legacy caches without duplicate metadata retain valid JSON hours.");
for (const date of [undefined, "not-a-date", "2026-02-30"]) {
  assert.equal(matchesOpenNowEvent({ date, time: "00:00-23:59", venueHours: alwaysOpen }, saturdayEvening), false);
}
for (const now of [Number.NaN, new Date("invalid")]) {
  assert.equal(isVenueOpenNow(alwaysOpen, now), false);
  assert.equal(getOpenNowEventState({ date: "2026-10-17", venueHours: alwaysOpen }, now), "inactive");
}
const midnightGap = venue([day(5, [["23:00", "00:00", true]]), day(6, [["00:30", "06:00"]])]);
assert.equal(matchesOpenNowEvent({ ...fridayEvent, venueHours: midnightGap }, Date.parse("2026-10-16T22:15:00Z")), false,
  "The venue is unavailable during its actual closing gap.");
assert.equal(matchesOpenNowEvent({ ...fridayEvent, venueHours: midnightGap }, Date.parse("2026-10-16T22:30:00Z")), true,
  "A later opening makes the current outing's venue available again.");
const clippedAdjacent = venue([day(5, [["23:00", "00:00", true]]), day(6, [["00:00", "06:00"], ["23:00", "00:00", true]])]);
assert.equal(matchesOpenNowEvent({ ...fridayEvent, venueHours: clippedAdjacent }, Date.parse("2026-10-17T03:59:59Z")), true);
assert.equal(matchesOpenNowEvent({ ...fridayEvent, venueHours: clippedAdjacent }, Date.parse("2026-10-17T04:00:00Z")), false);
for (const [date, startTime, venueHours, expected] of [
  ["2026-10-17", "12:00", saturdaySplit, { date: "2026-10-17", time: "14:00" }],
  ["2026-10-16", "23:30", fridayOvernight, { date: "2026-10-17", time: "04:00" }],
  ["2026-10-17", "01:00", saturdayOvernight, null],
  ["2026-10-16", "23:30", clippedAdjacent, { date: "2026-10-17", time: "06:00" }],
  ["2026-10-16", "23:30", midnightGap, { date: "2026-10-17", time: "00:00" }],
  ["2026-10-17", "21:00", alwaysOpen, null],
]) assert.deepEqual(getVenueClosingForEventStart({ date, startTime, venueHours }), expected);
const dstOvernight = venue([day(6, [["23:00", "04:00", true]])]);
for (const [instant, expected] of [
  ["2026-10-25T00:30:00Z", true], ["2026-10-25T01:30:00Z", true], ["2026-10-25T02:59:59Z", true], ["2026-10-25T03:00:00Z", false],
  ["2026-03-29T01:30:00Z", true], ["2026-03-29T02:00:00Z", false],
]) {
  const date = instant.startsWith("2026-03") ? "2026-03-28" : "2026-10-24";
  assert.equal(matchesOpenNowEvent({ date, time: "23:30-00:00", venueHours: dstOvernight }, Date.parse(instant)), expected,
    "Venue availability spans DST changes independently of the announced event ending.");
}
const repeatedHourClosing = venue([day(6, [["23:00", "02:30", true]])]);
for (const instant of ["2026-10-25T00:29:59Z", "2026-10-25T00:30:00Z", "2026-10-25T00:59:59Z", "2026-10-25T01:00:00Z", "2026-10-25T01:29:59Z"]) {
  assert.equal(matchesOpenNowEvent({ date: "2026-10-24", venueHours: repeatedHourClosing }, Date.parse(instant)), true,
    "The venue stays continuously open until the second 02:30.");
}
assert.equal(matchesOpenNowEvent({ date: "2026-10-24", venueHours: repeatedHourClosing }, Date.parse("2026-10-25T01:30:00Z")), false);
assert.deepEqual(getVenueClosingForEventStart({ date: "2026-10-25", startTime: "02:30", venueHours: dstOvernight }), { date: "2026-10-25", time: "04:00" });
assert.equal(getVenueClosingForEventStart({ date: "2026-03-29", startTime: "02:30", venueHours: dstOvernight }), null);
const nonexistentClosing = venue([day(6, [["23:00", "02:30", true]])]);
assert.equal(getVenueClosingForEventStart({ date: "2026-03-28", startTime: "23:30", venueHours: nonexistentClosing }), null);
assert.equal(isVenueOpenNow(nonexistentClosing, Date.parse("2026-03-29T00:00:00Z")), false,
  "An impossible spring-gap closing stays unresolved instead of receiving an invented instant.");
const tuesdayVenue = venue([day(2, [["20:00", "04:00", true]])]);
const tuesdayEvent = { date: "2026-10-20", time: "23:00-00:00", venueHours: tuesdayVenue };
const wednesday01 = Date.parse("2026-10-20T23:00:00Z");
assert.equal(matchesOpenNowEvent(tuesdayEvent, wednesday01), true);
assert.equal(matchesOpenNowEvent({ ...tuesdayEvent, date: "2026-10-21", time: "01:00" }, wednesday01), true);
assert.equal(matchesOpenNowEvent({ ...tuesdayEvent, date: "2026-10-20", time: "01:00" }, wednesday01), false);
assert.equal(matchesOpenNowEvent({ ...tuesdayEvent, date: "2026-10-21", time: "23:00" }, wednesday01), false);
assert.equal(matchesOpenNowEvent({ ...tuesdayEvent, venueHours: alwaysOpen }, Date.parse("2026-10-21T04:59:59Z")), true);
assert.equal(matchesOpenNowEvent({ ...tuesdayEvent, venueHours: alwaysOpen }, Date.parse("2026-10-21T05:00:00Z")), false,
  "The previous outing expires at 07:00 Belgrade even in a 24/7 venue.");
assert.equal(matchesOpenNowEvent({ ...tuesdayEvent, venueHours: alwaysOpen }, Date.parse("2026-10-21T23:00:00Z")), false);
for (const [instant, fromDate, beforeDate] of [
  ["2026-10-20T21:00:00Z", "2026-10-19", "2026-10-21"], ["2026-10-20T23:00:00Z", "2026-10-20", "2026-10-22"],
  ["2026-10-31T23:15:00Z", "2026-10-31", "2026-11-02"], ["2026-12-31T23:15:00Z", "2026-12-31", "2027-01-02"],
  ["2026-03-29T00:30:00Z", "2026-03-28", "2026-03-30"], ["2026-03-29T01:30:00Z", "2026-03-28", "2026-03-30"],
  ["2026-10-25T00:30:00Z", "2026-10-24", "2026-10-26"], ["2026-10-25T01:30:00Z", "2026-10-24", "2026-10-26"],
]) {
  const now = Date.parse(instant);
  assert.deepEqual(getOpenNowEventWindow(now), { beforeDate, fromDate });
  assert.deepEqual(getOpenNowEventWindow(new Date(now)), { beforeDate, fromDate });
}
for (const [date, instant] of [["2026-10-31", "2026-10-31T23:15:00Z"], ["2026-12-31", "2026-12-31T23:15:00Z"]]) {
  assert.equal(matchesOpenNowEvent({ date, time: "23:00", venueHours: alwaysOpen }, Date.parse(instant)), true);
}
console.log("QA passed: venue-hours Open now, event-time independence, confirmed availability, unknown/closed distinction, 24/7, outing rollover, overnight/split windows, cache consistency, and DST.");
