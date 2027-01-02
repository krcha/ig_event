import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { buildInstagramSourceOccurrenceFingerprint } from "../../lib/domain/occurrences/source-fingerprint";
import { readEventEvidenceRecord } from "../../lib/events/confirmed-event-schema-facts";
import { programmeFacts } from "../../lib/events/programme-review";
import { programmeAmendment, type ProgrammeAmendment } from "../../lib/events/programme-notice";
import { terminalSupplement } from "../../lib/events/programme-supplement";
import { programmeAnnouncement, programmeUpdateText, reconcileProgramme, samePerformance, sourceSpace } from "../../lib/events/programme-reconciliation";
import { isSupportedExtractionModel } from "../internal/extractionModel";
import { corroboratedOccurrenceKey, hasExactSourceCollisionOrdinalProof } from "../internal/automaticUniqueSourceProof";

type Event = Doc<"events">;
type Post = Doc<"scrapedPosts">;
type Occurrence = Doc<"sourceOccurrences">;
type Reader = Pick<QueryCtx, "db">;
export const PROGRAMME_ACTOR = "system:programme-reconciliation-v1";
export const PROGRAMME_LIMIT = 12;
export type ProgrammeRef = {
  occurrence?: Id<"sourceOccurrences">;
  post: Id<"scrapedPosts">;
  revision: number;
  event?: Id<"events">;
  version?: number;
  parent?: Id<"events">;
  fingerprint?: string;
  confirmationOnly?: true;
};
export type ProgrammeSource = { event: Event; ref: ProgrammeRef; amendment?: ProgrammeAmendment };

export function combinedProgramme(main: Event, sources: ProgrammeSource[]) {
  return reconcileProgramme(main, sources.filter(s => !s.amendment && !s.ref.confirmationOnly).map(s => s.event),
    sources.flatMap(s => s.amendment ? [s.amendment] : []));
}

function validSource(post: Post, occurrence: Occurrence) {
  return occurrence.state === "satisfied" && post._id === occurrence.sourceDocumentId &&
    post.canonicalSourceUrl === occurrence.canonicalSourceUrl && !!post.postId &&
    post.analysisIsEvent === true && post.analysisContractVersion === "event_evidence_v2" &&
    post.analysisRevision === occurrence.sourceRevision && (post.sourceRevision ?? 1) === occurrence.sourceRevision &&
    !!post.analysisResultJson && isSupportedExtractionModel(post.analysisModel) &&
    !!post.postedAt && Number.isFinite(Date.parse(post.postedAt)) &&
    post.handle === post.username.toLowerCase().replace(/^@/, "") &&
    occurrence.sourceFingerprint === buildInstagramSourceOccurrenceFingerprint(post);
}

function bound(event: Event, post: Post, occurrence: Occurrence) {
  const f = readEventEvidenceRecord(event.normalizedFieldsJson);
  return validSource(post, occurrence) && event.instagramPostId === post.postId &&
    event.canonicalSourceUrl === post.canonicalSourceUrl && event.sourcePostedAt === post.postedAt &&
    event.rawExtractionJson === post.analysisResultJson && (event.sourceCaption ?? "").trim() === (post.caption ?? "").trim() &&
    programmeFacts(event).handle === post.handle &&
    f.sourceOccurrenceKey === occurrence.sourceOccurrenceKey &&
    f.sourceOccurrenceSourceFingerprint === occurrence.sourceFingerprint && programmeAnnouncement(event);
}

// A venue may correct the wording of its ticket instructions after extraction.
// This narrow exception can only point an existing copy at a published event.
// It cannot supply any facts, authorize a new approval or replace a valid source.
function ticketInstructions(text: string) {
  return text.trim().split(/\r?\n/u).map(line =>
    /(?:^|[^\p{L}])(?:karte|ulaznice|biletarnica|tickets|карте|улазнице)(?!\p{L})/iu.test(line)
      ? line.replace(/[ \t]+(?:i|и|and)[ \t]+/giu, " ") : line
  ).join("\n").replace(/[ \t]+/gu, " ");
}

