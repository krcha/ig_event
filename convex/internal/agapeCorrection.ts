import { programmeBookmark } from "../eventDomain/programmeSources";
import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import { prepareModerationDecision, unwrapModerationResult } from "../../lib/domain/moderation/index";
import { beforeModerationStatusChange } from "../../lib/domain/publication/policy";
import { readEventEvidenceRecord as read } from "../../lib/events/confirmed-event-schema-facts";
import { assertServiceUpdateEventPolicy, nextEventUpdatedAt } from "../../lib/events/event-update-precondition";
import { programmeNotice, retrospectiveOnly } from "../../lib/events/programme-notice";
import { agapeProgrammeKey } from "../../lib/events/reviewed-programme-occurrence-titles";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { reassignSavedEventReferences, refreshCanonicalEventDerivedStates, writeEventAuditLog } from "../eventDomain/persistence";
import { assertApprovalCandidatePolicy, assertPersistedServiceSourcePolicy } from "../eventDomain/sourceApproval";
import { isEventPubliclyVisible } from "../publicationPolicy";
import { diagnoseCompleteAutomaticUniqueSourceProof } from "./automaticUniqueSourceProof";

const notice = "https://mojakarta.rs/event/muzicki-agape-gost-svestenik-aleksandar-prascevic-akademija-28-beograd-1912027";
const actor = "service:official-guest-change";
const date = "2027-01-19";
const title = "Muzički Agape";
const guest = "Aleksandar Praščević";
const host = "Aleksandar Gajšek";
const originals = [
  { post: "DhDkJmdtHbA", title, artists: ["Peca Popović"], quote: "ponedeljak, 19. januar" },
  { post: "DhGDn5SDXFl", title: title + " sa Aleksandrom Gajšekom", artists: [host, "Peca Popović"], quote: "19. januar" },
  { post: "DhlEv8SKojE", title: "Na Bogojavljensku noć", artists: [guest, "Aleksandar Gajić"], quote: "19. јануара" },
];
const args = { rows: v.array(v.object({ id: v.id("events"), expectedUpdatedAt: v.number() })) };
const returns = v.object({ main: v.id("events"), references: v.array(v.id("events")), notice: v.string() });
type Input = { rows: { id: Id<"events">; expectedUpdatedAt: number }[] };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function verified(ctx: QueryCtx, input: Input["rows"][number], i: number) {
  const original = originals[i];
  const event = await ctx.db.get(input.id);
  if (!event || event.updatedAt !== input.expectedUpdatedAt || event.status !== "pending" ||
      event.publicationState !== "hidden" || event.reviewedAt || event.reviewedBy || event.reviewedDuplicateOf ||
      event.moderationNote || event.programmeStart || event.reviewedSourceUpdate || event.promotionTier ||
      event.humanReviewedLegacySourcePolicyVersion || event.humanReviewedStructuredSourcePolicyVersion ||
      event.date !== date || event.dateEvidenceResolvedDate !== date || event.dateEvidenceIsRelative ||
      event.time !== "20:00" || event.timeStatus !== "confirmed" || event.dateEvidenceText !== original.quote ||
      event.venue !== "Akademija 28" || !event.venueId || event.venueInstagramHandle !== "akademija28" ||
      event.title !== original.title || !same(event.artists, original.artists) || !event.sourcePostedAt ||
      !event.sourceCaption || programmeNotice(event.sourceCaption) || retrospectiveOnly(event.sourceCaption) ||
      event.canonicalSourceUrl !== "https://www.instagram.com/p/" + original.post + "/" ||
      event.instagramPostUrl !== event.canonicalSourceUrl || !event.sourceOccurrenceKey ||
      !same(event.sourceConflictFields, i === 0 ? ["date"] : [])) throw Error("Programme changed");
  const fields = read(event.normalizedFieldsJson);
  const raw = read(event.rawExtractionJson);
  const rows = Array.isArray(raw.schedule_entries) ? raw.schedule_entries.filter(row =>
    row.source_text === fields.rowSourceText && row.date_evidence?.exact_text === original.quote &&
    row.venue === event.venue && row.title === event.title && row.time === event.time &&
    same(row.artists, event.artists)) : [];
  if (rows.length !== 1 || fields.sourceAccountRole !== "venue" || fields.sourceGroundingInstagramHandle !== "akademija28" ||
      fields.venueEvidenceVerified !== true || fields.timeEvidenceVerified !== true || fields.sourceOccurrencePlanUnverified ||
      fields.sourceOccurrenceAmbiguousProvenance || fields.officialProgrammeCorrection || raw.is_event !== true ||
      raw.non_event_reason || raw.source_url !== event.canonicalSourceUrl || raw.source_caption !== event.sourceCaption)
    throw Error("Unbound programme");
  const proof = await diagnoseCompleteAutomaticUniqueSourceProof(ctx, event);
  const post = proof.sourcePostId && await ctx.db.get(proof.sourcePostId);
  const hold = await ctx.db.query("automaticApprovalHolds").withIndex("by_event", q => q.eq("eventId", event._id)).unique();
  if (!proof.complete || !post || post.processingLeaseOwner || post.processingStatus !== "completed" ||
      post.canonicalSourceUrl !== event.canonicalSourceUrl || post.postedAt !== event.sourcePostedAt ||
      post.caption !== event.sourceCaption || hold?.leaseOwner) throw Error("Source changed");
  return { event, fields, hold };
}

