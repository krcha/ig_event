import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { normalizeVenueStreetAddress as address, toSearchableText as fold } from "../../lib/domain/venues/normalization";
import { programmeDates, programmeNotice, retrospectiveOnly } from "../../lib/events/programme-notice";
import { readEventEvidenceRecord } from "../../lib/events/confirmed-event-schema-facts";
import {
  getEffectiveEventEvidenceV2Conflicts, hasHumanReviewableStructuredSourceAttestation, nextEventUpdatedAt,
} from "../../lib/events/event-update-precondition";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { assertPersistedServiceSourcePolicy } from "../eventDomain/sourceApproval";
import { rebindCanonicalVenueProvenance } from "../eventDomain/moderationVenue";
import { writeEventAuditLog } from "../eventDomain/persistence";
import { buildEventOccurrenceIndexPatch } from "../sourceOccurrences";
import { sourceOccurrenceProvenanceRepository } from "../repositories/sourceOccurrenceProvenance";
import { resolveVenueClaimsForWrite } from "../venueResolver";
import { hasCompleteAutomaticUniqueSourceProof } from "./automaticUniqueSourceProof";
import { automaticUniqueSourceVenueClaims } from "./automaticUniqueVenueEvidence";
import { organisationOnlyVenue } from "../../lib/domain/venues/programme-space";
import { parseStructuredFactsJson } from "../../lib/domain/occurrences/facts";

type Exact = { id: Id<"events">; expectedUpdatedAt: number };
type Event = Doc<"events">;
type Reader = QueryCtx | MutationCtx;
type Data = Record<string, unknown>;
function obj(o: unknown): Data {
  return typeof o === "object" && o !== null && !Array.isArray(o) ? o as Data : {};
}
function has(text: string, part: string) {
  return !!fold(part) && (" " + fold(text) + " ").includes(" " + fold(part) + " ");
}
function oneDay(text: string, day: string) {
  const found = programmeDates(text, Number(day.slice(0, 4)));
  return found.size === 1 && found.has(day);
}

// A weekday after a cutoff is a constraint on a recurring schedule. Verify
// the entire remainder of that month and no other dates for this class.
function afterCutoff(event: Event, rows: Data[], text: string, venue: string) {
  if (fold(event.venue) !== "after" || !event.sourceCaption || !event.time || event.timeStatus !== "confirmed" ||
      event.artists.length || !event.sourcePostedAt || !event.dateEvidenceText || !event.timeEvidenceText ||
      !has(event.sourceCaption, event.title) || /@after\b|(?:at|in|u)\s+after\b/i.test(event.sourceCaption)) return false;
  const limit = /^([a-z]+) schedule; (sun|mon|tue|wed|thu|fri|sat); after ([a-z]+) (\d{1,2})$/i.exec(event.dateEvidenceText);
  if (!limit || limit[1].toLowerCase() !== limit[3].toLowerCase()) return false;
  const [year, month] = event.date.split("-").map(Number);
  const day = Number(limit[4]);
  const weekday = "sun mon tue wed thu fri sat".split(" ").indexOf(limit[2].toLowerCase());
  const from = new Date(Date.UTC(year, month - 1, day));
  const posted = Date.parse(event.sourcePostedAt);
  if (!Number.isFinite(posted) || from.getUTCMonth() !== month - 1 || from.getTime() - posted > 45 * 864e5 ||
      from.getTime() < posted - 864e5 || !oneDay(limit[4] + " " + limit[3], from.toISOString().slice(0, 10))) return false;
  const parts = text.split("; ");
  const back = parts[2];
  if (parts.length !== 3 || !back || !event.sourceCaption.includes(back) ||
      !fold(back).endsWith(" will be back after " + fold(limit[3]) + " " + day) ||
      !fold(event.title).startsWith(fold(back).split(" will be back ")[0] + " ") ||
      fold(parts[0]) !== fold(limit[1]) + " schedule" ||
      fold(parts[1]) !== [limit[2].toLowerCase(), fold(event.time), fold(event.title)].join(" ")) return false;
  const schedule: string[] = [];
  const cursor = new Date(from);
  for (cursor.setUTCDate(day + 1); cursor.getUTCMonth() === month - 1; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    if (cursor.getUTCDay() === weekday) schedule.push(cursor.toISOString().slice(0, 10));
  }
  const series = rows.filter(r => typeof r.title === "string" && fold(r.title) === fold(event.title));
  return schedule.length > 1 && schedule.length === series.length && schedule.includes(event.date) &&
    schedule.every(date => series.filter(r => r.date === date && r.venue === venue && r.time === event.time &&
      r.source_text === text && obj(r.date_evidence).resolved_date === date && obj(r.date_evidence).source === "poster" &&
      obj(r.time_evidence).exact_text === event.timeEvidenceText && obj(r.time_evidence).source === "poster").length === 1);
}

