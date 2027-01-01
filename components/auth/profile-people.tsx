"use client";

import { Check, UserRound } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "@/i18n/client";
import { cleanHandle, validHandle, type Contact, type MyProfile, type PublishedLibrary } from "@/lib/user-library/people";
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

export type PersonalDetails = {
  bio: string;
  hasImage: boolean;
  avatar: (preview?: string) => ReactNode;
  changeBio: (bio: string) => Promise<void>;
  changePhoto: (file: File | null) => Promise<void>;
};
export const OwnProfile = createContext<(PersonalDetails & {
  finish: () => void;
  sync: (next: MyProfile) => void;
}) | null>(null);

// Upload only the square shown in the preview. Re-encoding discards location
// metadata, strips the original file name and keeps the upload small.
async function preparePhoto(file: File) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 10_000_000) throw Error();
  const image = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const size = Math.min(image.width, image.height);
  const side = Math.min(size, 512);
  canvas.width = canvas.height = side;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx || !size) throw Error();
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, side, side);
    ctx.drawImage(image, (image.width-size)/2, (image.height-size)/2, size, size, 0, 0, side, side);
  } finally { image.close(); }
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
    value => value ? resolve(value) : reject(new Error()), "image/jpeg", .88));
  return { preview: canvas.toDataURL("image/jpeg", .88), file: new File([blob], "avatar.jpg", { type: blob.type }) };
}

export function EditProfile({ owner, profile, onUpdate, suggestion }: ProfileProps & { suggestion?: string }) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const personal = useContext(OwnProfile);
  const picker = useRef<HTMLInputElement>(null);
  const [bio, setBio] = useState(personal?.bio ?? "");
  const [photo, setPhoto] = useState<Awaited<ReturnType<typeof preparePhoto>> | null>();
  const [handle, setHandle] = useState(profile?.handle ?? (suggestion && validHandle(cleanHandle(suggestion)) ? cleanHandle(suggestion) : ""));
  const [listed, setListed] = useState(profile?.listed ?? false);
  const [shareEvents, setEvents] = useState(profile?.shareEvents ?? false);
  const [shareVenues, setVenues] = useState(profile?.shareVenues ?? false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function choose(file: File) {
    setBusy(true);
    setError("");
    try { setPhoto(await preparePhoto(file)); }
    catch { setError(t("imageError")); }
    finally { setBusy(false); }
  }

  async function save() {
    if (busy) return;
    const alias = cleanHandle(handle);
    const hasAlias = !!(profile || listed || handle.trim());
    if (hasAlias && !validHandle(alias)) return setError(t("invalid"));
    setBusy(true);
    setError("");
    try {
      let next = profile;
      if (hasAlias && (!profile || alias !== profile.handle || profile.listed !== listed ||
          profile.shareEvents !== shareEvents || profile.shareVenues !== shareVenues)) {
        const result = await profileRequest<{ profile: MyProfile } | { error: "taken" | "invalid" }>(owner,
          { action: "save", handle: alias, listed, shareEvents: listed && shareEvents, shareVenues: listed && shareVenues });
        if ("error" in result) return setError(t(result.error));
        next = result.profile;
        personal?.sync(next);
      }
      if (personal) {
        if (bio.trim() !== personal.bio) await personal.changeBio(bio.trim());
        if (photo !== undefined) await personal.changePhoto(photo?.file ?? null);
      }
      if (next) onUpdate(next);
      else personal?.finish();
    } catch { setError(t("saveError")); }
    finally { setBusy(false); }
  }
  return <form className={styles.editor} aria-busy={busy} onSubmit={event => { event.preventDefault(); void save(); }}>
    <fieldset disabled={busy}>
      {personal && <div className={styles.portrait}>
        <span className={styles.avatar}>{photo === null ? <UserRound size={32} aria-hidden/> : personal.avatar(photo?.preview)}</span>
        <div>
          <input ref={picker} hidden type="file" accept="image/jpeg,image/png,image/webp" aria-label={t("photo")}
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void choose(file);
            }} />
          <button className={styles.link} type="button" onClick={() => picker.current?.click()}>{t("photo")}</button>
          {(photo || (photo === undefined && personal.hasImage)) &&
            <button className={styles.remove} type="button" onClick={() => { setPhoto(null); setError(""); }}>{t("removePhoto")}</button>}
        </div>
      </div>}
      <label htmlFor="profile-alias">{t("alias")}</label>
      <div className={styles.field}>@<input id="profile-alias" required={Boolean(profile || listed)} maxLength={25}
        autoComplete="off" spellCheck={false} autoCapitalize="none" value={handle}
        onChange={event => { setHandle(event.target.value); setError(""); }} /></div>
      {personal && <>
        <label htmlFor="profile-bio">{t("bio")} <small>{bio.length}/150</small></label>
        <textarea id="profile-bio" rows={2} maxLength={150} value={bio} onChange={e => setBio(e.target.value)} />
        <p>{t("onlyMe")}</p>
      </>}
      <h3>{t("privacy")}</h3>
      <label><input type="checkbox" checked={listed} onChange={event => {
        setListed(event.target.checked);
        if (!event.target.checked) { setEvents(false); setVenues(false); }
      }} />{t("visible")}</label>
      {(profile || listed) && <p>{listed ? t("public") : t("hidden")}</p>}
      {listed && <>
        <label><input type="checkbox" checked={shareVenues} onChange={event => setVenues(event.target.checked)} />{t("shareVenues")}</label>
        <label><input type="checkbox" checked={shareEvents} onChange={event => setEvents(event.target.checked)} />{t("shareEvents")}</label>
      </>}
    </fieldset>
    <div className={styles.editorFooter}>
      {error && <p role="alert">{error}</p>}
      <button className={styles.primary} disabled={busy}>{busy ? "…" : t("save")}</button>
    </div>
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

