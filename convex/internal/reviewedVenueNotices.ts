import { v, type Infer } from "convex/values";
import { PUBLICATION_POLICY_VERSION, type ReviewedVenueNoticeReason } from "../../lib/domain/publication/policy";
import { sha256Hex } from "../../lib/domain/reconciliation/evidence-digest";
import { canonicalizeSourceUrl } from "../../lib/domain/source-url";
import { isCrossPostCampaignLineageEvent } from "../../lib/events/cross-post-campaign-aggregate-attestation";
import { getEventExpiryCutoff, isEventExpiredAtCutoff } from "../../lib/events/event-retention";
import { exactJsonValue } from "../../lib/events/exact-json-value";
import type { Doc } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { classifyApprovalCandidates } from "../eventDomain/sourceApproval";
import { evaluateEventPublication, isEventPubliclyVisible } from "../publicationPolicy";

const actor = "service:reviewed-venue-notices-v1";
const appliedAction = "venue_notice_publication_held";
const canonicalReason = "canonical_source_grounding_verified";
const cancellation = /(?:^|[^\p{L}])(?:cancel(?:led|ed|lation)|otkazan[aoie]?|отказан[аоие]?)(?!\p{L})/iu;
const denial = /[?]|(?:^|[^\p{L}])(?:no|not|never|neither|without|unconfirmed|denied|uncertain|unlikely|postponed|isn['’]t|wasn['’]t|nije|ne|nisu|nema|bez|није|не|нису|нема|без)(?!\p{L})/iu;
const listing = v.object({
  id: v.id("events"), updatedAt: v.number(), title: v.string(), date: v.string(),
  time: v.string(), venue: v.string(), sourceUrl: v.string(),
});
const confirmation = {
  version: v.literal(1), officialUrl: v.string(), checkedAt: v.number(), evidence: v.string(),
};
const notice = v.object({
  ...confirmation, kind: v.union(v.literal("cancelled"), v.literal("duplicate"), v.literal("postponed")),
  replacementDate: v.optional(v.string()),
  target: listing, primary: v.optional(listing),
});
const proof = {
  targetFingerprint: v.string(), primaryFingerprint: v.optional(v.string()), digest: v.string(),
};
type Notice = Infer<typeof notice>;
function noticeReason(kind: Notice["kind"]): ReviewedVenueNoticeReason {
  if (kind === "postponed") return "reviewed_venue_postponement";
  return kind === "cancelled" ? "reviewed_venue_cancellation" : "reviewed_venue_duplicate";
}
type Event = Doc<"events">;
type Context = QueryCtx | MutationCtx;

function requireProof(value: unknown, message: string): asserts value {
  if (!value) throw new Error(`Venue notice refused: ${message}`);
}

function fingerprint(value: unknown) {
  return sha256Hex(JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item));
}

function comparable(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gu, "d").replace(/[^\p{L}\p{N}]/gu, "");
}

function heldFingerprintOf(event: Event) {
  return fingerprint({ ...event, publicationEvaluatedAt: undefined });
}

function checkConfirmation(input: Pick<Notice, "version" | "officialUrl" | "checkedAt" | "evidence">,
  work: Infer<typeof listing>) {
  const now = Date.now();
  const { officialUrl, evidence, checkedAt } = input;
  requireProof(input.version === 1 && Number.isSafeInteger(checkedAt) && checkedAt <= now &&
    now - checkedAt <= 86_400_000, "provide a fresh versioned review");
  requireProof(officialUrl.length <= 2048 && /^https:\/\/[^\s]+$/u.test(officialUrl), "public HTTPS venue URL required");
  const url = new URL(officialUrl);
  requireProof(!url.username && !url.password && !url.port &&
    /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/u.test(url.hostname) &&
    !/\.(?:local|localhost|internal|invalid|test|onion|home|lan)$/u.test(url.hostname) &&
    !/[?&](?:token|key|access_token|signature|secret|password)=/iu.test(officialUrl),
    "provide a public venue URL without credentials");
  requireProof(evidence.trim().length >= 40 && evidence.length <= 1600 &&
    evidence.includes(work.date) && evidence.includes(work.time) && comparable(work.title) &&
    comparable(evidence).includes(comparable(work.title)), "review must identify the performance, date and time");
}

