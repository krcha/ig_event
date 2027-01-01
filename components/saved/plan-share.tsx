"use client";

import { Check, ClipboardCopy, Instagram, Link2, LoaderCircle, Share2, X, LogOut } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "@/i18n/client";
import { formatEventCount, formatPublicDate } from "@/lib/i18n/display";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { dayHref, loadSelection, PlanRequestError, postLinks } from "@/lib/user-library/day-plan";
import { MAX_PLAN_EVENTS } from "@/lib/user-library/shared-plan-store";
import type { LiveDay } from "@/lib/user-library/live-plans";
import { viewPlan } from "./view-plan";
import styles from "./plans.module.css";

const accessCopy = {
  sr: ["Sa izmenama", "Deliš samo ovaj izbor događaja. Nova čuvanja ostaju privatna.", "Ekipa vidi izmene plana, bez prijava dolaska."],
  en: ["Can edit", "Only these events are shared. Future saves stay private.", "Viewers see live updates without team check-ins."],
  ru: ["С правкой", "Только эти события. Новые сохранения останутся личными.", "Видны изменения плана, но не отметки о прибытии."],
  de: ["Mit Bearbeitung", "Du teilst nur diese Events. Neue Einträge bleiben privat.", "Änderungen sind sichtbar. Check-ins bleiben verborgen."],
  fr: ["Modification", "Tu partages ces événements. Les prochains ajouts restent privés.", "Les changements sont visibles. Les arrivées restent masquées."],
  es: ["Con edición", "Solo compartes estos eventos. Lo que guardes después será privado.", "Se ven los cambios del plan sin las llegadas del grupo."],
  it: ["Con modifiche", "Condividi solo questi eventi. I prossimi salvataggi restano privati.", "Si vedono gli aggiornamenti del piano senza i check-in."],
};

export function PlanSheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = planCopy(useLocale());
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { dialog.close(); document.body.style.overflow = overflow; };
  }, []);
  return <dialog ref={ref} aria-label={title} className={styles.sheet}
    onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section>
      <header className={styles.sheetHeader}>
        <h2>{title}</h2>
        <button type="button" aria-label={t.close} onClick={close} className={styles.icon}><X size={21} /></button>
      </header>
      {children}
    </section>
  </dialog>;
}

type ShareProps = {
  date: string;
  events: PlanEvent[];
  active?: LiveDay;
  readOnlyUrl?: string;
  onLeave?: () => void;
};

export function PlanActions(props: ShareProps) {
  const t = planCopy(useLocale());
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={styles.share} aria-label={t.share} title={t.share} onClick={() => setOpen(true)}>
      <Share2 size={17} aria-hidden /><span>{t.shareShort}</span>
    </button>
    {open && <ShareSheet {...props} close={() => setOpen(false)} />}
  </>;
}

