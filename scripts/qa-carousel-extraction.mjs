import assert from "node:assert/strict";
import "../convex/events.ts";
import { extractEventDataFromInstagramPost, parseExtractedEventData } from "../lib/ai/extract-event-data.ts";
import { parseCarouselMediaBinding } from "../lib/ai/carousel-media-contract.ts";
import { getEffectiveEventEvidenceV2Conflicts } from "../lib/events/event-update-precondition.ts";
import { bindSourceOccurrenceMetadata, prepareEventsForInsert } from "../lib/pipeline/run-instagram-ingestion.ts";

const NOW = new Date("2026-10-01T12:00:00.000Z");
const IMAGES = [0, 1, 2].map((slideIndex) => ({ slideIndex,
  sourceUrl: `https://example.com/qa-carousel-${slideIndex}.jpg`, checksumSha256: String(slideIndex + 1).repeat(64) }));
const emptyDate = { exact_text: "", source: "unknown", is_relative: false, resolved_date: "", slide_index: null };
const emptyTime = { status: "not_stated", exact_text: "", source: "unknown", slide_index: null };
const emptyContext = { applies_to_all: false, value: "", evidence: "", source: "unknown", slide_index: null };
function post(caption = "") {
  return { username: "qa_carousel_venue", handle: "qa_carousel_venue", postId: "qa_carousel",
    instagramPostUrl: "https://www.instagram.com/p/qa_carousel/", postedAt: "2026-09-30T12:00:00.000Z",
    caption, altText: null, locationName: null, postType: "Sidecar", imageUrl: IMAGES[0].sourceUrl,
    imageUrls: IMAGES.map((image) => image.sourceUrl),
    imageSlides: IMAGES.map((image) => ({ index: image.slideIndex, imageUrls: [image.sourceUrl] })), imageSlideCount: 3 };
}
function row({ title, date = "2026-10-17", dateText = "17.10.2026", time = "22:00", artists = [],
  venue = "QA Venue", slide = 0, slides = [slide], sourceText, posterEvidence, description = "", price = "",
  category = "nightlife", source = "poster", textEvidence = [], conflicts = [] }) {
  const quote = sourceText ?? `${dateText} ${title} ${artists.join(" ")} ${time}`;
  return { title, date, time, venue, artists, description, source_text: quote,
    date_evidence: { exact_text: dateText, source, is_relative: false, resolved_date: date,
      slide_index: source === "poster" ? slide : null },
    time_evidence: time ? { status: "start_time_stated", exact_text: time, source,
      slide_index: source === "poster" ? slide : null } : emptyTime,
    source_slide_indexes: slides, poster_evidence: posterEvidence ?? (source === "poster" ? [{ slide_index: slide, text: quote }] : []),
    text_evidence: textEvidence, source_conflicts: conflicts, category, price, currency: price ? "RSD" : "" };
}
function extraction(rows, images = IMAGES, knownSlideCount = 3) {
  return parseExtractedEventData({ extraction_contract_version: "event_evidence_v2",
    _extractionPolicyVersion: "event_quality_v1", _carouselContractVersion: "carousel_evidence_v1",
    _carouselMedia: { version: 1, knownSlideCount, images },
    is_event: true, non_event_reason: "", title: "", date: "", time: "", venue: "", city: "Belgrade",
    country: "Serbia", price: "", currency: "", artists: [], category: "nightlife", description: "",
    confidence: 0.4, reasoning_notes: "Human-labelled regression response.", source_caption: "", source_url: "",
    date_evidence: emptyDate, time_evidence: emptyTime, source_conflicts: [],
    shared_schedule_context: { venue: emptyContext, time: emptyContext }, schedule_entries: rows,
    field_confirmation: Object.fromEntries(["title", "location", "location_name", "price", "start_time", "short_description", "artists"]
      .map((field) => [field, { confidence: 0, found_in: [], evidence: "", evidence_snippets: [], notes: "" }])) });
}
function prepare(rows, sourcePost = post(), images = IMAGES, knownSlideCount = 3) {
  const data = extraction(rows, images, knownSlideCount);
  const raw = JSON.stringify(data, null, 2);
  const result = prepareEventsForInsert(sourcePost, data, images[0].sourceUrl,
    { qa_carousel_venue: "QA Venue" }, {}, { qa_carousel_venue: "QA Venue" }, {
      eventDateFilterNow: NOW, sourceRolesByHandle: { qa_carousel_venue: "venue" }, rawExtractionJson: raw,
    });
  return { data, raw, results: bindSourceOccurrenceMetadata(sourcePost, result) };
}
function events(result) { return result.results.filter((entry) => entry.kind === "ok").map((entry) => entry.event); }
function assertApproved(result, count) {
  assert.equal(events(result).length, count, JSON.stringify(events(result).map((event) => ({ title: event.title,
    artists: event.artists, time: event.time, status: event.status }))));
  assert.ok(events(result).every((event) => event.status === "approved"), JSON.stringify(result.results.map((entry) => ({
    title: entry.event?.title, status: entry.event?.status, reasons: entry.normalizedFields.moderationPendingReasons,
    date: entry.normalizedFields.dateEvidenceVerified, time: entry.normalizedFields.timeEvidenceVerified,
    identity: entry.normalizedFields.identityEvidenceVerified,
  }))));
}

