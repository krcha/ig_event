import type { Doc } from "../../../convex/_generated/dataModel";
import { toSearchableText as fold } from "../venues/normalization";
import { programmeFacts } from "../../events/programme-review";
import { readEventEvidenceRecord } from "../../events/confirmed-event-schema-facts";

type Event = Doc<"events">;
const title = (name: string) => fold(name).replace(/^the /, "").replace(/\bnite\b/g, "night");
const heading = /^(gornji klub|donji klub|upper floor|lower floor|main stage|second stage) (.+)$/;
const named = (text: string, key: string) => title(text) === key || title(text).startsWith(key + " by ");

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
    if (key !== next || (event.timeStatus === "confirmed" && event.time !== published.time)) return;
    const lines = (event.sourceCaption ?? "").split(/\r?\n/).map(fold);
    const statesRoom = lines.includes(other[0]![1]) && !lines.includes(prior[0]![1]);
    if (statesRoom && event.timeStatus === "confirmed" && event.time === published.time &&
      lines.some(line => title(line).startsWith(next))) group.push(event);
  }
  if (!group.some(event => event._id === target._id) ||
    new Set(group.map(x => x.instagramPostId)).size !== group.length) return;
  return group.sort((a, b) => a._creationTime - b._creationTime || a._id.localeCompare(b._id));
}
