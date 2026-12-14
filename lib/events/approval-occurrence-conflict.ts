import {
  classifyOccurrenceRelationshipInvariant,
  getNormalizedOccurrenceRelationshipKey,
  type OccurrenceRelationshipCandidate,
  type OccurrenceRelationshipInvariant,
} from "../domain/reconciliation/occurrence-relation";

export type ApprovalOccurrenceCandidate = OccurrenceRelationshipCandidate & {
  artists?: string[] | null;
};

export type ApprovalOccurrenceRelation = OccurrenceRelationshipInvariant;

function readLegacyInstagramSourceAccount(
  normalizedFieldsJson: string | null | undefined,
): string | null {
  if (!normalizedFieldsJson) return null;
  try {
    const parsed = JSON.parse(normalizedFieldsJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const value = (parsed as Record<string, unknown>)
      .sourceGroundingInstagramHandle;
    if (typeof value !== "string") return null;
    const normalized = value
      .normalize("NFKC")
      .trim()
      .replace(/^@+/u, "")
      .toLowerCase();
    return /^[a-z0-9._]{1,30}$/u.test(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

function adaptLegacyApprovalOccurrence(
  candidate: ApprovalOccurrenceCandidate,
): ApprovalOccurrenceCandidate {
  if (candidate.sourceAccountHandle) return candidate;
  const sourceAccountHandle = readLegacyInstagramSourceAccount(
    candidate.normalizedFieldsJson,
  );
  return sourceAccountHandle ? { ...candidate, sourceAccountHandle } : candidate;
}

export function getNormalizedApprovalOccurrenceKey(
  candidate: ApprovalOccurrenceCandidate,
): string | null {
  return getNormalizedOccurrenceRelationshipKey(candidate);
}

export function classifyApprovalOccurrenceRelation(options: {
  candidate: ApprovalOccurrenceCandidate;
  existing: ApprovalOccurrenceCandidate;
  sameVenue: boolean;
  sameSource: boolean;
  unknownVenue?: boolean;
}): ApprovalOccurrenceRelation {
  return classifyOccurrenceRelationshipInvariant({
    ...options,
    candidate: adaptLegacyApprovalOccurrence(options.candidate),
    existing: adaptLegacyApprovalOccurrence(options.existing),
  });
}
