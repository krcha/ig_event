import { applyScreenings, previewScreenings } from "./internal/eventRepairs/reviewedCityScreenings";
import type { Doc } from "./_generated/dataModel";
import { prepareUpcomingVenueRepair, persistUpcomingVenueRepair } from "./internal/eventRepairs/upcomingVenueRepairs";
import { withNovember2026ReadCache } from "./internal/eventRepairs/reviewedNovember2026Repairs";
import { v } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { reassignSavedEventReferences, writeEventAuditLog } from "./eventDomain/persistence";
import { evaluateEventPublication, isEventPubliclyVisible, refreshEventPublicationStates } from "./publicationPolicy";
import { nextEventUpdatedAt } from "../lib/events/event-update-precondition";
import { getBelgradeDayKey } from "../lib/pipeline/belgrade-day-key";
import { sha256Hex } from "../lib/domain/reconciliation/evidence-digest";

// Each reviewed pair binds both event revisions, both posts, date and decision.
// No ingestion path can add pairs or suppress arbitrary matching titles.
const reviewed = new Set([
  // January 16. The promoter calendar and lineup slide are both covered by the CK13 venue post.
  "68d5e19c00a1ab49d22eb5dda131dd6054e5450c62af1f201023e4113b1ef9f6",
  "13e8450b413257ea647cbe0cfb4e7bf4fa9617de6bec42709fa1d6fc6049f861",
  "454ef4a431dcb81f5b3a93cb2781a1cc686b7df025b6423b49765e9ede9403d5", // 2026-12-19 DgXzO83KfuU -> DhBXjYtKW_5
  "1a6b129113828e117e91bc8b83797da0b6450648132f2ded6378add64bf7bdc9", // 2026-12-19 DgaogywAA7D -> Dg7Lpwxtzuc
  "067b6e8ff83ac68f586d4b8bb47742f09f029c79b72fec212cffeb28b9c99fa2", // 2026-12-19 Dg-jygsAdZB -> DhBZPbpDeVT
  "42d5ad196e80199a2ca358d679ca1352b38d2ce538429d5c65a90e5a9245da05", // 2026-12-20 Dgj9ZitBQmC -> DgNxVvTN2_C
  "f8f8a7c695e1e3406c605aa0dd1461b8978ccbd19cfb6f48756ee908505f165e", // 2026-12-22 Dg409LntqCw -> Dg-oJlYtcUW
  "de8a8b56268ee004646351da1fd0a0ab757014acbd23ffd367c6a7f43dfbb478", // 2026-12-24 DhF42Hinvao -> DgNQlaxt5gj
  "eb6b87d76cba0d0ec5d24d9e85e72e439bcd47c54e8693c6d48dca326d2907f0", // 2026-12-25 DfSYBRBMsMA -> Dfg-AjZMQ6F
  "4731ea2f357e770d0cb78f9b06ed2dcfd7291acea67c6c0206978bc0e4a2982f", // 2026-12-25 Dfz8_H8qIDs -> DhF9UcEo_0M
  "181a6f7d8f893c16d488dfccbae17ce86aca0a98b7654e5a056c1a8a39f477cc", // 2026-12-25 Dfw_jfIMp5q -> DfrdIfLRl2P
  "9bf0dafe382baf6a607f9da66fddb83f27151f2c599c1ba6e313d679ed374c81", // 2026-12-25 DgYFjCMI5B4 -> DgaldQlC02n
  "a4367984d586d3ba8a514ede96ed620301c30aba3ddecda0e493778765055bb2", // 2026-12-25 DgXUZOCo5IZ -> DhF9UcEo_0M
  "7b1e1dd21e4d029c4bc3bcb5d7dd522a28392f3637b3b02f9a3e95f481a6f102", // 2026-12-26 DfSYBRBMsMA -> Dfg-OgmsotJ
  "870e8328e28ef1c338a51ce4957d4b891dfacd1e8bafc307c96bbef3e4054e6f", // 2026-12-26 Dfz8_H8qIDs -> DhF9UcEo_0M
  "70932fb676a87a604df3e73bfc491e543be3b5685d9d9ee7348f9bdc8240c808", // 2026-12-26 DgX_4yjl-y7 -> DhDxcfNtC8p
  "a77564837c61d1018925076635cf1e5fd785ebe409e0b270c38a3ced1ed21401", // 2026-12-26 DgYBTl-kclA -> DhDxcfNtC8p
  "1f6ed8c7d20263d0af385b7ef3c87e2ce1e310ae2577b22670a491af18236e49", // 2026-12-26 DgXkOm4tS-J -> DhDxcfNtC8p
  "238a0cbef1bac02d278e3ec79e35c633cf04c322878977a278693896ae8a4be9", // 2026-12-26 DgiLMSftjBw -> DfSQHsRseHv
  "6a4ba9acb14eec2371276de6c8d6442fd0ad5667bafbf88bacab0815467bd07a", // 2026-12-26 Dge-lgciCZi -> DgK37_TIcpw
  "b759b548c1496626fa327cd630f6f23cc31ace92b98c9d5a471e764561e41ee3", // 2026-12-26 DhF1R44haIt -> DhF29UTBMXH
  "bae81cab1cc7d7fc32b774b268d0ce7c5d07047263d0ea201b5066e257635e61", // 2026-12-27 Dfz8_H8qIDs -> DhF9UcEo_0M
  "e2f664bcae71c7ac1656ad5744e886115afb4b99306e4386434e5c6a1d1e2119", // 2026-12-27 DgiLMSftjBw -> DfSQHsRseHv
  "2e15bbb510620e9ebabeb8d44aee59f8d9d5df397a26cdab0dfbb4dac62c1e20", // 2026-12-27 DhBL_lWtVK5 -> DgFWq4ZgHzO
  "e26f0b279a69aa732215711256c3a125c50f19a41895a4a9e6de6d7b875fd2e5", // 2026-12-28 DfSYBRBMsMA -> Dfg-oOtsPpF
  "47dbbbeeabce3a13975281a7f0de9a9644d479ad934e1e2b76efedf40a66d948", // 2026-12-28 Dgc8O7Iiif- -> DgFoGJYMP5Y
  "c3d7195e4926e0c393562d05a7eb41f6bcaa86d6991a6057e5f2b8addcdf1194", // 2026-12-29 DfSYBRBMsMA -> Dfg-0STMR-j
  "af74a6c0218ec4545c83d6de159ef16bc7e58e1c9ade4b4c07b4c0cd1eb0bb1b", // 2026-12-29 Dgc8O7Iiif- -> DgFoGJYMP5Y
  "fbefbf1dfbe6b5f6c9cbd899ee4d9c229c344255a0ae07d0d16433a6065f7f81", // 2026-12-31 DffZU9bRlMC -> DffZliAR7Qe
  "261ae9f438a4942ffa96d3d894af3140ce4f2a2f194b5b4f8e553c371da9ff05", // 2026-12-31 DgKzU32D1Lm -> Df4zmxBBcF3
  "09176765feaafe86c4a58713bbcbcb038220d03080473383d5c41b97fdc1a86a", // 2026-12-31 DgKvDgToT3L -> DgPkjGZoBA2
  "69146e1c71b9fa26aad797697f394979928baa5790953a88c7f0265f9307bbaf", // 2027-01-01 DfhEjFLsqpD -> DfVMAjYMRLd
  "e369d6294ff26fc2c3c7a79ae088a2fdef341340a26be32d0b25ce19b5d5a15b", // 2027-01-02 DfSYBRBMsMA -> Df-MlFism2Z
  "47b3f5910973de3427bcbeaec94bce42111736be4da640627c258640bbe419f3", // 2027-01-22 DfZjaFegbnD -> Df5Ly0pAF9K
  "ebff6d7f5194d7a2de48f29a65ac95b03205c89ed3738bc65d0af7c1ca238404", // 2026-12-23 DhAe56pNW3N -> Dg409LntqCw
]);

