import { confirmedEmptyProfileLog, restrictedProfileLog } from "./apify-profile-window.ts";
export { confirmedEmptyProfileLog };
import { getRequiredEnv } from "../utils/env.ts";
import { fetchInstaloaderItems, getInstagramScraperProvider } from "./instaloader-client.ts";
import { readApifyInstagramFollowerObservation, type InstagramFollowerObservation } from "../venues/instagram-follower-observation.ts";

const DEFAULT_APIFY_ACTOR_ID = "apify/instagram-post-scraper";
const DEFAULT_RESULTS_LIMIT = 3;
const MAX_TOP_LEVEL_POSTS_PER_ACCOUNT = 20;
const DEFAULT_DAYS_BACK = 10;
const DEFAULT_APIFY_HISTORY_RUNS_LIMIT = 100;
const MAX_APIFY_HISTORY_RUNS_LIMIT = 200;
const DEFAULT_SKIP_PINNED_POSTS = false;
const DEFAULT_APIFY_DATA_DETAIL_LEVEL = "basicData";
const APIFY_RECENT_WINDOW_MS = 24 * 60 * 60 * 1_000;
const MIN_APIFY_PAID_RUN_CHARGE_USD = 0.005;
const DEFAULT_APIFY_RUN_TIMEOUT_SECONDS = 120;
const MIN_APIFY_RUN_TIMEOUT_SECONDS = 30;
const MAX_APIFY_RUN_TIMEOUT_SECONDS = 300;
const SUPPORTED_APIFY_MEMORY_MBYTES = [
  128,
  256,
  512,
  1024,
  2048,
  4096,
  8192,
  16384,
  32768,
] as const;
const MIN_APIFY_MAX_TOTAL_CHARGE_USD_PER_RUN = 0.01;
const MAX_APIFY_MAX_TOTAL_CHARGE_USD_PER_RUN = 0.04;
const DEFAULT_APIFY_MAX_TOTAL_CHARGE_USD_PER_RESULT = 0.002;
const APIFY_API_BASE_URL = "https://api.apify.com/v2";
const INSTAGRAM_HOSTNAMES = new Set(["instagram.com", "www.instagram.com"]);
const INSTAGRAM_POST_PATH_PREFIXES = new Set(["p", "reel", "reels", "tv"]);
const LEGACY_APIFY_ACTOR_IDS = new Set(["apify/instagram-scraper", "apify~instagram-scraper"]);

export type InstagramScrapedPost = {
  postId: string;
  caption: string | null;
  altText: string | null;
  imageUrl: string | null;
  imageUrls: string[];
  imageSlides?: InstagramImageSlide[];
  imageSlideCount?: number;
  postType: string | null;
  locationName: string | null;
  instagramPostUrl: string;
  postedAt: string | null;
  username: string;
  /** Original author first, then verified collaborators. username is the tracked source. */
  collaborationAuthors?: string[];
  isPinned?: boolean;
};

export type InstagramImageSlide = {
  index: number;
  imageUrls: string[];
  mediaType?: "image" | "video" | "unknown";
};

export const MAX_RETAINED_INSTAGRAM_IMAGE_SLIDES = 20;

export type InstagramPinnedPostPolicy = "exclude_all" | "include_recent";

export const INSTAGRAM_SCRAPE_RAW_ITEM_COUNT = Symbol("instagramScrapeRawItemCount");

export function getInstagramScrapeRawItemCount(posts: InstagramScrapedPost[]): number {
  const annotated = posts as InstagramScrapedPost[] & {
    [INSTAGRAM_SCRAPE_RAW_ITEM_COUNT]?: number;
  };
  return annotated[INSTAGRAM_SCRAPE_RAW_ITEM_COUNT] ?? posts.length;
}

export type ApifyPhaseReceipt = { runId: string; datasetId?: string };
export type ApifyAcquisitionReceipt = {
  onlyPostsNewerThan: string;
  basic: ApifyPhaseReceipt;
  details?: ApifyPhaseReceipt;
};
export type InstagramAcquisitionIssue = {
  reason: "provider_error_row" | "incomplete_post_details" | "details_unavailable";
  postId?: string;
};

export type InstagramProviderSignal =
  | "profile_private"
  | "profile_restricted"
  | "profile_not_found"
  | "profile_renamed"
  | "profile_identity_unconfirmed"
  | "provider_retry_unverified"
  | "provider_temporarily_unavailable"
  | "provider_access_blocked"
  | "provider_log_unavailable";

type ScrapeInstagramAccountOptions = {
  handle: string;
  resultsLimit?: number;
  daysBack?: number;
  noAgeCutoff?: boolean;
  skipPinnedPosts?: boolean;
  pinnedPostPolicy?: InstagramPinnedPostPolicy;
  selectAllEligiblePosts?: boolean;
  dailyPinCoverage?: boolean;
  maxTotalChargeUsd?: number;
  onlyPostsNewerThan?: string;
  abortAtMs?: number;
  requestId?: string;
  collectorReadinessChecked?: boolean;
  onRequestStarted?: () => void | Promise<void>;
  onTransportInvoked?: () => void;
  resumeApify?: ApifyAcquisitionReceipt;
  finalApifyReadAttempt?: boolean;
  onApifyRunAccepted?: (phase: "basic" | "details", receipt: ApifyPhaseReceipt, cutoff: string) => Promise<void>;
  onAcquisitionIssue?: (issue: InstagramAcquisitionIssue, datasetError?: "no_items") => void;
  onVerifiedEmptyWindow?: () => void;
  reserveDetailSupplement?: (micros: number) => Promise<boolean>;
  onProviderSignal?: (signal: InstagramProviderSignal) => void;
  onFollowerObservation?: (observation: InstagramFollowerObservation) => void;
};

type ApifyDataDetailLevel = "basicData" | "detailedData";

export type ApifyInstagramScrapeRequest = {
  input: {
    username: string[];
    resultsLimit: number;
    onlyPostsNewerThan: string;
    skipPinnedPosts: boolean;
    dataDetailLevel: ApifyDataDetailLevel;
  };
  runOptions: {
    maxItems: number;
    maxTotalChargeUsd: number;
    timeout: number;
    memory?: number;
  };
  daysBack: number;
};

type LoadRecentApifyRunPostsOptions = {
  handles?: string[];
  runsLimit?: number;
  onFollowerObservation?: (observation: InstagramFollowerObservation) => void;
};

type ApifyInstagramImage =
  | string
  | {
      type?: string;
      id?: string | number;
      shortCode?: string;
      isVideo?: boolean;
      is_video?: boolean;
      url?: string;
      displayUrl?: string | null;
      display_url?: string;
      imageUrl?: string;
      image_url?: string;
      displayUrlHD?: string;
      display_url_hd?: string;
      thumbnailUrl?: string;
      thumbnail_url?: string;
      image_versions2?: { candidates?: Array<{ url?: string }> };
    };

type ApifyInstagramItem = {
  inputUrl?: string;
  isRestrictedProfile?: boolean;
  requestErrorMessages?: unknown;
  error?: unknown;
  errorDescription?: string;
  type?: string;
  productType?: string;
  mediaType?: string;
  __typename?: string;
  isVideo?: boolean;
  is_video?: boolean;
  id?: string | number;
  pk?: string | number;
  shortCode?: string;
  shortcode?: string;
  code?: string;
  postId?: string | number;
  url?: string;
  caption?: string | { text?: string } | null;
  captionText?: string;
  caption_text?: string;
  alt?: string | null;
  displayUrl?: string | null;
  display_url?: string;
  displayUrlHD?: string;
  display_url_hd?: string;
  imageUrl?: string;
  image_url?: string;
  thumbnailUrl?: string;
  thumbnail_url?: string;
  imageUrls?: string[];
  image_urls?: string[];
  images?: ApifyInstagramImage[];
  sidecarImages?: ApifyInstagramImage[];
  childPosts?: ApifyInstagramImage[];
  carouselMediaCount?: number;
  carousel_media_count?: number;
  childPostsCount?: number;
  imageSlideCount?: number;
  image_versions2?: {
    candidates?: Array<{ url?: string }>;
  };
  timestamp?: string | number;
  takenAtTimestamp?: number;
  taken_at_timestamp?: number;
  takenAt?: string;
  taken_at?: string;
  ownerUsername?: string;
  owner_username?: string;
  coauthorProducers?: Array<{ username?: string }> | null;
  username?: string;
  owner?: { username?: string };
  locationName?: string | null;
  location_name?: string;
  location?: { name?: string };
  isPinned?: boolean;
  is_pinned?: boolean;
  pinned?: boolean;
};

