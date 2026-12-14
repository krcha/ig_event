import type { Doc } from "./_generated/dataModel";
import { projectPublicEventVenueDisplay, sanitizeVenueLinkedPublicEventFields } from "../lib/events/public-event-venue-fields";
import { normalizeVenueComparableText } from "../lib/domain/venues/normalization";
import { venueRequiresPhysicalDetails } from "../lib/taxonomy/venue-types";

export function performerSearchOccurrence(event: Doc<"events">): string {
  return JSON.stringify([event._id, event.date, event.venue, event.venueId ?? null,
    event.instagramPostId ?? null, event.canonicalSourceUrl ?? event.instagramPostUrl ?? null, event.artists]);
}

export function publicPerformerSearchFields(event: Doc<"events">): { performerSearchNames?: string[] } {
  const credits = event.directorySearchCredits;
  return credits?.names.length && credits.revision === event.updatedAt &&
    event.status === "approved" && event.publicationState === "publishable" &&
    credits.occurrence === performerSearchOccurrence(event) ? { performerSearchNames: credits.names } : {};
}

export function projectPublicEvent(
  event: Doc<"events">,
  hasPublicLinkedVenue: boolean,
  linkedVenue?: Doc<"venues">,
) {
  const isLinkedPromoter = linkedVenue !== undefined &&
    !venueRequiresPhysicalDetails(linkedVenue.category);
  const publicEvent = sanitizeVenueLinkedPublicEventFields(
    event,
    hasPublicLinkedVenue && !isLinkedPromoter,
  );
  const display = publicEvent.venueId && publicEvent.venueId === linkedVenue?._id
    ? projectPublicEventVenueDisplay({ venue: publicEvent.venue, venueId: publicEvent.venueId }, linkedVenue)
    : publicEvent;
  const venueClaim = normalizeVenueComparableText(event.venue);
  const claimsLinkedPromoter = linkedVenue && isLinkedPromoter &&
    Boolean(venueClaim) &&
    [linkedVenue.name, linkedVenue.instagramHandle, ...(linkedVenue.aliases ?? [])]
      .some((claim) => normalizeVenueComparableText(claim) === venueClaim);

  return {
    _id: publicEvent._id,
    artists: publicEvent.artists,
    createdAt: publicEvent.createdAt,
    date: publicEvent.date,
    dateEvidenceIsRelative: publicEvent.dateEvidenceIsRelative,
    dateEvidenceResolvedDate: publicEvent.dateEvidenceResolvedDate,
    dateEvidenceSource: publicEvent.dateEvidenceSource,
    dateEvidenceText: publicEvent.dateEvidenceText,
    description: publicEvent.description,
    reviewedSourceUpdate: publicEvent.reviewedSourceUpdate,
    eventType: publicEvent.eventType,
    imageStorageId: publicEvent.imageStorageId,
    imageUrl: publicEvent.imageUrl,
    instagramPostId: publicEvent.instagramPostId,
    instagramPostUrl: publicEvent.instagramPostUrl,
    sourceCaption: publicEvent.sourceCaption,
    sourcePostedAt: publicEvent.sourcePostedAt,
    status: publicEvent.status,
    ticketPrice: publicEvent.ticketPrice && event.programmePriceFloorAt === event.updatedAt && event.programmePriceFloorAt !== undefined
      ? "od " + publicEvent.ticketPrice : publicEvent.ticketPrice,
    time: publicEvent.time,
    timeConfidence: publicEvent.timeConfidence,
    timeEvidenceText: publicEvent.timeEvidenceText,
    timeEvidenceKind: publicEvent.timeEvidenceKind,
    timeSource: publicEvent.timeSource,
    timeStatus: publicEvent.timeStatus,
    title: publicEvent.title,
    updatedAt: publicEvent.updatedAt,
    venue: claimsLinkedPromoter ? "Venue to be announced" : publicEvent.venue,
    venueCategory: publicEvent.venueCategory,
    venueId: publicEvent.venueId,
    venueInstagramHandle: publicEvent.venueInstagramHandle,
    venueLatitude: display.venueLatitude,
    venueLocation: display.venueLocation,
    venueLongitude: display.venueLongitude,
  };
}
