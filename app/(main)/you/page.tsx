import type { Metadata } from "next";
import { getLocale as getMetadataLocale } from "@/i18n/server";
import { SITE_COPY } from "@/lib/i18n/seo";
import { YouProfilePanel, GuestProfile } from "@/components/auth/you-profile-panel";
import styles from "@/components/auth/profile.module.css";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getMetadataLocale();
  return { title: SITE_COPY[locale].profileTitle, robots: { index: false, follow: false } };
}

export default function YouPage() {
  return (
    <main className={styles.page}>
      {process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ? <YouProfilePanel /> : <GuestProfile unavailable />}
    </main>
  );
}
