import type { Metadata } from "next";
import { LOCALES, LOCALE_LANGUAGE_TAGS, localizeHref, type Locale } from "../../i18n/config.ts";

export const SITE_ORIGIN = "https://eventzeka.com";
export const OG_LOCALES: Record<Locale, string> = { sr: "sr_RS", en: "en_RS", ru: "ru_RS", de: "de_DE", fr: "fr_FR", es: "es_ES", it: "it_IT" };

export const SITE_COPY = {
  sr: {
    homeTitle: "Dešavanja u Beogradu: žurke i koncerti",
    description: "Dešavanja u Beogradu danas i za vikend: pronađi žurke, koncerte, kvizove i izložbe. Izaberi datum i saznaj gde da izađeš.",
    calendarTitle: "Događaji u Beogradu",
    mapTitle: "Mapa događaja",
    mapDescription: "Izaberi dan i pogledaj gde se održavaju koncerti, žurke, DJ nastupi i kulturni događaji.",
    directoryTitle: "Mesta u Beogradu: noćni život i kultura",
    directoryDescription: "Istraži klubove, barove, koncertne prostore, galerije, pozorišta i druga mesta u Beogradu, uz lokacije i zvanične Instagram profile.",
    installTitle: "Instaliraj EventZeka App",
    installDescription: "Dodaj EventZeka App na početni ekran. Uputstvo za iPhone, Android i računar.",
    savedTitle: "Sačuvani događaji i mesta", profileTitle: "Tvoj profil", accountTitle: "Tvoj nalog",
    venueTitle: "događaji i informacije o mestu", page: "Strana", belgrade: "Beograd", events: "Događaji", venues: "Mesta",
  },
  en: {
    homeTitle: "Belgrade events: parties and concerts",
    description: "Find events in Belgrade today and this weekend: parties, concerts, quizzes and exhibitions. Choose a date and plan your next night out.",
    calendarTitle: "Belgrade events",
    mapTitle: "Event map",
    mapDescription: "Choose a day and see where concerts, club nights, DJ sets and cultural events are happening.",
    directoryTitle: "Belgrade venues: nightlife and culture guide",
    directoryDescription: "Explore Belgrade clubs, bars, concert spaces, galleries, theatres and cultural venues, with locations and official Instagram profiles.",
    installTitle: "Install EventZeka App",
    installDescription: "Add EventZeka App to your home screen. Instructions for iPhone, Android and desktop.",
    savedTitle: "Saved events and venues", profileTitle: "Your profile", accountTitle: "Your account",
    venueTitle: "venue events and information", page: "Page", belgrade: "Belgrade", events: "Events", venues: "Venues",
  },
  ru: {
    homeTitle: "События в Белграде: вечеринки и концерты",
    description: "События в Белграде сегодня и в выходные: вечеринки, концерты, квизы и выставки. Выберите дату и спланируйте отдых.",
    calendarTitle: "События в Белграде",
    mapTitle: "Карта событий",
    mapDescription: "Выберите день и посмотрите, где проходят концерты, вечеринки, DJ-сеты и культурные события.",
    directoryTitle: "Места Белграда: ночная жизнь и культура",
    directoryDescription: "Клубы, бары, концертные площадки, галереи, театры и культурные пространства Белграда: адреса и официальные профили Instagram.",
    installTitle: "Установить EventZeka App",
    installDescription: "Добавьте EventZeka App на главный экран. Инструкции для iPhone, Android и компьютера.",
    savedTitle: "Сохранённые события и места", profileTitle: "Ваш профиль", accountTitle: "Ваш аккаунт",
    venueTitle: "события и информация о месте", page: "Страница", belgrade: "Белград", events: "События", venues: "Места",
  },
  de: {
    homeTitle: "Events in Belgrad – Partys und Konzerte",
    description: "Was läuft heute und am Wochenende in Belgrad? Finde Partys, Konzerte, Quizabende und Ausstellungen für dein Datum.",
    calendarTitle: "Events in Belgrad",
    mapTitle: "Eventkarte",
    mapDescription: "Wähle einen Tag und finde Konzerte, Partys, DJ-Sets und Kulturveranstaltungen auf der Karte.",
    directoryTitle: "Nachtleben und Kultur in Belgrad",
    directoryDescription: "Entdecke Clubs, Bars, Konzertsäle, Galerien und Theater in Belgrad mit Adressen und offiziellen Instagram-Profilen.",
    installTitle: "EventZeka App installieren",
    installDescription: "Füge die EventZeka App zum Startbildschirm hinzu. Anleitung für iPhone, Android und Computer.",
    savedTitle: "Gemerkte Events und Orte",
    profileTitle: "Dein Profil",
    accountTitle: "Dein Konto",
    venueTitle: "Events und Infos zum Ort",
    page: "Seite",
    belgrade: "Belgrad",
    events: "Events",
    venues: "Orte",
  },
  fr: {
    homeTitle: "Sortir à Belgrade – soirées et concerts",
    description: "Que faire à Belgrade aujourd’hui et ce week-end ? Choisis une date pour trouver des soirées, concerts, quiz et expositions.",
    calendarTitle: "Événements à Belgrade",
    mapTitle: "Carte des événements",
    mapDescription: "Choisis une date pour situer les concerts, soirées, DJ sets et événements culturels sur la carte.",
    directoryTitle: "Vie nocturne et culture à Belgrade",
    directoryDescription: "Explore les clubs, bars, salles de concert, galeries et théâtres de Belgrade avec leurs adresses et comptes Instagram officiels.",
    installTitle: "Installer EventZeka App",
    installDescription: "Ajoute EventZeka App à ton écran d’accueil. Guide pour iPhone, Android et ordinateur.",
    savedTitle: "Événements et lieux favoris",
    profileTitle: "Ton profil",
    accountTitle: "Ton compte",
    venueTitle: "événements et infos pratiques",
    page: "Page",
    belgrade: "Belgrade",
    events: "Événements",
    venues: "Lieux",
  },
  es: {
    homeTitle: "Eventos en Belgrado – fiestas y conciertos",
    description: "Descubre fiestas, conciertos, concursos y exposiciones en Belgrado hoy y este fin de semana. Elige una fecha y planea tu salida.",
    calendarTitle: "Eventos en Belgrado",
    mapTitle: "Mapa de eventos",
    mapDescription: "Elige un día y consulta dónde hay conciertos, fiestas, sesiones de DJ y actividades culturales.",
    directoryTitle: "Vida nocturna y cultura en Belgrado",
    directoryDescription: "Explora discotecas, bares, salas de conciertos, galerías y teatros de Belgrado con sus direcciones y perfiles oficiales de Instagram.",
    installTitle: "Instalar EventZeka App",
    installDescription: "Añade EventZeka App a tu pantalla de inicio. Instrucciones para iPhone, Android y ordenador.",
    savedTitle: "Eventos y lugares guardados",
    profileTitle: "Tu perfil",
    accountTitle: "Tu cuenta",
    venueTitle: "eventos e información del lugar",
    page: "Página",
    belgrade: "Belgrado",
    events: "Eventos",
    venues: "Lugares",
  },
  it: {
    homeTitle: "Eventi a Belgrado – feste e concerti",
    description: "Scopri feste, concerti, quiz e mostre a Belgrado oggi e nel fine settimana. Scegli una data e organizza la tua serata.",
    calendarTitle: "Eventi a Belgrado",
    mapTitle: "Mappa degli eventi",
    mapDescription: "Scegli un giorno e scopri dove si tengono concerti, feste, DJ set ed eventi culturali.",
    directoryTitle: "Vita notturna e cultura a Belgrado",
    directoryDescription: "Esplora club, bar, sale da concerto, gallerie e teatri di Belgrado con indirizzi e profili Instagram ufficiali.",
    installTitle: "Installa EventZeka App",
    installDescription: "Aggiungi EventZeka App alla schermata Home. Istruzioni per iPhone, Android e computer.",
    savedTitle: "Eventi e luoghi salvati",
    profileTitle: "Il tuo profilo",
    accountTitle: "Il tuo account",
    venueTitle: "eventi e informazioni sul luogo",
    page: "Pagina",
    belgrade: "Belgrado",
    events: "Eventi",
    venues: "Luoghi",
  },
} as const;

