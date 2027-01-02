"use client";

import { use, useEffect, useRef, useState } from "react";
import { type summarizeTravelTimings } from "@/lib/analytics/travel-metrics";
import styles from "./analytics.module.css";

const names = { places: "First venue", programmes: "Programme ready", reference: "Comparison title", recommendations: "Comparison results", pick: "First suggestion", guideFirst: "First pick · legacy taps", guideOther: "Alternative · legacy taps", another: "Another place", empty: "No eligible place", like: "Discover · saved", skip: "Discover · skipped",
  choiceReady: "Choices with a suggestion", choiceEmpty: "Choices with no eligible place",
  firstTap: "Time to first route or taxi tap", firstRoute: "First suggestion · route ready",
  otherRoute: "Alternative · route ready", morePlaces: "Another place · taps",
  taxiIntent: "Opened taxi link", streetRoute: "Street route requests", routeRejected: "Route no longer eligible" };
type Rows = ReturnType<typeof summarizeTravelTimings>;
export type InitialTravel = Promise<Rows | null>;

function Outcomes({ rows }: { rows: Rows }) {
  const count = (stage: Rows[number]["stage"]) => rows.find(row => row.stage === stage)?.samples ?? 0;
  const shown = count("choiceReady");
  const empty = count("choiceEmpty");
  const ratio = (n: number, total: number) => total ? (100 * n / total).toFixed(1) + "%" : "—";
  return <p className={styles.footnote}>
    {shown + empty} choices · First suggestion route ready {ratio(count("firstRoute"),shown)} of nonempty choices ·
    Empty {ratio(empty,shown + empty)} · Another place taps per nonempty choice {shown ? (count("morePlaces") / shown).toFixed(2) : "—"}.
    Each choice starts with a mood selection. A route confirms directions only. Taxi links do not confirm a ride.
  </p>;
}

export function TravelMetrics({ start, end, refresh, initial }: { start: string; end: string; refresh: number; initial?: InitialTravel }) {
  const rows = initial ? use(initial) : null;
  const [data, setData] = useState<Rows | "error" | null>(rows);
  const seed = useRef(rows ? { start, end } : null);
  const tooLong = Date.parse(end) - Date.parse(start) > 30 * 86_400_000;
  useEffect(() => {
    if (tooLong) return;
    if (seed.current?.start === start && seed.current.end === end && !refresh) return;
    seed.current = null;
    const controller = new AbortController();
    setData(null);
    void fetch("/api/admin/analytics?" + new URLSearchParams({ view: "travel", start, end }), { signal: controller.signal, cache: "no-store" })
      .then(async r => {
        if (!r.ok) throw new Error("Travel metrics unavailable");
        const rows: Rows = await r.json();
        if (!controller.signal.aborted) setData(rows);
      }).catch(() => { if (!controller.signal.aborted) setData("error"); });
    return () => controller.abort();
  }, [start, end, refresh, tooLong]);
  return <section className={styles.panel}>
    <div className={styles.panelHeading}><h2>Where next? · Mobile performance</h2></div>
    {tooLong ? <p>Select up to 31 days for mobile timings.</p>
      : data === "error" ? <p>Mobile timings could not be loaded.</p>
      : !data ? <p role="status">Loading mobile timings…</p>
      : <><Outcomes rows={data}/><div className={styles.tableScroll}><table className={styles.table}>
        <thead><tr><th scope="col">Stage</th><th scope="col">p75</th><th scope="col">Ready samples</th><th scope="col">Errors</th><th scope="col">Retries</th></tr></thead>
        <tbody>{data.map(row => <tr key={row.stage}><th scope="row">{names[row.stage]}</th>
          <td>{["like","skip","another","morePlaces","routeRejected"].includes(row.stage) ? "—" : row.overflow ? ">120 s" : row.p75Ms === null ? "—" : `${row.p75Ms / 1000} s`}</td>
          <td>{row.samples}</td><td>{row.errors}</td><td>{row.retries}</td></tr>)}</tbody>
      </table></div></>}
    <p className={styles.footnote}>Venue and programme timings start when location is available. Comparison timings start at navigation. p75 is rounded up to 250 ms.</p>
  </section>;
}
