import { canonicalizeSourceUrl } from "../domain/source-url.ts";
import type { Locale } from "../../i18n/config";

export function reviewedUpdateText(locale: Locale, text: string) {
  if (locale === "en") return text;
  const time = /^Start confirmed by the venue at (\d{2}:\d{2})\.$/u.exec(text)?.[1];
  if (time) return locale === "sr" ? "Lokal je potvrdio početak u " + time + "." : "Начало в " + time + " подтверждено площадкой.";
  if (text === "The venue also lists this performance in its programme.") {
    return locale === "sr" ? "Isti nastup je i na programu lokala." : "Это выступление также есть в программе площадки.";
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
    update.sourceEventId === event._id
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