function clubPoster(event: Event, row: Data, raw: Data, venue: Doc<"venues">) {
  if (typeof row.source_text !== "string" || !event.venueLocation || !venue.location || !address(venue.location) ||
      address(venue.location) !== address(event.venueLocation) || !event.dateEvidenceText ||
      !oneDay(row.source_text, event.date) || !has(row.source_text, event.title) ||
      !has(row.source_text, event.venue + " comedy club") || !has(venue.name, "stand up " + event.venue) ||
      raw.venue !== venue.name || raw.date !== event.date || raw.title !== event.title || event.artists.length !== 1) return false;
  const credit = obj(obj(raw.field_confirmation).artists).evidence_snippets;
  const quote = Array.isArray(credit) && credit.length === 1 && credit[0]?.source === "poster" ? credit[0].text : null;
  if (typeof quote !== "string" || !row.source_text.includes(quote)) return false;
  const parts = fold(event.artists[0]).split(" ");
  // Genitive "najbolje od <ime>a <prezime>a". OCR sometimes substitutes
  // the Greek capital nu for N. Never apply a fuzzy surname match.
  const name = parts.map(word => word + "a").join(" ");
  return parts.length === 2 && parts.every(part => part.length >= 3) &&
    (has(quote, event.artists[0]) || fold(quote.replaceAll("Ν", "N")) === "najbolje od " + name);
}

// The venue has an active directory identity but its scraped source may
// still be unclassified. Both media and caption must name the alias and
// full address. Semicolons joining two quoted caption lines are harmless.
function pinnedAlias(event: Event, row: Data, venue: Doc<"venues">) {
  const pin = event.venue + ", " + venue.location;
  const caption = event.sourceCaption;
  if (event.venueId !== venue._id || venue.instagramHandle !== event.venueInstagramHandle ||
      !venue.aliases?.some(a => fold(a) === fold(event.venue)) || !caption || !has(caption, event.title) ||
      !oneDay(caption, event.date) || !event.dateEvidenceText || !oneDay(event.dateEvidenceText, event.date) ||
      !caption.includes("📍 " + pin) || caption.split("📍").length !== 2 ||
      !Array.isArray(row.poster_evidence) || !row.poster_evidence.some(p => typeof p?.text === "string" && has(p.text, pin)) ||
      !Array.isArray(row.text_evidence) || !row.text_evidence.length || !event.artists.every(a => has(caption, a))) return false;
  return row.text_evidence.every(item => item?.source === "caption" && typeof item.text === "string" &&
    has(caption, item.text));
}

