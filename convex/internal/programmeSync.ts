import { v } from "convex/values";
import type { FunctionReference } from "convex/server";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { nextEventUpdatedAt } from "../../lib/events/event-update-precondition";
import { beforeModerationStatusChange, isReviewedVenueNotice, PUBLICATION_POLICY_VERSION } from "../../lib/domain/publication/policy";
import { programmeFacts } from "../../lib/events/programme-review";
import { buildInstagramSourceOccurrenceFingerprint } from "../../lib/domain/occurrences/source-fingerprint";
import { terminalSupplement } from "../../lib/events/programme-supplement";
import { programmeAmendment, programmeDates, programmeNotice } from "../../lib/events/programme-notice";
import {
  namedNightSlot, noticeIdentifies, programmeAnnouncement, programmeStreet, programmeUpdateText, samePerformance, sameStreetProgramme, sourceSpace,
} from "../../lib/events/programme-reconciliation";
import { readEventEvidenceRecord } from "../../lib/events/confirmed-event-schema-facts";
import { toSearchableText } from "../../lib/domain/venues/normalization";
import { namedProgrammeSpace } from "../../lib/domain/venues/programme-space";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { isVenuePublic } from "../../lib/venues/venue-lifecycle";
import { venueRequiresPhysicalDetails } from "../../lib/taxonomy/venue-types";
import { isEventPubliclyVisible, refreshEventPublicationStates } from "../publicationPolicy";
import { reassignSavedEventReferences, writeEventAuditLog } from "../eventDomain/persistence";
import {
  attachedProgrammeSources, combinedProgramme, programmeOrigin, programmeRefs, readProgrammeSource, reconciledDisplay, PROGRAMME_ACTOR, PROGRAMME_LIMIT,
  type ProgrammeSource,
} from "../eventDomain/programmeSources";
import { resolveVenueForWrite } from "../venueResolver";

type Event = Doc<"events">;
type Reader = QueryCtx | MutationCtx;
const result = v.object({
  outcome: v.string(), main: v.optional(v.id("events")), represented: v.optional(v.array(v.id("events"))),
  time: v.optional(v.string()), price: v.optional(v.string()), artists: v.optional(v.array(v.string())),
  sources: v.optional(v.number()),
});
const input = { id: v.id("events"), expectedUpdatedAt: v.optional(v.number()) };

function usable(e: Event) {
  return e.status !== "rejected" && !e.reviewedDuplicateOf && !e.programmeStart && !e.programmePriceFloorAt &&
    !isReviewedVenueNotice(e.publicationReason) && (!e.reviewedSourceUpdate || e.reviewedSourceUpdate.text === programmeUpdateText) &&
    (!e.reviewedBy || e.reviewedBy === "service:cron" ||
      e.reviewedBy === "service:reviewed-source-start" && e.status === "approved" && e.timeStatus === "inferred") &&
    programmeAnnouncement(e);
}

async function withVenue(ctx: Reader, e: Event) {
  const room = sourceSpace(e);
  if (e.venueId && (!room || room === e.venue)) return e;
  const facts = programmeFacts(e);
  const fields = readEventEvidenceRecord(e.normalizedFieldsJson);
  let venue;
  if (room) {
    const resolution = await resolveVenueForWrite(ctx, room);
    if (resolution.canonicalVenueName !== room || !resolution.venueFields.venueId) return;
    venue = await ctx.db.get(resolution.venueFields.venueId);
  } else if (!e.venue?.trim() && fields.sourceAccountRole === "venue") {
    const candidates = await ctx.db.query("venues").withIndex("by_instagramHandle", q => q.eq("instagramHandle", facts.handle)).take(2);
    if (candidates.length === 1 && (!facts.proposedVenue ||
      [candidates[0].name, ...(candidates[0].aliases ?? [])].some(name =>
        toSearchableText(name) === toSearchableText(facts.proposedVenue)))) venue = candidates[0];
  } else if (e.venue && fields.venueEvidenceVerified === true &&
      toSearchableText(facts.proposedVenue) === toSearchableText(e.venue)) {
    // A newly registered venue or alias can resolve a previously held post.
    // Only the exact name or a curated alias is accepted here.
    const resolved = await resolveVenueForWrite(ctx, e.venue);
    if (!resolved.venueFields.venueId || resolved.excludedVenueClaim) return;
    venue = await ctx.db.get(resolved.venueFields.venueId);
    if (!venue || ![venue.name, ...(venue.aliases ?? [])].some(name =>
      toSearchableText(name) === toSearchableText(e.venue))) return;
  }
  if (!venue || !isVenuePublic(venue) || !venueRequiresPhysicalDetails(venue.category)) return;
  if (e.venueId && e.venueId !== venue._id && e.publicationState === "publishable") return;
  return { ...e, venue: venue.name, venueId: venue._id };
}

