import { type ExtractedEventData } from "@/lib/ai/extract-event-data";
import { extractEventTimeEvidenceFromText, extractEventTimeFromText, normalizeEventTime } from "@/lib/events/event-time";
import { type NightlifeLineupCoalescingPlan, type NightlifeLineupSource, titleContainsOnlyBilledArtists } from "@/lib/events/nightlife-lineup-coalescing";
import { sourceEvidenceNamesSupportedUnnamedEventKind, specificVenueValueAppearsInUnnamedEventEvidence, venueValueAppearsInEventEvidence } from "@/lib/events/unnamed-schedule-fallback";
import { findPositiveLocativeVenueHandleEvidence, normalizeExtractedArtists, normalizeHandle, toSearchableText } from "@/lib/pipeline/venue-normalization";
import { type InstagramScrapedPost } from "@/lib/scraper/instagram-scraper";
import type { EventDateEvidenceSource } from "@/lib/pipeline/ingestion/contracts";
import { escapeRegExp, expandNormalizedDateRange, hasExplicitDateText, normalizeEventDate, normalizeYear } from "@/lib/pipeline/ingestion/parsing-date";
import { normalizeArtistDisplayName } from "@/lib/pipeline/ingestion/parsing-event-text";
import { buildSharedScheduleIdentitySegments, collectSharedMonthDateListDates, collectSupportedDates, containsNormalizedTokenSequence, isNonBillingEvidenceClause, stripDoorOpeningClockValues } from "@/lib/pipeline/ingestion/parsing-source-evidence";
import { normalizeString } from "@/lib/pipeline/ingestion/values";
import { sourceCalendarSupportsDate } from "@/lib/pipeline/ingestion/source-calendar-validation";
import { sharedMonthDateGroups } from "@/lib/pipeline/ingestion/parsing-source-evidence";
import { findScopedBranchVenueEvidence, type ScopedBranchVenueEvidence } from "@/lib/pipeline/ingestion/scoped-branch-venue-evidence";
import { sourceIdentityMatchesSelectedDay } from "@/lib/pipeline/ingestion/day-scoped-identity-evidence";
import { hasPerformingArtistEvidence } from "@/lib/pipeline/ingestion/performer-credit-evidence";

function normalizeCalendarQuote(value: string): string {
  return value.normalize("NFKC").toLowerCase()
    .replace(/(\d)[ \t]*([:./-])[ \t]*(?=\d)/gu, "$1$2")
    .replace(/[^\p{L}\p{N}:./-]|(?<!\d)[:./-]|[:./-](?!\d)/gu, " ")
    .replace(/\s+/gu, " ").trim();
}

function calendarQuoteMatchesSource(
  evidence: string,
  source: string,
  expected: "start_time" | { date: string },
): boolean {
  const normalize = (text: string) =>
    normalizeCalendarQuote(expected === "start_time" ? stripDoorOpeningClockValues(text) : text);
  const quote = normalize(evidence);
  if (!quote) return false;
  const text = normalize(source);
  const pattern = new RegExp("(?<!\\d)" + escapeRegExp(quote) + "(?!\\d)", "gu");
  for (const match of text.matchAll(pattern)) {
    if (expected !== "start_time" && /(?:^| )\d{1,2}[./-]\d{1,2}$/u.test(quote)) {
      // Whitespace folding joins "02.01. 21h" into "02.01.21h". Only a
      // marked clock can disqualify a trailing two-digit year.
      const suffix = text.slice(match.index + quote.length);
      const markedClock = /^[./-](?:[01]\d|2[0-3])(?:\s*h(?:[0-5]\d)?\b|:[0-5]\d(?:h)?\b)/u.test(suffix);
      const year = !markedClock && suffix.match(/^[./-](\d{4}|\d{2})(?!\d)/u)?.[1];
      if (year && normalizeYear(year) !== Number(expected.date.slice(0, 4))) continue;
    }
    return true;
  }
  return false;
}

