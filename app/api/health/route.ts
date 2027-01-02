import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  const revision = process.env.VERCEL_GIT_COMMIT_SHA;
  const headers = new Headers({ "Cache-Control": "no-store, max-age=0" });
  // The primary proxy sets the same header after verifying the active container.
  if (revision && /^[a-f0-9]{40}$/.test(revision)) headers.set("X-EventZeka-Release", revision);
  return NextResponse.json(
    {
      ok: true,
      service: "ig-event",
      timestamp: new Date().toISOString(),
    },
    { headers },
  );
}
