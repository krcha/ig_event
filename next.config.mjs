import { buildApplicationSecurityHeaders } from "./lib/security/headers.mjs";

const prefixedLocales = ["en", "ru", "de", "fr", "es", "it"];
const CANONICAL_APP_ORIGIN = "https://eventzeka.com";
const WWW_APP_HOST = "www.eventzeka.com";
const LEGACY_APP_HOST = "events.ineedtofeedmyrabbit.com";
const onVercel = process.env.VERCEL === "1";
// Sessions are scoped to the primary domain. FFmpeg and the admin workers
// also live there. All other public routes run on this deployment.
const primaryRoutes = [
  ...["", ...prefixedLocales.map(locale => "/" + locale)].flatMap(prefix =>
    [prefix + "/sign-in", prefix + "/sign-up", prefix + "/sign-in/:path+", prefix + "/sign-up/:path+"]),
  "/admin", "/admin/:path+",
  "/api/social/stories/days/:date",
  "/api/social/reels/days/:date",
];
const applicationSecurityHeaders = buildApplicationSecurityHeaders({
  clerkOrigin: process.env.CLERK_JWT_ISSUER_DOMAIN,
  convexOrigin: process.env.NEXT_PUBLIC_CONVEX_URL,
  production: process.env.NODE_ENV === "production",
});

const nextConfig = {
  serverExternalPackages: ["@napi-rs/canvas"],
  htmlLimitedBots: /.*/,
  experimental: {
    cpus: 1,
    preloadEntriesOnStart: false,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  webpack(config, { dev }) {
    if (!dev) {
      config.cache = false;
    }

    return config;
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: onVercel
          ? [...applicationSecurityHeaders, { key: "X-Robots-Tag", value: "noindex, follow" }]
          : applicationSecurityHeaders,
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: WWW_APP_HOST }],
        destination: `${CANONICAL_APP_ORIGIN}/:path*`,
        permanent: true,
      },
      ...(onVercel ? primaryRoutes.map(source => ({
        source,
        destination: CANONICAL_APP_ORIGIN + source,
        permanent: false,
      })) : []),
      {
        source: "/sign-in/:path*",
        has: [{ type: "host", value: LEGACY_APP_HOST }],
        destination: `${CANONICAL_APP_ORIGIN}/sign-in/:path*`,
        permanent: true,
      },
      {
        source: "/sign-up/:path*",
        has: [{ type: "host", value: LEGACY_APP_HOST }],
        destination: `${CANONICAL_APP_ORIGIN}/sign-up/:path*`,
        permanent: true,
      },
      {
        source: "/venues",
        destination: "/map?view=calendar",
        permanent: true,
      },
      {
        source: "/calendar",
        destination: "/",
        permanent: true,
      },
      {
        source: "/events",
        destination: "/",
        permanent: true,
      },
      ...prefixedLocales.flatMap((locale) => [
        { source: `/${locale}/calendar`, destination: `/${locale}`, permanent: true },
        { source: `/${locale}/events`, destination: `/${locale}`, permanent: true },
        {
          source: `/${locale}/venues`,
          destination: `/${locale}/map?view=calendar`,
          permanent: true,
        },
      ]),
    ];
  },
  async rewrites() {
    return {
      beforeFiles: prefixedLocales.flatMap((locale) => [
        { source: `/${locale}`, destination: "/" },
        ...["discover", "next", "map", "saved", "plan", "you", "privacy", "install", "venues/directory"].map((page) => ({
          source: `/${locale}/${page}`, destination: `/${page}`,
        })),
        { source: `/${locale}/events/:eventId`, destination: "/events/:eventId" },
        { source: `/${locale}/next/event/:eventId`, destination: "/next/event/:eventId" },
        { source: `/${locale}/venues/:venueId`, destination: "/venues/:venueId" },
        { source: `/${locale}/sign-in/:path*`, destination: "/sign-in/:path*" },
        { source: `/${locale}/sign-up/:path*`, destination: "/sign-up/:path*" },
      ]),
      afterFiles: [],
      fallback: [],
    };
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.apifyusercontent.com",
      },
    ],
  },
};

export default nextConfig;