// Cover carries last year's date. The complete set of daily slides and the
// caption agree on this year. Every reading belongs to exactly one day.
function printedProgramme(change = () => {}) {
  const images = Array.from({ length: 6 }, (_, slideIndex) => ({ slideIndex,
    sourceUrl: `https://example.com/readings-${slideIndex}.jpg`, checksumSha256: String(slideIndex + 1).repeat(64) }));
  const caption = "Од 18. до 22. јануара 2027. године";
  const source = { ...post(caption), postedAt: "2026-12-29T08:27:43.000Z", imageSlideCount: images.length,
    imageUrl: images[0].sourceUrl, imageUrls: images.map(image => image.sourceUrl),
    imageSlides: images.map(image => ({ index: image.slideIndex, imageUrls: [image.sourceUrl] })) };
  const rows = ["Понедељак", "Уторак", "Среда", "Четвртак", "Петак"].flatMap((weekday, i) =>
    ["19:00", "19:30", "20:00"].map((time, j) => {
      const title = `Veče poezije ${["Kiša", "Reka", "Pesak", "Talas", "Nebo"][i]} ${["Prvi", "Drugi", "Treći"][j]}`;
      const sourceText = `${time} ${title}`;
      return row({ title, date: "", dateText: `${weekday} ${18 + i}. јануар`, time, sourceText,
        category: "arts & culture", slide: i + 1, slides: [0, i + 1],
        posterEvidence: [{ slide_index: i + 1, text: sourceText },
          ...(i === 0 && j === 0 ? [{ slide_index: 0, text: "18 – 22. јануар 2026" }] : [])],
        textEvidence: [{ source: "caption", text: caption }],
        conflicts: [{ field: "date", poster_value: "18–22. јануар 2026",
          caption_value: "18. до 22. јануара 2027. године", reason: "Conflicting years" }] });
    }));
  change(rows);
  const data = { ...extraction(rows, images, images.length), source_caption: caption,
    source_url: source.instagramPostUrl, category: "arts & culture" };
  const raw = JSON.stringify(data);
  const prepared = prepareEventsForInsert(source, data, source.imageUrl,
    { qa_carousel_venue: "QA Venue" }, {}, { qa_carousel_venue: "QA Venue" }, {
      eventDateFilterNow: new Date("2027-01-02T10:00:00Z"), sourceRolesByHandle: { qa_carousel_venue: "venue" },
      rawExtractionJson: raw,
    });
  assert.equal(JSON.stringify(data), raw);
  return { results: bindSourceOccurrenceMetadata(source, prepared), rows, raw };
}

const programme = printedProgramme();
assertApproved(programme, 15);
for (const [i, event] of events(programme).entries()) {
  assert.equal(event.date, `2027-01-${18 + Math.floor(i / 3)}`);
  assert.equal(event.time, programme.rows[i].time);
  assert.equal(event.title, programme.rows[i].title);
  assert.equal(event.rawExtractionJson, programme.raw);
  assert.deepEqual(getEffectiveEventEvidenceV2Conflicts(JSON.parse(event.normalizedFieldsJson), event), []);
}
for (const change of [
  rows => { rows[0].date_evidence.exact_text = "Уторак 18. јануар"; },
  rows => { rows[0].poster_evidence.pop(); },
  rows => { rows.splice(-3); },
]) {
  const uncertain = printedProgramme(change);
  assert.ok(events(uncertain).length <= uncertain.rows.length, "Never multiply printed rows by all dates in a shared range");
  assert.ok(!events(uncertain).some(event => event.status === "approved"));
}

