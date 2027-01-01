"use client";

import { useClerk, useUser } from "@clerk/nextjs";
import { Bookmark, Heart, Pencil, Search, UserRound, Users } from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import { useEffect, useState } from "react";
import { PublicText } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { useLocale } from "@/i18n/client";
import { localizeHref } from "@/i18n/config";
import { accountText } from "@/lib/i18n/account-messages";
import type { MyProfile, PeopleView } from "@/lib/user-library/people";
import { planCopy } from "@/lib/user-library/plan-copy";
import { profileCopy } from "./profile-copy";
import { MyLibrary } from "./profile-library";
import { ProfileBar, ProfileSettings } from "./profile-settings";
import { People, profileRequest } from "./profile-people";
import styles from "./profile.module.css";

export function GuestProfile({ unavailable = false }: { unavailable?: boolean }) {
  const locale = useLocale();
  const t = (key: Parameters<typeof accountText>[1]) => accountText(locale, key);
  const copy = profileCopy(locale);
  const [settings, setSettings] = useState(false);
  return <>
    <ProfileBar onSettings={() => setSettings(true)} />
    {settings && <ProfileSettings close={() => setSettings(false)} />}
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
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    profileRequest<MyProfile | null>(owner, undefined, controller.signal).then(setProfile)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [owner, attempt]);
  function people(view: PeopleView) {
    setSection("people");
    setView(view);
  }
  function edit() { setPanel("edit"); }
  const tabs = [["saved", Bookmark], ["venues", Heart], ["people", Users]] as const;
  return <>
    <ProfileBar onSettings={() => setPanel("settings")} />
    {panel && <ProfileSettings close={() => setPanel(null)} edit={panel === "edit"}
      member={{ owner, username, email, signOut, profile, onUpdate: setProfile, failed, retry: () => setAttempt(n => n + 1) }} />}
    <div className={styles.identity}>
      <span className={styles.avatar}>{imageUrl ? <Image src={imageUrl} width={96} height={96} alt="" unoptimized /> : <UserRound aria-hidden size={32} />}</span>
      <button onClick={() => setSection("saved")}><strong>{lib.isLibraryLoaded ? lib.upcomingSavedEventCount : "…"}</strong>{t("saved")}</button>
      {(["followers", "following"] as const).map(value =>
        <button key={value} onClick={() => people(value)}><strong>{profile === undefined ? "…" : profile?.[value] ?? 0}</strong>{t(value)}</button>)}
    </div>
    <h1>{name || (profile?.handle ? "@" + profile.handle : username || t("profile"))}</h1>
    {profile?.handle && name && <p className={styles.alias}>@{profile.handle}</p>}
    {failed ? <p role="alert">{t("failed")} <button className={styles.link} onClick={() => setAttempt(n => n+1)}>{p.retry}</button></p> :
      <div className={styles.actions}>
        <button className={styles.secondary} disabled={profile === undefined} aria-haspopup="dialog" onClick={edit}>
          <Pencil aria-hidden size={15}/>{t("edit")}
        </button>
        <button className={styles.secondary} onClick={() => people("search")}><Search size={16} />{t("search")}</button>
      </div>}
    <div className={styles.tabs}>{tabs.map(([key, Icon]) =>
      <button key={key} aria-pressed={section === key} onClick={() => setSection(key)}>
        <Icon aria-hidden size={17}/>{t(key)}{key === "venues" && lib.favoriteVenueIds.size > 0 && " " + lib.favoriteVenueIds.size}
      </button>)}</div>
    {section === "people"
      ? profile !== undefined && <People key={view} owner={owner} profile={profile} view={view} onView={setView} onUpdate={setProfile} onEdit={edit}/>
      : <MyLibrary venues={section === "venues"} />}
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