const pair = v.object({
  held: v.id("events"), main: v.id("events"), hv: v.number(), mv: v.number(),
  hpost: v.string(), mpost: v.string(), day: v.string(), note: v.string(),
});
type Pair = typeof pair.type;
async function check(ctx: QueryCtx, p: Pair) {
  const key = sha256Hex(JSON.stringify([p.held, p.main, p.hv, p.mv, p.hpost, p.mpost, p.day, p.note]));
  if (!reviewed.has(key)) throw new Error("Unreviewed pair.");
  const [main, held] = await Promise.all([ctx.db.get(p.main), ctx.db.get(p.held)]);
  if (!main || !held || main._id === held._id || main.updatedAt !== p.mv || held.updatedAt !== p.hv ||
      main.status !== "approved" || held.status !== "approved" || main.publicationState !== "publishable" ||
      held.publicationState !== "pending_verification" || held.reviewedDuplicateOf || main.reviewedDuplicateOf ||
      !main.venueId || (held.venueId && held.venueId !== main.venueId) || held.programmeStart ||
      held.reviewedSourceUpdate || main.date !== p.day || held.date !== p.day || p.day < getBelgradeDayKey() ||
      held.canonicalSourceUrl !== "https://www.instagram.com/p/" + p.hpost + "/" ||
      main.canonicalSourceUrl !== "https://www.instagram.com/p/" + p.mpost + "/" ||
      p.hpost === p.mpost || !(await isEventPubliclyVisible(ctx, main)) ||
      (await evaluateEventPublication(ctx, main)).state !== "publishable" ||
      await isEventPubliclyVisible(ctx, held)) throw new Error("Reviewed programme has changed.");
  return { key, main, held };
}

