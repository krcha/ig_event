import assert from "node:assert/strict";

import {
  buildVenueSnapshot,
  resolveVenue,
} from "../lib/domain/venues/venue-resolver.ts";
import {
  buildIngestionVenueResolver,
  resolveIngestionVenue,
} from "../lib/domain/venues/ingestion-adapter.ts";
import {
  buildCanonicalVenueAliasesByHandle,
  buildCanonicalVenueNamesByHandle,
  canonicalizeVenueNameDetailed,
  normalizeVenueFromEvidence,
} from "../lib/pipeline/venue-normalization.ts";
import { resolveVenueForWrite, resolveVenueClaimsForWrite } from "../convex/venueResolver.ts";

const venues = [
  {
    aliases: ["Kulturni centar Grad", "KC Gradu"],
    id: "venue-kc-grad",
    instagramHandle: "kcgrad",
    name: "KC Grad",
  },
  {
    aliases: ["Čilton Bašta", "Čilton Bašti", "Chillton Bashta"],
    id: "venue-chillton-basta",
    instagramHandle: "chillton_bashta",
    name: "Chillton Bašta",
  },
  {
    aliases: ["New Cinema Zvezda"],
    id: "venue-bioskop-zvezda",
    instagramHandle: "novi_bioskop_zvezda",
    name: "Novi Bioskop Zvezda",
  },
  {
    aliases: ["Kolarac Art Bioskop"],
    id: "venue-kolarac",
    instagramHandle: "kolarac_art_bioskop",
    name: "Art bioskop Kolarac",
  },
  {
    aliases: ["Para Klub"],
    id: "venue-para",
    instagramHandle: "para_klub",
    name: "Para Klub",
  },
];
const snapshot = buildVenueSnapshot({ venues });
const canonicalVenueNamesByHandle = buildCanonicalVenueNamesByHandle(venues);
const canonicalVenueAliasesByHandle = buildCanonicalVenueAliasesByHandle(venues);
const ingestionResolver = buildIngestionVenueResolver({
  canonicalVenueAliasesByHandle,
  canonicalVenueNamesByHandle,
});

const firstClassIngestionResolver = buildIngestionVenueResolver({
  canonicalVenueAliasesByHandle: {},
  canonicalVenueNamesByHandle: {},
  venueResolverSnapshot: {
    venues: [
      {
        id: "venue-first-class",
        instagramHandle: "current_venue_handle",
        name: "Current Venue Name",
      },
    ],
    identities: [
      {
        active: true,
        kind: "historical_alias",
        value: "Former Venue Name",
        venueId: "venue-first-class",
      },
      {
        active: true,
        kind: "provider_account",
        provider: "instagram",
        value: "former_venue_handle",
        venueId: "venue-first-class",
      },
    ],
  },
});
assert.equal(
  resolveIngestionVenue(firstClassIngestionResolver, {
    rawVenueClaim: "Former Venue Name",
    sourceRole: "promoter",
  }).venue,
  "Current Venue Name",
  "Ingestion must consume first-class historical identities absent from legacy venue aliases.",
);
assert.equal(
  resolveIngestionVenue(firstClassIngestionResolver, {
    postingProviderHandle: "former_venue_handle",
    sourceRole: "venue",
  }).venue,
  "Current Venue Name",
  "Ingestion must consume first-class provider-account identities absent from the primary handle.",
);

const legacyPriorityResolver = buildIngestionVenueResolver({
  canonicalVenueNamesByHandle: {
    kcgrad: "KC Grad",
    "unknown.source": "Configured Venue",
    "other.source": "Other Venue",
  },
  configuredVenueNamesByHandle: {
    "unknown.source": "Configured Venue",
  },
});
assert.equal(
  resolveIngestionVenue(legacyPriorityResolver, {
    postingProviderHandle: "unknown.source",
    rawVenueClaim: "Other Venue",
    sourceRole: "unknown",
  }).venue,
  "Configured Venue",
  "First-class resolution must preserve the configured source-map precedence.",
);
assert.equal(
  resolveIngestionVenue(legacyPriorityResolver, {
    evidenceTexts: ["Venue: @kcgrad"],
    postingProviderHandle: "unknown.source",
    rawVenueClaim: "Configured Venue",
    sourceRole: "venue",
  }).venue,
  "KC Grad",
  "Locative immutable handle evidence must preserve its characterized precedence.",
);

