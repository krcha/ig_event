"use client";

import { useId, useState, type ReactNode } from "react";
import { CalendarDays, Check, Clock3, Grid3X3, Info, Share2 } from "lucide-react";
import { LocalizedElement, PublicText } from "@/components/i18n/public-text";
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

export function VenueContent({ posts, schedule, about, hours, address }: {
  posts: ReactNode; schedule: ReactNode; about: ReactNode; hours?: ReactNode; address: ReactNode;
}) {
  const [active, select] = useState<typeof tabs[number]["key"]>("posts");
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
  </>;
}