const jazz = "Jazz Night 21.10.2026 at 19:00";
const jazzRow = { title: "Jazz Night", date: "2026-10-21", dateText: "21.10.2026", time: "19:00", source: "caption", sourceText: jazz };
const blues = "Blues Night 22.10.2026 at 20:00";
const bluesRow = row({ title: "Blues Night", date: "2026-10-22", dateText: "22.10.2026", time: "20:00", sourceText: blues, slide: 1 });
for (const [caption, fields, blocker] of [
  [jazz, {}, null],
  [jazz, { date: "2026-10-01", dateText: "1.10.2026" }, "invalid_date_evidence"],
  [jazz, { time: "9:00" }, "invalid_time_evidence"],
  ["Jazz Night 21.10.2026 doors open at 19:00, concert at 20:00", { sourceText: "Jazz Night 21.10.2026" }, "invalid_time_evidence"],
  [jazz + " CANCELLED", {}, "non_event_cancellation_notice"],
  [jazz + " CANCELLED", { source: "poster" }, "non_event_cancellation_notice"],
  ["", { source: "poster", posterEvidence: [{ slide_index: 0, text: jazz + " ОТКАЗАНО" }] }, "non_event_cancellation_notice"],
  [jazz, { time: "20:00" }, "invalid_time_evidence"],
  ["", { source: "poster", date: "2026-10-01", dateText: "1.10.2026" }, "invalid_date_evidence"],
  ["", { source: "poster", time: "9:00" }, "invalid_time_evidence"],
  ["", { source: "poster", time: "20:00" }, "invalid_time_evidence"],
  ["", { source: "poster", sourceText: "Jazz Night 21.10.2026 doors open at 19:00, concert at 20:00" }, "invalid_time_evidence"],
]) {
  const result = prepare([row({ ...jazzRow, ...fields }), bluesRow], post(caption + "\n" + blues));
  assert.deepEqual(events(result).map((event) => event.status), [blocker ? "pending" : "approved", "approved"], JSON.stringify(fields));
  if (blocker) assert.ok(result.results[0].normalizedFields.moderationPendingReasons.includes(blocker), blocker);
}

const repeated = prepare([
  row({ title: "Joint Party", artists: ["DJ One"], slide: 0 }),
  row({ title: "Joint Party", artists: ["DJ Two"], slide: 1 }),
]);
assertApproved(repeated, 1);
assert.deepEqual(events(repeated)[0].artists, ["DJ One", "DJ Two"]);
assert.deepEqual(repeated.results[0].normalizedFields.carouselSourceSlideIndexes, [0, 1]);
assert.deepEqual(repeated.results[0].normalizedFields.carouselSourceRowIndexes, [0, 1]);
assert.equal(events(repeated)[0].rawExtractionJson, repeated.raw, "Deduplication must retain exact original response bytes.");

const complementary = prepare([row({ title: "Joint Party", artists: ["DJ One", "DJ Two"], slides: [0, 1],
  sourceText: "17.10.2026 Joint Party 22:00", posterEvidence: [
    { slide_index: 0, text: "17.10.2026 Joint Party 22:00" }, { slide_index: 1, text: "Joint Party LINEUP DJ One DJ Two" },
  ] })]);
assertApproved(complementary, 1);
assert.deepEqual(events(complementary)[0].artists, ["DJ One", "DJ Two"], "A detailed lineup slide must complement its party cover.");

const captionBill = "DJ @miladron performs at the residency on 17.10.2026.";
const aliasConflict = prepare([
  row({ title: "October Residency", artists: ["Mila Dron", "@miladron"],
    sourceText: "17.10.2026 October Residency: DJ Mila Dron 22:00",
    textEvidence: [{ source: "caption", text: captionBill }],
    conflicts: [{ field: "artists", poster_value: "Mila Dron", caption_value: "@miladron",
      reason: "The poster uses a name and the caption uses an Instagram handle." }] }),
  row({ title: "Other Show", date: "2026-10-18", dateText: "18.10.2026", slide: 1 }),
], post(captionBill));
assertApproved(aliasConflict, 2);
const aliasEvent = events(aliasConflict)[0];
const aliasFields = JSON.parse(aliasEvent.normalizedFieldsJson);
assert.deepEqual(aliasEvent.artists, ["Mila Dron (@miladron)"]);
assert.deepEqual(aliasConflict.data.source_conflicts, [], "Carousel conflict evidence is scoped to its raw schedule entry.");
assert.deepEqual(getEffectiveEventEvidenceV2Conflicts(aliasFields, aliasEvent), []);
assert.equal(getEffectiveEventEvidenceV2Conflicts({
  ...aliasFields, carouselSourceRowIndexes: [1],
}, aliasEvent), null, "A different carousel row cannot supply the conflict proof.");

const wednesdayCaption = "WEDNESDAY AT П45\nSaturday 11th November\n@itsrossv @alisalevic\nStart 8pm\nKralja Petra 45";
const wednesdayRow = row({
  title: "Wednesday", date: "2026-11-11", dateText: "11 NOV | Wednesday",
  venue: "Kralja Petra 45", slide: 1, time: "", sourceText: "wednesday 11 NOV",
  artists: ["@itsrossv", "@alisalevic"],
  posterEvidence: [
    { slide_index: 1, text: "wednesday 11 NOV | 21H" },
    { slide_index: 1, text: "ROSSA ALISA" },
    { slide_index: 1, text: "KRALJA PETRA 45 - 11000 BEOGRAD" },
  ],
  textEvidence: ["Saturday 11th November", "@itsrossv @alisalevic", "Start 8pm", "Kralja Petra 45"]
    .map((text) => ({ source: "caption", text })),
  conflicts: [
    { field: "date", poster_value: "Wednesday 11 NOV", caption_value: "Saturday 11th November",
      reason: "The weekdays differ for the same numerical date." },
    { field: "time", poster_value: "21H", caption_value: "Start 8pm",
      reason: "Poster and caption give different start times." },
  ],
});
wednesdayRow.date_evidence.resolved_date = "";
wednesdayRow.time_evidence = { status: "start_time_stated", exact_text: "21H", source: "poster", slide_index: 1 };
const wednesday = prepare([wednesdayRow], { ...post(wednesdayCaption), postedAt: "2026-11-06T21:24:52Z" });
const wednesdayEvent = events(wednesday)[0];
assert.equal(wednesdayEvent.date, "2026-11-11");
assert.equal(wednesdayEvent.time, "20:00");
assert.equal(wednesdayEvent.timeSource, "caption");
assert.equal(wednesdayEvent.timeStatus, "inferred");
assert.deepEqual(wednesdayEvent.sourceConflictFields, ["time"]);
assert.equal(wednesday.results[0].normalizedFields.timeEvidenceVerified, false);