const parityCases = [
  {
    label: "canonical name with capitalization",
    input: { rawVenueClaim: "kc GRAD" },
    expected: "KC Grad",
  },
  {
    label: "configured alias with diacritics",
    input: { rawVenueClaim: "Čilton Bašti" },
    expected: "Chillton Bašta",
  },
  {
    label: "historical alias",
    input: { rawVenueClaim: "New Cinema Zvezda" },
    expected: "Novi Bioskop Zvezda",
  },
  {
    label: "Instagram handle claim",
    input: { rawVenueClaim: "@kolarac_art_bioskop" },
    expected: "Art bioskop Kolarac",
  },
  {
    label: "location tag",
    input: { locationName: "Kulturni centar Grad" },
    expected: "KC Grad",
  },
  {
    label: "promoter explicitly names another venue",
    input: {
      evidenceTexts: ["Vidimo se večeras u @kcgrad"],
      postingProviderHandle: "independent_promoter",
      sourceRole: "promoter",
    },
    expected: "KC Grad",
  },
];

for (const fixture of parityCases) {
  const resolution = resolveVenue(snapshot, fixture.input);
  assert.equal(resolution.status, "resolved", `${fixture.label} should resolve`);
  if (resolution.status !== "resolved") continue;
  assert.equal(resolution.venue.name, fixture.expected, fixture.label);

  const legacy = normalizeVenueFromEvidence({
    canonicalVenueAliasesByHandle,
    canonicalVenueNamesByHandle,
    handle: fixture.input.postingProviderHandle ?? "unknown_source",
    immutableEvidenceTexts: fixture.input.evidenceTexts ?? [],
    locationName: fixture.input.locationName,
    rawModelVenue: fixture.input.rawVenueClaim ?? "",
    allowCanonicalHandleFallback: fixture.input.sourceRole !== "promoter",
  });
  assert.equal(
    legacy.venue,
    fixture.expected,
    `${fixture.label} must remain compatible with the characterized ingestion result`,
  );

  const ingestion = resolveIngestionVenue(ingestionResolver, {
    evidenceTexts: fixture.input.evidenceTexts,
    locationName: fixture.input.locationName,
    postingProviderHandle: fixture.input.postingProviderHandle,
    rawVenueClaim: fixture.input.rawVenueClaim,
    sourceRole: fixture.input.sourceRole,
  });
  assert.equal(
    ingestion.venue,
    fixture.expected,
    `${fixture.label} must use the universal ingestion adapter`,
  );
}

const sourceAccountResolution = resolveVenue(snapshot, {
  postingProviderHandle: "@para_klub",
  sourceRole: "venue",
  sourceVenueId: "venue-para",
});
assert.equal(sourceAccountResolution.status, "resolved");
if (sourceAccountResolution.status === "resolved") {
  assert.equal(sourceAccountResolution.venue.name, "Para Klub");
  assert.equal(sourceAccountResolution.reason, "source_account");
}

const unknown = resolveVenue(snapshot, {
  postingProviderHandle: "unknown_promoter",
  rawVenueClaim: "Unconfigured secret address",
  sourceRole: "promoter",
});
assert.equal(unknown.status, "unresolved");
if (unknown.status === "unresolved") {
  assert.equal(unknown.proposedName, "Unconfigured secret address");
}

