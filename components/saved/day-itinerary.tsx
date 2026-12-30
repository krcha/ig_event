"use client";

import { CalendarClock, Route, ThumbsDown, ThumbsUp } from "lucide-react";
import { useState } from "react";
import { useLocale } from "@/i18n/client";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { PlanRequestError, type Ballot, type Tally } from "@/lib/user-library/day-plan";
import { itineraryCopy } from "@/lib/user-library/itinerary-copy";
import type { LiveDay } from "@/lib/user-library/live-plans";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { PlanEvent } from "@/lib/user-library/plan-events";
import { ScheduleRow } from "./schedule-row";
import { WalkingRoute } from "./walking-route";
import styles from "./plans.module.css";
import ui from "./itinerary.module.css";

type Section = "schedule" | "votes" | "route";
const empty: Tally = { up: 0, down: 0, mine: 0 };

function Ballots({ event, day, expanded }: { event: PlanEvent; day: LiveDay; expanded: boolean }) {
  const locale = useLocale();
  const { plans } = useUserLibrary();
  const t = itineraryCopy(locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const tally = day.plan?.votes?.[event._id] ?? empty;

  async function vote(value: Ballot) {
    if (busy) return;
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
        return <button type="button" key={value} disabled={busy}
          data-ballot={value} title={label} aria-label={label + " · " + count + " · " + event.title}
          aria-pressed={tally.mine === value} onClick={() => void vote(value)}>
          <Icon aria-hidden size={15}/>{expanded && label} <b>{count}</b>
        </button>;
      })}
    </div>
    {error && <p role="alert" className={styles.note}>{error}</p>}
  </>;
}

type Props = { date: string; rows: PlanEvent[]; active?: LiveDay; readOnly: boolean; incomplete: boolean };

export function DayItinerary({ date, rows, active, readOnly, incomplete }: Props) {
  const [section, setSection] = useState<Section>("schedule");
  const t = itineraryCopy(useLocale());
  const tally = (item: PlanEvent) => active?.plan?.votes?.[item._id] ?? empty;
  const ranked = section === "votes";
  const sorted = ranked ? [...rows].sort((a, b) =>
    tally(b).up - tally(a).up || tally(a).down - tally(b).down) : rows;
  const tabs: Section[] = active ? ["schedule", "votes", "route"] : ["schedule", "route"];

  return <div className={ui.itinerary}>
    <div className={ui.tabs} role="group" aria-label={t.schedule + " / " + t.route}>
      {tabs.map(tab => {
        const Icon = tab === "route" ? Route : tab === "votes" ? ThumbsUp : CalendarClock;
        return <button key={tab} aria-pressed={section === tab} type="button" data-planner-view={tab}
          onClick={() => setSection(tab)}><Icon aria-hidden size={15} />{t[tab]}</button>;
      })}
    </div>
    {section === "route" ? <WalkingRoute date={date} events={rows} active={active} readOnly={readOnly} incomplete={incomplete} /> :
      <>
        {ranked && <div className={ui.explain}>
          <p>{t.voteHint}</p><small>{t.rankHint}</small>
        </div>}
        <ol className={styles.timeline} aria-label={t[section]} aria-busy={incomplete}>
          {sorted.map(event => <ScheduleRow key={event._id} event={event} readOnly={readOnly}>
            {active && <Ballots event={event} day={active} expanded={ranked} />}
          </ScheduleRow>)}
        </ol>
      </>}
  </div>;
}
