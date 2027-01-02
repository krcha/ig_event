import type { Doc, Id } from "../../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../../_generated/server";
import {
  buildVenueIdentityClaims,
  type VenueIdentityClaim,
} from "../../../lib/domain/venues/venue-resolver";
import {
  normalizeHandle,
  normalizeVenueComparableText,
} from "../../../lib/pipeline/venue-normalization";
import { upsertClaim } from "../../venueIdentities";
import {
  eventDomainMigrationBatchArgs,
  eventDomainMigrationBatchResult,
  recordEventDomainMigrationProgress,
  type EventDomainMigrationBatchArgs,
  type EventDomainMigrationBatchCounts,
} from "./eventDomainShared";

export const REVIEWED_OFFICIAL_VENUE_DIRECTORY_ADDITIONS_KEY =
  "reviewed-official-venue-directory-additions-v1";

const AUDIT_ACTION = "reviewed_official_venue_directory_added";
const AUDIT_NOTE =
  "Human-reviewed official venue directory addition. This does not enroll an Instagram ingestion source.";
const MAX_VENUE_DIRECTORY = 2_000;
const MAX_HANDLE_CANDIDATES = 2;
const MAX_IDENTITIES_PER_CLAIM = 50;
const MAX_IDENTITIES_PER_VENUE_KIND = 50;
const MAX_AUDIT_ROWS_PER_VENUE = 100;

type ReviewedVenueSpec = {
  aliases: readonly string[];
  instagramHandle: string;
  location: string;
  name: string;
  evidenceUrl?: string;
  pin?: { latitude: number; longitude: number; source: string };
};

export const REVIEWED_OFFICIAL_VENUE_DIRECTORY_ADDITIONS = [
  {
    aliases: [
      "Vinarija Zvonko Bogdan Palić",
      "Vinarije Zvonko Bogdan",
      "Vinariji Zvonko Bogdan",
    ],
    instagramHandle: "vinarijazvonkobogdan",
    location: "Kanjiški put 45, Palić",
    name: "Vinarija Zvonko Bogdan",
  },
  {
    aliases: [
      "Botanical Garden Jevremovac",
      "Jevremovac Botanical Garden",
      "Botaničkoj bašti Jevremovac",
      "Jevremovac",
    ],
    instagramHandle: "belgrade_botanical_garden",
    location: "Takovska 43, Beograd",
    name: "Botanička bašta Jevremovac",
  },
] as const satisfies readonly ReviewedVenueSpec[];

const NOVEMBER_PROGRAMME_VENUES: readonly ReviewedVenueSpec[] = [
  {
    name: "Bife Ipče", aliases: [], instagramHandle: "bifeipce",
    location: "Uzun Mirkova 7, Beograd",
    evidenceUrl: "https://wolt.com/sr/srb/belgrade/restaurant/bife-ipce",
  },
  {
    name: "Dvorana Kulturnog centra Beograda", aliases: ["Dvorana KCB"],
    instagramHandle: "", location: "Kolarčeva 6, Beograd",
    evidenceUrl: "https://www.kcb.org.rs/premises/dvorana-kulturnog-centra/",
  },
  {
    name: "Likovna galerija Kulturnog centra Beograda", aliases: ["Likovna galerija KCB"],
    instagramHandle: "", location: "Knez Mihailova 6, Beograd",
    evidenceUrl: "https://www.kcb.org.rs/premises/likovna-galerija/",
  },
];

