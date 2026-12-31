"use client";

import { useClerk, useUser } from "@clerk/nextjs";
import { Bookmark, ChevronDown, Heart, LogOut, Pencil, Search, Settings2, UserRound, Users, X } from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import { useEffect, useState } from "react";
import { PublicText } from "@/components/i18n/public-text";
import { PageBackLink } from "@/components/navigation/page-back-link";
import { AppearanceChoice } from "@/components/theme/appearance-choice";
import { TasteReset } from "@/components/providers/taste-provider";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { useLocale } from "@/i18n/client";
import { localizeHref } from "@/i18n/config";
import { accountText } from "@/lib/i18n/account-messages";
import type { MyProfile, PeopleView } from "@/lib/user-library/people";
import { planCopy } from "@/lib/user-library/plan-copy";
import { profileCopy } from "./profile-copy";
import { MyLibrary } from "./profile-library";
import { EditProfile, People, profileRequest } from "./profile-people";
import styles from "./profile.module.css";

function Interests({ owner }: { owner: string }) {
  const locale = useLocale();
  const t = (key: Parameters<typeof accountText>[1]) => accountText(locale, key);
  const [scenes, setScenes] = useState<string[]>([]);
  const [term, setTerm] = useState("");
  const key = "events.you.selectedScenes.v1:" + owner;
  useEffect(() => {
    try {
      const data = JSON.parse(localStorage.getItem(key) ?? (owner === "guest" ? localStorage.getItem("events.you.selectedScenes.v1") : null) ?? "[]");
      if (Array.isArray(data)) setScenes(data.filter(item => typeof item === "string"));
    } catch { /* Storage may be disabled. */ }
  }, [key, owner]);
  function change(next: string[]) {
    setScenes(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Keep in memory. */ }
  }
  return <details className={styles.interests}>
    <summary>{t("profile.scenes")}<ChevronDown aria-hidden size={17}/></summary>
    {scenes.map(scene => <div className={styles.section} key={scene}>
      <Link className={styles.link} href={localizeHref("/?q=" + encodeURIComponent(scene), locale)}><Search size={15} />
        {scene === "Live jazz" ? t("profile.liveJazz") : scene === "Free events" ? t("profile.freeEvents") : scene}
      </Link>
      <button aria-label={planCopy(locale).remove + " " + scene} onClick={() => change(scenes.filter(s => s !== scene))}><X size={17}/></button>
    </div>)}
    <form className={styles.actions} onSubmit={event => {
      event.preventDefault();
      const value = term.trim();
      if (value && !scenes.some(s => s.toLowerCase() === value.toLowerCase())) change([...scenes, value]);
      setTerm("");
    }}>
      <label className={styles.field}><Search size={16} /><input aria-label={t("profile.addScene")} placeholder="Techno, Jazz…"
        maxLength={32} value={term} onChange={e => setTerm(e.target.value)} /></label>
      <button className={styles.secondary} disabled={!term.trim()}>{t("profile.add")}</button>
    </form>
    <TasteReset />
  </details>;
}

export function GuestProfile({ unavailable = false }: { unavailable?: boolean }) {
  const locale = useLocale();
  const t = (key: Parameters<typeof accountText>[1]) => accountText(locale, key);
  const copy = profileCopy(locale);
  return <>
    <div className={styles.section}>
      <PageBackLink fallbackHref="/" className={styles.back} />
      <AppearanceChoice />
    </div>
    <div className={styles.guest}>
      <span className={styles.avatar}><UserRound aria-hidden size={32}/></span>
      <div><h1>{copy("profile")}</h1><p>{copy("guest")}</p></div>
    </div>
    {unavailable ? <p className={styles.intro}><PublicText text="Prijava trenutno nije dostupna" /></p> :
      <><p className={styles.intro}>{copy("welcome")}</p>
        <div className={styles.actions}>
          <Link className={styles.primary} href={`${localizeHref("/sign-in", locale)}?redirect_url=${encodeURIComponent(localizeHref("/you", locale))}`}>{t("auth.signIn")}</Link>
          <Link className={styles.secondary} href={`${localizeHref("/sign-up", locale)}?redirect_url=${encodeURIComponent(localizeHref("/you", locale))}`}>{t("auth.signUp")}</Link>
        </div>
      </>}
    <h2 className={styles.guestSaved}><Bookmark size={18}/>{t("profile.savedEvents")}</h2>
    <MyLibrary />
    <Interests owner="guest" />
  </>;
}

type AccountProps = {
  owner: string;
  username?: string;
  name?: string;
  imageUrl?: string;
  email?: string;
  signOut: () => Promise<void>;
};