export function extractionEvidenceAppearsInPersistedSource(options: {
  evidenceText: string;
  source: EventDateEvidenceSource;
  post: InstagramScrapedPost;
  hasPoster: boolean;
  posterQuotes?: readonly string[];
  calendarValue?: "start_time" | { date: string };
}): boolean {
  const needle = toSearchableText(options.evidenceText);
  if (!needle) return false;
  if (options.source === "poster") {
    if (!options.hasPoster) return false;
    const expected = options.calendarValue;
    if (!expected || !/\d/u.test(needle)) return true;
    const quote = normalizeCalendarQuote(options.evidenceText);
    const containing = options.posterQuotes?.filter((line) => normalizeCalendarQuote(line).includes(quote));
    return !containing?.length || containing.some((line) =>
      calendarQuoteMatchesSource(options.evidenceText, line, expected));
  }
  const sourceText =
    options.source === "caption"
      ? options.post.caption
      : options.source === "alt_text"
        ? options.post.altText
        : null;
  if (!sourceText) return false;
  if (options.calendarValue && /\d/u.test(needle)) {
    return calendarQuoteMatchesSource(options.evidenceText, sourceText, options.calendarValue);
  }
  return toSearchableText(sourceText).includes(needle);
}

export function isVerifiedDateEvidence(options: {
  evidence: ExtractedEventData["date_evidence"];
  resolvedDate: string | null;
  post: InstagramScrapedPost;
  hasPoster: boolean;
  posterQuotes?: readonly string[];
  enforceCalendarConsistency?: boolean;
  calendarContext?: string | null;
  sourceRow?: string | null;
  allowBareDayWithMonthHeading?: boolean;
}): boolean {
  const evidenceText = normalizeString(options.evidence.exact_text);
  const evidenceResolvedDate = normalizeString(options.evidence.resolved_date);
  if (options.enforceCalendarConsistency && options.sourceRow && options.resolvedDate) {
    const printedDates = options.sourceRow.match(/\b(?:20\d{2}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]20\d{2})\b/gu);
    if (printedDates?.length === 1 && !evidenceText.includes(printedDates[0]) &&
      !sourceCalendarSupportsDate({
        exactText: options.sourceRow,
        context: options.calendarContext,
        postedAt: options.post.postedAt,
        resolvedDate: options.resolvedDate,
      })) return false;
  }
  const independentlyResolved = normalizeEventDate(
    evidenceText,
    null,
    options.post.postedAt,
  );
  const independentlyRelative =
    independentlyResolved.yearSelectionReason === "relative_weekday_from_post_timestamp" ||
    independentlyResolved.yearSelectionReason === "relative_day_from_post_timestamp";
  const independentlyExpandedRange = expandNormalizedDateRange(
    evidenceText,
    options.post.postedAt,
  );
  // An exact schedule quote may enumerate non-consecutive dates with
  // one trailing month. Do not authorize any unprinted days in between.
  const listedDate = options.sourceRow && !options.evidence.is_relative && options.resolvedDate &&
    options.sourceRow.normalize("NFKC").includes(evidenceText.normalize("NFKC")) &&
    sharedMonthDateGroups(evidenceText, options.post.postedAt).some(({ quote, dates }) =>
      /^(?:\.?\s*(?:godine|године)?\.?)$/iu.test(evidenceText.normalize("NFKC").slice(quote.length)) &&
      evidenceText.normalize("NFKC").startsWith(quote) && dates.includes(options.resolvedDate!));
  const resolvesToExpectedDate = listedDate || (
    options.enforceCalendarConsistency
      ? sourceCalendarSupportsDate({
          exactText: evidenceText,
          context: options.calendarContext,
          postedAt: options.post.postedAt,
          resolvedDate: options.resolvedDate ?? "",
          allowBareDayWithMonthHeading: options.allowBareDayWithMonthHeading,
        })
      : independentlyResolved.isoDate === options.resolvedDate ||
        independentlyExpandedRange?.includes(options.resolvedDate ?? "") === true);
  const relativeSemanticsCompatible =
    hasExplicitDateText(evidenceText) ||
    options.evidence.is_relative === independentlyRelative;
  return (
    Boolean(options.resolvedDate) &&
    evidenceResolvedDate === options.resolvedDate &&
    resolvesToExpectedDate &&
    relativeSemanticsCompatible &&
    options.evidence.source !== "unknown" &&
    extractionEvidenceAppearsInPersistedSource({
      evidenceText,
      source: options.evidence.source,
      post: options.post,
      hasPoster: options.hasPoster,
      posterQuotes: options.posterQuotes,
      calendarValue: options.enforceCalendarConsistency && options.resolvedDate
        ? { date: options.resolvedDate } : undefined,
    })
  );
}

