import { eventOutingDate } from "../venues/venue-open-now";
import { programmeKeys } from "../taste/profiles";
import { getEventDiscoveryTaxonomy } from "../taxonomy/event-discovery";
import { resolveEventTimePresentation } from "../events/event-time-presentation";
import type { PublicEvent } from "../events/public-events";
import { getEventPrimaryCategory, getEventTags, type EventPrimaryCategory } from "../taxonomy/event-categories";

export type MobileDiscoverEvent = {
  _id: string;
  keys?: string[];
  popularity?: number;
  date: string;
  outingDate?: string;
  title: string;
  venue: string;
  venueId?: string;
  venueLatitude?: number;
  venueLongitude?: number;
  ticketPrice?: string;
  primaryCategory: EventPrimaryCategory;
  tags: string[];
  timeLabel: string;
  imageVersion?: string | number;
};

export function projectMobileDiscoverEvent(event: PublicEvent, options?: { inferEnd?: boolean }): MobileDiscoverEvent {
  const outingDate = eventOutingDate(event);
  const tags = getEventTags(event).filter(tag=>tag.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase().trim() !== "besplatan ulaz").slice(0,2);
  return {
    _id:event._id,
    keys:programmeKeys(event,getEventDiscoveryTaxonomy(event)),
    ...(event.venueInstagramFollowerCount ? {popularity: Math.floor(Math.log2(event.venueInstagramFollowerCount+1))} : {}),
    date:event.date,
    ...(outingDate !== event.date ? { outingDate } : {}),
    title:event.title,
    venue:event.venue,
    ...(event.venueId ? {venueId:event.venueId} : {}),
    ...(event.venueLatitude !== undefined ? {venueLatitude:event.venueLatitude} : {}),
    ...(event.venueLongitude !== undefined ? {venueLongitude:event.venueLongitude} : {}),
    ...(event.ticketPrice ? {ticketPrice:event.ticketPrice} : {}),
    primaryCategory:getEventPrimaryCategory(event),
    tags,
    timeLabel:resolveEventTimePresentation(event, options).label,
    ...(event.imageStorageId || event.updatedAt ? {imageVersion:event.imageStorageId || event.updatedAt} : {}),
  };
}
