import "server-only";

export function getCalendarConvexUrl(): string | undefined {
  return process.env.CONVEX_PUBLIC_READ_URL?.trim() || process.env.NEXT_PUBLIC_CONVEX_URL;
}
