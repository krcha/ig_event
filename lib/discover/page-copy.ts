import { addDaysToDateKey, parseDateKeyToUtcNoon } from "../events/nightlife-date.ts";
import { cityLabel, type CityFilter } from "../events/event-city.ts";
import { LOCALE_LANGUAGE_TAGS, type Locale } from "../../i18n/config.ts";

export function getDiscoverPageCopy(selectedDate: string, today: string, locale: Locale = "en", city: CityFilter = "belgrade") {
  const date = parseDateKeyToUtcNoon(selectedDate);
  const dateLabel = date
    ? new Intl.DateTimeFormat(locale === "en" ? "en-US" : LOCALE_LANGUAGE_TAGS[locale], {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "Europe/Belgrade",
      }).format(date)
    : selectedDate;
  if (city !== "belgrade") {
    const location = cityLabel(city, locale) || (city === "all"
      ? { sr: "Svi gradovi", ru: "Все города", en: "All cities", de: "Alle Städte", fr: "Toutes les villes", es: "Todas las ciudades", it: "Tutte le città" }
      : { sr: "Ostali gradovi", ru: "Другие города", en: "Other cities", de: "Weitere Städte", fr: "Autres villes", es: "Otras ciudades", it: "Altre città" })[locale];
    const label = { sr: "Događaji", ru: "События", en: "Events", de: "Events", fr: "Événements", es: "Eventos", it: "Eventi" }[locale];
    const introduction = {
      sr: "Koncerti, žurke, DJ nastupi i kulturni program.",
      de: "Konzerte, Partys, DJ-Sets und Kultur.",
      fr: "Concerts, soirées, DJ sets et sorties culturelles.",
      es: "Conciertos, fiestas, sesiones de DJ y cultura.",
      it: "Concerti, feste, DJ set e cultura.",
      ru: "Концерты, вечеринки, DJ-сеты и культурные события.",
      en: "Concerts, club nights, DJ sets and cultural events.",
    }[locale];
    const title = [label, location, dateLabel].join(" · ");
    return { title, introduction, description: title + ". " + introduction };
  }
  if (locale === "de" || locale === "fr" || locale === "es" || locale === "it") {
    const labels = {
      de: ["Events in Belgrad", "heute Abend", "morgen", "Konzerte, Partys, DJ-Sets und Ausstellungen in Belgrad."],
      fr: ["Sortir à Belgrade", "ce soir", "demain", "Concerts, soirées, DJ sets et expositions à Belgrade."],
      es: ["Eventos en Belgrado", "esta noche", "mañana", "Conciertos, fiestas, sesiones de DJ y exposiciones en Belgrado."],
      it: ["Eventi a Belgrado", "stasera", "domani", "Concerti, feste, DJ set e mostre a Belgrado."],
    }[locale];
    const when = selectedDate === today ? labels[1] : selectedDate === addDaysToDateKey(today, 1) ? labels[2] : dateLabel;
    const title = `${labels[0]} · ${when}`;
    return { title, introduction: labels[3], description: title + ". " + labels[3] };
  }
  if (locale !== "en") {
    const when = selectedDate === today
      ? { sr: "večeras", ru: "сегодня вечером" }[locale]
      : selectedDate === addDaysToDateKey(today, 1)
        ? { sr: "sutra", ru: "завтра" }[locale]
        : dateLabel;
    return locale === "sr" ? {
      title: `Događaji u Beogradu ${when}`,
      introduction: `Koncerti, žurke, DJ nastupi i kultura u Beogradu ${when}.`,
      description: `Pronađi koncerte, žurke, DJ nastupe, izložbe i druge događaje u Beogradu ${when}. Pogledaj mesta, najavljene termine i originalne objave.`,
    } : {
      title: `События в Белграде ${when}`,
      introduction: `Концерты, вечеринки, DJ-сеты и культура в Белграде ${when}.`,
      description: `Концерты, вечеринки, DJ-сеты, выставки и другие события Белграда ${when}. Места, объявленное время и исходные публикации.`,
    };
  }
  const when = selectedDate === today
    ? "tonight"
    : selectedDate === addDaysToDateKey(today, 1)
      ? "tomorrow"
      : `on ${dateLabel}`;

  return {
    title: `Belgrade events ${when}`,
    description: `Find concerts, club nights, DJ sets, exhibitions, and other events in Belgrade ${when}. See venues, announced times, and original event posts.`,
    introduction: `Concerts, club nights, DJ sets, and culture in Belgrade ${when}.`,
  };
}
