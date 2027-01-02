import { cronJobs } from "convex/server";
import type { FunctionReference } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.hourly("recheck approved publication evidence", { minuteUTC: 37 }, internal.internal.publicationRecheck.sweep, {});

crons.interval(
  "delete expired events",
  {
    minutes: 5,
  },
  internal.maintenance.deleteExpiredEventsUntilDone,
  {
    batchSize: 1,
    maxBatches: 5,
    scheduledAudit: true,
  },
);

crons.hourly(
  "cleanup ingestion artifacts",
  {
    minuteUTC: 7,
  },
  internal.maintenance.cleanupIngestionArtifactsUntilDone,
  {
    batchSize: 25,
    maxBatches: 2,
  },
);

crons.interval(
  "cleanup orphaned media assets",
  {
    minutes: 15,
  },
  internal.maintenance.cleanupOrphanedMediaAssetsUntilDone,
  {
    batchSize: 5,
    maxBatches: 5,
  },
);

const automaticUniqueSweep =
  "internal/automaticUniqueApproval:sweepUntilDone" as unknown as FunctionReference<
    "action",
    "internal",
    { maxPages?: number }
  >;
crons.interval(
  "approve server-verified unique events",
  { minutes: 1 },
  automaticUniqueSweep,
  { maxPages: 15 },
);

crons.interval(
  "recover automatic moderation evidence",
  { minutes: 5 },
  "internal/autonomousModerationExecutor:advance" as unknown as FunctionReference<"action", "internal", Record<string, never>>,
  {},
);

crons.interval(
  "enrich upcoming event discovery",
  { minutes: 10 },
  internal.internal.eventDiscoveryExecutor.advance,
  {},
);

crons.daily("cleanup visitor analytics", { hourUTC: 3, minuteUTC: 23 }, internal.analytics.cleanup, {});

export default crons;
