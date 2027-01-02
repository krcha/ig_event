"use client";

import { useId, useState, useTransition, type ReactNode } from "react";
import { CalendarDays, Check, ChevronDown, Clock3, Grid3X3, Info, Share2 } from "lucide-react";
import { LocalizedElement, PublicText, useLocalizedRouter } from "@/components/i18n/public-text";
import styles from "./venue-profile.module.css";

export function VenueShare({ name }: { name: string }) {
  const [status, setStatus] = useState<"ready" | "copied" | "manual">("ready");
  async function share() {
    const url = window.location.origin + window.location.pathname;
    if (navigator.share) {
      try { await navigator.share({ title: name, url }); return; }
      catch (error) { if (error instanceof DOMException && error.name === "AbortError") return; }
    }
    try {
      await navigator.clipboard.writeText(url);
      setStatus("copied");
      window.setTimeout(() => setStatus("ready"), 2500);
    } catch { setStatus("manual"); }
  }

  return <div className={styles.share}>
    {status === "manual" ? <input readOnly autoFocus aria-label={name} value={window.location.origin + window.location.pathname}
      onFocus={event => event.currentTarget.select()} onBlur={() => setStatus("ready")} /> : null}
    <LocalizedElement as="button" type="button" aria-label="Share" onClick={share}>
      {status === "copied" ? <Check size={18} aria-hidden="true" /> : <Share2 size={18} aria-hidden="true" />}
    </LocalizedElement>
  </div>;
}

const tabs = [
  { key: "posts", title: "Posts", Icon: Grid3X3 },
  { key: "schedule", title: "Program", Icon: CalendarDays },
  { key: "about", title: "O mestu", Icon: Info },
] as const;

export function VenueContent({ posts, schedule, about, hours, address, morePosts, moreSchedule }: {
  posts: ReactNode; schedule: ReactNode; about: ReactNode; hours?: ReactNode; address: ReactNode;
  morePosts: boolean; moreSchedule: boolean;
}) {
  const [active, select] = useState<typeof tabs[number]["key"]>("posts");
  const router = useLocalizedRouter();
  const [pending, startTransition] = useTransition();
  const more = active === "posts" ? morePosts : active === "schedule" && moreSchedule;
  function showAll() {
    const url = new URL(window.location.href);
    url.searchParams.set("show", "all");
    startTransition(() => router.replace(url.pathname + url.search + url.hash, { scroll: false }));
  }
  const prefix = useId();
  return <>
    <div className={styles.facts}>
      {address}
      {hours && <button type="button" aria-controls={prefix + "about"} aria-expanded={active === "about"}
        onClick={() => select(active === "about" ? "posts" : "about")}>
        <Clock3 size={15} aria-hidden="true" />{hours}
      </button>}
    </div>
    <div className={styles.tabs} role="group">
      {tabs.map(({ key, title, Icon }) => <button key={key} type="button" aria-pressed={active === key}
        aria-controls={prefix + key} onClick={() => select(key)}>
        <Icon aria-hidden="true" size={16} /><PublicText text={title} />
      </button>)}
    </div>
    {tabs.map(({ key }) => <div id={prefix + key} key={key} hidden={key !== active}>
      {key === active ? { posts, schedule, about }[key] : null}
    </div>)}
    {more && <button type="button" className={styles.more} aria-controls={prefix + active}
      onClick={showAll} disabled={pending} aria-busy={pending}>
      {pending ? <PublicText text={active === "posts" ? "Loading more posts…" : "Učitavanje događaja"} />
        : <><PublicText text="Prikaži sve" /><ChevronDown size={16} aria-hidden="true" /></>}
    </button>}
  </>;
}