function confirmsRevisedCopy(main: Event, copy: Event, post: Post, occurrence: Occurrence) {
  if (main.status !== "approved" || main.publicationState !== "publishable" || main._id === copy._id ||
      !main.venueId || copy.venueId !== main.venueId || occurrence.venueId !== main.venueId ||
      occurrence.venueResolutionStatus !== "resolved" || occurrence.occurrenceDateKey !== main.date ||
      occurrence.sourceOccurrenceKey !== copy.sourceOccurrenceKey || occurrence.canonicalEventId !== copy._id ||
      !post.handle || main.venueInstagramHandle !== post.handle || copy.venueInstagramHandle !== post.handle ||
      programmeFacts(main).handle !== post.handle || post.processingStatus !== "completed" ||
      post.processingOutcome !== "receipt_complete" || occurrence.sourceRevision < 2 || !validSource(post, occurrence) ||
      !post.caption || !copy.sourceCaption || post.caption === copy.sourceCaption ||
      ticketInstructions(post.caption) !== ticketInstructions(copy.sourceCaption) ||
      copy.date !== main.date || copy.eventType !== main.eventType || copy.title !== main.title ||
      !copy.time || copy.time !== main.time || copy.timeStatus !== "confirmed" || main.timeStatus !== "confirmed" ||
      copy.ticketPrice || copy.sourceConflictFields?.length || !samePerformance(main, copy)) return false;
  for (const [json, caption] of [[copy.rawExtractionJson, copy.sourceCaption], [post.analysisResultJson, post.caption]]) {
    const raw = readEventEvidenceRecord(json);
    if (raw.extraction_contract_version !== "event_evidence_v2" || raw.is_event !== true ||
        raw.source_url !== post.canonicalSourceUrl || raw.source_caption !== caption || raw.price ||
        raw.date !== main.date || raw.title !== main.title || raw.venue !== copy.venue || raw.time !== main.time ||
        !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length ||
        !Array.isArray(raw.schedule_entries) || raw.schedule_entries.length !== 1) return false;
  }
  const updated = readEventEvidenceRecord(occurrence.canonicalEventJson);
  if (updated.time !== main.time || updated.timeStatus !== "confirmed" ||
      updated.dateEvidenceResolvedDate !== main.date || updated.dateEvidenceIsRelative !== false ||
      updated.ticketPrice || !Array.isArray(updated.sourceConflictFields) || updated.sourceConflictFields.length ||
      typeof updated.normalizedFieldsJson !== "string") return false;
  const previous = readEventEvidenceRecord(copy.normalizedFieldsJson);
  const current = readEventEvidenceRecord(updated.normalizedFieldsJson);
  if (previous.sourceOccurrenceSourceFingerprint !== buildInstagramSourceOccurrenceFingerprint({
    ...post, caption: copy.sourceCaption,
  }) || previous.sourceGroundingSourceCaption !== copy.sourceCaption || current.sourceGroundingSourceCaption !== post.caption) return false;
  for (const fields of [previous, current]) {
    if (fields.sourceOccurrenceKey !== copy.sourceOccurrenceKey || fields.sourceAccountRole !== "venue" ||
      fields.sourceGroundingInstagramHandle !== post.handle || fields.splitEventTotal !== 1 ||
      fields.title !== main.title || fields.titleUsedFallback !== false || fields.normalizedDate !== main.date ||
      fields.normalizedVenue !== copy.venue || fields.sourceOccurrenceAmbiguousProvenance === true ||
      fields.sourceGroundingTitleVerified !== true || fields.timeEvidenceVerified !== true ||
      fields.dateEvidenceVerified !== true || fields.venueEvidenceVerified !== true) return false;
  }
  return bound({ ...copy, sourceCaption: post.caption, normalizedFieldsJson: updated.normalizedFieldsJson,
    rawExtractionJson: post.analysisResultJson }, post, occurrence);
}