function ShareSheet({ date, events, active, readOnlyUrl, onLeave, close }: ShareProps & { close: () => void }) {
  const locale = useLocale();
  const t = planCopy(locale);
  const { plans } = useUserLibrary();
  const [edit, setEdit] = useState(!readOnlyUrl);
  const [editLabel, snapshotHint, viewHint] = accessCopy[locale];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [copied, setCopied] = useState("");
  const [manual, setManual] = useState("");
  const [catalog, setCatalog] = useState<PlanEvent[]>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const eventKeys = events.map(e => e._id).join(".");
  const label = formatPublicDate(locale, date, { weekday: "long", day: "numeric", month: "long" });
  const posts = postLinks(active || readOnlyUrl ? events : catalog ?? []);
  const ids = events.map(event => event._id);
  const view = viewPlan(date, ids, active);
  const snapshot = readOnlyUrl ? new URL(readOnlyUrl).hash.includes(".") : !active && !edit;
  const full = !active && !readOnlyUrl && events.length > (edit ? MAX_PLAN_EVENTS : 500);
  useEffect(() => {
    if (active || readOnlyUrl || !eventKeys) return;
    const controller = new AbortController();
    setFailed(false);
    setCatalog(undefined);
    void loadSelection(date, eventKeys.split("."), controller.signal).then(rows => {
      if (!controller.signal.aborted) setCatalog(rows);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [date, retry, active, readOnlyUrl, eventKeys]);

  function reset() { setManual(""); setCopied(""); setError(""); }
  async function copy(text: string, what: string) {
    reset();
    try { await navigator.clipboard.writeText(text); setCopied(what); }
    catch { setManual(text); }
  }

  async function send(native: boolean) {
    if (busy) return;
    reset();
    setBusy(true);
    try {
      let url = readOnlyUrl;
      if (!url) {
        const day = edit ? active ?? await plans.share(date, ids) : view;
        if (!day) return setError(t.failed);
        url = new URL(dayHref(locale, day), window.location.origin).href;
      }
      if (!native) return await copy(url, "link");
      try { await navigator.share({ title: t.shared + " · " + label, url }); }
      catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError")) {
          setManual(url);
          setError(t.linkReady);
        }
      }
    } catch (reason) {
      setError(reason instanceof PlanRequestError && reason.status === 404 ? t.missing
        : reason instanceof Error && reason.message === "Unable to connect plan" ? t.storageFailed : t.updateFailed);
    } finally { setBusy(false); }
  }

  return <PlanSheet title={confirmLeave ? t.leave : t.share} close={close}>
    <p className={styles.subhead}>{label} · {formatEventCount(locale, events.length)}</p>
    {confirmLeave && active ? <>
      <p className={styles.note}>{t.leaveHint}</p>
      <div className={styles.commands}>
        <button className={styles.primary} type="button" onClick={() => {
          if (!plans.leave(active)) return setError(t.storageFailed);
          close();
          onLeave?.();
        }}>{t.leave}</button>
        <button type="button" className={styles.secondary} onClick={() => setConfirmLeave(false)}>{t.close}</button>
      </div>
    </> : <>
      {!readOnlyUrl && <div className={styles.access} role="group" aria-label={t.share}>
        {[true, false].map(canEdit =>
          <button type="button" key={String(canEdit)} disabled={busy} aria-pressed={edit === canEdit}
            onClick={() => { reset(); setEdit(canEdit); }}>{canEdit ? editLabel : t.sharedRead}</button>)}
      </div>}
      <p className={styles.hint} aria-live="polite">
        {readOnlyUrl ? t.viewOnly : edit ? t.liveHint : snapshot ? snapshotHint : viewHint}
      </p>
      <div className={styles.commands} aria-busy={busy}>
        {full ? <p className={styles.note}>{t.full}</p> : <>
          <button className={styles.primary} disabled={busy} type="button" onClick={() => void send(false)}>
            {busy ? <LoaderCircle size={18} className="animate-spin"/> : copied === "link" ? <Check size={18}/> : <Link2 size={18}/>}
            {copied === "link" ? t.copied : t.publicLink}
          </button>
          {typeof navigator.share === "function" && <button type="button" className={styles.secondary} disabled={busy} onClick={() => void send(true)}>
            <Share2 size={17}/>{t.shareVia}
          </button>}
        </>}
        {manual && <label className={styles.manual}><span><ClipboardCopy size={16}/>{t.manualCopy}</span>
          <textarea readOnly rows={3} value={manual} onFocus={e => e.currentTarget.select()}/></label>}
        {events.length > 0 && <div className={styles.posts}>
          {failed ? <button type="button" className={styles.secondary} onClick={() => setRetry(n => n + 1)}>{t.retry}</button>
            : !catalog && !active && !readOnlyUrl ? <p>{t.preparing}</p>
            : posts.length ? <button className={styles.secondary} type="button" disabled={busy} onClick={() => void copy(posts.join("\n"), "posts")}>
              {copied === "posts" ? <Check size={17}/> : <Instagram size={17}/>}
              {copied === "posts" ? t.copied : t.copyPosts} · {posts.length}
            </button> : <p>{t.noPosts}</p>}
        </div>}
        {!snapshot && <p className={styles.note}>{t.expires}</p>}
        {active && <button type="button" className={styles.leave} disabled={busy} onClick={() => { reset(); setConfirmLeave(true); }}>
          <LogOut size={16}/>{t.leave}
        </button>}
      </div>
    </>}
    {error && <p role="alert" className={styles.note}>{error}</p>}
  </PlanSheet>;
}
