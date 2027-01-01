import { ConvexHttpClient } from "convex/browser";
import type { FunctionReference } from "convex/server";
import { getCalendarConvexUrl } from "@/lib/events/calendar-convex-url";
import { fetchPublicQuery, runPublicEventRead } from "@/lib/events/public-query-limit";
import {
  createPublicEventPostHandler,
  type PublicEventPostRecord,
  type PublicEventPostSourceRecord,
} from "@/lib/events/public-event-post";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const getPublicApprovedEventQuery =
  "events:getPublicApprovedEvent" as unknown as FunctionReference<"query">;
const getManyScrapedPostsByHandleAndPostRefsQuery =
  "scrapedPosts:getManyByHandleAndPostRefs" as unknown as FunctionReference<"query">;

type RouteContext = {
  params: Promise<{ eventId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  let convex: ConvexHttpClient | undefined;
  function getClient(): ConvexHttpClient {
    if (!convex) {
      const convexUrl = getCalendarConvexUrl();
      if (!convexUrl) throw new Error("Public data is not configured.");
      convex = new ConvexHttpClient(convexUrl, { fetch: fetchPublicQuery });
    }
    return convex;
  }

  return createPublicEventPostHandler({
    loadEvent: (eventId) => runPublicEventRead<PublicEventPostRecord | null>(
      () => getClient().query(getPublicApprovedEventQuery, { id: eventId }), true,
    ),
    loadSourcePost: async (ref) => {
      const posts = await runPublicEventRead<Array<PublicEventPostSourceRecord | null>>(
        () => getClient().query(getManyScrapedPostsByHandleAndPostRefsQuery, { refs: [ref] }), true,
      );
      return posts[0] ?? null;
    },
  })(request, context);
}