export function localizedAbsoluteUrl(path: string, locale: Locale): string {
  return new URL(localizeHref(path, locale), SITE_ORIGIN).toString();
}

export function localizedAlternates(path: string, locale: Locale, readyLocales: readonly Locale[] = LOCALES) {
  return {
    canonical: localizedAbsoluteUrl(path, locale),
    ...(readyLocales.includes(locale) ? { languages: Object.fromEntries([
      ...readyLocales.map(value => [value === "sr" ? "sr-Latn" : value, localizedAbsoluteUrl(path, value)]),
      ["x-default", localizedAbsoluteUrl(path, "sr")],
    ]) } : {}),
  };
}

export function localizedMetadata(options: {
  locale: Locale; path: string; title: string; description?: string; type?: "article" | "website";
  index?: boolean; follow?: boolean; image?: string | null; readyLocales?: readonly Locale[];
}): Metadata {
  const { locale, path, title, description, type = "website", index = true, follow = true, image, readyLocales = LOCALES } = options;
  const canIndex = index && readyLocales.includes(locale);
  const images = [{ url: image ? new URL(image, SITE_ORIGIN).toString() : `${SITE_ORIGIN}/api/og?locale=${locale}`, alt: title }];
  return {
    title: path === "/" ? { absolute: `${title} | Event Zeka` } : title,
    ...(description ? { description } : {}),
    alternates: localizedAlternates(path, locale, readyLocales),
    openGraph: {
      title: `${title} | Event Zeka`, description, type,
      locale: OG_LOCALES[locale], alternateLocale: readyLocales.filter(value => value !== locale).map(value => OG_LOCALES[value]),
      siteName: "Event Zeka", url: localizedAbsoluteUrl(path, locale),
      ...(images ? { images } : {}),
    },
    twitter: { card: "summary_large_image", title: `${title} | Event Zeka`, description, ...(images ? { images: images.map(value => value.url) } : {}) },
    robots: { index: canIndex, follow, googleBot: { index: canIndex, follow, "max-image-preview": "large", "max-snippet": -1, "max-video-preview": -1 } },
  };
}

