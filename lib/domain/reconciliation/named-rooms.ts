import type { Doc } from "../../../convex/_generated/dataModel";
import { toSearchableText as fold } from "../venues/normalization";
import { programmeFacts } from "../../events/programme-review";
import { readEventEvidenceRecord } from "../../events/confirmed-event-schema-facts";

type Event = Doc<"events">;
const title = (name: string) => fold(name).replace(/^the /, "").replace(/\bnite\b/g, "night");
const heading = /^(gornji klub|donji klub|upper floor|lower floor|main stage|second stage) (.+)$/;
const named = (text: string, key: string) => title(text) === key || title(text).startsWith(key + " by ");

// A dedicated room poster may give only the start while the venue-wide
// schedule also gives a closing hour. Two explicit, differing ends still fail.
function alignedRoomStarts(a?: string, b?: string) {
  const range = /^([01]\d|2[0-3]):[0-5]\d(?:-(?:[01]\d|2[0-3]):[0-5]\d)?$/u;
  return !!a && !!b && range.test(a) && range.test(b) && a.slice(0, 5) === b.slice(0, 5) &&
    (a.length === 5 || b.length === 5 || a === b);
}

// A theatre's monthly repertoire often names the auditorium in the heading
// and prints only the play and day in each poster row. A mixed heading is
// intentionally unusable unless the row itself specifies the stage.
export function auditorium(event: Event) {
  const room = (text: string) => {
    const big = /\b(?:velik(?:a scena|oj sceni|u scenu)|large stage)\b/.test(text);
    const small = /\b(?:mal(?:a scena|oj sceni|u scenu)|scen[aiu] rasa plaovic|small stage)\b/.test(text);
    return big && small ? "mixed" : big ? "large" : small ? "small" : undefined;
  };
  const fromRow = room(fold(programmeFacts(event).row));
  if (fromRow) return fromRow;
  const caption = event.sourceCaption ?? "";
  const firstLine = fold(caption.trim().split(/\r?\n/)[0]);
  const section = room(firstLine);
  if (section && /\b(?:repertoar|program|na sceni|scena|stage)\b/.test(firstLine)) return room(fold(caption));
}

export function distinctStageProgrammes(candidate: Event, other: Event) {
  if (!candidate.venueId || candidate.venueId !== other.venueId || candidate.date !== other.date ||
      !candidate.venueInstagramHandle || candidate.venueInstagramHandle !== other.venueInstagramHandle ||
      candidate.instagramPostId === other.instagramPostId || !candidate.canonicalSourceUrl || !other.canonicalSourceUrl ||
      candidate.canonicalSourceUrl === other.canonicalSourceUrl || other.publicationState !== "publishable" ||
      other.status !== "approved" || other.reviewedDuplicateOf) return false;
  const a = title(candidate.title), b = title(other.title);
  if (Math.min(a.length, b.length) < 4 || a.includes(b) || b.includes(a) ||
    candidate.artists.some(x => other.artists.some(y => fold(x) === fold(y)))) return false;
  for (const event of [candidate, other]) {
    const f = readEventEvidenceRecord(event.normalizedFieldsJson);
    const facts = programmeFacts(event);
    if (event.eventType !== "arts & culture" || !facts.owner || !event.sourceCaption ||
        f.sourceGroundingSourceCaption !== event.sourceCaption || event.dateEvidenceResolvedDate !== event.date ||
        event.dateEvidenceIsRelative !== false || event.sourceConflictFields?.length || !event.sourceOccurrenceKey ||
        f.extractionContractVersion !== "event_evidence_v2" || f.sourceOccurrencePlanUnverified === true ||
        f.sourceOccurrenceAmbiguousProvenance === true || f.dateEvidenceVerified !== true ||
        f.titleUsedFallback !== false || f.normalizedDate !== event.date || f.title !== event.title ||
        !(f.sourceGroundingTitleVerified === true || f.identityEvidenceVerified === true && title(facts.row).includes(title(event.title))) ||
        /\b(?:otkazan\w*|odlozen\w*|promena scene|premesten\w*|umesto|zamena|moved to|cancelled|postponed)\b/.test(fold(event.sourceCaption))) return false;
  }
  const first = auditorium(candidate), second = auditorium(other);
  return first === "large" && second === "small" || first === "small" && second === "large";
}

// Prove two advertised rooms from the venue's own already published bill.
// Do not let a shared address, a DJ in another room or a shared opening hour
// either collapse them or create a new show without its own announcement.
export function namedRoomGroup(target: Event, published: Event, conflicts: Event[]) {
  if (published.publicationState !== "publishable" || published.reviewedDuplicateOf ||
    !published.venueId || !published.venueInstagramHandle || published.status !== "approved" ||
    published.timeStatus !== "confirmed" || !published.sourceCaption || published.sourceConflictFields?.length ||
    !programmeFacts(published).owner || published.date !== target.date) return;
  const proof = readEventEvidenceRecord(published.normalizedFieldsJson);
  if (proof.dateEvidenceVerified !== true || proof.identityEvidenceVerified !== true ||
    proof.sourceGroundingSourceCaption !== published.sourceCaption || proof.splitEventTotal !== 1) return;
  const rooms = published.sourceCaption.split(/\r?\n/).map(line => heading.exec(fold(line))).filter(row => !!row);
  if (rooms.length !== 2 || rooms[0]![1] === rooms[1]![1]) return;
  const old = title(published.title), next = title(target.title);
  if (old === next || Math.min(old.length, next.length) < 6) return;
  const prior = rooms.filter(row => named(row![2], old));
  const other = rooms.filter(row => named(row![2], next));
  if (prior.length !== 1 || other.length !== 1 || prior[0] === other[0]) return;
  const group: Event[] = [];
  for (const event of [target, ...conflicts]) {
    if (event._id === published._id) continue;
    if (event.venueId !== published.venueId || event.date !== published.date || event.status !== "pending" ||
      event.venueInstagramHandle !== published.venueInstagramHandle || !programmeFacts(event).owner ||
      event.dateEvidenceResolvedDate !== event.date || event.dateEvidenceIsRelative || event.sourceConflictFields?.length ||
      event.reviewedAt || event.reviewedBy || event.moderationNote || event.reviewedDuplicateOf) return;
    const key = title(event.title);
    if (key === old) continue;
    if (key !== next || (event.timeStatus === "confirmed" && !alignedRoomStarts(event.time, published.time))) return;
    const lines = (event.sourceCaption ?? "").split(/\r?\n/).map(fold);
    const inline = (event.sourceCaption ?? "").split(/\r?\n/)[0].split(/\s+[-–—|]\s+/u).map(fold);
    const ownHeading = inline.length >= 3 && inline[1] === other[0]![1] &&
      (inline[0] === fold(event.venue) || inline[0] === "klub " + fold(event.venue)) &&
      !inline.includes(prior[0]![1]) && named(lines[1] ?? "", next) &&
      lines.some(line => line === prior[0]![1] + " " + old);
    const statesRoom = (lines.includes(other[0]![1]) || ownHeading) && !lines.includes(prior[0]![1]);
    if (statesRoom && event.timeStatus === "confirmed" && alignedRoomStarts(event.time, published.time) &&
      lines.some(line => title(line).startsWith(next))) group.push(event);
  }
  if (!group.some(event => event._id === target._id) ||
    new Set(group.map(x => x.instagramPostId)).size !== group.length) return;
  return group.sort((a, b) => a._creationTime - b._creationTime || a._id.localeCompare(b._id));
}