function readSourceClockEvidence(value: string, allowBareHourRange: boolean): ReturnType<typeof normalizeEventTime> | null {
  const clockRange = value.trim().match(
    /^([01]?\d|2[0-3])\s*h?\s*[-–—]\s*([01]?\d|2[0-4])\s*h?$/iu,
  );
  if (clockRange && (allowBareHourRange || /h/iu.test(value))) {
    const start = clockRange[1].padStart(2, "0");
    const end = String(Number(clockRange[2]) % 24).padStart(2, "0");
    return normalizeEventTime(`${start}:00-${end}:00`);
  }

  const withoutDoors = stripDoorOpeningClockValues(value);
  const extracted = extractEventTimeEvidenceFromText(withoutDoors);
  if (!extracted) return null;

  const offset = withoutDoors.indexOf(extracted.evidence);
  if (offset < 0) return null;
  const remaining = withoutDoors.slice(0, offset) + withoutDoors.slice(offset + extracted.evidence.length);
  if (extractEventTimeFromText(remaining)) return null;
  return normalizeEventTime(extracted.time);
}

export function isVerifiedTimeEvidence(options: {
  evidence: ExtractedEventData["time_evidence"];
  resolvedStartTime: string | null;
  post: InstagramScrapedPost;
  hasPoster: boolean;
  posterQuotes?: readonly string[];
  verifiedDateEvidence?: ExtractedEventData["date_evidence"];
  enforceSourceContext?: boolean;
  sourceRow?: string | null;
  title?: string;
  allowSessionClockList?: boolean;
}): boolean {
  const evidenceText = normalizeString(options.evidence.exact_text);
  const evidenceIsBound =
    options.evidence.source !== "unknown" &&
    extractionEvidenceAppearsInPersistedSource({
      evidenceText,
      source: options.evidence.source,
      post: options.post,
      hasPoster: options.hasPoster,
      posterQuotes: options.posterQuotes,
      calendarValue: options.enforceSourceContext && options.evidence.status === "start_time_stated"
        ? "start_time" : undefined,
    });

  if (options.evidence.status === "not_stated") {
    return !options.resolvedStartTime && !evidenceText;
  }
  if (options.evidence.status === "unreadable") {
    return !options.resolvedStartTime && evidenceIsBound;
  }
  if (options.evidence.status === "doors_open_only") {
    const withoutDoorClock = stripDoorOpeningClockValues(evidenceText);
    return (
      !options.resolvedStartTime &&
      evidenceIsBound &&
      withoutDoorClock !== evidenceText &&
      Boolean(extractEventTimeFromText(evidenceText))
    );
  }

  const verifiedDate = options.verifiedDateEvidence;
  const allowBareHourRange = Boolean(
    options.evidence.source === "poster" &&
      verifiedDate?.resolved_date &&
      normalizeString(verifiedDate.exact_text) &&
      !toSearchableText(verifiedDate.exact_text).includes(toSearchableText(evidenceText)) &&
      normalizeEventDate(evidenceText, null, options.post.postedAt).isoDate?.slice(5) !== verifiedDate.resolved_date.slice(5),
  );
  const normalizedEvidenceTime = readSourceClockEvidence(evidenceText, allowBareHourRange);
  const normalizedResolvedTime = normalizeEventTime(options.resolvedStartTime);
  if (options.enforceSourceContext && normalizedResolvedTime.startLabel) {
    const source = options.evidence.source === "caption" ? options.post.caption :
      options.evidence.source === "alt_text" ? options.post.altText : options.posterQuotes?.join("\n");
    const rowClocks = new Set<string>();
    for (const line of source?.split(/\r?\n|[;|]/u) ?? []) {
      const matchesRow = options.sourceRow && containsNormalizedTokenSequence(line, options.sourceRow);
      const matchesTitleAndDate = options.title && verifiedDate?.exact_text &&
        containsNormalizedTokenSequence(line, options.title) &&
        containsNormalizedTokenSequence(line, verifiedDate.exact_text);
      if (!matchesRow && !matchesTitleAndDate) continue;
      const clock = readSourceClockEvidence(line, false)?.startLabel;
      if (clock) rowClocks.add(clock);
    }
    if (rowClocks.size === 1 && !rowClocks.has(normalizedResolvedTime.startLabel)) return false;
  }
  const sessionList = options.allowSessionClockList && evidenceIsBound &&
    evidenceText.match(/(?:^|[^\p{L}\p{N}])(?:u|at)\s+((?:[01]?\d|2[0-3])(?::[0-5]\d)?(?:\s*(?:i|and|,)\s*(?:[01]?\d|2[0-3])(?::[0-5]\d)?)+)\s*(?:sati|h|hours?)\b/iu);
  const sessionClocks = sessionList
    ? [...sessionList[1].matchAll(/\d{1,2}(?::[0-5]\d)?/gu)].map((match) => {
        const [hour, minute = "00"] = match[0].split(":");
        return `${hour.padStart(2, "0")}:${minute}`;
      })
    : [];
  const sessionLabelPrefix = sessionList
    ? evidenceText.slice(Math.max(0, sessionList.index! - 80), sessionList.index).trim()
    : "";
  if (sessionList && /\b(?:doors|vrata|kapije|ulaz|entrance|entry|admission|check[- ]in)(?:\s+(?:open|opening|otvoren[aeo]?|je|su|from|od))*[\s.:\u2013\u2014-]*$/iu.test(sessionLabelPrefix)) {
    return false;
  }
  if (sessionClocks.includes(normalizedResolvedTime.startLabel ?? "") &&
    !normalizedResolvedTime.endLabel) {
    return Boolean(options.resolvedStartTime);
  }
  return (
    Boolean(options.resolvedStartTime) &&
    evidenceIsBound &&
    Boolean(normalizedResolvedTime.startLabel) &&
    normalizedEvidenceTime?.startLabel === normalizedResolvedTime.startLabel &&
    (!normalizedResolvedTime.endLabel ||
      normalizedEvidenceTime?.endLabel === normalizedResolvedTime.endLabel)
  );
}