function stable(a: Event, b: Event) {
  const priority = (x: Event) => x.promotionTier ? 3 : x.reviewedBy ? 2 : x.reviewedSourceUpdate ? 1 : 0;
  return priority(b) - priority(a) || a._creationTime - b._creationTime || a._id.localeCompare(b._id);
}

function independentSlots(candidates: Event[], seed: Event, main: Event) {
  return candidates.some(other => other._id !== seed._id && other._id !== main._id &&
    !other.reviewedDuplicateOf && other.timeStatus === "confirmed" &&
    [seed, main].some(row => row.instagramPostId === other.instagramPostId &&
      other.time?.slice(0, 5) !== row.time?.slice(0, 5) && toSearchableText(other.title) === toSearchableText(row.title)));
}

// One explicit single-show bill may name both the branded party and its
// performer. Require the two names together in the promoter's own caption.
function brandedBill(seed: Event, a: Event, b: Event) {
  const [brand, act] = a.artists.length ? [b, a] : [a, b];
  if (brand.artists.length || !act.artists.length || brand.timeStatus !== "confirmed" ||
    readEventEvidenceRecord(seed.normalizedFieldsJson).splitEventTotal !== 1 ||
    [brand, act].some(e => e.time?.slice(0, 5) !== seed.time?.slice(0, 5) ||
      programmeFacts(e).handle !== programmeFacts(seed).handle)) return false;
  const key = (s: string) => toSearchableText(s).replace(/\s+/g, "");
  const name = key(brand.title), artist = key(act.title), quote = key(seed.sourceCaption ?? "");
  return name.length >= 9 && artist.length >= 6 && seed.artists.some(x => key(x) === artist) &&
    ["w", "with", "sa", "presents"].some(join => quote.includes(name + join + artist));
}

function upgradedNight(event: Event) {
  return event.reviewedSourceUpdate?.text === programmeUpdateText && event.eventType === "nightlife" &&
    event.timeStatus === "unknown" && !event.artists.length && /^[A-Za-z]+ Night at /u.test(event.title);
}

// Once the headliner and a branded party share one listing, a follow-up
// may use just the artist's name. Only accept an independently revalidated
// supporting announcement from the same account at the same start.
async function confirmedHeadliner(ctx: Reader, main: Event, seed: Event) {
  if (upgradedNight(main) && seed.venueId === main.venueId) {
    for (const ref of await programmeRefs(ctx, main) ?? []) {
      if (!ref.event || ref.confirmationOnly) continue;
      const source = await readProgrammeSource(ctx, main, ref);
      if (source && namedNightSlot(main, source.event) && samePerformance(source.event, seed)) return true;
    }
    return false;
  }
  if (main.artists.length || !seed.artists.length || main.reviewedSourceUpdate?.text !== programmeUpdateText ||
      main.timeStatus !== "confirmed" || seed.timeStatus !== "confirmed" ||
      main.time?.slice(0, 5) !== seed.time?.slice(0, 5) ||
      programmeFacts(main).handle !== programmeFacts(seed).handle) return false;
  const name = toSearchableText(seed.title);
  if (name.length < 6 || !seed.artists.some(artist => toSearchableText(artist) === name)) return false;
  const refs = await programmeRefs(ctx, main);
  if (!refs) return false;
  for (const ref of refs) {
    if (!ref.event || ref.confirmationOnly) continue;
    const source = await readProgrammeSource(ctx, main, ref);
    if (source && toSearchableText(source.event.title) === name &&
      source.event.time?.slice(0, 5) === main.time?.slice(0, 5) &&
      programmeFacts(source.event).handle === programmeFacts(seed).handle &&
      samePerformance(source.event, seed)) return true;
  }
  return false;
}

