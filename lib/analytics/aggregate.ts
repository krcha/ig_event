import {
  ANALYTICS_TIMEZONE, bucketKey, getAnalyticsRange, shiftDay,
  type AnalyticsEvent, type AnalyticsGroup, type AnalyticsReport, type AnalyticsRow,
} from "./model";

const HOUR = 3_600_000;
const FIVE_MINUTES = 300_000;

function counts() {
  return { views: 0, clicks: 0, visitors: new Set<string>() };
}
type Counts = ReturnType<typeof counts>;
type Breakdown = Map<string, Counts>;

function count(row: Counts, event: AnalyticsEvent, clicksOnly = false) {
  if (event.kind === "pageview") row.views++;
  else row.clicks++;
  if (clicksOnly || event.kind === "pageview") row.visitors.add(event.visitorId);
}

function values(row: Counts) {
  return { views: row.views, clicks: row.clicks, visitors: row.visitors.size };
}

function period() {
  const totals = counts();
  const sessions = new Set<string>();
  const clicked = new Set<string>();
  return {
    add(event: AnalyticsEvent) {
      count(totals, event);
      if (event.kind === "pageview") sessions.add(event.sessionId);
      else clicked.add(event.visitorId);
    },
    result() {
      // A click may precede the visitor's first page view, even on another page of results.
      let clickers = 0;
      for (const visitor of clicked) if (totals.visitors.has(visitor)) clickers++;
      const visitors = totals.visitors.size;
      return { ...values(totals), sessions: sessions.size, clickers, conversion: visitors ? clickers / visitors * 100 : 0 };
    },
  };
}

function breakdown(key: (event: AnalyticsEvent) => string, clicksOnly = false) {
  const rows: Breakdown = new Map();
  return {
    add(event: AnalyticsEvent) {
      if (clicksOnly && event.kind !== "click") return;
      const name = key(event) || "Unknown";
      let row = rows.get(name);
      if (!row) rows.set(name, row = counts());
      count(row, event, clicksOnly);
    },
    result(): AnalyticsRow[] {
      return Array.from(rows, ([name, row]) => ({ name, ...values(row) }))
        .sort((a, b) => (clicksOnly ? b.clicks - a.clicks : b.views - a.views) || a.name.localeCompare(b.name));
    },
  };
}

export function createAnalyticsReport(start: string, end: string, group: AnalyticsGroup, now: number) {
  const range = getAnalyticsRange(start, end, group, now);
  const current = period();
  const previous = period();
  const buckets: Breakdown = new Map();
  // Belgrade's DST changes are on an hour boundary. Index by elapsed UTC hour
  // so the two fall-back hours stay distinct without formatting every event.
  const byHour: Counts[] = [];
  if (group === "hour") {
    for (let at = range.from; at < range.to; at += HOUR) {
      const row = counts();
      buckets.set(bucketKey(at, group), row);
      byHour.push(row);
    }
  } else {
    for (let day = start; day <= end; day = shiftDay(day, 1)) {
      const key = group === "day" ? day : day.slice(0, 7);
      if (!buckets.has(key)) buckets.set(key, counts());
    }
  }
  const activityStart = now - HOUR;
  const activity = Array.from({ length: 12 }, counts);
  const active = new Set<string>();
  const countries = breakdown(event => event.country);
  const devices = breakdown(event => event.device);
  const browsers = breakdown(event => event.browser);
  const operatingSystems = breakdown(event => event.os);
  const sources = breakdown(event => [event.source, event.medium, event.campaign].filter(Boolean).join(" / "));
  const pages = breakdown(event => event.path);
  const buttons = breakdown(event => event.target, true);
  const dimensions = [countries, devices, browsers, operatingSystems, sources, pages, buttons];

  return {
    range,
    add(events: AnalyticsEvent[]) {
      for (const event of events) {
        if (event.at >= now - FIVE_MINUTES) active.add(event.visitorId);
        if (event.at >= activityStart && event.at < now) {
          count(activity[Math.floor((event.at - activityStart) / FIVE_MINUTES)], event);
        }
        if (event.at >= range.previousFrom && event.at < range.previousTo) previous.add(event);
        if (event.at < range.from || event.at >= range.to) continue;
        current.add(event);
        const hour = Math.floor((event.at - range.from) / HOUR);
        const row = byHour[hour] ??= buckets.get(bucketKey(event.at, group))!;
        count(row, event);
        for (const dimension of dimensions) dimension.add(event);
      }
    },
    result(): AnalyticsReport {
      return {
        start, end, group, timezone: ANALYTICS_TIMEZONE, generatedAt: now,
        totals: current.result(), previous: previous.result(),
        series: Array.from(buckets, ([key, row]) => ({ key, ...values(row) })),
        activity: activity.map((row, index) => ({ key: String(activityStart + index * FIVE_MINUTES), ...values(row) })),
        activeVisitors: active.size,
        countries: countries.result(), devices: devices.result(), browsers: browsers.result(),
        operatingSystems: operatingSystems.result(), sources: sources.result(), pages: pages.result(), buttons: buttons.result(),
      };
    },
  };
}

export function buildAnalyticsReport(
  events: AnalyticsEvent[], start: string, end: string, group: AnalyticsGroup, now = Date.now(),
): AnalyticsReport {
  const report = createAnalyticsReport(start, end, group, now);
  report.add(events);
  return report.result();
}
