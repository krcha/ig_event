"use client";

import { ArrowLeft, Check, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale } from "@/i18n/client";
import { cleanHandle, validHandle, type Contact, type MyProfile, type PeoplePage, type PeopleView, type PublishedLibrary } from "@/lib/user-library/people";
import { planCopy } from "@/lib/user-library/plan-copy";
import { profileCopy } from "./profile-copy";
import { EventRows, VenueRows } from "./profile-library";
import styles from "./profile.module.css";

export async function profileRequest<T>(owner: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/user/people", {
    headers: { "content-type": "application/json", "x-profile-owner": owner },
    method: body ? "POST" : "GET", body: body && JSON.stringify(body), cache: "no-store",
    credentials: "same-origin", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error();
  return response.json();
}

type ProfileProps = {
  owner: string;
  profile: MyProfile | null;
  onUpdate: (next: MyProfile) => void;
};

export function EditProfile({ owner, profile, onUpdate, suggestion }: ProfileProps & { suggestion?: string }) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const p = planCopy(locale);
  const [handle, setHandle] = useState(profile?.handle ?? (suggestion && validHandle(cleanHandle(suggestion)) ? cleanHandle(suggestion) : ""));
  const [listed, setListed] = useState(profile?.listed ?? true);
  const [shareEvents, setEvents] = useState(profile?.shareEvents ?? false);
  const [shareVenues, setVenues] = useState(profile?.shareVenues ?? false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (busy) return;
    if (!validHandle(cleanHandle(handle))) return setError(t("invalid"));
    setBusy(true);
    try {
      const result = await profileRequest<{ profile: MyProfile } | { error: "taken" | "invalid" }>(owner,
        { action: "save", handle, listed, shareEvents, shareVenues });
      if ("error" in result) setError(t(result.error));
      else onUpdate(result.profile);
    } catch { setError(p.updateFailed); }
    finally { setBusy(false); }
  }
  return <form className={styles.editor} aria-busy={busy} onSubmit={event => { event.preventDefault(); void save(); }}>
    <fieldset disabled={busy}>
      <label htmlFor="profile-alias">{t("alias")}</label>
      <div className={styles.field}>@<input id="profile-alias" required maxLength={25} autoComplete="off" spellCheck={false}
        autoCapitalize="none" value={handle} onChange={event => { setHandle(event.target.value); setError(""); }} /></div>
      <h3>{t("privacy")}</h3>
      <label><input type="checkbox" checked={listed} onChange={event => setListed(event.target.checked)} />{t("visible")}</label>
      <p>{listed ? t("public") : t("hidden")}</p>
      {listed && <>
        <label><input type="checkbox" checked={shareVenues} onChange={event => setVenues(event.target.checked)} />{t("shareVenues")}</label>
        <label><input type="checkbox" checked={shareEvents} onChange={event => setEvents(event.target.checked)} />{t("shareEvents")}</label>
      </>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <button className={styles.primary} disabled={busy}>{busy ? "…" : t("save")}</button>
  </form>;
}

function PublishedLists({ owner, id }: { owner: string; id: string }) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const p = planCopy(locale);
  const [data, setData] = useState<PublishedLibrary | null>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    profileRequest<PublishedLibrary | null>(owner, { action: "library", id }, controller.signal).then(setData)
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [id, owner, retry]);
  if (error) return <button onClick={() => setRetry(r => r + 1)} className={styles.link}>{p.retry}</button>;
  if (data === undefined) return <div className={styles.skeleton} aria-busy="true" />;
  if (!data?.events && !data?.venues) return <p className={styles.hint}>{t("private")}</p>;
  return <>
    {data.events && <><h3>{t("upcoming")}</h3>{data.events.length ? <EventRows events={data.events}/> : <p>{p.emptyEvents}</p>}</>}
    {data.venues && <><h3>{t("venues")}</h3>{data.venues.length ? <VenueRows venues={data.venues}/> : <p>{p.emptyPlaces}</p>}</>}
  </>;
}