async function addressBill(ctx: Reader, item: Event) {
  const street = programmeStreet(item);
  if (!street) return;
  // Pay for this scan only for an exact street, city and start with no
  // registered venue. A truncated day cannot establish uniqueness.
  const day = await ctx.db.query("events").withIndex("by_publicationState_date", q =>
    q.eq("publicationState", "publishable").eq("date", item.date)).take(65);
  if (day.length > 64) return;
  const candidates = day.filter(e => e.time?.slice(0, 5) === item.time?.slice(0, 5) &&
    e.venueLocation && toSearchableText(e.venueLocation.split(",")[0]) === street);
  if (candidates.length !== 1 || !candidates[0].venueId || !usable(candidates[0])) return;
  const main = candidates[0];
  const venue = await ctx.db.get(main.venueId!);
  if (!venue || !isVenuePublic(venue) || !venueRequiresPhysicalDetails(venue.category) ||
      !venue.location || toSearchableText(venue.location.split(",")[0]) !== street) return;
  const refs = await programmeRefs(ctx, main);
  if (!refs) return;
  const others: Event[] = [];
  for (const ref of refs) {
    const proof = await readProgrammeSource(ctx, main, ref);
    if (!proof) return;
    if (!proof.amendment && !ref.confirmationOnly) others.push(proof.event);
  }
  return sameStreetProgramme(main, item, others) ? main : undefined;
}

async function plan(ctx: Reader, id: Id<"events">, expected?: number) {
  const original = await ctx.db.get(id);
  if (!original || expected !== undefined && original.updatedAt !== expected) return { outcome: "stale" };
  if (!usable(original)) return { outcome: "insufficient_evidence" };
  const resolved = await withVenue(ctx, original);
  const address = resolved ? undefined : await addressBill(ctx, original);
  const seed = address ? { ...original, venue: address.venue, venueId: address.venueId } : resolved;
  if (!seed?.venueId) return { outcome: "unknown_space" };
  const venueId = seed.venueId;
  const [publicRows, pending] = await Promise.all((["approved", "pending"] as const).map(status =>
    ctx.db.query("events").withIndex("by_venueId_status_date", q =>
      q.eq("venueId", venueId).eq("status", status).eq("date", seed.date)).take(17)));
  if (publicRows.length > 16 || pending.length > 16) return { outcome: "crowded_programme" };
  const matches: Event[] = [];
  for (const event of publicRows) {
    if (event.publicationState !== "publishable" || !usable(event)) continue;
    const singleNight = !address && !event.reviewedSourceUpdate && seed.status === "pending" &&
      pending.length === 1 && pending[0]._id === id && publicRows.length === 1 && namedNightSlot(event, seed);
    if (address ? event._id === address._id :
      event._id === id || singleNight || samePerformance(event, seed) || await confirmedHeadliner(ctx, event, seed)) matches.push(event);
  }
  matches.sort(stable);
  if (!matches.length) return { outcome: "no_published_match" };
  const main = matches[0];
  const fromPublic = main._id === seed._id;
  if (matches.length > 2 || matches.length === 2 && !fromPublic &&
    !samePerformance(matches[0], matches[1]) && !brandedBill(seed, matches[0], matches[1])) return { outcome: "competing_matches" };
  const extras = matches.slice(1);
  if (!fromPublic && !extras.some(x => x._id === id)) extras.push(seed);
  const pool = [...publicRows, ...pending];
  // A headline-only announcement can arrive before the poster proving
  // the branded bill. Flatten verified children in the same transaction
  // so every saved link still reaches the single public event in one hop.
  for (const row of [...extras]) {
    if (!row.reviewedSourceUpdate) continue;
    const refs = await programmeRefs(ctx, row);
    if (!refs?.length || refs.some(ref => !ref.occurrence || ref.confirmationOnly)) return { outcome: "linked_group" };
    for (const ref of refs) {
      const proof = await readProgrammeSource(ctx, row, ref);
      if (!proof) return { outcome: "stale_link" };
      if (!ref.event) continue;
      if (proof.event.reviewedSourceUpdate || !samePerformance(row, proof.event) ||
          extras.length >= PROGRAMME_LIMIT || extras.some(e => e._id === ref.event)) return { outcome: "linked_group" };
      extras.push(proof.event);
    }
  }
  for (const row of extras) {
    if (row.promotionTier || row.reviewedBy || row.reviewedAt || row.moderationNote ||
      row.programmeStart || independentSlots(pool, row, main)) return { outcome: "protected_or_separate_sessions" };
  }
  const existing = await programmeRefs(ctx, main);
  if (!existing) return { outcome: "changed_representative" };
  const linked: ProgrammeSource[] = [];
  for (const ref of existing) {
    const proof = await readProgrammeSource(ctx, main, ref);
    if (!proof) return { outcome: "stale_link" };
    linked.push(proof);
  }
  const attached = await attachedProgrammeSources(ctx, main);
  if (!attached) return { outcome: "source_limit" };
  for (const item of attached) {
    if (!linked.some(x => x.ref.occurrence === item.ref.occurrence)) linked.push(item);
  }
  for (const event of extras) {
    const ref = await programmeOrigin(ctx, event, main);
    if (!ref) return { outcome: "unverified_secondary" };
    linked.push({ event, ref });
    const supplements = await attachedProgrammeSources(ctx, event);
    if (!supplements) return { outcome: "source_limit" };
    if (ref.confirmationOnly && supplements.length) return { outcome: "linked_group" };
    for (const other of supplements) {
      linked.push({ event: other.event, ref: { ...other.ref, parent: event._id } });
    }
  }
  if (linked.length === existing.length) return { outcome: "unchanged" };
  if (linked.length > PROGRAMME_LIMIT || new Set([main, ...linked.map(s => s.event)].map(x => x.canonicalSourceUrl)).size !== linked.length + 1)
    return { outcome: "overlapping_sources" };
  if (!(await programmeOrigin(ctx, main)) || !(await isEventPubliclyVisible(ctx, main))) return { outcome: "unverified_primary" };
  linked.sort((a, b) => Date.parse(b.event.sourcePostedAt!) - Date.parse(a.event.sourcePostedAt!));
  const updated = combinedProgramme(main, linked);
  if (!extras.length && main.time === updated.time && main.ticketPrice === updated.ticketPrice &&
    main.artists.length === updated.artists.length && !existing.length) return { outcome: "no_additional_facts" };
  return { outcome: "match", payload: { main, extras, linked, updated } };
}

