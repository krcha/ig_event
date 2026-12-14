import { ExternalLink, Phone, Ticket } from "lucide-react";
import type { Locale } from "@/i18n/config";
import { visitText, type describeVisit } from "@/lib/events/visit-presentation";
import type { VisitorDetails } from "@/lib/events/visitor-details";

export function EventVisitTerms({
  details, locale, post, rows,
}: {
  details?: VisitorDetails;
  locale: Locale;
  post?: string;
  rows: ReturnType<typeof describeVisit>["rows"];
}) {
  const dmPost = details?.bookingDm && post && /^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel)\/[\w-]+\/?$/u.test(post)
    ? post : undefined;
  const hasContact = details?.phone || details?.bookingUrl || dmPost;
  if (!rows.length && !hasContact) return null;
  return (
    <section data-event-visit-terms="true" className="min-w-0 rounded-[1rem] border border-border/75 bg-white/[0.025] px-3 py-3 text-sm">
      <h2 className="flex items-center gap-2 font-semibold">
        <Ticket aria-hidden className="h-4 w-4 text-primary" />{visitText(locale, "heading")}
      </h2>
      {rows.length ? (
        <dl className="mt-2 grid gap-1.5">
          {rows.map((row, index) => (
            <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2 [overflow-wrap:anywhere]">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {hasContact ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {details?.phone ? (
            <a className="button-secondary flex-wrap gap-2 text-sm" href={"tel:" + details.phone}>
              <Phone aria-hidden className="h-4 w-4" />{visitText(locale, "reservations")} <span dir="ltr">{details.phone}</span>
            </a>
          ) : null}
          {details?.bookingUrl ? (
            <a className="button-secondary gap-2 text-sm" href={details.bookingUrl} target="_blank" rel="nofollow noopener noreferrer">
              {visitText(locale, "bookOnline")}<ExternalLink aria-hidden className="h-4 w-4" />
            </a>
          ) : null}
          {dmPost ? (
            <a className="button-secondary gap-2 text-sm" href={dmPost} target="_blank" rel="nofollow noopener noreferrer">
              {visitText(locale, "bookDm")}<ExternalLink aria-hidden className="h-4 w-4" />
            </a>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