export function getHomeFaqItems(locale: Locale) {
  return {
    sr: [
      { question: "Koje događaje mogu da pronađem na Event Zeka?", answer: "Pronađi žurke, koncerte, izložbe, pozorišne predstave i druge događaje u Beogradu. Izaberi datum u kalendaru i pogledaj program." },
      { question: "Da li Event Zeka mogu da koriste turisti?", answer: "Da. Interfejs je dostupan na sedam jezika. Pogledaj najavljene termine, mesta, izvođače, dostupne informacije o ulaznicama i originalne Instagram objave." },
      { question: "Kako da pronađem događaj?", answer: "Izaberi datum, pretraži naziv događaja, izvođača ili mesto, pa otvori detalje i originalnu najavu. Nazivi i sadržaj objave ostaju onakvi kakvi su najavljeni." },
    ],
    en: [
      { question: "What events can I find on Event Zeka?", answer: "Find club nights, concerts, exhibitions, theatre and other events in Belgrade. Choose a calendar date to see what's on." },
      { question: "Is Event Zeka useful for tourists?", answer: "Yes. The interface is available in seven languages, with announced times, venues, artists, available ticket information and original Instagram sources." },
      { question: "How do I find an event?", answer: "Choose a date, search for an event, artist or venue, then open the details and original announcement. Announced names and original posts retain their original wording." },
    ],
    ru: [
      { question: "Какие события можно найти на Event Zeka?", answer: "Вечеринки, концерты, выставки, спектакли и другие события Белграда. Выберите дату в календаре, чтобы посмотреть программу." },
      { question: "Подходит ли Event Zeka туристам?", answer: "Да. Интерфейс доступен на семи языках. В карточках указаны объявленное время, места, участники, доступная информация о билетах и исходные публикации Instagram." },
      { question: "Как найти событие?", answer: "Выберите дату, найдите событие, артиста или место и откройте подробности и исходный анонс. Названия и оригинальные публикации сохраняют исходный текст." },
    ],
    de: [
      { question: "Welche Events finde ich auf Event Zeka?", answer: "Wähle einen Tag im Kalender für Partys, Konzerte, Ausstellungen, Theater und mehr in Belgrad." },
      { question: "Hilft Event Zeka auch auf Reisen?", answer: "Ja. Die Seite ist in sieben Sprachen verfügbar. Du findest angekündigte Zeiten, Orte, Künstler, Ticketinfos und die Originalbeiträge auf Instagram." },
      { question: "Wie finde ich ein Event?", answer: "Wähle ein Datum und suche nach Event, Künstler oder Ort. In den Details findest du die Originalankündigung. Namen und Beiträge bleiben im Original." },
    ],
    fr: [
      { question: "Quels événements trouver sur Event Zeka ?", answer: "Choisis une date dans le calendrier pour voir les soirées, concerts, expositions et spectacles à Belgrade." },
      { question: "Event Zeka est-il utile en voyage ?", answer: "Oui, le site est disponible en sept langues. Consulte les horaires annoncés, les lieux, les artistes, les informations de billetterie et les publications Instagram d’origine." },
      { question: "Comment trouver un événement ?", answer: "Choisis une date et recherche un événement, un artiste ou un lieu. Ouvre la fiche pour voir l’annonce d’origine. Les noms et les publications restent dans leur langue d’origine." },
    ],
    es: [
      { question: "¿Qué eventos hay en Event Zeka?", answer: "Elige una fecha en el calendario para ver fiestas, conciertos, exposiciones y obras de teatro en Belgrado." },
      { question: "¿Es útil Event Zeka para turistas?", answer: "Sí, está disponible en siete idiomas. Consulta los horarios anunciados, lugares, artistas, información de entradas y publicaciones originales de Instagram." },
      { question: "¿Cómo encuentro un evento?", answer: "Elige una fecha y busca un evento, artista o lugar. Abre los detalles para ver el anuncio original. Se conservan los nombres y textos originales." },
    ],
    it: [
      { question: "Quali eventi trovo su Event Zeka?", answer: "Scegli una data sul calendario per vedere feste, concerti, mostre e spettacoli teatrali a Belgrado." },
      { question: "Event Zeka è utile per chi viaggia?", answer: "Sì, il sito è disponibile in sette lingue. Trovi gli orari annunciati, i luoghi, gli artisti, le informazioni sui biglietti e i post originali su Instagram." },
      { question: "Come trovo un evento?", answer: "Scegli una data e cerca un evento, un artista o un luogo. Apri la scheda per leggere l’annuncio. I nomi e i post restano in lingua originale." },
    ],
  }[locale];
}

export function formatSeoDate(dateKey: string, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_LANGUAGE_TAGS[locale], { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${dateKey}T12:00:00Z`));
}