const BRANCH_KEY = "block-radnicki-january-2027-v1";
const JANUARY_PROGRAMME_KEY = "reviewed-january-programme-venues-2027-v1";
// A promoter's account is never a branch's identity. A blank handle keeps
// the venue searchable by name without attaching the wrong Instagram profile.
const JANUARY_PROGRAMME_VENUES = [
  {
    name: "Prošlost – Klub Budućnost", aliases: ["Prošlost"], instagramHandle: "",
    location: "Bulevar vojvode Bojovića 30, Beton hala, Beograd",
    evidenceUrl: "https://www.instagram.com/p/DhimRcth2hJ/",
  },
  {
    name: "Troika Bar", aliases: ["Troika"], instagramHandle: "troika.bg",
    location: "Njegoševa 10, Beograd",
    evidenceUrl: "https://www.beogradnocu.com/barovi-u-beogradu/troika-bar/",
  },
  {
    name: "Klub Barba", aliases: ["Club Barba"], instagramHandle: "",
    location: "Cara Dušana 6, Zemun, Beograd",
    evidenceUrl: "https://barba.rs/",
  },
  {
    name: "Klub Feedback", aliases: ["Feedback"], instagramHandle: "",
    location: "Balkanska 2a, Niš",
    evidenceUrl: "https://afterglow.rs/en/events/53718354-158e-4833-a019-91d5bb499e0d",
  },
  {
    name: "Pivo i Kobaja Garage", aliases: ["PiK Garage"], instagramHandle: "",
    location: "Bulevar umetnosti 4, Novi Beograd",
    evidenceUrl: "https://pivoikobaja.rs/kontakt/",
  },
  {
    name: "Wild Cherry", aliases: [], instagramHandle: "",
    location: "Braće Krsmanović 8, Beograd",
    evidenceUrl: "https://www.instagram.com/p/Dhitm0it3H9/",
  },
  {
    name: "Delice", aliases: ["Delice Vračar"], instagramHandle: "",
    location: "Molerova 16, Beograd",
    evidenceUrl: "https://www.instagram.com/p/DhiZUfUgEeR/",
  },
  {
    name: "Lasta Gradski Club", aliases: ["Gradski klub Lasta", "Lasta Club"],
    instagramHandle: "lasta_gradski_club", location: "Beton hala, Karađorđeva 2-4, Beograd",
    evidenceUrl: "https://lastabelgrade.com/kontakt/",
  },
  {
    name: "Opservatorijum", aliases: ["Opservatorium"], instagramHandle: "opservatorijum_",
    location: "Karađorđeva 44, prvi sprat, Beograd",
    evidenceUrl: "https://www.instagram.com/p/DhgPyvEKqb8/",
  },
  {
    name: "Ledena dvorana Pionir", aliases: ["Hala Pionir, ledena dvorana"], instagramHandle: "",
    location: "Čarlija Čaplina 39, Beograd",
    evidenceUrl: "https://www.danubeogradu.rs/2026/10/ledena-dvorana-pionir-klizanje-2026-27-termini-cene-ulaznica-i-skola-klizanja/",
  },
  {
    name: "Studio GOBO", aliases: ["Gobo"], instagramHandle: "studio_gobo",
    location: "Kralja Aleksandra 14, Novi Sad",
    evidenceUrl: "https://photostudiogobo.com/contacts",
  },
  {
    name: "TK Match and Play", aliases: ["Match and Play hall", "Match'n Play"], instagramHandle: "",
    location: "Bulevar vojvode Mišića 24, Beograd",
    evidenceUrl: "https://match-n-play.rs/gallery/table-tennis/",
  },
  {
    name: "Peti Kupe", aliases: [], instagramHandle: "",
    location: "Trnjanska 5, Zagreb, Hrvatska",
    evidenceUrl: "https://petikupe.com/kontakt/",
  },
  {
    name: "Gerila Bar", aliases: ["Gerila Novi Sad"], instagramHandle: "",
    location: "Trifkovićev trg 3, Novi Sad",
    evidenceUrl: "https://www.planplus.rs/bar-gerila/42526",
  },
  {
    name: "KUD Gradimir", aliases: [], instagramHandle: "",
    location: "Mileševska 42a, Beograd",
    evidenceUrl: "https://kudgradimir.org.rs/",
  },
  {
    name: "Toplocentrala", aliases: ["Топлоцентрала"], instagramHandle: "",
    location: "5 Emil Bersinski Str., Sofia, Bulgaria",
    evidenceUrl: "https://toplocentrala.bg/en/contact",
  },
  {
    name: "SKC Baza", aliases: [], instagramHandle: "skc.baza",
    location: "Cetinjska 15, Beograd",
    evidenceUrl: "https://ra.co/clubs/286950",
  },
  {
    name: "Kulturni centar Pančeva", aliases: ["Kulturni centar Pančevo"], instagramHandle: "",
    location: "Miloša Crnjanskog 2, Pančevo",
    evidenceUrl: "https://www.kulturnicentarpanceva.rs/sr/",
  },
  {
    // The NIS offices in Belgrade and Novi Sad share the same generic label.
    name: "Poslovni centar NIS – Novi Sad", aliases: [], instagramHandle: "",
    location: "Narodnog fronta 12, Novi Sad",
    evidenceUrl: "https://www.nis.rs/kontakt",
  },
  {
    name: "ICIKUM", aliases: [], instagramHandle: "",
    location: "Kemala Kapetanovića 17, Sarajevo, Bosna i Hercegovina",
    evidenceUrl: "https://icikum.ba/kontakt/",
  },
  {
    name: "Hala Jezero", aliases: ["Sportska hala Jezero"], instagramHandle: "",
    location: "Grada Sirena 15, Kragujevac",
    evidenceUrl: "https://halajezero.com/kontakt/",
  },
  {
    name: "Novosadski sajam – Master hala", aliases: ["Master hala", "Master hala Novosadskog sajma"], instagramHandle: "",
    location: "Hajduk Veljkova 11, Novi Sad",
    evidenceUrl: "https://sajam.net/sr/kongres/cenovnik-i-prijava",
  },
] as const satisfies readonly (ReviewedVenueSpec & { evidenceUrl: string })[];

