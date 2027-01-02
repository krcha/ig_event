import { getEventTimeSortMinutes, normalizeEventTime } from "../../events/event-time";
import { toSearchableText } from "../venues/normalization";
import { venuesShareReviewedOccurrenceLocation } from "../venues/reviewed-occurrence-locations";

export type OccurrenceRelationshipCandidate = {
  artists?: readonly string[] | null;
  date?: string | null;
  normalizedFieldsJson?: string | null;
  sourceAccountHandle?: string | null;
  sourceOccurrenceKey?: string | null;
  time?: string | null;
  title: string;
  venueId?: string | null;
};

export type OccurrenceRelationshipInvariant =
  | "unrelated"
  | "proven_duplicate"
  | "proven_distinct"
  | "ambiguous";

type ComparableIdentity = {
  artists: Set<string>;
  title: string;
};

const GENERIC_TEASER_TITLES = new Set([
  "announcement",
  "coming soon",
  "najava",
  "new chapter",
  "save the date",
  "teaser",
  "uskoro",
]);

const GENERIC_SEQUENCE_PREFIXES = new Set([
  "chapter",
  "deo",
  "dio",
  "edition",
  "episode",
  "epizoda",
  "izdanje",
  "part",
  "poglavlje",
  "season",
  "sezona",
  "vol",
  "volume",
]);

const GENERIC_SEQUENCE_QUALIFIERS = new Set([
  "eight",
  "eighth",
  "five",
  "fifth",
  "four",
  "fourth",
  "nine",
  "ninth",
  "one",
  "second",
  "seven",
  "seventh",
  "six",
  "sixth",
  "ten",
  "tenth",
  "third",
  "three",
  "two",
]);

const NON_DISTINCTIVE_TITLE_TOKENS = new Set([
  "a",
  "an",
  "and",
  "beograd",
  "belgrade",
  "concert",
  "event",
  "grupa",
  "grupe",
  "i",
  "koncert",
  "live",
  "music",
  "na",
  "night",
  "party",
  "the",
  "u",
  "za",
]);

const GENERIC_SLOT_TOKENS = new Set([
  ...NON_DISTINCTIVE_TITLE_TOKENS,
  "exhibition", "film", "gallery", "galerija", "izlozba", "opening", "otvaranje",
  "predstava", "program", "projekcija", "radionica", "screening", "svirka", "zurka",
]);

const WEEKDAY_SCHEDULE_TOKENS = [
  "sun|sunday|ned|nedelja", "mon|monday|pon|ponedeljak", "tue|tues|tuesday|uto|utorak",
  "wed|wednesday|sre|sreda", "thu|thur|thurs|thursday|cet|cetvrtak",
  "fri|friday|pet|petak", "sat|saturday|sub|subota",
];

const GENERIC_BILLED_ARTIST_TOKENS = new Set([
  "artist",
  "artists",
  "band",
  "bend",
  "crew",
  "friends",
  "gost",
  "gosti",
  "guest",
  "guests",
  "house",
  "lineup",
  "resident",
  "residents",
  "support",
  "surprise",
  "tba",
  "tbd",
  "techno",
]);