export const preview = internalQuery({
  args: { pair },
  handler: async (ctx, args) => {
    const { main, held, key } = await check(ctx, args.pair);
    return { key, main: main.title, held: held.title, venue: main.venue, date: main.date };
  },
});

export const apply = internalMutation({
  args: { pair, reviewDigest: v.string() },
  handler: async (ctx, args) => {
    const { main, held, key } = await check(ctx, args.pair);
    if (key !== args.reviewDigest) throw new Error("Preview mismatch.");
    const saved = await reassignSavedEventReferences(ctx, held._id, main._id);
    await ctx.db.patch(held._id, {
      reviewedDuplicateOf: main._id, updatedAt: nextEventUpdatedAt(held.updatedAt),
    });
    await refreshEventPublicationStates(ctx, [held._id]);
    const after = await ctx.db.get(held._id);
    if (!after || after.publicationState !== "hidden" || after.reviewedDuplicateOf !== main._id ||
        await isEventPubliclyVisible(ctx, after) || !(await isEventPubliclyVisible(ctx, main))) {
      throw new Error("Programme status did not match the review.");
    }
    for (const e of [main, held]) {
      await writeEventAuditLog(ctx, e._id, "reviewed_held_duplicate", {
        actor: "internal:programme-review", note: args.pair.note,
        patch: { ...args.pair, saved, key },
      });
    }
    return { main: main._id, held: held._id, saved };
  },
});

// These verified pairs include bilingual schedules, separate slides of one
// carousel, and a promoter supplement to a venue's own announcement. Bind the
// decision to immutable source evidence so an intervening venue rebind is safe.
const programmeEvidence = new Set([
  // Two January 23 teasers from the same promoter. The full Move Your Way
  // announcement identifies Dorćol Platz, start and lineup for this edition.
  "dad70fafb4194402c650d32034d3b16c9b74852a016aff8e73f1707a89a21308",
  "c53b8d8e9f8569585b951a84eb2c03d46faaf806650c91670f49da205f8dca28",
  "e757042ade6d9d3eccf5c1275034fd43c646514c0cfa60ba0c0e9da80738d947", // Vespa Fest, Dolce Vita closing night with DJ Djanluka, 21:00.
  "016bdc0492caa2e71c03ed34a100d9719f146305ded7e73962779863598aaff0", // Gastrošor schedule confirms Dolce Vita, Vespa Bar, free entry, 21:00.
  "d351ac404f513dc8396a1b9e22275e4a60550c26b014d414346aadf3db086b49", // KULT owner lineup includes Mihai Popoviciu, also in the Grotto ticket giveaway.
  "35270d1609e2cd3b95584f6dc7bffb42bb4e12aef7b364700f38c2e1247ab7cd", // Lovefest at Beogradsko brodogradilište with Chris Stassy, 14:00.
  "7b74f984b5cf219273818c99700f0ec89b5be2a04f1662945623f1f8dfb9d463", // Chris Stassy teaser from the same Lovefest account for January 16.
  "ac8cba6ce6981c34c2023c6a5dc670f0b0c217b3a07376f9190d066b71dd84d1", // Zona Komfora with Nenad Barić Beli at Svaštara at 19:00, 1000 RSD.
  "c0e9e3f5201bab4fc07811fea4e2147d15c08febebb89c5ba4f1f547a4417301", // Bilingual announcement of Senjak tennis school at Match and Play, January 15.
  "80999fc3324bb8745045486685d6f58d536a0f3fa681150f9732cf0ce6a7b786", // AFTER АФТЕР at Be-Ge Teatar on January 18, 20:00.
  "358e511636856508caa6889fc94db31e0bf3338256d9aacc2370bf00aff8607d", // BEGE FANT on the Prošlost stage at 22:00, separate from the Budućnost stage.
]);
const programmePair = {
  primary: v.id("events"), secondary: v.id("events"),
  primaryVersion: v.number(), secondaryVersion: v.number(),
};
function occurrenceEvidence(e: Doc<"events">) {
  return [e._id, e.canonicalSourceUrl, e.date, e.time, e.title, e.artists, e.sourceOccurrenceKey, e.sourceCaption];
}

