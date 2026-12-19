"use client";

import { ArrowRight, LocateFixed } from "lucide-react";
import { useState } from "react";
import { useLocale } from "@/i18n/client";
import { publicText } from "@/lib/i18n/public-messages";
import { MUSIC_GENRES, type MusicGenre } from "@/lib/taxonomy/event-discovery";
import type { compassAreas, CompassPlan, PlanChoice } from "@/lib/travel/compass-plan";
import { travelText } from "@/lib/travel/copy";
import { formatTravelDuration } from "@/lib/travel/duration";
import { getBelgradeNow } from "@/lib/venues/venue-open-now";
import { useUserLocation } from "./user-location";
import styles from "./compass-flow.module.css";

export function CompassPlanForm({ areas, plan, onSubmit, onBack }: {
  areas: typeof compassAreas;
  plan?: CompassPlan;
  onSubmit: (plan: CompassPlan) => void;
  onBack: () => void;
}) {
  const locale = useLocale();
  const t = (key: Parameters<typeof travelText>[1]) => travelText(locale, key);
  const { position, error, status, requestLocation } = useUserLocation();
  const [start, setStart] = useState(plan?.area?.label ?? (position || plan ? "" : areas[0]?.label ?? ""));
  const needsGps = !start && !position;
  return <main className={styles.page} data-compass-phase="plan">
    <div className={styles.headingRow}><h1 className={styles.heading}>{t("next")}</h1>
      <button className={styles.textButton} type="button" onClick={onBack}>{t("back")}</button>
    </div>
    <form className={styles.planForm} onSubmit={event => {
      event.preventDefault();
      if (needsGps) { requestLocation(); return; }
      const values = new FormData(event.currentTarget);
      const mode = values.get("mode");
      const budget = String(values.get("budget")).replace(/[., ]/g, "");
      onSubmit({
        area: areas.find(area => area.label === start),
        budget: budget ? Number(budget) : undefined,
        maxMinutes: Number(values.get("minutes")) || undefined,
        genre: MUSIC_GENRES.find(genre => genre.key === values.get("genre"))?.key,
        mode: mode === "foot" || mode === "car" ? mode : undefined,
      });
    }}>
      <label>{t("origin")}
        <select name="origin" value={start} onChange={event => setStart(event.target.value)}>
          <option value="">{t("gps")}</option>
          {areas.map(area => <option key={area.label}>{area.label}</option>)}
        </select>
      </label>
      {needsGps && error ? <p role="status" className={styles.error}>{error}</p> : null}
      <label>{t("music")}
        <select name="genre" defaultValue={plan?.genre ?? ""}>
          <option value="">{t("anyMusic")}</option>
          {MUSIC_GENRES.map(({ key, label }) => <option key={key} value={key}>{publicText(locale, label)}</option>)}
        </select>
      </label>
      <label>{t("travelMode")}
        <select name="mode" defaultValue={plan?.mode ?? ""}>
          <option value="">{t("automatic")}</option>
          <option value="foot">{t("walk")}</option>
          <option value="car">{t("drive")}</option>
        </select>
      </label>
      <div className={styles.planLimits}>
        <label>{t("timeLimit")}
          <input type="number" inputMode="numeric" name="minutes" min="1" max="1440" step="1"
            placeholder={t("unlimited")} defaultValue={plan?.maxMinutes} />
        </label>
        <label>{t("budget")}
          <input type="text" inputMode="numeric" name="budget" pattern="[0-9]{1,6}|[0-9]{1,3}[., ][0-9]{3}"
            placeholder={t("unlimited")} defaultValue={plan?.budget} aria-describedby="budget-info" />
        </label>
      </div>
      <p id="budget-info" className={styles.muted}>{t("budgetInfo")}</p>
      <button type="submit" className={styles.primary} disabled={needsGps && status === "loading"}>
        {needsGps ? <><LocateFixed size={17} aria-hidden="true" />{t(status === "loading" ? "locating" : "locate")}</>
          : <>{t("find")}<ArrowRight size={17} aria-hidden="true" /></>}
      </button>
    </form>
  </main>;
}

export function CompassPlanResults({ plan, choices, unknownPrices, onSelect, pickChanged }: {
  plan: CompassPlan;
  choices: PlanChoice[];
  unknownPrices: number;
  pickChanged: boolean;
  onSelect: (place: PlanChoice) => void;
}) {
  const locale = useLocale();
  const t = (key: Parameters<typeof travelText>[1]) => travelText(locale, key);
  const genreName = (genre: MusicGenre) => publicText(locale, MUSIC_GENRES.find(item => item.key === genre)!.label);
  const summary = [plan.area?.label ?? t("gps"), plan.genre && genreName(plan.genre),
    plan.maxMinutes && `≤ ${formatTravelDuration(plan.maxMinutes, locale)}`,
    plan.budget !== undefined && `≤ ${plan.budget} RSD`].filter(Boolean).join(" · ");
  return <section className={styles.planResults} aria-label={t("suggestions")}>
    <p className={styles.planSummary}>{summary}</p>
    {pickChanged ? <p className={styles.muted} role="status">{t("pickChanged")}</p> : null}
    <p className={styles.muted} role="status">{choices.length ? t("planReason") : t("noPicks")}</p>
    {choices.map((choice, index) => {
      const programme = choice.event;
      const after = choice.afterArrival;
      return <button key={choice.id} type="button" className={styles.pick} data-plan-rank={index + 1} onClick={() => onSelect(choice)}>
        <span className={styles.pickRank}>{index === 3 ? t("backup") : `#${index + 1}`} · {choice.name}<ArrowRight size={16} aria-hidden="true" /></span>
        <strong>{programme?.title ?? t("venueOnly")}</strong>
        {programme ? <span>{[...programme.taxonomy.genres.map(genreName),
          choice.musicProfile?.evidence === "estimate" && t("musicEstimated"),
          choice.priceRsd === 0 ? t("free") : programme.ticketPrice ? `${t("admission")} · ${programme.ticketPrice}` : t("priceUnknown"),
        ].filter(Boolean).join(" · ")}</span> : null}
        <span className={styles.pickTime}>{t("arrival")} ≈ {getBelgradeNow(choice.arrival).time} · {formatTravelDuration(choice.travelMinutes, locale)} {t(choice.travelMode === "car" ? "drive" : "walk")}{choice.travelMode === "car" ? " · " + t("taxiWait") : ""}</span>
        {after ? <span>{t(after.until)} ≈ {after.minutes === 0 ? "< " : ""}{formatTravelDuration(Math.max(1, after.minutes), locale)}</span> : null}
        {programme && !choice.eventEndKnown ? <span>{t("unknownEnd")}</span> : null}
        {choice.preference ? <span>{t(choice.preference)}</span> : null}
      </button>;
    })}
    {unknownPrices ? <p className={styles.muted}>{t("unknownPrices")} · {unknownPrices}</p> : null}
  </section>;
}