function refOf(occurrence: Occurrence, event?: Event): ProgrammeRef {
  return {
    occurrence: occurrence._id, post: occurrence.sourceDocumentId, revision: occurrence.sourceRevision,
    ...(event ? { event: event._id, version: event.updatedAt } : {}),
  };
}

// Each split occurrence stands on its own. Another missing carousel slide is
// never permission to manufacture a row, or to discard a satisfied one.
export async function programmeOrigin(ctx: Reader, event: Event, duplicateOf?: Event) {
  if (!event.sourceOccurrenceKey || !event.canonicalSourceUrl) return;
  const fields = readEventEvidenceRecord(event.normalizedFieldsJson);
  const key = await corroboratedOccurrenceKey(ctx, event, fields);
  if (!key) return;
  const matches = await ctx.db.query("sourceOccurrences").withIndex("by_canonical_source_occurrence", q =>
    q.eq("canonicalSourceUrl", event.canonicalSourceUrl!).eq("sourceOccurrenceKey", key)).take(2);
  const occurrence = matches[0];
  if (matches.length !== 1 || occurrence.canonicalEventId !== event._id) return;
  const post = await ctx.db.get(occurrence.sourceDocumentId);
  if (!post) return;
  if (!bound(event, post, occurrence)) {
    if (!duplicateOf || event.status !== "pending" || !confirmsRevisedCopy(duplicateOf, event, post, occurrence)) return;
    const receipts = await ctx.db.query("instagramSourceOccurrenceReceipts").withIndex("by_sourceIdentity",
      q => q.eq("sourceIdentity", occurrence.sourceIdentity)).take(2);
    const receipt = receipts[0];
    if (receipts.length !== 1 || receipt.sourceFingerprint !== occurrence.sourceFingerprint ||
      receipt.deferredChildCount !== 0 || receipt.expectedKeys.length !== 1 || receipt.satisfiedKeys.length !== 1 ||
      receipt.expectedKeys[0] !== key || receipt.satisfiedKeys[0] !== key) return;
    return { ...refOf(occurrence, event), confirmationOnly: true as const, fingerprint: occurrence.sourceFingerprint };
  }
  if (fields.sourceOccurrenceAmbiguousProvenance === true) {
    const receipts = await ctx.db.query("instagramSourceOccurrenceReceipts").withIndex("by_sourceIdentity",
      q => q.eq("sourceIdentity", occurrence.sourceIdentity)).take(2);
    if (receipts.length !== 1 || !hasExactSourceCollisionOrdinalProof(event, fields, post.analysisResultJson!, receipts[0])) return;
  }
  return refOf(occurrence, event);
}

