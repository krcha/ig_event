import type { Doc } from "../_generated/dataModel";
import type { DatabaseReader } from "../_generated/server";
import type { OccurrenceCandidateIndexFields } from "../../lib/domain/occurrences/signature";
import { venuesShareReviewedOccurrenceLocation } from "../../lib/domain/venues/reviewed-occurrence-locations";

export const MAX_OCCURRENCE_CANDIDATES = 25;

export type OccurrenceCandidateResult = {
  candidates: Doc<"events">[];
  limit: number;
  truncated: boolean;
};

export type OccurrenceCandidateLookupFields = Pick<
  OccurrenceCandidateIndexFields,
  | "occurrenceDateKey"
  | "occurrenceSignatureHash"
  | "occurrenceSignatureVersion"
  | "occurrenceTitleFamily"
  | "occurrenceVenueIdentity"
>;

function normalizeLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return 12;
  return Math.max(1, Math.min(MAX_OCCURRENCE_CANDIDATES, Math.trunc(value as number)));
}

export async function loadOccurrenceCandidates(
  db: DatabaseReader,
  signature: OccurrenceCandidateLookupFields,
  requestedLimit?: number,
  scope?: { resolvedVenueId: string; artistFingerprint: string },
): Promise<OccurrenceCandidateResult> {
  const limit = normalizeLimit(requestedLimit);
  // Generic holiday bills can fill the global title index across the whole
  // city. Read one bounded window, retaining any unresolved/related places
  // and matching bills. An incomplete window still blocks the write.
  const seasonal = scope && signature.occurrenceVenueIdentity === "id:" + scope.resolvedVenueId &&
    /^(?:nye|newyear|repriza|docek|novagodina|novegodine|novogodisnj|matine)/.test(signature.occurrenceTitleFamily);
  const titleLimit = seasonal ? 64 : limit;
  const byId = new Map<string, Doc<"events">>();
  const [exact, venueCandidates, byTitle] = await Promise.all([
    db
      .query("events")
      .withIndex("by_occurrenceSignatureHash", (q) =>
        q
          .eq("occurrenceSignatureVersion", signature.occurrenceSignatureVersion)
          .eq("occurrenceSignatureHash", signature.occurrenceSignatureHash),
      )
      .take(limit + 1),
    signature.occurrenceVenueIdentity !== "unknown-venue"
      ? db
          .query("events")
          .withIndex("by_occurrenceDateVenue", (q) =>
            q
              .eq("occurrenceSignatureVersion", signature.occurrenceSignatureVersion)
              .eq("occurrenceDateKey", signature.occurrenceDateKey)
              .eq("occurrenceVenueIdentity", signature.occurrenceVenueIdentity),
          )
          .take(limit + 1)
      : Promise.resolve([] as Doc<"events">[]),
    signature.occurrenceTitleFamily !== "unknown-title"
      ? db
          .query("events")
          .withIndex("by_occurrenceDateTitle", (q) =>
            q
              .eq("occurrenceSignatureVersion", signature.occurrenceSignatureVersion)
              .eq("occurrenceDateKey", signature.occurrenceDateKey)
              .eq("occurrenceTitleFamily", signature.occurrenceTitleFamily),
          )
          .take(titleLimit + 1)
      : Promise.resolve([] as Doc<"events">[]),
  ]);
  const titleCandidates = seasonal && byTitle.length > limit && byTitle.length <= titleLimit
    ? byTitle.filter(row => !row.venueId || row.venueId === scope.resolvedVenueId ||
        row.occurrenceVenueIdentity !== "id:" + row.venueId ||
        venuesShareReviewedOccurrenceLocation(scope.resolvedVenueId, row.venueId) ||
        (scope.artistFingerprint !== "unknown-artists" && row.occurrenceArtistFingerprint === scope.artistFingerprint))
    : byTitle;
  for (const row of [...exact, ...venueCandidates, ...titleCandidates]) {
    byId.set(String(row._id), row);
  }
  const truncated =
    exact.length > limit ||
    venueCandidates.length > limit ||
    titleCandidates.length > limit ||
    byId.size > limit;

  return {
    candidates: [...byId.values()].slice(0, limit),
    limit,
    truncated,
  };
}
