import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyOccurrenceRelationshipInvariant } from "../lib/domain/reconciliation/occurrence-relation.ts";
import { PUBLICATION_POLICY_VERSION } from "../lib/domain/publication/policy.ts";
import { isExactServiceMerge } from "../lib/events/exact-service-merge.ts";
import { isBoundDetailSource, readSourceDetails, readSplitSessionPrice } from "../lib/events/source-details.ts";
import { readDoorsOnly } from "../lib/events/visitor-details.ts";
import { describeVisit, visitWarning } from "../lib/events/visit-presentation.ts";
import { loadSourceDetails } from "../convex/eventDomain/publicReads.ts";

const detailPage = readFileSync(new URL("../app/(main)/events/[eventId]/page.tsx", import.meta.url), "utf8");
assert.match(detailPage, /grid grid-cols-1 gap-0 lg:grid-cols-/, "The mobile grid must shrink below a long price label");
assert.match(detailPage, /<EventPriceChip className="[^"]*\[&>span\]:whitespace-normal [^"]*overflow-wrap:anywhere/,
  "Show the full admission terms on narrow event details");

const caption = "Koncert Aurora\nProgram: 22:00–01:00\nUlaz: 900 RSD\nUlaznice: https://tickets.rs/event/aurora_132\nŽanr: jazz";
function fixture(id, overrides = {}, fields = {}) {
  const event = {
    _id: id, instagramPostId: id, instagramPostUrl: "https://www.instagram.com/p/" + id + "/",
    sourceOccurrenceKey: "occurrence-" + id, sourceCaption: caption,
    title: "Koncert Aurora", date: "2099-02-21", venueId: "hall-1", venue: "Koncertna dvorana",
    eventType: "live music", artists: ["Aurora Quartet"], time: "22:00",
    timeSource: "caption", timeConfidence: 1, timeEvidenceText: "22:00", timeStatus: "confirmed", timeEvidenceKind: "start_time_stated",
    dateEvidenceResolvedDate: "2099-02-21", dateEvidenceSource: "poster",
    status: "approved", publicationState: "publishable",
    publicationPolicyVersion: PUBLICATION_POLICY_VERSION,
    publicationReason: "canonical_source_grounding_verified",
    ...overrides,
  };
  return {
    ...event,
    normalizedFieldsJson: JSON.stringify({
      ...event, normalizedVenue: event.venue, normalizedDate: event.date,
      sourceGroundingSourceCaption: event.sourceCaption, moderationAutoApproved: true,
      sourceGroundingTitleVerified: true, identityEvidenceVerified: true, timeEvidenceVerified: true,
      dateEvidenceVerified: true, venueEvidenceVerified: true, structuredEvidenceVerified: true,
      splitEventTotal: 1, materialSourceConflictCount: 0, extractionContractVersion: "event_evidence_v2",
      ...fields,
    }),
  };
}
const primary = fixture("alpha");
const other = fixture("beta");
const details = {
  ticketPrice: "900 RSD", ticketUrl: "https://tickets.rs/event/aurora_132",
  confirmedSchedule: "22:00–01:00", genre: "jazz-blues",
};
assert.deepEqual(readSourceDetails(primary), details);
assert.deepEqual(readSourceDetails(fixture("alpha", { sourceCaption: "Aurora Quartet" }), [other]), details);
assert.deepEqual(readSourceDetails({ ...primary, sourceCaption: "Replaced after extraction" }), {});
const billing = fixture("alpha", { sourceCaption: "Nastupa: Aurora Quartet (@aurora4)" });
assert.deepEqual(readSourceDetails(billing).artistDisplayCredits, ["Aurora Quartet (@aurora4)"]);
assert.equal(readSourceDetails(fixture("alpha", { sourceCaption: "Foto: Aurora Quartet (@aurora4)" })).artistDisplayCredits, undefined);
const bound = [billing, other];
const sources = bound.map((event) => ({
  canonicalSourceUrl: event.instagramPostUrl, sourceDocumentId: event._id, sourceRevision: 2,
  sourceOccurrenceKey: event.sourceOccurrenceKey, sourceIdentity: event.instagramPostId,
  state: "satisfied", venueResolutionStatus: "resolved", venueId: event.venueId, occurrenceDateKey: event.date,
  canonicalEventJson: JSON.stringify({ ...event, requestedStatus: "approved", sourceConflictFields: [] }),
}));
const ctx = { db: {
  query: (name) => {
    assert.equal(name, "sourceOccurrences");
    return { withIndex: () => ({ take: (limit) => sources.slice(0, limit) }) };
  },
  get: (id) => {
    const event = bound.find((row) => row._id === id);
    return { caption: event.sourceCaption, postId: event.instagramPostId, canonicalSourceUrl: event.instagramPostUrl,
      processingStatus: "completed", sourceRevision: 2 };
  },
} };
assert.deepEqual(await loadSourceDetails(ctx, billing), { ...details, artistDisplayCredits: ["Aurora Quartet (@aurora4)"] });
assert.deepEqual(await loadSourceDetails(ctx, { ...billing, status: "pending" }), {});
sources[1].sourceRevision = 1;
assert.deepEqual(await loadSourceDetails(ctx, billing), {});
for (const fields of [
  { title: "Another concert" }, { sourceOccurrencePlanUnverified: true }, { dateRangeExpanded: true },
  { splitEventTotal: 2 }, { multiEventSplitDetected: true }, { sourceConflictProvisionalStart: "23:00" },
  { structuredEvidenceVerified: false }, { materialSourceConflictCount: 1 }, { normalizedVenue: "Elsewhere" },
]) assert.deepEqual(readSourceDetails(fixture("alpha", {}, fields)), {});
for (const sourceCaption of ["Распродато", "Sold-out", "ODLOŽENO", "New venue", "Отменён", "Cancelled"]) {
  assert.deepEqual(readSourceDetails(primary, [fixture("beta", { sourceCaption })]), {});
}
for (const url of [
  "javascript:alert(1)", "http://tickets.rs/event/abc123", "https://tickets.rs.evil.invalid/event/abc123",
  "https://evil.invalid@tickets.rs/event/abc123", "https://tickets.rs/event/abc123?redirect=elsewhere",
  "https://tickets.rs/event/abc123#checkout", "https://ra.co/events/22222%2f..",
  "https://tickets.rs/redirect/abc123", "https://tickets.rs/event/abc123\nTickets: https://ra.co/events/23456",
  "https://tickets.rs/event/abc123\nhttps://other.example/", "https://ticks.rs/event/abc123",
]) assert.equal(readSourceDetails(fixture("alpha", { sourceCaption: "Tickets: " + url })).ticketUrl, undefined);
for (const sourceCaption of ["Cena ulaznice: 800 din", "At the door", "VIP", "Free entry"]) {
  assert.equal(readSourceDetails(primary, [fixture("beta", { sourceCaption })]).ticketPrice, undefined);
}
assert.equal(readSourceDetails({ ...primary, ticketPrice: "1000 RSD" }).ticketPrice, undefined);
assert.equal(readSourceDetails({ ...primary, timeStatus: "inferred" }).confirmedSchedule, undefined);
assert.equal(readSourceDetails(fixture("alpha", { sourceCaption: "Vrata: 22:00–22:15" })).confirmedSchedule, undefined);
assert.equal(readSourceDetails(fixture("alpha", { sourceCaption: "Program: 22:00–21:00" })).confirmedSchedule, undefined);
assert.equal(readSourceDetails(primary, [fixture("beta", { sourceCaption: "Genre: techno" })]).genre, undefined);

