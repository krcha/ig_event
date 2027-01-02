"use client";

import { ExternalLink } from "lucide-react";
import { useMemo, useState } from "react";
import { parseDateKeyToUtcNoon } from "@/lib/events/nightlife-date";
import { programmeDays, programmeReasonLabel, type ProgrammePage } from "@/lib/events/programme-queue";

const format = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", weekday: "short", timeZone: "Europe/Belgrade",
});

function label(day: string) {
  const date = parseDateKeyToUtcNoon(day);
  return date && date.toISOString().slice(0, 10) === day ? format.format(date) : "Date needs checking";
}

export function ProgrammeQueue({ day, initial, loadPageAction }: {
  day: string;
  initial: ProgrammePage | null;
  loadPageAction: (cursor?: string) => Promise<ProgrammePage | null>;
}) {
  const [page, setPage] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(!initial);
  const groups = useMemo(() => programmeDays(page?.rows ?? [], day), [day, page]);
  const next = page?.next;
  const count = groups.reduce((sum, group) => sum + group.sources.size, 0);
  const priority = groups.reduce((sum, group) => sum + (group.priority ? group.sources.size : 0), 0);

  async function more() {
    if (loading || next === null) return;
    setLoading(true);
    setError(false);
    try {
      const loaded = await loadPageAction(next);
      if (!loaded || loaded.next === next) throw new Error();
      setPage({ rows: [...(page?.rows ?? []), ...loaded.rows], next: loaded.next });
    } catch { setError(true); }
    finally { setLoading(false); }
  }

  return (
    <div className="space-y-5" aria-busy={loading}>
      <p className="text-sm font-medium" role="status">
        {label(day)} onwards · {count} source groups loaded · {priority} in the next 7 days
      </p>
      {groups.map(group => (
        <section key={group.day} className="space-y-2">
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">
            {label(group.day)}
            {group.priority ? <span className="app-chip text-primary">{group.day === day ? "Today" : "Next 7 days"}</span> : null}
          </h2>
          {[...group.sources.values()].map(source => (
            <article key={source.key} className="divide-y divide-border rounded-xl border border-border bg-card px-4">
              <header className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 text-sm">
                <span className="text-muted-foreground">{source.handle ? "Posted by @" + source.handle : "Publisher unavailable"}</span>
                {source.url ? (
                  <a className="inline-flex min-h-11 items-center gap-1 font-medium text-primary underline underline-offset-4"
                    href={source.url} target="_blank" rel="noopener noreferrer">
                    Original post <ExternalLink aria-hidden="true" className="h-4 w-4" />
                  </a>
                ) : <span className="text-muted-foreground">Post link unavailable</span>}
              </header>
              {source.listings.map(row => (
                <div key={JSON.stringify([row.id, row.reason, row.detail])} className="space-y-1 break-words py-3">
                  <h3 className="font-semibold">{row.title}</h3>
                  {row.venue ? (
                    <p className="text-sm">
                      <span className="text-muted-foreground">{row.reason === "venue_unresolved" || row.reason === "venue_ambiguous" ? "Proposed venue" : "Venue"} · </span>
                      {row.venue}
                    </p>
                  ) : <p className="text-sm text-muted-foreground">Venue missing from this listing</p>}
                  {row.summary ? <p className="text-sm">{row.summary}</p> : null}
                  <p className="text-sm font-medium text-primary">{programmeReasonLabel(row.reason)}</p>
                  {row.detail ? <p dir="auto" className="whitespace-pre-wrap border-l-2 border-border pl-3 text-sm leading-6 text-muted-foreground">{row.detail}</p> : null}
                </div>
              ))}
            </article>
          ))}
        </section>
      ))}
      {error ? <p role="alert">Could not load this page. Previously loaded results may be incomplete.</p> : null}
      {!loading && !error && !count ? <p>{next ? "No matches on the pages checked so far." : "No matches found."}</p> : null}
      {next !== null ? (
        <button className="button-secondary min-h-11" type="button" disabled={loading} onClick={more}>
          {loading ? "Loading…" : error ? "Try again" : "Load more"}
        </button>
      ) : null}
    </div>
  );
}