export const reconcileProgramme = internalMutation({
  args: { ...programmePair, digest: v.string(), apply: v.boolean() },
  handler: async (ctx, args) => {
    const [main, other] = await Promise.all([ctx.db.get(args.primary), ctx.db.get(args.secondary)]);
    if (!main || !other || main.updatedAt !== args.primaryVersion || other.updatedAt !== args.secondaryVersion ||
        main.date !== other.date || main.date < getBelgradeDayKey() ||
        main.reviewedDuplicateOf || main.programmeStart || other.programmeStart || other.reviewedSourceUpdate ||
        (main.venueId && other.venueId && main.venueId !== other.venueId) ||
        [main, other].some(e => e.status !== "approved" || e.sourceConflictFields?.length ||
          e.reviewedBy || e.reviewedAt || e.moderationNote || e.promotionTier)) {
      throw new Error("Changed programme or existing review.");
    }
    const digest = sha256Hex(JSON.stringify([occurrenceEvidence(other), occurrenceEvidence(main)]));
    if (digest !== args.digest || !programmeEvidence.has(digest)) throw new Error("Unverified programme pair.");
    if (other.reviewedDuplicateOf === main._id && other.publicationState === "hidden" &&
        main.publicationState === "publishable") return { state: "already_applied" };
    if (other.reviewedDuplicateOf) throw new Error("Already linked to another listing.");
    const free = !main.ticketPrice && other.ticketPrice === "Ulaz slobodan" &&
      other.sourceCaption?.includes("Ulaz slobodan.") && other.time === main.time &&
      other.artists.some(artist => main.artists.includes(artist));
    if (!args.apply) return { state: "preview", digest, date: main.date, title: main.title, free: !!free };
    const actor = "internal:programme-review";
    await ctx.db.patch(other._id, { reviewedDuplicateOf: main._id, updatedAt: nextEventUpdatedAt(other.updatedAt) });
    await refreshEventPublicationStates(ctx, [other._id]);
    if (!main.venueId) {
      // The unbound duplicate no longer blocks its own primary. If the
      // primary fails any source or uniqueness check the whole pair rolls back.
      const prepared = await prepareUpcomingVenueRepair(withNovember2026ReadCache(ctx), {
        id: main._id, expectedUpdatedAt: main.updatedAt,
      });
      await persistUpcomingVenueRepair(ctx, prepared, actor);
    } else if (free && other.canonicalSourceUrl && !main.reviewedSourceUpdate) {
      await ctx.db.patch(main._id, { updatedAt: nextEventUpdatedAt(main.updatedAt),
        ticketPrice: other.ticketPrice, reviewedSourceUpdate: {
          sourceEventId: other._id, sourceUrl: other.canonicalSourceUrl, text: "Ulaz slobodan.",
        } });
    }
    await refreshEventPublicationStates(ctx, [main._id]);
    const primary = await ctx.db.get(main._id);
    if (!primary || primary.publicationState !== "publishable" || !primary.venueId ||
        (other.venueId && other.venueId !== primary.venueId) ||
        !(await isEventPubliclyVisible(ctx, primary)) ||
        (await evaluateEventPublication(ctx, primary)).state !== "publishable" ||
        (await ctx.db.get(other._id))?.publicationState !== "hidden") {
      throw new Error("The programme cannot be represented by one public listing.");
    }
    const saved = await reassignSavedEventReferences(ctx, other._id, main._id);
    for (const e of [main, other]) {
      await writeEventAuditLog(ctx, e._id, "reviewed_held_duplicate", {
        actor, patch: { ...args, saved, priceSource: free ? other.canonicalSourceUrl : null },
      });
    }
    return { state: "linked", title: primary.title, venue: primary.venue, saved };
  },
});

export const previewCityScreenings = internalQuery({ args: {}, handler: previewScreenings });
export const applyCityScreenings = internalMutation({
  args: { expectedContextSha256: v.string() },
  handler: applyScreenings,
});