const fromCaption = (sourceCaption, overrides = {}) => readSourceDetails(fixture("alpha", { sourceCaption, ...overrides }));
const booking = "📞 Info i rezervacije: +381 60 123 45 67";
const reserveUrl = "https://www.sevenrooms.com/reservations/test-club";
assert.deepEqual(fromCaption(booking + "\nAge limit: 25+ | Dress code: Elegant\nStart 22:00h (ulaz od 21:00h)"), {
  visitorDetails: { phone: "+381601234567", age: 25, doorsAt: "21:00" },
});
assert.deepEqual(fromCaption("Rezervacije na broj 060/123-4567."), { visitorDetails: { phone: "+381601234567" } });
assert.deepEqual(fromCaption("Reservations: " + reserveUrl), { visitorDetails: { bookingUrl: reserveUrl } });
assert.deepEqual(fromCaption("Rezervacije su obavezne.\nRezervacije se vrše putem DM."), {
  visitorDetails: { bookingDm: true, bookingRequired: true },
});
for (const sourceCaption of [
  "Informacije: 060 123 4567", "Foto: +381 60 123 4567", "Rezervacije: 060 123 4567#3",
  "Rezervacije: +381 90 123 4567", "Rezervacije: +1 234 567 8901", "Reservations: javascript:alert(1)",
  "Reservations: " + reserveUrl + "?redirect=https://evil.example/", "Reservations: " + reserveUrl + "/next",
  "Reservations: https://www.sevenrooms.com.evil.example/reservations/test-club",
  "Reservations: http://www.sevenrooms.com/reservations/test-club", "Rezervacije: DM @stranger",
  booking + "\nNema rezervacija", booking + "\n" + booking, booking + "\nTel: 011 123 4567",
  booking + "\nVenue: Different club", booking + "\n📍 Lokacija: Drugi klub", booking + "\n21.02.2099\n22.02.2099", booking + "\n22. februar",
  booking + "\nPrevara", booking + "\nSold out", "Start 20:00h (ulaz od 19:00h)",
  "Vrata: 21h\nVrata: 20h", "Doors: 22h", "Doors open: 23:00", "Age limit: 18+\nAge limit: 25+",
]) assert.equal(fromCaption(sourceCaption).visitorDetails, undefined, sourceCaption);
const bookingRow = fixture("alpha", { sourceCaption: booking });
assert.deepEqual(readSourceDetails(bookingRow, [fixture("beta", { sourceCaption: booking })]), {});
assert.deepEqual(readSourceDetails(fixture("alpha", { sourceCaption: booking }, { splitEventTotal: 2 })), {});
assert.deepEqual(readSourceDetails({ ...bookingRow, sourceCaption: "Revised\n" + booking }), {});

