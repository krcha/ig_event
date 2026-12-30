import { normalizeTaxonomyText } from "../taxonomy/venue-types.ts";

// Public venue identities reviewed against the programme on 2026-12-30.
// A venue ID takes precedence over a text match. A visiting troupe or
// promoter at another location does not inherit the host's hours.
const hosts: Record<string, string> = {
  k174mjht3nv92zvp2cb1qmspy5897vh9: "Teatar na brdu",
  k175z97fpzt4tj97tarfkzvbrx897ks4: "Narodno pozorište u Beogradu",
  k176wj235d0z03vv24hja92zd1897v0a: "Atelje 212",
  k17cfx1s3qm09maxncb64qeepd8hx0ec: "Teatar Vuk",
  k176mtx7mdj88e3kcyxknmgx2d8md393: "Cineplexx Ušće Shopping Center",
  k17bxvgdvjfwd92aa4drwbndn5896bzb: "Bitef teatar",
  k17c7vb4g90trweythhbbjhaxn8hxwtr: "Kulturni centar Čukarica",
  k1737pcxq0drd70881amjkswmx8mccvt: "Bioskop Dragan Gaga Nikolić",
  k177cby57143wkhs02n0q9d6rn896fff: "Madlenianum Opera & Theater",
  k176pkf9er6efby39bpj1amsk58bb6jw: "Reflektor teatar",
  k17etybjz4df4rj4tf9nfcpf51897wj4: "Takovska 17",
  k172xcmnd3qw4jqgcswwwrykw5896new: "Kolarac",
  k173dd6zq9bsh37d07m108xm6n897ef8: "Novi bioskop Zvezda",
};
const byName = new Map(Object.entries(hosts).map(([id, name]) => [normalizeTaxonomyText(name), id]));

// Published running times in minutes. Never export these as announced ends
// or use a ticket office's closing hour to cut short a performance.
const durations = new Map<string, number>([
  // https://operatheatremadlenianum.com/krcko-orascic
  ["k177cby57143wkhs02n0q9d6rn896fff:krcko orascic", 90],
  ["k177cby57143wkhs02n0q9d6rn896fff:krcka orascica", 90],
  // https://atelje212.rs/predstave/avgust-u-okrugu-osejdz/?pismo=lat
  ["k176wj235d0z03vv24hja92zd1897v0a:avgust u okrugu osejdz", 165],
  // https://teatarvuk.rs/dzepovi-puni-kamenja/?prostorterminid=1015
  ["k17cfx1s3qm09maxncb64qeepd8hx0ec:dzepovi puni kamenja", 85],
  // https://takovska17.com/predstava/cicine-stolice/
  ["k17etybjz4df4rj4tf9nfcpf51897wj4:cicine stolice", 60],
  // https://fivestarsfilms.rs/portfolio/oce-nas/
  ["k1737pcxq0drd70881amjkswmx8mccvt:oce nas", 90],
  // https://www.bfi.org.uk/film/ccf3909b-3000-56fc-b372-bf164cfc34d9/play-misty-for-me
  ["k173dd6zq9bsh37d07m108xm6n897ef8:play misty for me 1971", 102],
  // https://www.festival-cannes.com/en/f/minotaur/
  ["k172xcmnd3qw4jqgcswwwrykw5896new:minotaur", 140],
  // https://www.krstarica.com/bioskopi/?film=bts-world-tour-arirang-in-jakarta-live-viewing
  ["k176mtx7mdj88e3kcyxknmgx2d8md393:bts world tour arirang in jakarta", 195],
]);

// Visitor limits for browsing only. A gallery schedule cannot close a hall
// in the same building. Conflicting or omitted days stay unknown.
export function reviewedClosingHour(venueId: string | undefined, outing: string, title?: string): number | undefined {
  if (!venueId || !Object.hasOwn(hosts, venueId)) return;
  const weekday = new Date(outing + "T12:00:00Z").getUTCDay();
  const workday = weekday >= 1 && weekday <= 5;
  // UK Parobrod, Kapetan Misina 6a. https://ukparobrod.rs/kontakt/
  if (venueId === "k1737pcxq0drd70881amjkswmx8mccvt" && (workday || weekday === 6)) return 22;
  // KC Cukarica, Turgenjevljeva 5. Weekday listings agree.
  // https://webtrag.rs/firma/cultural-center-cukarica-beograd
  // https://www.decijigrad.rs/organizacije/kulturni-centar-cukarica/
  if (venueId === "k17c7vb4g90trweythhbbjhaxn8hxwtr" && workday) return 22;
  // https://www.kolarac.rs/kontakt/
  if (venueId === "k172xcmnd3qw4jqgcswwwrykw5896new" &&
      /\b(?:izlozb\w*|galerij\w*|exhibition|gallery)\b/.test(normalizeTaxonomyText(title))) {
    if (workday) return 22;
    if (weekday === 6) return 16;
  }
}

export function reviewedProgramme(event: {venueId?: string; venue?: string; title?: string}) {
  const id = event.venueId || byName.get(normalizeTaxonomyText(event.venue));
  if (!id || !Object.hasOwn(hosts, id)) return { culturalVenue: false };
  return { culturalVenue: true, durationMinutes: durations.get(`${id}:${normalizeTaxonomyText(event.title)}`) };
}
