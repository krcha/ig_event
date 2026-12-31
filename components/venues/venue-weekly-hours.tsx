import { LocalizedElement, PublicDate, PublicText, PublicWeekday } from "@/components/i18n/public-text";
import {
  BELGRADE_TIMEZONE,
  formatVenueHoursWindow,
  getVenueOperatingStatus,
  parseVenueHoursJson,
  type VenueHoursSource,
} from "@/lib/venues/venue-hours-cache";
import { cn } from "@/lib/utils";

const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const SOURCE_LABELS: Partial<Record<VenueHoursSource, string>> = {
  google: "Hours via Google",
  manual: "Hours set manually",
  osm: "Hours via OpenStreetMap",
};

type VenueWeeklyHoursProps = {
  className?: string;
  hoursJson: string | null | undefined;
  hoursSource?: VenueHoursSource | null;
};

export function VenueWeeklyHours({ className, hoursJson, hoursSource }: VenueWeeklyHoursProps) {
  const parsed = parseVenueHoursJson(hoursJson);
  const operatingStatus = getVenueOperatingStatus(parsed);
  const matched = parsed && parsed.source !== "none" && (!hoursSource || parsed.source === hoursSource) &&
    parsed.timezone === BELGRADE_TIMEZONE;
  const hasWeeklySchedule = matched && (parsed.seasons || parsed.weekly.some((day) => day.closed || day.windows.length > 0));
  if (!parsed || (!operatingStatus && !hasWeeklySchedule && !(matched && parsed.eventOnly))) {
    return null;
  }

  const proof = parsed.raw?.operatingStatus;
  const proofSourceUrls = operatingStatus && typeof proof === "object" && proof !== null &&
    "sourceUrls" in proof && Array.isArray(proof.sourceUrls)
    ? [...new Set(proof.sourceUrls.filter((url): url is string => typeof url === "string"))]
    : [];
  const attribution = SOURCE_LABELS[parsed.source];
  const sourceUrls = [...new Set([
    ...(Array.isArray(parsed.raw?.sourceUrls) ? parsed.raw.sourceUrls : []),
    ...(Array.isArray(parsed.raw?.evidenceUrls) ? parsed.raw.evidenceUrls : []),
  ].filter((value): value is string => typeof value === "string" && /^https?:\/\//i.test(value)))];

  return (
    <section className={cn("rounded-xl border border-border/70 bg-white/[0.02] p-4", className)}>
      <h3 className="text-sm font-medium text-foreground"><PublicText text={"Hours"} /></h3>
      {operatingStatus ? (
        <div className="mt-3 rounded-lg border border-amber-400/25 bg-amber-400/5 p-3">
          <p className="text-sm font-medium text-[color:var(--warning)]">
            <PublicText text={operatingStatus === "needs_review"
              ? "Hours need confirmation"
              : operatingStatus === "temporarily_closed"
                ? "Temporarily closed"
                : "Permanently closed"} />
          </p>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {proofSourceUrls.map((url, index) => (
              <LocalizedElement as="a" className="underline underline-offset-2 hover:text-foreground" href={url} key={url} rel="noopener noreferrer" target="_blank">
                <PublicText text={proofSourceUrls.length === 1 ? "Status source" : `Status source ${index + 1}`} />
              </LocalizedElement>
            ))}
          </p>
        </div>
      ) : null}
      {matched && parsed.eventOnly && !operatingStatus ? (
        <p className="mt-2 text-sm text-muted-foreground"><PublicText text="Open during scheduled events" /></p>
      ) : null}
      {hasWeeklySchedule ? (
        <>
          {operatingStatus ? <h4 className="mt-4 text-xs font-medium text-muted-foreground"><PublicText text={"Regular weekly schedule"} /></h4> : null}
          {(parsed.seasons ?? [{ from: 0, through: 0, weekly: parsed.weekly }]).map(({ from, through, weekly }) => (
            <div key={from}>
              {from ? (
                <h4 className="mt-4 text-sm font-medium">
                  <PublicText text="Seasonal hours" /> · <PublicDate value={new Date(Date.UTC(2026, from - 1, 15))} options={{ month: "long" }} />
                  {from !== through ? <> – <PublicDate value={new Date(Date.UTC(2026, through - 1, 15))} options={{ month: "long" }} /></> : null}
                </h4>
              ) : null}
              <dl className={cn(operatingStatus ? "mt-2" : "mt-3", "space-y-1.5")}>
                {DISPLAY_ORDER.map((dayIndex) => {
                  const day = weekly.find(row => row.day === dayIndex);
                  const isClosed = day?.closed === true;
                  const isUnknown = !day || (!isClosed && day.windows.length === 0);
                  return (
                    <div key={dayIndex} className="flex items-baseline justify-between gap-4 text-sm">
                      <dt className="text-muted-foreground"><PublicWeekday day={dayIndex} /></dt>
                      <dd className={cn("text-right tabular-nums", (isClosed || isUnknown) && "text-muted-foreground/70")}>
                        <PublicText text={isClosed
                          ? "Closed"
                          : isUnknown
                            ? "Not available"
                            : day.windows.map((window) => formatVenueHoursWindow(window)).join(", ")} />
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          ))}
          {parsed.source === "manual" && sourceUrls.length > 0 ? (
            <p className="mt-3 text-xs text-muted-foreground/80"><PublicText text={attribution} /></p>
          ) : null}
          {sourceUrls.length > 0 ? (
            <p className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground/80">
              {sourceUrls.map((url, index) => (
                <LocalizedElement as="a" className="underline underline-offset-2 hover:text-foreground" href={url} key={url} rel="noopener noreferrer" target="_blank">
                  <PublicText text={sourceUrls.length === 1 ? "Hours source" : `Hours source ${index + 1}`} />
                </LocalizedElement>
              ))}
            </p>
          ) : attribution ? <p className="mt-3 text-xs text-muted-foreground/80"><PublicText text={attribution} /></p> : null}
        </>
      ) : null}
    </section>
  );
}
