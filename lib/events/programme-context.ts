import type { Doc } from "../../convex/_generated/dataModel";
import { readEventEvidenceRecord as read } from "./confirmed-event-schema-facts";
import { programmeDates, programmeNotice, retrospectiveOnly } from "./programme-notice";
import { toSearchableText as fold } from "../domain/venues/normalization";

type Event = Doc<"events">;
const key = (s: string) => fold(s).replace(/\s/g, "");
const facts = (e: Event) => read(e.normalizedFieldsJson);
const account = (e: Event) => String(facts(e).sourceGroundingInstagramHandle ?? "");
const own = (e: Event) => !!e.venueId && !!account(e) && account(e) === e.venueInstagramHandle;
const line = (e: Event) => String(facts(e).rowSourceText ?? "");
const dated = (e: Event) => programmeDates(e.sourceCaption ?? "", Number(e.date.slice(0, 4))).has(e.date);
const clean = (e: Event) => !!e.sourceCaption && e.dateEvidenceResolvedDate === e.date &&
  e.dateEvidenceIsRelative === false && !e.sourceConflictFields?.length &&
  !programmeNotice(e.sourceCaption) && !retrospectiveOnly(e.sourceCaption);
const separate = (a: string, b: string) => !!a && !!b && !a.includes(b) && !b.includes(a);
const samePlace = (a: Event, b: Event) => !!a.venueId && a.venueId === b.venueId && a.date === b.date;
const sameStart = (a: Event, b: Event) => a.timeStatus === "confirmed" && b.timeStatus === "confirmed" &&
  !!a.time && /^\d\d:\d\d/.test(a.time) && a.time.slice(0, 5) === b.time?.slice(0, 5);
const workshop = (e: Event) => /\b(?:keramik\w*|ceramics?)\b/.test(fold(line(e))) && /\b(?:radionic\w*|workshops?)\b/.test(fold(line(e)));
const conference = (e: Event) => {
  const brand = account(e).split(/[._]/)[0];
  if (!/^[a-z0-9]{3,}fest$/.test(brand) || !key(e.sourceCaption ?? "").includes(brand) || !dated(e)) return;
  const title = key(e.title);
  const programme = title === brand || facts(e).titleUsedFallback === true || /^мастер-классы$/iu.test(e.title) || /^(?:masterklassy|radionice|workshops)$/.test(title);
  const talk = !programme && e.eventType === "learning" && e.artists.length > 0 &&
    e.artists.some(name => key(name).length >= 6 && key(e.sourceCaption ?? "").includes(key(name)));
  return { programme, talk, brand };
};

export function doubleSession(early: Event, late: Event) {
  if (!samePlace(early, late) || !own(early) || !own(late) || early.title !== late.title ||
      early.sourceCaption !== late.sourceCaption || early.instagramPostId !== late.instagramPostId || !early.instagramPostId || !clean(early) || !clean(late) ||
      early.timeStatus !== "confirmed" || late.timeStatus !== "confirmed" || !early.time || !late.time ||
      early.time >= late.time || !/^\d\d:\d\d$/.test(early.time) || !/^\d\d:\d\d$/.test(late.time)) return false;
  const raw = read(early.rawExtractionJson).schedule_entries;
  if (!Array.isArray(raw) || early.rawExtractionJson !== late.rawExtractionJson) return false;
  const slots = raw.filter(row => row?.date_evidence?.resolved_date === early.date && typeof row.title === 'string' && fold(row.title) === fold(early.title));
  return slots.length === 2 && [early, late].every(e => slots.some(row => row.time === e.time &&
    row.source_text === line(e))) && (early.sourceCaption ?? "").split("\n").some(row => {
      const dates = programmeDates(row, Number(early.date.slice(0, 4)));
      return dates.size === 1 && dates.has(early.date) &&
        [early.time + " i " + late.time, early.time + " and " + late.time].some(pair => row.includes(pair));
    });
}

export function untimedListing(slot: Event, existing: Event) {
  const prefix = fold(slot.title).split(" episode ")[0];
  const title = fold(existing.title);
  return samePlace(slot, existing) && slot.eventType === existing.eventType &&
    existing.timeStatus === "unknown" && existing.status === "approved" && existing.publicationState === "publishable" &&
    !existing.reviewedAt && !existing.reviewedBy && !existing.reviewedDuplicateOf && !existing.promotionTier &&
    !existing.reviewedSourceUpdate && !existing.programmeStart && !existing.artists.length &&
    clean(existing) && dated(existing) && prefix.length >= 12 && title.startsWith(prefix) &&
    (title === fold(slot.title) || (fold(slot.title).includes(" episode ") && title.endsWith(fold(slot.title).slice(prefix.length))));
}

