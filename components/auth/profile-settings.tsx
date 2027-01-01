"use client";

import { ArrowLeft, ChevronDown, ChevronRight, Download, Languages, LogOut, Search, Settings, ShieldCheck, SlidersHorizontal, UserRoundPen, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { PublicText } from "@/components/i18n/public-text";
import { PageBackLink } from "@/components/navigation/page-back-link";
import { TasteReset } from "@/components/providers/taste-provider";
import { CitySwitcher } from "@/components/navigation/city-switcher";
import { useProgrammeCities } from "@/components/navigation/use-programme-cities";
import { privacyTitle } from "@/lib/i18n/privacy-title";
import { AppearanceChoice } from "@/components/theme/appearance-choice";
import { useLocale } from "@/i18n/client";
import { isLocale, localizeHref, LOCALES, LOCALE_NAMES, LOCALE_SELECTION_PARAM } from "@/i18n/config";
import { accountText } from "@/lib/i18n/account-messages";
import type { MyProfile } from "@/lib/user-library/people";
import { planCopy } from "@/lib/user-library/plan-copy";
import { profileCopy } from "./profile-copy";
import { EditProfile } from "./profile-people";
import styles from "./profile.module.css";

export function ProfileBar({ onSettings }: { onSettings: () => void }) {
  const t = profileCopy(useLocale());
  useEffect(() => {
    if (location.hash !== "#settings") return;
    window.history.replaceState(window.history.state, "", location.pathname + location.search);
    onSettings();
  }, [onSettings]);
  return <div className={styles.section}>
    <PageBackLink fallbackHref="/" className={styles.back} />
    <button className={styles.settings} type="button" aria-haspopup="dialog" onClick={onSettings}>
      <Settings aria-hidden size={17}/>{t("settings")}
    </button>
  </div>;
}

function Preferences() {
  const cities = useProgrammeCities();
  return <>
    <CitySwitcher availableCities={cities} />
    <LanguagePreference />
    <AppearanceChoice />
  </>;
}

// Native option pickers accept text only.
const languageFlags = { sr: "🇷🇸", en: "🇬🇧", ru: "🇷🇺", de: "🇩🇪", fr: "🇫🇷", es: "🇪🇸", it: "🇮🇹" };

function LanguagePreference() {
  const locale = useLocale();
  function choose(value: string) {
    if (!isLocale(value) || value === locale) return;
    const url = new URL(window.location.href);
    url.searchParams.set(LOCALE_SELECTION_PARAM, value);
    window.location.replace(localizeHref(url.pathname + url.search + (url.hash || "#settings"), value));
  }
  return <label className={styles.preference}>
    <Languages aria-hidden size={19} />
    <span>{profileCopy(locale)("language")}</span>
    <span className={styles.current}><span aria-hidden>{languageFlags[locale]}</span> {LOCALE_NAMES[locale]}</span>
    <ChevronDown aria-hidden size={17} />
    <select aria-label={accountText(locale, "nav.chooseLanguage")} value={locale} onChange={e => choose(e.target.value)}>
      {LOCALES.map(option => <option key={option} value={option} lang={option}>{languageFlags[option]} {LOCALE_NAMES[option]}</option>)}
    </select>
  </label>;
}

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
    <summary className={styles.preference}><SlidersHorizontal aria-hidden size={18}/><span>{t("profile.scenes")}</span><ChevronDown aria-hidden size={17}/></summary>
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

type MemberSettings = {
  owner: string;
  profile: MyProfile | null | undefined;
  username?: string;
  email?: string;
  failed: boolean;
  retry: () => void;
  onUpdate: (profile: MyProfile) => void;
  signOut: () => Promise<void>;
};

export function ProfileSettings({ member, close, edit = false }: {
  member?: MemberSettings;
  close: () => void;
  edit?: boolean;
}) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const p = planCopy(locale);
  const [editing, setEditing] = useState(edit);
  const [exiting, setExiting] = useState(false);
  const [exitFailed, setExitFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useEffect(() => {
    const target = dialog.current!;
    const overflow = document.body.style.overflow;
    const trigger = document.activeElement;
    document.body.style.overflow = "hidden";
    target.showModal();
    return () => {
      target.close();
      document.body.style.overflow = overflow;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    dialog.current?.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }, [editing]);

  function back() {
    if (editing && !edit) setEditing(false);
    else close();
  }
  async function signOut() {
    if (!member || exiting) return;
    setExitFailed(false);
    setExiting(true);
    try { await member.signOut(); }
    catch { setExitFailed(true); setExiting(false); }
  }
  return <dialog className={styles.preferences} data-analytics-ignore ref={dialog} aria-labelledby={id} data-profile-settings
    onCancel={event => { event.preventDefault(); back(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section>
      <header>
        {editing && !edit && <button type="button" onClick={back} aria-label={t("back")}><ArrowLeft size={20}/></button>}
        <h2 id={id} ref={title} tabIndex={-1}>{t(editing ? "edit" : "settings")}</h2>
        <button type="button" onClick={close} aria-label={p.close}><X size={21}/></button>
      </header>
      {editing && member && member.profile !== undefined
        ? <EditProfile owner={member.owner} profile={member.profile} suggestion={member.username}
          onUpdate={next => { member.onUpdate(next); back(); }}/>
        : <>
          {member && (member.failed
            ? <p role="alert">{t("failed")} <button className={styles.link} onClick={member.retry}>{p.retry}</button></p>
            : <button className={styles.preference} type="button" disabled={member.profile === undefined} onClick={() => setEditing(true)}>
              <UserRoundPen size={19} aria-hidden/><span>{t("edit")}<small>{t("alias")} · {t("privacy")}</small></span>
              <ChevronRight size={18} aria-hidden/>
            </button>)}
          <Preferences />
          <Interests owner={member?.owner ?? "guest"} />
          <Link href={localizeHref("/privacy", locale)} className={styles.preference} prefetch={false}>
            <ShieldCheck size={19} aria-hidden/><span>{privacyTitle[locale]}</span>
            <ChevronRight size={18} aria-hidden/>
          </Link>
          <Link href={localizeHref("/install#install-guide-title", locale)} className={styles.preference} prefetch={false}>
            <Download size={19} aria-hidden/><span><PublicText text="Instaliraj EventZeka App" /></span>
            <ChevronRight size={18} aria-hidden/>
          </Link>
          {member && <button className={styles.preference} type="button" disabled={exiting} onClick={signOut}>
            <LogOut size={19} aria-hidden/><span>{accountText(locale, exiting ? "profile.signingOut" : "profile.signOut")}
              {member.email && <small>{member.email}</small>}</span>
          </button>}
          {exitFailed && <p role="alert">{t("signOutFailed")}</p>}
        </>}
    </section>
  </dialog>;
}