assert.deepEqual(fromCaption("Ulaz je slobodan!"), { ticketPrice: "Free" });
assert.deepEqual(fromCaption("Ulaz: 1.100 RSD"), { ticketPrice: "1100 RSD" });
assert.deepEqual(fromCaption("Ulaz: 20 € po osobi\nDepozit: 500 dinara po osobi\nMinimalna potrošnja: 100 EUR po stolu"), {
  ticketPrice: "20 EUR", visitorDetails: {
    admission: { amount: "20 EUR", unit: "person" }, deposit: { amount: "500 RSD", unit: "person" },
    minimumSpend: { amount: "100 EUR", unit: "table" },
  },
});
for (const sourceCaption of [
  "Garderoba je besplatna", "Free jazz", "Ulaz slobodan do 20h", "Free admission\nVIP 800 RSD",
  "Free entry\nLadies only", "Besplatan ulaz\nUz prijavu", "Free admission\nBefore 21h",
  "Besplatan ulaz\nRezervacija je obavezna.", "Ulaz: 1000", "Ulaz: 2.50 RSD",
  "Ulaz: 800 RSD\nCena ulaznice: 1000 RSD", "Ulaz: 1000 RSD\nPopust za članove",
  "Pretprodaja: 800 RSD\nNa ulazu: 1000 RSD\nVIP: 2000 RSD", "Free entry\nDeposit: 20 EUR",
]) assert.equal(fromCaption(sourceCaption).ticketPrice, undefined, sourceCaption);
const tiers = fromCaption("Pretprodaja: 800 RSD\nNa ulazu: 1.000 RSD");
assert.deepEqual(describeVisit("sr", tiers.ticketPrice).rows, [
  { label: "Pretprodaja", value: "800 RSD" }, { label: "Na ulazu", value: "1000 RSD" },
]);
assert.equal(describeVisit("ru", tiers.ticketPrice).rows[1].label, "На входе");
assert.equal(describeVisit("en", "1200").chip, "1200 · Currency not specified");
assert.equal(describeVisit("sr", "Free").priceUnknown, false);
assert.equal(describeVisit("sr", "TBD").priceUnknown, true);
assert.equal(describeVisit("sr").priceUnknown, true);
const deposit = describeVisit("sr", "Free screening; 900 RSD reservation deposit per person, redeemable on drinks and snacks");
assert.equal(deposit.chip, undefined);
assert.equal(deposit.rows[1].label, "Depozit");
assert.match(deposit.rows[1].value, /^900 RSD po osobi .+piće i grickalice/u);
const packages = fromCaption("CENA KARTE PO OSOBI:\nOd 01.02. do 10.02. – 60 € 20 karata\n(U cenu je uključeno sve – hrana i piće!)", { ticketPrice: "60 €" });
assert.deepEqual(packages.visitorDetails, { mealIncluded: true });
const tables = fromCaption("VAŽNE NAPOMENE ZA REZERVACIJE:\nBarski sto – minimum 4 osobe.\nKontakt: 060 123 4567", { ticketPrice: "10 EUR" });
assert.deepEqual(tables.visitorDetails, { tableTerms: ["Barski sto – minimum 4 osobe."] });
assert.deepEqual(fromCaption("( 1 FAZA traje do 01.02.2099)", { ticketPrice: "I faza: 10 EUR" }).visitorDetails,
  { firstPhaseThrough: "01.02.2099" });

