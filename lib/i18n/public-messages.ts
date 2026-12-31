import type { Locale } from "@/i18n/config";
import seed from "./public-message-seed.json" with { type: "json" };
import additional from "./public-message-extra.json" with { type: "json" };
import supplement from "./public-message-supplement.json" with { type: "json" };

type Translation = Record<Locale, string>;
const extra = {
  ...additional,
  ...supplement,
  "Program": { sr:"Program", en:"Upcoming", ru:"Афиша", de:"Programm", fr:"À venir", es:"Agenda", it:"Programma" },
  "O mestu": { sr:"O mestu", en:"About", ru:"О месте", de:"Infos", fr:"Infos", es:"Información", it:"Info" },
  "Novi izbor u 0:00": {sr:"Novi izbor u 0:00",en:"New picks at midnight",ru:"Новая подборка в 0:00",de:"Neue Auswahl um 0:00",fr:"Nouvelle sélection à minuit",es:"Nueva selección a medianoche",it:"Nuova selezione a mezzanotte"},
  "Odluke za ostale kategorije ostaju.": {sr:"Odluke za ostale kategorije ostaju.",en:"Your picks in other categories stay the same.",ru:"Выбор в остальных категориях сохранится.",de:"Deine Auswahl in anderen Kategorien bleibt erhalten.",fr:"Tes choix dans les autres catégories restent inchangés.",es:"Se mantienen tus selecciones en otras categorías.",it:"Le scelte nelle altre categorie rimangono invariate."},
  "Ponovo biraš sve kategorije za ovaj dan.": {sr:"Ponovo biraš sve kategorije za ovaj dan.",en:"Start over in all categories for this day.",ru:"Начни заново во всех категориях этого дня.",de:"Starte für diesen Tag in allen Kategorien neu.",fr:"Recommence pour toutes les catégories de cette journée.",es:"Vuelve a elegir en todas las categorías de este día.",it:"Ricomincia in tutte le categorie per questo giorno."},
  "Tickets": { sr: "Ulaznice", en: "Tickets", ru: "Билеты", de: "Tickets", fr: "Billets", es: "Entradas", it: "Biglietti" },
  "Loading events...": { sr: "Učitavamo događaje…", en: "Loading events…", ru: "Загружаем события…", de: "Events werden geladen…", fr: "Chargement des événements…", es: "Cargando eventos…", it: "Caricamento eventi…" },
  "Loading event counts...": { sr: "Učitavamo broj događaja…", en: "Loading event counts…", ru: "Загружаем число событий…", de: "Eventanzahl wird geladen…", fr: "Calcul du nombre d’événements…", es: "Contando eventos…", it: "Conteggio eventi…" },
  "Event count unavailable": { sr: "Broj događaja nije dostupan", en: "Event count unavailable", ru: "Число событий недоступно", de: "Eventanzahl nicht verfügbar", fr: "Nombre d’événements indisponible", es: "Recuento de eventos no disponible", it: "Conteggio eventi non disponibile" },
  "Udaljeno od mene": { sr: "Udaljeno od mene", en: "Distance from me", ru: "Расстояние от меня", de: "Entfernung", fr: "Distance", es: "Distancia", it: "Distanza" },
  "Izbor grada": { sr: "Izbor grada", en: "Choose a city", ru: "Выбор города", de: "Stadt wählen", fr: "Choisir une ville", es: "Elegir ciudad", it: "Scegli città" },
  "Uključi lokaciju za najbliže događaje. Do tada su poređani po vremenu.": { sr: "Uključi lokaciju za najbliže događaje. Do tada su poređani po vremenu.", en: "Enable location to see the nearest events. Until then, events are sorted by time.", ru: "Разрешите геолокацию, чтобы увидеть ближайшие события. Пока они отсортированы по времени.", de: "Aktiviere die Ortung für Events in deiner Nähe. Bis dahin sind sie nach Uhrzeit sortiert.", fr: "Active la localisation pour voir les événements proches. En attendant, ils sont triés par heure.", es: "Activa la ubicación para ver eventos cercanos. Mientras tanto, se ordenan por hora.", it: "Attiva la posizione per vedere gli eventi più vicini. Per ora sono ordinati per orario." },
  "Lokacija nije dostupna. Dozvoli lokaciju i pokušaj ponovo.": { sr: "Lokacija nije dostupna. Dozvoli lokaciju i pokušaj ponovo.", en: "Location is unavailable. Allow location access and try again.", ru: "Геолокация недоступна. Разрешите доступ и попробуйте снова.", de: "Standort nicht verfügbar. Erlaube den Zugriff und versuch es erneut.", fr: "Position indisponible. Autorise l’accès et réessaie.", es: "Ubicación no disponible. Permite el acceso e inténtalo de nuevo.", it: "Posizione non disponibile. Consenti l’accesso e riprova." },
  "Tražimo lokaciju…": { sr: "Tražimo lokaciju…", en: "Finding your location…", ru: "Определяем местоположение…", de: "Standort wird ermittelt…", fr: "Recherche de ta position…", es: "Buscando tu ubicación…", it: "Ricerca della tua posizione…" },
  "Tražimo tvoju lokaciju…": { sr: "Tražimo tvoju lokaciju…", en: "Finding your location…", ru: "Определяем местоположение…", de: "Standort wird ermittelt…", fr: "Recherche de ta position…", es: "Buscando tu ubicación…", it: "Ricerca della tua posizione…" },
  "Koristi moju lokaciju": { sr: "Koristi moju lokaciju", en: "Use my location", ru: "Использовать моё местоположение", de: "Meinen Standort nutzen", fr: "Utiliser ma position", es: "Usar mi ubicación", it: "Usa la mia posizione" },
  "Sortiranje događaja": { sr: "Sortiranje događaja", en: "Sort events", ru: "Сортировка событий", de: "Events sortieren", fr: "Trier les événements", es: "Ordenar eventos", it: "Ordina eventi" },
  "Preporučeno": { sr: "Preporučeno", en: "Recommended", ru: "Рекомендуемое", de: "Empfohlen", fr: "Recommandé", es: "Recomendado", it: "Consigliati" },
} as Record<string, Translation>;