type Plan = NonNullable<Awaited<ReturnType<typeof plan>>["payload"]>;
export async function linkRestoredDay(ctx: MutationCtx, id: Id<"events">, target: Id<"events">) {
  const { payload } = await plan(ctx, id);
  if (!payload || payload.main._id !== target || payload.extras.length !== 1 || payload.extras[0]._id !== id) {
    throw new Error("The restored day has no single matching public programme.");
  }
  return persist(ctx, payload);
}

function summary(p: Plan) {
  return { main: p.main._id, time: p.updated.time, price: p.updated.ticketPrice, artists: p.updated.artists,
    represented: p.extras.map(x => x._id), sources: p.linked.length + 1 };
}

export const preview = internalQuery({
  args: input, returns: result,
  handler: async (ctx, args) => {
    const { outcome, payload } = await plan(ctx, args.id, args.expectedUpdatedAt);
    return payload ? { outcome, ...summary(payload) } : { outcome };
  },
});

export const reconcile = internalMutation({
  args: { ...input, checkNotices: v.optional(v.boolean()) }, returns: result,
  handler: async (ctx, args) => {
    const { outcome, payload } = await plan(ctx, args.id, args.expectedUpdatedAt);
    const result = payload ? await persist(ctx, payload) : { outcome };
    if (args.checkNotices && outcome !== "stale") {
      const published = await ctx.db.get(payload?.main._id ?? args.id);
      if (published?.status === "approved" && published.publicationState === "publishable" &&
          published.date >= getBelgradeDayKey() && usable(published)) await revisitNotices(ctx, published);
    }
    return result;
  },
});

