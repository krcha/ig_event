export const TERRA_MODEL = "gpt-6.1-terra";
export const TERRA_TIMEOUT_MS = 90_000;

export function isSupportedExtractionModel(
  model: string | null | undefined,
): boolean {
  if (typeof model !== "string") return false;
  const match = /^(?:gpt-5-mini|gpt-6-luna|gpt-6\.1-terra)(?:-(\d{4}-\d{2}-\d{2}))?$/u.exec(model);
  if (!match || match[0] !== model) return false;
  if (!match[1]) return true;

  const snapshotDate = new Date(`${match[1]}T00:00:00.000Z`);
  return Number.isFinite(snapshotDate.getTime()) &&
    snapshotDate.toISOString().slice(0, 10) === match[1];
}

export function isTerraModel(model?: string): boolean {
  return Boolean(model?.startsWith(TERRA_MODEL)) && isSupportedExtractionModel(model);
}

type VenueEvidence = {
  venue?: string;
  source_conflicts?: { field: string }[];
};

type Extraction = VenueEvidence & {
  is_event?: boolean;
  schedule_entries?: VenueEvidence[];
  _openaiUsage?: { model?: string };
};

const venueConflict = (item: VenueEvidence) =>
  item.source_conflicts?.some(({ field }) => field === "venue" || field === "location");

function hasVenue(item: Extraction): boolean {
  return Boolean(item.venue?.trim() || item.schedule_entries?.some(row => row.venue?.trim()));
}

export function terraReviewReason(luna: Extraction) {
  const model = luna._openaiUsage?.model;
  if (luna.is_event !== true || !model?.startsWith("gpt-6-luna") ||
      !isSupportedExtractionModel(model)) return null;
  const rows = luna.schedule_entries ?? [];
  if (rows.length >= 2) return "multiple_events";
  if (venueConflict(luna) || rows.some(venueConflict)) return "venue_conflict";
  return hasVenue(luna) ? null : "missing_venue";
}

// Keep the durable first pass if the second drops events or loses the only venue.
export function usableTerraReview(luna: Extraction, terra: Extraction): boolean {
  return isTerraModel(terra._openaiUsage?.model) && terra.is_event === true &&
    (terra.schedule_entries?.length ?? 0) >= (luna.schedule_entries?.length ?? 0) &&
    (hasVenue(terra) || !hasVenue(luna));
}
