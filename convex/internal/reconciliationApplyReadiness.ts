import type { MutationCtx } from "../_generated/server";
import { assertReconciliationRolloutEnabled } from "./reconciliationRollout";
import type { ReconciliationVerifiedOperationKind } from "./reconciliationRollout";
import { assertReconciliationPrerequisites } from "./reconciliationPrerequisites";

export async function assertReconciliationApplyReady(
  ctx: MutationCtx,
  requiredOperation: ReconciliationVerifiedOperationKind,
): Promise<void> {
  await assertReconciliationPrerequisites(ctx);
  await assertReconciliationRolloutEnabled(ctx, requiredOperation);
}