function explicitVenueHandle(value: string): string | undefined {
  return /^@([a-z0-9_]+(?:\.[a-z0-9_]+)*)$/iu.exec(value.trim())?.[1];
}

export function hasVerifiedSharedScheduleContext(
  value: ExtractedEventData["shared_schedule_context"]["venue" | "time"],
  post: InstagramScrapedPost,
  hasPoster: boolean,
  field: "venue" | "time",
): boolean {
  const normalizedValue = toSearchableText(value.value);
  const normalizedEvidence = toSearchableText(value.evidence);
  const venueHandle = field === "venue" ? explicitVenueHandle(value.value) : undefined;
  const evidenceSupportsValue =
    venueHandle
      ? Boolean(findPositiveLocativeVenueHandleEvidence({ evidenceText: value.evidence, handle: venueHandle, venueNames: [] }))
      : field === "venue"
      ? venueValueAppearsInEventEvidence(value.value, value.evidence)
      : normalizedEvidence.includes(normalizedValue);
  return (
    value.applies_to_all === true &&
    Boolean(normalizedValue) &&
    evidenceSupportsValue &&
    value.source !== "unknown" &&
    extractionEvidenceAppearsInPersistedSource({
      evidenceText: value.evidence,
      source: value.source,
      post,
      hasPoster,
    })
  );
}