type ApifyCollectionResponse<T> = {
  data?: {
    items?: T[];
  };
};

type ApifyActorRun = {
  id?: string;
  defaultDatasetId?: string;
  status?: string;
  finishedAt?: string;
  usageTotalUsd?: number | null;
};

export type RecentApifyRunPostsResult = {
  runsScanned: number;
  importedPosts: number;
  importedPostsByHandle: Record<string, InstagramScrapedPost[]>;
};

function normalizeHandle(handle: string): string {
  const trimmed = handle.trim();

  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname === "instagram.com" || parsed.hostname === "www.instagram.com") {
      const candidate = parsed.pathname.split("/").filter(Boolean)[0];
      if (candidate) {
        return candidate.replace(/^@/, "").trim().toLowerCase();
      }
    }
  } catch {
  }

  return (
    trimmed
      .replace(/^@/, "")
      .replace(/^https?:\/\/(www\.)?instagram\.com\//i, "")
      .split("/")
      .filter(Boolean)[0]
      ?.trim()
      .toLowerCase() ?? ""
  );
}

function normalizeResultsLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_RESULTS_LIMIT;
  }
  const rounded = Math.trunc(value as number);
  if (rounded < 1) {
    return DEFAULT_RESULTS_LIMIT;
  }
  return Math.min(rounded, MAX_TOP_LEVEL_POSTS_PER_ACCOUNT);
}

function normalizeDaysBack(value: number | undefined): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_DAYS_BACK;
  }

  const rounded = Math.trunc(value as number);
  if (rounded < 1) {
    return DEFAULT_DAYS_BACK;
  }

  return Math.min(rounded, 30);
}

function normalizeApifySkipPinnedPosts(value: string | undefined): boolean {
  if (value == null || value.trim().length === 0) {
    return DEFAULT_SKIP_PINNED_POSTS;
  }

  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function normalizeApifyRunTimeoutSeconds(value: string | undefined): number {
  if (!value) {
    return DEFAULT_APIFY_RUN_TIMEOUT_SECONDS;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_APIFY_RUN_TIMEOUT_SECONDS;
  }

  return Math.max(
    MIN_APIFY_RUN_TIMEOUT_SECONDS,
    Math.min(parsed, MAX_APIFY_RUN_TIMEOUT_SECONDS),
  );
}

function normalizeApifyMaxTotalChargeUsdPerRun(
  value: string | undefined,
  resultsLimit: number,
): number {
  const configured = value ? Number.parseFloat(value) : Number.NaN;
  const requested =
    Number.isFinite(configured) && configured > 0
      ? configured
      : Math.max(
          MIN_APIFY_MAX_TOTAL_CHARGE_USD_PER_RUN,
          resultsLimit * DEFAULT_APIFY_MAX_TOTAL_CHARGE_USD_PER_RESULT,
        );

  return Math.min(requested, MAX_APIFY_MAX_TOTAL_CHARGE_USD_PER_RUN);
}

function normalizeApifyMemoryMbytes(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }

  const requestedMbytes = /g(?:b|ib)?$/.test(normalized)
    ? parsed * 1024
    : parsed;

  for (const memory of SUPPORTED_APIFY_MEMORY_MBYTES) {
    if (memory >= requestedMbytes) {
      return memory;
    }
  }

  return SUPPORTED_APIFY_MEMORY_MBYTES[SUPPORTED_APIFY_MEMORY_MBYTES.length - 1];
}

export function buildApifyInstagramScrapeRequest(options: {
  actorUsernameInput: string;
  resultsLimit?: number;
  daysBack?: number;
  onlyPostsNewerThan?: string;
  noAgeCutoff?: boolean;
  skipPinnedPosts?: boolean;
  maxTotalChargeUsd?: number;
  env?: Record<string, string | undefined>;
  nowMs?: number;
  dailyPinCoverage?: boolean;
}): ApifyInstagramScrapeRequest {
  const env = options.env ?? process.env;
  const resultsLimit = normalizeResultsLimit(options.resultsLimit);
  const parsedOnlyPostsNewerThan = options.onlyPostsNewerThan
    ? Date.parse(options.onlyPostsNewerThan)
    : Number.NaN;
  const nowMs = options.nowMs ?? Date.now();
  const dailyStart = nowMs - APIFY_RECENT_WINDOW_MS;
  // Only an explicit daily batch boundary may extend the base day. A
  // missing boundary (including a mixed-version rollout) never buys 48h.
  const cutoffMs = Number.isFinite(parsedOnlyPostsNewerThan)
    ? Math.max(dailyStart - (options.dailyPinCoverage ? APIFY_RECENT_WINDOW_MS : 0), parsedOnlyPostsNewerThan)
    : dailyStart;
  const onlyPostsNewerThan = new Date(cutoffMs).toISOString();

  return {
    input: {
      username: [options.actorUsernameInput],
      resultsLimit,
      onlyPostsNewerThan,
      skipPinnedPosts: !options.dailyPinCoverage,
      dataDetailLevel: DEFAULT_APIFY_DATA_DETAIL_LEVEL,
    },
    runOptions: {
      maxItems: resultsLimit,
      maxTotalChargeUsd: Number.isFinite(options.maxTotalChargeUsd) && (options.maxTotalChargeUsd as number) > 0
        ? Math.min(options.maxTotalChargeUsd as number, MAX_APIFY_MAX_TOTAL_CHARGE_USD_PER_RUN)
        : normalizeApifyMaxTotalChargeUsdPerRun(
        env.APIFY_MAX_TOTAL_CHARGE_USD_PER_RUN,
        resultsLimit,
      ),
      timeout: normalizeApifyRunTimeoutSeconds(env.APIFY_RUN_TIMEOUT_SECONDS),
      memory: normalizeApifyMemoryMbytes(env.APIFY_MEMORY_MBYTES),
    },
    daysBack: 1,
  };
}

function normalizeRunsLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_APIFY_HISTORY_RUNS_LIMIT;
  }
  const rounded = Math.trunc(value as number);
  if (rounded < 1) {
    return DEFAULT_APIFY_HISTORY_RUNS_LIMIT;
  }
  return Math.min(rounded, MAX_APIFY_HISTORY_RUNS_LIMIT);
}

function parsePostedAtTimestamp(value: string | null): number {
  if (!value) {
    return Number.NEGATIVE_INFINITY;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    return Number.NEGATIVE_INFINITY;
  }
  return parsed;
}

function parsePostDate(item: ApifyInstagramItem): Date | null {
  if (typeof item.taken_at_timestamp === "number") {
    return new Date(item.taken_at_timestamp * 1000);
  }

  if (typeof item.takenAtTimestamp === "number") {
    return new Date(item.takenAtTimestamp * 1000);
  }

  if (typeof item.timestamp === "number") {
    const asMillis = item.timestamp > 9999999999 ? item.timestamp : item.timestamp * 1000;
    return new Date(asMillis);
  }

  if (typeof item.timestamp === "string" && item.timestamp.length > 0) {
    const parsed = Date.parse(item.timestamp);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed);
    }
  }

  if (typeof item.takenAt === "string" && item.takenAt.length > 0) {
    const parsed = Date.parse(item.takenAt);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed);
    }
  }

  if (typeof item.taken_at === "string" && item.taken_at.length > 0) {
    const parsed = Date.parse(item.taken_at);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed);
    }
  }

  return null;
}

function isPinnedApifyItem(item: ApifyInstagramItem): boolean {
  return item.isPinned === true || item.is_pinned === true || item.pinned === true;
}

function getApifyHeaders(apiToken: string): HeadersInit {
  return {
    accept: "application/json",
    authorization: `Bearer ${apiToken}`,
  };
}

function buildPostUrl(item: ApifyInstagramItem): string | null {
  if (item.url) return item.url;
  if (item.shortcode) return `https://www.instagram.com/p/${item.shortcode}/`;
  if (item.shortCode) return `https://www.instagram.com/p/${item.shortCode}/`;
  if (item.code) return `https://www.instagram.com/p/${item.code}/`;
  return null;
}

function normalizeIdentifier(value: string | number | undefined): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return typeof value === "string" ? normalizeString(value) : null;
}

function buildPostId(item: ApifyInstagramItem): string | null {
  return (
    normalizeIdentifier(item.id) ??
    normalizeIdentifier(item.pk) ??
    normalizeIdentifier(item.postId) ??
    normalizeString(item.shortCode) ??
    normalizeString(item.shortcode) ??
    normalizeString(item.code)
  );
}

function asHttpUrl(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
    return null;
  }
  try {
    new URL(trimmed);
    return trimmed;
  } catch {
    return null;
  }
}