export function People({ owner, profile, onUpdate, view, onView, onEdit }: ProfileProps & {
  view: PeopleView; onView: (view: PeopleView) => void; onEdit: () => void;
}) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const p = planCopy(locale);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [page, setPage] = useState<PeoplePage>({ people: [], cursor: null });
  const [cursor, setCursor] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState("");
  const [error, setError] = useState(false);
  const term = view === "search" ? cleanHandle(query) : "";
  const hint = view === "search" && term.length < 2;
  const enabled = Boolean(profile);
  useEffect(() => {
    setSelected("");
    setFailed(false);
    if (!cursor) setPage({ people: [], cursor: null });
    if (!enabled || hint) { setPending(false); return; }
    const controller = new AbortController();
    setPending(true);
    const timer = setTimeout(() => {
      profileRequest<PeoplePage>(owner, { action: "people", term, view, cursor }, controller.signal)
        .then(result => {
          if (!controller.signal.aborted) setPage(prev => cursor ? { people: [...prev.people, ...result.people], cursor: result.cursor } : result);
        }).catch(() => { if (!controller.signal.aborted) setFailed(true); })
        .finally(() => { if (!controller.signal.aborted) setPending(false); });
    }, term && !cursor ? 250 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [owner, enabled, hint, view, term, cursor, attempt]);
  async function toggle(row: Contact) {
    if (saving) return;
    setSaving(row.id);
    setError(false);
    try {
      const result = await profileRequest<{ profile: MyProfile }>(owner, { action: "follow", id: row.id, follow: !row.following });
      setPage(prev => ({ ...prev, people: prev.people.map(person => person.id === row.id ? { ...person, following: !row.following } : person) }));
      onUpdate(result.profile);
    } catch { setError(true); }
    finally { setSaving(""); }
  }
  const current = page.people.find(row => row.id === selected);
  return <section className={styles.people}>
    {!profile?.listed && <div className={styles.hint}>
      <p>{t("enable")}</p><button className={styles.link} onClick={onEdit}>{t("edit")}</button>
    </div>}
    {profile && <>
      {current ? <button className={styles.link} onClick={() => setSelected("")}><ArrowLeft size={16}/>{t("back")}</button> :
        <div className={styles.views}>{(["search", "followers", "following"] as const).map(value =>
          <button key={value} aria-pressed={view === value} onClick={() => { setCursor(null); onView(value); }}>{t(value)}</button>)}</div>}
      {view === "search" && !current && <label className={styles.field}>
        <Search size={18}/><input type="search" aria-label={t("search")} placeholder={"@" + t("alias").toLocaleLowerCase()}
          autoCapitalize="none" spellCheck={false} value={query} maxLength={25}
          onChange={event => { setCursor(null); setQuery(event.target.value); }} />
      </label>}
      {error && <p role="alert">{p.updateFailed}</p>}
      {hint ? <p className={styles.hint}>{t("hint")}</p> : <div aria-live="polite">
        {(current ? [current] : page.people).map(row => <div key={row.id} className={styles.row}>
          <button className={styles.item} disabled={Boolean(current)} onClick={() => setSelected(row.id)}>
            <span className={styles.initial} aria-hidden>{row.handle.slice(0, 2).toUpperCase()}</span>
            <span className={styles.description}><strong>@{row.handle}</strong>{row.following && row.followsMe && <span>{t("mutual")}</span>}</span>
          </button>
          {(row.following || (row.listed && profile.listed)) && <button
            className={row.following ? styles.secondary : styles.primary}
            disabled={Boolean(saving)} aria-pressed={row.following}
            aria-label={t(row.following ? "unfollow" : "follow") + " @" + row.handle}
            onClick={() => void toggle(row)}>{saving === row.id ? "…" : row.following ? <><Check size={15}/>{t("following")}</> : t("follow")}</button>}
        </div>)}
        {current && <PublishedLists owner={owner} id={current.id} />}
        {pending && <div className={styles.skeleton} aria-busy="true"/>}
        {!pending && !failed && !page.people.length && <p className={styles.hint}>{p.emptySearch}</p>}
        {!current && !pending && !failed && page.cursor && <button className={styles.link} onClick={() => setCursor(page.cursor)}>{t("more")}</button>}
        {failed && <button className={styles.link} onClick={() => setAttempt(n => n + 1)}>{p.retry}</button>}
      </div>}
    </>}
  </section>;
}