async function checkListing(ctx: Context, pin: Infer<typeof listing>) {
  const event = await ctx.db.get(pin.id);
  requireProof(event && event.venueId && event.status === "approved" && event.reviewedBy === undefined &&
    event.reviewedAt === undefined && !event.moderationNote && !event.reviewedDuplicateOf && !event.reviewedSourceUpdate &&
    !event.humanReviewedLegacySourcePolicyVersion && !event.humanReviewedStructuredSourcePolicyVersion &&
    !event.promotionTier && !isCrossPostCampaignLineageEvent(event), "requires an unreviewed, unpromoted standalone approval");
  const source = canonicalizeSourceUrl("instagram", event.instagramPostUrl);
  requireProof(Number.isSafeInteger(pin.updatedAt) && event.updatedAt === pin.updatedAt && event.title === pin.title &&
    event.date === pin.date && event.time === pin.time && event.venue === pin.venue &&
    pin.title.trim() && pin.venue.trim() && source.ok && source.value.canonicalUrl === pin.sourceUrl &&
    event.canonicalSourceUrl === pin.sourceUrl && event.instagramPostUrl?.startsWith("https://"),
    "listing version, identity or original source differs");
  requireProof(/^\d{4}-\d{2}-\d{2}$/u.test(event.date) && Number.isFinite(Date.parse(event.date)) &&
    new Date(event.date).toISOString().slice(0, 10) === event.date &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(pin.time) &&
    !isEventExpiredAtCutoff(event, getEventExpiryCutoff(new Date(Date.now()))),
    "a current listing with an exact local date and time is required");
  const [saved, venue] = await Promise.all([
    ctx.db.query("userSavedEvents").withIndex("by_event", q => q.eq("eventId", event._id)).take(1),
    ctx.db.get(event.venueId),
  ]);
  requireProof(saved.length === 0 && venue && venue.name === pin.venue,
    "saved event or changed venue identity");
  requireProof(event.publicationState === "publishable" && event.publicationReason === canonicalReason &&
    event.publicationPolicyVersion === PUBLICATION_POLICY_VERSION && await isEventPubliclyVisible(ctx, event) &&
    (await evaluateEventPublication(ctx, event)).state === "publishable", "current live publication proof required");
  return event;
}

function checkCast(target: Event, primary: Event) {
  const names = target.title.split(",").map(name => name.trim());
  const cast = names.map(comparable);
  const billed = target.artists.map(comparable);
  const work = comparable(primary.title);
  const caption = comparable(target.sourceCaption ?? "");
  requireProof(target._id !== primary._id && target.canonicalSourceUrl !== primary.canonicalSourceUrl &&
    target.venueId === primary.venueId && target.venue === primary.venue && target.date === primary.date &&
    target.time === primary.time && work.length >= 4 && work !== comparable(target.title) && caption.includes(work),
    "duplicate requires separate sources for one identical performance");
  requireProof(names.length >= 2 && names.length <= 24 && names.every(name => name.split(/\s+/u).length >= 2) &&
    new Set(cast).size === cast.length && billed.length === cast.length &&
    cast.every(name => name.length >= 5 && billed.includes(name) && caption.includes(name)) &&
    primary.artists.every(artist => cast.includes(comparable(artist))), "cast list lacks independent source corroboration");
}

async function lastAudit(ctx: Context, id: Event["_id"]) {
  const [audit] = await ctx.db.query("eventAuditLog").withIndex("by_event", q => q.eq("eventId", id))
    .order("desc").take(1);
  return audit;
}

