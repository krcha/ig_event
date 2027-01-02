import type { ExtractedEventData } from "@/lib/ai/extract-event-data";
import type { IngestionVenueResolver } from "@/lib/domain/venues/index";
import { tourRows, type TourRow } from "@/lib/events/tour-rows";
import { addressCity } from "@/lib/events/venue-city";
import type { EventVariant } from "./contracts";
import { normalizeHandle, normalizeVenueComparableText, toSearchableText } from "../venue-normalization";
import type { InstagramScrapedPost } from "@/lib/scraper/instagram-scraper";

export type TourVariant = EventVariant & {
  tourStop?: TourRow;
  tourLocation?: string;
};

type Context = {
  canonicalVenueLocationsByHandle?: Readonly<Record<string, string>>;
  sourceRolesByHandle?: Readonly<Record<string, string>>;
};

function tourVenue(stop: TourRow, rawVenue: string, resolver: IngestionVenueResolver, options: Context) {
  const { venueHandle, venueName, cityKey } = stop;
  const candidates = resolver.snapshot.providerHandleCandidates.get("instagram:" + venueHandle) ?? [];
  if (candidates.length > 1 || options.sourceRolesByHandle?.[venueHandle] === "promoter") return;
  const record = candidates[0];
  const location = record?.location || options.canonicalVenueLocationsByHandle?.[venueHandle];
  if (record && addressCity(location) !== cityKey) return;

  // An unattached bilingual stop has two independent literal venue labels.
  // Never map an out-of-town namesake to a local place via a name lookup.
  const names = record ? [record.name, ...(record.aliases ?? [])] : [venueName ?? ""];
  if (!names[0]) return;
  for (const name of [rawVenue, venueName, names[0]]) {
    if (!name || name.toLowerCase() === "@" + venueHandle) continue;
    const key = normalizeVenueComparableText(name);
    const byName = resolver.snapshot.identityCandidates.get("name:" + key) ?? [];
    if (!key || !names.some(alias => normalizeVenueComparableText(alias) === key) ||
        byName.some(item => item.id !== record?.id)) return;
  }
  return { name: names[0], location };
}

// The caption parser corroborates actual extracted occurrences only. Never
// multiply artists by dates or replace an unrelated row from the same post.
export function bindTourVariants(
  variants: EventVariant[], post: InstagramScrapedPost, extracted: ExtractedEventData,
  resolver: IngestionVenueResolver, options: Context,
): TourVariant[] {
  const caption = post.caption;
  if (!caption || extracted._carouselContractVersion || !extracted.is_event ||
      extracted.source_caption && extracted.source_caption !== caption ||
      extracted.source_url && extracted.source_url !== post.instagramPostUrl ||
      extracted.extraction_contract_version !== "event_evidence_v2" ||
      extracted._extractionPolicyVersion !== "event_quality_v1" ||
      extracted.non_event_reason || extracted.source_conflicts.length ||
      !extracted.schedule_entries.length || extracted.schedule_entries.length > 64) return variants;
  const stops = tourRows(caption);
  if (!stops.length) return variants;
  const bound = variants.map<TourVariant>(variant => {
    const { splitSourceLine, dateEvidence, dateNormalization } = variant;
    if (!splitSourceLine || variant.cityBranch || variant.lineupScheduleCoalesced ||
        dateEvidence.source !== "caption" || dateEvidence.is_relative ||
        dateEvidence.resolved_date !== dateNormalization.isoDate) return variant;
    const matches = stops.filter(stop => stop.date === dateNormalization.isoDate &&
      (splitSourceLine.includes(stop.evidence) || (stop.venueEvidence && splitSourceLine.includes(stop.venueEvidence))));
    if (matches.length !== 1) return variant;
    const [stop] = matches;
    const entries = extracted.schedule_entries.filter(entry => entry.source_text === splitSourceLine);
    const row = entries[0];
    const matchesAct = (value: string) => value.startsWith("@")
      ? normalizeHandle(value) === stop.artistHandle
      : toSearchableText(value) === toSearchableText(stop.artist);
    const place = row && tourVenue(stop, row.venue, resolver, options);
    if (!row || entries.some(entry => JSON.stringify(entry) !== JSON.stringify(row)) ||
        !caption.includes(splitSourceLine) || !place ||
        !dateEvidence.exact_text || !splitSourceLine.includes(dateEvidence.exact_text) ||
        !(stop.evidence.includes(dateEvidence.exact_text) || stop.venueEvidence?.includes(dateEvidence.exact_text)) ||
        row.title && !matchesAct(row.title) || !row.artists.every(matchesAct) ||
        !(row.title || row.artists.length) || variant.occurrencePlanUnverified ||
        variant.dateNormalization.suspiciousYear || variant.consistencyIssues.length ||
        stop.venueHandle === normalizeHandle(post.username) &&
          options.sourceRolesByHandle?.[stop.venueHandle] !== "venue") {
      // An unresolved place on a tour cannot inherit the account's home venue.
      return { ...variant, venue: "", venueEvidenceValue: "", venueFromSourceAccountFallback: false,
        canonicalVenueEvidenceHandle: null, canonicalVenueEvidenceSource: null, occurrencePlanUnverified: true };
    }
    return {
      ...variant, tourStop: stop, tourLocation: place.location,
      title: stop.artist, titleSource: "caption_schedule", titleUsedFallback: false,
      titleDerivedFromContext: false, titleContextCandidate: null,
      artists: [stop.artist, "@" + stop.artistHandle], artistsWereSanitized: false,
      splitSource: "caption_schedule" as const,
      venue: place.name, venueEvidenceValue: row.venue || "@" + stop.venueHandle,
      canonicalVenueEvidenceSource: "evidence_handle" as const,
      canonicalVenueEvidenceHandle: stop.venueHandle, venueFromSourceAccountFallback: false,
    };
  });
  // A bilingual schedule can be extracted twice, once as @venue and once
  // by name. Only collapse identical performances with no differing details.
  const seen = new Set<string>();
  return bound.filter(variant => {
    const stop = variant.tourStop;
    if (!stop) return true;
    const claim = extracted.schedule_entries.find(entry => entry.source_text === variant.splitSourceLine);
    const key = JSON.stringify([stop.date, stop.venueHandle, stop.artistHandle, variant.time, claim?.description,
      claim?.price, claim?.currency, claim?.category, claim?.source_conflicts]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
