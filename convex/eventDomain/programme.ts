import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { matchingStart } from "../../lib/events/programme-review";
import { programmeUpdateText } from "../../lib/events/programme-reconciliation";
import { reconciledDisplay } from "./programmeSources";

type Event = Doc<"events">;

export function currentPoster(post: Doc<"scrapedPosts"> | null, row: Event) {
  return post && post.handle === row.venueInstagramHandle && post.postId === row.instagramPostId &&
    post.canonicalSourceUrl === row.canonicalSourceUrl && post.processingStatus === "completed" &&
    post.analysisRevision === (post.sourceRevision ?? 1) && post.analysisContractVersion === "event_evidence_v2" &&
    post.caption?.trim() === row.sourceCaption?.trim() && post.analysisResultJson === row.rawExtractionJson;
}

export async function programmeDisplay(ctx: QueryCtx, row: Event): Promise<Event> {
  if (row.reviewedSourceUpdate?.text === programmeUpdateText) return reconciledDisplay(ctx, row);
  const proof = row.programmeStart;
  if (!proof || proof.eventVersion !== row.updatedAt) return row;
  const [support, post] = await Promise.all([ctx.db.get(proof.supportingId), ctx.db.get(proof.postId)]);
  if (!support || !post || support.updatedAt !== proof.supportingVersion ||
      (post.sourceRevision ?? 1) !== proof.revision || !currentPoster(post, support) ||
      !matchingStart(row, support) || !support.instagramPostUrl) return row;
  const time = support.time!.slice(0, 5);
  return {
    ...row, time, timeSource: support.timeSource, timeEvidenceText: support.timeEvidenceText,
    ...(proof.includePrice && !row.ticketPrice && support.ticketPrice ? { ticketPrice: support.ticketPrice } : {}),
    timeConfidence: support.timeConfidence, timeStatus: "confirmed", timeEvidenceKind: "start_time_stated",
    reviewedSourceUpdate: { sourceEventId: support._id, sourceUrl: support.instagramPostUrl,
      text: "Start confirmed by the venue at " + time + "." },
  };
}
