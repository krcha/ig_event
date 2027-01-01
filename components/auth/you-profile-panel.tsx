"use client";

import { useClerk, useUser } from "@clerk/nextjs";
import { ArrowLeft, Bookmark, CalendarDays, Camera, Check, Heart, Link2, LockKeyhole, Pencil, UserRound } from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import { useEffect, useState } from "react";
import { PublicText } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { useLocale } from "@/i18n/client";
import { localizeHref } from "@/i18n/config";
import { accountText } from "@/lib/i18n/account-messages";
import { validHandle, type MyProfile } from "@/lib/user-library/people";
import { planCopy } from "@/lib/user-library/plan-copy";
import { profileCopy } from "./profile-copy";
import { MyLibrary } from "./profile-library";
import { ProfileBar, ProfileSettings } from "./profile-settings";
import { LinkedProfile, OwnProfile, profileRequest, type PersonalDetails } from "./profile-people";
import styles from "./profile.module.css";

// The fragment keeps the invited alias out of the page request. Only
// authenticated requests for that exact alias can open a shared profile.
function useInvitation() {
  const [alias, setAlias] = useState("");
  useEffect(() => {
    const read = () => {
      const value = new URLSearchParams(location.hash.slice(1)).get("u") ?? "";
      setAlias(validHandle(value) ? value : "");
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  function leave() {
    window.history.replaceState(window.history.state, "", location.pathname + location.search);
    setAlias("");
  }
  return { alias, leave };
}

function ProfileLink({ alias }: { alias: string }) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState("");
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timeout);
  }, [copied]);
  async function copy() {
    const link = new URL(localizeHref("/you", locale), location.origin);
    link.hash = "u=" + alias;
    try {
      await navigator.clipboard.writeText(link.href);
      setFallback("");
      setCopied(true);
    } catch { setFallback(link.href); }
  }
  return <>
    <button className={styles.link} type="button" onClick={copy} aria-live="polite">
      {copied ? <Check size={15} aria-hidden/> : <Link2 size={16} aria-hidden/>}{t(copied ? "copied" : "link")}
    </button>
    {fallback && <input className={styles.fallback} readOnly aria-label={t("link")} value={fallback} onFocus={e => e.target.select()}/>}
  </>;
}

export function GuestProfile({ unavailable = false, accountOrigin = "" }: { unavailable?: boolean; accountOrigin?: string }) {
  const locale = useLocale();
  const t = (key: Parameters<typeof accountText>[1]) => accountText(locale, key);
  const copy = profileCopy(locale);
  const { alias } = useInvitation();
  const returnTo = encodeURIComponent(localizeHref("/you", locale)) + (alias ? encodeURIComponent("#u=" + alias) : "");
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
          <Link className={styles.primary} href={`${accountOrigin}${localizeHref("/sign-in", locale)}?redirect_url=${returnTo}`}>{t("auth.signIn")}</Link>
          <Link className={styles.secondary} href={`${accountOrigin}${localizeHref("/sign-up", locale)}?redirect_url=${returnTo}`}>{t("auth.signUp")}</Link>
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
  bio?: string;
  changeBio: PersonalDetails["changeBio"];
  changePhoto: PersonalDetails["changePhoto"];
  email?: string;
  signOut: () => Promise<void>;
};

export function AccountProfile({ owner, username, name, imageUrl, email, signOut, bio = "", changeBio, changePhoto }: AccountProps) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const p = planCopy(locale);
  const lib = useUserLibrary();
  const [profile, setProfile] = useState<MyProfile | null>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [panel, setPanel] = useState<"edit" | "settings" | null>(null);
  const [section, setSection] = useState<"saved" | "venues">("saved");
  const { alias, leave } = useInvitation();
  const invited = alias && profile?.handle !== alias;
  const avatar = (source = imageUrl) => source
    ? <Image src={source} width={104} height={104} alt="" unoptimized />
    : <UserRound aria-hidden size={36} />;
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    profileRequest<MyProfile | null>(owner, undefined, controller.signal).then(setProfile)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [owner, attempt]);
  function edit() { setPanel("edit"); }
  const tabs = [["saved", Bookmark, lib.upcomingSavedEventCount], ["venues", Heart, lib.favoriteVenueIds.size]] as const;
  const actions = <div className={styles.actions}>
    <button className={styles.secondary} disabled={profile === undefined} aria-haspopup="dialog" onClick={edit}>
      <Pencil aria-hidden size={15}/>{t("edit")}
    </button>
    <Link href={localizeHref("/saved", locale)} className={styles.primary} prefetch={false}>
      <CalendarDays aria-hidden size={17}/>{t("planner")}
    </Link>
  </div>;
  return <>
    {panel && <OwnProfile.Provider value={{ bio, changeBio, changePhoto, avatar, hasImage: !!imageUrl, sync: setProfile, finish: () => setPanel(null) }}>
      <ProfileSettings close={() => setPanel(null)} edit={panel === "edit"}
        member={{ owner, username, email, signOut, profile, onUpdate: setProfile, failed, retry: () => setAttempt(n => n + 1) }} />
    </OwnProfile.Provider>}
    {invited ? <button type="button" className={styles.link} onClick={leave}><ArrowLeft size={16} aria-hidden/>{t("profile")}</button> :
      <ProfileBar onSettings={() => setPanel("settings")} />}
    {failed && <p role="alert">{t("failed")} <button className={styles.link} onClick={() => setAttempt(n => n+1)}>{p.retry}</button></p>}
    {invited ? profile === undefined ? !failed && <div className={styles.skeleton} aria-busy="true"/> :
      <LinkedProfile key={alias} owner={owner} alias={alias} profile={profile} onUpdate={setProfile} onEdit={edit}/> :
      <>
        <div className={styles.identity}>
          <button type="button" disabled={profile === undefined} aria-label={t("photo")} aria-haspopup="dialog" onClick={edit}>
            <span className={styles.avatar}>{avatar()}</span>
            <span className={styles.camera}><Camera size={16} aria-hidden/></span>
          </button>
          <div>
            <h1>{name || (profile?.handle ? "@" + profile.handle : username || t("profile"))}</h1>
            {profile?.handle && name && <p className={styles.alias}>
              {!profile.listed && <LockKeyhole size={14} aria-label={t("privacy")} />}@{profile.handle}
            </p>}
            {profile?.listed && <ProfileLink alias={profile.handle} key={profile.handle} />}
          </div>
        </div>
        {bio && <p className={styles.bio}>{bio}</p>}
        {actions}
        <div className={styles.tabs}>{tabs.map(([key, Icon, count]) =>
          <button key={key} aria-pressed={section === key} onClick={() => setSection(key)}>
            <Icon aria-hidden size={17}/>{t(key)}{lib.isLibraryLoaded && <span>{count}</span>}
          </button>)}</div>
        <MyLibrary venues={section === "venues"} gallery />
      </>}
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
    username={user.username ?? undefined} imageUrl={user.hasImage ? user.imageUrl : undefined} email={user.primaryEmailAddress?.emailAddress}
    bio={typeof user.unsafeMetadata.eventZekaBio === "string" ? user.unsafeMetadata.eventZekaBio.slice(0, 150) : ""}
    changeBio={async text => { await user.update({ unsafeMetadata: { ...user.unsafeMetadata, eventZekaBio: text } }); }}
    changePhoto={async file => { await user.setProfileImage({ file }); }}
    signOut={() => clerk.signOut({ redirectUrl: localizeHref("/you", locale) })} />;
}