// A provider may have already linked a second post directly to the same
// canonical event. Rebuild just that post's facts, never borrowing its time,
// price or performers from the representative.
function attachedEvent(main: Event, occurrence: Occurrence, post: Post): Event | undefined {
  if (occurrence.canonicalEventId !== main._id || occurrence.venueResolutionStatus !== "resolved" ||
    occurrence.venueId !== main.venueId || occurrence.canonicalSourceUrl === main.canonicalSourceUrl ||
    occurrence.occurrenceDateKey !== main.date || !occurrence.canonicalEventJson || !validSource(post, occurrence)) return;
  const payload = readEventEvidenceRecord(occurrence.canonicalEventJson);
  if (typeof payload.normalizedFieldsJson !== "string" || payload.requestedStatus !== "approved") return;
  const f = readEventEvidenceRecord(payload.normalizedFieldsJson);
  if (f.sourceOccurrenceAmbiguousProvenance === true) return;
  if (typeof f.title !== "string" || !Array.isArray(f.artists) || f.artists.some(x => typeof x !== "string") ||
    f.normalizedDate !== main.date || payload.dateEvidenceResolvedDate !== main.date || f.sourceGroundingInstagramHandle !== post.handle ||
    !Array.isArray(payload.sourceConflictFields ?? []) || (payload.sourceConflictFields as unknown[] | undefined)?.length) return;
  // The payload is persisted by the typed ingestion writer. Explicit keys
  // prevent provider fields from replacing the binding or the representative.
  const facts = payload as Partial<Event>;
  const event: Event = {
    ...main, title: f.title, artists: f.artists, date: main.date,
    sourceOccurrenceKey: occurrence.sourceOccurrenceKey, sourcePostedAt: post.postedAt,
    instagramPostId: post.postId, instagramPostUrl: post.instagramPostUrl,
    canonicalSourceUrl: post.canonicalSourceUrl, sourceCaption: post.caption,
    rawExtractionJson: post.analysisResultJson, normalizedFieldsJson: payload.normalizedFieldsJson,
    dateEvidenceText: facts.dateEvidenceText, dateEvidenceSource: facts.dateEvidenceSource,
    dateEvidenceResolvedDate: facts.dateEvidenceResolvedDate, dateEvidenceIsRelative: facts.dateEvidenceIsRelative,
    time: facts.time, timeSource: facts.timeSource, timeStatus: facts.timeStatus, timeEvidenceKind: facts.timeEvidenceKind,
    timeConfidence: facts.timeConfidence, timeEvidenceText: facts.timeEvidenceText,
    ticketPrice: facts.ticketPrice, sourceConflictFields: [], description: facts.description,
  };
  return programmeAnnouncement(event) && samePerformance(main, event, true) ? event : undefined;
}

export async function attachedProgrammeSources(ctx: Reader, main: Event) {
  const occurrences = await ctx.db.query("sourceOccurrences").withIndex("by_canonical_event", q =>
    q.eq("canonicalEventId", main._id)).take(PROGRAMME_LIMIT + 2);
  if (occurrences.length > PROGRAMME_LIMIT + 1) return;
  const sources: ProgrammeSource[] = [];
  for (const o of occurrences) {
    if (o.state !== "satisfied" || o.canonicalSourceUrl === main.canonicalSourceUrl) continue;
    const post = await ctx.db.get(o.sourceDocumentId);
    const event = post && attachedEvent(main, o, post);
    if (event) sources.push({ event, ref: refOf(o) });
  }
  return sources;
}

// A verified reference need not modify the main programme's time or
// price. It still needs a durable, one-way bookmark after the fold.
export function programmeBookmark(copy: Event, version: number, target: Event) {
  return { version, from: copy._id, fromKey: copy.sourceOccurrenceKey,
    to: target._id, toKey: target.sourceOccurrenceKey, day: target.date, venue: target.venueId };
}

export async function confirmedProgrammeBookmark(ctx: Reader, copy: Event, target: Event) {
  if (!copy.sourceOccurrenceKey || !target.sourceOccurrenceKey || !target.venueId ||
      copy.publicationState !== "hidden" || target.publicationState !== "publishable" ||
      copy.status !== "approved" || copy.reviewedDuplicateOf !== target._id ||
      target.status !== "approved" || target.reviewedDuplicateOf) return false;
  const history = await ctx.db.query("eventAuditLog").withIndex("by_event", q =>
    q.eq("eventId", copy._id)).order("desc").take(6);
  const log = history.find(item =>
    item.action === "programme_reference" && item.actor === "service:programme-rows-v1" ||
    item.action === "reviewed_programme_reference" && item.actor === "service:reviewed-programme-v1" ||
    item.action === "official_guest_change" && item.actor === "service:official-guest-change");
  const saved = readEventEvidenceRecord(log?.patchJson).bookmark;
  if (!saved || typeof saved !== "object") return false;
  const record = saved as Record<string, unknown>;
  return Object.entries(programmeBookmark(copy, copy.updatedAt, target)).every(([key, value]) => record[key] === value);
}