// A one-off amendment for three releases of one performance. The ticket
// issuer explicitly replaces the earlier guest. The programme poster and
// issuer agree on the host's name. Do not rewrite any original receipt.
async function prepare(ctx: QueryCtx, { rows }: Input) {
  if (rows.length !== originals.length || date <= getBelgradeDayKey()) throw Error("Invalid guest change");
  const entries = await Promise.all(rows.map((input, i) => verified(ctx, input, i)));
  const [{ event: early }, { event: bill }, { event: main, fields }] = entries;
  if (main.sourceOccurrenceKey !== agapeProgrammeKey || entries.some(x => x.event.venueId !== main.venueId) ||
      !(Date.parse(main.sourcePostedAt!) > Date.parse(bill.sourcePostedAt!) && Date.parse(bill.sourcePostedAt!) > Date.parse(early.sourcePostedAt!)) ||
      !early.sourceCaption!.includes("19. januar u 20h") || !early.sourceCaption!.includes("Muzički Agape: gost Peca Popović") ||
      entries[1].fields.rowSourceText !== "19. januar u 20h Muzički Agape sa Aleksandrom Gajšekom gost Peca Popović" ||
      fields.rowSourceText !== "Na Bogojavljensku noć; 19. јануара у 20:00 ч; Akademija 28, Beograd" ||
      !main.sourceCaption!.includes("Muzičkih Agapa, sveštenik Aleksandar Praščević bira 10 pesama") ||
      !main.sourceCaption!.includes("19. januara u 20 časova, u Akademiji 28 u Beogradu") ||
      !main.sourceCaption!.includes("mojakarta.rs") || main.ticketPrice ||
      !same(fields.moderationPendingReasons, ["requires_human_approval", "invalid_date_evidence"]) ||
      fields.identityEvidenceVerified !== true || fields.dateEvidenceVerified !== false || fields.dateSuspiciousYear !== false ||
      fields.titleUsedFallback !== false || fields.trustedVenueSource !== true) throw Error("Unconfirmed replacement");
  const pending = await ctx.db.query("events").withIndex("by_venueId_status_date", q =>
    q.eq("venueId", main.venueId!).eq("status", "pending").eq("date", date)).take(4);
  if (pending.length !== rows.length || pending.some(x => !rows.some(row => row.id === x._id))) throw Error("Additional candidate");

  const decision = unwrapModerationResult(prepareModerationDecision({
    kind: "automated", entryPoint: "automated", hasDate: true, hasVenue: true, dateConfidence: "high",
    baseConfidenceScore: typeof fields.confidence === "number" ? fields.confidence : null,
    missingTime: false, missingImage: !main.imageUrl, allowMissingImage: false,
    titleUsedFallback: false, suspiciousYear: false, sourceGroundingVerified: false,
    sourceGroundingTitleVerified: false, sourceGroundingDateVerified: true,
    sourceGroundingIdentityContextVerified: false, approvalCaptionSourceCoherent: false,
    trustedVenueSource: true, structuredEvidenceVerified: true, autoApprovalBlockers: [],
  }));
  if (!decision.autoApproved || decision.autoApproveRule !== "event_evidence_v2") throw Error("Review required");
  const references = [early._id, bill._id];
  const artists = [guest, host];
  const patch = {
    title, artists, status: decision.targetStatus, updatedAt: nextEventUpdatedAt(main.updatedAt),
    description: "Aleksandar Gajšek razgovara sa sveštenikom Aleksandrom Praščevićem o deset pesama koje su obeležile život gosta.",
    normalizedFieldsJson: JSON.stringify({ ...fields, title, artists, titleSource: "official_programme",
      dateEvidenceVerified: true, structuredEvidenceVerified: true,
      moderationPendingReasons: decision.pendingReasons, moderationSignals: decision.signals,
      moderationAutoApproved: decision.autoApproved, moderationAutoApproveRule: decision.autoApproveRule,
      officialProgrammeCorrection: { notice, references, originalTitle: main.title, originalArtists: main.artists },
    }),
  };
  assertServiceUpdateEventPolicy(main.status, patch, main);
  const candidate = { ...main, ...patch };
  if (await assertPersistedServiceSourcePolicy(ctx, candidate)) throw Error("Unverified venue source");
  await assertApprovalCandidatePolicy(ctx, candidate);
  return { entries, patch, summary: { main: main._id, references, notice } };
}