const promoterVenues = [
  ...venues,
  {
    aliases: ["Clubber Magazine"],
    id: "legacy-promoter-venue",
    instagramHandle: "theclubber",
    name: "The Clubber",
  },
];
const promoterSnapshot = buildVenueSnapshot({
  venues: promoterVenues,
  identities: [{
    active: true,
    kind: "historical_alias",
    value: "Former Clubber Brand",
    venueId: "legacy-promoter-venue",
  }],
});
const promoterResolver = buildIngestionVenueResolver({
  canonicalVenueNamesByHandle: {},
  venueResolverSnapshot: {
    identities: [],
    venues: promoterVenues,
  },
});
for (const claim of ["The Clubber", "@theclubber", "Clubber Magazine", "Former Clubber Brand"]) {
  const rejected = resolveVenue(promoterSnapshot, {
    postingProviderHandle: "theclubber",
    rawVenueClaim: claim,
    sourceRole: "promoter",
  });
  assert.equal(rejected.status, "unresolved", `Promoter identity ${claim} cannot be a venue claim.`);
  assert.equal(rejected.proposedName, undefined, "A rejected promoter claim cannot return as an unconfigured venue.");
}
for (const input of [
  { locationName: "The Clubber" },
  { evidenceTexts: ["Venue: The Clubber"] },
  { evidenceTexts: ["Venue: @theclubber"] },
  { explicitVenueId: "legacy-promoter-venue" },
]) {
  const rejected = resolveVenue(promoterSnapshot, {
    ...input,
    postingProviderHandle: "theclubber",
    sourceRole: "promoter",
    sourceVenueId: "legacy-promoter-venue",
  });
  assert.equal(rejected.status, "unresolved", "Other resolver paths cannot restore a promoter's legacy venue.");
  assert.equal(rejected.proposedName, undefined);
}
const hiddenPromoterClaim = resolveIngestionVenue(ingestionResolver, {
  postingProviderHandle: "theclubber",
  rawVenueClaim: "The Clubber",
  sourceRole: "promoter",
});
assert.equal(hiddenPromoterClaim.venue, null, "A removed legacy promoter record must not turn its brand into an unconfigured venue.");
const rejectedPromoterClaim = resolveIngestionVenue(promoterResolver, {
  postingProviderHandle: "theclubber",
  rawVenueClaim: "The Clubber",
  sourceRole: "promoter",
});
assert.equal(rejectedPromoterClaim.venue, null);
assert.equal(rejectedPromoterClaim.rawModelVenue, "The Clubber", "Retain the original claim for the extraction audit.");
assert.equal(resolveIngestionVenue(promoterResolver, {
  postingProviderHandle: "theclubber",
  rawVenueClaim: "The Clubber",
  evidenceTexts: ["Vidimo se u @kcgrad"],
  sourceRole: "promoter",
}).venue, "KC Grad", "A rejected organizer claim must still allow explicit physical venue evidence.");
assert.equal(resolveIngestionVenue(promoterResolver, {
  postingProviderHandle: "theclubber",
  rawVenueClaim: "Clubber Magazine",
  locationName: "KC Grad",
  sourceRole: "promoter",
}).venue, "KC Grad", "A promoter brand must not conflict with an independent physical location tag.");
assert.equal(resolveIngestionVenue(promoterResolver, {
  postingProviderHandle: "theclubber",
  sourceRole: "venue",
}).venue, "The Clubber", "The promoter guard must not change ordinary venue account fallback.");

const ambiguousSnapshot = buildVenueSnapshot({
  venues: [
    { aliases: ["Shared Hall"], id: "venue-a", name: "Venue A" },
    { aliases: ["Shared Hall"], id: "venue-b", name: "Venue B" },
  ],
});
const ambiguous = resolveVenue(ambiguousSnapshot, { rawVenueClaim: "shared hall" });
assert.equal(ambiguous.status, "ambiguous");
assert.deepEqual(
  ambiguous.candidates.map((candidate) => candidate.id),
  ["venue-a", "venue-b"],
  "Ambiguous aliases must expose candidates and fail closed.",
);

const conflictingEvidenceSnapshot = buildVenueSnapshot({
  venues: [
    { aliases: ["Poster Hall"], id: "venue-poster", name: "Poster Venue" },
    { aliases: ["Tagged Place"], id: "venue-location", name: "Location Venue" },
  ],
});
const conflictingEvidence = resolveVenue(conflictingEvidenceSnapshot, {
  locationName: "Tagged Place",
  rawVenueClaim: "Poster Hall",
});
assert.equal(
  conflictingEvidence.status,
  "ambiguous",
  "Independent model/poster and location evidence must fail closed when they disagree.",
);
assert.deepEqual(
  conflictingEvidence.candidates.map((candidate) => candidate.id),
  ["venue-location", "venue-poster"],
);

