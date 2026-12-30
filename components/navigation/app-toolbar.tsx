"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ComponentType, MouseEvent } from "react";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  Bookmark,
  CalendarDays,
  Compass,
  Instagram,
  Loader2,
  MapPin,
  ShieldCheck,
  Sparkles,
  Telescope,
  Warehouse,
} from "lucide-react";
import { EventZekaBrand } from "@/components/brand/event-zeka-brand";
import { ProfileAvatarLink } from "@/components/navigation/profile-avatar-link";
import { useProgrammeCities, type ProgrammeCities } from "@/components/navigation/use-programme-cities";
import { CitySwitcher } from "@/components/navigation/city-switcher";
import { useSelectedCity } from "@/components/providers/city-provider";
import { sessionSelection } from "@/lib/events/event-city";
import { getNightlifeDefaultDateKey } from "@/lib/events/nightlife-date";
import { LanguageSwitcher } from "@/components/navigation/language-switcher";
import { useLocale } from "@/i18n/client";
import { isPublicPagePath, localizeHref, stripLocalePrefix } from "@/i18n/config";
import { accountText } from "@/lib/i18n/account-messages";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { SITE_INSTAGRAM_URL } from "@/lib/seo/site";
import { canPrefetchMobileNavigation, getMobileNavigationHref } from "@/lib/navigation/mobile-navigation";
import { cn } from "@/lib/utils";

type ToolbarItem = {
  activePrefixes?: string[];
  badge?: "upcomingSavedEvents";
  href: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  match: "exact" | "prefix";
};

const OUTING_VIEWS = new Set(["/", "/map", "/discover"]);

const PUBLIC_TOOLBAR_ITEMS: ToolbarItem[] = [
  {
    href: "/",
    label: "Events",
    icon: CalendarDays,
    match: "exact",
    activePrefixes: ["/calendar", "/events"],
  },
  {
    href: "/discover",
    label: "Discover",
    icon: Sparkles,
    match: "prefix",
  },
  {
    href: "/next",
    label: "Next",
    icon: Compass,
    match: "prefix",
  },
  {
    href: "/map",
    label: "Map",
    icon: MapPin,
    match: "prefix",
    activePrefixes: ["/venues"],
  },
  {
    href: "/saved",
    label: "Saved",
    icon: Bookmark,
    match: "prefix",
    badge: "upcomingSavedEvents",
  },
];

const ADMIN_TOOLBAR_ITEMS: ToolbarItem[] = [
  {
    href: "/admin",
    label: "Moderation",
    icon: ShieldCheck,
    match: "exact",
  },
  {
    href: "/admin/scraper",
    label: "Scraper",
    icon: Telescope,
    match: "prefix",
  },
  {
    href: "/admin/venues",
    label: "Venues",
    icon: Warehouse,
    match: "prefix",
  },
];

const MOBILE_ADMIN_TOOLBAR_ITEM: ToolbarItem = {
  href: "/admin",
  label: "Admin",
  icon: ShieldCheck,
  match: "prefix",
};

function isActivePath(pathname: string, item: ToolbarItem): boolean {
  if (
    item.activePrefixes?.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  ) {
    return true;
  }

  if (item.match === "exact") {
    return pathname === item.href;
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

function isAuthRoute(pathname: string): boolean {
  return pathname.startsWith("/sign-in") || pathname.startsWith("/sign-up");
}

type AppToolbarProps = {
  programme?: ProgrammeCities;
  showAdminNavigation?: boolean;
};

function InstagramFollowLink({ compact = false }: { compact?: boolean }) {
  const locale = useLocale();
  return (
    <a
      aria-label={accountText(locale, "nav.instagramA11y")}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md text-xs font-medium text-foreground/80 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring",
        compact ? "min-h-11 px-0.5" : "min-h-11 px-2",
      )}
      href={SITE_INSTAGRAM_URL}
      data-instagram-follow
      rel="noopener noreferrer"
      target="_blank"
      title={accountText(locale, "nav.followInstagram")}
    >
      <Instagram aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
      <span>{accountText(locale, "nav.follow")}</span>
    </a>
  );
}

