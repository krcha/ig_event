"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ChevronDown, ChevronUp, MapPin, ImageOff, Instagram, LoaderCircle, X } from "lucide-react";
import { SaveEventButton } from "@/components/events/save-event-button";
import { GoogleWalkButton } from "@/components/travel/google-walk-button";
import { YandexTaxiButton } from "@/components/travel/yandex-taxi-button";
import { PublicDate, LocalizedElement, LocalizedLink as Link, PublicText } from "@/components/i18n/public-text";
import { ResponsiveEventImage } from "@/components/events/responsive-event-image";
import type { PublicEventPostPreview } from "@/lib/events/public-event-post";
import styles from "./event-poster-dialog.module.css";

export type PosterEvent = {
  eventId: string;
  title: string;
  venue?: string;
  venueId?: string;
  venueLatitude?: number | null;
  venueLongitude?: number | null;
  date?: string;
  time?: string;
  snapshot?: unknown;
};

export default function EventPosterDialog({ eventId, title, venue, venueId, date, time, snapshot, venueLatitude, venueLongitude,
  imageUrl, post, error, onRetry, returnFocus, onClose }: PosterEvent & {
  imageUrl: string | null;
  post: PublicEventPostPreview | null;
  error: string | null;
  onRetry: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const caption = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const captionId = useId();
  useEffect(() => {
    const element = caption.current;
    if (!element || expanded) return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, post]);
  const [imageReady, setImageReady] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    const opener = returnFocus.current ?? (document.activeElement instanceof HTMLButtonElement ? document.activeElement : null);
    const rowTrigger = opener?.closest("[data-calendar-event-preview-row]")?.querySelector<HTMLButtonElement>("[data-calendar-event-preview-toggle]");
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    element?.showModal();
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      element?.close();
      document.body.style.overflow = previousOverflow;
      (opener?.isConnected ? opener : rowTrigger)?.focus({ preventScroll: true });
    };
  }, [returnFocus]);
  function closeDialog() { dialog.current?.close(); onClose(); }
  function keepModalFocus(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key === "Escape") { event.stopPropagation(); return; }
    if (event.key !== "Tab") return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])")]
      .filter(element => element.getClientRects().length > 0);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first && last) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last && first) { event.preventDefault(); first.focus(); }
  }
  return <dialog aria-labelledby={titleId} className={styles.dialog} data-event-poster-dialog={eventId} ref={dialog}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); closeDialog(); }}
    onClose={event => { if (!event.currentTarget.open) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) closeDialog(); }}
    onKeyDown={keepModalFocus}>
    <header className={styles.header}>
      <div>
        <h2 id={titleId}>{title}</h2>
        {venue && <div className={styles.venue}><MapPin size={14} aria-hidden="true" />
          {venueId ? <Link href={`/venues/${venueId}`} prefetch={false} onClick={onClose}>{venue}</Link> : <span>{venue}</span>}
        </div>}
        {date && <p className={styles.date}><PublicDate value={date} options={{ weekday: "short", day: "numeric", month: "short" }} />
          {time && <> · <PublicText text={time} /></>}</p>}
      </div>
      <LocalizedElement as="button" aria-label="Zatvori detalje" className={styles.close} onClick={closeDialog} ref={closeButton} type="button"><X aria-hidden="true" className="h-5 w-5" /></LocalizedElement>
    </header>
    <div className={styles.content} data-expanded={expanded}>
      <div className={styles.media}>
        {imageUrl && !imageFailed ? <>
          {!imageReady ? <div className={styles.imageStatus} role="status"><LoaderCircle aria-hidden="true" className="h-5 w-5 motion-safe:animate-spin" /><span className="sr-only"><PublicText text="Loading post image" /></span></div> : null}
          <ResponsiveEventImage alt={title} className={styles.poster} decoding="async" fill
            onError={() => setImageFailed(true)} onLoad={() => setImageReady(true)} priority
            sizes="(min-width: 1024px) 600px, (min-width: 768px) 60vw, calc(100vw - 24px)" src={imageUrl} />
        </> : <div className={styles.imageStatus}><ImageOff aria-hidden="true" className="h-6 w-6" /><p><PublicText text="The original image is unavailable." /></p>
          {imageFailed ? <button className="button-secondary" onClick={() => { setImageFailed(false); setImageReady(false); }} type="button"><PublicText text="Retry image" /></button> : null}</div>}
      </div>
      <div className={styles.description}>
        {post ? <div className={styles.copy}>
          <p className="sr-only"><PublicText text={post.captionSource === "instagram" ? "Original caption" : "Event description"} /></p>
          <p ref={caption} id={captionId} tabIndex={expanded ? 0 : undefined} className={styles.caption} data-calendar-full-caption-source={post.captionSource ?? "missing"} lang="und">{post.caption || <PublicText text="The original caption is unavailable. You can view the source on Instagram." />}</p>
          {(overflows || expanded) && <button className={styles.more} type="button" aria-expanded={expanded}
            aria-controls={captionId} onClick={() => setExpanded(value => !value)}>
            <PublicText text={expanded ? "show less" : "read more"} />
            {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronUp size={15} aria-hidden="true" />}
          </button>}
        </div> : error ? <div role="alert"><p className={styles.caption}><PublicText text={error} /></p><button className="button-secondary mt-3" onClick={onRetry} type="button"><PublicText text="Try again" /></button></div>
          : <p role="status" className={styles.caption}><PublicText text="Loading original caption..." /></p>}
        <div className={styles.actions}>
          {post?.instagramPostUrl ? <LocalizedElement as="a" className={styles.instagram} href={post.instagramPostUrl} rel="noopener noreferrer" target="_blank"><Instagram aria-hidden="true" className="h-4 w-4" /><span><PublicText text="Instagram" /></span></LocalizedElement> : null}
          {typeof venueLatitude === "number" && typeof venueLongitude === "number" &&
            <GoogleWalkButton latitude={venueLatitude} longitude={venueLongitude} venueName={venue} />}
          {date && venue && <SaveEventButton className={styles.save} eventId={eventId} eventTitle={title} variant="icon"
            event={snapshot ?? { _id: eventId, title, date, displayTimeLabel: time, venue, venueId, venueLatitude, venueLongitude }} />}
          {typeof venueLatitude === "number" && typeof venueLongitude === "number" &&
            <YandexTaxiButton className={styles.taxi} latitude={venueLatitude} longitude={venueLongitude} venueName={venue} />}
        </div>
      </div>
    </div>
  </dialog>;
}