function normalizeString(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readUsername(item: ApifyInstagramItem, fallbackUsername: string): string | null {
  return (
    normalizeString(item.ownerUsername) ??
    normalizeString(item.owner_username) ??
    normalizeString(item.username) ??
    normalizeString(item.owner?.username) ??
    normalizeString(fallbackUsername)
  );
}

function instagramAuthors(item: ApifyInstagramItem): string[] {
  const owner = normalizeHandle(readUsername(item, "") ?? "");
  if (!owner) return [];
  const authors = new Set([owner]);
  if (Array.isArray(item.coauthorProducers)) {
    for (const producer of item.coauthorProducers) {
      const username = producer?.username;
      if (typeof username === "string" && /^[a-z0-9_.]{1,30}$/i.test(username)) {
        authors.add(username.toLowerCase());
      }
    }
  }
  return [...authors];
}

function attributeToProfile(post: InstagramScrapedPost, authors: string[], profile: string): InstagramScrapedPost {
  if (authors.length < 2) return post;
  return {
    ...post,
    username: authors[0] === profile ? post.username : profile,
    collaborationAuthors: authors,
  };
}

function buildProfileUrl(handle: string): string {
  return `https://www.instagram.com/${handle}/`;
}

function normalizeConfiguredApifyActorId(actorId: string): string {
  const trimmed = actorId.trim();
  return LEGACY_APIFY_ACTOR_IDS.has(trimmed) ? DEFAULT_APIFY_ACTOR_ID : trimmed;
}

function normalizeApifyActorIdForPath(actorId: string): string {
  const normalizedActorId = normalizeConfiguredApifyActorId(actorId);
  const trimmed = normalizedActorId.trim();
  if (trimmed.includes("~") || !trimmed.includes("/")) {
    return trimmed;
  }

  const [owner, name] = trimmed.split("/", 2);
  return owner && name ? `${owner}~${name}` : trimmed;
}

function parseInstagramActorTarget(value: string): {
  label: string;
  actorUsernameInput: string;
  fallbackUsername: string;
} {
  const trimmed = value.trim();

  try {
    const parsed = new URL(trimmed);
    if (INSTAGRAM_HOSTNAMES.has(parsed.hostname)) {
      const segments = parsed.pathname.split("/").filter(Boolean);
      const firstSegment = segments[0]?.replace(/^@/, "").trim().toLowerCase() ?? "";
      const secondSegment = segments[1]?.trim() ?? "";

      if (INSTAGRAM_POST_PATH_PREFIXES.has(firstSegment) && secondSegment) {
        const canonicalUrl = `https://www.instagram.com/${firstSegment}/${secondSegment}/`;
        return {
          label: canonicalUrl,
          actorUsernameInput: canonicalUrl,
          fallbackUsername: "",
        };
      }

      if (firstSegment) {
        const handle = normalizeHandle(firstSegment);
        return {
          label: handle,
          actorUsernameInput: buildProfileUrl(handle),
          fallbackUsername: handle,
        };
      }
    }
  } catch {
  }

  const handle = normalizeHandle(trimmed);
  return {
    label: handle,
    actorUsernameInput: buildProfileUrl(handle),
    fallbackUsername: handle,
  };
}

function readCaption(item: ApifyInstagramItem): string | null {
  if (typeof item.caption === "string") {
    return normalizeString(item.caption);
  }
  if (item.caption && typeof item.caption === "object" && typeof item.caption.text === "string") {
    return normalizeString(item.caption.text);
  }
  return normalizeString(item.captionText) ?? normalizeString(item.caption_text);
}

function getImages(item: ApifyInstagramItem): ApifyInstagramImage[] {
  if (Array.isArray(item.images) && item.images.length > 0) {
    return item.images;
  }
  if (Array.isArray(item.sidecarImages) && item.sidecarImages.length > 0) {
    return item.sidecarImages;
  }
  if (Array.isArray(item.childPosts) && item.childPosts.length > 0) {
    return item.childPosts;
  }
  return [];
}

function collectSlideImageUrls(image: ApifyInstagramImage): string[] {
  const candidates = typeof image === "string"
    ? [image]
    : [
        image.url, image.displayUrl, image.display_url, image.imageUrl, image.image_url,
        image.displayUrlHD, image.display_url_hd, image.thumbnailUrl, image.thumbnail_url,
        ...(image.image_versions2?.candidates ?? []).map((candidate) => candidate.url),
      ];
  return [...new Set(candidates.map((candidate) => asHttpUrl(candidate)).filter(
    (candidate): candidate is string => typeof candidate === "string" && !INSTAGRAM_HOSTNAMES.has(new URL(candidate).hostname),
  ))].slice(0, 8);
}

function collectImageSlideManifest(item: ApifyInstagramItem): {
  imageSlides?: InstagramImageSlide[];
  imageSlideCount?: number;
} {
  const explicitChildren = item.childPosts?.length ? item.childPosts : item.sidecarImages;
  const slides = explicitChildren?.length
    ? explicitChildren
    : resolvePostType(item) === "sidecar" && item.images?.length
      ? item.images
      : undefined;
  if (!slides) {
    return {};
  }
  return {
    imageSlides: slides.slice(0, MAX_RETAINED_INSTAGRAM_IMAGE_SLIDES).map((slide, index) => ({
      index,
      imageUrls: collectSlideImageUrls(slide).filter((url) => url.length <= 2_048),
      ...(typeof slide === "object" ? { mediaType:
        slide.isVideo === true || slide.is_video === true || /video|reel/iu.test(slide.type ?? "")
          ? "video" as const : /image|photo/iu.test(slide.type ?? "") ? "image" as const : "unknown" as const } : {}),
    })),
    imageSlideCount: slides.length,
  };
}

function pickImageCandidate(image: ApifyInstagramImage): string | null {
  if (typeof image === "string") {
    return asHttpUrl(image);
  }

  return collectSlideImageUrls(image)[0] ?? null;
}

function pickImageFromImagesField(item: ApifyInstagramItem): string | null {
  const images = getImages(item);
  if (images.length === 0) {
    return null;
  }

  return pickImageCandidate(images[0]);
}

function imageSourcePriority(url: string): number {
  const lowerUrl = url.toLowerCase();
  if (lowerUrl.includes("images.apifyusercontent.com")) return 0;
  if (lowerUrl.includes("cdninstagram.com")) return 1;
  if (lowerUrl.includes("fbcdn.net")) return 2;
  return 3;
}

function pickPreferredImageUrl(candidates: Array<string | null | undefined>): string | null {
  const urls = candidates
    .filter((candidate): candidate is string => typeof candidate === "string")
    .map((candidate) => asHttpUrl(candidate))
    .filter((candidate): candidate is string => Boolean(candidate));
  const uniqueUrls = [...new Set(urls)];

  uniqueUrls.sort((left, right) => imageSourcePriority(left) - imageSourcePriority(right));
  return uniqueUrls[0] ?? null;
}

function normalizePostType(type: string | undefined): string | null {
  if (!type) return null;
  const normalized = type.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === "video" || normalized === "graphvideo") return "video";
  if (normalized === "image" || normalized === "photo" || normalized === "graphimage") {
    return "image";
  }
  if (
    normalized === "sidecar" ||
    normalized === "album" ||
    normalized === "carousel" ||
    normalized === "carousel_container" ||
    normalized === "graphsidecar"
  ) {
    return "sidecar";
  }
  return normalized;
}

function resolvePostType(item: ApifyInstagramItem): string | null {
  const describedTypes = [item.type, item.productType, item.mediaType, item.__typename].map(normalizePostType);
  const describedType = describedTypes.find(Boolean) ?? null;
  if (describedTypes.includes("sidecar") || (declaredCarouselCount(item) ?? 0) > 1 ||
    (item.childPosts?.length ?? 0) > 1 || (item.sidecarImages?.length ?? 0) > 1) return "sidecar";
  if (item.isVideo === true || item.is_video === true) {
    return "video";
  }
  return describedType;
}

function selectPrimaryImageUrl(item: ApifyInstagramItem): string | null {
  const postType = resolvePostType(item);
  const displayUrl = pickPreferredImageUrl([
    item.displayUrl,
    item.display_url,
    item.displayUrlHD,
    item.display_url_hd,
    item.thumbnailUrl,
    item.thumbnail_url,
  ]);
  const directImageUrl = pickPreferredImageUrl([item.imageUrl, item.image_url]);
  const firstImage = pickImageFromImagesField(item);

  if (postType === "video") {
    return pickPreferredImageUrl([directImageUrl, displayUrl, firstImage]);
  }

  if (postType === "image") {
    return pickPreferredImageUrl([directImageUrl, displayUrl, firstImage]);
  }

  if (postType === "sidecar") {
    return pickPreferredImageUrl([firstImage, directImageUrl, displayUrl]);
  }

  return pickPreferredImageUrl([directImageUrl, displayUrl, firstImage]);
}

