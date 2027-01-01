import { getClerkPublishableKey } from "@/lib/utils/env";
import type { Metadata } from "next";
import { getLocale as getMetadataLocale } from "@/i18n/server";
import { SITE_COPY, SITE_ORIGIN } from "@/lib/i18n/seo";
import { YouProfilePanel, GuestProfile } from "@/components/auth/you-profile-panel";
import styles from "@/components/auth/profile.module.css";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getMetadataLocale();
  return { title: SITE_COPY[locale].profileTitle, robots: { index: false, follow: false } };
}

export default function YouPage() {
  return (
    <main className={styles.page}>
      {getClerkPublishableKey() ? <YouProfilePanel /> : process.env.VERCEL === "1"
        ? <GuestProfile accountOrigin={SITE_ORIGIN} />
        : <GuestProfile unavailable />}
    </main>
  );
}