export function AppToolbar({ showAdminNavigation = false, programme }: AppToolbarProps) {
  const availableCities = useProgrammeCities(programme);
  const locale = useLocale();
  const visiblePathname = usePathname();
  const pathname = stripLocalePrefix(visiblePathname);
  const showLocaleSwitcher = isPublicPagePath(pathname);
  const router = useRouter();
  const searchParams = useSearchParams();
  const { upcomingSavedEventCount } = useUserLibrary();
  const [badgeReady, setBadgeReady] = useState(false);
  useEffect(() => { setBadgeReady(true); }, []);
  const [isHidden, setIsHidden] = useState(false);
  const [isNavigating, startNavigation] = useTransition();
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const intentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prefetched = useRef(new Map<string, number>());
  const routeKey = `${visiblePathname}?${searchParams.toString()}`;
  const desktopToolbarItems = showAdminNavigation
    ? [...PUBLIC_TOOLBAR_ITEMS, ...ADMIN_TOOLBAR_ITEMS]
    : PUBLIC_TOOLBAR_ITEMS;
  const mobileToolbarItems = showAdminNavigation
    ? [...PUBLIC_TOOLBAR_ITEMS, MOBILE_ADMIN_TOOLBAR_ITEM]
    : PUBLIC_TOOLBAR_ITEMS;
  const mobileHeaderScrolls = pathname === "/" || pathname === "/calendar" ||
    pathname === "/events" || pathname === "/discover";
  const selectedDate = searchParams.get("day") || searchParams.get("date");
  const city = useSelectedCity();
  const open = searchParams.get("open");
  function cityHref(href: string): string {
    const path = href.split("?")[0];
    const switchingViews = path !== pathname && OUTING_VIEWS.has(pathname) && OUTING_VIEWS.has(path);
    if (switchingViews && (open === "now" || open === "all")) {
      // Resolve the current outing, even if an old date remains in the URL.
      const params = new URLSearchParams({ open });
      if (pathname !== "/discover" && path !== "/discover" && searchParams.has("session")) {
        const session = sessionSelection(searchParams.get("session"), getNightlifeDefaultDateKey());
        if (session) params.set("session", session);
      }
      href = `${path}?${params}`;
    }
    const local = localizeHref(href, locale);
    if (!showLocaleSwitcher || href.startsWith("/admin") || (city === "belgrade" && !searchParams.has("city"))) return local;
    return local + (local.includes("?") ? "&" : "?") + "city=" + city;
  }
  function mobileHref(item: ToolbarItem): string {
    return cityHref(getMobileNavigationHref(item.href, selectedDate));
  }
  function itemLabel(item: ToolbarItem): string {
    const key = ({ Events: "nav.events", Discover: "nav.discover", Next: "nav.next", Map: "nav.map", Saved: "nav.saved" } as const)[item.label as "Events" | "Discover" | "Next" | "Map" | "Saved"];
    return key ? accountText(locale, key) : item.label;
  }
  function cancelIntent() {
    if (intentTimer.current) clearTimeout(intentTimer.current);
    intentTimer.current = null;
  }
  function prefetchIntent(href: string) {
    cancelIntent();
    if (!canPrefetchMobileNavigation(href)) return;
    intentTimer.current = setTimeout(() => {
      const now = Date.now();
      if (now - (prefetched.current.get(href) ?? 0) < 30_000) return;
      prefetched.current.set(href, now);
      while (prefetched.current.size > 3) prefetched.current.delete(prefetched.current.keys().next().value!);
      router.prefetch(href);
    }, 350);
  }
  function navigateMobile(event: MouseEvent<HTMLAnchorElement>, href: string) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    cancelIntent();
    if (href === `${visiblePathname}${searchParams.size ? `?${searchParams}` : ""}`) return;
    setPendingHref(href);
    startNavigation(() => router.push(href));
  }
  useEffect(() => { setPendingHref(null); }, [routeKey]);
  useEffect(() => { if (!isNavigating) setPendingHref(null); }, [isNavigating]);
  useEffect(() => () => { if (intentTimer.current) clearTimeout(intentTimer.current); }, []);
  useEffect(() => {
    let lastScrollY = window.scrollY;

    function handleScroll() {
      const currentScrollY = window.scrollY;

      if (currentScrollY <= 24) {
        setIsHidden(false);
      } else if (currentScrollY > lastScrollY && currentScrollY > 120) {
        setIsHidden(true);
      } else if (currentScrollY < lastScrollY - 10) {
        setIsHidden(false);
      }

      lastScrollY = currentScrollY;
    }

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  if (!pathname || isAuthRoute(pathname)) {
    return null;
  }

  function getBadgeCount(item: ToolbarItem): number {
    return badgeReady && item.badge === "upcomingSavedEvents" ? upcomingSavedEventCount : 0;
  }

  return (
    <>
      <div className={cn("mobile-topbar", mobileHeaderScrolls && "mobile-topbar-scrolling")}>
        <div className="app-mobile-header">
          <div className="flex items-center justify-between gap-3">
            {showLocaleSwitcher ? (
              <CitySwitcher availableCities={availableCities}><EventZekaBrand compact /></CitySwitcher>
            ) : (
              <Link aria-label={accountText(locale, "nav.homeA11y")} className="inline-flex min-w-0" href={cityHref("/")}>
                <EventZekaBrand compact />
              </Link>
            )}
            <div className="flex shrink-0 items-center gap-1">
              <InstagramFollowLink compact />
              {showLocaleSwitcher ? <LanguageSwitcher /> : null}
              <ProfileAvatarLink />
            </div>
          </div>
        </div>
      </div>

      <header
        className={cn(
          "app-desktop-header sticky top-0 z-40 hidden transition duration-300 md:block",
          isHidden && "-translate-y-[calc(100%+1rem)] opacity-0",
        )}
      >
        <div className="app-header-width">
          <div className="app-desktop-panel">
            <div className="app-header-row">
              {showLocaleSwitcher ? (
                <CitySwitcher availableCities={availableCities}><EventZekaBrand showTagline /></CitySwitcher>
              ) : (
                <Link aria-label={accountText(locale, "nav.homeA11y")} className="inline-flex w-fit" href={cityHref("/")}>
                  <EventZekaBrand showTagline />
                </Link>
              )}
              <div className="app-header-controls">
                <nav
                  aria-label={accountText(locale, "nav.global")}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {desktopToolbarItems.map((item) => {
                    const Icon = item.icon;
                    const active = isActivePath(pathname, item);
                    const badgeCount = getBadgeCount(item);

                    return (
                      <a
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-semibold",
                          active
                            ? "border-primary/30 bg-primary text-primary-foreground shadow-[0_16px_34px_-22px_rgba(14,116,144,0.52)]"
                            : "border-border/75 bg-background/86 text-foreground hover:border-primary/35 hover:bg-card",
                        )}
                        href={cityHref(item.href)}
                        key={item.href}
                        data-global-navigation="document"
                      >
                        <span className="relative inline-flex">
                          <Icon className="h-4 w-4" />
                          {badgeCount > 0 ? (
                            <span className="absolute -right-2.5 -top-2 inline-flex min-w-4 items-center justify-center rounded-full bg-primary-foreground px-1 text-[9px] font-bold leading-4 text-primary shadow-[0_8px_18px_-10px_rgba(139,134,251,0.9)]">
                              {badgeCount > 99 ? "99+" : badgeCount}
                            </span>
                          ) : null}
                        </span>
                        <span>{itemLabel(item)}</span>
                      </a>
                    );
                  })}
                </nav>
                <div className="ml-1 border-l border-border pl-2">
                  <InstagramFollowLink />
                </div>
                {showLocaleSwitcher ? <LanguageSwitcher /> : null}
                <ProfileAvatarLink isActive={pathname === "/you"} variant="desktop" />
              </div>
            </div>
          </div>
        </div>
      </header>

      <nav className="mobile-nav-shell" aria-label={accountText(locale, "nav.mobile")}>
        <div className="glass-panel bg-card/95 px-2 py-2 shadow-[0_-18px_48px_-34px_rgba(15,23,42,0.45)]">
          <div className="flex w-full items-center gap-1">
            {mobileToolbarItems.map((item) => {
              const Icon = item.icon;
              const active = isActivePath(pathname, item);
              const href = mobileHref(item);
              const pending = pendingHref === href;
              const selected = pendingHref ? isActivePath(stripLocalePrefix(pendingHref.split("?")[0]), item) : active;
              const badgeCount = getBadgeCount(item);

              return (
                <Link
                  aria-current={active ? "page" : undefined}
                  aria-busy={pending || undefined}
                  className={cn(
                    "inline-flex flex-col items-center gap-1 rounded-[1rem] px-0.5 py-2 text-[11px] font-semibold max-[400px]:text-[10px]",
                    item.href === "/next" ? "mobile-compass-tab" : "min-w-0 flex-1",
                    selected
                      ? "bg-primary text-primary-foreground shadow-[0_16px_34px_-22px_rgba(14,116,144,0.52)]"
                      : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                  )}
                  data-compass-tab={item.href === "/next" ? "true" : undefined}
                  href={href}
                  key={item.href}
                  data-global-navigation="client"
                  data-navigation-pending={pending ? "true" : undefined}
                  data-navigation-selected={selected ? "true" : undefined}
                  onBlur={cancelIntent}
                  onClick={(event) => navigateMobile(event, href)}
                  onFocus={() => prefetchIntent(href)}
                  onPointerEnter={(event) => { if (event.pointerType === "mouse") prefetchIntent(href); }}
                  onPointerLeave={cancelIntent}
                  prefetch={false}
                >
                  <span className="relative inline-flex">
                    {pending ? <Loader2 aria-hidden="true" className={cn(item.href === "/next" ? "h-6 w-6" : "h-4 w-4", "motion-safe:animate-spin")} /> : <Icon className={item.href === "/next" ? "h-6 w-6" : "h-4 w-4"} />}
                    {badgeCount > 0 ? (
                      <span
                        className={cn(
                          "absolute -right-3 -top-2 inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold leading-4 shadow-[0_8px_18px_-10px_rgba(139,134,251,0.9)]",
                          selected
                            ? "bg-primary-foreground text-primary"
                            : "bg-primary text-primary-foreground",
                        )}
                      >
                        {badgeCount > 99 ? "99+" : badgeCount}
                      </span>
                    ) : null}
                  </span>
                  <span className={item.href === "/next" ? "mobile-compass-label" : "max-w-full truncate"}>{itemLabel(item)}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </nav>
      <span className="sr-only" role="status" aria-live="polite">{pendingHref ? accountText(locale, "nav.loading", { page: itemLabel(mobileToolbarItems.find(item => mobileHref(item) === pendingHref) ?? PUBLIC_TOOLBAR_ITEMS[0]) }) : ""}</span>
    </>
  );
}