function collectImageUrls(item: ApifyInstagramItem): string[] {
  const candidates = new Set<string>();
  const appendCandidate = (candidate: string | null | undefined) => {
    const value = asHttpUrl(candidate);
    if (value) {
      candidates.add(value);
    }
  };

  appendCandidate(item.displayUrl);
  appendCandidate(item.display_url);
  appendCandidate(item.displayUrlHD);
  appendCandidate(item.display_url_hd);
  appendCandidate(item.imageUrl);
  appendCandidate(item.image_url);
  appendCandidate(item.thumbnailUrl);
  appendCandidate(item.thumbnail_url);

  if (Array.isArray(item.imageUrls)) {
    for (const candidate of item.imageUrls) {
      appendCandidate(candidate);
    }
  }

  if (Array.isArray(item.image_urls)) {
    for (const candidate of item.image_urls) {
      appendCandidate(candidate);
    }
  }

  for (const entry of getImages(item)) {
    const candidate = pickImageCandidate(entry);
    if (candidate) {
      candidates.add(candidate);
    }
  }
  for (const entry of item.childPosts ?? item.sidecarImages ?? []) {
    appendCandidate(pickImageCandidate(entry));
  }

  if (Array.isArray(item.image_versions2?.candidates)) {
    for (const candidate of item.image_versions2.candidates) {
      appendCandidate(candidate.url);
    }
  }

  return [...candidates];
}

export function mapApifyItemToInstagramPost(
  item: ApifyInstagramItem,
  fallbackUsername: string,
): InstagramScrapedPost | null {
  if (item.error !== undefined && item.error !== null) {
    return null;
  }
  const postId = buildPostId(item);
  const instagramPostUrl = buildPostUrl(item);
  const username = readUsername(item, fallbackUsername);
  if (!postId || !instagramPostUrl || !username) {
    return null;
  }

  const parsedPostDate = parsePostDate(item);
  const postedAt = parsedPostDate && Number.isFinite(parsedPostDate.getTime()) ? parsedPostDate : null;
  const primaryImageUrl = selectPrimaryImageUrl(item);
  const imageUrls = collectImageUrls(item);
  if (primaryImageUrl && !imageUrls.includes(primaryImageUrl)) {
    imageUrls.unshift(primaryImageUrl);
  }

  return {
    postId,
    caption: readCaption(item),
    altText: normalizeString(item.alt),
    imageUrl: primaryImageUrl,
    imageUrls,
    ...collectImageSlideManifest(item),
    postType: resolvePostType(item),
    locationName:
      normalizeString(item.locationName) ??
      normalizeString(item.location_name) ??
      normalizeString(item.location?.name),
    instagramPostUrl,
    postedAt: postedAt ? postedAt.toISOString() : null,
    username,
    isPinned: isPinnedApifyItem(item),
  };
}

function declaredCarouselCount(item: ApifyInstagramItem): number | null {
  const counts = [item.carouselMediaCount, item.carousel_media_count, item.childPostsCount, item.imageSlideCount]
    .filter((value): value is number => typeof value === "number");
  if (counts.some((count) => !Number.isInteger(count) || count < 2) || new Set(counts).size > 1) {
    return Number.NaN;
  }
  return counts[0] ?? null;
}

function verifiedCarouselChildren(item: ApifyInstagramItem): ApifyInstagramImage[] | undefined {
  if (item.childPosts?.length) return item.childPosts;
  if (item.sidecarImages?.length) return item.sidecarImages;
  const count = declaredCarouselCount(item);
  return count !== null && count === item.images?.length ? item.images : undefined;
}

export function hasCompleteApifyCarousel(item: ApifyInstagramItem): boolean {
  const children = verifiedCarouselChildren(item);
  const count = declaredCarouselCount(item);
  const childIds = (children ?? []).map((child) => typeof child === "object"
    ? normalizeIdentifier(child.id) ?? normalizeString(child.shortCode) : null).filter(Boolean);
  return Boolean(
    children && children.length >= 2 && children.length <= MAX_RETAINED_INSTAGRAM_IMAGE_SLIDES &&
    new Set(childIds).size === childIds.length &&
    (count === null || count === children.length) &&
    children.every((child) => collectSlideImageUrls(child).some((url) => url.length <= 2_048)),
  );
}

function hasCaptionField(item: ApifyInstagramItem): boolean {
  return item.caption === null || typeof item.caption === "string" ||
    (typeof item.caption === "object" && typeof item.caption?.text === "string") ||
    typeof item.captionText === "string" || typeof item.caption_text === "string";
}

export function needsApifyPostDetails(item: ApifyInstagramItem): boolean {
  const type = resolvePostType(item);
  return !hasCaptionField(item) || !["image", "video", "sidecar"].includes(type ?? "") || !selectPrimaryImageUrl(item) ||
    (type === "sidecar" && !hasCompleteApifyCarousel(item));
}

function canonicalInstagramPostCode(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const [prefix, code] = url.pathname.split("/").filter(Boolean);
    return INSTAGRAM_HOSTNAMES.has(url.hostname) && INSTAGRAM_POST_PATH_PREFIXES.has(prefix) && code
      ? code : null;
  } catch {
    return null;
  }
}

function hasConsistentInstagramPostCode(item: ApifyInstagramItem): boolean {
  const code = canonicalInstagramPostCode(buildPostUrl(item));
  return Boolean(code && [item.shortCode, item.shortcode, item.code]
    .every((candidate) => !candidate || candidate === code));
}

export function mergeApifyPostDetails(
  basic: ApifyInstagramItem,
  detail: ApifyInstagramItem,
): ApifyInstagramItem {
  const basicDate = parsePostDate(basic)?.getTime();
  const detailDate = parsePostDate(detail)?.getTime();
  const basicOwner = normalizeHandle(readUsername(basic, "") ?? "");
  const detailOwner = normalizeHandle(readUsername(detail, "") ?? "");
  const basicCode = canonicalInstagramPostCode(buildPostUrl(basic));
  const detailCode = canonicalInstagramPostCode(buildPostUrl(detail));
  if (
    detail.error != null || !buildPostId(basic) || buildPostId(basic) !== buildPostId(detail) ||
    !basicCode || basicCode !== detailCode || !hasConsistentInstagramPostCode(basic) ||
    !hasConsistentInstagramPostCode(detail) || !basicOwner || basicOwner !== detailOwner ||
    !Number.isFinite(basicDate) || basicDate !== detailDate
  ) {
    throw new Error("Apify post details did not match the fresh source identity, owner and timestamp.");
  }
  const basicCount = declaredCarouselCount(basic);
  const detailCount = declaredCarouselCount(detail);
  const detailChildren = verifiedCarouselChildren(detail);
  const basicChildren = verifiedCarouselChildren(basic);
  if (resolvePostType(basic) === "sidecar" && (
    resolvePostType(detail) !== "sidecar" || !hasCompleteApifyCarousel(detail) ||
    (basicCount !== null && basicCount !== detailChildren?.length) ||
    (detailCount !== null && basicCount !== null && detailCount !== basicCount)
  )) {
    throw new Error("Apify carousel details are incomplete; refusing a cover-only source.");
  }
  if (basicChildren?.length && detailChildren?.length) {
    for (let index = 0; index < basicChildren.length; index += 1) {
      const before = basicChildren[index];
      const after = detailChildren[index];
      const beforeId = typeof before === "object" ? normalizeIdentifier(before.id) ?? normalizeString(before.shortCode) : null;
      const afterId = typeof after === "object" ? normalizeIdentifier(after.id) ?? normalizeString(after.shortCode) : null;
      if (!after || (beforeId && beforeId !== afterId)) {
        throw new Error("Apify carousel details changed a known child identity or order.");
      }
    }
  }
  const merged: ApifyInstagramItem = {
    ...basic,
    ...detail,
    id: basic.id,
    pk: basic.pk,
    postId: basic.postId,
    shortCode: basic.shortCode,
    shortcode: basic.shortcode,
    code: basic.code,
    url: buildPostUrl(basic) ?? undefined,
    ownerUsername: basicOwner,
    // The profile result proves collaboration. Permalink detail responses may omit it.
    coauthorProducers: basic.coauthorProducers,
    timestamp: new Date(basicDate as number).toISOString(),
    isPinned: isPinnedApifyItem(basic),
    is_pinned: false,
    pinned: false,
  };
  if (needsApifyPostDetails(merged)) {
    throw new Error("Apify post details are incomplete; required source fields are still missing.");
  }
  return merged;
}

