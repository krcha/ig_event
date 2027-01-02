import { pinnedProgrammeRow } from "../independentSchedule";
import { ConvexError, type Infer } from "convex/values";
import type { Id, Doc } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { hasSharedCaptionVenue, programmeWithdrawnOrMoved } from "../../../lib/domain/venues/shared-caption-venue";
import { normalizeHandle, toSearchableText } from "../../../lib/domain/venues/normalization";
import { venueRequiresPhysicalDetails } from "../../../lib/taxonomy/venue-types";
import { exactJsonValue } from "../../../lib/events/exact-json-value";
import { getBelgradeDayKey } from "../../../lib/pipeline/belgrade-day-key";
import { prepareUpcomingVenueRepair, persistUpcomingVenueRepair, upcomingVenueRepairPlan } from "./upcomingVenueRepairs";
import { evaluateAutomaticUniqueApproval } from "../automaticUniqueApprovalPreflight";
import { persistAutomaticUniqueApproval } from "../automaticUniqueApproval";

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function parse(value: string | undefined) {
  try { return object(JSON.parse(value ?? "null")); } catch { return null; }
}
const eligibleReasons = new Set(["requires_human_approval", "missing_venue", "unresolved_venue_identity", "unscoped_canonical_venue_evidence"]);

// Older extracts marked an identity invalid when the schedule used a
// heading. Recheck the literal headline against the saved caption, with
// separate day evidence for the selected row. Never rewrite the extraction.
function corroboratedTitle(event: Doc<"events">, row: Record<string, unknown>, rows: unknown[]) {
  const title = toSearchableText(event.title);
  const caption = toSearchableText(event.sourceCaption ?? "");
  const line = toSearchableText(String(row.source_text ?? "").replaceAll("_", " "));
  const day = object(row.date_evidence);
  if ((title.length < 8 && !/^\p{L}{3,} \p{L}{3,}$/u.test(title)) || !(" " + caption + " ").includes(" " + title + " ") ||
      day?.is_relative !== false || day.resolved_date !== event.date ||
      !event.dateEvidenceText?.trim() || day.exact_text !== event.dateEvidenceText ||
      event.dateEvidenceResolvedDate !== event.date ||
      !String(row.source_text).includes(event.dateEvidenceText)) return false;
  if ((" " + line + " ").includes(" " + title + " ")) return true;
  return rows.length > 1 && rows.every(r => object(r)?.title === event.title) &&
    day.source === "caption" && (event.sourceCaption ?? "").includes(String(row.source_text));
}

export function hasNamedPendingVenueEvidence(event: Doc<"events">) {
  if (event.status !== "pending" || event.venueId || event.venue.trim() || event.date < getBelgradeDayKey() ||
      event.reviewedAt !== undefined || event.reviewedBy !== undefined || event.moderationNote?.trim() ||
      event.humanReviewedLegacySourcePolicyVersion !== undefined || event.humanReviewedStructuredSourcePolicyVersion !== undefined ||
      event.sourceConflictFields?.length) return false;
  const fields = parse(event.normalizedFieldsJson);
  const raw = parse(event.rawExtractionJson);
  if (!fields || !raw || raw.is_event !== true || raw.extraction_contract_version !== "event_evidence_v2" ||
      !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length ||
      fields.humanReviewedLegacySourcePolicyVersion !== undefined || fields.humanReviewedStructuredSourcePolicyVersion !== undefined ||
      fields.title !== event.title || fields.normalizedDate !== event.date || fields.titleUsedFallback !== false ||
      fields.titleDerivedFromContext !== false || fields.approvalTitleSensible !== true || fields.sourceOccurrencePlanUnverified !== false ||
      fields.dateEvidenceVerified !== true || fields.timeEvidenceVerified !== true ||
      fields.venueEvidenceVerified !== true || fields.materialSourceConflictCount !== 0 ||
      !Array.isArray(fields.moderationPendingReasons) || !fields.moderationPendingReasons.some(r => r === "missing_venue" || r === "unresolved_venue_identity") ||
      !fields.moderationPendingReasons.every(r => eligibleReasons.has(r) || r === "invalid_identity_evidence") ||
      !Array.isArray(raw.schedule_entries) || raw.schedule_entries.length > 64 ||
      typeof fields.rowSourceText !== "string" || !fields.rowSourceText.trim()) return false;
  const matches = raw.schedule_entries.map(object).filter(r => r?.source_text === fields.rowSourceText &&
    object(r?.date_evidence)?.resolved_date === event.date);
  const source = [event.sourceCaption, fields.rowSourceText, event.title].join("\n");
  if (programmeWithdrawnOrMoved(source)) return false;
  if (matches.length !== 1 || !matches[0]) return false;
  const row = matches[0];
  // A single tagged act may be the normalized title of a themed programme.
  const billedAct = /^@[a-z0-9_.]{3,30}$/iu.test(event.title) && event.artists.length === 1 &&
    event.artists[0] === event.title && Array.isArray(row.artists) &&
    row.artists.length === 1 && row.artists[0] === event.title &&
    fields.rowSourceText.split(/\s+/u).includes(event.title) && fields.identityEvidenceVerified === true;
  if (row.title !== event.title && !billedAct) return false;
  if (fields.identityEvidenceVerified === true && !fields.moderationPendingReasons.includes("invalid_identity_evidence")) return true;
  return Boolean(pinnedProgrammeRow(event)) ||
    (fields.sourceAccountRole === "venue" && corroboratedTitle(event, matches[0], raw.schedule_entries));
}