function parseNormalizedFields(
  candidate: OccurrenceRelationshipCandidate,
): Record<string, unknown> | null {
  if (!candidate.normalizedFieldsJson) return null;
  try {
    const parsed = JSON.parse(candidate.normalizedFieldsJson) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function getNormalizedOccurrenceRelationshipKey(
  candidate: OccurrenceRelationshipCandidate,
): string | null {
  const direct = candidate.sourceOccurrenceKey?.trim();
  if (direct) return direct;
  const value = parseNormalizedFields(candidate)?.sourceOccurrenceKey;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function comparableIdentity(
  candidate: OccurrenceRelationshipCandidate,
): ComparableIdentity {
  return {
    artists: new Set(
      (candidate.artists ?? [])
        .map((artist) => toSearchableText(artist))
        .filter(Boolean),
    ),
    title: toSearchableText(candidate.title),
  };
}

function normalizeSourceAccountHandle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value
    .normalize("NFKC")
    .trim()
    .replace(/^@+/u, "")
    .toLowerCase();
  return /^[a-z0-9._]{1,30}$/u.test(normalized) ? normalized : null;
}

function getNormalizedSourceAccountHandle(
  candidate: OccurrenceRelationshipCandidate,
): string | null {
  return normalizeSourceAccountHandle(candidate.sourceAccountHandle);
}

function isGenericTeaserTitle(title: string): boolean {
  const normalized = toSearchableText(title);
  if (!normalized) return false;
  if (GENERIC_TEASER_TITLES.has(normalized)) return true;

  const tokens = normalized.split(/\s+/u);
  const [prefix, ...qualifiers] = tokens;
  if (
    !prefix ||
    !GENERIC_SEQUENCE_PREFIXES.has(prefix) ||
    qualifiers.length > 2
  ) {
    return false;
  }
  return qualifiers.every(
    (token) =>
      /^\d{1,3}$/u.test(token) ||
      /^[ivxlcdm]{1,8}$/u.test(token) ||
      GENERIC_SEQUENCE_QUALIFIERS.has(token),
  );
}

function isWeakGenericTeaser(
  candidate: OccurrenceRelationshipCandidate,
  identity: ComparableIdentity,
  minutes: number | null,
): boolean {
  return (
    minutes === null &&
    identity.artists.size === 0 &&
    isGenericTeaserTitle(candidate.title)
  );
}

function hasStrongerOccurrenceEvidence(
  identity: ComparableIdentity,
  minutes: number | null,
): boolean {
  return minutes !== null || identity.artists.size > 0;
}

function significantTitleTokens(title: string): string[] {
  return title
    .split(/\s+/u)
    .filter(
      (token) => token.length >= 3 && !NON_DISTINCTIVE_TITLE_TOKENS.has(token),
    );
}

function titlesNameSameOccurrence(left: string, right: string): boolean {
  if (!left || !right) return false;
  if (left === right) return true;
  const leftTokens = significantTitleTokens(left);
  const rightTokens = significantTitleTokens(right);
  const [shorter, longer] =
    leftTokens.length <= rightTokens.length
      ? [leftTokens, rightTokens]
      : [rightTokens, leftTokens];
  return (
    shorter.length > 0 &&
    shorter.join("").length >= 5 &&
    shorter.every((token) => longer.includes(token))
  );
}

function titlesProveDistinct(left: string, right: string): boolean {
  if (!left || !right) return false;
  const leftAllTokens = left.split(/\s+/u);
  const rightAllTokens = right.split(/\s+/u);
  if (
    leftAllTokens.some((token) => NON_DISTINCTIVE_TITLE_TOKENS.has(token)) ||
    rightAllTokens.some((token) => NON_DISTINCTIVE_TITLE_TOKENS.has(token))
  ) {
    return false;
  }
  const leftTokens = significantTitleTokens(left);
  const rightTokens = significantTitleTokens(right);
  return (
    leftTokens.length >= 2 &&
    rightTokens.length >= 2 &&
    leftTokens.every((token) => !rightTokens.includes(token)) &&
    rightTokens.every((token) => !leftTokens.includes(token))
  );
}

function translatedProgrammeTitle(title: string): string {
  const words = title
    .replace(/\b(?:docek nove godine|new year s eve|new years eve|novogodisnja noc)\b/gu, "nye")
    .replace(/\b(?:novogodisnji|novogodisnja|new year s|new year)\b/gu, "newyear")
    .replace(/\b(?:uz svece|pod svecama|by candlelight|candlelight)\b/gu, "candlelight")
    .replace(/\b(?:bozicni|bozicna|christmas)\b/gu, "christmas")
    .replace(/\b(?:svirka|koncert|concert)\b/gu, "concert")
    .replace(/\b(?:radionica|workshop)\b/gu, "workshop")
    .replace(/\b(?:projekcija|screening)\b/gu, "screening")
    .replace(/\b(?:izlozba|exhibition)\b/gu, "exhibition")
    .replace(/\b(?:otvaranje|opening)\b/gu, "opening")
    .split(" ");
  const descriptor = /^(?:nye|newyear|candlelight|christmas|concert|workshop|screening|exhibition|opening)$/u;
  const descriptors = words.filter((word) => descriptor.test(word));
  const name = words.filter((word) => !descriptor.test(word));
  return JSON.stringify([name, descriptors.sort()]);
}

function sourceBoundLineup(
  candidate: OccurrenceRelationshipCandidate,
): readonly string[] | null {
  const artists = candidate.artists;
  if (!artists || artists.length < 3 || artists.length > 12) return null;

  const identities = artists.map(toSearchableText);
  if (
    identities.some((identity) => !identity) ||
    new Set(identities.map((identity) => identity.replaceAll(" ", ""))).size !== artists.length ||
    toSearchableText(candidate.title) !== identities.join(" ")
  ) {
    return null;
  }

  const fields = parseNormalizedFields(candidate);
  const attestedArtists = fields?.artists;
  if (
    !fields ||
    fields.sourceOccurrencePlanUnverified === true ||
    !Array.isArray(attestedArtists) ||
    attestedArtists.length !== artists.length ||
    !artists.every((artist, index) => artist === attestedArtists[index])
  ) {
    return null;
  }

  if (
    fields.sourceGroundingRowVerified === true &&
    fields.sourceGroundingArtistsVerified === true
  ) {
    return artists;
  }
  if (
    fields.extractionContractVersion !== "event_evidence_v2" ||
    fields.structuredEvidenceVerified !== true ||
    fields.identityEvidenceVerified !== true ||
    typeof fields.rowSourceText !== "string"
  ) {
    return null;
  }
  const sourceRow = ` ${toSearchableText(fields.rowSourceText)} `;
  return identities.every((identity) => sourceRow.includes(` ${identity} `))
    ? artists
    : null;
}

function billedArtistMatch(
  left: string,
  right: string,
): "exact" | "alias" | "expansion" | null {
  const handlePattern = /^@[a-z0-9][a-z0-9._]{1,29}$/iu;
  const leftIsHandle = handlePattern.test(left);
  const rightIsHandle = handlePattern.test(right);
  const name = toSearchableText(leftIsHandle ? right : left);
  const words = name.split(" ");
  const compactName = words.join("");
  if (
    compactName.length < 4 ||
    words.some((word) =>
      GENERIC_BILLED_ARTIST_TOKENS.has(word) || NON_DISTINCTIVE_TITLE_TOKENS.has(word),
    )
  ) {
    return null;
  }
  if (leftIsHandle === rightIsHandle) {
    return toSearchableText(left) === toSearchableText(right) ? "exact" : null;
  }

  const handle = toSearchableText(leftIsHandle ? left : right).replaceAll(" ", "");
  if (handle === compactName || handle === `dj${compactName}`) {
    const distinctive =
      compactName.length >= 8 ||
      (compactName.length >= 7 && words.length >= 2 && words.every((word) => word.length >= 2));
    return distinctive ? "alias" : "exact";
  }
  return /^[a-z]{4,12}$/u.test(name) &&
    handle.startsWith(name) && /^[a-z]{5,}$/u.test(handle.slice(name.length))
    ? "expansion"
    : null;
}

function lineupsSuggestCrossSourceCollision(
  left: OccurrenceRelationshipCandidate,
  right: OccurrenceRelationshipCandidate,
): boolean {
  const leftLineup = sourceBoundLineup(left);
  const rightLineup = sourceBoundLineup(right);
  if (!leftLineup || !rightLineup || leftLineup.length !== rightLineup.length) {
    return false;
  }

  const matches = leftLineup.map((artist, index) =>
    billedArtistMatch(artist, rightLineup[index]),
  );
  return (
    matches.every(Boolean) &&
    matches.filter((match) => match === "alias").length >= 2 &&
    matches.filter((match) => match === "expansion").length <= 1
  );
}

function readConfirmedTitleSlot(candidate: OccurrenceRelationshipCandidate, allowArtistDispute = false) {
  const fields = parseNormalizedFields(candidate);
  const date = fields?.normalizedDate;
  const minutes = getEventTimeSortMinutes(candidate.time);
  if (
    !fields || typeof date !== "string" || date !== candidate.date || !/^\d{4}-\d{2}-\d{2}$/u.test(date) ||
    typeof fields.title !== "string" || toSearchableText(fields.title) !== toSearchableText(candidate.title) ||
    fields.titleUsedFallback === true || fields.titleDerivedFromContext === true ||
    fields.sourceOccurrencePlanUnverified === true ||
    (Array.isArray(fields.sourceConflictFields) &&
      fields.sourceConflictFields.some((field) => !allowArtistDispute || field !== "artists")) ||
    fields.timeStatus !== "confirmed" || fields.timeEvidenceKind !== "start_time_stated" ||
    fields.timeEvidenceVerified !== true || typeof fields.time !== "string" ||
    minutes === null || getEventTimeSortMinutes(fields.time) !== minutes
  ) return null;

  const exactDate = fields.dateEvidenceVerified === true || fields.sourceGroundingDateVerified === true;
  if (!exactDate) {
    const civilDate = new Date(`${date}T00:00:00Z`);
    const weekday = WEEKDAY_SCHEDULE_TOKENS[civilDate.getUTCDay()];
    const sourceRow = typeof fields.rowSourceText === "string" ? toSearchableText(fields.rowSourceText) : "";
    if (!weekday || !new RegExp(`^(?:${weekday}) 0?${civilDate.getUTCDate()}(?: |$)`, "u").test(sourceRow) ||
      !` ${sourceRow} `.includes(` ${toSearchableText(candidate.title)} `)) return null;
  }
  return { date, exactDate, minutes, end: normalizeEventTime(fields.time).endLabel };
}

export function sameNamedPendingRepresentativeSlot(
  left: OccurrenceRelationshipCandidate, right: OccurrenceRelationshipCandidate,
): boolean {
  const title = toSearchableText(left.title);
  if (!left.venueId || left.venueId !== right.venueId || left.date !== right.date ||
      title !== toSearchableText(right.title) || isGenericTeaserTitle(title) ||
      !title.split(" ").some((token) => token.length >= 4 && /\p{L}/u.test(token) && !GENERIC_SLOT_TOKENS.has(token))) return false;
  const names = (row: OccurrenceRelationshipCandidate) => new Set((row.artists ?? [])
    .filter((artist) => !artist.trim().startsWith("@")).map(toSearchableText).filter(Boolean));
  const firstNames = names(left);
  const secondNames = names(right);
  if (!firstNames.size || firstNames.size !== secondNames.size || [...firstNames].some((name) => !secondNames.has(name))) return false;
  const handles = (row: OccurrenceRelationshipCandidate) => (row.artists ?? [])
    .filter((artist) => artist.trim().startsWith("@")).map((artist) => artist.trim().toLowerCase()).sort().join("|");
  const firstHandles = handles(left);
  const secondHandles = handles(right);
  if (firstHandles !== secondHandles && ((firstHandles && secondHandles) || firstNames.size !== 1 || !firstNames.has(title))) return false;
  const a = readConfirmedTitleSlot(left, true);
  const b = readConfirmedTitleSlot(right, true);
  return Boolean(a && b && a.exactDate && b.exactDate && a.minutes === b.minutes &&
    (!a.end || !b.end || a.end === b.end));
}

function programmeIncludesWork(programme: ComparableIdentity, work: ComparableIdentity): boolean {
  const programmeTitle = /\b(?:salon|festival|smotra|biennale|bijenale|showcase)\b/u;
  return programmeTitle.test(programme.title) && !programmeTitle.test(work.title) &&
    programme.artists.size >= 2 && work.artists.size > 0 && programme.artists.size > work.artists.size &&
    [...work.artists].every((artist) => programme.artists.has(artist));
}

function confirmedTitleSlotMatches(
  left: OccurrenceRelationshipCandidate,
  right: OccurrenceRelationshipCandidate,
): boolean {
  const leftIdentity = comparableIdentity(left);
  const rightIdentity = comparableIdentity(right);
  const compactTitle = leftIdentity.title.replaceAll(" ", "");
  if (compactTitle.length < 8 || compactTitle !== rightIdentity.title.replaceAll(" ", "") ||
    [leftIdentity.title, rightIdentity.title].some((title) =>
      isGenericTeaserTitle(title) || !title.split(" ").some((token) =>
        token.length >= 4 && /\p{L}/u.test(token) && !GENERIC_SLOT_TOKENS.has(token))) ||
    leftIdentity.artists.size !== rightIdentity.artists.size ||
    [...leftIdentity.artists].some((artist) => !rightIdentity.artists.has(artist))) return false;

  const leftSlot = readConfirmedTitleSlot(left);
  const rightSlot = readConfirmedTitleSlot(right);
  return Boolean(leftSlot && rightSlot && leftSlot.date === rightSlot.date &&
    leftSlot.minutes === rightSlot.minutes && (leftSlot.exactDate || rightSlot.exactDate) &&
    (!leftSlot.end || !rightSlot.end || leftSlot.end === rightSlot.end));
}

export function classifyOccurrenceRelationshipInvariant(options: {
  candidate: OccurrenceRelationshipCandidate;
  existing: OccurrenceRelationshipCandidate;
  sameSource: boolean;
  sameVenue: boolean;
  unknownVenue?: boolean;
}): OccurrenceRelationshipInvariant {
  const {
    candidate,
    existing,
    sameVenue,
    sameSource,
    unknownVenue = false,
  } = options;
  if (!sameSource && venuesShareReviewedOccurrenceLocation(candidate.venueId, existing.venueId) &&
    confirmedTitleSlotMatches(candidate, existing)) return "ambiguous";
  if (!sameVenue && !sameSource && !unknownVenue) return "unrelated";

  const candidateKey = getNormalizedOccurrenceRelationshipKey(candidate);
  const existingKey = getNormalizedOccurrenceRelationshipKey(existing);
  if (candidateKey && existingKey) {
    if (candidateKey === existingKey) return "proven_duplicate";
    if (sameSource) return "proven_distinct";
  }

  const candidateMinutes = getEventTimeSortMinutes(candidate.time);
  const existingMinutes = getEventTimeSortMinutes(existing.time);
  const candidateIdentity = comparableIdentity(candidate);
  const existingIdentity = comparableIdentity(existing);
  const candidateSourceAccountHandle =
    getNormalizedSourceAccountHandle(candidate);
  const existingSourceAccountHandle =
    getNormalizedSourceAccountHandle(existing);
  const sameSourceAccount = Boolean(
    candidateSourceAccountHandle &&
    candidateSourceAccountHandle === existingSourceAccountHandle,
  );

  if (
    sameVenue &&
    !sameSource &&
    sameSourceAccount &&
    ((isWeakGenericTeaser(candidate, candidateIdentity, candidateMinutes) &&
      hasStrongerOccurrenceEvidence(existingIdentity, existingMinutes)) ||
      (isWeakGenericTeaser(existing, existingIdentity, existingMinutes) &&
        hasStrongerOccurrenceEvidence(candidateIdentity, candidateMinutes)))
  ) {
    return "ambiguous";
  }

  if (
    candidateMinutes !== null &&
    existingMinutes !== null &&
    candidateMinutes !== existingMinutes
  ) {
    // A subsequent announcement can correct the clock. A second row in
    // the same source, on the other hand, is independent session evidence.
    if (!sameSource && sameVenue && candidate.venueId && candidate.venueId === existing.venueId &&
        candidate.date && candidate.date === existing.date &&
        Math.abs(candidateMinutes - existingMinutes) <= 180 &&
        readConfirmedTitleSlot(candidate)?.exactDate && readConfirmedTitleSlot(existing)?.exactDate &&
        [...candidateIdentity.artists].some(artist => artist.length >= 5 && existingIdentity.artists.has(artist)) &&
        (sameSourceAccount || candidateIdentity.title === existingIdentity.title)) return "ambiguous";
    return "proven_distinct";
  }

  const sameTitle =
    Boolean(candidateIdentity.title) &&
    candidateIdentity.title === existingIdentity.title;
  const sameNamedOccurrence = titlesNameSameOccurrence(
    candidateIdentity.title,
    existingIdentity.title,
  );
  const sharedArtist = [...candidateIdentity.artists].some((artist) =>
    existingIdentity.artists.has(artist),
  );
  const sameReliableTime =
    candidateMinutes !== null &&
    existingMinutes !== null &&
    candidateMinutes === existingMinutes;

  const differentScripts = /[а-яђјљњћџ]/iu.test(candidate.title) !== /[а-яђјљњћџ]/iu.test(existing.title);
  if (sameVenue && !sameSource && (!sameTitle || differentScripts) &&
      translatedProgrammeTitle(candidateIdentity.title) === translatedProgrammeTitle(existingIdentity.title)) {
    if (candidate.date && existing.date && candidate.date !== existing.date) return "proven_distinct";
    if (!candidate.venueId || candidate.venueId !== existing.venueId || !candidate.date ||
        candidate.date !== existing.date) return "ambiguous";
    const sameBill = sharedArtist && candidateIdentity.artists.size === existingIdentity.artists.size &&
      [...candidateIdentity.artists].every((artist) => existingIdentity.artists.has(artist));
    const a = sameBill && sameReliableTime && readConfirmedTitleSlot(candidate);
    const b = sameBill && sameReliableTime && readConfirmedTitleSlot(existing);
    if (a && b && a.exactDate && b.exactDate && a.end === b.end &&
        a.end === normalizeEventTime(candidate.time).endLabel &&
        b.end === normalizeEventTime(existing.time).endLabel &&
        [...candidateIdentity.artists].some((artist) =>
          artist.length >= 7 && !GENERIC_BILLED_ARTIST_TOKENS.has(artist))) return "proven_duplicate";
    return "ambiguous";
  }

  if (!sameVenue && !sameSource) {
    if (!unknownVenue || (!sameTitle && !sharedArtist)) return "unrelated";
    return sameReliableTime ? "proven_duplicate" : "ambiguous";
  }
  if (sameVenue && !sameTitle &&
      (programmeIncludesWork(candidateIdentity, existingIdentity) ||
        programmeIncludesWork(existingIdentity, candidateIdentity))) return "ambiguous";
  if (
    sameVenue && !sameSource && lineupsSuggestCrossSourceCollision(candidate, existing)
  ) {
    return "ambiguous";
  }
  if (sameVenue && sameNamedOccurrence) return "proven_duplicate";
  if (sameVenue && !sameSource && sameReliableTime &&
    (!candidate.venueId || !existing.venueId || candidate.venueId === existing.venueId) &&
    confirmedTitleSlotMatches(candidate, existing)) return "proven_duplicate";
  if (
    sameVenue &&
    !sameSource &&
    !sharedArtist &&
    titlesProveDistinct(candidateIdentity.title, existingIdentity.title)
  ) {
    return "proven_distinct";
  }
  if ((sameTitle || sharedArtist) && (sameReliableTime || sameSource)) {
    return "proven_duplicate";
  }
  return "ambiguous";
}