const offsiteVenue = prepare([row({ title: "Double Dose", venue: "UMAMI Gastrošor", sourceText: "17.10.2026 Double Dose 22:00",
  posterEvidence: [{ slide_index: 0, text: "17.10.2026 Double Dose 22:00" },
    { slide_index: 0, text: "UMAMI • GASTROŠOR" }] })]);
assertApproved(offsiteVenue, 1);
assert.equal(events(offsiteVenue)[0].venue, "UMAMI Gastrošor", "Exact row venue evidence must survive source-account fallback.");
const unboundOffsiteVenue = prepare([row({ title: "Offsite Programme", venue: "Zaokret" })]);
assert.equal(events(unboundOffsiteVenue)[0].venue, "Zaokret", "An explicit different venue must not become the posting account's venue.");
assert.equal(events(unboundOffsiteVenue)[0].status, "pending");
assert.ok(unboundOffsiteVenue.results[0].normalizedFields.moderationPendingReasons.includes("invalid_venue_evidence"));

assertApproved(prepare([row({ title: "5. rođendan Stvaralačkog Eha", category: "event",
  sourceText: "17.10.2026 QA Venue 22:00", posterEvidence: [
    { slide_index: 0, text: "17.10.2026 QA Venue 22:00" }, { slide_index: 0, text: "5. RODENDAN Stvaralačkog Eha" },
  ] })]), 1);
assertApproved(prepare([row({ title: "Band One, Band Two, Band Three", artists: ["Band One", "Band Two", "Band Three"],
  category: "live music", sourceText: "17.10.2026 Band One LIVE Band Two LIVE Band Three LIVE 22:00" })]), 1);

const independent = prepare([
  row({ title: "Friday Party", date: "2026-10-16", dateText: "16.10.2026", artists: ["DJ Friday"], price: "500", slide: 0 }),
  row({ title: "Sunday Workshop", date: "2026-10-18", dateText: "18.10.2026", time: "13:00",
    artists: ["Tutor Two"], category: "learning", slide: 1 }),
]);
assertApproved(independent, 2);
assert.deepEqual(events(independent).map((event) => [event.title, event.date, event.time, event.artists, event.ticketPrice ?? ""]), [
  ["Friday Party", "2026-10-16", "22:00", ["DJ Friday"], "500 RSD"],
  ["Sunday Workshop", "2026-10-18", "13:00", ["Tutor Two"], ""],
]);
assert.deepEqual(events(independent).map((event) => event.eventType), ["nightlife", "learning"]);

const hospitalityProgram = prepare([row({
  title: "PAD KRA PAO", date: "2026-11-07", dateText: "07.11.2026", time: "17:00", venue: "Bife Bar",
  artists: ["AUX OF PAIN"], description: "Food special from 17:00; DJ AUX OF PAIN from 20:00.",
  sourceText: "07.11.2026 Bife Bar PAD KRA PAO 17:00",
  posterEvidence: [
    { slide_index: 0, text: "07.11.2026 Bife Bar PAD KRA PAO 17:00" },
    { slide_index: 0, text: "MY THAI WEEKEND Saturday program: DJ AUX OF PAIN 20:00" },
  ],
})]);
assertApproved(hospitalityProgram, 1);
assert.equal(events(hospitalityProgram)[0].title, "PAD KRA PAO");
assert.equal(events(hospitalityProgram)[0].time, "17:00", "The DJ component must not replace the food programme's earlier start.");
assert.deepEqual(events(hospitalityProgram)[0].artists, ["AUX OF PAIN"]);
assert.match(events(hospitalityProgram)[0].description, /20:00/u);
assert.equal(events(hospitalityProgram)[0].ticketPrice ?? "", "", "A food special does not establish event admission.");