type Prepared = Awaited<ReturnType<typeof prepareUpcomingVenueRepair>>;
export type NamedVenuePlan = Infer<typeof upcomingVenueRepairPlan>;
async function hasExactVenueScope(ctx: MutationCtx, prepared: Prepared) {
  const { event, nextEvent, plan, venueHandle } = prepared;
  if (!plan.sourceAccountId) return false;
  const account = await ctx.db.get(plan.sourceAccountId);
  if (!account?.active) return false;
  const fields = parse(event.normalizedFieldsJson)!;
  const raw = parse(event.rawExtractionJson)!;
  const rows = (raw.schedule_entries as unknown[]).map(object);
  if (normalizeHandle(String(fields.sourceGroundingInstagramHandle ?? "")) !== normalizeHandle(account.handle)) return false;
  const pinned = pinnedProgrammeRow(event);
  if (pinned) return (account.role === "venue" || account.role === "promoter") &&
    fields.sourceAccountRole === account.role && pinned.place === nextEvent.venue &&
    pinned.address === nextEvent.venueLocation;
  if (!rows.every(r => r?.venue === nextEvent.venue)) return false;
  if (account.role === "venue" && fields.sourceAccountRole === "venue") {
    return account.venueId === plan.venueId && normalizeHandle(account.handle) === venueHandle;
  }
  if (fields.sourceAccountRole !== "promoter") return false;
  // Match the role used at ingestion for a legacy promoter incorrectly
  // recorded as a venue. An actual physical owner can never enter this path.
  if (account.role !== "promoter") {
    const legacy = account.role === "venue" && account.venueId && await ctx.db.get(account.venueId);
    if (!legacy || normalizeHandle(legacy.instagramHandle) !== account.handle ||
        venueRequiresPhysicalDetails(legacy.category)) return false;
  }
  const shared = object(object(raw.shared_schedule_context)?.venue);
  const caption = event.sourceCaption ?? "";
  if (hasSharedCaptionVenue({ caption, handle: venueHandle, venue: nextEvent.venue, shared, rows })) return true;
  // A promoter can put a single explicit invitation before a dated list.
  // Artist tags in the list cannot establish the venue.
  if (!venueHandle || raw.venue !== nextEvent.venue ||
      /📍|\b(?:adresa|address|lokacija|location|venue)\b|\b(?:u|na|kod|at)\s+@/iu.test(caption)) return false;
  if (rows.length === 1) {
    return caption.split(/\r?\n/u)[0].trim().toLowerCase() === event.title.toLowerCase() + " @" + venueHandle &&
      caption.match(/@[a-z0-9_.]+/giu)?.length === 1;
  }
  if (shared?.source !== "caption" || shared.applies_to_all !== true || shared.value !== nextEvent.venue ||
      typeof shared.evidence !== "string" || !caption.includes(shared.evidence) ||
      !rows.every(r => typeof r?.source_text === "string" && r.source_text &&
        caption.indexOf(r.source_text) > caption.indexOf(String(shared.evidence)))) return false;
  const invitations = [...caption.matchAll(/(?:čekamo vas|vidimo se|join us|see you)\s+@([a-z0-9_.]+)/giu)];
  return invitations.length === 1 && invitations[0][1].toLowerCase() === venueHandle &&
    shared.evidence.includes(invitations[0][0]);
}

export type NamedVenueResult = { outcome: "approved" | "already_applied" | "stale" | "held"; reason: string };
const blocked = (reason: string): NamedVenueResult => ({ outcome: "held", reason });

export async function approveNamedPendingVenue(ctx: MutationCtx, args: {
  id: Id<"events">; expectedUpdatedAt: number; plan?: NamedVenuePlan;
}): Promise<NamedVenueResult> {
  const event = await ctx.db.get(args.id);
  const previous = object(parse(event?.normalizedFieldsJson)?.automaticNamedVenueRepair);
  if (event?.status === "approved" && previous?.version === 1 && previous.expectedUpdatedAt === args.expectedUpdatedAt &&
      (!args.plan || (previous.sourceFingerprint === args.plan.sourceFingerprint && previous.sourceRevision === args.plan.sourceRevision))) {
    return { outcome: "already_applied", reason: "exact_version_previously_approved" };
  }
  if (!event || event.status !== "pending" || event.updatedAt !== args.expectedUpdatedAt) return { outcome: "stale", reason: "event_version_changed" };
  if (!hasNamedPendingVenueEvidence(event)) return blocked("named_programme_evidence_required");
  let prepared: Prepared;
  try { prepared = await prepareUpcomingVenueRepair(ctx, args); }
  catch (error) {
    if (error instanceof ConvexError) return blocked("source_or_venue_proof_incomplete");
    throw error;
  }
  if (args.plan && !exactJsonValue(args.plan, prepared.plan)) return { outcome: "stale", reason: "source_or_venue_version_changed" };
  if (!(await hasExactVenueScope(ctx, prepared))) return blocked("venue_scope_not_certified");
  const { plan, nextEvent } = prepared;
  nextEvent.normalizedFieldsJson = JSON.stringify({ ...parse(nextEvent.normalizedFieldsJson), automaticNamedVenueRepair: {
    version: 1, expectedUpdatedAt: event.updatedAt, sourceFingerprint: plan.sourceFingerprint, sourceRevision: plan.sourceRevision,
  } });
  const bound = await persistUpcomingVenueRepair(ctx, prepared, "service:auto-unique");
  const evaluation = await evaluateAutomaticUniqueApproval(ctx, bound);
  if (!evaluation.approval) throw new ConvexError({ namedVenueHold: evaluation.diagnostic.holdReason });
  const result = await persistAutomaticUniqueApproval(ctx, bound, evaluation.approval);
  if (result.publicationState !== "publishable") throw new ConvexError({ namedVenueHold: "final_publication_proof_failed" });
  return { outcome: "approved", reason: "named_occurrence_and_venue_verified" };
}
