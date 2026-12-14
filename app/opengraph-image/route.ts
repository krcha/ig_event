import { createOgImageHandler } from "@/lib/seo/og-image";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = createOgImageHandler({ fixedLocale: "sr" });
export const HEAD = GET;