const sharedClubNight = prepare([row({
  title: "Suicide Disco", venue: "Vrtoglavica", date: "2026-11-06", dateText: "06.11.2026", time: "23:00-05:00",
  artists: ["DJ Gavra", "DJ RedRev"],
  description: "Donji Klub: Suicide Disco; Gornji Klub: Divorced Dad Rock; Vertigo Pub: Chillout Zone.",
  sourceText: "06.11.2026 Vrtoglavica Donji Klub Suicide Disco 23:00-05:00",
  posterEvidence: [
    { slide_index: 0, text: "06.11.2026 Vrtoglavica Donji Klub Suicide Disco 23:00-05:00" },
    { slide_index: 0, text: "DJ Gavra & DJ RedRev" },
    { slide_index: 0, text: "Gornji Klub: Divorced Dad Rock!" },
    { slide_index: 0, text: "Sredina a.k.a. Vertigo Pub: Chillout Zone" },
  ],
})]);
assertApproved(sharedClubNight, 1);
assert.equal(events(sharedClubNight)[0].venue, "Vrtoglavica");
assert.equal(events(sharedClubNight)[0].time, "23:00-05:00");
assert.deepEqual(events(sharedClubNight)[0].artists, ["DJ Gavra", "DJ RedRev"]);
assert.match(events(sharedClubNight)[0].description, /Gornji Klub: Divorced Dad Rock.*Vertigo Pub: Chillout Zone/u);

const kolaracWorks = prepare([
  row({ title: "STABLO MASLINE", venue: "Kolarac", date: "2026-11-06", dateText: "06.11.2026",
    time: "18:30", category: "arts & culture", sourceText: "06.11.2026 Kolarac STABLO MASLINE 18:30" }),
  row({ title: "PUKOTINA U LEDU", venue: "Kolarac", date: "2026-11-06", dateText: "06.11.2026",
    time: "20:30", category: "arts & culture", sourceText: "06.11.2026 Kolarac PUKOTINA U LEDU 20:30" }),
]);
assertApproved(kolaracWorks, 2);
assert.deepEqual(events(kolaracWorks).map((event) => [event.title, event.time, event.venue]), [
  ["STABLO MASLINE", "18:30", "Kolarac"], ["PUKOTINA U LEDU", "20:30", "Kolarac"],
], "Independent same-date works remain separate despite the common source and physical venue.");
assert.equal(new Set(events(kolaracWorks).map((event) => event.sourceOccurrenceKey)).size, 2);

const twoVenuePoster = prepare([
  row({ title: "HALI GALI PROMO PARTY", venue: "Sprat", artists: ["ZEFIR"], date: "2026-11-06",
    dateText: "06.11.2026", time: "20:00", category: "live music",
    sourceText: "06.11.2026 20:00 HALI GALI PROMO PARTY: ZEFIR LIVE",
    posterEvidence: [{ slide_index: 0, text: "SPRAT 06.11.2026 20:00 HALI GALI PROMO PARTY: ZEFIR LIVE" }] }),
  row({ title: "FILIP GRUJIC", venue: "Zaokret", artists: ["FILIP GRUJIC"], date: "2026-11-06",
    dateText: "06.11.2026", time: "20:00", category: "nightlife",
    sourceText: "06.11.2026 20:00 FILIP GRUJIC",
    posterEvidence: [{ slide_index: 0, text: "ZAOKRET 06.11.2026 20:00 FILIP GRUJIC" }] }),
]);
assertApproved(twoVenuePoster, 2);
assert.deepEqual(events(twoVenuePoster).map((event) => [event.title, event.venue, event.artists]), [
  ["HALI GALI PROMO PARTY", "Sprat", ["ZEFIR"]], ["FILIP GRUJIC", "Zaokret", ["FILIP GRUJIC"]],
], "Same-image venue headings must scope both the physical venue and its own lineup.");
assert.equal(new Set(events(twoVenuePoster).map((event) => event.sourceOccurrenceKey)).size, 2);

const sessions = prepare(["13:00", "17:00", "18:00"].map((time, slide) => row({
  title: "Museum Programme", artists: ["Guide"], date: "2026-10-11", dateText: "11.10.2026", time,
  category: "arts & culture", slide,
})));
assertApproved(sessions, 3);
assert.equal(new Set(events(sessions).map((event) => event.sourceOccurrenceKey)).size, 3);

const monthlyRow = (overrides = {}) => row({ title: "VUK MIROVIĆ", artists: ["VUK MIROVIĆ"],
  date: "2026-10-07", dateText: "07", time: "", sourceText: "07 VUK MIROVIĆ",
  posterEvidence: [{ slide_index: 0, text: "07 VUK MIROVIĆ" }, { slide_index: 0, text: "OKTOBAR" }],
  ...overrides });
assertApproved(prepare([monthlyRow()]), 1);
for (const invalidMonthRow of [
  monthlyRow({ slides: [0, 1], posterEvidence: [{ slide_index: 0, text: "07 VUK MIROVIĆ" },
    { slide_index: 1, text: "OKTOBAR" }] }),
  monthlyRow({ posterEvidence: [{ slide_index: 0, text: "07 VUK MIROVIĆ" }, { slide_index: 0, text: "NOVEMBAR" }] }),
  monthlyRow({ posterEvidence: [{ slide_index: 0, text: "07 VUK MIROVIĆ" }, { slide_index: 0, text: "OKTOBAR" },
    { slide_index: 0, text: "NOVEMBAR" }] }),
  monthlyRow({ sourceText: "Thursday 07 VUK MIROVIĆ" }),
]) {
  const held = prepare([invalidMonthRow]);
  assert.equal(events(held)[0].status, "pending", "A month heading cannot override source scope or an attached weekday.");
  assert.ok(held.results[0].normalizedFields.moderationPendingReasons.includes("invalid_date_evidence"));
}

