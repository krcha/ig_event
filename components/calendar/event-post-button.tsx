"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { LocalizedElement } from "@/components/i18n/public-text";
import type { PublicEventPostPreview } from "@/lib/events/public-event-post";
import EventPosterDialog, { type PosterEvent } from "./event-poster-dialog";

export function EventPostButton({ children, className, "aria-label": label, ...event }: PosterEvent & {
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <LocalizedElement as="button" type="button" ref={trigger} className={className} aria-haspopup="dialog"
      aria-label={label} data-post-trigger={event.eventId} onClick={() => setOpen(true)}>{children}</LocalizedElement>
    {open && <EventPostViewer key={event.eventId} {...event} returnFocus={trigger} onClose={() => setOpen(false)} />}
  </>;
}

export function EventPostViewer({ returnFocus, onClose, ...event }: PosterEvent & {
  returnFocus?: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const [post, setPost] = useState<PublicEventPostPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, retry] = useState(0);
  const opener = useRef<HTMLButtonElement>(null);
  const { eventId } = event;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/post`, { cache: "no-store", signal });
      if (!response.ok) throw Error();
      const data = await response.json() as PublicEventPostPreview;
      if (data.eventId !== eventId) throw Error();
      if (!signal.aborted) setPost(data);
    }
    void load().catch(() => { if (!signal.aborted) setError("The post could not be loaded."); });
    return () => controller.abort();
  }, [eventId, attempt]);

  return <EventPosterDialog {...event} venue={event.venue || post?.venue} post={post} error={error}
    venueLatitude={post?.venueLatitude ?? event.venueLatitude} venueLongitude={post?.venueLongitude ?? event.venueLongitude}
    imageUrl={post ? post.imageUrl : `/api/discover/images/${encodeURIComponent(eventId)}`}
    returnFocus={returnFocus ?? opener} onClose={onClose} onRetry={() => { setError(null); retry(value => value + 1); }} />;
}
