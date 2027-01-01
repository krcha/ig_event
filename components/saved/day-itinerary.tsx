"use client";

import { ArrowUpDown, CalendarClock, ChevronDown, CircleHelp, Route, ThumbsDown, ThumbsUp } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useLocale } from "@/i18n/client";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { PlanRequestError, type Ballot, type SharedDay, type Tally } from "@/lib/user-library/day-plan";
import { itineraryCopy } from "@/lib/user-library/itinerary-copy";
import type { LiveDay } from "@/lib/user-library/live-plans";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { byVotes, onRoute, routeRows } from "@/lib/user-library/route-ballots";
import { ScheduleRow } from "./schedule-row";
import { WalkingRoute } from "./walking-route";
import { OutingChecklist, TeamCheckins } from "./outing";
import { useOuting } from "./use-outing";
import styles from "./plans.module.css";
import ui from "./itinerary.module.css";

type Section = "schedule" | "route";
const empty: Tally = { up: 0, down: 0, mine: 0 };

function Ballots({ event, day, tally }: { event: PlanEvent; day?: LiveDay; tally: Tally }) {
  const locale = useLocale();
  const { plans } = useUserLibrary();
  const t = itineraryCopy(locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const included = onRoute(tally);

  async function vote(value: Ballot) {
    if (!day || busy) return;
    setBusy(true);
    setError("");
    try {
      await plans.updateRoute(day, { action: "vote", id: event._id, value: tally.mine === value ? 0 : value });
    } catch (reason) {
      setError(reason instanceof PlanRequestError && reason.status === 429 ? t.limit : planCopy(locale).updateFailed);
    } finally { setBusy(false); }
  }

  return <>
    <div className={ui.ballots} role="group" aria-label={event.title} aria-busy={busy}>
      {([1, -1] as const).map(value => {
        const yes = value === 1;
        const Icon = yes ? ThumbsUp : ThumbsDown;
        const count = yes ? tally.up : tally.down;
        const label = yes ? t.yes : t.no;
        if (!day) return <span className={ui.total} key={value}><Icon aria-hidden size={15}/>
          <span className="sr-only">{label} </span>{count}</span>;
        return <button type="button" key={value} disabled={busy}
          data-ballot={value} title={label} aria-label={label + " · " + count + " · " + event.title}
          aria-pressed={tally.mine === value} onClick={() => void vote(value)}>
          <Icon aria-hidden size={15}/><b>{count}</b>
        </button>;
      })}
      <span className={ui.membership} data-included={included} aria-live="polite">
        {included ? t.onRoute : t.offRoute}
      </span>
    </div>
    {error && <p role="alert" className={styles.note}>{error}</p>}
  </>;
}

type Props = {
  date: string; rows: PlanEvent[]; active?: LiveDay; readOnly: boolean; incomplete: boolean;
  shared?: Pick<SharedDay, "votes" | "order" | "mode" | "firstId">;
};

export function DayItinerary({ date, rows, active, shared, readOnly, incomplete }: Props) {
  const [ranked, setRanked] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const tabs = useRef<HTMLDivElement>(null);
  const t = itineraryCopy(useLocale());
  // Only shared days have ballots. Snapshots and personal bookmarks always keep every stop.
  const votes = useMemo(() => shared ? shared.votes ?? {} : undefined, [shared]);
  const stops = useMemo(() => routeRows(rows, votes), [rows, votes]);
  const outing = useOuting(date, active, stops.map(e => e._id), readOnly);
  const [section, setSection] = useState<Section>(outing.progress ? "route" : "schedule");
  const sorted = useMemo(() => ranked && votes ? byVotes(rows, votes) : rows, [rows, votes, ranked]);

  function switchView(view: Section, reveal = false) {
    setSection(view);
    const button = tabs.current?.querySelector<HTMLButtonElement>("[data-planner-view=" + view + "]");
    button?.focus({ preventScroll: true });
    if (tabs.current && (tabs.current.getBoundingClientRect().top < 70 || (reveal && window.innerHeight < 760))) {
      tabs.current.scrollIntoView({ block: "start" });
    }
  }

  return <div className={ui.itinerary}>
    <div className={ui.tabs} ref={tabs} role="group" aria-label={t.schedule + " / " + t.route}>
      {(["schedule", "route"] as const).map(tab => {
        const Icon = tab === "route" ? Route : CalendarClock;
        return <button key={tab} aria-pressed={section === tab} type="button" data-planner-view={tab}
          onClick={() => switchView(tab)}><Icon aria-hidden size={15} />{t[tab]}
          {shared && <span className={ui.count}>{tab === "route" ? stops.length : rows.length}</span>}
        </button>;
      })}
    </div>
    {!(section === "route" && outing.progress && !outing.preview) && <TeamCheckins outing={outing} stops={stops}/>}
    {outing.error && <p role="alert" className={styles.note}>{outing.error}</p>}
    {section === "route" ? (stops.length
      ? outing.progress && !outing.preview
        ? <OutingChecklist outing={outing} stops={stops} canShare={!!active?.plan?.canEdit && !incomplete}
            focus={() => switchView("route")} />
        : <WalkingRoute date={date} events={stops} active={active} shared={shared} readOnly={readOnly} incomplete={incomplete}
            departure={outing.departure} setDeparture={outing.setDeparture}
            resume={Boolean(outing.progress)} finished={outing.finished}
            start={outing.available ? order => { outing.start(order); switchView("route", true); } : undefined} />
      : <div className={ui.noStops}>
          <Route size={24} aria-hidden />
          <h3>{t.emptyRoute}</h3>
          <p>{t.routeRule}</p>
          <button type="button" className={styles.secondary} onClick={() => switchView("schedule")}>
            {readOnly ? t.schedule : t.backSchedule}
          </button>
        </div>) :
      <>
        {votes && <>
          <div className={ui.scheduleTools}>
            <label className={ui.mode}>
              <ArrowUpDown size={14} aria-hidden/>
              <select value={ranked ? "votes" : "time"} aria-label={t.sortSchedule}
                onChange={e => setRanked(e.target.value === "votes")}>
                <option value="time">{t.byTime}</option>
                <option value="votes">{t.byVotes}</option>
              </select>
              <ChevronDown size={14} aria-hidden/>
            </label>
            <button type="button" aria-label={t.info} title={t.info} aria-expanded={explaining} onClick={() => setExplaining(v => !v)}>
              <CircleHelp size={18} aria-hidden/><span>{t.info}</span>
            </button>
          </div>
          {explaining && <p className={ui.explain}>{t.routeRule} {active && t.voteHint}</p>}
        </>}
        <ol className={styles.timeline} aria-label={t.schedule} aria-busy={incomplete}>
          {sorted.map(event => <ScheduleRow key={event._id} event={event} readOnly={readOnly}
            included={votes ? onRoute(votes[event._id]) : undefined}>
            {votes && <Ballots event={event} day={active} tally={votes[event._id] ?? empty} />}
          </ScheduleRow>)}
        </ol>
        {rows.length > 6 && stops.length > 0 && <button type="button" className={ui.showRoute} onClick={() => switchView("route")}>
          <Route size={17} aria-hidden/>{t.showRoute} · {stops.length}
        </button>}
      </>}
  </div>;
}