const doorsOnly = { ...primary, time: "TBD", timeStatus: "unknown", timeEvidenceKind: "doors_open_only",
  timeEvidenceText: "Ulaz od 21h", timeSource: "caption", sourceCaption: "⏰ Ulaz od 21h" };
assert.equal(readDoorsOnly(doorsOnly), "21:00");
assert.equal(readDoorsOnly({ ...doorsOnly, timeSource: "poster", timeEvidenceText: "Doors open at 20:30" }), "20:30");
for (const patch of [
  { time: "21:30" }, { timeStatus: "confirmed" }, { status: "pending" }, { venueId: undefined },
  { sourceCaption: "Doors open at 20:00" }, { dateEvidenceResolvedDate: "2099-02-22" },
  { timeEvidenceKind: "not_stated" }, { sourceCaption: "Ulaz od 21h\nUlaz od 22h" },
  { sourceCaption: "Otkazano\nUlaz od 21h" },
  { timeSource: "poster", timeEvidenceText: "Ulaz od 21h, program od 22h" },
]) assert.equal(readDoorsOnly({ ...doorsOnly, ...patch }), undefined);

const hours = (verified) => JSON.stringify({ version: 1, source: "manual", weekly: [], raw: { operatingStatus: {
  status: "temporarily_closed", checkedAt: "2020-02-01T10:00:00Z", sourceUrls: ["https://venue.example/"], verified,
} } });
assert.match(visitWarning("sr", hours(true)), /privremeno zatvoreno/u);
assert.equal(visitWarning("en", hours(false)), undefined);
assert.equal(visitWarning("ru", undefined), undefined);
assert.match(detailPage, /data-venue-warning="true"/u);
assert.deepEqual(fromCaption("⏰ Program: 22h–02h\n🎟️ Cena karte: 1.500 RSD\n🎵 Music genre: blues"), {
  confirmedSchedule: "22:00–02:00", ticketPrice: "1500 RSD", genre: "jazz-blues",
});
assert.deepEqual(fromCaption("Vrata: 21h\nProgram: 22h–02h\nUlaz: 2.50 RSD"), {});
assert.deepEqual(fromCaption("🎫 Ulaznice: Tickets.rs"), { ticketSeller: "Tickets.rs" });
assert.deepEqual(fromCaption("Ulaznice su u prodaji na mtsdvorana.rs i na blagajni mts Dvorane."), { ticketSeller: "mts Dvorana" });
assert.deepEqual(fromCaption("Ulaznice:\nwww.efinity.rs ili eFinity app"), { ticketSeller: "eFinity" });
const sale = "Ulaznice su već dostupne on-line preko bilet.rs servisa.";
const showUrl = "https://app.bilet.rs/show/125";
assert.deepEqual(fromCaption(sale + "\n" + showUrl), { ticketUrl: showUrl });
assert.deepEqual(readSourceDetails(fixture("alpha", { sourceCaption: sale }), [fixture("beta", { sourceCaption: showUrl })]), {});
for (const text of [
  "Ulaznice: Tickets.rs.evil.test", "Ulaznice: @tickets.rs.fake", "Ulaznice: Tickets.rs\nNe kupujte!",
  "👉 Tickets.rs", "Tickets: https://tickets.rs/homepage", "Ulaznice: Tickets.rs\nUlaznice:\nwww.efinity.rs",
  "Photo: " + showUrl, sale + "\n" + showUrl + "?redirect=elsewhere", sale + "\n" + showUrl + "/extra",
  "Karte: https://app.bilet.rs.evil.test/show/125", sale + "\n" + showUrl + "\nRefund",
  "Koncert je otkazan\nUlaznice: Tickets.rs", "Ulaznice: Tickets.rs\nhttps://example.invalid",
]) assert.deepEqual(fromCaption(text), {}, text);
const band = { artists: ["Aurora", "Mika", "Lena"] };
assert.deepEqual(fromCaption("Aurora čine Mika (klavir) i Lena (bubnjevi).", band), {
  artistDisplayCredits: ["Aurora", "Mika (klavir)", "Lena (bubnjevi)"],
});
assert.deepEqual(fromCaption("• Mika: vokal i gitara (član drugog benda).\nLena — bubnjevi\nNevena — bas", band), {
  artistDisplayCredits: ["Aurora", "Mika (vokal i gitara)", "Lena (bubnjevi)"],
});
assert.deepEqual(fromCaption("A concert. Conducted by Mika.", band).artistDisplayCredits, ["Aurora", "Mika (dirigent)", "Lena"]);
for (const text of ["Mika: foto", "Mika — vokal\nMika — bas", "Foto: Mika (bas)", "Mika — vokal i prijatelji", "Lena — bubnjevi\nCancelled"]) {
  assert.equal(fromCaption(text, band).artistDisplayCredits, undefined);
}