export function publicText(locale: Locale, value: string): string {
  const key = value.replace(/\s+/gu, " ").trim();
  const capitalized = key.charAt(0).toUpperCase() + key.slice(1);
  const translated = extra[key] ?? (seed as Record<string, Translation>)[key]
    ?? extra[capitalized] ?? (seed as Record<string, Translation>)[capitalized];
  if (translated) return value.replace(value.trim(), translated[locale]);
  if (/^Вход свободный[.!]?$/iu.test(key)) return publicText(locale, "Free entry");
  const tiers = /^Presale (\d+(?:[,.]\d{3})? RSD); at the door (\d+(?:[,.]\d{3})? RSD)$/iu.exec(key);
  if (tiers) {
    const [advance, door] = {
      sr: ["Pretprodaja", "na ulazu"], en: ["Presale", "at the door"], ru: ["Предпродажа", "на входе"],
      de: ["Vorverkauf", "Abendkasse"], fr: ["Prévente", "sur place"],
      es: ["Venta anticipada", "en puerta"], it: ["Prevendita", "all’ingresso"],
    }[locale];
    return `${advance} ${tiers[1]} · ${door} ${tiers[2]}`;
  }
  const relativeDay = /^In (\d+) days$/u.exec(key);
  if (relativeDay) return new Intl.RelativeTimeFormat(locale === "sr" ? "sr-Latn" : locale, { numeric: "always" }).format(Number(relativeDay[1]), "day");
  const relativeTime = /^(Tonight|Tomorrow|In \d+ days)( · .+)$/u.exec(key);
  if (relativeTime) return `${publicText(locale, relativeTime[1])}${relativeTime[2]}`;
  const ages = /^Ages (\d+[–-]\d+)(.*)$/u.exec(key);
  if (ages) return `${{ sr: "Uzrast", en: "Ages", ru: "Возраст", de: "Alter", fr: "Âge", es: "Edades", it: "Età" }[locale]} ${ages[1]}${ages[2]}`;
  const prefixes: Array<[RegExp, Record<Locale, string>]> = [
    [/^–(\d{2}:\d{2})$/u, { sr: "do ", en: "until ", ru: "до ", de: "bis ", fr: "jusqu’à ", es: "hasta ", it: "fino alle " }],
    [/^Show Instagram post for (.+)$/u, { sr: "Prikaži Instagram objavu: ", en: "Show Instagram post for ", ru: "Показать публикацию Instagram: ", de: "Instagram-Beitrag anzeigen für ", fr: "Voir la publication Instagram de ", es: "Ver publicación de Instagram de ", it: "Mostra post Instagram di " }],
    [/^Hide Instagram post for (.+)$/u, { sr: "Sakrij Instagram objavu: ", en: "Hide Instagram post for ", ru: "Скрыть публикацию Instagram: ", de: "Instagram-Beitrag ausblenden für ", fr: "Masquer la publication Instagram de ", es: "Ocultar publicación de Instagram de ", it: "Nascondi post Instagram di " }],
    [/^Save (.+)$/u, { sr: "Sačuvaj: ", en: "Save ", ru: "Сохранить: ", de: "Merken · ", fr: "Enregistrer ", es: "Guardar ", it: "Salva " }],
    [/^Unsave (.+)$/u, { sr: "Ukloni iz sačuvanih: ", en: "Unsave ", ru: "Удалить из сохранённого: ", de: "Nicht mehr merken · ", fr: "Retirer des favoris · ", es: "Quitar de guardados · ", it: "Rimuovi dai salvati · " }],
    [/^Open details for (.+)$/u, { sr: "Otvori detalje: ", en: "Open details for ", ru: "Открыть подробности: ", de: "Details anzeigen · ", fr: "Ouvrir les détails de ", es: "Abrir detalles de ", it: "Apri dettagli di " }],
    [/^Open (.+)$/u, { sr: "Otvori: ", en: "Open ", ru: "Открыть: ", de: "Öffnen · ", fr: "Ouvrir ", es: "Abrir ", it: "Apri " }],
    [/^Radno vreme mesta: (.+)$/u, { sr: "Radno vreme mesta: ", en: "Venue opening hours: ", ru: "Часы работы места: ", de: "Öffnungszeiten · ", fr: "Horaires du lieu · ", es: "Horario del lugar · ", it: "Orari del luogo · " }],
    [/^Status source (\d+)$/u, { sr: "Izvor statusa ", en: "Status source ", ru: "Источник статуса ", de: "Statusquelle ", fr: "Source du statut ", es: "Fuente del estado ", it: "Fonte dello stato " }],
    [/^Hours source (\d+)$/u, { sr: "Izvor radnog vremena ", en: "Hours source ", ru: "Источник часов работы ", de: "Quelle der Öffnungszeiten ", fr: "Source des horaires ", es: "Fuente del horario ", it: "Fonte degli orari " }],
    [/^Ukloni iz izbora: (.+)$/u, { sr: "Ukloni iz izbora: ", en: "Remove from picks: ", ru: "Убрать из подборки: ", de: "Aus Auswahl entfernen · ", fr: "Retirer de la sélection · ", es: "Quitar de la selección · ", it: "Togli dalla selezione · " }],
    [/^(?:Otvori detalje događaja|Detalji događaja): (.+)$/u, { sr: "Detalji događaja: ", en: "Event details: ", ru: "Подробности события: ", de: "Eventdetails · ", fr: "Détails de l’événement · ", es: "Detalles del evento · ", it: "Dettagli evento · " }],
    [/^Pregledani događaji: (.+)$/u, { sr: "Pregledani događaji: ", en: "Reviewed events: ", ru: "Просмотренные события: ", de: "Angesehene Events · ", fr: "Événements consultés · ", es: "Eventos vistos · ", it: "Eventi visti · " }],
    [/^Ponovo biraj: (.+)$/u, { sr: "Ponovo biraj: ", en: "Choose again: ", ru: "Выбрать заново: ", de: "Neu wählen · ", fr: "Choisir à nouveau · ", es: "Volver a elegir · ", it: "Scegli di nuovo · " }],
    [/^Vrati poslednju odluku: (.+)$/u, { sr: "Vrati poslednju odluku: ", en: "Undo last decision: ", ru: "Отменить последнее решение: ", de: "Letzte Wahl rückgängig · ", fr: "Annuler le dernier choix · ", es: "Deshacer última elección · ", it: "Annulla ultima scelta · " }],
    [/^Vraćena poslednja kartica: (.+)$/u, { sr: "Vraćena poslednja kartica: ", en: "Last card restored: ", ru: "Последняя карточка восстановлена: ", de: "Letzte Karte wiederhergestellt · ", fr: "Dernière carte rétablie · ", es: "Última tarjeta restaurada · ", it: "Ultima scheda ripristinata · " }],
    [/^Sviđa ti se: (.+)$/u, { sr: "Sviđa ti se: ", en: "Liked: ", ru: "Нравится: ", de: "Gefällt dir · ", fr: "J’aime · ", es: "Te gusta · ", it: "Ti piace · " }],
    [/^Preskočeno: (.+)$/u, { sr: "Preskočeno: ", en: "Skipped: ", ru: "Пропущено: ", de: "Übersprungen · ", fr: "Ignoré · ", es: "Omitido · ", it: "Saltato · " }],
  ];
  for (const [pattern, prefix] of prefixes) {
    const match = pattern.exec(key);
    if (match) return `${prefix[locale]}${match[1]}`;
  }
  const inferredTime = /^Najavljeni početak: (.+)\. Pretpostavljeni završetak prema zatvaranju mesta: (.+)\.$/u.exec(key);
  if (inferredTime) return {
    sr: `Najavljeni početak: ${inferredTime[1]}. Pretpostavljeni završetak prema zatvaranju mesta: ${inferredTime[2]}.`,
    en: `Announced start: ${inferredTime[1]}. End inferred from venue closing: ${inferredTime[2]}.`,
    de: `Angekündigter Beginn um ${inferredTime[1]}. Voraussichtliches Ende bei Schließung um ${inferredTime[2]}.`,
    fr: `Début annoncé à ${inferredTime[1]}. Fin estimée à la fermeture à ${inferredTime[2]}.`,
    es: `Inicio anunciado a las ${inferredTime[1]}. Fin estimado al cierre a las ${inferredTime[2]}.`,
    it: `Inizio annunciato alle ${inferredTime[1]}. Fine stimata alla chiusura alle ${inferredTime[2]}.`,
    ru: `Объявленное начало: ${inferredTime[1]}. Окончание предполагается по закрытию места: ${inferredTime[2]}.`,
  }[locale];
  return value;
}