export async function programmeRefs(ctx: Reader, main: Event): Promise<ProgrammeRef[] | undefined> {
  if (main.reviewedSourceUpdate?.text !== programmeUpdateText) return [];
  const audit = await ctx.db.query("eventAuditLog").withIndex("by_event", q =>
    q.eq("eventId", main._id)).order("desc").take(8);
  const entry = audit.find(log => log.action === "programme_reconciled" && log.actor === PROGRAMME_ACTOR);
  const f = readEventEvidenceRecord(entry?.patchJson);
  if (f.version !== main.updatedAt || !Array.isArray(f.sources) || !f.sources.length || f.sources.length > PROGRAMME_LIMIT) return;
  return f.sources as ProgrammeRef[];
}

export async function readProgrammeSource(ctx: Reader, main: Event, ref: ProgrammeRef): Promise<ProgrammeSource | undefined> {
  if (!ref.occurrence) {
    const post = await ctx.db.get(ref.post);
    if (!post?.caption || !post.postedAt || post.processingStatus !== "completed" ||
      (post.sourceRevision ?? 1) !== ref.revision || post.analysisRevision !== ref.revision ||
      !post.canonicalSourceUrl || ref.fingerprint && ref.fingerprint !== buildInstagramSourceOccurrenceFingerprint(post)) return;
    const amendment = post.analysisIsEvent === false
      ? programmeAmendment(post.caption, Date.parse(post.postedAt))
      : ref.fingerprint && isSupportedExtractionModel(post.analysisModel) ? terminalSupplement(main, post) : undefined;
    if (!amendment) return;
    return { ref, amendment, event: { ...main, sourcePostedAt: post.postedAt,
      canonicalSourceUrl: post.canonicalSourceUrl, instagramPostUrl: post.instagramPostUrl } };
  }
  const [post, occurrence, sibling] = await Promise.all([
    ctx.db.get(ref.post), ctx.db.get(ref.occurrence), ref.event ? ctx.db.get(ref.event) : undefined,
  ]);
  if (!post || !occurrence || occurrence.sourceRevision !== ref.revision) return;
  if (!ref.event) {
    const parent = ref.parent ? await ctx.db.get(ref.parent) : main;
    if (!parent || ref.parent && (parent.reviewedDuplicateOf !== main._id || parent.status !== "approved" ||
      parent.date !== main.date || parent.venueId !== main.venueId || parent.updatedAt !== ref.version)) return;
    const event = attachedEvent(parent, occurrence, post);
    if (event) return { event, ref };
    return;
  }
  if (!sibling || sibling.reviewedDuplicateOf !== main._id || sibling.status !== "approved" ||
    sibling.updatedAt !== ref.version || sibling.date !== main.date ||
    occurrence.canonicalEventId !== sibling._id) return;
  if (ref.confirmationOnly) {
    if (ref.fingerprint !== occurrence.sourceFingerprint || !confirmsRevisedCopy(main, sibling, post, occurrence)) return;
  } else if (!bound(sibling, post, occurrence)) return;
  if (sibling.venueId && sibling.venueId !== main.venueId && sourceSpace(sibling) !== main.venue) return;
  return { event: { ...sibling, venue: main.venue, venueId: main.venueId }, ref };
}

export async function reconciledDisplay(ctx: Reader, main: Event): Promise<Event> {
  const refs = await programmeRefs(ctx, main);
  const clean = { ...main, reviewedSourceUpdate: undefined };
  if (!refs?.length) return clean;
  const active = (await Promise.all(refs.map(ref => readProgrammeSource(ctx, main, ref))))
    .filter((s): s is ProgrammeSource => !!s);
  if (!active.length) return clean;
  const link = active.find(s => s.event.instagramPostUrl === main.reviewedSourceUpdate?.sourceUrl);
  return combinedProgramme(link ? main : clean, active);
}