const matinee = "🥂 MATINE\n📅 21. februar | 16h–20h\n🎧 DJ A\n🎟️ Ulaz BESPLATAN!";
const evening = "🎆 NOĆNI PROGRAM\n📅 21. februar | od 21h\n🎧 DJ B\n🎟️ Cena karte: 2.500 RSD";
const doubleBill = matinee + "\n\n" + evening;
const makeSession = (index, sourceCaption = doubleBill, overrides = {}, proof = {}) => {
  const title = index === 1 ? "MATINE" : "NOĆNI PROGRAM";
  const artist = index === 1 ? "DJ A" : "DJ B";
  const timeEvidenceText = index === 1 ? "16h–20h" : "od 21h";
  const row = [title, "21. februar", timeEvidenceText, artist].join(" | ");
  return fixture("slot" + index, {
    title, sourceCaption, artists: [artist], time: index === 1 ? "16:00-20:00" : "21:00",
    dateEvidenceSource: "caption", dateEvidenceText: "21. februar", timeSource: "schedule_entry", timeEvidenceText, ...overrides,
  }, {
    multiEventSplitDetected: true, splitSource: "poster_schedule", splitEventIndex: index,
    multiEventSplitCount: 2, splitEventTotal: 2, rowSourceText: row, splitSourceLine: row, ...proof,
  });
};
const first = makeSession(1);
const second = makeSession(2);
assert.equal(readSplitSessionPrice(first), "Free");
assert.equal(readSplitSessionPrice(second), "2500 RSD");
assert.equal(isBoundDetailSource(first), false);
assert.deepEqual(readSourceDetails(first), {});
assert.equal(isExactServiceMerge([first, second]), false);
for (const row of [
  makeSession(1, evening + "\n\n" + matinee), makeSession(1, matinee), makeSession(1, doubleBill.replace("DJ A", "DJ B")),
  makeSession(1, doubleBill.replace("BESPLATAN!", "besplatan do 17h")), makeSession(1, doubleBill + "\n\nVIP 4500 RSD"),
  makeSession(1, doubleBill + "\n\nOtkazano"), makeSession(1, doubleBill, { ticketPrice: "2000 RSD" }),
  makeSession(1, doubleBill, { time: "16:00-19:00" }), makeSession(1, doubleBill, { timeStatus: "inferred" }),
  makeSession(2, doubleBill, {}, { splitSourceLine: "wrong" }), makeSession(2, doubleBill, {}, { materialSourceConflictCount: 1 }),
  makeSession(2, doubleBill, {}, { identityEvidenceVerified: false }),
]) assert.equal(readSplitSessionPrice(row), undefined);
const sessionBinding = {
  ...sources[0], sourceDocumentId: first._id, sourceOccurrenceKey: first.sourceOccurrenceKey,
  sourceIdentity: first.instagramPostId, canonicalSourceUrl: first.instagramPostUrl,
  canonicalEventJson: JSON.stringify({ ...first, requestedStatus: "approved", sourceConflictFields: [] }),
};
const sessionRows = [sessionBinding];
const sessionCtx = { db: {
  query: () => ({ withIndex: () => ({ take: () => sessionRows }) }),
  get: () => ({ caption: first.sourceCaption, postId: first.instagramPostId, canonicalSourceUrl: first.instagramPostUrl,
    processingStatus: "completed", sourceRevision: 2 }),
} };
assert.deepEqual(await loadSourceDetails(sessionCtx, first), { ticketPrice: "Free" });
sessionRows.push(sources[1]);
assert.deepEqual(await loadSourceDetails(sessionCtx, first), {});
sessionRows.pop();
const sessionSnapshot = sessionBinding.canonicalEventJson;
sessionBinding.canonicalEventJson = JSON.stringify({ ...JSON.parse(sessionSnapshot), ticketPrice: "4000 RSD" });
assert.deepEqual(await loadSourceDetails(sessionCtx, first), {});
sessionBinding.canonicalEventJson = sessionSnapshot;
assert.deepEqual(await loadSourceDetails(sessionCtx, { ...first, reviewedBy: "editor" }), {});
sessionBinding.sourceRevision = 1;
assert.deepEqual(await loadSourceDetails(sessionCtx, first), {});

