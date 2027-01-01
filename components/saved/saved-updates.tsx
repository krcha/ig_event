"use client";

import { useEffect, useMemo, useState } from "react";
import { Bell, ChevronDown } from "lucide-react";
import { PlanPost } from "./plan-post";
import { useLocale } from "@/i18n/client";
import { formatPublicDate } from "@/lib/i18n/display";
import { savedFacts } from "@/lib/user-library/saved-changes";
import { checkGuestSaves, type GuestCheck } from "@/lib/user-library/check-guest-saves";
import type { SavedLibraryEvent } from "./saved-library-panel";

const copy = {
  sr: {
    heading: "Izmene i novi detalji", price: "Cena", date: "Datum", time: "Vreme", title: "Naziv",
    venue: "Mesto", address: "Adresa", notice: "Obaveštenje organizatora", cancelled: "Otkazano",
    postponed: "Odloženo", unavailable: "Više nije dostupno", soldOut: "Rasprodato",
    failed: "Neke promene nije moguće proveriti. Podaci sa uređaja mogu biti zastareli.",
    retry: "Pokušaj ponovo", checking: "Proveravamo sačuvane događaje…",
  },
  en: {
    heading: "Changes and new details", price: "Price", date: "Date", time: "Time", title: "Title",
    venue: "Venue", address: "Address", notice: "Organizer update", cancelled: "Cancelled",
    postponed: "Postponed", unavailable: "No longer available", soldOut: "Sold out",
    failed: "Some updates could not be checked. Device copies may be out of date.",
    retry: "Try again", checking: "Checking saved events…",
  },
  ru: {
    heading: "Изменения и новые сведения", price: "Цена", date: "Дата", time: "Время", title: "Название",
    venue: "Место", address: "Адрес", notice: "Сообщение организатора", cancelled: "Отменено",
    postponed: "Перенесено", unavailable: "Больше недоступно", soldOut: "Билеты распроданы",
    failed: "Не все изменения удалось проверить. Данные на устройстве могут устареть.",
    retry: "Попробовать снова", checking: "Проверяем сохранённые события…",
  },
  de: {
    heading: "Änderungen und Neuigkeiten",
    price: "Preis",
    date: "Datum",
    time: "Uhrzeit",
    title: "Titel",
    venue: "Ort",
    address: "Adresse",
    notice: "Hinweis des Veranstalters",
    cancelled: "Abgesagt",
    postponed: "Verschoben",
    unavailable: "Nicht mehr verfügbar",
    soldOut: "Ausverkauft",
    failed: "Einige Änderungen konnten nicht geprüft werden. Die Daten auf deinem Gerät sind eventuell veraltet.",
    retry: "Erneut versuchen",
    checking: "Gemerkte Events werden geprüft…",
  },
  fr: {
    heading: "Modifications et nouveautés",
    price: "Prix",
    date: "Date",
    time: "Heure",
    title: "Titre",
    venue: "Lieu",
    address: "Adresse",
    notice: "Message de l’organisateur",
    cancelled: "Annulé",
    postponed: "Reporté",
    unavailable: "Plus disponible",
    soldOut: "Complet",
    failed: "Certaines modifications n’ont pas pu être vérifiées. Les données de cet appareil peuvent être obsolètes.",
    retry: "Réessayer",
    checking: "Vérification des événements enregistrés…",
  },
  es: {
    heading: "Cambios y novedades",
    price: "Precio",
    date: "Fecha",
    time: "Hora",
    title: "Título",
    venue: "Lugar",
    address: "Dirección",
    notice: "Aviso del organizador",
    cancelled: "Cancelado",
    postponed: "Aplazado",
    unavailable: "Ya no disponible",
    soldOut: "Agotado",
    failed: "No se pudieron comprobar algunos cambios. Los datos del dispositivo pueden estar desactualizados.",
    retry: "Reintentar",
    checking: "Comprobando eventos guardados…",
  },
  it: {
    heading: "Modifiche e novità",
    price: "Prezzo",
    date: "Data",
    time: "Ora",
    title: "Titolo",
    venue: "Luogo",
    address: "Indirizzo",
    notice: "Avviso dell’organizzatore",
    cancelled: "Annullato",
    postponed: "Rinviato",
    unavailable: "Non più disponibile",
    soldOut: "Esaurito",
    failed: "Alcune modifiche non sono state verificate. I dati sul dispositivo potrebbero essere obsoleti.",
    retry: "Riprova",
    checking: "Verifica eventi salvati…",
  },
};