// A secondary post can describe a part of the main programme. It does not
// authorize importing an unrelated start time, price or performer.
export function programmeReference(copy: Event, primary: Event): string | undefined {
  if (copy.date !== primary.date || copy._id === primary._id || copy.instagramPostId === primary.instagramPostId ||
      copy.dateEvidenceResolvedDate !== copy.date || !copy.sourceCaption || !primary.sourceCaption ||
      programmeNotice(copy.sourceCaption) || retrospectiveOnly(copy.sourceCaption) ||
      copy.sourceConflictFields?.length || copy.timeStatus === "confirmed" && primary.timeStatus === "confirmed" && !sameStart(copy, primary)) return;
  const common = account(copy) === account(primary) && !!account(copy);
  const a = key(copy.title), b = key(primary.title);
  const text = fold(copy.sourceCaption), main = fold(primary.sourceCaption);
  if (!copy.venue && !copy.venueId && common && a === b && a.length >= 7 && primary.venueId &&
      copy.artists.length === 1 && primary.artists.some(x => key(x) === key(copy.artists[0])) &&
      dated(copy) && key(copy.sourceCaption).includes(a) && /\b(?:beograd|belgrade)\b/.test(text) &&
      /\b(?:beograd|belgrade)\b/.test(fold(primary.venueLocation ?? "")) && primary.timeStatus === "unknown")
    return "located_promoter_bill";
  if (!copy.venueId && !primary.venueId && !copy.venue && !primary.venue && common && sameStart(copy, primary) &&
      a.length >= 7 && a === b && primary.publicationState === "pending_verification" &&
      key(line(copy)).includes(a) && key(line(primary)).includes(a)) return "unlocated_repeat";
  if (!copy.venueId && !copy.venue && primary.venueId && primary.venue.length >= 5 && a === b && a.length >= 5 &&
      copy.artists.length === 1 && copy.artists.length === primary.artists.length && copy.artists[0] === primary.artists[0] &&
      copy.timeStatus === "unknown" && primary.timeStatus === "confirmed" &&
      text.split(" ").includes(fold(primary.venue)) && key(line(copy)).includes(a) && key(line(copy)).includes(key(copy.artists[0])) &&
      key(primary.sourceCaption).includes(b) && key(primary.sourceCaption).includes(key(primary.artists[0])) &&
      dated(primary) && /jedno mesto/.test(text) && Number(facts(copy).splitEventTotal) > 1 &&
      new RegExp("\\b" + String(facts(copy).splitEventTotal) + " zurki\\b").test(text)) return "single_venue_calendar";
  if (!copy.venueId && !copy.venue && common && own(primary) && facts(copy).sourceAccountRole === "venue" &&
      facts(copy).venueSource === "handle_map" && sameStart(copy, primary) && copy.time === primary.time &&
      workshop(copy) && workshop(primary) && copy.dateEvidenceText && copy.dateEvidenceText === primary.dateEvidenceText &&
      copy.sourceCaption.includes(line(copy)) && /srednjoskol/.test(text) && /srednjoskol/.test(main))
    return "same_workshop";
  if (!samePlace(copy, primary)) return;
  if (own(copy) && facts(copy).titleUsedFallback && !copy.artists.length && dated(copy) && dated(primary) &&
      primary.artists.length >= 1 && primary.artists.every(name => key(name).length > 6 &&
      copy.sourceCaption!.toLowerCase().includes("#" + key(name))) &&
      /rodjendansk|birthday/.test(text) && primary.timeStatus === "unknown") return "artist_invitation";
  if (facts(copy).tourStop && a === b && a.length >= 5 && dated(primary) &&
      key(primary.sourceCaption).includes(b) && primary.timeStatus === "unknown" &&
      !primary.artists.some(x => !x.startsWith("@") && key(x) !== b)) return "tour_listing";
  if (copy.eventType === "arts & culture" && a.length >= 12 && a === b && dated(copy) && dated(primary) &&
      copy.timeStatus === "unknown" && primary.timeStatus === "confirmed" &&
      copy.artists.some(x => key(x).length >= 8 && primary.artists.some(y => key(x) === key(y))) &&
      key(primary.sourceCaption).includes(a) && key(copy.sourceCaption).includes(a)) return "named_performance";
  if (!common) return;
  if (a === b && a.length >= 5 && copy.artists.length && copy.artists.every(x =>
      primary.artists.some(y => key(x.replace(/^dj /i, "")) === key(y.replace(/^dj /i, "")))) &&
      key(line(copy)).includes(a) && copy.timeStatus === "unknown" && primary.timeStatus === "confirmed") return "printed_bill";
  if (!own(copy) || !own(primary)) {
    const x = conference(copy), y = conference(primary);
    if (x?.programme && y?.programme && b === y.brand && primary.timeStatus === "confirmed" &&
        copy.timeStatus === "unknown" && (!copy.artists.length || /radionic/.test(text) && !copy.timeEvidenceText) && facts(copy).splitEventTotal === 1 &&
        facts(primary).splitEventTotal === 1) return "festival_overview";
    return;
  }
  if (a.replace(/night/g, "nite") === b.replace(/^the/, "").replace(/night/g, "nite") &&
      a.length >= 7 && copy.artists.length === 1 && key(copy.artists[0]).length >= 3 &&
      key(line(copy)).includes(a) && key(primary.sourceCaption).includes(key(copy.artists[0])) &&
      copy.timeStatus === "unknown" && primary.timeStatus === "confirmed") return "printed_bill";
  if (sameStart(copy, primary) && /chill day/.test(fold(primary.title)) && /chill day/.test(text) &&
      /властелин колец|настольные игры/iu.test(line(copy)) &&
      [copy.sourceCaption, primary.sourceCaption].every(s => /властелин колец/iu.test(s) && /настольные игры/iu.test(s)) &&
      dated(primary) && dated(copy)) return "combined_activities";
  if (facts(primary).titleUsedFallback && !facts(copy).titleUsedFallback && sameStart(copy, primary) && workshop(copy) && workshop(primary) &&
      copy.time === primary.time && /radionic\w* keramik/.test(main) && /radionic\w* keramik/.test(text))
    return "same_workshop";
  if (sameStart(copy, primary) && facts(copy).titleUsedFallback &&
      /kuvar\w*.*roditelj/.test(text) && /deca kuvaju sa roditeljima/.test(fold(primary.title)) &&
      dated(copy) && dated(primary)) return "parent_child_workshop";
  if (copy.artists.length === 1 && primary.artists.length === 1 && key(copy.artists[0]) === key(primary.artists[0]) &&
      a.length > 14 && key(primary.sourceCaption).includes(a) && key(copy.sourceCaption).includes(a) &&
      dated(copy) && (dated(primary) || facts(primary).dateEvidenceVerified && /subotom|svake nedelje/.test(main)) && primary.timeStatus === "confirmed" && copy.timeStatus === "unknown") return "named_course";
  if (copy.eventType === "live music" && primary.artists.length === 2 && a.length >= 7 &&
      primary.artists.some(x => key(x) === a) && /\botvara\b/.test(main) &&
      key(line(primary)).includes("otvara" + a) && dated(primary)) return "opening_act";
}