const TOUR_PROGRAMME_KEY = "reviewed-regional-programme-venues-2027-01-v1";
// Avoid generic aliases like "Centar za kulturu". Only the physical venue
// can claim an Instagram identity, never a touring artist or ticket office.
const TOUR_PROGRAMME_VENUES = [
  {
    name: "Močvara", aliases: ["Klub Močvara", "Močvara Zagreb"],
    instagramHandle: "mochvara", location: "Trnjanska struga 34, Zagreb, Hrvatska",
    evidenceUrl: "https://mochvara.hr/",
    pin: { latitude: 45.791, longitude: 15.97622, source: "https://mapcarta.com/N5035774994" },
  },
  {
    name: "Club Pave", aliases: ["Клуб Паве", "Club Pave Sofia"],
    instagramHandle: "club.pave.sofia", location: "William Gladstone 68, Sofija, Bugarska",
    evidenceUrl: "https://rockradar.bg/venue/club-pave?lang=en",
    pin: { latitude: 42.6917327, longitude: 23.3239905, source: "https://www.oink.bg/biz/klub_pave" },
  },
  // The campus building is distinct from Fabrika, which has the same operator.
  {
    name: "SKCNS", aliases: ["Studentski kulturni centar Novi Sad", "SKC Novi Sad", "SKC NS"],
    instagramHandle: "skc.ns", location: "Vladimira Perića Valtera 5, Novi Sad",
    evidenceUrl: "https://skcns.org/contact/",
    pin: { latitude: 45.24454, longitude: 19.85219, source: "https://mapcarta.com/W222832766" },
  },
  // Dom omladine Pančevo also runs other rooms. Leave its account unassigned.
  {
    name: "Dvorana Apolo", aliases: ["Dvorana Apolo Pančevo", "Apolo Pančevo"],
    instagramHandle: "", location: "Maksima Gorkog 6, Pančevo",
    evidenceUrl: "https://domomladinepancevo.rs/?page_id=6021",
    pin: { latitude: 44.868994, longitude: 20.643534, source: "https://www.planplus.rs/dvorana-apolo/66465" },
  },
  {
    name: "Hotel Izvor", aliases: ["Hotel Izvor Aranđelovac"],
    instagramHandle: "hotelizvor", location: "Mišarska 2b, Aranđelovac",
    evidenceUrl: "https://a-hotel-izvor.com/rs/hotel-izvor/kontakt.html",
    pin: { latitude: 44.3085437, longitude: 20.5497464, source: "https://a-hotel-izvor.com/rs/hotel-izvor/kontakt.html" },
  },
  {
    name: "Kulturni centar Čačak", aliases: ["Kulturni centar „Bora Đorđević” Čačak", "Dom kulture Čačak", "KC Čačak"],
    instagramHandle: "kulturnicentarcacak", location: "Trg narodnog ustanka 2, Čačak",
    evidenceUrl: "https://kulturnicentarcacak.org/?page_id=1965",
    pin: { latitude: 43.892064, longitude: 20.349409, source: "https://www.planplus.rs/dom-kulture-cacak/111" },
  },
  {
    name: "Sportska hala Vranje", aliases: [],
    instagramHandle: "", location: "Bulevar patrijarha Pavla 1, Vranje",
    evidenceUrl: "https://www.sportskahalavranje.rs/kontakt/",
    pin: { latitude: 42.546687, longitude: 21.905612, source: "https://www.planplus.rs/sportska-hala-vranje/25519" },
  },
  {
    name: "Svečana sala Hilston", aliases: ["Svečana sala Hilston Vršac"],
    instagramHandle: "", location: "Panonska 53-55, Vršac",
    evidenceUrl: "https://webtrag.rs/sala-za-bankete/vrsac",
    pin: { latitude: 45.1285296, longitude: 21.3113047, source: "https://restaurantguru.com/Svecana-sala-HILSTON-Vrsac" },
  },
  {
    name: "Srednjoškolski centar Velika Gorica", aliases: ["Srednja strukovna škola Velika Gorica"],
    instagramHandle: "", location: "Ulica kralja Stjepana Tomaševića 21, Velika Gorica, Hrvatska",
    evidenceUrl: "https://ss-strukovna-velikagorica.skole.hr/kontakti/",
    pin: { latitude: 45.71941, longitude: 16.07226, source: "https://mapcarta.com/N1329560913" },
  },
  {
    name: "Gradski kulturni centar Užice", aliases: ["GKC Užice"],
    instagramHandle: "gkcuzice", location: "Trg Svetog Save 11, Užice",
    evidenceUrl: "https://uzice.rs/javne_sluzbe/gradski-kulturni-centar/",
    pin: { latitude: 43.85647, longitude: 19.84354, source: "https://mapcarta.com/W196929881" },
  },
  {
    name: "Centar za kulturu Valjevo", aliases: ["CZK Valjevo"],
    instagramHandle: "", location: "Čika Ljubina 5, Valjevo",
    evidenceUrl: "https://czk.rs/kontakt/",
    pin: { latitude: 44.269298, longitude: 19.887207, source: "https://www.planplus.rs/centar-za-kulturu-valjevo/9867" },
  },
  {
    name: "Kulturni centar Zrenjanina", aliases: ["Kulturni centar Zrenjanin", "KC Zrenjanin"],
    instagramHandle: "kulturnicentarzr", location: "Narodne omladine 1, Zrenjanin",
    evidenceUrl: "https://kczr.org/kontakt/",
    pin: { latitude: 45.378315, longitude: 20.389778, source: "https://www.planplus.rs/kulturni-centar-zrenjanina/13589" },
  },
  {
    name: "Centar za kulturu Požarevac", aliases: ["CZK Požarevac", "CK Požarevac"],
    instagramHandle: "kulturapozarevac", location: "Jovana Šerbanovića 1, Požarevac",
    evidenceUrl: "https://czkpo.rs/",
    pin: { latitude: 44.61905, longitude: 21.187624, source: "https://www.planplus.rs/centar-za-kulturu-pozarevac/16120" },
  },
] as const satisfies readonly (ReviewedVenueSpec & {
  pin: NonNullable<ReviewedVenueSpec["pin"]>;
  evidenceUrl: string;
})[];

