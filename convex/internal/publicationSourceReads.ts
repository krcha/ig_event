import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { SourceReceiptReads } from "../repositories/sourceOccurrenceProvenance";

export type PublicationSourceCache = {
  receipts: SourceReceiptReads;
  posts: Map<string, Promise<Doc<"scrapedPosts">[]>>;
  representatives: Map<Id<"events">, Promise<Doc<"events"> | null>>;
};

export function loadPublicationSourcePosts(
  ctx: Pick<QueryCtx, "db">,
  handle: string,
  postId: string,
  cache?: PublicationSourceCache,
) {
  const key = JSON.stringify([handle, postId]);
  const existing = cache?.posts.get(key);
  if (existing) return existing;
  const pending = ctx.db.query("scrapedPosts")
    .withIndex("by_handle_postId", q => q.eq("handle", handle).eq("postId", postId))
    .take(2);
  cache?.posts.set(key, pending);
  return pending;
}

export function loadPublicationRepresentative(
  ctx: Pick<QueryCtx, "db">,
  id: Id<"events">,
  cache?: PublicationSourceCache,
) {
  const existing = cache?.representatives.get(id);
  if (existing) return existing;
  const pending = ctx.db.get(id);
  cache?.representatives.set(id, pending);
  return pending;
}