{
  const childDirectory = { dolly_bell_sc: "Dolly Bell Sava Centar" };
  assert.equal(canonicalizeVenueNameDetailed("Sava Centar", childDirectory), null,
    "A parent complex must not expand into a restaurant's brand without an explicit alias.");
  assert.equal(canonicalizeVenueNameDetailed("Sava Centar", childDirectory, {
    preferredVenue: "Dolly Bell Sava Centar",
  }), null, "Preferred source hints cannot manufacture a missing child brand.");
  const childResolver = buildIngestionVenueResolver({ canonicalVenueNamesByHandle: childDirectory });
  assert.equal(resolveIngestionVenue(childResolver, {
    rawVenueClaim: "Sava Centar", sourceRole: "promoter",
  }).venue, "Sava Centar", "An unknown parent remains its exact source claim instead of acquiring child coordinates.");
  assert.equal(canonicalizeVenueNameDetailed("Dolly Bell Sava Centar", childDirectory)?.venue,
    "Dolly Bell Sava Centar");
  assert.equal(canonicalizeVenueNameDetailed("Music Garden", { garden: "Music Garden Club Belgrade" })?.venue,
    "Music Garden Club Belgrade", "Generic club/city qualifiers preserve benign venue variants.");
  assert.equal(canonicalizeVenueNameDetailed("Kuma Lounge Bar", { kuma: "KÚMA Lounge bar & Events" })?.venue,
    "KÚMA Lounge bar & Events", "A generic events qualifier preserves the same venue identity.");
  assert.equal(canonicalizeVenueNameDetailed("Historic Name", childDirectory, {
    canonicalVenueAliasesByHandle: { dolly_bell_sc: ["Historic Name"] },
  })?.venue, "Dolly Bell Sava Centar", "An explicit historical alias remains authoritative.");
}

{
  const recordStore = { id: "kuca-records", name: "Кућа", instagramHandle: "kuca_record_store" };
  const heartefact = { id: "heartefact", name: "Heartefact | Hartefakt", instagramHandle: "heartefact_",
    aliases: ["Hartefakt Kuća"], location: "Bulevar despota Stefana 7, Beograd" };
  const venueOnly = buildIngestionVenueResolver({ canonicalVenueNamesByHandle: {},
    venueResolverSnapshot: { venues: [recordStore], identities: [] } });
  for (const venue of ["Hartefakt Kuća", "Evropska kuća"]) {
    assert.equal(resolveIngestionVenue(venueOnly, {
      postingProviderHandle: "other.promoter", sourceRole: "promoter", rawVenueClaim: venue, locationName: "Кућа",
    }).venue, venue, "A generic substring or conflicting generic location label cannot bind a different venue.");
    assert.equal(resolveIngestionVenue(venueOnly, {
      postingProviderHandle: "other.promoter", sourceRole: "promoter", evidenceTexts: [`Vidimo se u ${venue}`],
    }).venue, null, "A short venue token within a longer brand name is not locative evidence.");
  }
  const directory = buildVenueSnapshot({ venues: [recordStore, heartefact] });
  assert.equal(resolveVenue(directory, { rawVenueClaim: "Hartefakt Kuća" }).venue?.id, heartefact.id,
    "An exact registered alias binds a similar venue name to its own record.");
  assert.equal(resolveVenue(directory, { locationName: "Ul. Bulevar despota Stefana 7, 11000 Beograd" }).venue?.id,
    heartefact.id, "An exact registered street address can identify the venue.");
  assert.equal(resolveVenue(directory, { locationName: "Bulevar despota Stefana 17, Beograd" }).status, "unresolved",
    "A similar street address must keep the exact building number.");
  const sharedAddress = buildVenueSnapshot({ venues: [heartefact,
    { ...recordStore, location: heartefact.location }] });
  assert.equal(resolveVenue(sharedAddress, { locationName: heartefact.location }).status, "ambiguous",
    "An address shared by more than one venue does not bind any of them.");
  assert.equal(resolveVenue(directory, { sourceRole: "promoter", postingProviderHandle: "other.promoter",
    evidenceTexts: ["Organizator @kuca_record_store", "Lokacija: @heartefact_"] }).venue?.id, heartefact.id,
    "The venue-role handle wins when another account is credited as organizer.");
  for (const evidence of ["Organizator @kuca_record_store", "Lokacija: #heartefact_"]) {
    assert.equal(resolveVenue(directory, { evidenceTexts: [evidence] }).status, "unresolved",
      "A promoter credit or hashtag by itself does not establish the physical venue.");
  }
  const sameName = buildVenueSnapshot({ venues: [heartefact,
    { ...recordStore, name: heartefact.name }] });
  assert.equal(resolveVenue(sameName, { rawVenueClaim: "@heartefact_" }).venue?.id, heartefact.id,
    "An exact provider handle identifies its own venue even when display names collide.");
  assert.equal(resolveVenue(directory, { evidenceTexts: ["at @heartefact_", "at @kuca_record_store"] }).status,
    "ambiguous", "Two distinct explicitly named locations need occurrence-level evidence.");
}