type DirectoryReview = { key: string; specs: readonly ReviewedVenueSpec[] };
const originalReview: DirectoryReview = {
  key: REVIEWED_OFFICIAL_VENUE_DIRECTORY_ADDITIONS_KEY,
  specs: REVIEWED_OFFICIAL_VENUE_DIRECTORY_ADDITIONS,
};

function auditNote(spec: ReviewedVenueSpec, actor: string): string {
  if (actor === TOUR_PROGRAMME_KEY && spec.pin) {
    return `Reviewed venue address ${spec.evidenceUrl}. Map reference ${spec.pin.source}. Instagram ingestion remains disabled.`;
  }
  if (actor === BRANCH_KEY) return "Branch and city confirmed. No street or map pin inferred. " + spec.evidenceUrl;
  if (actor === JANUARY_PROGRAMME_KEY) {
    return `Source-verified physical venue address. Instagram ingestion remains disabled. Source: ${spec.evidenceUrl}`;
  }
  return spec.evidenceUrl ? `${AUDIT_NOTE} Physical address: ${spec.evidenceUrl}` : AUDIT_NOTE;
}

type ReviewedVenue = Doc<"venues">;
type ReviewedVenueIdentity = Doc<"venueIdentities">;

type SpecInspection = {
  claims: VenueIdentityClaim[];
  issues: string[];
  spec: ReviewedVenueSpec;
  state: "blocked" | "post_apply" | "pre_apply";
};

type Inspection = {
  issues: string[];
  specs: SpecInspection[];
  state: "blocked" | "post_apply" | "pre_apply";
};

function stableUniqueById<T extends { _id: unknown }>(rows: readonly T[]): T[] {
  return [...new Map(rows.map((row) => [String(row._id), row])).values()];
}