function monthlyProgramme(event: Event, rows: Data[], raw: Data) {
  const shared = obj(obj(raw.shared_schedule_context).venue);
  const caption = event.sourceCaption ?? "";
  const claim = fold(event.venue);
  if (event.venueId || event.venueInstagramHandle || claim.length < 8 || rows.length < 2 || rows.length > 24 ||
      !/^mesecni program za [a-z]+(?: [a-z]+)? u /.test(fold(caption)) ||
      ![claim, claim + "u"].includes(fold(caption).split(" u ").at(-1) ?? "") ||
      shared.applies_to_all !== true || shared.value !== event.venue || shared.evidence !== caption ||
      shared.source !== "caption" || event.artists.length !== 1 || event.artists[0] !== event.title ||
      new Set(rows.map(row => row.date)).size !== rows.length) return false;
  return rows.every(row => {
    const evidence = obj(row.date_evidence);
    return typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.venue === event.venue &&
      evidence.source === "poster" && evidence.is_relative === false && evidence.resolved_date === row.date &&
      typeof evidence.exact_text === "string" && oneDay(evidence.exact_text, row.date) &&
      typeof row.source_text === "string" && row.source_text.startsWith(evidence.exact_text) &&
      oneDay(row.source_text, row.date) && (row.date !== event.date || has(row.source_text, event.title));
  });
}

export function boundScheduleRule(event: Event, venue: Doc<"venues">, role: string) {
  const fields = readEventEvidenceRecord(event.normalizedFieldsJson);
  const raw = readEventEvidenceRecord(event.rawExtractionJson);
  const caption = event.sourceCaption;
  if (!caption || retrospectiveOnly(caption) || programmeNotice(caption) ||
      /\b(?:otkaz\w*|cancel\w*|postpon\w*|odloz\w*|premesten\w*|nova lokacija|venue change|recap|aftermovie)\b/.test(fold(caption)) ||
      fields.extractionMode !== "poster" || fields.titleUsedFallback !== false ||
      fields.humanReviewedLegacySourcePolicyVersion || fields.humanReviewedStructuredSourcePolicyVersion ||
      fields.dateRangeExpanded || fields.sourceOccurrenceAmbiguousProvenance || fields.sourceOccurrencePlanUnverified ||
      fields.sourceGroundingSourceCaption !== caption || raw.source_caption !== caption || raw.source_url !== event.canonicalSourceUrl ||
      raw.is_event !== true || !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length ||
      fields.rawVenue !== event.venue || fields.normalizedVenue !== event.venue || !venue.location ||
      !Array.isArray(raw.schedule_entries) || raw.schedule_entries.length > 32 ||
      !event.dateEvidenceText || event.dateEvidenceIsRelative !== false || event.dateEvidenceResolvedDate !== event.date ||
      fields.timeEvidenceVerified !== true || fields.venueEvidenceVerified !== true || event.sourceConflictFields?.length ||
      getEffectiveEventEvidenceV2Conflicts(fields, event)?.length !== 0 ||
      !hasHumanReviewableStructuredSourceAttestation(event.normalizedFieldsJson, event)) return;
  const rows = raw.schedule_entries.map(obj);
  const matches = rows.filter(r => r.date === event.date && r.source_text === fields.rowSourceText);
  const row = matches[0];
  if (matches.length !== 1 || !row || typeof row.source_text !== "string" || typeof row.title !== "string" ||
      !row.source_text || row.venue !== (role === "unknown" ? event.venue : venue.name) ||
      fold(row.title) !== fold(event.title) || JSON.stringify(row.artists) !== JSON.stringify(event.artists) ||
      (row.time || "TBD") !== event.time || obj(row.date_evidence).exact_text !== event.dateEvidenceText ||
      obj(row.date_evidence).resolved_date !== event.date || obj(row.date_evidence).is_relative !== false ||
      obj(row.date_evidence).source !== "poster") return;
  if (role === "promoter" && fields.sourceAccountRole === "promoter" && venue.name === event.venue &&
      fields.dateEvidenceVerified === true && fields.identityEvidenceVerified === true && monthlyProgramme(event, rows, raw))
    return "promoter_monthly_programme";
  if (fields.sourceAccountRole !== "venue" || venue.instagramHandle !== fields.sourceGroundingInstagramHandle ||
      venue.name !== fields.sourceAccountName || venue.name === event.venue) return;
  if (role === "unknown" && fields.dateEvidenceVerified === true && fields.identityEvidenceVerified === true &&
      rows.length === 1 && pinnedAlias(event, row, venue)) return "alias_at_confirmed_address";
  if (role !== "venue" || !event.venueId || event.venueId === venue._id) return;
  if (fields.identityEvidenceVerified === true && afterCutoff(event, rows, row.source_text, venue.name))
    return "class_after_date";
  if (rows.length === 1 && fields.dateEvidenceVerified === true && clubPoster(event, row, raw, venue))
    return "owner_comedy_club";
}