async function inspect(ctx: Context, input: Notice) {
  requireProof((input.kind === "duplicate") === !!input.primary, "duplicates alone require a primary");
  checkConfirmation(input, input.primary ?? input.target);
  if (input.kind === "postponed") {
    const next = input.replacementDate;
    requireProof(next && /^\d{4}-\d{2}-\d{2}$/.test(next) && next > input.target.date &&
      Number.isFinite(Date.parse(next)) && new Date(next).toISOString().slice(0, 10) === next &&
      input.evidence.includes("postponed to " + next) &&
      !denial.test(input.evidence.replace("postponed to " + next, "")) &&
      !cancellation.test(input.evidence) && !/reinstat|resum|restor|održava|одржава/iu.test(input.evidence),
      "postponement requires the confirmed replacement date");
  } else if (input.kind === "cancelled") {
    requireProof(cancellation.test(input.evidence) && !denial.test(input.evidence) &&
      !/reinstat|resum|restor|održava|одржава/iu.test(input.evidence),
      "explicit venue cancellation confirmation required");
  } else {
    requireProof(/\bone performance only\b/iu.test(input.evidence) &&
      !denial.test(input.evidence) && !cancellation.test(input.evidence) &&
      !/\b(?:another|second|separate|distinct|multiple|two)\s+(?:shows?|sessions?|performances?)\b/iu.test(input.evidence),
      "explicit single performance confirmation required");
  }
  const target = await checkListing(ctx, input.target);
  const primary = input.primary ? await checkListing(ctx, input.primary) : undefined;
  if (primary) checkCast(target, primary);
  const fingerprints = {
    targetFingerprint: fingerprint(target),
    ...(primary ? { primaryFingerprint: fingerprint(primary) } : {}),
  };
  const latest = await lastAudit(ctx, target._id);
  const previousAuditId = latest?._id ?? null;
  const digest = fingerprint({ input, ...fingerprints, previousAuditId });
  return { target, previousAuditId, proof: { ...fingerprints, digest } };
}

export const preview = internalQuery({
  args: { notice },
  returns: v.object(proof),
  handler: async (ctx, args) => (await inspect(ctx, args.notice)).proof,
});

async function publishDecision(ctx: MutationCtx, event: Event, reason: ReviewedVenueNoticeReason | typeof canonicalReason) {
  const publicationEvaluatedAt = Math.max(Date.now(), (event.publicationEvaluatedAt ?? 0) + 1);
  requireProof(Number.isSafeInteger(publicationEvaluatedAt), "invalid publication revision");
  const publish = reason === canonicalReason;
  const patch = {
    publicationState: publish ? "publishable" as const : "hidden" as const,
    publicationReason: reason, publicationEvaluatedAt, publicationPolicyVersion: PUBLICATION_POLICY_VERSION,
  };
  await ctx.db.patch(event._id, patch);
  const stored = await ctx.db.get(event._id);
  requireProof(stored && exactJsonValue(stored, { ...event, ...patch }) &&
    await isEventPubliclyVisible(ctx, stored) === publish, "publication readback was inconsistent");
  return publish ? fingerprint(stored) : heldFingerprintOf(stored);
}

export const apply = internalMutation({
  args: { notice, ...proof },
  returns: v.object({ auditLogId: v.id("eventAuditLog"), heldFingerprint: v.string() }),
  handler: async (ctx, { notice, ...expected }) => {
    const { target, previousAuditId, proof } = await inspect(ctx, notice);
    requireProof(exactJsonValue(proof, expected), "stale or incomplete preview");
    const reason = noticeReason(notice.kind);
    const heldFingerprint = await publishDecision(ctx, target, reason);
    const auditLogId = await ctx.db.insert("eventAuditLog", {
      eventId: target._id, action: appliedAction, actor, createdAt: Date.now(), note: notice.evidence,
      patchJson: JSON.stringify({ notice, proof, heldFingerprint, reason, previousAuditId, previousEvaluation: target.publicationEvaluatedAt }),
    });
    return { auditLogId, heldFingerprint };
  },
});

async function assertDistinctSlot(ctx: Context, candidate: Event) {
  requireProof(candidate.venueId, "venue identity missing");
  const cohort = await ctx.db.query("events").withIndex("by_venueId_status_date", q =>
    q.eq("venueId", candidate.venueId).eq("status", "approved").eq("date", candidate.date)).take(17);
  requireProof(cohort.length <= 16 && cohort.some(row => row._id === candidate._id) &&
    cohort.every(row => row._id === candidate._id || (
      row.time !== candidate.time && classifyApprovalCandidates(candidate, row) === "proven_distinct"
    )), "an overlapping, ambiguous or oversized venue programme requires separate review");
}