async function persist(ctx: MutationCtx, payload: Plan) {
  const { main, extras, linked } = payload;
  const version = nextEventUpdatedAt(main.updatedAt);
  for (const event of extras) {
    const updatedAt = nextEventUpdatedAt(event.updatedAt);
    const source = linked.find(item => item.ref.event === event._id)!;
    source.ref.version = updatedAt;
    for (const extra of linked) if (extra.ref.parent === event._id) extra.ref.version = updatedAt;
    // The satisfied receipt still points at this row. Keep it as a hidden
    // representative so a sibling date can continue to prove its source.
    await ctx.db.patch(event._id, { ...beforeModerationStatusChange(event, "approved"),
      status: "approved", reviewedDuplicateOf: main._id, updatedAt });
    const bookmarks = await reassignSavedEventReferences(ctx, event._id, main._id);
    const hold = await ctx.db.query("automaticApprovalHolds").withIndex("by_event", q =>
      q.eq("eventId", event._id)).unique();
    if (hold && hold.status !== "resolved") await ctx.db.patch(hold._id, {
      status: "resolved", lastRepairReason: "represented_by_verified_programme",
      expectedUpdatedAt: updatedAt, leaseExpiresAt: undefined, leaseOwner: undefined, updatedAt: Date.now(),
    });
    await writeEventAuditLog(ctx, event._id, "programme_represented", {
      actor: PROGRAMME_ACTOR, patch: { main: main._id, priorStatus: event.status, updatedAt, bookmarks },
    });
  }
  const link = linked.find(s => s.amendment || s.event.time === payload.updated.time &&
    s.event.time !== main.time || s.event.ticketPrice && s.event.ticketPrice === payload.updated.ticketPrice &&
      main.ticketPrice !== payload.updated.ticketPrice) ?? linked[0];
  await ctx.db.patch(main._id, {
    updatedAt: version, reviewedSourceUpdate: {
      text: programmeUpdateText, sourceUrl: link.event.instagramPostUrl!, sourceEventId: link.event._id,
    },
    ...(main.directorySearchCredits?.revision === main.updatedAt
      ? { directorySearchCredits: { ...main.directorySearchCredits, revision: version } } : {}),
  });
  for (const table of ["eventDiscoveryLabels", "eventPerformerGenreResearch"] as const) {
    const entry = await ctx.db.query(table).withIndex("by_eventId", q => q.eq("eventId", main._id)).unique();
    if (entry?.eventUpdatedAt === main.updatedAt) await ctx.db.patch(entry._id, { eventUpdatedAt: version });
  }
  await writeEventAuditLog(ctx, main._id, "programme_reconciled", {
    actor: PROGRAMME_ACTOR, patch: { ...summary(payload), version, sources: linked.map(s => s.ref) },
  });
  await refreshEventPublicationStates(ctx, [main._id, ...extras.map(e => e._id)]);
  if ((await ctx.db.get(main._id))?.publicationState !== "publishable") throw new Error("Lost public representative");
  for (const other of extras) {
    if ((await ctx.db.get(other._id))?.publicationState !== "hidden") throw new Error("Duplicate remains visible");
  }
  return { ...summary(payload), outcome: "reconciled" };
}

type NoticeInput = { postId: Id<"scrapedPosts">; revision: number };
const noticeInput = { postId: v.id("scrapedPosts"), revision: v.number() };

