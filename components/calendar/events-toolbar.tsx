"use client";
import { LocalizedElement, PublicText } from "@/components/i18n/public-text";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { replaceCalendarDiscoveryFilters } from "./calendar-discovery-query";
import { Heart, Search } from "lucide-react";
import { AutoApplyFilterForm } from "./auto-apply-filter-form";
import { OpenNowFilter } from "./open-now-filter";
import { AGENDA_SORT_OPTIONS, type AgendaSortMode } from "@/lib/events/agenda-sort-options";
import { useUserLocation } from "@/components/travel/user-location";
import styles from "./mobile-events-home.module.css";

export function EventsToolbar({ query, sortMode, openNowActive, openNowHref, refreshAt }: {
  query?: string; sortMode: AgendaSortMode; openNowActive: boolean; openNowHref: string;
  refreshAt: number | null;
}) {
  const following = useSearchParams().get("following") === "1";
  const { position, requestLocation } = useUserLocation();
  const [selectedSort, setSelectedSort] = useState(sortMode);
  useEffect(() => setSelectedSort(sortMode), [sortMode]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current && document.activeElement !== input.current) input.current.value = query ?? "";
  }, [query]);
  return <LocalizedElement as="section" className={styles.toolbar} aria-label="Pretraga i filteri">
    <AutoApplyFilterForm searchDebounceMs={300}>
      <div className={styles.searchForm}>
        <label className={styles.searchLabel}>
          <Search aria-hidden="true" size={19} />
          <span className="sr-only"><PublicText text={"Pretraži događaje"} /></span>
          <LocalizedElement as="input" ref={input} className={styles.search} data-calendar-mobile-search-input="true" name="q" type="search" defaultValue={query ?? ""} placeholder="Događaj, mesto ili žanr" autoComplete="off" />
        </label>
      </div>
    <div className={styles.primaryFilters}>
      <OpenNowFilter active={openNowActive} appearance="events" href={openNowHref} refreshAt={refreshAt} selectedSort={selectedSort} />
      <div className={styles.sortForm}>
        <label><span className="sr-only"><PublicText text={"Sortiranje"} /></span><LocalizedElement as="select" aria-label="Sortiranje" className={styles.sort} name="sort" data-calendar-sort-select="true" value={selectedSort} onChange={event => {
          const next = event.target.value as AgendaSortMode;
          setSelectedSort(next);
          if (next === "distance" && !position) requestLocation();
        }}>
          {AGENDA_SORT_OPTIONS.map(option => <option key={option.value} value={option.value}><PublicText text={option.label} /></option>)}
        </LocalizedElement></label>
      </div>
      <LocalizedElement as="button" type="button" className={styles.following} data-calendar-following="true"
        aria-label="Samo mesta koja pratim" title="Samo mesta koja pratim" aria-pressed={following}
        onClick={() => replaceCalendarDiscoveryFilters({ following: following ? null : "1" })}>
        <Heart aria-hidden="true" size={18} fill={following ? "currentColor" : "none"} />
      </LocalizedElement>
    </div>
    </AutoApplyFilterForm>
  </LocalizedElement>;
}
