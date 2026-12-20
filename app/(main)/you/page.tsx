
import { LocalizedElement } from "@/components/i18n/public-text";
import { getLocale as getMetadataLocale } from "@/i18n/server";
import { SITE_COPY } from "@/lib/i18n/seo";

import { PublicText } from "@/components/i18n/public-text";
import type { Metadata } from "next";
import { Download } from "lucide-react";
import { TasteReset } from "@/components/providers/taste-provider";
import { PageBackLink } from "@/components/navigation/page-back-link";
import { YouProfilePanel } from "@/components/auth/you-profile-panel";
import { LocalizedLink as Link } from "@/components/i18n/public-text";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getMetadataLocale();
  return { title: SITE_COPY[locale].profileTitle, robots: { index: false, follow: false } };
}

export default function YouPage() {
  const installLink = (
    <LocalizedElement as="a" className="button-secondary mx-auto gap-2" href="/install#install-guide-title" lang="sr-Latn">
      <Download aria-hidden="true" className="h-4 w-4" /><PublicText text={"Instaliraj EventZeka App"} /></LocalizedElement>
  );

  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) {
    return (
      <main className="app-page gap-3 sm:gap-4" lang="sr-Latn">
        <PageBackLink fallbackHref="/" />
        <section className="hero-panel px-4 py-8 text-center sm:px-6">
          <h1 className="text-2xl font-semibold tracking-[-0.025em] sm:text-4xl"><PublicText text={"Prijava trenutno nije dostupna"} /></h1>
          <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-muted-foreground"><PublicText text={"Pokušaj ponovo kasnije. Sačuvani događaji na ovom uređaju ostaju dostupni u Saved."} /></p>
          <Link className="button-secondary mt-4 min-h-11 px-4" href="/"><PublicText text={"Nazad na događaje"} /></Link>
        </section>
        <TasteReset />
        {installLink}
      </main>
    );
  }

  return (
    <main className="app-page gap-3 pb-[calc(7.5rem+env(safe-area-inset-bottom))] sm:gap-4 md:pb-9">
      <PageBackLink fallbackHref="/" />
      <YouProfilePanel />
      {installLink}
    </main>
  );
}