export function isVerifiedEventVenueEvidence(options: {
  venue: string;
  rawEvidenceValue: string;
  extracted: ExtractedEventData;
  splitSourceLine: string | null;
  splitEvidenceSource: EventDateEvidenceSource;
  post: InstagramScrapedPost;
  hasPoster: boolean;
  trustedVenueSource: boolean;
  sharedVenueVerified: boolean;
  canonicalHandleEvidenceVerified?: boolean;
  scopedBranchVenueEvidence?: ScopedBranchVenueEvidence;
}): boolean {
  if (!normalizeString(options.venue)) return true;
  if (options.canonicalHandleEvidenceVerified) return true;
  if (options.trustedVenueSource) return true;

  const evidenceValues = [options.venue, options.rawEvidenceValue]
    .map((value) => normalizeString(value))
    .filter(Boolean);
  const venueHandle = explicitVenueHandle(options.rawEvidenceValue) ?? explicitVenueHandle(options.venue);
  const supportsVenue = (text: string): boolean => {
    if (venueHandle) {
      return Boolean(findPositiveLocativeVenueHandleEvidence({
        evidenceText: text, handle: venueHandle, venueNames: [options.venue],
      }));
    }
    return Boolean(
      normalizeString(text) &&
        evidenceValues.some((value) =>
          venueValueAppearsInEventEvidence(value, text),
        ),
    );
  };
  const isBoundEvidence = (text: string, source: string): boolean => {
    if (source === "location_tag") {
      return Boolean(
        options.post.locationName &&
          toSearchableText(options.post.locationName).includes(toSearchableText(text)),
      );
    }
    if (source !== "caption" && source !== "poster" && source !== "alt_text") {
      return false;
    }
    return extractionEvidenceAppearsInPersistedSource({
      evidenceText: text,
      source,
      post: options.post,
      hasPoster: options.hasPoster,
    });
  };

  if (
    options.splitSourceLine &&
    supportsVenue(options.splitSourceLine) &&
    isBoundEvidence(options.splitSourceLine, options.splitEvidenceSource)
  ) {
    return true;
  }
  if (
    options.extracted._extractionPolicyVersion === "event_quality_v1" &&
    options.splitSourceLine &&
    options.scopedBranchVenueEvidence &&
    options.splitEvidenceSource === options.scopedBranchVenueEvidence.source &&
    (options.splitEvidenceSource === "caption" || options.splitEvidenceSource === "alt_text")
  ) {
    const matchingRows = options.extracted.schedule_entries.filter((row) =>
      normalizeString(row.source_text) === normalizeString(options.splitSourceLine),
    );
    const dateQuotes = [...new Set(matchingRows.map((row) => normalizeString(row.date_evidence.exact_text)))];
    const scoped = findScopedBranchVenueEvidence({
      venue: options.rawEvidenceValue || options.venue,
      rowSourceText: options.splitSourceLine,
      rowDateText: dateQuotes.length === 1 ? dateQuotes[0] : "",
      source: options.splitEvidenceSource,
      sourceText: options.splitEvidenceSource === "caption" ? options.post.caption ?? "" : options.post.altText ?? "",
      declaredVenues: options.extracted.schedule_entries.map((row) => row.venue),
    });
    if (scoped && scoped.heading === options.scopedBranchVenueEvidence.heading &&
      scoped.rowQuote === options.scopedBranchVenueEvidence.rowQuote) return true;
  }
  if (
    options.sharedVenueVerified &&
    supportsVenue(options.extracted.shared_schedule_context.venue.evidence) &&
    isBoundEvidence(
      options.extracted.shared_schedule_context.venue.evidence,
      options.extracted.shared_schedule_context.venue.source,
    )
  ) {
    return true;
  }
  if (
    options.post.locationName &&
    (supportsVenue(options.post.locationName) ||
      (venueHandle && normalizeHandle(options.post.locationName.trim()) === normalizeHandle(venueHandle)))
  ) {
    return true;
  }
  return [
    ...options.extracted.field_confirmation.location.evidence_snippets,
    ...options.extracted.field_confirmation.location_name.evidence_snippets,
  ].some(
    (snippet) =>
      supportsVenue(snippet.text) && isBoundEvidence(snippet.text, snippet.source),
  );
}