const roomPrograms = prepare([
  row({ title: "DJ One", artists: ["DJ One"], slide: 0, description: "Upstairs independent programme.",
    sourceText: "17.10.2026 Upstairs DJ One 22:00" }),
  row({ title: "DJ Two", artists: ["DJ Two"], slide: 0, description: "Downstairs independent programme.",
    sourceText: "17.10.2026 Downstairs DJ Two 22:00" }),
]);
assert.equal(events(roomPrograms).length, 2, "Independent named room programmes must not be merged.");
assert.ok(events(roomPrograms).every((event) => event.status === "pending"),
  "Same-venue same-start rooms retain the existing conservative occurrence collision policy.");

const perDj = prepare([
  row({ title: "DJ One", artists: ["DJ One"], slide: 0 }),
  row({ title: "DJ Two", artists: ["DJ Two"], slide: 0 }),
]);
assert.equal(events(perDj).length, 2);
assert.ok(events(perDj).every((event) => event.status === "pending"),
  "Unresolved same-start per-DJ splits must not publish separate events without explicit shared-program proof.");

const conflicts = prepare([
  row({ title: "Conflicting Party", slide: 0, conflicts: [{ field: "date", poster_value: "17.10.2026",
    caption_value: "18.10.2026", reason: "Same event has contradictory dates." }] }),
  row({ title: "Unrelated Workshop", slide: 1, date: "2026-10-19", dateText: "19.10.2026", category: "learning" }),
]);
assert.deepEqual(events(conflicts).map((event) => event.status), ["pending", "approved"],
  "A conflict on one flyer must not block another independent occurrence.");

const scopedCaption = post("17.10.2026 Joint Party 22:00 DJ One\n18.10.2026 Cancelled Party DJ Two");
const caption = prepare([row({ title: "Joint Party", artists: ["DJ One"], source: "caption", slides: [],
  sourceText: "17.10.2026 Joint Party 22:00 DJ One", textEvidence: [{ source: "caption", text: "17.10.2026 Joint Party 22:00 DJ One" }] })], scopedCaption);
assertApproved(caption, 1);
assert.equal(events(caption)[0].sourceCaption, scopedCaption.caption, "Persisted source captions must remain complete and original.");
assert.deepEqual(caption.results[0].normalizedFields.carouselSourceSlideIndexes, []);
const multiRoomLine = "17.10.2026 Pretpremijera dokumentarnog filma 22:00";
const singleRoomLine = "18.10.2026 Drugi film 22:00";
const roomProgramme = prepare([
  row({ title: "Pretpremijera dokumentarnog filma", venue: "Dvorana KCB", source: "caption", slides: [],
    sourceText: multiRoomLine, textEvidence: [{ source: "caption", text: multiRoomLine }] }),
  row({ title: "Drugi film", venue: "Dvorana KCB", date: "2026-10-18", dateText: "18.10.2026", source: "caption", slides: [],
    sourceText: singleRoomLine, textEvidence: [{ source: "caption", text: singleRoomLine }] }),
], post(`📍 Dvorana KCB i Filmska galerija DKC\n${multiRoomLine}\n📍 Dvorana KCB\n${singleRoomLine}`));
assert.equal(events(roomProgramme)[0].venue, "");
assert.equal(events(roomProgramme)[0].status, "pending");
assert.equal(roomProgramme.results[0].normalizedFields.sourceOccurrencePlanUnverified, true);
assert.equal(roomProgramme.results[1].normalizedFields.sourceOccurrencePlanUnverified, false);
assert.equal(caption.results[0].normalizedFields.carouselDisplaySlideIndex, 0, "Caption facts may use the retained cover only for presentation.");

const borrowedArtist = prepare([row({ title: "Joint Party", artists: ["DJ Two"], source: "caption", slides: [],
  sourceText: "17.10.2026 Joint Party 22:00 DJ One", textEvidence: [{ source: "caption", text: "17.10.2026 Joint Party 22:00 DJ One" }] })], scopedCaption);
assert.ok(events(borrowedArtist).every((event) => event.status === "pending"),
  "A sibling caption act cannot make an ungrounded row publishable.");
assert.ok(borrowedArtist.results[0].normalizedFields.moderationPendingReasons.includes("invalid_identity_evidence"));