async function prepare(ctx: Reader, args: Exact) {
  const event = await ctx.db.get(args.id);
  if (!event || event.status !== "pending" || event.updatedAt !== args.expectedUpdatedAt ||
      !Number.isSafeInteger(args.expectedUpdatedAt) || event.date < getBelgradeDayKey() ||
      event.reviewedAt !== undefined || event.reviewedBy !== undefined || event.moderationNote || event.reviewedDuplicateOf ||
      event.humanReviewedLegacySourcePolicyVersion || event.humanReviewedStructuredSourcePolicyVersion) return;
  const fields = readEventEvidenceRecord(event.normalizedFieldsJson);
  const handle = fields.sourceGroundingInstagramHandle;
  if (typeof handle !== "string" || !handle || !event.venue || fields.scheduleVenueRepair ||
      event.sourceConflictFields?.length || fields.extractionMode !== "poster" ||
      fields.venueEvidenceVerified !== true || fields.timeEvidenceVerified !== true) return;
  const claim = fields.sourceAccountRole === "promoter" ? event.venue : fields.sourceAccountName;
  if (typeof claim !== "string" || !claim || (event.venueId && claim === event.venue) ||
      organisationOnlyVenue(handle, claim, event.sourceCaption ?? "")) return;
  const names = automaticUniqueSourceVenueClaims(fields, readEventEvidenceRecord(event.rawExtractionJson));
  if (names.length !== 1) return;
  const accounts = await ctx.db.query("instagramSources").withIndex("by_handle", q => q.eq("handle", handle)).take(2);
  const account = accounts[0];
  if (accounts.length !== 1 || !account?.active) return;
  // Look up the account, canonical name and quoted row as one batch. Each
  // must independently resolve to the same active physical venue.
  const key = account.role === "promoter" ? event.venue : "@" + handle;
  const resolutions = await resolveVenueClaimsForWrite(ctx, [key, claim, ...names]);
  const resolved = resolutions.get(key);
  if (resolved?.resolution.status !== "resolved" || !resolved.venueFields.venueId || resolved.canonicalVenueName !== claim ||
      account.role === "venue" && resolved.venueFields.venueId !== account.venueId ||
      account.role !== "venue" && account.venueId) return;
  const id = resolved.venueFields.venueId;
  if ([claim, ...names].some(name => {
    const match = resolutions.get(name);
    return match?.resolution.status !== "resolved" || match.venueFields.venueId !== id;
  })) return;
  const venue = await ctx.db.get(resolved.venueFields.venueId);
  if (!venue || resolved.canonicalVenueName !== venue.name) return;
  const rule = boundScheduleRule(event, venue, account.role);
  if (!rule) return;
  const topology = await sourceOccurrenceProvenanceRepository.loadAndAssertEventOccurrenceTopology(ctx, event._id);
  const occurrence = topology.currentOccurrences[0], receipt = topology.receipts[0];
  if (topology.links.length !== 1 || topology.currentOccurrences.length !== 1 || topology.receipts.length !== 1 ||
      !occurrence || !receipt || topology.links[0]?.sourceOccurrenceId !== occurrence._id ||
      occurrence.sourceOccurrenceKey !== event.sourceOccurrenceKey || occurrence.sourceFingerprint !== receipt.sourceFingerprint ||
      receipt.deferredChildCount || !receipt.expectedOccurrences) return;
  const source = await ctx.db.get(occurrence.sourceDocumentId);
  if (!source || source.handle !== handle || source.caption !== event.sourceCaption || source.postedAt !== event.sourcePostedAt ||
      source.analysisResultJson !== event.rawExtractionJson || source.sourceRevision !== occurrence.sourceRevision ||
      source.analysisRevision !== occurrence.sourceRevision || source.processingStatus === "processing") return;
  const missing = receipt.expectedOccurrences.filter(row => !receipt.satisfiedKeys.includes(row.key));
  if (missing.length) {
    if (rule !== "promoter_monthly_programme" || missing.length > 3 ||
        source.processingOutcome !== "incomplete_occurrence_receipt" ||
        receipt.expectedOccurrences.length !== fields.splitEventTotal || missing.some(item => {
          const fact = parseStructuredFactsJson(item.factsJson);
          return item.date >= getBelgradeDayKey() || item.date >= event.date || item.venue !== venue.name ||
            !fact || fact.localDate !== item.date || fact.venueClaim !== item.venue || fact.titleClaim !== item.title ||
            !fact.sourceRowIdentity || !has(fact.sourceRowIdentity, item.title) || !oneDay(fact.sourceRowIdentity, item.date);
        })) return;
  } else if (source.processingStatus !== "completed") return;
  const normalized = { ...fields, normalizedVenue: venue.name, scheduleVenueRepair: { rule, version: 1, previousVenue: event.venue },
    ...(rule === "class_after_date" ? { dateEvidenceVerified: true } : {}),
    ...(rule === "owner_comedy_club" ? { identityEvidenceVerified: true } : {}) };
  const patch = { ...resolved.venueFields, venue: venue.name, normalizedFieldsJson: JSON.stringify(normalized) };
  const candidate = { ...event, ...patch };
  // Check the proposed, fully bound venue through normal independent-date
  // proof. Do not mark any missing date as satisfied or fill in a sibling.
  if (!hasHumanReviewableStructuredSourceAttestation(candidate.normalizedFieldsJson, candidate) ||
      !await hasCompleteAutomaticUniqueSourceProof(ctx, candidate)) return;
  await assertPersistedServiceSourcePolicy(ctx, candidate, { allowHumanReviewedStructured: true });
  return { event, candidate, patch, rule, source, occurrence };
}

