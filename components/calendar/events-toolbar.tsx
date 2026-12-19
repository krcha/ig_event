"use client";
import { LocalizedElement, PublicText } from "@/components/i18n/public-text";


import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Search, SlidersHorizontal } from "lucide-react";
import { AutoApplyFilterForm } from "./auto-apply-filter-form";
import { LateOutingFilter, OpenNowFilter } from "./open-now-filter";
import { useEventsUi } from "./events-ui-provider";
import { AGENDA_SORT_OPTIONS, type AgendaSortMode } from "@/lib/events/agenda-sort-options";
import { CalendarVenueSelect } from "./calendar-overview";
import { useUserLocation } from "@/components/travel/user-location";
import styles from "./mobile-events-home.module.css";

export function EventsToolbar({ query, sortMode, openNowActive, openNowHref, lateOuting, lateOutingHref, now, selectedVenueLabel }: {
  query?: string; selectedVenueLabel?: string; sortMode: AgendaSortMode; openNowActive: boolean; openNowHref: string; now: number;
  lateOuting: boolean; lateOutingHref: string;
}) {
  const { filtersOpen, setFiltersOpen } = useEventsUi();
  const { position, requestLocation } = useUserLocation();
  const [selectedSort, setSelectedSort] = useState(sortMode);
  useEffect(() => setSelectedSort(sortMode), [sortMode]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current && document.activeElement !== input.current) input.current.value = query ?? "";
  }, [query]);
  const params = useSearchParams();
  const venue = params.get("venue") || undefined;
  const active = Boolean(venue);

  return <LocalizedElement as="section" className={styles.toolbar} aria-label="Pretraga i filteri">
    <AutoApplyFilterForm searchDebounceMs={300}>
    <div className={styles.searchRow}>
      <div className={styles.searchForm}>
        <label className={styles.searchLabel}>
          <Search aria-hidden="true" size={19} />
          <span className="sr-only"><PublicText text={"Pretraži događaje"} /></span>
          <LocalizedElement as="input" ref={input} className={styles.search} data-calendar-mobile-search-input="true" name="q" type="search" defaultValue={query ?? ""} placeholder="Događaj, mesto ili žanr" autoComplete="off" />
        </label>
      </div>
      <LocalizedElement as="button" className={styles.filterButton} type="button" aria-label="Filteri" title="Filteri" aria-expanded={filtersOpen} aria-controls="events-extra-filters" data-filters-active={active || undefined} onClick={() => setFiltersOpen(!filtersOpen)}>
        <SlidersHorizontal aria-hidden="true" size={20} />
        {active ? <span className={styles.indicator} aria-hidden="true" /> : null}
        <span className="sr-only"><PublicText text={active ? "Dodatne kontrole su aktivne." : "Otvori dodatne kontrole."} /></span>
      </LocalizedElement>
    </div>
    <div className={styles.primaryFilters}>
      <OpenNowFilter active={openNowActive} appearance="events" href={openNowHref} initialNow={now} selectedSort={selectedSort} />
      <LateOutingFilter active={lateOuting} href={lateOutingHref} selectedSort={selectedSort} />
      <div className={styles.sortForm}>
        <label><span className="sr-only"><PublicText text={"Sortiranje"} /></span><LocalizedElement as="select" aria-label="Sortiranje" className={styles.sort} name="sort" data-calendar-sort-select="true" value={selectedSort} onChange={event => {
          const next = event.target.value as AgendaSortMode;
          setSelectedSort(next);
          if (next === "distance" && !position) requestLocation();
        }}>
          {AGENDA_SORT_OPTIONS.map(option => <option key={option.value} value={option.value}><PublicText text={option.label} /></option>)}
        </LocalizedElement></label>
      </div>
    </div>
    {lateOuting ? <p className={styles.lateNote}><PublicText text="Svi večernji događaji, uključujući i one bez najavljene satnice." /></p> : null}
    <div id="events-extra-filters" hidden={!filtersOpen}>
      {filtersOpen ? <label className="mt-2 block text-xs">
        <span className="sr-only"><PublicText text="Venues" /></span>
        <CalendarVenueSelect className={styles.sort} selected={venue} selectedLabel={selectedVenueLabel} />
      </label> : null}
    </div>
    </AutoApplyFilterForm>
  </LocalizedElement>;
}