export const preview = internalQuery({ args, returns, handler: async (ctx, input) => (await prepare(ctx, input)).summary });
export const apply = internalMutation({
  args, returns,
  handler: async (ctx, input) => {
    const { entries, patch, summary } = await prepare(ctx, input);
    for (const { event, hold } of entries) {
      const changes = event._id === summary.main ? patch : {
        status: "approved" as const, reviewedDuplicateOf: summary.main, updatedAt: nextEventUpdatedAt(event.updatedAt),
      };
      await ctx.db.patch(event._id, { ...beforeModerationStatusChange(event, "approved"), ...changes });
      const bookmarks = event._id === summary.main ? 0 : await reassignSavedEventReferences(ctx, event._id, summary.main);
      if (hold) await ctx.db.patch(hold._id, { status: "resolved", expectedUpdatedAt: changes.updatedAt,
        lastRepairReason: "official_guest_change", updatedAt: Date.now() });
      await writeEventAuditLog(ctx, event._id, "official_guest_change", { actor, patch: {
        ...summary, ...(event._id !== summary.main && { bookmark: programmeBookmark(event, changes.updatedAt,
          entries.find(row => row.event._id === summary.main)!.event) }), previousTitle: event.title, previousArtists: event.artists, bookmarks,
      } });
    }
    await refreshCanonicalEventDerivedStates(ctx, entries.map(({ event }) => event._id));
    const saved = await ctx.db.get(summary.main);
    if (!saved || saved.publicationState !== "publishable" || !await isEventPubliclyVisible(ctx, saved) ||
        !(await diagnoseCompleteAutomaticUniqueSourceProof(ctx, saved)).complete) throw Error("Guest change not verified");
    for (const id of summary.references) {
      const copy = await ctx.db.get(id);
      if (copy?.publicationState !== "hidden" || copy.reviewedDuplicateOf !== saved._id)
        throw Error("Duplicate not represented");
    }
    return summary;
  },
});
