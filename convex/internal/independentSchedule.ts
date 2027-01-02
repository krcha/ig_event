import type { Doc } from "../_generated/dataModel";
import { parseStructuredFactsJson } from "../../lib/domain/occurrences/facts";

type Occurrence = Doc<"sourceOccurrences">;

function validDay(day: unknown): day is string {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) return false;
  const parsed = new Date(day + "T12:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

// A programme may include dates beyond the ingestion window. Keep their
// receipts pending, but allow a uniquely dated, verified row to stand alone.
export function independentScheduleDates(
  event: Doc<"events">,
  sourceFingerprint: string,
  factsJson: string | undefined,
  deferredCount: number,
): Set<string> | null {
  if (!event.venueId || !event.sourceOccurrenceKey || event.sourceConflictFields?.length ||
      !event.rawExtractionJson || !event.normalizedFieldsJson || !validDay(event.date) ||
      event.dateEvidenceResolvedDate !== event.date || event.dateEvidenceIsRelative !== false ||
      !event.dateEvidenceText?.trim()) return null;
  const facts = parseStructuredFactsJson(factsJson);
  if (!facts?.sourceRowIdentity ||
      facts.localDate !== event.date || facts.titleClaim !== event.title) return null;
  try {
    const fields = JSON.parse(event.normalizedFieldsJson);
    const raw = JSON.parse(event.rawExtractionJson);
    const entries = raw?.schedule_entries;
    if (!sourceFingerprint || fields?.sourceOccurrenceKey !== event.sourceOccurrenceKey ||
        fields.sourceOccurrenceSourceFingerprint !== sourceFingerprint ||
        fields.sourceOccurrenceAmbiguousProvenance === true ||
        (fields.sourceOccurrenceDeferredChildCount ?? 0) !== deferredCount ||
        raw?.extraction_contract_version !== "event_evidence_v2" || raw.is_event !== true ||
        !Array.isArray(entries) || entries.length <= deferredCount || entries.length > 64) return null;
    let matched = false;
    const dates = new Set<string>();
    for (const row of entries) {
      const evidence = row?.date_evidence;
      if (!validDay(evidence?.resolved_date) || evidence.is_relative !== false) return null;
      if (evidence.resolved_date === event.date) {
        if (matched || row.source_text !== facts.sourceRowIdentity || row.title !== event.title ||
            evidence.exact_text !== event.dateEvidenceText || evidence.source !== event.dateEvidenceSource ||
            !["poster", "caption", "alt_text"].includes(evidence.source)) return null;
        matched = true;
      } else {
        dates.add(evidence.resolved_date);
      }
    }
    return matched && dates.size >= deferredCount ? dates : null;
  } catch {
    return null;
  }
}

export function hasIndependentScheduleOccurrence(
  event: Doc<"events">,
  attached: Occurrence[],
  outstanding: Occurrence[],
): boolean {
  if (!outstanding.length || attached.some(row => row.state !== "satisfied" ||
      row.venueResolutionStatus !== "resolved" || row.venueId !== event.venueId ||
      row.occurrenceDateKey !== event.date || row.canonicalEventId !== event._id)) return false;
  const primary = attached.filter(row => row.sourceOccurrenceKey === event.sourceOccurrenceKey &&
    row.canonicalSourceUrl === (event.canonicalSourceUrl ?? event.instagramPostUrl));
  if (primary.length !== 1) return false;
  const own = primary[0]!;
  const deferred = outstanding.filter(row => row.state === "deferred");
  const otherDates = independentScheduleDates(event, own.sourceFingerprint, own.factsJson, deferred.length);
  if (!otherDates) return false;
  return outstanding.every(row => {
    const linked = attached.find(item => item.sourceIdentity === row.sourceIdentity);
    if (!linked || row.canonicalEventId || !row.sourceOccurrenceKey ||
        row.sourceOccurrenceKey === linked.sourceOccurrenceKey ||
        row.sourceRevision !== linked.sourceRevision || row.sourceDocumentId !== linked.sourceDocumentId ||
        row.sourceFingerprint !== linked.sourceFingerprint) return false;
    if (row.state === "deferred") {
      return linked === own && row.occurrenceDateKey === "unknown-date" &&
        row.sourceOccurrenceKey.startsWith("instagram-source-child-v1:");
    }
    return row.state === "expected" && validDay(row.occurrenceDateKey) &&
      row.occurrenceDateKey !== event.date &&
      parseStructuredFactsJson(row.factsJson)?.localDate === row.occurrenceDateKey &&
      (linked !== own || otherDates.has(row.occurrenceDateKey));
  });
}