export function isVerifiedEventIdentityEvidence(options: {
  extracted: ExtractedEventData;
  title: string;
  artists: string[];
  titleUsedFallback: boolean;
  venue: string;
  splitSourceLine: string | null;
  singleScheduleEntrySource: boolean;
  splitEvidenceSource: EventDateEvidenceSource;
  post: InstagramScrapedPost;
  hasPoster: boolean;
  lineupSourceEvidence?: Array<{
    text: string;
    source: NightlifeLineupSource;
  }>;
  lineupTimingMode?: NightlifeLineupCoalescingPlan["timingMode"];
  resolvedDate?: string | null;
}): boolean {
  const identityMatchesSourceDay = (source: string, identity: string): boolean => {
    if (options.extracted._extractionPolicyVersion !== "event_quality_v1" ||
      !options.resolvedDate || (source !== "caption" && source !== "alt_text")) return true;
    const sourceText = source === "caption" ? options.post.caption : options.post.altText;
    return !sourceText || sourceIdentityMatchesSelectedDay({
      sourceText,
      selectedDate: options.resolvedDate,
      postedAt: options.post.postedAt,
      identity,
      identityAppearsInText: (block, value) => titleIdentityAppearsInText(block, value) ||
        artistIdentityAppearsInText(block, value),
    });
  };
  const artistHasPerformanceEvidence = (text: string, source: string, artist: string): boolean => {
    if (options.extracted._extractionPolicyVersion !== "event_quality_v1") return true;
    const sourceText = source === "caption" ? options.post.caption :
      source === "alt_text" ? options.post.altText : null;
    const context = [options.post.caption, options.splitSourceLine, text].filter(Boolean).join("\n");
    const hasPerformanceProof = (value: string) => hasPerformingArtistEvidence({
      text: value, artist, context, identityAppearsInText: artistIdentityAppearsInText,
    });
    return hasPerformanceProof(text) && (!sourceText || hasPerformanceProof(sourceText));
  };
  const supportsTitle = (text: string): boolean => {
    if (titleIdentityAppearsInText(text, options.title)) return true;
    return options.extracted._carouselContractVersion === "carousel_evidence_v1" &&
      comparableTitleTokens(options.title).length >= 3 &&
      titleIdentityAppearsInText(text.replace(/[đĐ]/gu, "d"), options.title.replace(/[đĐ]/gu, "d"));
  };
  const isBoundEvidence = (text: string, source: string): boolean => {
    if (source !== "caption" && source !== "poster" && source !== "alt_text") {
      return false;
    }
    return extractionEvidenceAppearsInPersistedSource({
      evidenceText: text,
      source,
      post: options.post,
      hasPoster: options.hasPoster,
    });
  };

  if (options.lineupSourceEvidence && options.lineupSourceEvidence.length >= 2) {
    const boundLineupEvidence = options.lineupSourceEvidence.filter((item) =>
      isBoundEvidence(item.text, item.source),
    );
    const afterMidnightContinuation =
      options.lineupTimingMode === "after_midnight_continuation";
    return (
      boundLineupEvidence.length === options.lineupSourceEvidence.length &&
      (afterMidnightContinuation
        ? supportsTitle(boundLineupEvidence[0]?.text ?? "")
        : titleContainsOnlyBilledArtists(options.title, options.artists)) &&
      options.artists.length > 0 &&
      options.artists.every((artist) =>
        boundLineupEvidence.some((item) =>
          artistIdentityAppearsInText(item.text, artist) &&
            artistHasPerformanceEvidence(item.text, item.source, artist) &&
            (afterMidnightContinuation || identityMatchesSourceDay(item.source, artist)),
        ),
      )
    );
  }

  const titleSnippets = options.extracted.field_confirmation.title.evidence_snippets;
  const artistConfirmation = options.extracted.field_confirmation.artists;
  const artistSnippets = artistConfirmation.evidence_snippets;
  const expectedScheduleArtists = options.artists.map((artist) => toSearchableText(artist));
  const topLevelArtists = normalizeExtractedArtists(options.extracted.artists).map((artist) =>
    toSearchableText(normalizeArtistDisplayName(artist)),
  );
  const sharedDateEvidence = options.extracted.date_evidence;
  const sharedDateEvidenceBound =
    sharedDateEvidence.is_relative === false &&
    isBoundEvidence(sharedDateEvidence.exact_text, sharedDateEvidence.source);
  const sharedEvidenceDates = sharedDateEvidenceBound
    ? new Set([
        ...collectSupportedDates(sharedDateEvidence.exact_text, options.post.postedAt),
        ...collectSharedMonthDateListDates(
          sharedDateEvidence.exact_text,
          options.post.postedAt,
        ),
      ])
    : new Set<string>();
  const scheduleDates = options.extracted.schedule_entries.map((entry) =>
    normalizeEventDate(normalizeString(entry.date), null, options.post.postedAt).isoDate,
  );
  const sharedIdentitySourceText =
    sharedDateEvidence.source === "caption"
      ? options.post.caption
      : sharedDateEvidence.source === "alt_text"
        ? options.post.altText
        : null;
  const sharedIdentitySourceSegments = buildSharedScheduleIdentitySegments(
    sharedIdentitySourceText,
  );
  const scheduleDateSet = new Set(scheduleDates.filter((date): date is string => Boolean(date)));
  const containsExactScheduleDateSet = (dates: Set<string>): boolean =>
    dates.size === scheduleDateSet.size &&
    [...scheduleDateSet].every((date) => dates.has(date));
  // A caption can title a dated festival while each poster row bills different
  // acts. Scope only the title to the exact announced range. Artist evidence
  // must still come from the individual row.
  const sharedVenue = options.extracted.shared_schedule_context.venue;
  const firstCaptionLine = options.post.caption?.trim().split(/\r?\n/u, 1)[0] ?? "";
  const sharedProgrammeTitle = options.extracted._extractionPolicyVersion === "event_quality_v1" &&
    options.hasPoster && options.splitEvidenceSource === "poster" && Boolean(options.splitSourceLine) &&
    options.artists.length > 0 && scheduleDateSet.size > 1 && scheduleDateSet.size === scheduleDates.length &&
    options.extracted.title === options.title && options.extracted.source_conflicts.length === 0 &&
    sharedVenue.source === "caption" && hasVerifiedSharedScheduleContext(sharedVenue, options.post, true, "venue") &&
    options.extracted.schedule_entries.every(row => row.title === options.title && row.venue === sharedVenue.value &&
      row.date_evidence.source === "poster") &&
    titleSnippets.some(snippet => snippet.source === "caption" && firstCaptionLine.includes(snippet.text) &&
      supportsTitle(snippet.text)) &&
    containsExactScheduleDateSet(new Set(expandNormalizedDateRange(sharedVenue.evidence, options.post.postedAt) ?? []));
  const segmentDates = (segment: string): Set<string> =>
    new Set([
      ...collectSupportedDates(segment, options.post.postedAt),
      ...collectSharedMonthDateListDates(segment, options.post.postedAt),
    ]);
  const dateBearingSegments = sharedIdentitySourceSegments
    .map((segment) => ({ segment, dates: segmentDates(segment) }))
    .filter(({ dates }) => [...dates].some((date) => scheduleDateSet.has(date)));
  const identityAppliesToAllCue =
    /\b(?:ovog\s+vikenda|this\s+weekend|oba\s+dana|obe\s+ve[čc]eri|both\s+(?:days|nights)|svak(?:og|e)\s+(?:dana|ve[čc]eri)|every\s+(?:day|night))\b/iu;
  const sharedIdentitySegmentVerified = sharedIdentitySourceSegments.some((segment) => {
    const segmentHasIdentity =
      supportsTitle(segment) &&
      options.artists.every((artist) => artistIdentityAppearsInText(segment, artist));
    return (
      segmentHasIdentity &&
      (containsExactScheduleDateSet(segmentDates(segment)) ||
        identityAppliesToAllCue.test(segment))
    );
  });
  const sharedMultiDateIdentityVerified =
    options.extracted.schedule_entries.length > 1 &&
    toSearchableText(options.extracted.title) === toSearchableText(options.title) &&
    topLevelArtists.length === expectedScheduleArtists.length &&
    topLevelArtists.every(
      (artist, index) => artist === expectedScheduleArtists[index],
    ) &&
    scheduleDates.every((date): date is string => Boolean(date)) &&
    new Set(scheduleDates).size === scheduleDates.length &&
    sharedEvidenceDates.size === scheduleDates.length &&
    scheduleDates.every((date) => sharedEvidenceDates.has(date)) &&
    dateBearingSegments.length > 0 &&
    dateBearingSegments.every(({ dates }) => containsExactScheduleDateSet(dates)) &&
    sharedIdentitySegmentVerified &&
    options.extracted.schedule_entries.every((entry) => {
      const entryArtists = normalizeExtractedArtists(entry.artists).map((artist) =>
        toSearchableText(normalizeArtistDisplayName(artist)),
      );
      return (
        toSearchableText(entry.title) === toSearchableText(options.title) &&
        entryArtists.length === expectedScheduleArtists.length &&
        entryArtists.every(
          (artist, index) => artist === expectedScheduleArtists[index],
        )
      );
    });
  const mayUsePostLevelIdentityEvidence =
    !options.splitSourceLine ||
    options.singleScheduleEntrySource ||
    sharedMultiDateIdentityVerified;
  const boundEvidence = [
    ...(options.splitSourceLine &&
    isBoundEvidence(options.splitSourceLine, options.splitEvidenceSource)
      ? [{ text: options.splitSourceLine, source: options.splitEvidenceSource }]
      : []),
    ...(mayUsePostLevelIdentityEvidence
      ? titleSnippets.filter((snippet) => isBoundEvidence(snippet.text, snippet.source))
      : []),
    ...(mayUsePostLevelIdentityEvidence
      ? artistSnippets.filter((snippet) => isBoundEvidence(snippet.text, snippet.source))
      : []),
  ];
  if (options.titleUsedFallback) {
    const boundScheduleRow = Boolean(
      options.splitSourceLine &&
        isBoundEvidence(options.splitSourceLine, options.splitEvidenceSource),
    );
    const rowNamesVenue = Boolean(
      options.splitSourceLine &&
        options.venue &&
        specificVenueValueAppearsInUnnamedEventEvidence(
          options.venue,
          options.splitSourceLine,
        ),
    );
    const rowNamesEventKind = Boolean(
      options.splitSourceLine &&
        sourceEvidenceNamesSupportedUnnamedEventKind(options.splitSourceLine),
    );
    return (
      options.artists.length === 0 &&
      boundScheduleRow &&
      (rowNamesVenue || rowNamesEventKind)
    );
  }
  const carouselArtistTitleEvidence = options.extracted._carouselContractVersion === "carousel_evidence_v1" &&
    options.artists.length > 0 && titleContainsOnlyBilledArtists(options.title, options.artists) &&
    options.artists.every((artist) => boundEvidence.some((snippet) =>
      !isNonBillingEvidenceClause(snippet.text) && artistIdentityAppearsInText(snippet.text, artist) &&
      artistHasPerformanceEvidence(snippet.text, snippet.source, artist) &&
      identityMatchesSourceDay(snippet.source, artist)));
  const boundTitleEvidence = sharedProgrammeTitle || carouselArtistTitleEvidence || boundEvidence.some((snippet) =>
    supportsTitle(snippet.text) && (sharedMultiDateIdentityVerified ||
      identityMatchesSourceDay(snippet.source, options.title)));
  if (!boundTitleEvidence) return false;
  const supplementalArtistEvidence = mayUsePostLevelIdentityEvidence ? [
    ...(artistConfirmation.found_in.some((source) => source.toLowerCase() === "caption") &&
    normalizeString(options.post.caption)
      ? [normalizeString(options.post.caption)]
      : []),
    ...(artistConfirmation.found_in.some((source) => source.toLowerCase() === "alt_text") &&
    normalizeString(options.post.altText)
      ? [normalizeString(options.post.altText)]
      : []),
  ] : [];
  return options.artists.every((artist) =>
    boundEvidence.some((snippet) => artistIdentityAppearsInText(snippet.text, artist) &&
      artistHasPerformanceEvidence(snippet.text, snippet.source, artist) &&
      (sharedMultiDateIdentityVerified || identityMatchesSourceDay(snippet.source, artist))) ||
    supplementalArtistEvidence.some((text) => artistIdentityAppearsInText(text, artist) &&
      artistHasPerformanceEvidence(text, text === normalizeString(options.post.caption) ? "caption" : "alt_text", artist) &&
      identityMatchesSourceDay(text === normalizeString(options.post.caption) ? "caption" : "alt_text", artist)),
  );
}

