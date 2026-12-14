import { isPlausibleConvexPublicId } from "../convex/public-id";

export const topics = {
  event: ["time", "cancelled", "rescheduled", "soldOut", "price", "address", "duplicate", "other"],
  venue: ["address", "hours", "closed", "duplicate", "other"],
} as const;
export type ReportKind = keyof typeof topics;
export type ReportReason = (typeof topics)[ReportKind][number];
export const MAX_EVIDENCE = 600;
export const MIN_EVIDENCE = 8;

export function cleanEvidence(value: unknown) {
  if (typeof value !== "string" || value.length > MAX_EVIDENCE) return null;
  const cleaned = value.replace(/[\p{C}]+/gu, " ").replace(/\s+/gu, " ").trim();
  return cleaned.length >= MIN_EVIDENCE && /[\p{L}\p{N}]/u.test(cleaned) ? cleaned : null;
}

export function parseIssue(input: unknown) {
  if (!input || typeof input !== "object") return null;
  const { kind, id, reason, evidence } = input as Record<string, unknown>;
  const detail = cleanEvidence(evidence);
  if (!detail || (kind !== "event" && kind !== "venue") ||
      typeof id !== "string" || !isPlausibleConvexPublicId(id) ||
      !topics[kind].some(key => key === reason)) return null;
  return { kind, id, reason: reason as ReportReason, evidence: detail };
}