export function LinkedProfile({ owner, profile, onUpdate, alias, onEdit }: ProfileProps & {
  alias: string; onEdit: () => void;
}) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const p = planCopy(locale);
  const [person, setPerson] = useState<Contact | null>();
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const enabled = Boolean(profile);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setFailed(false);
    profileRequest<Contact | null>(owner, { action: "contact", handle: alias }, controller.signal)
      .then(row => { if (!controller.signal.aborted) setPerson(row?.listed && row.handle === alias ? row : null); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [owner, enabled, alias, attempt]);

  async function toggle(row: Contact) {
    if (saving) return;
    setSaving(true);
    setError(false);
    try {
      const result = await profileRequest<{ profile: MyProfile }>(owner, { action: "follow", id: row.id, follow: !row.following });
      setPerson({ ...row, following: !row.following });
      onUpdate(result.profile);
    } catch { setError(true); }
    finally { setSaving(false); }
  }

  const enable = <div className={styles.hint}><p>{t("enable")}</p>
    <button className={styles.link} onClick={onEdit}>{t("edit")}</button></div>;
  if (!profile) return enable;
  if (failed) return <button onClick={() => retry(n => n + 1)} className={styles.link}>{p.retry}</button>;
  if (person === undefined) return <div className={styles.skeleton} aria-busy="true" />;
  if (!person) return <p className={styles.hint}>{t("missing")}</p>;
  return <>
    <div className={styles.row}>
      <span className={styles.initial} aria-hidden>{person.handle.slice(0, 2).toUpperCase()}</span>
      <div className={styles.item}><h1>@{person.handle}</h1></div>
      {(person.following || profile.listed) && <button
        className={person.following ? styles.secondary : styles.primary}
        disabled={saving} aria-pressed={person.following}
        aria-label={t(person.following ? "unfollow" : "follow") + " @" + person.handle}
        onClick={() => void toggle(person)}>{saving ? "…" : person.following ? <><Check size={15}/>{t("following")}</> : t("follow")}</button>}
    </div>
    {error && <p role="alert">{p.updateFailed}</p>}
    {person.following && person.followsMe && <p>{t("mutual")}</p>}
    {!profile.listed && !person.following && enable}
    <PublishedLists owner={owner} id={person.id} />
  </>;
}