export function AccountProfile({ owner, username, name, imageUrl, email, signOut }: AccountProps) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const p = planCopy(locale);
  const lib = useUserLibrary();
  const [profile, setProfile] = useState<MyProfile | null>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [panel, setPanel] = useState<"edit" | "settings" | null>(null);
  const [section, setSection] = useState<"saved" | "venues" | "people">("saved");
  const [view, setView] = useState<PeopleView>("search");
  const [exiting, setExiting] = useState(false);
  const [exitFailed, setExitFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    profileRequest<MyProfile | null>(owner, undefined, controller.signal).then(setProfile)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [owner, attempt]);
  function people(view: PeopleView) {
    setPanel(null);
    setSection("people");
    setView(view);
  }
  function edit() { setPanel(panel === "edit" ? null : "edit"); }
  const tabs = [["saved", Bookmark], ["venues", Heart], ["people", Users]] as const;
  return <>
    <div className={styles.section}>
      <PageBackLink fallbackHref="/" className={styles.back} />
      <AppearanceChoice />
      <button className={styles.settings} aria-expanded={panel === "settings"} aria-label={t("settings")}
        onClick={() => setPanel(panel === "settings" ? null : "settings")}>
        {panel === "settings" ? <X size={20} /> : <Settings2 size={20}/>}
      </button>
    </div>
    <div className={styles.identity}>
      <span className={styles.avatar}>{imageUrl ? <Image src={imageUrl} width={96} height={96} alt="" unoptimized /> : <UserRound aria-hidden size={32} />}</span>
      <button onClick={() => { setPanel(null); setSection("saved"); }}><strong>{lib.isLibraryLoaded ? lib.upcomingSavedEventCount : "…"}</strong>{t("saved")}</button>
      {(["followers", "following"] as const).map(value =>
        <button key={value} onClick={() => people(value)}><strong>{profile === undefined ? "…" : profile?.[value] ?? 0}</strong>{t(value)}</button>)}
    </div>
    <h1>{name || (profile?.handle ? "@" + profile.handle : username || t("profile"))}</h1>
    {profile?.handle && name && <p className={styles.alias}>@{profile.handle}</p>}
    {failed ? <p role="alert">{t("failed")} <button className={styles.link} onClick={() => setAttempt(n => n+1)}>{p.retry}</button></p> :
      <div className={styles.actions}>
        <button className={styles.secondary} disabled={profile === undefined} aria-expanded={panel === "edit"} onClick={edit}>
          {panel === "edit" ? <X size={16}/> : <Pencil size={15}/>}{panel === "edit" ? p.close : t("edit")}
        </button>
        <button className={styles.secondary} onClick={() => people("search")}><Search size={16} />{t("search")}</button>
      </div>}
    {panel === "edit" && profile !== undefined && <EditProfile owner={owner} profile={profile} suggestion={username}
      onUpdate={next => { setProfile(next); setPanel(null); }} />}
    {panel === "settings" && <section className={styles.options}>
      <p>{email}</p>
      <button className={styles.link} disabled={exiting} onClick={async () => {
        setExiting(true);
        try { await signOut(); } catch { setExitFailed(true); setExiting(false); }
      }}><LogOut size={16}/>{accountText(locale, exiting ? "profile.signingOut" : "profile.signOut")}</button>
      {exitFailed && <p role="alert">{p.retry}</p>}
    </section>}
    <div className={styles.tabs}>{tabs.map(([key, Icon]) =>
      <button key={key} aria-pressed={section === key} onClick={() => { setSection(key); setPanel(null); }}>
        <Icon aria-hidden size={17}/>{t(key)}{key === "venues" && lib.favoriteVenueIds.size > 0 && " " + lib.favoriteVenueIds.size}
      </button>)}</div>
    {section === "people"
      ? profile !== undefined && <People key={view} owner={owner} profile={profile} view={view} onView={setView} onUpdate={setProfile} onEdit={edit}/>
      : <MyLibrary venues={section === "venues"} />}
    <Interests owner={owner} />
  </>;
}

export function YouProfilePanel() {
  const locale = useLocale();
  const clerk = useClerk();
  const { isLoaded, isSignedIn, user } = useUser();
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (isLoaded) return;
    const timer = setTimeout(() => setTimedOut(true), 8000);
    return () => clearTimeout(timer);
  }, [isLoaded]);
  if (!isLoaded) return timedOut ? <GuestProfile unavailable /> : <div className={styles.skeleton} aria-busy="true"/>;
  if (!isSignedIn || !user) return <GuestProfile />;
  return <AccountProfile key={user.id} owner={user.id} name={user.fullName ?? undefined}
    username={user.username ?? undefined} imageUrl={user.imageUrl} email={user.primaryEmailAddress?.emailAddress}
    signOut={() => clerk.signOut({ redirectUrl: localizeHref("/you", locale) })} />;
}
