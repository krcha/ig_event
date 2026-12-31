export type MyProfile = {
  handle: string;
  listed: boolean;
  shareEvents: boolean;
  shareVenues: boolean;
  followers: number;
  following: number;
};

export type PeopleView = "search" | "followers" | "following";
export type Contact = {
  id: string;
  handle: string;
  following: boolean;
  followsMe: boolean;
  listed: boolean;
};
export type PeoplePage = { people: Contact[]; cursor: string | null };
export type ProfileVenue = { _id: string; name: string; location?: string | null };
export type ProfileEvent = {
  _id: string; title: string; date: string; venue: string; eventType: string;
  venueId?: string; time?: string; timeStatus?: string; displayTimeLabel?: string;
  venueLatitude?: number | null; venueLongitude?: number | null;
};
export type PublishedLibrary = {
  events: ProfileEvent[] | null;
  venues: ProfileVenue[] | null;
};

export function cleanHandle(input: string) {
  return input.trim().replace(/^@/, "").toLowerCase();
}

export function validHandle(input: string) {
  return /^[a-z0-9_]{3,24}$/.test(input);
}
