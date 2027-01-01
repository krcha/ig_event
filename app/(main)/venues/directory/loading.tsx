import { PublicText } from "@/components/i18n/public-text";

export default function DirectoryLoading() {
  return <main className="app-page gap-4" aria-busy="true">
    <p role="status" className="mt-16 text-2xl font-semibold"><PublicText text="Venue directory" /></p>
    <div className="h-11 rounded-xl bg-muted" aria-hidden />
    <div className="grid gap-x-8 motion-safe:animate-pulse md:grid-cols-2" aria-hidden>
      {Array.from({ length: 6 }, (_, index) => <div key={index} className="space-y-3 border-t border-border py-4">
        <div className="h-5 w-2/5 rounded bg-muted" />
        <div className="h-4 w-3/4 rounded bg-muted" />
      </div>)}
    </div>
  </main>;
}