// Apify can return the same post under a reel URL and a /p/ URL. Collapse
// those before selecting the newest posts or paying for missing slides.
function uniqueBasicPosts(rows: ApifyInstagramItem[]): ApifyInstagramItem[] {
  const sources = new Map<string, ApifyInstagramItem>();
  for (const row of rows) {
    const postId = buildPostId(row);
    if (!postId) continue;
    const key = JSON.stringify([postId, canonicalInstagramPostCode(buildPostUrl(row))]);
    const previous = sources.get(key);
    if (!previous) {
      sources.set(key, row);
      continue;
    }
    const previousNeedsDetails = needsApifyPostDetails(previous);
    const rowNeedsDetails = needsApifyPostDetails(row);
    if (previousNeedsDetails === rowNeedsDetails) {
      // A cover may satisfy the single-image contract even though another
      // permalink has all slides. Upgrade only when the identities agree.
      if (!rowNeedsDetails && resolvePostType(previous) !== "sidecar" && resolvePostType(row) === "sidecar") {
        try {
          sources.set(key, mergeApifyPostDetails(previous, row));
        } catch {
          // A conflicting alias cannot replace the first complete source.
        }
      }
      continue;
    }
    const [incomplete, complete] = previousNeedsDetails ? [previous, row] : [row, previous];
    try {
      // Reuse the normal detail checks, including declared count and known
      // child order. Conflicting data must still go through paid verification.
      sources.set(key, mergeApifyPostDetails(incomplete, complete));
    } catch {
      sources.set(key, incomplete);
    }
  }
  return [...sources.values()];
}

export function selectLatestOriginalNonPinnedPost(
  posts: InstagramScrapedPost[],
  options: {
    pinnedPostPolicy?: InstagramPinnedPostPolicy;
    nowMs?: number;
  } = {},
): InstagramScrapedPost[] {
  const pinnedPostPolicy = options.pinnedPostPolicy ?? "exclude_all";
  const recentPinnedCutoffMs = (options.nowMs ?? Date.now()) - 24 * 60 * 60 * 1_000;
  const newest = posts
    .filter((post) => Number.isFinite(parsePostedAtTimestamp(post.postedAt)))
    .filter((post) => {
      if (post.isPinned !== true) return true;
      return (
        pinnedPostPolicy === "include_recent" &&
        parsePostedAtTimestamp(post.postedAt) >= recentPinnedCutoffMs
      );
    })
    .sort((left, right) => parsePostedAtTimestamp(right.postedAt) - parsePostedAtTimestamp(left.postedAt))[0];
  return newest ? [newest] : [];
}

export function selectRecentOriginalNonPinnedPosts(
  posts: InstagramScrapedPost[],
  options: {
    pinnedPostPolicy?: InstagramPinnedPostPolicy;
    nowMs?: number;
    limit: number;
  },
): InstagramScrapedPost[] {
  const pinnedPostPolicy = options.pinnedPostPolicy ?? "exclude_all";
  const recentPinnedCutoffMs = (options.nowMs ?? Date.now()) - 24 * 60 * 60 * 1_000;
  return posts
    .filter((post) => Number.isFinite(parsePostedAtTimestamp(post.postedAt)))
    .filter((post) =>
      post.isPinned !== true ||
      (pinnedPostPolicy === "include_recent" &&
        parsePostedAtTimestamp(post.postedAt) >= recentPinnedCutoffMs),
    )
    .sort((left, right) => parsePostedAtTimestamp(right.postedAt) - parsePostedAtTimestamp(left.postedAt))
    .slice(0, options.limit);
}