export const MINOR_TITLE_CONNECTOR_TOKENS = new Set([
  "a",
  "an",
  "and",
  "i",
  "je",
  "koja",
  "koje",
  "koji",
  "the",
]);

export function comparableTitleTokens(value: string): string[] {
  return toSearchableText(value)
    .split(/\s+/u)
    .filter((token) => token && !MINOR_TITLE_CONNECTOR_TOKENS.has(token));
}

export function titleIdentityAppearsInText(text: string, title: string): boolean {
  if (containsNormalizedTokenSequence(text, title)) return true;
  const textTokens = comparableTitleTokens(text);
  const titleTokens = comparableTitleTokens(title);
  if (titleTokens.length < 3 || titleTokens.length > textTokens.length) return false;
  return textTokens.some((_, startIndex) =>
    titleTokens.every((token, offset) => textTokens[startIndex + offset] === token),
  );
}

export function artistIdentityAppearsInText(text: string, artist: string): boolean {
  if (containsNormalizedTokenSequence(text, artist)) return true;

  const expectedTokens = toSearchableText(artist).split(/\s+/u).filter(Boolean);
  const observedTokens = toSearchableText(text).split(/\s+/u).filter(Boolean);
  if (expectedTokens.length < 2 || expectedTokens.length > observedTokens.length) {
    return false;
  }
  const tokensMatch = (expected: string, observed: string): boolean => {
    if (expected === observed || expected.length < 4) return expected === observed;
    if (expected.endsWith("a")) {
      const stem = expected.slice(0, -1);
      if ([`${stem}e`, `${stem}i`, `${stem}om`, `${stem}u`].includes(observed)) {
        return true;
      }
    }
    if (expected.endsWith("ac")) {
      const stem = expected.slice(0, -2);
      if ([`${stem}ca`, `${stem}cem`, `${stem}cu`].includes(observed)) {
        return true;
      }
    }
    return ["a", "e", "em", "i", "om", "u"].some(
      (suffix) => observed === `${expected}${suffix}`,
    );
  };
  const inflectedNameAppears = observedTokens.some((_, startIndex) =>
    expectedTokens.every((token, offset) =>
      tokensMatch(token, observedTokens[startIndex + offset] ?? ""),
    ),
  );
  if (inflectedNameAppears) return true;

  const expectedCompact = expectedTokens.join("");
  if (expectedCompact.length < 8) return false;
  return [...text.matchAll(/@([\p{L}\p{N}._-]+)/gu)].some((match) => {
    const handleCompact = toSearchableText(match[1] ?? "").replace(/\s+/gu, "");
    return (
      handleCompact === expectedCompact ||
      (handleCompact.length === expectedCompact.length + 1 &&
        handleCompact.startsWith(expectedCompact) &&
        handleCompact.at(-1) === expectedCompact.at(-1))
    );
  });
}
