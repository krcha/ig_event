import { canonicalizeSourceUrl } from "../domain/source-url.ts";
import type { Locale } from "../../i18n/config";

export function reviewedUpdateText(locale: Locale, text: string) {
  if (locale === "en") return text;
  if (text === "Details confirmed across announcements.") return {
    sr: "Detalji su dopunjeni iz drugih najava.",
    ru: "Подробности дополнены по другим анонсам.",
    de: "Details aus weiteren Ankündigungen ergänzt.",
    fr: "Détails complétés à partir des autres annonces.",
    es: "Detalles ampliados con otros anuncios.",
    it: "Dettagli integrati da altri annunci.",
  }[locale];
  const time = /^Start confirmed by the venue at (\d{2}:\d{2})\.$/u.exec(text)?.[1];
  if (time) return {
    sr: `Lokal je potvrdio početak u ${time}.`,
    ru: `Начало в ${time} подтверждено площадкой.`,
    de: `Beginn um ${time} Uhr vom Veranstaltungsort bestätigt.`,
    fr: `Le lieu confirme le début à ${time}.`,
    es: `El local confirma el inicio a las ${time}.`,
    it: `Il locale conferma l’inizio alle ${time}.`,
  }[locale];
  if (text === "The venue also lists this performance in its programme.") {
    return {
      sr: "Isti nastup je i na programu lokala.", ru: "Это выступление также есть в программе площадки.",
      de: "Dieser Auftritt steht auch im Programm des Veranstaltungsortes.",
      fr: "Ce spectacle figure aussi au programme du lieu.",
      es: "Esta actuación también figura en el programa del local.",
      it: "Lo spettacolo è anche nel programma del locale.",
    }[locale];
  }
  return text;
}

export type ReviewedSourceUpdate = {
  text: string;
  sourceUrl: string;
  sourceEventId: string;
};

type EventWithReviewedSourceUpdate = {
  _id: string;
  instagramPostUrl?: string;
  reviewedSourceUpdate?: ReviewedSourceUpdate;
};

export function getPublicReviewedSourceUpdate(event: EventWithReviewedSourceUpdate):
  { text: string; sourceUrl: string } | null {
  const update = event.reviewedSourceUpdate;
  const text = update?.text.replace(/\s+/gu, " ").trim() ?? "";
  if (
    !update ||
    !text ||
    text.length > 240 ||
    !update.sourceEventId ||
    (update.sourceEventId === event._id && text !== "Details confirmed across announcements.")
  ) {
    return null;
  }

  const primarySource = canonicalizeSourceUrl("instagram", event.instagramPostUrl);
  const updateSource = canonicalizeSourceUrl("instagram", update.sourceUrl);
  if (
    !primarySource.ok ||
    !updateSource.ok ||
    primarySource.value.canonicalUrl === updateSource.value.canonicalUrl
  ) {
    return null;
  }

  return { text, sourceUrl: updateSource.value.canonicalUrl };
}