function makeIndexedResolverDb({ identities, migrationReady = true, venueRows, sources = [] }) {
  const venuesById = new Map(venueRows.map((venue) => [venue._id, venue]));
  const queryCounts = { eventDomainMigrationState: 0, venueIdentities: 0, venues: 0, instagramSources: 0 };
  const migrationRows = migrationReady ? [{
    _id: "venue-identities-migration",
    completedAt: 1,
    errorCount: 0,
    key: "venue-identities-v1",
    mismatchCount: 0,
  }] : [];
  return {
    queryCounts,
    db: {
      async get(id) {
        return venuesById.get(id) ?? null;
      },
      query(table) {
        queryCounts[table] += 1;
        const filters = {};
        const chain = {
          withIndex(_index, apply) {
            const builder = {
              eq(field, value) {
                filters[field] = value;
                return builder;
              },
            };
            apply(builder);
            return chain;
          },
          async take(limit) {
            const rows = table === "venues"
              ? venueRows
              : table === "eventDomainMigrationState"
                ? migrationRows
                : table === "instagramSources" ? sources
                : identities;
            return rows
              .filter((row) =>
                Object.entries(filters).every(([field, value]) => row[field] === value),
              )
              .slice(0, limit);
          },
        };
        return chain;
      },
    },
  };
}

{
  const address = "Dunavska 57";
  const first = { _id: "first", name: "North Bank", isActive: true, location: "Ulica Dunavska 57, Beograd" };
  const second = { _id: "second", name: "South Bank", isActive: true, location: "Druga 28" };
  const alias = { active: true, kind: "alias", _id: "alias", normalizedValue: "dunavska 57",
    rawValue: address, venueId: second._id };
  for (const migrationReady of [false, true]) {
    for (const [other, identities, status] of [
      [second, [], "resolved"], [{ ...second, location: address }, [], "ambiguous"], [second, [alias], "ambiguous"],
    ]) {
      const run = makeIndexedResolverDb({ migrationReady, venueRows: [first, other], identities });
      const one = await resolveVenueForWrite({ db: run.db }, address);
      assert.equal(one.resolution.status, status);
      const group = await resolveVenueClaimsForWrite({ db: run.db }, [address, "Dunavska 58", address]);
      assert.equal(group.get(address).resolution.status, status);
      assert.equal(group.get("Dunavska 58").resolution.status, "unresolved");
      if (status === "resolved") assert.equal(group.get(address).venueFields.venueId, first._id);
      assert.equal(run.queryCounts.venues, 2);
    }
  }
}

{
  const venueRows = [
    {
      _id: "venue-partial-a",
      aliases: ["Shared Migration Alias"],
      category: "club",
      instagramHandle: "partial_a",
      isActive: true,
      name: "Partial A",
    },
    {
      _id: "venue-partial-b",
      aliases: ["Shared Migration Alias"],
      category: "club",
      instagramHandle: "partial_b",
      isActive: true,
      name: "Partial B",
    },
  ];
  const identityFor = (venue, index) => ({
    _id: `identity-partial-${index}`,
    active: true,
    kind: "alias",
    normalizedValue: "shared migration alias",
    rawValue: "Shared Migration Alias",
    venueId: venue._id,
  });
  const duringMigration = makeIndexedResolverDb({
    identities: [identityFor(venueRows[0], 0)],
    migrationReady: false,
    venueRows,
  });
  assert.equal(
    (await resolveVenueForWrite(
      { db: duringMigration.db },
      "Shared Migration Alias",
    )).resolution.status,
    "ambiguous",
    "A partially migrated identity must not suppress a conflicting legacy venue.",
  );
  const afterMigration = makeIndexedResolverDb({
    identities: venueRows.map(identityFor),
    migrationReady: true,
    venueRows,
  });
  assert.equal(
    (await resolveVenueForWrite(
      { db: afterMigration.db },
      "Shared Migration Alias",
    )).resolution.status,
    "ambiguous",
  );
}

{
  const venue = {
    _id: "venue-indexed",
    aliases: ["Indexed Hall"],
    category: "culture",
    instagramHandle: "indexed_hall",
    isActive: true,
    name: "Indexed Venue",
  };
  const identity = {
    _id: "identity-indexed-alias",
    active: true,
    kind: "alias",
    normalizedValue: "indexed hall",
    rawValue: "Indexed Hall",
    venueId: venue._id,
  };
  const state = makeIndexedResolverDb({ identities: [identity], venueRows: [venue] });
  const resolution = await resolveVenueForWrite({ db: state.db }, "INDEXED HALL");
  assert.equal(resolution.resolution.status, "resolved");
  assert.equal(resolution.canonicalVenueName, "Indexed Venue");
  assert.equal(resolution.lookupMode, "indexed_identity");
  assert.equal(
    state.queryCounts.venues,
    0,
    "An indexed identity hit must not load the entire venue directory.",
  );
}

