import assert from "node:assert/strict";
import {
  createOpenNowFilter,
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
    const event = { date: "2026-10-17", time: "18:00-23:00", venueHours: withStatus({ ...proof, ...patch }) };
    assert.equal(getOpenNowEventState(event, saturdayEvening), "active",
      "An unverified or malformed listing claim must not override confirmed weekly hours.");
  }
  const staleHours = withStatus({ ...proof, reviewAfter: "2026-10-17T16:30:00.000Z" });
  for (const time of [undefined, "TBD", "18:00-23:00"]) {
    const event = { date: "2026-10-17", time, venueHours: staleHours };
    assert.equal(isVenueOpenNow(staleHours, saturdayEvening), false);
    assert.equal(getOpenNowEventState(event, saturdayEvening), "possible");
    assert.equal(matchesOpenNowEvent(event, saturdayEvening), true,
      "A closure awaiting review is possible, never confirmed open.");
  }
  for (const date of ["2026-10-16", "2026-10-18"]) {
    assert.equal(getOpenNowEventState({ date, time: "23:00", venueHours: staleHours }, saturdayEvening), "inactive",
      "A closure needing review must not revive events from another outing.");
  }
}
for (const time of ["21:00", "21:00-22:00", "12:00", "TBD", "", undefined]) {
  assert.equal(matchesOpenNowEvent({ date: "2026-10-17", time, venueHours: saturdaySplit }, saturdayEvening), true,
    `An open venue can have a later programme or an unconfirmed end: ${time}.`);
}
for (const [date, time, venueHours, instant] of [
  ["2026-10-17", "10:00-12:00", saturdaySplit, "2026-10-17T16:30:00Z"],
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
assert.equal(matchesOpenNowEvent({ ...fridayEvent, time: "23:00-01:00" }, saturday02), false,
  "An open venue does not extend a known programme end.");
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
  ["2026-12-19T22:31:00Z", true, "2026-12-20T06:00:00Z", "2026-12-20T00:00:00Z"],
  ["2026-12-19T23:45:00Z", true, "2026-12-20T06:00:00Z", "2026-12-20T00:00:00Z"],
  ["2026-12-20T05:59:59Z", true, "2026-12-20T06:00:00Z", "2026-12-20T00:00:00Z"],
  ["2026-12-20T06:00:00Z", false, "2026-12-20T22:31:00Z"],
  ["2026-03-28T22:31:00Z", true, "2026-03-29T05:00:00Z", "2026-03-29T00:00:00Z"],
  ["2026-10-24T21:31:00Z", true, "2026-10-25T06:00:00Z", "2026-10-24T23:00:00Z"],
]) {
  assert.deepEqual(getLateOutingSchedule(Date.parse(instant)), { active, refreshAt: Date.parse(next), venueCutoff: cutoff ? Date.parse(cutoff) : null }, instant);
}
{
  const date = "2026-10-17";
  const at = time => date + "T" + time + ":00+02:00";
  const closes = end => venue([day(6, [["10:00", end, end < "10:00"]])]);
  const night = at("23:31");
  const after = time => "2026-10-18T" + time + ":00+02:00";
  // Incomplete entries are actionable, but must not be marked confirmed.
  const partial = [
    {}, { time: "TBD" }, { time: "14:00" }, { time: "22:00" },
    { time: "do 03:00" }, { time: "–03:00" }, { time: "TBD-03:00" }, { time: "do 07:00" }, { time: "until 03:00" },
    { displayTimeStart: "11:00" }, { displayTimeEnd: "03:00", timeStatus: "unknown" },
    { time: "03:00", timeStatus: "unknown" }, { time: "22:00-03:00" },
  ];
  for (const instant of [night, after("00:45"), after("01:00"), after("02:59")]) {
    for (const event of partial) {
      for (const open of [undefined, "now"]) {
        const row = { _id: "row", date, ...event };
        const result = selectOutingEvents([row], getOutingView(Date.parse(instant), undefined, open));
        assert.deepEqual(result.events, [row], JSON.stringify({ instant, event, open }));
        assert.equal(result.openNowStates.get("row"), "possible");
      }
    }
  }
  for (const [end, expected] of [["00:59", false], ["01:00", false], ["01:01", true], ["03:00", true]]) {
    const venueHours = closes(end);
    for (const event of [
      { date, venueHours }, { date, venueHours, time: "12:00" },
      { date, venueHours, time: "12:00-04:00" }, { date, time: "22:00-" + end },
      { date, time: "do " + end }, { date, displayTimeEnd: end },
      { date, displayTimeStart: "08:00", displayTimeEnd: end, venueHours: alwaysOpen },
    ]) {
      assert.equal(visibleAt(at("23:30"), event, "now"), true);
      for (const instant of [night, after("00:45"), after("01:00")]) {
        assert.equal(visibleAt(instant, event), expected, JSON.stringify({ instant, event }));
        assert.equal(visibleAt(instant, event, "now"), expected);
        assert.equal(visibleAt(instant, event, "all"), true);
      }
      assert.equal(visibleAt(after(end), event, "now"), false, "A known closing is exclusive.");
    }
  }
  const earlier = { date, time: "10:00", venueHours: closes("01:30") };
  for (const venueHours of [venue([day(5, [["20:00", "08:00", true]])]), venue([day(0, [["00:00", "04:00"]])])]) {
    assert.equal(getOpenNowEventState({ date, time: "21:00", venueHours }, Date.parse(night)), "possible",
      "Adjacent shifts cannot turn a missing Saturday schedule into a known closure.");
  }
  assert.equal(getOpenNowEventState({ date: "2026-10-18", time: "03:00-05:00", venueHours: closes("02:00") },
    Date.parse(night)), "possible", "An announced start after the venue closes needs checking.");
  assert.equal(visibleAt(after("01:29"), earlier, "now"), true);
  assert.equal(visibleAt(after("01:30"), earlier, "now"), false);
  assert.equal(visibleAt(night, { date, time: "14:00", venueHours: alwaysOpen }), true);
  assert.equal(visibleAt(night, { date, time: "14:00-18:00", venueHours: alwaysOpen }), false);
  assert.equal(visibleAt(night, { date, venueHours: venue([day(6, [], true)]) }), false);
  assert.equal(visibleAt(night, { date, time: "22:00", venueHours: venue([
    day(6, [["19:00", "00:00", true]]), day(0, [["00:00", "03:00"]]),
  ]) }), true, "Adjacent shifts crossing midnight form one continuous opening.");
  assert.equal(visibleAt(night, { date, venueHours: venue([
    day(6, [["19:00", "00:00", true]]), day(0, [["00:30", "03:00"]]),
  ]) }), false, "A break before 01:00 is not continuous late opening.");
  const now = Date.parse(at("18:01"));
  const dayEvents = [
    { _id: "full", date, time: "18:00-20:00", venueHours: closes("18:09") },
    { _id: "ended", date, time: "17:00-18:01" },
    { _id: "end-only", date, displayTimeEnd: "18:12" },
    { _id: "unconfirmed", date, time: "14:00" },
    { _id: "no-hours", date },
  ];
  const result = selectOutingEvents(dayEvents, getOutingView(now));
  assert.deepEqual(result, selectOutingEvents(dayEvents, getOutingView(now, date, "now")));
  assert.deepEqual(selectOutingEvents(dayEvents, getOutingView(now, date, "all")).events, dayEvents);
  assert.deepEqual(result.events.map(row => row._id), ["full", "end-only", "unconfirmed", "no-hours"]);
  assert.deepEqual([...result.openNowStates], [["full", "active"], ["end-only", "possible"], ["unconfirmed", "possible"], ["no-hours", "possible"]]);
  assert.equal(result.refreshAt, Date.parse(at("18:09")), "Refresh at actual closing, never an hour early.");
  const gap = selectOutingEvents([{ date, venueHours: saturdaySplit }], getOutingView(Date.parse(at("14:00"))));
  assert.equal(gap.events.length, 0);
  assert.equal(gap.refreshAt, Date.parse(at("18:00")), "Show the venue again when the next shift starts.");
  assert.equal(visibleAt(at("14:00"), { date, venueHours: saturdaySplit }, "all"), true, "Opting out restores venues on a daytime break.");
  assert.equal(visibleAt(after("02:59"), { date: "2026-10-18", time: "00:15-03:00" }, "now"), true);
  assert.equal(visibleAt(after("03:00"), { date: "2026-10-18", time: "00:15-03:00" }, "now"), false);
  assert.equal(visibleAt(after("07:00"), { date }, "now"), false, "Unknown times expire at the outing boundary.");
  const spring = { date: "2026-03-28", time: "do 03:15" };
  assert.equal(visibleAt("2026-03-29T01:59:59+01:00", spring), true);
  assert.equal(visibleAt("2026-03-29T03:15:00+02:00", spring), false);
  const autumn = { date: "2026-10-24", time: "do 02:30" };
  assert.equal(visibleAt("2026-10-25T02:45:00+02:00", autumn), true);
  assert.equal(visibleAt("2026-10-25T02:30:00+01:00", autumn), false);
}
{
  const date = "2026-10-17";
  const late = "2026-10-17T23:31:00+02:00";
  const after = time => "2026-10-18T" + time + ":00+02:00";
  const eventOnly = { hoursJson: JSON.stringify({ ...JSON.parse(venue([]).hoursJson), eventOnly: true }) };
  const film = { date, title: "Filmska projekcija", eventType: "event" };
  for (const evidence of [
    { venue: "Gradsko pozorište" }, { title: "Премијера представе" },
    { description: "Otvaranje izložbe" }, { eventType: "arts & culture" },
    { venue: "Kulturni centar Čukarica", eventType: "event", venueHours: eventOnly },
    { venueId: "k176mtx7mdj88e3kcyxknmgx2d8md393", title: "BTS WORLD TOUR ‘ARIRANG’ IN JAKARTA", eventType: "event" },
  ]) {
    const event = { date, ...evidence };
    assert.equal(visibleAt("2026-10-17T23:30:59+02:00", event), true);
    assert.equal(visibleAt(late, event), false, JSON.stringify(evidence));
    assert.equal(visibleAt(after("02:30"), { ...event, time: "19:00" }, "now"), false);
    assert.equal(visibleAt(after("02:30"), event, "all"), true);
  }
  for (const event of [
    { date, venue: "Kulturni centar", venueCategory: "culture" },
    { date, venue: "Cinema Bar", eventTaxonomy: { primaryCategory: "culture" } },
    { date, venue: "Kvaka 22", eventType: "live music", title: "Otvaranje izložbe" },
    { date, venue: "Jevrejski kulturni centar", eventType: "live music" },
    { ...film, time: "do 03:00" }, { ...film, time: "19:00-04:00" },
    { ...film, venueHours: saturdayOvernight }, { ...film, title: "Ponoćna projekcija filma" },
    { ...film, description: "DJ set posle filma" }, { ...film, eventType: "live music" },
    { ...film, eventType: "arts & culture", title: "Izložba i žurka" },
  ]) assert.equal(visibleAt(after("02:30"), event), true, JSON.stringify(event));
  assert.equal(visibleAt(late, { ...film, time: "21:00" }), false);
  assert.equal(visibleAt(late, { ...film, time: "21:01" }), true);
  for (const [dayKey, time, expiry] of [
    [date, "22:30", "02:30"], [date, "23:30", "03:30"], ["2026-10-18", "00:15", "04:15"],
  ]) {
    const event = { ...film, _id: "film", date: dayKey, time };
    const result = selectOutingEvents([event], getOutingView(Date.parse(after("02:15"))));
    assert.deepEqual(result.events, [event]);
    assert.equal(result.openNowStates.get("film"), "possible");
    assert.equal(result.refreshAt, Date.parse(after(expiry)));
    assert.equal(visibleAt(after(expiry), event), false);
  }
  const play = { date, venue: "Atelje 212", title: "Avgust u okrugu Osejdž", time: "22:30", venueHours: eventOnly };
  assert.equal(visibleAt(late, play), true);
  assert.equal(visibleAt(after("01:14"), play), true);
  assert.equal(visibleAt(after("01:15"), play), false, "Use the reviewed 165-minute running time at the correct host.");
  assert.equal(visibleAt(after("01:15"), { ...play, venueId: "another-host" }), true);
  assert.equal(visibleAt(after("01:15"), { ...play, time: "22:30-03:00" }), true);
  assert.equal(visibleAt(after("01:15"), { ...play, venueHours: alwaysOpen }), true);

  const at = time => date + "T" + time + ":00+02:00";
  for (const title of ["Krcko Oraščić", "Krcka Oraščića", "Крцка Орашчића"]) {
    const show = { date, venueId: "k177cby57143wkhs02n0q9d6rn896fff", time: "19:30", title };
    assert.equal(visibleAt(at("20:59"), show), true);
    assert.equal(visibleAt(at("21:00"), show), false);
    assert.equal(visibleAt(at("21:00"), { ...show, venue: "Narodno pozorište u Beogradu", venueId: undefined }), true);
  }
  const cinema = {
    ...film, venueId: "k176mtx7mdj88e3kcyxknmgx2d8md393", title: "BTS WORLD TOUR ‘ARIRANG’ IN JAKARTA",
    description: "Prenos koncerta", time: "18:00",
  };
  const screening = selectOutingEvents([cinema], getOutingView(Date.parse(at("21:00"))));
  assert.deepEqual(screening.events, [cinema]);
  assert.equal(screening.refreshAt, Date.parse(at("21:15")));
  assert.equal(visibleAt(at("21:15"), cinema), false, "The exact production has a published duration even for a concert film.");
  const parobrod = { ...film, venueId: "k1737pcxq0drd70881amjkswmx8mccvt", venueHours: eventOnly };
  for (const time of [undefined, "20:00"]) {
    const event = { ...parobrod, time };
    const result = selectOutingEvents([event], getOutingView(Date.parse(at("21:59"))));
    assert.deepEqual(result.events, [event]);
    assert.equal(result.refreshAt, Date.parse(at("22:00")));
    assert.equal(visibleAt(at("22:00"), event), false);
    assert.equal(visibleAt(at("22:00"), event, "all"), true);
  }
  for (const event of [
    { time: "21:45" }, { time: "22:30" }, { time: "20:00-03:00" }, { time: "do 03:00" },
    { time: "20:00", eventType: "live music" }, { time: "20:00", title: "Filmski maraton do zore" },
    { time: "20:00", venueId: "other-cinema" }, { time: "20:00", venueHours: alwaysOpen },
    { time: "21:01", title: "Oče naš" },
  ]) assert.equal(visibleAt(at("22:30"), { ...parobrod, ...event }), true, JSON.stringify(event));
  assert.equal(visibleAt("2026-10-18T22:30:00+02:00", { ...parobrod, date: "2026-10-18", time: "20:00" }), true,
    "Unspecified Sunday hours cannot close the venue.");
  const gallery = { date, venueId: "k172xcmnd3qw4jqgcswwwrykw5896new", title: "Izložba slika", time: "11:00" };
  assert.equal(visibleAt(at("16:00"), gallery), false);
  assert.equal(visibleAt(at("16:00"), { ...gallery, title: "Film u dvorani" }), true);
  const kc = { date, venueId: "k17c7vb4g90trweythhbbjhaxn8hxwtr", title: "Razgovor" };
  assert.equal(visibleAt(at("22:15"), kc), true);
  assert.equal(visibleAt("2026-10-16T22:15:00+02:00", { ...kc,date:"2026-10-16" }), false);
  assert.equal(visibleAt(after("02:05"), { ...kc, title:"Ноћна представа" }), true);
}
{
  const eventOnly = { hoursJson: JSON.stringify({ ...JSON.parse(venue([]).hoursJson), eventOnly: true }) };
  const date = "2026-12-29";
  const vinyl = { _id: "vinyl", date, venueId: "k17bp4t9435fgrfxkbpjb7ax3h897rjd", venueHours: eventOnly };
  const kvaka = { ...vinyl, _id: "kvaka", venueId: "k171tp54a7bcdnjmchb42cjca9897h0r", eventType: "live music" };
  const jkc = { ...kvaka, _id: "jkc", venueId: "k17fw12g0wc3s3yg5bk4vrnn0s897kst" };
  const at = time => date + "T" + time + ":00+01:00";
  const after = time => "2026-12-30T" + time + ":00+01:00";
  const before = selectOutingEvents([vinyl], getOutingView(Date.parse(at("21:00"))));
  assert.equal(before.events.length, 0);
  assert.equal(before.refreshAt, Date.parse(at("22:00")));
  assert.equal(visibleAt(at("22:00"), vinyl), true);
  const night = selectOutingEvents([vinyl, kvaka, jkc], getOutingView(Date.parse(after("02:00"))));
  assert.deepEqual(night.events, [vinyl]);
  assert.equal(night.refreshAt, Date.parse(after("04:00")));
  assert.equal(night.openNowStates.get("vinyl"), "possible");
  assert.equal(visibleAt(after("04:00"), vinyl), false);
  assert.equal(visibleAt(after("04:00"), { ...vinyl, venueId: "elsewhere", venue: "Vinyl" }), true);
  const merak = { ...vinyl, _id: "j571yxqmv696a9x2ys9j8yq6j18kntah" };
  assert.equal(visibleAt(after("02:59"), merak), true);
  assert.equal(visibleAt(after("03:00"), merak), false);
  assert.equal(visibleAt(after("03:00"), { ...merak, time: "22:00-05:00" }), true);
  assert.equal(visibleAt(at("14:00"), { ...vinyl, time: "13:00-16:00" }), true);
  assert.equal(visibleAt(at("14:00"), { ...vinyl, time: "do 16:00" }), true);
  assert.equal(visibleAt(at("22:30"), { ...vinyl, time: "23:00" }), false);
  for (const host of [vinyl, kvaka, jkc]) {
    assert.equal(visibleAt(after("05:00"), host, "all"), true);
    assert.equal(visibleAt(after("04:30"), { ...host, time: "do 05:00" }), true);
    assert.equal(visibleAt(after("04:30"), { ...host, time: "21:00-05:00" }), true);
    assert.equal(visibleAt(after("04:30"), { ...host, time: "21:00", displayTimeEnd: "05:00" }), true);
    assert.equal(visibleAt(after("02:00"), { ...host, time: "20:00", venueHours: undefined }), host === vinyl);
    assert.equal(visibleAt(after("02:00"), { ...host, time: "20:00", venueHours: venue([day(2, [], true)]) }), false);
    const poster = { ...host, time: "21:00", timeSource: "poster", timeStatus: "confirmed", timeEvidenceText: "21–05h" };
    assert.equal(visibleAt(after("04:30"), poster), true);
    assert.equal(visibleAt(after("05:00"), poster), false);
    for (const exception of [
      { timeEvidenceText: "22–05h" }, { timeEvidenceText: "21–05h / 22–06h" },
      { timeStatus: "inferred" }, { timeEvidenceKind: "doors_open_only" }, { time: "21:00-03:00" },
    ]) assert.equal(visibleAt(after("04:30"), { ...poster, ...exception }), false);
  }
  assert.equal(visibleAt(at("23:30"), kvaka), true);
  assert.equal(visibleAt(at("23:31"), kvaka), false, "Closing exactly at 01:00 fails the late cutoff.");
  assert.equal(visibleAt(after("02:30"), { ...kvaka, date: "2026-12-30", time: "02:00" }), true);
  for (const [dayKey, hour] of [["2026-12-28", 0], ["2026-12-31", 0], ["2027-01-01", 1], ["2027-01-02", 1], ["2027-01-03", 1]]) {
    const now = Date.parse(dayKey + "T22:00:00+01:00");
    for (const [host, expected] of [[jkc, hour], [kvaka, 1]]) {
      const filter = createOpenNowFilter(now, dayKey, now);
      assert.equal(filter.stateFor({ ...host, date: dayKey, time: "20:00" }), "possible");
      assert.equal(filter.nextChange, now + (2 + expected) * 3600000);
    }
  }
  for (const [nightDate, lastMinute, closing] of [
    ["2026-03-28", "2026-03-29T03:59:00+02:00", "2026-03-29T04:00:00+02:00"],
    ["2026-10-24", "2026-10-25T03:59:00+01:00", "2026-10-25T04:00:00+01:00"],
  ]) {
    assert.equal(visibleAt(lastMinute, { ...vinyl, date: nightDate }), true);
    assert.equal(visibleAt(closing, { ...vinyl, date: nightDate }), false);
  }
}
for (const time of [undefined, "TBD", "23:00", "09:00-21:00"]) {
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
  assert.equal(visibleAt("2026-10-17T23:31:00+02:00", { ...event, time: undefined }), true);
  assert.equal(isVenueOpenNow(venueHours, saturdayEvening), false);
  assert.equal(getOpenNowEventState(event, saturdayEvening), "possible",
    "Missing or contradictory venue evidence stays unknown even with a complete event range.");
  assert.equal(matchesOpenNowEvent(event, saturdayEvening), true,
    "Unknown venue hours remain visible for a relevant programme.");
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
  assert.equal(matchesOpenNowEvent({ date, time: "23:30-04:00", venueHours: dstOvernight }, Date.parse(instant)), expected,
    "Programme and venue hours span DST changes.");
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
const tuesdayEvent = { date: "2026-10-20", time: "23:00", venueHours: tuesdayVenue };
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
console.log("QA passed: venue-hours Open now, inclusive partial hours, exact end times, unknown/closed distinction, 24/7, outing rollover, overnight/split windows, cache consistency, and DST.");