const fabricatedQuote = prepare([row({ title: "Joint Party", textEvidence: [{ source: "caption", text: "Invented support quote" }] })], scopedCaption);
assert.equal(events(fabricatedQuote)[0].status, "pending");
assert.ok(fabricatedQuote.results[0].normalizedFields.moderationPendingReasons.includes("carousel_unbound_text_evidence"));

const deckLine = "Open decks at QA Venue · 17.10.2026 from 13:00";
const signup = "Want to play? Sign up by 16.10 at 16:00. Want to listen? Just show up";
const deckQuote = `${deckLine}. ${signup}`;
const deckCaption = `‼️${deckLine}\n\u2028${signup.replace(". Want", ".\u2028Want")} 🙌`;
const deckRow = row({ title: "Open decks", time: "13:00", source: "caption", sourceText: deckLine,
  textEvidence: [{ source: "caption", text: deckQuote }] });
deckRow.time_evidence.exact_text = "from 13:00";
for (const separator of ["\n", "\r\n", "\u2028", "\n\u2028"]) {
  const source = post(deckCaption.replace("\n\u2028", separator));
  const decks = prepare([deckRow], source);
  assertApproved(decks, 1);
  assert.equal(events(decks)[0].sourceCaption, source.caption);
  assert.equal(events(decks)[0].rawExtractionJson, decks.raw);
  const evidence = decks.results[0].normalizedFields.extractionScorecard.fieldEvidence;
  assert.ok(evidence.every((field) => field.evidenceSnippets.every((s) => source.caption.includes(s.text))),
    "A punctuated supporting excerpt must never supply facts or a second time.");
}
for (const [captionText, quote, source = "caption"] of [
  [deckCaption.replace("\n\u2028", " "), deckQuote],
  [deckCaption, deckQuote.replace("13:00", "13:01")],
  [deckCaption, deckQuote.replace("16.10", "17.10")],
  [deckCaption, deckQuote.replace("play?", "play!")],
  [deckCaption, deckQuote.replace("13:00.", "13:00!")],
  [deckCaption, deckQuote.slice(5)],
  [deckCaption, deckQuote, "alt_text"],
]) {
  const held = prepare([{ ...deckRow, text_evidence: [{ source, text: quote }] }], { ...post(captionText), altText: captionText });
  assert.equal(events(held)[0].status, "pending");
  assert.ok(held.results[0].normalizedFields.moderationPendingReasons.includes("carousel_unbound_text_evidence"));
}

const credits = prepare([row({ title: "Joint Party", artists: ["Photographer One"],
  sourceText: "17.10.2026 Joint Party 22:00", posterEvidence: [
    { slide_index: 0, text: "17.10.2026 Joint Party 22:00" },
    { slide_index: 0, text: "Photography by Photographer One" },
  ] })]);
assert.equal(events(credits)[0].status, "pending", "A photographic credit must not prove a billed performer.");
assert.ok(credits.results[0].normalizedFields.moderationPendingReasons.includes("carousel_unbilled_artist_evidence"));
const creditInRow = prepare([row({ title: "Joint Party", artists: ["Sponsor One"],
  sourceText: "17.10.2026 Joint Party 22:00 Sponsored by Sponsor One" })]);
assert.equal(events(creditInRow)[0].status, "pending", "A credit inside source_text must not bypass the performer guard.");
assert.ok(creditInRow.results[0].normalizedFields.moderationPendingReasons.includes("carousel_unbilled_artist_evidence"));
const billedAndCredited = prepare([row({ title: "Joint Party", artists: ["DJ One"],
  sourceText: "17.10.2026 Joint Party 22:00", posterEvidence: [
    { slide_index: 0, text: "17.10.2026 Joint Party 22:00" },
    { slide_index: 0, text: "LINEUP DJ One" },
    { slide_index: 0, text: "Photography by DJ One" },
  ] })]);
assertApproved(billedAndCredited, 1);

const partial = prepare([row({ title: "Only Submitted Flyer", slide: 2 })], post(), [IMAGES[2]], 5);
assertApproved(partial, 1);
assert.deepEqual(partial.results[0].normalizedFields.carouselSourceSlideIndexes, [2]);
assert.equal(partial.results[0].normalizedFields.carouselDisplaySlideIndex, 2);

const invalidReference = extraction([row({ title: "Valid" })]);
invalidReference.schedule_entries[0].date_evidence.slide_index = 2;
assert.throws(() => parseExtractedEventData(invalidReference));
assert.throws(() => parseCarouselMediaBinding({ version: 1, knownSlideCount: 3, images: [IMAGES[0], IMAGES[0]] }));
assert.equal(parseCarouselMediaBinding({ version: 1, knownSlideCount: 3,
  images: [IMAGES[0], { ...IMAGES[1], sourceUrl: IMAGES[0].sourceUrl }] }).images.length, 2,
"A repeated flyer URL still has independently labelled source indexes.");