{
  const venueRows = [
    { _id: "venue-a", aliases: [], isActive: true, name: "Venue A" },
    { _id: "venue-b", aliases: [], isActive: true, name: "Venue B" },
  ];
  const identities = venueRows.map((venue, index) => ({
    _id: `identity-shared-${index}`,
    active: true,
    kind: "historical_alias",
    normalizedValue: "shared indexed hall",
    rawValue: "Shared Indexed Hall",
    venueId: venue._id,
  }));
  const state = makeIndexedResolverDb({ identities, venueRows });
  const resolution = await resolveVenueForWrite(
    { db: state.db },
    "Shared Indexed Hall",
  );
  assert.equal(
    resolution.resolution.status,
    "ambiguous",
    "Conflicting indexed identities must fail closed.",
  );
  assert.equal(state.queryCounts.venues, 0);
}

{
  const roleAwareResolver = buildIngestionVenueResolver({
    canonicalVenueNamesByHandle: {},
    venueResolverSnapshot: {
      venues: [{ id: "physical-host", name: "Physical Host", instagramHandle: "physical_host" }],
      identities: [],
      excludedVenueClaims: ["Party Series", "party_series", "Former Series"],
    },
  });
  for (const sourceRole of ["venue", "promoter", "unknown"]) {
    for (const rawVenueClaim of ["Party Series", "@party_series", "Former Series"]) {
      assert.equal(resolveIngestionVenue(roleAwareResolver, {
        sourceRole, postingProviderHandle: "independent_source", rawVenueClaim,
        locationName: "Party Series", evidenceTexts: ["Party Series presents @party_series"],
      }).venue, null, "An explicitly classified promoter cannot survive as another source's proposed venue.");
    }
    assert.equal(resolveIngestionVenue(roleAwareResolver, {
      sourceRole, postingProviderHandle: "independent_source", rawVenueClaim: "Party Series",
      evidenceTexts: ["Party Series presents the event at @physical_host"],
    }).venue, "Physical Host", "Excluding a promoter preserves independently identified physical hosts.");
  }
  const collision = buildVenueSnapshot({
    venues: [{ id: "separate-physical", name: "Party Series", instagramHandle: "separate_physical" }],
    excludedVenueClaims: ["Party Series", "party_series"],
  });
  assert.equal(resolveVenue(collision, { rawVenueClaim: "Party Series" }).status, "resolved",
    "A separately verified physical venue with the same name must remain resolvable.");
}

{
  const legacyPromoter = {
    _id: "legacy-series", name: "Party Series", instagramHandle: "party_series", aliases: [],
    category: "club", publicStatus: "published",
  };
  const host = {
    _id: "physical-host", name: "Physical Host", instagramHandle: "physical_host", aliases: [],
    category: "club", publicStatus: "published",
  };
  const identities = [legacyPromoter, host].map((venue, index) => ({
    _id: `identity-role-${index}`, active: true, kind: "canonical_name", venueId: venue._id,
    normalizedValue: venue.name.toLowerCase(), rawValue: venue.name,
  }));
  for (const active of [true, false]) {
    const state = makeIndexedResolverDb({ identities, venueRows: [legacyPromoter, host],
      sources: [{ handle: "party_series", role: "promoter", active }],
    });
    const blocked = await resolveVenueForWrite({ db: state.db }, "Party Series");
    assert.equal(blocked.resolution.status, "unresolved");
    assert.equal(blocked.resolution.proposedName, undefined);
    assert.equal(blocked.venueFields.venueId, undefined,
      "Indexed writes cannot rebind a reviewed promoter through a legacy identity.");
    const batch = await resolveVenueClaimsForWrite({ db: state.db }, ["Party Series", "Physical Host"]);
    assert.equal(batch.get("Party Series").resolution.status, "unresolved");
    assert.equal(batch.get("Party Series").resolution.proposedName, undefined);
    assert.equal(batch.get("Physical Host").venueFields.venueId, host._id);
    assert.equal(state.queryCounts.venues, 0, "Role-aware indexed writes remain independent of a full venue scan.");
  }
}

console.log("Universal venue resolver parity QA passed.");