export const rollback = internalMutation({
  args: {
    ...confirmation, id: v.id("events"), auditLogId: v.id("eventAuditLog"),
    heldFingerprint: v.string(), confirmRepublish: v.literal(true),
    attestation: v.union(v.literal("confirmed reinstated"), v.literal("confirmed separate performance")),
    currentPrimary: v.optional(listing), primaryFingerprint: v.optional(v.string()),
  },
  returns: v.object({ auditLogId: v.id("eventAuditLog"), publishedFingerprint: v.string() }),
  handler: async (ctx, args) => {
    const [held, audit] = await Promise.all([ctx.db.get(args.id), lastAudit(ctx, args.id)]);
    requireProof(args.confirmRepublish === true && held && held.publicationState === "hidden" &&
      heldFingerprintOf(held) === args.heldFingerprint && audit?.eventId === args.id && audit._id === args.auditLogId &&
      audit.actor === actor && audit.action === appliedAction && audit.patchJson, "hold or audit has changed");
    const receipt = JSON.parse(audit.patchJson);
    const original = receipt.notice as Notice;
    const { digest, ...fingerprints } = receipt.proof;
    requireProof(original.version === 1 && original.target.id === held._id && receipt.heldFingerprint === args.heldFingerprint &&
      digest === fingerprint({ input: original, ...fingerprints, previousAuditId: receipt.previousAuditId }) &&
      receipt.reason === held.publicationReason && original.evidence === audit.note &&
      receipt.reason === noticeReason(original.kind),
      "incorrect hold receipt");
    checkConfirmation(args, original.primary ?? original.target);
    const attestation = original.kind === "duplicate" ? "confirmed separate performance" : "confirmed reinstated";
    requireProof(args.checkedAt > audit.createdAt && args.attestation === attestation &&
      args.evidence.toLowerCase().includes(attestation) && !denial.test(args.evidence) &&
      !cancellation.test(args.evidence) && !comparable(args.evidence).includes(comparable(original.evidence)),
      "provide an affirmative, independent review after the hold");
    const candidate: Event = { ...held, publicationState: "publishable", publicationReason: canonicalReason };
    if (receipt.previousEvaluation === undefined) delete candidate.publicationEvaluatedAt;
    else candidate.publicationEvaluatedAt = receipt.previousEvaluation;
    requireProof(receipt.proof.targetFingerprint === fingerprint(candidate) &&
      !isEventExpiredAtCutoff(candidate, getEventExpiryCutoff(new Date(Date.now()))) &&
      (await evaluateEventPublication(ctx, candidate)).state === "publishable" &&
      await isEventPubliclyVisible(ctx, candidate), "current publication proof failed");
    await assertDistinctSlot(ctx, candidate);
    if (original.primary) {
      const current = args.currentPrimary;
      requireProof(current && current.id === original.primary.id && current.title === original.primary.title &&
        current.sourceUrl === original.primary.sourceUrl && current.venue === original.primary.venue &&
        current.updatedAt > original.primary.updatedAt && (current.date !== held.date || current.time !== held.time) &&
        args.evidence.includes(current.date) && args.evidence.includes(current.time),
        "a corrected, independently confirmed primary slot is required");
      const primary = await checkListing(ctx, current);
      requireProof(primary.venueId === held.venueId && primary.timeStatus === "confirmed" &&
        fingerprint(primary) === args.primaryFingerprint && args.primaryFingerprint !== receipt.proof.primaryFingerprint,
        "corrected primary proof differs");
    } else requireProof(!args.currentPrimary && !args.primaryFingerprint, "unexpected primary");
    const publishedFingerprint = await publishDecision(ctx, held, canonicalReason);
    const auditLogId = await ctx.db.insert("eventAuditLog", {
      eventId: args.id, action: "venue_notice_publication_released", actor, createdAt: Date.now(),
      note: args.evidence, patchJson: JSON.stringify({ ...args, publishedFingerprint }),
    });
    return { auditLogId, publishedFingerprint };
  },
});
