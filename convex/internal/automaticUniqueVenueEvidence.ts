import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { resolveVenueClaimsForWrite } from "../venueResolver";
import { organisationOnlyVenue, programmeHeadingOnly } from "../../lib/domain/venues/programme-space";
import { toSearchableText as fold } from "../../lib/domain/venues/normalization";
import { readEventEvidenceRecord } from "../../lib/events/confirmed-event-schema-facts";
import { programmeDates, programmeNotice, retrospectiveOnly } from "../../lib/events/programme-notice";

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function text(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFKC").trim() : "";
}

// Some historical rows matched the word "program" in a repertoire heading.
// Require a second, affirmative location statement and an identical venue
// in the single extracted schedule row. The writer also verifies the account.
export function programmeHeadingCorrection(event: Doc<"events">, fields: Record<string, unknown>) {
  const caption = event.sourceCaption ?? "";
  if (event.status !== "pending" || !event.venueId || event.venueInstagramHandle !== "program.belgrade" ||
      !programmeHeadingOnly(event.venue, caption) || fields.venueEvidenceVerified !== false ||
      fields.sourceAccountRole !== "venue" || fields.sourceGroundingSourceCaption !== caption ||
      fields.sourceGroundingTitleVerified !== true || fields.titleUsedFallback !== false ||
      fields.dateEvidenceVerified !== true || fields.splitEventTotal !== 1 || event.dateEvidenceIsRelative !== false ||
      event.sourceConflictFields?.length || retrospectiveOnly(caption) || programmeNotice(caption)) return;
  const raw = readEventEvidenceRecord(event.rawExtractionJson);
  const row = Array.isArray(raw.schedule_entries) && raw.schedule_entries.length === 1 ? object(raw.schedule_entries[0]) : null;
  const name = text(raw.venue);
  if (raw.is_event !== true || raw.source_caption !== caption || raw.source_url !== event.canonicalSourceUrl ||
      !row || !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length ||
      !name || name !== fields.rawVenue || row.venue !== name || raw.date !== event.date || row.date !== event.date ||
      row.source_text !== fields.rowSourceText || fold(text(row.title)) !== fold(event.title) ||
      !event.dateEvidenceText || !caption.includes(event.dateEvidenceText)) return;
  const dates = programmeDates(event.dateEvidenceText, Number(event.date.slice(0, 4)));
  const place = fold(name);
  const inflected = place.replace(/ski muzej\b/, "skom muzeju");
  const surrounding = " " + fold(caption) + " ";
  if (dates.size !== 1 || !dates.has(event.date) || place.length < 10 ||
      ![place, inflected].some(v => surrounding.includes(" u " + v + " ")) ||
      !surrounding.includes(" " + fold(event.title) + " ")) return;
  return name;
}

export function automaticUniqueSourceVenueClaims(
  fields: Record<string, unknown>, raw: Record<string, unknown>,
): string[] {
  if (raw.extraction_contract_version !== "event_evidence_v2" || raw.is_event !== true) return [];
  const entries = Array.isArray(raw.schedule_entries) ? raw.schedule_entries : [];
  if (entries.length > 64) throw new Error("Automatic venue evidence exceeds the bounded source plan.");
  const rowText = text(fields.rowSourceText) || text(fields.splitSourceLine);
  const selectedRows = entries.map(object).filter((row) => row && rowText && text(row.source_text) === rowText);
  const rowClaims = selectedRows.map((row) => text(row?.venue)).filter(Boolean);
  if (rowClaims.length) return [...new Set(rowClaims)];
  const sharedVenue = object(object(raw.shared_schedule_context)?.venue);
  const claims = [
    text(raw.venue),
    ...(sharedVenue?.applies_to_all === true ? [text(sharedVenue.value)] : []),
  ].filter(Boolean);
  const normalizedRaw = text(fields.rawVenue);
  if (normalizedRaw && [text(raw.venue), ...rowClaims, text(sharedVenue?.value)].includes(normalizedRaw)) {
    claims.push(normalizedRaw);
  }
  return [...new Set(claims)];
}

export async function automaticUniqueVenueEvidenceMatchesCandidate(
  ctx: QueryCtx | MutationCtx, event: Doc<"events">, fields: Record<string, unknown>,
): Promise<boolean> {
  let raw: Record<string, unknown> | null;
  try { raw = object(JSON.parse(event.rawExtractionJson ?? "null")); }
  catch { return false; }
  if (!raw || organisationOnlyVenue(text(fields.sourceGroundingInstagramHandle), event.venue, event.sourceCaption ?? "")) return false;
  const claims = automaticUniqueSourceVenueClaims(fields, raw);
  if (claims.length === 0) return true;
  const resolutions = await resolveVenueClaimsForWrite(ctx, claims);
  return claims.every((claim) => {
    const resolved = resolutions.get(claim);
    if (resolved?.excludedVenueClaim === true) return false;
    return resolved?.resolution.status !== "resolved" || resolved.venueFields.venueId === event.venueId;
  });
}
