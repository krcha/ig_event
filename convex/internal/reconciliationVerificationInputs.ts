import type { MutationCtx } from "../_generated/server";
import { hasPublicationDependencyWriteSince } from "../publicationCutover";
import { hasSourceDocumentWriteSince } from "../repositories/reconciliationSourceContext";

export async function assertNoReconciliationInputWriteSince(
  ctx: Pick<MutationCtx, "db">,
  startedAt: number,
): Promise<void> {
  if (!Number.isFinite(startedAt) || startedAt < 0) {
    throw new Error("Reconciliation verification input fence is invalid.");
  }
  const [eventWrite, sourceWrite, publicationDependencyWrite] =
    await Promise.all([
      ctx.db
        .query("events")
        .withIndex("by_updatedAt", (q) => q.gte("updatedAt", startedAt))
        .first(),
      hasSourceDocumentWriteSince(ctx, startedAt),
      hasPublicationDependencyWriteSince(ctx, startedAt),
    ]);
  if (eventWrite || sourceWrite || publicationDependencyWrite) {
    throw new Error(
      "Reconciliation verification inputs changed after the run started; restart verification.",
    );
  }
}