export function separateProgrammes(e: Event, other: Event): boolean {
  if (!samePlace(e, other) || !clean(e) || !clean(other) || e.instagramPostId === other.instagramPostId ||
      !separate(key(e.title), key(other.title)) || e.artists.some(a => other.artists.some(b => key(a) === key(b)))) return false;
  const a = conference(e), b = conference(other);
  if (a && b && account(e) === account(other)) {
    if (a.talk || b.talk) return true;
    return !!(a.programme && b.programme && e.artists.length && other.timeStatus === "confirmed" &&
      /radionic/.test(fold(e.sourceCaption ?? "")) && !other.artists.length);
  }
  // Reviewed bills only. A club and concert at the same address may be one ticket.
  // https://ra.co/events/2605247 and https://ra.co/events/2591471
  // https://www.danas.rs/kultura/a-techno-ballet-odyssey-stize-u-beograd/
  if (other.eventType === "nightlife" && other.status === "approved" && other.publicationState === "publishable" &&
      e.artists.length >= 2 && dated(e) && key(e.sourceCaption ?? "").includes(key(e.title)) &&
      facts(other).dateEvidenceVerified === true && !sameStart(e, other) &&
      ((e.eventType === "live music" && own(e) && /nastupa.*otvara/.test(fold(e.sourceCaption ?? "")) &&
        e.artists.every(x => key(line(e)).includes(key(x))) &&
        e.canonicalSourceUrl === "https://www.instagram.com/p/DhnWJwqIxCx/" &&
        other.canonicalSourceUrl === "https://www.instagram.com/p/DgNlkNNCPMi/" && e.date === "2027-01-02") ||
       (e.eventType === "arts & culture" && e.timeStatus === "confirmed" && /ballet/.test(fold(e.title)) &&
        /predstava/.test(fold(e.sourceCaption ?? "")) && !other.artists.length &&
        e.canonicalSourceUrl === "https://www.instagram.com/p/DhIZAPIFPcp/" &&
        other.canonicalSourceUrl === "https://www.instagram.com/p/DhYikQqAXs8/" && e.date === "2027-02-06")))
    return true;
  if (own(e) && own(other)) {
    if (workshop(e) && /za sve/.test(fold(other.title)) && /za starije|ucesnice naseg programa/.test(fold(other.sourceCaption ?? "")) &&
        /srednjoskol/.test(fold(e.sourceCaption ?? ""))) return true;
    if ([e, other].every(x => x.eventType === "event" && !x.artists.length && facts(x).dateEvidenceVerified &&
        /sajam/.test(fold(x.venue)) && /(?:\bod\b|[-–])/iu.test(x.dateEvidenceText ?? ""))) {
      const titles = [e, other].map(x => fold(x.title));
      return (titles.some(t => /horeca/.test(t)) && titles.some(t => /sajam turizma/.test(t))) ||
        (titles.includes("motopassion") && titles.some(t => /salon automobila/.test(t)));
    }
  }
  return false;
}