async function noticeTarget(ctx: Reader, input: NoticeInput) {
  const post = await ctx.db.get(input.postId);
  if (!post?.caption || !post.handle || !post.postedAt || !post.canonicalSourceUrl ||
      post.handle !== post.username.toLowerCase().replace(/^@/, "") ||
      (post.sourceRevision ?? 1) !== input.revision || post.analysisRevision !== input.revision ||
      post.processingStatus !== "completed" || post.processingOutcome === "terminal_permanent_failure") return;
  const at = Date.parse(post.postedAt);
  const correction = post.analysisIsEvent === false && programmeAmendment(post.caption, at);
  const terminal = post.analysisIsEvent === true && post.processingOutcome === "terminal_canonical_duplicate";
  const reason = programmeNotice(post.caption) ?? (correction || terminal ? "programme_amendment" as const : undefined);
  if (!reason || !Number.isFinite(at) || at > Date.now() + 60_000) return;
  const day = getBelgradeDayKey(at);
  // The caption may repeat a date first without a year and later with one.
  // Use the extracted year only for venue supplements. The raw row, date
  // evidence and literal caption must independently agree on the day below.
  const printed = terminal && reason === "programme_amendment"
    ? readEventEvidenceRecord(post.analysisResultJson).date : undefined;
  const anchor = typeof printed === "string" && /^20\d\d-\d\d-\d\d$/.test(printed) ? printed : day;
  const dates = programmeDates(post.caption, Number(anchor.slice(0, 4)));
  if (dates.size !== 1) return;
  let [date] = dates;
  if (date < day && day.slice(5, 7) === "12" && date.slice(5, 7) === "01" && !/\b20\d\d\b/.test(post.caption)) {
    date = (Number(day.slice(0, 4)) + 1) + date.slice(4);
  }
  if (date < day || date < getBelgradeDayKey()) return;
  const venues = await ctx.db.query("venues").withIndex("by_instagramHandle", q =>
    q.eq("instagramHandle", post.handle)).take(2);
  if (venues.length > 1) return;
  const owner = venues[0];
  if (terminal && !owner) return;
  const space = namedProgrammeSpace({ handle: post.handle, caption: post.caption, claim: owner?.name ?? "" });
  let scope = owner?._id;
  if (space && space !== owner?.name) {
    const location = await resolveVenueForWrite(ctx, space);
    if (location.canonicalVenueName !== space || !location.venueFields.venueId) return;
    scope = location.venueFields.venueId;
  }
  const rows = scope ? await ctx.db.query("events").withIndex("by_venueId_status_date", q =>
    q.eq("venueId", scope!).eq("status", "approved").eq("date", date)).take(25) :
    await ctx.db.query("events").withIndex("by_publicationState_date", q =>
      q.eq("publicationState", "publishable").eq("date", date)).take(97);
  if (rows.length > (scope ? 24 : 96)) return;
  const available = rows.filter(row => row.publicationState === "publishable" && !row.reviewedDuplicateOf &&
    row.status === "approved" && row.venueId && (row.venueId === owner?._id || programmeFacts(row).handle === post.handle) &&
    row.instagramPostId !== post.postId);
  const candidates = [];
  for (const row of available) {
    if (terminal && reason === "programme_amendment") {
      if (row.venueId === owner?._id && terminalSupplement(row, post)) candidates.push(row);
    } else {
      const display = upgradedNight(row) ? await reconciledDisplay(ctx, row) : row;
      if (noticeIdentifies(display, post.caption)) candidates.push(row);
    }
    if (candidates.length > 1) return;
  }
  if (candidates.length !== 1) return;
  const event = candidates[0];
  const place = await ctx.db.get(event.venueId!);
  if (!place || !isVenuePublic(place) || !venueRequiresPhysicalDetails(place.category) ||
    !usable(event) || !(await programmeOrigin(ctx, event)) || !(await isEventPubliclyVisible(ctx, event))) return;
  if (place._id !== owner?._id && space !== place.name && !toSearchableText(post.caption).includes(toSearchableText(place.name)) &&
    !place.aliases?.some(name => name.length >= 5 && toSearchableText(post.caption!).includes(toSearchableText(name)))) return;
  const refs = await programmeRefs(ctx, event);
  if (!refs || !(Date.parse(event.sourcePostedAt!) < at) || refs.some(ref => ref.post === post._id)) return;
  const linked: ProgrammeSource[] = [];
  for (const ref of refs) {
    const proof = await readProgrammeSource(ctx, event, ref);
    if (!proof || (reason !== "programme_amendment" && !(Date.parse(proof.event.sourcePostedAt!) < at))) return;
    linked.push(proof);
  }
  const attached = await attachedProgrammeSources(ctx, event);
  if (!attached) return;
  for (const item of attached) {
    if (reason !== "programme_amendment" && !(Date.parse(item.event.sourcePostedAt!) < at)) return;
    if (!linked.some(x => x.ref.occurrence === item.ref.occurrence)) linked.push(item);
  }
  if (reason === "programme_amendment") {
    if (linked.length >= PROGRAMME_LIMIT) return;
    const source = await readProgrammeSource(ctx, event, { post: post._id, revision: input.revision,
      fingerprint: buildInstagramSourceOccurrenceFingerprint(post) });
    if (!source?.amendment || linked.some(s => s.ref.post === post._id ||
        s.event.canonicalSourceUrl === post.canonicalSourceUrl || Date.parse(s.event.sourcePostedAt!) === at)) return;
    const previous = combinedProgramme(event, linked);
    linked.unshift(source);
    linked.sort((a, b) => Date.parse(b.event.sourcePostedAt!) - Date.parse(a.event.sourcePostedAt!));
    const updated = combinedProgramme(event, linked);
    if (previous.time === updated.time && previous.ticketPrice === updated.ticketPrice &&
        previous.artists.length === updated.artists.length) return;
  }
  return { event, reason, post, linked };
}

export const previewNotice = internalQuery({
  args: noticeInput, returns: result,
  handler: async (ctx, args) => {
    const match = await noticeTarget(ctx, args);
    return match ? { outcome: match.reason, main: match.event._id } : { outcome: "no_unique_notice" };
  },
});