async function listRecentSucceededActorRuns(
  actorIdForPath: string,
  apiToken: string,
  runsLimit: number,
): Promise<ApifyActorRun[]> {
  const query = new URLSearchParams({
    desc: "1",
    limit: String(runsLimit),
    status: "SUCCEEDED",
  });
  const endpoint = `${APIFY_API_BASE_URL}/acts/${encodeURIComponent(actorIdForPath)}/runs?${query.toString()}`;
  const response = await fetch(endpoint, {
    headers: getApifyHeaders(apiToken),
    cache: "no-store",
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Failed to load recent Apify runs: ${response.status}.`);
  }

  const payload = (await response.json()) as ApifyCollectionResponse<ApifyActorRun>;
  return Array.isArray(payload.data?.items) ? payload.data.items : [];
}

function recordApifyFailure(status: number, report?: ScrapeInstagramAccountOptions["onProviderSignal"]) {
  if ([401, 402, 403].includes(status)) report?.("provider_access_blocked");
  else if (status === 429 || status >= 500) report?.("provider_temporarily_unavailable");
}

async function readApify(
  url: string,
  init: RequestInit,
  report?: ScrapeInstagramAccountOptions["onProviderSignal"],
) {
  const response = await fetch(url, init).catch(error => {
    report?.("provider_temporarily_unavailable");
    throw error;
  });
  if (!response.ok) {
    recordApifyFailure(response.status, report);
    await response.body?.cancel();
  }
  return response;
}

async function loadDatasetItemsForRun(
  datasetId: string,
  apiToken: string,
  signal?: AbortSignal,
  report?: ScrapeInstagramAccountOptions["onProviderSignal"],
): Promise<ApifyInstagramItem[]> {
  const query = new URLSearchParams({
    clean: "true",
    format: "json",
  });
  const endpoint = `${APIFY_API_BASE_URL}/datasets/${encodeURIComponent(datasetId)}/items?${query.toString()}`;
  const response = await readApify(endpoint, {
    headers: getApifyHeaders(apiToken),
    cache: "no-store",
    signal,
  }, report);

  if (!response.ok) {
    throw new Error(`Failed to load Apify dataset: ${response.status}.`);
  }

  return (await response.json()) as ApifyInstagramItem[];
}

export async function loadRecentApifyRunPosts(
  options: LoadRecentApifyRunPostsOptions,
): Promise<RecentApifyRunPostsResult> {
  const apiToken = getRequiredEnv("APIFY_API_TOKEN");
  const actorId = normalizeConfiguredApifyActorId(
    process.env.APIFY_INSTAGRAM_ACTOR_ID ?? DEFAULT_APIFY_ACTOR_ID,
  );
  const actorIdForPath = normalizeApifyActorIdForPath(actorId);
  const runsLimit = normalizeRunsLimit(options.runsLimit);
  const handleFilter = new Set(
    (options.handles ?? []).map((handle) => normalizeHandle(handle)).filter(Boolean),
  );
  const runs = await listRecentSucceededActorRuns(actorIdForPath, apiToken, runsLimit);
  const postsByHandle = new Map<string, Map<string, InstagramScrapedPost>>();

  for (let index = 0; index < runs.length; index += 5) {
    const runBatch = runs.slice(index, index + 5);
    const datasetItemsBatch = await Promise.all(
      runBatch.map(async (run) => {
        if (!run.defaultDatasetId) {
          return [];
        }

        try {
          return await loadDatasetItemsForRun(run.defaultDatasetId, apiToken);
        } catch (error) {
          console.error(
            JSON.stringify({
              level: "error",
              event: "apify.instagram.history.dataset_failed",
              runId: run.id ?? null,
              datasetId: run.defaultDatasetId,
              error: error instanceof Error ? error.message : "Unknown Apify dataset error.",
            }),
          );
          return [];
        }
      }),
    );

    for (const [offset, datasetItems] of datasetItemsBatch.entries()) {
      const observedAt = Date.parse(runs[index + offset].finishedAt ?? "");
      for (const item of datasetItems) {
        if (options.onFollowerObservation && handleFilter.size > 0) {
          const observation = readApifyInstagramFollowerObservation(item, observedAt);
          if (observation && handleFilter.has(observation.handle)) options.onFollowerObservation(observation);
        }
        if (!item || typeof item !== "object" || needsApifyPostDetails(item)) {
          continue;
        }
        const post = mapApifyItemToInstagramPost(item, "");
        if (!post) {
          continue;
        }

        const authors = instagramAuthors(item);
        const handle = handleFilter.size ? authors.find((author) => handleFilter.has(author)) : authors[0];
        if (!handle) continue;

        const existingPosts = postsByHandle.get(handle) ?? new Map<string, InstagramScrapedPost>();
        const uniqueKey = `${post.postId}::${post.instagramPostUrl}`;
        if (!existingPosts.has(uniqueKey)) {
          existingPosts.set(uniqueKey, {
            ...attributeToProfile(post, authors, handle),
            username: handle,
          });
        }
        postsByHandle.set(handle, existingPosts);
      }
    }
  }

  const importedPostsByHandle: Record<string, InstagramScrapedPost[]> = {};
  let importedPosts = 0;
  const outputHandles =
    handleFilter.size > 0 ? [...handleFilter] : [...postsByHandle.keys()];

  for (const handle of outputHandles) {
    const posts = [...(postsByHandle.get(handle)?.values() ?? [])];
    posts.sort(
      (left, right) =>
        parsePostedAtTimestamp(right.postedAt) - parsePostedAtTimestamp(left.postedAt),
    );
    importedPosts += posts.length;
    importedPostsByHandle[handle] = posts;
  }

  return {
    runsScanned: runs.length,
    importedPosts,
    importedPostsByHandle,
  };
}

async function readProfileLog(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let log = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return log + decoder.decode();
      bytes += value.byteLength;
      if (bytes > 65_536) return "";
      log += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}

function profileSignal(item: ApifyInstagramItem, handle: string): InstagramProviderSignal | undefined {
  const profileUrl = buildProfileUrl(handle);
  const code = typeof item.error === "string" ? item.error.trim().toLowerCase() : "";
  const exactUrl = item.url === profileUrl || item.url === profileUrl.slice(0, -1);
  const exactUsername = typeof item.username === "string" && item.username.toLowerCase() === handle;
  if (code === "not_found" && item.inputUrl === undefined && exactUsername && exactUrl &&
      item.errorDescription === "Profile does not exist") return "profile_not_found";
  if (item.inputUrl !== profileUrl) return;
  if (["rate_limit", "rate_limited", "too_many_requests", "temporarily_unavailable", "timeout"].includes(code)) {
    return "provider_temporarily_unavailable";
  }
  if (["profile_renamed", "username_changed"].includes(code)) return "profile_renamed";
  if ((item.url && !exactUrl) || (item.username !== undefined && !exactUsername)) return "profile_identity_unconfirmed";
  if (code === "restricted profile" && item.isRestrictedProfile === true && exactUrl && exactUsername) {
    return "profile_restricted";
  }
  if (["profile_private", "private_profile", "private_account"].includes(code)) return "profile_private";
  if (["profile_not_found", "user_not_found", "account_not_found"].includes(code)) return "profile_not_found";
  if (code === "no_items" && typeof item.errorDescription === "string") {
    if (/^(?:this |the )?(?:profile|account) is private[.!]?$/i.test(item.errorDescription.trim())) return "profile_private";
    if (/^(?:this |the )?(?:profile|user|account) (?:was )?not found[.!]?$/i.test(item.errorDescription.trim())) return "profile_not_found";
  }
  if (code === "no_items" && exactUrl && Array.isArray(item.requestErrorMessages) &&
      item.requestErrorMessages.some(message => typeof message === "string" && message.trim())) {
    return "provider_retry_unverified";
  }
}

export async function scrapeInstagramAccount(
  options: ScrapeInstagramAccountOptions,
): Promise<InstagramScrapedPost[]> {
  if (!options.resumeApify && getInstagramScraperProvider() === "instaloader") {
    const target = parseInstagramActorTarget(options.handle);
    const settings = buildApifyInstagramScrapeRequest({
      actorUsernameInput: target.actorUsernameInput,
      resultsLimit: options.resultsLimit,
      daysBack: options.daysBack,
      onlyPostsNewerThan: options.onlyPostsNewerThan,
      noAgeCutoff: options.noAgeCutoff,
      skipPinnedPosts: options.skipPinnedPosts,
      maxTotalChargeUsd: options.maxTotalChargeUsd,
    });
    settings.daysBack = normalizeDaysBack(options.daysBack);
    settings.input.skipPinnedPosts = options.skipPinnedPosts ??
      normalizeApifySkipPinnedPosts(process.env.APIFY_SKIP_PINNED_POSTS);
    const configuredBoundaryMs = options.onlyPostsNewerThan ? Date.parse(options.onlyPostsNewerThan) : NaN;
    const onlyPostsNewerThan = options.noAgeCutoff ? null
      : Number.isFinite(configuredBoundaryMs) ? new Date(configuredBoundaryMs).toISOString()
      : new Date(Date.now() - settings.daysBack * 86_400_000).toISOString();
    const items = await fetchInstaloaderItems({
      target: target.fallbackUsername || target.actorUsernameInput,
      resultsLimit: settings.input.resultsLimit,
      onlyPostsNewerThan,
      skipPinnedPosts: settings.input.skipPinnedPosts,
      pinnedPostPolicy: options.pinnedPostPolicy,
      requestId: options.requestId,
      collectorReadinessChecked: options.collectorReadinessChecked,
      abortAtMs: options.abortAtMs,
      onRequestStarted: options.onRequestStarted,
      onTransportInvoked: options.onTransportInvoked,
    });
    return normalizeInstagramCollection(items, target, options, settings,
      onlyPostsNewerThan === null ? undefined : Date.parse(onlyPostsNewerThan));
  }
  const apiToken = getRequiredEnv("APIFY_API_TOKEN");
  const actorId = normalizeConfiguredApifyActorId(
    process.env.APIFY_INSTAGRAM_ACTOR_ID ?? DEFAULT_APIFY_ACTOR_ID,
  );
  const actorIdForPath = normalizeApifyActorIdForPath(actorId);
  const target = parseInstagramActorTarget(options.handle);
  if (!target.fallbackUsername) {
    throw new Error("Direct paid Apify post fetches require a verified fresh profile source.");
  }
  const requestSettings = buildApifyInstagramScrapeRequest({
    actorUsernameInput: target.actorUsernameInput,
    dailyPinCoverage: options.dailyPinCoverage === true && options.pinnedPostPolicy === "include_recent" &&
      options.skipPinnedPosts === false && options.selectAllEligiblePosts === true && !!options.onApifyRunAccepted,
    resultsLimit: options.resultsLimit,
    daysBack: options.daysBack,
    onlyPostsNewerThan: options.onlyPostsNewerThan,
    noAgeCutoff: options.noAgeCutoff,
    skipPinnedPosts: options.skipPinnedPosts,
    maxTotalChargeUsd: options.maxTotalChargeUsd,
  });
  const { input, runOptions } = requestSettings;
  const boundary = options.resumeApify?.onlyPostsNewerThan ?? input.onlyPostsNewerThan;
  const cutoffMs = Date.parse(boundary);
  if (!Number.isFinite(cutoffMs) || new Date(cutoffMs).toISOString() !== boundary) {
    throw new Error("Invalid Apify receipt cutoff.");
  }
  if (runOptions.maxTotalChargeUsd < MIN_APIFY_PAID_RUN_CHARGE_USD) {
    throw new Error("Apify logical scrape budget is below the provider's $0.005 minimum run cap.");
  }
  const providerRequestTimeoutMs = (runOptions.timeout + 30) * 1_000;
  const preflightLeaseRemainingMs =
    typeof options.abortAtMs === "number" ? options.abortAtMs - Date.now() : Number.POSITIVE_INFINITY;
  if (Number.isFinite(preflightLeaseRemainingMs) && preflightLeaseRemainingMs < 5_000) {
    throw new Error(`Apify scraper lease deadline is too close for ${target.label}.`);
  }
  const abortController = new AbortController();
  const deadlineMs = Math.min(options.abortAtMs ?? Number.POSITIVE_INFINITY, Date.now() + providerRequestTimeoutMs);
  let abortTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!options.resumeApify) await options.onRequestStarted?.();
    const remainingLeaseMs = deadlineMs - Date.now();
    if (remainingLeaseMs < 5_000) {
      throw new Error(`Apify scraper lease deadline expired before transport for ${target.label}.`);
    }
    abortTimer = setTimeout(
      () => abortController.abort(new Error("Apify scraper request exceeded its lease-safe deadline.")),
      remainingLeaseMs,
    );
    abortTimer.unref?.();
    const ensureDeadline = (minimumRemainingMs = 0) => {
      abortController.signal.throwIfAborted();
      if (deadlineMs - Date.now() < minimumRemainingMs) {
        throw new Error(`Apify scraper lease deadline expired before transport for ${target.label}.`);
      }
    };
    const readRun = async (runId: string, waitForFinish?: number): Promise<ApifyActorRun> => {
      ensureDeadline();
      const query = waitForFinish ? `?waitForFinish=${waitForFinish}` : "";
      const response = await readApify(`${APIFY_API_BASE_URL}/actor-runs/${encodeURIComponent(runId)}${query}`, {
        headers: getApifyHeaders(apiToken), cache: "no-store", signal: abortController.signal,
      }, options.onProviderSignal);
      if (!response.ok) throw new Error(`Apify run receipt request failed: ${response.status}.`);
      const payload = await response.json() as { data?: ApifyActorRun };
      if (!payload.data || payload.data.id !== runId) throw new Error("Apify returned an invalid run receipt.");
      return payload.data;
    };
    const startRun = async (phaseInput: ApifyInstagramScrapeRequest["input"], maxTotalChargeUsd: number) => {
      ensureDeadline(5_000);
      const query = new URLSearchParams({
        maxItems: String(phaseInput.username.length > 1 ? phaseInput.username.length : phaseInput.resultsLimit),
        maxTotalChargeUsd: String(maxTotalChargeUsd),
        timeout: String(Math.min(runOptions.timeout, Math.max(1, Math.floor((deadlineMs - Date.now()) / 1_000) - 1))),
        waitForFinish: String(Math.min(60, Math.max(1, Math.floor((deadlineMs - Date.now()) / 1_000) - 1))),
        restartOnError: "false",
      });
      if (runOptions.memory) query.set("memory", String(runOptions.memory));
      const endpoint = `${APIFY_API_BASE_URL}/acts/${encodeURIComponent(actorIdForPath)}/runs?${query.toString()}`;
      console.info(JSON.stringify({
        level: "info",
        event: "apify.instagram.request",
        handles: [target.label],
        actorId,
        ...phaseInput,
        maxTotalChargeUsd,
        logicalMaxTotalChargeUsd: runOptions.maxTotalChargeUsd,
        timeout: Number(query.get("timeout")),
        memory: runOptions.memory ?? null,
      }));
      const requestInit: RequestInit = {
        method: "POST",
        headers: { ...getApifyHeaders(apiToken), "content-type": "application/json" },
        body: JSON.stringify(phaseInput), cache: "no-store", signal: abortController.signal,
      };
      const send = async () => {
        options.onTransportInvoked?.();
        try {
          return await fetch(endpoint, { ...requestInit, redirect: "error" });
        } catch (error) {
          options.onProviderSignal?.("provider_temporarily_unavailable");
          throw error;
        }
      };
      let response = await send();
      if (phaseInput.dataDetailLevel === "basicData" && options.onApifyRunAccepted &&
          response.status === 429 && !options.resumeApify && /^\d$/.test(response.headers.get("retry-after") ?? "")) {
        const delay = Math.max(1, Number(response.headers.get("retry-after"))) * 1_000;
        const rejection = await response.json().catch(() => null);
        if (rejection?.error?.type === "rate-limit-exceeded" && !rejection.data && !rejection.id &&
            !rejection.defaultDatasetId && deadlineMs - Date.now() > delay + 5_000) {
          await new Promise<void>(resolve => setTimeout(resolve, delay));
          ensureDeadline(5_000);
          response = await send();
        }
      }
      if (!response.ok) {
        recordApifyFailure(response.status, options.onProviderSignal);
        if (!response.bodyUsed) await response.body?.cancel();
        throw new Error(`Apify scraper request failed for ${target.label}: ${response.status}.`);
      }
      const run = (await response.json() as { data?: ApifyActorRun }).data;
      if (!run?.id) throw new Error("Apify did not return a paid run receipt.");
      await options.onApifyRunAccepted?.(
        phaseInput.dataDetailLevel === "basicData" ? "basic" : "details",
        { runId: run.id, ...(run.defaultDatasetId ? { datasetId: run.defaultDatasetId } : {}) },
        input.onlyPostsNewerThan,
      );
      return run;
    };
    const runPhase = async (phaseInput: ApifyInstagramScrapeRequest["input"], maxTotalChargeUsd: number) => {
      const recorded = phaseInput.dataDetailLevel === "basicData" ? options.resumeApify?.basic : options.resumeApify?.details;
      if (options.resumeApify && !recorded) throw new Error("Apify read-only recovery has no accepted run for this phase.");
      let run = recorded ? await readRun(recorded.runId) : await startRun(phaseInput, maxTotalChargeUsd);
      const activeStatuses = new Set(["READY", "RUNNING", "TIMING-OUT", "ABORTING"]);
      for (let attempt = 0; activeStatuses.has(run.status ?? "") && attempt < Math.ceil(runOptions.timeout / 60) + 1; attempt += 1) {
        ensureDeadline();
        run = await readRun(run.id as string, Math.min(60, Math.max(1, Math.floor((deadlineMs - Date.now()) / 1_000) - 1)));
      }
      if (run.status !== "SUCCEEDED" || !run.defaultDatasetId) {
        if (!recorded) options.onProviderSignal?.("provider_temporarily_unavailable");
        throw new Error(`Apify paid run did not succeed: ${run.status ?? "unknown"}.`);
      }
      if (recorded?.datasetId && recorded.datasetId !== run.defaultDatasetId) throw new Error("Apify run dataset identity changed.");
      ensureDeadline();
      const items = await loadDatasetItemsForRun(run.defaultDatasetId, apiToken, abortController.signal, options.onProviderSignal);
      if (!Array.isArray(items)) throw new Error("Apify returned an invalid Instagram dataset.");
      return { run, items };
    };
    const basic = await runPhase(input, runOptions.maxTotalChargeUsd);
    if (basic.items.some((item) => item && typeof item === "object" && item.error != null)) {
      const noItemsOnly = basic.items.every((item) => item?.error === "no_items");
      const entry = basic.items[0];
      const handle = normalizeHandle(target.fallbackUsername);
      const url = `https://www.instagram.com/${handle}/`;
      let signal = basic.items.length === 1 && entry ? profileSignal(entry, handle) : undefined;
      let verified = false;
      const exact = entry?.inputUrl === url && entry.url === url && Array.isArray(entry.requestErrorMessages);
      // Restricted profiles sometimes produce a bare no_items row. Only a
      // profile-specific restriction notice can classify a row without URLs.
      if ((!signal || signal === "provider_retry_unverified") && options.onVerifiedEmptyWindow &&
          actorIdForPath === normalizeApifyActorIdForPath(DEFAULT_APIFY_ACTOR_ID) &&
          noItemsOnly && basic.items.length === 1 && (exact || (!entry?.inputUrl && !entry?.url)) &&
          basic.run.id && !options.resumeApify?.details && deadlineMs - Date.now() > 5_000) {
        try {
          const response = await fetch(`${APIFY_API_BASE_URL}/logs/${encodeURIComponent(basic.run.id)}`, {
            headers: getApifyHeaders(apiToken), cache: "no-store", redirect: "error",
            signal: AbortSignal.any([abortController.signal, AbortSignal.timeout(4_000)]),
          });
          if (response.ok && Number(response.headers.get("content-length") ?? 0) <= 65_536) {
            const log = await readProfileLog(response);
            if (restrictedProfileLog(log, handle)) signal = "profile_restricted";
            else if (exact && Array.isArray(entry.requestErrorMessages)) verified = confirmedEmptyProfileLog(log, handle, entry.requestErrorMessages);
          } else {
            if (response.status === 429 || response.status >= 500) signal = "provider_log_unavailable";
            await response.body?.cancel();
          }
        } catch {
          signal = "provider_log_unavailable";
          verified = false;
        }
      }
      if (!verified && signal) options.onProviderSignal?.(signal);
      if (verified) options.onVerifiedEmptyWindow?.();
      else options.onAcquisitionIssue?.({ reason: "provider_error_row" }, noItemsOnly ? "no_items" : undefined);
    }
    const expectedOwner = normalizeHandle(target.fallbackUsername);
    const freshItems = basic.items.filter((item) => {
      if (!item || typeof item !== "object") return false;
      const dateMs = parsePostDate(item)?.getTime();
      return item.error == null && Number.isFinite(dateMs) && (dateMs as number) >= cutoffMs &&
        (dateMs as number) <= Date.now() && hasConsistentInstagramPostCode(item) &&
        instagramAuthors(item).includes(expectedOwner);
    });
    const apifyOptions = { ...options, noAgeCutoff: false };
    if (!freshItems.length && basic.items.length && basic.items.every(item =>
      item && item.error == null && readUsername(item, "") &&
      !instagramAuthors(item).includes(expectedOwner)
    )) {
      options.onProviderSignal?.("profile_identity_unconfirmed");
      options.onAcquisitionIssue?.({ reason: "provider_error_row" });
    }
    const uniqueFresh = uniqueBasicPosts(freshItems);
    const selected = normalizeInstagramCollection(uniqueFresh, target, apifyOptions, requestSettings, cutoffMs, basic.items.length, true);
    const selectedKeys = new Set(selected.map((post) => `${post.postId}::${post.instagramPostUrl}`));
    const uniqueCandidates = uniqueFresh.filter((item) => selectedKeys.has(`${buildPostId(item)}::${buildPostUrl(item)}`));
    const hydrationCandidates = uniqueCandidates.filter(needsApifyPostDetails);
    const readFollowerObservation = (items: ApifyInstagramItem[], run: ApifyActorRun) => {
      if (!options.onFollowerObservation) return;
      const observedAt = Date.parse(run.finishedAt ?? "");
      const observations = items.map((item) => readApifyInstagramFollowerObservation(item, observedAt))
        .filter((observation): observation is InstagramFollowerObservation => observation?.handle === expectedOwner);
      const first = observations[0];
      if (first && observations.every((observation) => observation.count === first.count)) return first;
    };
    let followerObservation = readFollowerObservation(basic.items, basic.run);
    let completeItems = uniqueCandidates;
    if (hydrationCandidates.length > 0) {
      const fetchDetails = async () => {
        if (options.resumeApify) {
          return runPhase({ ...input, dataDetailLevel: "detailedData" }, 0);
        }
        const finishedAtMs = basic.run.finishedAt ? Date.parse(basic.run.finishedAt) : Number.NaN;
        if (!Number.isFinite(finishedAtMs)) throw new Error("Apify billing receipt has no settled completion time; details were not fetched.");
        const settlementDelayMs = Math.max(0, finishedAtMs + 10_000 - Date.now());
        ensureDeadline(settlementDelayMs + 5_000);
        if (settlementDelayMs > 0) {
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => { clearTimeout(timer); reject(abortController.signal.reason); };
            const timer = setTimeout(() => { abortController.signal.removeEventListener("abort", onAbort); resolve(); }, settlementDelayMs);
            abortController.signal.addEventListener("abort", onAbort, { once: true });
          });
        }
        const settledRun = await readRun(basic.run.id as string);
        const actualCharge = settledRun.usageTotalUsd;
        if (settledRun.status !== "SUCCEEDED" || typeof actualCharge !== "number" || !Number.isFinite(actualCharge) || actualCharge < 0) {
          throw new Error("Apify billing receipt has no verified total charge; details were not fetched.");
        }
        let remainingChargeUsd = Math.max(0, Math.floor((runOptions.maxTotalChargeUsd - actualCharge) * 1_000_000 + 0.000001) / 1_000_000);
        const detailUrls = hydrationCandidates.map((item) => {
          const code = canonicalInstagramPostCode(buildPostUrl(item));
          if (!code) throw new Error("Apify fresh source has no verified Instagram permalink for details.");
          return `https://www.instagram.com/p/${code}/`;
        });
        // Detailed data is billed for both the post and its details. Reserve
        // only the shortfall from the unallocated daily budget, before sending.
        const neededMicros = Math.max(5_000, detailUrls.length * 2_300);
        const extraMicros = neededMicros - Math.round(remainingChargeUsd * 1_000_000);
        if (extraMicros > 0 && actualCharge <= runOptions.maxTotalChargeUsd + 1e-9 &&
            await options.reserveDetailSupplement?.(extraMicros)) {
          remainingChargeUsd = neededMicros / 1_000_000;
        }
        if (remainingChargeUsd < MIN_APIFY_PAID_RUN_CHARGE_USD) {
          throw new Error("Apify logical scrape budget cannot fund complete post details; refusing an incomplete source.");
        }
        return runPhase({ ...input, username: detailUrls, resultsLimit: 1, dataDetailLevel: "detailedData" }, remainingChargeUsd);
      };
      let details: Awaited<ReturnType<typeof fetchDetails>> | undefined;
      try {
        details = await fetchDetails();
      } catch (error) {
        if (!options.onAcquisitionIssue || (options.resumeApify?.details && !options.finalApifyReadAttempt) ||
            (!options.resumeApify && options.onApifyRunAccepted)) throw error;
      }
      const hydrated = new Map<ApifyInstagramItem, ApifyInstagramItem>();
      for (const candidate of hydrationCandidates) {
        try {
          if (!details) throw new Error("Apify post details unavailable.");
          const matches = details.items.filter((item) => item && buildPostId(item) === buildPostId(candidate));
          if (matches.length !== 1) throw new Error("Apify did not return exactly one complete detail result per fresh post.");
          hydrated.set(candidate, mergeApifyPostDetails(candidate, matches[0]));
        } catch (error) {
          if (!options.onAcquisitionIssue) throw error;
          options.onAcquisitionIssue({ reason: details ? "incomplete_post_details" : "details_unavailable",
            postId: buildPostId(candidate)?.slice(0, 128) });
        }
      }
      completeItems = [];
      for (const candidate of uniqueCandidates) {
        const complete = needsApifyPostDetails(candidate) ? hydrated.get(candidate) : candidate;
        if (complete) completeItems.push(complete);
      }
      const hydratedIds = new Set([...hydrated.keys()].map(buildPostId));
      if (details) followerObservation ??= readFollowerObservation(details.items.filter((item) => item && hydratedIds.has(buildPostId(item))), details.run);
    }
    if (followerObservation) options.onFollowerObservation?.(followerObservation);
    if (hydrationCandidates.length === 0) return selected;
    return normalizeInstagramCollection(completeItems, target, apifyOptions, requestSettings, cutoffMs, basic.items.length, true);
  } finally {
    clearTimeout(abortTimer);
  }
}

