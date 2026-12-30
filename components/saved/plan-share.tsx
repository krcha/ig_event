"use client";

import { Check, ChevronRight, ClipboardCopy, Instagram, Link2, LoaderCircle, Share2, Users, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "@/i18n/client";
import { formatEventCount, formatPublicDate } from "@/lib/i18n/display";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { dayHref, loadSelection, PlanRequestError, postLinks, projectDay, rememberPlan, requestPlan } from "@/lib/user-library/day-plan";
import { MAX_PLAN_EVENTS } from "@/lib/user-library/shared-plan-store";
import styles from "./plans.module.css";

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
    onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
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
  // Only a group editor may forward a separate write credential.
  group?: { viewToken: string; editToken?: string };
  publicPage?: boolean;
};

export function PlanActions(props: ShareProps) {
  const t = planCopy(useLocale());
  const [mode, setMode] = useState<"share" | "invite">();
  return <>
    <div className={styles.actions}>
      <button type="button" className={styles.primary} onClick={() => setMode("share")}>
        <Share2 size={17} aria-hidden />{t.share}
      </button>
      {(!props.publicPage || props.group?.editToken) && <button type="button" className={styles.secondary} onClick={() => setMode("invite")}>
        <Users size={18} aria-hidden />{t.invite}
      </button>}
    </div>
    {mode && <ShareSheet {...props} key={props.date + mode} invite={mode === "invite"} close={() => setMode(undefined)} />}
  </>;
}

function ShareSheet({ date, events, group, invite, publicPage, close }: ShareProps & { invite: boolean; close: () => void }) {
  const locale = useLocale();
  const t = planCopy(locale);
  const { planStorageKey } = useUserLibrary();
  const [chosen, setChosen] = useState(() => new Set(events.map(e => e._id)));
  const [catalog, setCatalog] = useState<PlanEvent[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [manual, setManual] = useState("");
  const eventKeys = events.map(e => e._id).join(".");
  const ids = events.filter(e => chosen.has(e._id)).map(e => e._id);
  const edit = invite ? group?.editToken ?? created : undefined;
  const token = invite ? edit : group?.viewToken;
  const link = token ? dayHref(locale, { token }) : dayHref(locale, { date, ids });
  const url = new URL(link, window.location.origin).href;
  const selected = publicPage ? events : projectDay(catalog ?? [], date, ids);
  const posts = postLinks(selected);
  const label = formatPublicDate(locale, date, { weekday: "long", day: "numeric", month: "long" });

  useEffect(() => {
    if (invite || publicPage) return;
    const controller = new AbortController();
    setFailed(false);
    void loadSelection(date, eventKeys.split("."), controller.signal).then(rows => {
      if (!controller.signal.aborted) setCatalog(rows);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [date, retry, invite, publicPage, eventKeys]);

  function resetFeedback() { setManual(""); setCopied(""); setError(""); }
  async function copy(text: string, what: string) {
    resetFeedback();
    try { await navigator.clipboard.writeText(text); setCopied(what); }
    catch { setManual(text); }
  }
  async function share() {
    resetFeedback();
    try { await navigator.share({ title: t.shared + " · " + label, url }); }
    catch (reason) {
      if (!(reason instanceof DOMException && reason.name === "AbortError")) await copy(url, "link");
    }
  }
  async function create() {
    setCreating(true);
    resetFeedback();
    try {
      const plan = await requestPlan({ action: "create", date, ids });
      setCreated(plan.editToken);
      if (planStorageKey) rememberPlan(planStorageKey, { date, token: plan.editToken! });
    } catch (reason) {
      setError(reason instanceof PlanRequestError && reason.status === 404 ? t.missing : t.updateFailed);
    } finally { setCreating(false); }
  }
  const ready = !!token || ids.length > 0;
  return <PlanSheet title={invite ? t.invite : t.share} close={close}>
    <p className={styles.subhead}>{label} · {formatEventCount(locale, group ? events.length : ids.length)}</p>
    <p className={styles.note}>{invite ? t.inviteHint : t.viewOnly} {invite || group ? t.expires : ""}</p>
    {!publicPage && !created && events.length > 1 && <details className={styles.selection}>
      <summary>{t.choose} <span>{ids.length} / {events.length}</span></summary>
      <fieldset disabled={creating}>
        <label><input type="checkbox" checked={ids.length === events.length} onChange={e => {
          setChosen(new Set(e.target.checked ? events.map(event => event._id) : [])); resetFeedback();
        }} />{t.all}</label>
        {events.map(event => <label key={event._id}>
          <input type="checkbox" checked={chosen.has(event._id)} onChange={() => {
            const next = new Set(chosen);
            if (!next.delete(event._id)) next.add(event._id);
            setChosen(next); resetFeedback();
          }} />
          <span>{event.title}<small>{event.venue}</small></span>
        </label>)}
      </fieldset>
    </details>}
    <div className={styles.commands}>
      {invite && !edit ? <>
        {ids.length > MAX_PLAN_EVENTS && <p className={styles.note}>{t.full}</p>}
        <button type="button" className={styles.primary} onClick={create} disabled={creating || !ids.length || ids.length > MAX_PLAN_EVENTS}>
          {creating ? <LoaderCircle size={18} className="animate-spin"/> : <Users size={18}/>}{t.create}
        </button>
      </> : <>
        <button type="button" className={styles.primary} onClick={() => copy(url, "link")} disabled={!ready}>
          {copied === "link" ? <Check size={18} /> : <Link2 size={18} />}
          {copied === "link" ? t.copied : invite ? t.inviteLink : t.publicLink}
        </button>
        {typeof navigator.share === "function" && <button type="button" className={styles.secondary} onClick={share} disabled={!ready}>
          <Share2 size={17} />{t.shareVia}
        </button>}
        {created && <a className={styles.secondary} href={link}>{t.openGroup}<ChevronRight size={18} /></a>}
      </>}
      {!invite && <div className={styles.posts}>
        {failed ? <button type="button" className={styles.secondary} onClick={() => setRetry(retry + 1)}><Instagram size={18}/>{t.posts} · {t.retry}</button>
          : !catalog && !publicPage ? <p role="status">{t.preparing}</p> : posts.length ?
            <button type="button" className={styles.secondary} onClick={() => copy(posts.join("\n"), "posts")}>
              {copied === "posts" ? <Check size={18} /> : <Instagram size={18}/>}
              {copied === "posts" ? t.copied : t.copyPosts} · {posts.length}
            </button> : <p>{t.noPosts}</p>}
        {catalog && selected.length < ids.length && <p>{t.missing}</p>}
      </div>}
      {error && <p role="alert">{error}</p>}
      <span role="status" className="sr-only">{copied ? t.copied : ""}</span>
      {manual && <label className={styles.manual}><span><ClipboardCopy size={16} />{t.manualCopy}</span>
        <textarea autoFocus readOnly value={manual} onFocus={e => e.target.select()} onClick={e => e.currentTarget.select()} />
      </label>}
    </div>
  </PlanSheet>;
}