function expectedVenueRecord(spec: ReviewedVenueSpec) {
  const handle = normalizeHandle(spec.instagramHandle);
  return {
    aliases: [...spec.aliases],
    category: "venue" as const,
    instagramHandle: handle,
    location: spec.location,
    name: spec.name,
    ...(spec.pin ? { latitude: spec.pin.latitude, longitude: spec.pin.longitude } : {}),
    ...(handle ? { normalizedInstagramHandle: handle } : {}),
    publicStatus: "published" as const,
    scrapeActive: false,
  };
}

function expectedClaims(spec: ReviewedVenueSpec): VenueIdentityClaim[] {
  return buildVenueIdentityClaims(expectedVenueRecord(spec));
}

function exactVenueRecord(
  venue: ReviewedVenue,
  spec: ReviewedVenueSpec,
): boolean {
  const expected = expectedVenueRecord(spec);
  return (
    venue.name === expected.name &&
    venue.category === expected.category &&
    venue.instagramHandle === expected.instagramHandle &&
    venue.normalizedInstagramHandle === expected.normalizedInstagramHandle &&
    venue.location === expected.location &&
    (!spec.pin || (venue.latitude === spec.pin.latitude && venue.longitude === spec.pin.longitude)) &&
    venue.publicStatus === expected.publicStatus &&
    venue.scrapeActive === expected.scrapeActive &&
    JSON.stringify(venue.aliases ?? []) === JSON.stringify(expected.aliases)
  );
}

function exactIdentity(
  identity: ReviewedVenueIdentity,
  venueId: Id<"venues">,
  claim: VenueIdentityClaim,
): boolean {
  return (
    identity.venueId === venueId &&
    identity.kind === claim.kind &&
    identity.provider === claim.provider &&
    identity.rawValue === claim.rawValue &&
    identity.normalizedValue === claim.normalizedValue &&
    identity.active === true &&
    identity.source === "venue_record"
  );
}

function beforeAuditJson(): string {
  return JSON.stringify({ present: false });
}

function afterAuditJson(
  venueId: Id<"venues">,
  spec: ReviewedVenueSpec,
  claims: readonly VenueIdentityClaim[],
): string {
  return JSON.stringify({
    identities: claims.map((claim) => ({
      active: true,
      kind: claim.kind,
      normalizedValue: claim.normalizedValue,
      ...(claim.provider ? { provider: claim.provider } : {}),
      rawValue: claim.rawValue,
      source: "venue_record",
    })),
    venue: {
      ...expectedVenueRecord(spec),
      venueId: String(venueId),
    },
  });
}

async function loadVenueCandidates(
  ctx: MutationCtx,
  handle: string,
): Promise<ReviewedVenue[]> {
  const normalizedHandle = normalizeHandle(handle);
  const batches = await Promise.all([
    ctx.db
      .query("venues")
      .withIndex("by_normalizedInstagramHandle", (q) =>
        q.eq("normalizedInstagramHandle", normalizedHandle),
      )
      .take(MAX_HANDLE_CANDIDATES + 1),
    ctx.db
      .query("venues")
      .withIndex("by_instagramHandle", (q) =>
        q.eq("instagramHandle", normalizedHandle),
      )
      .take(MAX_HANDLE_CANDIDATES + 1),
    ctx.db
      .query("venues")
      .withIndex("by_instagramHandle", (q) =>
        q.eq("instagramHandle", `@${normalizedHandle}`),
      )
      .take(MAX_HANDLE_CANDIDATES + 1),
  ]);
  return stableUniqueById(batches.flat());
}

async function loadClaimIdentities(
  ctx: MutationCtx,
  claim: VenueIdentityClaim,
): Promise<ReviewedVenueIdentity[]> {
  const normalizedName = normalizeVenueComparableText(claim.rawValue);
  const normalizedProvider = normalizeHandle(claim.rawValue);
  const batches = await Promise.all([
    ...(["canonical_name", "alias", "historical_alias"] as const).map((kind) =>
      normalizedName
        ? ctx.db
            .query("venueIdentities")
            .withIndex("by_kind_normalized", (q) =>
              q.eq("kind", kind).eq("normalizedValue", normalizedName),
            )
            .take(MAX_IDENTITIES_PER_CLAIM + 1)
        : Promise.resolve([] as ReviewedVenueIdentity[]),
    ),
    normalizedProvider
      ? ctx.db
          .query("venueIdentities")
          .withIndex("by_provider_normalized", (q) =>
            q
              .eq("provider", "instagram")
              .eq("normalizedValue", normalizedProvider),
          )
          .take(MAX_IDENTITIES_PER_CLAIM + 1)
      : Promise.resolve([] as ReviewedVenueIdentity[]),
  ]);
  return stableUniqueById(batches.flat());
}