export const handleNotice = internalMutation({
  args: noticeInput, returns: result,
  handler: async (ctx, args) => {
    const target = await noticeTarget(ctx, args);
    if (!target) return { outcome: "no_unique_notice" };
    const { event, reason, post } = target;
    if (reason === "programme_amendment") {
      return persist(ctx, { main: event, extras: [], linked: target.linked, updated: combinedProgramme(event, target.linked) });
    }
    await ctx.db.patch(event._id, {
      publicationState: "hidden", publicationReason: reason, publicationPolicyVersion: PUBLICATION_POLICY_VERSION,
      publicationEvaluatedAt: Date.now(), updatedAt: nextEventUpdatedAt(event.updatedAt),
    });
    await writeEventAuditLog(ctx, event._id, "programme_notice", {
      actor: PROGRAMME_ACTOR, patch: { ...args, reason, url: post.canonicalSourceUrl,
        postedAt: post.postedAt, previous: event.publicationReason, priorVersion: event.updatedAt },
    });
    if (await isEventPubliclyVisible(ctx, (await ctx.db.get(event._id))!)) throw new Error("Notice did not hide event");
    return { outcome: reason, main: event._id };
  },
});

const reconcileRef = "internal/programmeSync:reconcile" as unknown as FunctionReference<"mutation", "internal", { id: Id<"events">; checkNotices: boolean }>;
const noticeRef = "internal/programmeSync:handleNotice" as unknown as FunctionReference<"mutation", "internal", NoticeInput>;
const pageRef = "internal/programmeSync:processPost" as unknown as FunctionReference<"mutation", "internal", NoticeInput & { cursor?: string }>;

// A correction may finish extraction before the original announcement. Only
// check the two accounts already authorized for this event, off the read path.
// handleNotice rechecks revision, scope, ambiguity and chronology at write time.
async function revisitNotices(ctx: MutationCtx, event: Event) {
  const since = Date.parse(event.sourcePostedAt ?? "");
  if (!Number.isFinite(since)) return;
  const handles = new Set([programmeFacts(event).handle, event.venueInstagramHandle]);
  const display = upgradedNight(event) ? await reconciledDisplay(ctx, event) : event;
  const candidates: Doc<"scrapedPosts">[] = [];
  for (const handle of handles) {
    if (!handle) continue;
    const posts = await ctx.db.query("scrapedPosts").withIndex("by_handle_postedAtMs", q =>
      q.eq("handle", handle).gt("postedAtMs", since)).order("desc").take(6);
    for (const post of posts) {
      if (!post.caption || !post.postedAt || post.processingStatus !== "completed" ||
          (post.sourceRevision ?? 1) !== post.analysisRevision ||
          !(noticeIdentifies(display, post.caption) || terminalSupplement(event, post))) continue;
      candidates.push(post);
    }
  }
  candidates.sort((a, b) => Date.parse(b.postedAt!) - Date.parse(a.postedAt!));
  for (const [index, post] of candidates.entries()) {
    await ctx.scheduler.runAfter(index * 200, noticeRef, { postId: post._id, revision: post.sourceRevision ?? 1 });
  }
}

// Triggered from the processing fence. Use small retriable transactions, one
// per event, rather than periodically loading the entire moderation queue.
export const processPost = internalMutation({
  args: { ...noticeInput, cursor: v.optional(v.string()) }, returns: v.number(),
  handler: async (ctx, { postId, revision, cursor }) => {
    const post = await ctx.db.get(postId);
    if (!post || (post.sourceRevision ?? 1) !== revision || post.analysisRevision !== revision) return 0;
    if (programmeNotice(post.caption ?? "") || (post.analysisIsEvent === false && programmeAmendment(post.caption ?? "", 0)) ||
        post.analysisIsEvent === true && post.processingOutcome === "terminal_canonical_duplicate") {
      await ctx.scheduler.runAfter(0, noticeRef, { postId, revision });
      return 1;
    }
    if (post.analysisIsEvent !== true) return 0;
    const page = await ctx.db.query("sourceOccurrences").withIndex("by_document_occurrence", q =>
      q.eq("sourceDocumentId", postId)).paginate({ cursor: cursor ?? null, numItems: 8 });
    const ids = new Set<Id<"events">>();
    for (const row of page.page) {
      if (row.state === "satisfied" && row.sourceRevision === revision && row.canonicalEventId) ids.add(row.canonicalEventId);
    }
    let delay = 0;
    for (const id of ids) {
      await ctx.scheduler.runAfter(delay, reconcileRef, { id, checkNotices: true });
      delay += 100;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(delay, pageRef, { postId, revision, cursor: page.continueCursor });
    return ids.size;
  },
});