export function useGuestUpdates(events: SavedLibraryEvent[], today: string, ready: boolean) {
  const [attempt, setAttempt] = useState(0);
  // Group votes and presence updates replace the containing array, not the
  // saved snapshots. Keep verification in flight unless those snapshots change.
  const snapshots = useMemo(() => JSON.stringify(ready
    ? events.filter(event => !event.status && event.date >= today) : []), [events, today, ready]);
  const guests = useMemo<SavedLibraryEvent[]>(() => JSON.parse(snapshots), [snapshots]);
  const [result, setResult] = useState<{ guests: SavedLibraryEvent[]; attempt: number; data: GuestCheck }>();
  useEffect(() => {
    if (!guests.length) return;
    const controller = new AbortController();
    void checkGuestSaves(guests, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ guests, attempt, data });
    });
    return () => controller.abort();
  }, [guests, attempt]);
  const data = result?.guests === guests && result.attempt === attempt ? result.data : null;
  const current = useMemo(() => {
    if (!data) return events;
    return events.flatMap<SavedLibraryEvent>(event => {
      const row = data.checked.get(event._id);
      return row === null ? [] : [row ?? event];
    });
  }, [events, data]);
  return {
    events: current, failed: data?.failed ?? false, checking: guests.length > 0 && !data,
    unavailable: data ? [...data.checked.values()].filter(row => row === null).length : 0,
    retry: () => setAttempt(value => value + 1),
  };
}

export function SavedUpdates({ guest, notices }: {
  guest: ReturnType<typeof useGuestUpdates>;
  notices: { unavailable: number; cancelled: number; postponed: number };
}) {
  const locale = useLocale();
  const text = copy[locale];
  const changed = guest.events.filter(event => event.changes?.length);
  const counts = { ...notices, unavailable: notices.unavailable + guest.unavailable };
  const hasUpdates = changed.length + counts.cancelled + counts.postponed + counts.unavailable;
  function details(event: SavedLibraryEvent) {
    const facts = savedFacts(event);
    return event.changes?.map(key => {
      if (key === "soldOut" || key === "cancelled" || key === "title" || key === "notice") return text[key];
      const value = key === "date" && Number.isFinite(Date.parse(event.date))
        ? formatPublicDate(locale, event.date, { day: "numeric", month: "short", year: "numeric" })
        : facts[key];
      return text[key] + " " + (value || "—");
    }).join(" · ");
  }

  return (
    <div role="status" className={hasUpdates || guest.failed ? "space-y-2 text-sm" : "sr-only"}>
      {guest.checking ? <p className="sr-only">{text.checking}</p> : null}
      {guest.failed ? <p>{text.failed} <button type="button" className="underline" onClick={guest.retry}>{text.retry}</button></p> : null}
      {hasUpdates ? (
        <details className="group space-y-2 text-sm" open={counts.cancelled + counts.postponed > 0}>
          <summary className="flex min-h-10 cursor-pointer items-center gap-2 font-semibold">
            <Bell aria-hidden="true" className="h-4 w-4 text-primary" />{text.heading} · {hasUpdates}
            <ChevronDown size={15} className="ml-auto text-primary group-open:rotate-180" aria-hidden/>
          </summary>
          {(["cancelled", "postponed", "unavailable"] as const).map(key =>
            counts[key] ? <p key={key}>{text[key]} · {counts[key]}</p> : null)}
          {changed.length ? <ul className="divide-y divide-border">
            {changed.map(event => (
              <li className="break-words py-2" key={event._id}>
                <PlanPost className="text-left font-semibold underline underline-offset-4" event={event}/>
                <p className="mt-1 text-muted-foreground">{details(event)}</p>
              </li>
            ))}
          </ul> : null}
        </details>
      ) : null}
    </div>
  );
}