async function loadVenueIdentities(
  ctx: MutationCtx,
  venueId: Id<"venues">,
): Promise<{ identities: ReviewedVenueIdentity[]; overBound: boolean }> {
  const batches = await Promise.all(
    (
      [
        "canonical_name",
        "alias",
        "historical_alias",
        "provider_account",
      ] as const
    ).map((kind) =>
      ctx.db
        .query("venueIdentities")
        .withIndex("by_venue_kind", (q) =>
          q.eq("venueId", venueId).eq("kind", kind),
        )
        .take(MAX_IDENTITIES_PER_VENUE_KIND + 1),
    ),
  );
  return {
    identities: batches.flat(),
    overBound: batches.some(
      (batch) => batch.length > MAX_IDENTITIES_PER_VENUE_KIND,
    ),
  };
}

async function loadVenueAuditRows(
  ctx: MutationCtx,
  venueId: Id<"venues">,
): Promise<{ overBound: boolean; rows: Doc<"venueAuditLog">[] }> {
  const rows = await ctx.db
    .query("venueAuditLog")
    .withIndex("by_venue", (q) => q.eq("venueId", venueId))
    .take(MAX_AUDIT_ROWS_PER_VENUE + 1);
  return {
    overBound: rows.length > MAX_AUDIT_ROWS_PER_VENUE,
    rows: rows.slice(0, MAX_AUDIT_ROWS_PER_VENUE),
  };
}

function comparableVenueValues(venue: ReviewedVenue): Set<string> {
  return new Set(
    [venue.name, ...(venue.aliases ?? [])]
      .map((value) => normalizeVenueComparableText(value))
      .filter(Boolean),
  );
}

function exactAuditRows(
  rows: readonly Doc<"venueAuditLog">[],
  venueId: Id<"venues">,
  spec: ReviewedVenueSpec,
  claims: readonly VenueIdentityClaim[],
  actor: string,
): boolean {
  const matches = rows.filter((row) => row.action === AUDIT_ACTION);
  return (
    matches.length === 1 &&
    matches[0].actor === actor &&
    matches[0].note === auditNote(spec, actor) &&
    matches[0].beforeJson === beforeAuditJson() &&
    matches[0].afterJson === afterAuditJson(venueId, spec, claims)
  );
}

