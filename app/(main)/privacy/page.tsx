import { ExternalLink } from "lucide-react";
import { getLocale } from "@/i18n/server";
import { privacyTitle } from "@/lib/i18n/privacy-title";
import { SITE_INSTAGRAM_URL } from "@/lib/seo/site";
import { PageBackLink } from "@/components/navigation/page-back-link";
import { AnalyticsChoice } from "./analytics-choice";
import { notice } from "./notice";
import styles from "./privacy.module.css";

export async function generateMetadata() {
  return { title: privacyTitle[await getLocale()] };
}

export default async function PrivacyPage() {
  const locale = await getLocale();
  const copy = notice[locale];
  return <main className={styles.page} data-analytics-ignore>
    <PageBackLink className={styles.back} fallbackHref="/you" />
    <h1>{privacyTitle[locale]}</h1>
    <p>Event Zeka · <time dateTime="2027-01-01">{new Intl.DateTimeFormat(locale === "sr" ? "sr-Latn" : locale,
      { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date("2027-01-01"))}</time></p>
    {copy.sections.map(([title, body], index) => <section key={title}>
      <h2>{title}</h2><p>{body}</p>
      {index === 4 && <AnalyticsChoice labels={copy.choice} />}
    </section>)}
    <footer>
      <a href={SITE_INSTAGRAM_URL} target="_blank" rel="noopener noreferrer">@eventzeka <ExternalLink size={15} aria-hidden /></a>
      <a href="https://poverenik.rs/zastita-podataka/kako-da-ostvarite-svoja-prava/?script=lat" target="_blank"
        rel="noopener noreferrer">{copy.rights}<ExternalLink size={15} aria-hidden /></a>
    </footer>
  </main>;
}
