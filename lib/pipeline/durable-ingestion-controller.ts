export const DURABLE_INGESTION_CONCURRENCY = 6;
export const DURABLE_INGESTION_CANARY_SOURCE_RESULTS_LIMIT = 4;
export const DURABLE_INGESTION_SOURCE_RESULTS_LIMIT = 6;
export const DURABLE_INGESTION_COST_PER_PROFILE_MICROS = 10_000;
export const DURABLE_INGESTION_CANARY_SIZE = 16;
export const DURABLE_INGESTION_FULL_PROFILE_BUDGET_MICROS = 10_000_000;

export type DurableIngestionMode = "canary" | "catch_up" | "daily";
export type DurablePinnedPostPolicy = "exclude_all" | "include_recent";

export type DurableFetchFence = { runId: string; receiptId: string; workerId: string };

export function ownsActiveFetchReceipt(
  run: { _id: string; status: string },
  receipt: { _id: string; runId: string; status: string; leaseOwner?: string; leaseExpiresAt?: number },
  fence: DurableFetchFence,
  now: number,
): boolean {
  return run._id === fence.runId && receipt._id === fence.receiptId &&
    (run.status === "queued" || run.status === "running") &&
    receipt.runId === fence.runId && receipt.status === "running" &&
    receipt.leaseOwner === fence.workerId && (receipt.leaseExpiresAt ?? 0) > now;
}

export type DurableIngestionControls = {
  resultsLimit: 4 | 6;
  daysBack?: 1;
  skipPinnedPosts: boolean;
  pinnedPostPolicy: DurablePinnedPostPolicy;
  concurrency: 6;
  costPerProfileMicros: 10_000;
  budgetMicros: number;
  ignoreCheckpoint: boolean;
  ignoreCooldown: boolean;
};

export function durableControlsFor(mode: DurableIngestionMode): DurableIngestionControls {
  if (mode === "canary") {
    return {
      resultsLimit: DURABLE_INGESTION_CANARY_SOURCE_RESULTS_LIMIT,
      daysBack: 1,
      skipPinnedPosts: false,
      pinnedPostPolicy: "include_recent",
      concurrency: DURABLE_INGESTION_CONCURRENCY,
      costPerProfileMicros: DURABLE_INGESTION_COST_PER_PROFILE_MICROS,
      budgetMicros: DURABLE_INGESTION_CANARY_SIZE * DURABLE_INGESTION_COST_PER_PROFILE_MICROS,
      ignoreCheckpoint: false,
      ignoreCooldown: false,
    };
  }
  if (mode === "catch_up") {
    return {
      resultsLimit: DURABLE_INGESTION_SOURCE_RESULTS_LIMIT,
      skipPinnedPosts: true,
      pinnedPostPolicy: "exclude_all",
      concurrency: DURABLE_INGESTION_CONCURRENCY,
      costPerProfileMicros: DURABLE_INGESTION_COST_PER_PROFILE_MICROS,
      budgetMicros: DURABLE_INGESTION_FULL_PROFILE_BUDGET_MICROS,
      ignoreCheckpoint: true,
      ignoreCooldown: true,
    };
  }
  return {
    resultsLimit: DURABLE_INGESTION_SOURCE_RESULTS_LIMIT,
    daysBack: 1,
    skipPinnedPosts: false,
    pinnedPostPolicy: "include_recent",
    concurrency: DURABLE_INGESTION_CONCURRENCY,
    costPerProfileMicros: DURABLE_INGESTION_COST_PER_PROFILE_MICROS,
    budgetMicros: DURABLE_INGESTION_FULL_PROFILE_BUDGET_MICROS,
    ignoreCheckpoint: false,
    ignoreCooldown: false,
  };
}

export function selectDeterministicCanary(handles: string[]): string[] {
  const normalized = [...new Set(handles.map((value) => value.trim().replace(/^@+/, "").toLowerCase()))]
    .filter((value) => /^[a-z0-9._]{1,128}$/.test(value))
    .sort((a, b) => a.localeCompare(b));
  if (normalized.length < DURABLE_INGESTION_CANARY_SIZE) {
    throw new Error("The active source snapshot has fewer than 16 valid profiles.");
  }
  return Array.from({ length: DURABLE_INGESTION_CANARY_SIZE }, (_, index) =>
    normalized[Math.floor((index * normalized.length) / DURABLE_INGESTION_CANARY_SIZE)],
  );
}