async function inspectReviewedOfficialVenueDirectoryAdditions(
  ctx: MutationCtx,
  review: DirectoryReview,
): Promise<Inspection> {
  const venueDirectory = await ctx.db
    .query("venues")
    .take(MAX_VENUE_DIRECTORY + 1);
  const directoryOverBound = venueDirectory.length > MAX_VENUE_DIRECTORY;
  const boundedDirectory = venueDirectory.slice(0, MAX_VENUE_DIRECTORY);
  const inspections: SpecInspection[] = [];

  for (const spec of review.specs) {
    const claims = expectedClaims(spec);
    const issues: string[] = [];
    if (directoryOverBound) issues.push("venue_directory_over_bound");
    const candidates = spec.instagramHandle
      ? await loadVenueCandidates(ctx, spec.instagramHandle)
      : boundedDirectory.filter((row) =>
          normalizeVenueComparableText(row.name) === normalizeVenueComparableText(spec.name));
    if (candidates.length > 1) issues.push(spec.instagramHandle ? "venue_handle_not_unique" : "venue_name_not_unique");
    const venue = candidates.length === 1 ? candidates[0] : null;
    if (venue && !exactVenueRecord(venue, spec)) {
      issues.push("venue_shape_drifted");
    }

    const expectedComparableValues = new Set(
      [spec.name, ...spec.aliases]
        .map((value) => normalizeVenueComparableText(value))
        .filter(Boolean),
    );
    const conflictingDirectoryRows = boundedDirectory.filter(
      (candidate) =>
        candidate._id !== venue?._id &&
        [...comparableVenueValues(candidate)].some((value) =>
          expectedComparableValues.has(value),
        ),
    );
    if (conflictingDirectoryRows.length > 0) {
      issues.push("venue_name_or_alias_owned_by_unexpected_venue");
    }

    const claimIdentityBatches = await Promise.all(
      claims.map((claim) => loadClaimIdentities(ctx, claim)),
    );
    if (
      claimIdentityBatches.some(
        (identities) => identities.length > MAX_IDENTITIES_PER_CLAIM,
      )
    ) {
      issues.push("identity_claim_set_over_bound");
    }
    const conflictingClaimIdentity = claimIdentityBatches.some((identities) =>
      identities.some((identity) => identity.venueId !== venue?._id),
    );
    if (conflictingClaimIdentity) {
      issues.push("identity_claim_owned_by_unexpected_venue");
    }

    let auditRows: Doc<"venueAuditLog">[] = [];
    let postState = false;
    if (venue) {
      const [loadedVenueIdentities, loadedAuditRows] = await Promise.all([
        loadVenueIdentities(ctx, venue._id),
        loadVenueAuditRows(ctx, venue._id),
      ]);
      if (loadedVenueIdentities.overBound) {
        issues.push("venue_identity_set_over_bound");
      }
      if (loadedAuditRows.overBound) issues.push("venue_audit_set_over_bound");
      auditRows = loadedAuditRows.rows;
      const expectedIdentityKeys = new Set(
        claims.map((claim) => `${claim.kind}:${claim.normalizedValue}`),
      );
      const exactIdentitySet =
        loadedVenueIdentities.identities.length === claims.length &&
        claims.every((claim) =>
          loadedVenueIdentities.identities.some((identity) =>
            exactIdentity(identity, venue._id, claim),
          ),
        ) &&
        loadedVenueIdentities.identities.every((identity) =>
          expectedIdentityKeys.has(
            `${identity.kind}:${identity.normalizedValue}`,
          ),
        );
      postState =
        exactVenueRecord(venue, spec) &&
        exactIdentitySet &&
        exactAuditRows(auditRows, venue._id, spec, claims, review.key);
      if (issues.length === 0 && !postState) {
        issues.push("venue_addition_partial_or_unknown_state");
      }
    }

    const preState = Boolean(
      !venue &&
      claimIdentityBatches.every((identities) => identities.length === 0) &&
      issues.length === 0,
    );
    issues.sort();
    inspections.push({
      claims,
      issues,
      spec,
      state:
        issues.length > 0 ? "blocked" : postState ? "post_apply" : "pre_apply",
    });
    if (!preState && !postState && issues.length === 0) {
      throw new Error("Reviewed venue inspection entered an impossible state.");
    }
  }

  const states = new Set(inspections.map((inspection) => inspection.state));
  const issues = inspections.flatMap((inspection) =>
    inspection.issues.map(
      (issue) => `${inspection.spec.instagramHandle || inspection.spec.name}:${issue}`,
    ),
  );
  if (states.size > 1 && !states.has("blocked")) {
    issues.push("directory_additions_mixed_pre_and_post_state");
  }
  issues.sort();
  return {
    issues,
    specs: inspections,
    state:
      issues.length > 0
        ? "blocked"
        : inspections.every((inspection) => inspection.state === "post_apply")
          ? "post_apply"
          : "pre_apply",
  };
}

export async function addReviewedOfficialVenueDirectoryEntriesHandler(
  ctx: MutationCtx,
  args: EventDomainMigrationBatchArgs,
) {
  return applyDirectoryReview(ctx, args, originalReview);
}

export async function addReviewedNovemberProgrammeVenuesHandler(
  ctx: MutationCtx,
  args: EventDomainMigrationBatchArgs,
) {
  return applyDirectoryReview(ctx, args, {
    key: "reviewed-november-programme-venues-2026-v1",
    specs: NOVEMBER_PROGRAMME_VENUES,
  });
}

// The artist explicitly announces a new branch. Do not copy the old
// Tošin bunar street address or pin to a different site.
export const addJanuaryBranch = internalMutation({
  args: eventDomainMigrationBatchArgs,
  returns: eventDomainMigrationBatchResult,
  handler: (ctx, args) => applyDirectoryReview(ctx, args, {
    key: BRANCH_KEY,
    specs: [{
      name: "Block Bar Radnički", location: "Beograd", aliases: [], instagramHandle: "",
      evidenceUrl: "https://www.instagram.com/p/DhTcDxgIZaZ/",
    }],
  }),
});

