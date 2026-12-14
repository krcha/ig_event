import { loadVenueMusicContext } from "@/lib/travel/venue-music-profile";

export const dynamic = "force-dynamic";
export async function GET(_request: Request, { params }: { params: Promise<{ venueId: string }> }) {
  const { venueId } = await params;
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  if (!/^[a-z0-9]{16,64}$/u.test(venueId)) return Response.json({ error: "Invalid venue." }, { status: 400, headers });
  try {
    return Response.json(await loadVenueMusicContext(venueId), { headers });
  } catch {
    return Response.json({ error: "Music data is unavailable. Please retry." }, { status: 503, headers });
  }
}