assert.equal(isExactServiceMerge([primary, other]), true);
for (const override of [
  { _id: primary._id }, { instagramPostId: primary.instagramPostId }, { sourceOccurrenceKey: primary.sourceOccurrenceKey },
  { publicationState: "withheld" }, { status: "pending" }, { venueId: "hall-2" }, { moderationNote: "Check" },
  { promotionTier: "featured" }, { reviewedBy: "admin" }, { reviewedAt: 1 }, { ticketPrice: "800 RSD" },
  { timeStatus: "inferred" }, { sourceConflictFields: ["date"] }, { publicationPolicyVersion: -1 },
  { imageStorageId: "image" }, { artists: ["Other performer"] }, { title: "Another concert" },
]) assert.equal(isExactServiceMerge([primary, { ...other, ...override }]), false);
const compare = (candidate, existing) => classifyOccurrenceRelationshipInvariant({
  candidate, existing, sameSource: false, sameVenue: true,
});
assert.equal(compare(primary, fixture("beta", { title: "Aurora Concert" })), "proven_duplicate");
assert.equal(compare(fixture("alpha", { title: "Концерт Aurora" }), fixture("beta", { title: "Aurora Concert" })), "proven_duplicate");
assert.equal(compare(primary, fixture("beta", { title: "Aurora Concert", artists: [] })), "ambiguous");
const cyrillic = fixture("gamma", { title: "Концерт Аурора" });
const latin = fixture("alpha", { title: "Koncert Aurora" });
assert.equal(compare(latin, cyrillic), "proven_duplicate");
assert.equal(compare(latin, { ...cyrillic, venueId: "another-room" }), "ambiguous");
assert.equal(compare(latin, { ...cyrillic, date: "2099-02-22" }), "proven_distinct");
assert.equal(compare(latin, fixture("gamma", { title: cyrillic.title, artists: ["Another Artist"] })), "ambiguous");
assert.equal(compare(primary, fixture("beta", { title: "Aurora Concert", time: "23:00" })), "proven_distinct");
assert.equal(compare(primary, fixture("beta", { title: "Aurora Concert" }, { timeEvidenceVerified: false })), "ambiguous");
console.log("Source detail, ticket safety, exact merge and multilingual occurrence QA passed.");