async function checked(ctx: Reader, args: Exact) {
  try {
    const plan = await prepare(ctx, args);
    return plan ? { plan, reason: plan.rule } : { reason: "no_verified_schedule_venue" };
  } catch {
    return { reason: "schedule_venue_binding_failed" };
  }
}

export async function repairScheduleVenue(ctx: MutationCtx, args: Exact): Promise<{ repaired: boolean; reason: string }> {
  const { plan, reason } = await checked(ctx, args);
  if (!plan) return { repaired: false, reason };
  const { event, candidate, patch, source, occurrence, rule } = plan;
  const rebound = await rebindCanonicalVenueProvenance(ctx, event, candidate);
  if (!rebound.topologyMutated) throw new Error("Schedule venue repair did not bind its occurrence.");
  await ctx.db.patch(event._id, { ...patch, ...buildEventOccurrenceIndexPatch(candidate), updatedAt: nextEventUpdatedAt(event.updatedAt) });
  // Only the one pending association changed. Sibling identities and
  // publication decisions are preserved. Approval refreshes this card.
  if (!await hasCompleteAutomaticUniqueSourceProof(ctx, candidate)) throw new Error("Schedule repair lost its receipt proof.");
  await writeEventAuditLog(ctx, event._id, "schedule_venue_repaired", { actor: "service:autonomous-moderation",
    patch: { rule, expectedUpdatedAt: event.updatedAt, previousVenue: event.venue, previousVenueId: event.venueId,
      venueId: candidate.venueId, venue: candidate.venue, sourceDocumentId: source._id,
      sourceRevision: occurrence.sourceRevision, sourceOccurrenceKey: occurrence.sourceOccurrenceKey } });
  return { repaired: true, reason };
}
const args = { id: v.id("events"), expectedUpdatedAt: v.number() };
const returns = v.object({ repaired: v.boolean(), reason: v.string() });
export const preview = internalQuery({ args, returns, handler: async (ctx, exact) => {
  const result = await checked(ctx, exact);
  return { repaired: !!result.plan, reason: result.reason };
} });
export const apply = internalMutation({ args, returns, handler: repairScheduleVenue });