function normalizeInstagramCollection(
  rawItems: ApifyInstagramItem[],
  target: ReturnType<typeof parseInstagramActorTarget>,
  options: ScrapeInstagramAccountOptions,
  requestSettings: ApifyInstagramScrapeRequest,
  transportBoundaryMs = Number.NEGATIVE_INFINITY,
  rawItemCount = rawItems.length,
  frozenWindow = false,
): InstagramScrapedPost[] {
  const resultsLimit = requestSettings.input.resultsLimit;
  const cutoff = options.noAgeCutoff ? Number.NEGATIVE_INFINITY
    : frozenWindow ? transportBoundaryMs : Math.max(Date.now() - requestSettings.daysBack * 86_400_000, transportBoundaryMs);
  const expectedProfileOwner = normalizeHandle(target.fallbackUsername);
  const scrapedPosts = rawItems
    .map((item) => {
      const post = mapApifyItemToInstagramPost(item, target.fallbackUsername || target.label);
      if (!post || !expectedProfileOwner) return post;
      const authors = instagramAuthors(item);
      if (authors.includes(expectedProfileOwner)) return attributeToProfile(post, authors, expectedProfileOwner);
      return normalizeHandle(post.username) === expectedProfileOwner ? post : null;
    })
    .filter((item): item is InstagramScrapedPost => {
      if (!item) {
        return false;
      }
      return !item.postedAt || parsePostedAtTimestamp(item.postedAt) >= cutoff;
    });

  const uniqueTopLevelPosts = new Map<string, InstagramScrapedPost>();
  for (const post of scrapedPosts) {
    const uniqueKey = `${post.instagramPostUrl}::${post.postId}`;
    if (!uniqueTopLevelPosts.has(uniqueKey)) {
      uniqueTopLevelPosts.set(uniqueKey, post);
    }
  }

  const normalizedTopLevelPosts = [...uniqueTopLevelPosts.values()];
  normalizedTopLevelPosts.sort(
    (left, right) =>
      parsePostedAtTimestamp(right.postedAt) - parsePostedAtTimestamp(left.postedAt),
  );

  const selectionTime = frozenWindow ? cutoff + APIFY_RECENT_WINDOW_MS : undefined;
  const result = options.selectAllEligiblePosts
    ? selectRecentOriginalNonPinnedPosts(normalizedTopLevelPosts, {
        pinnedPostPolicy: options.pinnedPostPolicy,
        nowMs: selectionTime,
        limit: resultsLimit,
      })
    : options.pinnedPostPolicy
    ? selectLatestOriginalNonPinnedPost(normalizedTopLevelPosts, {
        pinnedPostPolicy: options.pinnedPostPolicy,
        nowMs: selectionTime,
      })
    : options.skipPinnedPosts
    ? selectLatestOriginalNonPinnedPost(normalizedTopLevelPosts)
    : normalizedTopLevelPosts.slice(0, resultsLimit);
  Object.defineProperty(result, INSTAGRAM_SCRAPE_RAW_ITEM_COUNT, {
    value: rawItemCount,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return result;
}