// The chain name on its own must remain ambiguous. Only a supported city or
// branch name identifies a specific cinema. Do not repurpose the bar account.
export const addReviewedPhysicalBranches = internalMutation({
  args: eventDomainMigrationBatchArgs,
  returns: eventDomainMigrationBatchResult,
  handler: (ctx, args) => applyDirectoryReview(ctx, args, {
    key: "reviewed-physical-branches-2027-01-v1",
    specs: [
      {
        name: "Gastro Hub", location: "Žorža Klemansoa 27G, Beograd",
        aliases: [], instagramHandle: "",
        evidenceUrl: "https://www.instagram.com/p/DhOSI5cB2Zi/",
      },
      {
        name: "CineStar Concept Cinema Ada Mall", location: "Radnička 9, Beograd",
        aliases: ["CineStar Beograd", "CineStar Ada Mall"], instagramHandle: "",
        evidenceUrl: "https://cinestarcinemas.rs/pregled-svih-bioskopa",
      },
      {
        name: "CineStar BIG Novi Sad", location: "Sentandrejski put 11, Novi Sad",
        aliases: ["CineStar Novi Sad"], instagramHandle: "",
        evidenceUrl: "https://cinestarcinemas.rs/pregled-svih-bioskopa",
      },
    ],
  }),
});

export const addReviewedJanuaryProgrammeVenues = internalMutation({
  args: eventDomainMigrationBatchArgs,
  returns: eventDomainMigrationBatchResult,
  handler: (ctx, args) => applyDirectoryReview(ctx, args, {
    key: JANUARY_PROGRAMME_KEY,
    specs: JANUARY_PROGRAMME_VENUES,
  }),
});

export const addReviewedRegionalProgrammeVenues = internalMutation({
  args: eventDomainMigrationBatchArgs,
  returns: eventDomainMigrationBatchResult,
  handler: (ctx, args) => applyDirectoryReview(ctx, args, {
    key: TOUR_PROGRAMME_KEY,
    specs: TOUR_PROGRAMME_VENUES,
  }),
});

async function applyDirectoryReview(
  ctx: MutationCtx,
  args: EventDomainMigrationBatchArgs,
  review: DirectoryReview,
) {
  const dryRun = args.dryRun ?? true;
  const inspection = await inspectReviewedOfficialVenueDirectoryAdditions(ctx, review);
  const identityWriteCount = inspection.specs.reduce(
    (count, specInspection) => count + specInspection.claims.length,
    0,
  );
  const counts: EventDomainMigrationBatchCounts = {
    errorCount: 0,
    mismatchCount: inspection.issues.length,
    scannedCount: review.specs.length,
    unchangedCount:
      inspection.state === "post_apply"
        ? review.specs.length
        : 0,
    updatedCount:
      inspection.state === "pre_apply"
        ? review.specs.length * 2 +
          identityWriteCount
        : 0,
  };

  let completionInspection = inspection;

  if (inspection.state === "pre_apply" && !dryRun) {
    const now = Date.now();
    for (const specInspection of inspection.specs) {
      const venueRecord = expectedVenueRecord(specInspection.spec);
      const venueId = await ctx.db.insert("venues", {
        ...venueRecord,
        createdAt: now,
        updatedAt: now,
      });
      for (const claim of specInspection.claims) {
        await upsertClaim(ctx, venueId, claim, "venue_record");
      }
      await ctx.db.insert("venueAuditLog", {
        action: AUDIT_ACTION,
        actor: review.key,
        afterJson: afterAuditJson(
          venueId,
          specInspection.spec,
          specInspection.claims,
        ),
        beforeJson: beforeAuditJson(),
        createdAt: now,
        note: auditNote(specInspection.spec, review.key),
        venueId,
      });
    }
    completionInspection =
      await inspectReviewedOfficialVenueDirectoryAdditions(ctx, review);
    if (completionInspection.state !== "post_apply") {
      throw new Error(
        `Reviewed official venue additions failed same-transaction final-state attestation: ${completionInspection.issues.join(",") || "unknown_state"}.`,
      );
    }
  }

  await recordEventDomainMigrationProgress({
    counts,
    ctx,
    cursor: "",
    detailJson: JSON.stringify({
      handles: review.specs.map((spec) => spec.instagramHandle).filter(Boolean),
      issues: completionInspection.issues,
      state: completionInspection.state,
    }),
    dryRun,
    inputCursor: args.cursor ?? null,
    isDone: true,
    key: review.key,
    phase: "reviewed_venue_directory_additions",
    restart: args.restart ?? false,
  });
  return {
    ...counts,
    continueCursor: "",
    dryRun,
    isDone: true,
  };
}