const legacy = structuredClone(extraction([row({ title: "Legacy Party" })]));
delete legacy._carouselContractVersion; delete legacy._carouselMedia;
for (const entry of legacy.schedule_entries) {
  for (const key of ["source_slide_indexes", "poster_evidence", "text_evidence", "source_conflicts", "category", "price", "currency"]) delete entry[key];
  delete entry.date_evidence.slide_index; delete entry.time_evidence.slide_index;
}
delete legacy.date_evidence.slide_index; delete legacy.time_evidence.slide_index;
delete legacy.shared_schedule_context.venue.slide_index; delete legacy.shared_schedule_context.time.slide_index;
const parsedLegacy = parseExtractedEventData(legacy);
assert.equal(parsedLegacy._carouselMedia, undefined);
const legacyResult = prepareEventsForInsert(post(), parsedLegacy, IMAGES[0].sourceUrl,
  { qa_carousel_venue: "QA Venue" }, {}, { qa_carousel_venue: "QA Venue" }, { eventDateFilterNow: NOW,
    sourceRolesByHandle: { qa_carousel_venue: "venue" } });
assert.equal(legacyResult[0].normalizedFields.extractionCarouselContractVersion, undefined,
  "Existing v2 caches must stay on their unchanged planner.");

const originalFetch = globalThis.fetch;
const originalKey = process.env.OPENAI_API_KEY;
const originalModel = process.env.OPENAI_VISION_MODEL;
try {
  process.env.OPENAI_API_KEY = "qa-carousel-no-real-key";
  process.env.OPENAI_VISION_MODEL = "gpt-6-luna";
  let calls = 0, firstRequest;
  const providerData = extraction([row({ title: "Transport Party", slides: [0, 1] })]);
  delete providerData._carouselContractVersion; delete providerData._carouselMedia; delete providerData._extractionPolicyVersion;
  globalThis.fetch = async (url, options) => {
    calls += 1; assert.equal(url, "https://api.openai.com/v1/responses");
    const request = JSON.parse(options.body);
    assert.equal(request.model, calls === 1 ? "gpt-6-luna" : "gpt-6.1-terra");
    if (calls === 1) firstRequest = request;
    else assert.deepEqual(request, { ...firstRequest, model: "gpt-6.1-terra" });
    const systemPrompt = request.input[0].content[0].text;
    assert.match(systemPrompt, /themed hospitality program.*Pad Kra Pao.*Aux of Pain/u);
    assert.match(systemPrompt, /expressly shared club night\/common admission.*Vrtoglavica.*ONE occurrence/u);
    assert.match(systemPrompt, /independently attendable room programs stay separate/u);
    assert.match(systemPrompt, /Stablo Masline.*18:30.*Pukotina u ledu.*20:30/u);
    assert.match(systemPrompt, /Sprat.*Zaokret.*not one joint event/u);
    assert.match(systemPrompt, /sharing a date, venue or account alone never proves it/u);
    const content = request.input[1].content;
    assert.equal(content.filter((part) => part.type === "input_image").length, 2,
      "Identical visual bytes at separate source indexes must both be labelled and submitted.");
    assert.deepEqual(content.filter((part) => part.type === "input_text" && part.text.startsWith("SLIDE "))
      .map((part) => part.text.slice(0, 7)), ["SLIDE 0", "SLIDE 1"]);
    assert.ok(request.text.format.schema.properties.schedule_entries.items.required.includes("text_evidence"));
    return new Response(JSON.stringify({ model: request.model, output_text: JSON.stringify(providerData) }), { status: 200 });
  };
  const input = { imageDataUrls: ["data:image/jpeg;base64,AAAA", "data:image/jpeg;base64,AAAA"],
    carouselImages: IMAGES.slice(0, 2), carouselKnownSlideCount: 3, caption: "Exact original caption",
    instagramHandle: "qa_carousel_venue", instagramPostUrl: post().instagramPostUrl };
  const actual = await extractEventDataFromInstagramPost(input);
  assert.equal(calls, 1); assert.equal(actual._carouselContractVersion, "carousel_evidence_v1");
  assert.deepEqual(actual._carouselMedia.images, IMAGES.slice(0, 2));
  assert.equal(actual.source_caption, "Exact original caption");
  await assert.rejects(extractEventDataFromInstagramPost({ imageDataUrls: ["data:image/jpeg;base64,AAAA"],
    carouselImages: IMAGES.slice(0, 2), carouselKnownSlideCount: 3, instagramHandle: "qa",
    instagramPostUrl: post().instagramPostUrl }), /exactly one ordered transport image/u);
  assert.equal(calls, 1, "Invalid transport binding must fail before any paid request.");
  const reviewed = await extractEventDataFromInstagramPost({ ...input, terraReview: true });
  assert.equal(calls, 2);
  assert.equal(reviewed._openaiUsage.model, "gpt-6.1-terra");
} finally {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalKey;
  if (originalModel === undefined) delete process.env.OPENAI_VISION_MODEL; else process.env.OPENAI_VISION_MODEL = originalModel;
}

console.log("PASS: carousel grouping, row scope, source indexes, immutable cache bytes and one-call Luna transport.");
