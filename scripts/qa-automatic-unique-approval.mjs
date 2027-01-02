import { pinnedProgrammeRow } from "../convex/internal/independentSchedule.ts";
import assert from "node:assert/strict";
import { recheck, canRecheck, dueForReview, sweep as recheckSweep } from "../convex/internal/publicationRecheck.ts";

import { recheckNamedPending as recheckNamed } from "../convex/upcomingVenueRepairs.ts";
import { check as checkNamedVenue } from "../convex/internal/namedPendingVenueApproval.ts";
import { hasNamedPendingVenueEvidence } from "../convex/internal/eventRepairs/namedPendingVenue.ts";
import { approvePendingRepresentative, recheckExactFuturePending, sweepPage } from "../convex/internal/automaticUniqueApproval.ts";
import { classifyApprovalCandidates } from "../convex/eventDomain/sourceApproval.ts";
import { evaluateAutomaticUniqueApproval } from "../convex/internal/automaticUniqueApprovalPreflight.ts";
import { diagnosePending } from "../convex/automaticApprovalDiagnostics.ts";
import {
  diagnoseCompleteAutomaticUniqueSourceProof,
  hasCompleteAutomaticUniqueSourceProof,
  hasExactSourceCollisionOrdinalProof,
} from "../convex/internal/automaticUniqueSourceProof.ts";
import {
  hasAutomaticUniqueStructuredSourceAttestation,
  hasHumanReviewableStructuredSourceAttestation,
  hasUnverifiedRepeatedTitleCaptionContradiction,
} from "../lib/events/event-update-precondition.ts";
import { isCanonicallyGroundedApprovedEvent } from "../convex/publicEventGrounding.ts";
import { adaptInstagramScrapedPostToSourceDocument } from "../lib/domain/source-documents.ts";
import { buildInstagramSourceOccurrenceFingerprint } from "../lib/domain/occurrences/source-fingerprint.ts";
import { isSupportedExtractionModel } from "../convex/internal/extractionModel.ts";
import { buildVenueIdentityClaims } from "../lib/domain/venues/venue-resolver.ts";
import { automaticUniqueSourceVenueClaims } from "../convex/internal/automaticUniqueVenueEvidence.ts";
import { apply as applyVenueRepair, preview as previewVenueRepair } from "../convex/upcomingVenueRepairs.ts";
import { readUpcomingVenueRepairClaims, reviewedProgrammeVenue, repeatedSourceVersions } from "../convex/internal/eventRepairs/upcomingVenueRepairs.ts";

const supportedExtractionModels = [
  "gpt-5-mini",
  "gpt-5-mini-2025-08-07",
  "gpt-6-luna",
  "gpt-6-luna-2026-10-01",
  "gpt-6.1-terra", "gpt-6.1-terra-2026-12-15",
];
const unsupportedExtractionModels = [
  undefined, null, "", "gpt-4.1-mini", "gpt-6-sol",
  "gpt-6x1-terra", "gpt-6.1-terra-2026-02-30", "gpt-6.1-terra-extra",
  "gpt-5-mini-qa", "gpt-5-miniature", "gpt-6-luna-spoofed",
  "gpt-6-luna-2026-10-01-extra", "gpt-6-luna-2026-02-30",
  "gpt-6-luna-2026-13-01", "gpt-6-luna-2026-1-01",
  "gpt-6-luna\n", " gpt-6-luna", "GPT-6-LUNA",
];
for (const model of supportedExtractionModels) {
  assert.equal(isSupportedExtractionModel(model), true, model);
}
for (const model of unsupportedExtractionModels) {
  assert.equal(isSupportedExtractionModel(model), false, String(model));
}

const sourceUrl = "https://www.instagram.com/p/QAEXACT1/";
const event = {
  _id: "qa-auto-unique",
  _creationTime: 1,
  title: "Cobalt Concert",
  date: "2035-01-15",
  time: "20:00",
  venue: "QA Hall",
  artists: ["QA Band"],
  sourceCaption: "Cobalt Concert 15 January 2035 at QA Hall",
  instagramPostId: "QAEXACT1",
  instagramPostUrl: sourceUrl,
  sourceOccurrenceKey: "qa-child-1",
  sourceConflictFields: [],
  rawExtractionJson: JSON.stringify({
    extraction_contract_version: "event_evidence_v2",
    is_event: true,
    source_conflicts: [],
  }),
  automaticUniqueApprovalPolicyVersion: 1,
};
const fields = {
  extractionContractVersion: "event_evidence_v2",
  extractionIsEvent: true,
  extractionNonEventReason: "",
  sourceGroundingVersion: 5,
  sourceGroundingEvidence: "persisted_openai_event_evidence_v2",
  sourceGroundingInstagramHandle: "qa_hall",
  sourceGroundingInstagramPostId: event.instagramPostId,
  sourceGroundingInstagramPostUrl: sourceUrl,
  sourceGroundingSourceCaption: event.sourceCaption,
  sourceOccurrenceKey: "qa-child-1",
  sourceOccurrenceSourceFingerprint: "qa-fingerprint-1",
  title: event.title,
  normalizedDate: event.date,
  time: event.time,
  normalizedVenue: event.venue,
  artists: event.artists,
  normalizedIsValid: true,
  dateSuspiciousYear: false,
  sourceConflictFields: [],
  extractionSourceConflicts: [],
  extractionSourceConflictCount: 0,
  sourceConflictResolutionVersion: 1,
  materialSourceConflicts: [],
  materialSourceConflictCount: 0,
  benignSourceConflicts: [],
  benignSourceConflictCount: 0,
  sourceAccountRole: "venue",
  dateEvidenceVerified: false,
  identityEvidenceVerified: false,
  timeEvidenceVerified: false,
  confidence: 0.01,
  moderationConfidenceScore: 0.01,
  automaticUniqueApprovalPolicyVersion: 1,
  moderationAutoApproved: true,
  moderationAutoApproveRule: "server_verified_unique_v1",
  moderationPendingReasons: [],
};
const exactFields = JSON.stringify(fields);
assert.equal(
  hasHumanReviewableStructuredSourceAttestation(exactFields, event),
  true,
  "The complete v2 source shape must bind the final event fields.",
);
assert.equal(
  hasAutomaticUniqueStructuredSourceAttestation(exactFields, event),
  true,
  "Low confidence and noncritical verification flags do not veto exact unique proof.",
);
assert.equal(
  hasUnverifiedRepeatedTitleCaptionContradiction(
    "Ｉ Ｉ SINOVI",
    "20:00 I SINOVI — bioskop",
    false,
  ),
  true,
  "Unicode styling and punctuation must not hide the repeated-token source mismatch.",
);
for (const [title, caption, identityVerified] of [
  ["I I SINOVI", "20:00 I I SINOVI — bioskop", false],
  ["I I SINOVI", "20:00 SINOVI — bioskop", false],
  ["I SINOVI", "20:00 I SINOVI — bioskop", false],
  ["I I SINOVI", "20:00 I SINOVI — bioskop", true],
]) {
  assert.equal(
    hasUnverifiedRepeatedTitleCaptionContradiction(
      title,
      caption,
      identityVerified,
    ),
    false,
  );
}

const cinemaEvent = {
  ...event,
  title: "I I SINOVI",
  sourceCaption: "20:00 I SINOVI — bioskop",
};
const cinemaFields = JSON.stringify({
  ...fields,
  title: cinemaEvent.title,
  sourceGroundingSourceCaption: cinemaEvent.sourceCaption,
});
assert.equal(
  hasHumanReviewableStructuredSourceAttestation(cinemaFields, cinemaEvent),
  true,
  "A human can review the conflicting title against its source.",
);
assert.equal(
  hasAutomaticUniqueStructuredSourceAttestation(cinemaFields, cinemaEvent),
  false,
  "The repeated title absent from the caption cannot receive machine approval.",
);
const publicReadTables = [];
assert.equal(
  await isCanonicallyGroundedApprovedEvent({
    db: {
      query(table) {
        publicReadTables.push(table);
        return { withIndex() { return { async take() { return []; } }; } };
      },
    },
  }, {
    ...cinemaEvent,
    status: "approved",
    normalizedFieldsJson: cinemaFields,
  }),
  false,
  "An old machine approval with the contradicted title must disappear from public reads.",
);
assert.equal(publicReadTables.includes("scrapedPosts"), false);
assert.equal(event.humanReviewedStructuredSourcePolicyVersion, undefined);
assert.equal(fields.humanReviewedStructuredSourcePolicyVersion, undefined);
assert.equal(
  hasAutomaticUniqueStructuredSourceAttestation(exactFields, {
    ...event,
    automaticUniqueApprovalPolicyVersion: undefined,
  }),
  false,
  "The machine marker must be bound on both the event and normalized fields.",
);
assert.equal(
  hasAutomaticUniqueStructuredSourceAttestation(exactFields, {
    ...event,
    sourceConflictFields: ["date"],
  }),
  false,
  "A material source contradiction must never pass the machine policy.",
);
assert.equal(
  hasAutomaticUniqueStructuredSourceAttestation(exactFields, {
    ...event,
    rawExtractionJson: JSON.stringify({ is_event: false }),
  }),
  false,
  "A persisted non-event result must never pass the machine policy.",
);
assert.equal(
  await hasCompleteAutomaticUniqueSourceProof({
    db: {
      query() {
        return { withIndex() { return { async take() { return []; } }; } };
      },
    },
  }, { ...event, normalizedFieldsJson: exactFields }),
  false,
  "The policy marker cannot replace the current persisted source document.",
);

const pastSourceLine = "14.01.2035 Expired Sibling at QA Hall";
const proofCaption = `${event.sourceCaption}\n${pastSourceLine}`;
const proofRaw = JSON.stringify({
  ...JSON.parse(event.rawExtractionJson),
  schedule_entries: [
    {
      date: "15.01.2035", time: event.time, venue: event.venue,
      title: event.title, artists: event.artists,
      source_text: event.sourceCaption,
      date_evidence: { resolved_date: event.date },
    },
    {
      date: "14.01.2035", time: "", venue: event.venue,
      title: "Expired Sibling", artists: [],
      source_text: pastSourceLine,
      date_evidence: { resolved_date: "2035-01-14" },
    },
  ],
});
const proofSource = {
  _id: "qa-source-1",
  handle: "qa_hall",
  username: "qa_hall",
  postId: event.instagramPostId,
  instagramPostUrl: sourceUrl,
  caption: proofCaption,
  postedAt: "2035-01-01T12:00:00.000Z",
  sourceRevision: 1,
  analysisRevision: 1,
  analysisContractVersion: "event_evidence_v2",
  analysisIsEvent: true,
  analysisModel: "gpt-5-mini-2025-08-07",
  analysisResultJson: proofRaw,
};
const proofFingerprint = buildInstagramSourceOccurrenceFingerprint(proofSource);
const proofSourceIdentity = adaptInstagramScrapedPostToSourceDocument(
  proofSource,
).sourceIdentity;
const proofFields = JSON.stringify({
  ...fields,
  sourceGroundingSourceCaption: proofCaption,
  sourceOccurrenceSourceFingerprint: proofFingerprint,
});
const proofEvent = {
  ...event,
  status: "approved",
  sourceCaption: proofCaption,
  sourcePostedAt: proofSource.postedAt,
  rawExtractionJson: proofRaw,
  normalizedFieldsJson: proofFields,
};
const ownExpected = {
  key: event.sourceOccurrenceKey,
  date: event.date,
  time: event.time,
  title: event.title,
  venue: event.venue,
  artists: event.artists,
};
const pastExpected = {
  ...ownExpected,
  key: "qa-expired-sibling",
  date: "2035-01-14",
  title: "Expired Sibling",
  time: "TBD",
  artists: [],
};
const proofLink = {
  _id: "qa-link-1",
  eventId: proofEvent._id,
  sourceIdentity: proofSourceIdentity,
  sourceFingerprint: proofFingerprint,
  sourceOccurrenceKey: event.sourceOccurrenceKey,
};
const basePartialReceipt = {
  _id: "qa-receipt-1",
  sourceIdentity: proofSourceIdentity,
  sourceFingerprint: proofFingerprint,
  expectedKeys: [ownExpected.key, pastExpected.key],
  expectedOccurrences: [ownExpected, pastExpected],
  satisfiedKeys: [ownExpected.key],
  satisfiedOccurrences: [{ key: ownExpected.key, eventId: proofEvent._id }],
  deferredChildCount: 0,
  deferredChildKeys: [],
  createdAt: 1,
  updatedAt: 1,
};
function proofContext(
  receipt = basePartialReceipt,
  source = proofSource,
  representative = proofEvent,
  directory = null,
  link = proofLink,
) {
  return {
    db: {
      async get(id) { return id === representative._id ? representative : directory?.venues.find((venue) => venue._id === id) ?? null; },
      query(table) {
        return {
          withIndex(indexName, configure) {
            const filters = {};
            const q = { eq(key, value) { filters[key] = value; return q; } };
            configure(q);
            const rows = table === "scrapedPosts" ? [source]
              : table === "instagramSourceOccurrenceReceipts" ? [receipt]
                : table === "instagramEventSources" ? [link]
                  : table === "eventDomainMigrationState" && directory ? [{ key: "venue-identities-v1", completedAt: 1, mismatchCount: 0 }]
                    : table === "venueIdentities" && directory ? directory.identities
                      : table === "instagramSources" && directory ? directory.sources ?? [] : [];
            return {
              async take(limit) {
                return rows.filter((row) =>
                  Object.entries(filters).every(([key, value]) => row[key] === value)
                ).slice(0, limit);
              },
            };
          },
        };
      },
    },
  };
}
const originalProofNow = Date.now;
try {
  Date.now = () => Date.parse("2035-01-15T00:00:00.000Z");
  {
    const future = { ...pastExpected, date: "2035-01-20", title: "Later show" };
    const deferred = { ...pastExpected, date: "2035-05-21", title: "Summer show" };
    const schedule_entries = [ownExpected, future, deferred].map(row => ({
      ...row, source_text: row.date + " " + row.title,
      date_evidence: { resolved_date: row.date, exact_text: row.date, source: "poster", is_relative: false },
    }));
    const factsJson = JSON.stringify({
      localDate: ownExpected.date, titleClaim: ownExpected.title, artistClaims: ownExpected.artists,
      evidence: [], sourceRowIdentity: schedule_entries[0].source_text,
      policy: { approvalDisposition: "pending", pendingReasons: [], signals: [], structuredEvidenceVerified: false },
    });
    const source = { ...proofSource, caption: event.sourceCaption,
      analysisResultJson: JSON.stringify({ ...JSON.parse(proofRaw), schedule_entries }) };
    const fingerprint = buildInstagramSourceOccurrenceFingerprint(source);
    const row = { ...proofEvent, venueId: "qa-hall-id", sourceCaption: source.caption, rawExtractionJson: source.analysisResultJson,
      dateEvidenceResolvedDate: event.date, dateEvidenceSource: "poster", dateEvidenceText: event.date, dateEvidenceIsRelative: false,
      normalizedFieldsJson: JSON.stringify({ ...JSON.parse(proofFields), sourceOccurrenceDeferredChildCount: 1,
        sourceGroundingSourceCaption: source.caption, sourceOccurrenceSourceFingerprint: fingerprint }) };
    const receipt = { ...basePartialReceipt, sourceFingerprint: fingerprint,
      expectedOccurrences: [{ ...ownExpected, factsJson }, future],
      deferredChildCount: 1, deferredChildKeys: ["instagram-source-child-v1:later"] };
    const check = (candidate, current = source) => hasCompleteAutomaticUniqueSourceProof(
      proofContext(receipt, current, candidate, null, { ...proofLink, sourceFingerprint: fingerprint }), candidate);
    assert.equal(await check(row), true, "A complete row can be verified independently of later dates.");
    assert.equal(await check({ ...row, dateEvidenceIsRelative: true }), false);
    assert.equal(await check({ ...row, sourceConflictFields: ["date"] }), false);
    const sameDay = JSON.stringify({ ...JSON.parse(proofRaw), schedule_entries: [...schedule_entries, schedule_entries[0]] });
    assert.equal(await check({ ...row, rawExtractionJson: sameDay }, { ...source, analysisResultJson: sameDay }), false);
  }
  {
    const ctx = proofContext();
    const cache = { posts: new Map(), representatives: new Map(), receipts: new Map() };
    const { query, get } = ctx.db;
    let posts = 0;
    let representatives = 0;
    let receipts = 0;
    ctx.db.query = table => {
      if (table === "scrapedPosts") posts += 1;
      if (table === "instagramSourceOccurrenceReceipts") receipts += 1;
      return query(table);
    };
    ctx.db.get = id => { if (id === proofEvent._id) representatives += 1; return get(id); };
    const checks = await Promise.all(Array.from({ length: 12 },
      () => isCanonicallyGroundedApprovedEvent(ctx, proofEvent, cache)));
    assert.ok(checks.every(Boolean));
    assert.equal(posts, 1, "Automatic and public grounding must reuse one exact source query.");
    assert.equal(representatives, 1, "Concurrent receipt proofs must share representative reads by ID.");
    assert.equal(receipts, 1, "Concurrent receipt proofs must share one read by source identity.");
    assert.equal(await isCanonicallyGroundedApprovedEvent(ctx, { ...proofEvent, title: "Wrong title" }, cache), false);
    assert.equal(await isCanonicallyGroundedApprovedEvent(ctx, proofEvent), true);
    assert.ok(posts > 1 && representatives > 1 && receipts > 1, "Callers without a query cache must re-read the proof.");
  }
  for (const model of supportedExtractionModels) {
    const source = { ...proofSource, analysisModel: model };
    assert.equal(
      await hasCompleteAutomaticUniqueSourceProof(
        proofContext(basePartialReceipt, source), proofEvent,
      ),
      true,
      `${model} must preserve exact automatic approval evidence.`,
    );
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(
        proofContext(basePartialReceipt, source), proofEvent,
      ),
      true,
      `${model} must preserve public grounding for exact unique proof.`,
    );
  }
  for (const model of unsupportedExtractionModels) {
    const source = { ...proofSource, analysisModel: model };
    assert.equal(
      await hasCompleteAutomaticUniqueSourceProof(
        proofContext(basePartialReceipt, source), proofEvent,
      ),
      false,
      `${String(model)} cannot establish automatic approval provenance.`,
    );
    assert.equal(
      await isCanonicallyGroundedApprovedEvent(
        proofContext(basePartialReceipt, source), proofEvent,
      ),
      false,
      `${String(model)} cannot establish public grounding provenance.`,
    );
  }
  for (const overrides of [
    { analysisRevision: 0 },
    { analysisIsEvent: false },
    { analysisResultJson: "stale analysis" },
  ]) {
    assert.equal(
      await hasCompleteAutomaticUniqueSourceProof(
        proofContext(basePartialReceipt, {
          ...proofSource, analysisModel: "gpt-6-luna", ...overrides,
        }),
        proofEvent,
      ),
      false,
      "Luna evidence must retain current revision, event, and exact-result checks.",
    );
  }
  assert.equal(
    await hasCompleteAutomaticUniqueSourceProof(proofContext(), proofEvent),
    true,
    "At 01:00 in Belgrade yesterday's missing sibling may be skipped for a later-date event.",
  );
  const sameDayRaw = JSON.stringify({
    ...JSON.parse(proofRaw),
    schedule_entries: [
      {
        ...JSON.parse(proofRaw).schedule_entries[0],
        date: "14.01.2035",
        date_evidence: { resolved_date: "2035-01-14" },
      },
      JSON.parse(proofRaw).schedule_entries[1],
    ],
  });
  const sameDaySource = { ...proofSource, analysisResultJson: sameDayRaw };
  const sameDayEvent = {
    ...proofEvent,
    date: "2035-01-14",
    rawExtractionJson: sameDayRaw,
    normalizedFieldsJson: JSON.stringify({
      ...JSON.parse(proofFields),
      normalizedDate: "2035-01-14",
    }),
  };
  const sameDayReceipt = {
    ...basePartialReceipt,
    expectedOccurrences: [{ ...ownExpected, date: "2035-01-14" }, pastExpected],
  };
  assert.equal(
    await hasCompleteAutomaticUniqueSourceProof(
      proofContext(sameDayReceipt, sameDaySource, sameDayEvent),
      sameDayEvent,
    ),
    false,
    "An already-approved event cannot skip an unsatisfied sibling on its own date overnight.",
  );
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(
      proofContext(sameDayReceipt, sameDaySource, sameDayEvent),
      sameDayEvent,
    ),
    false,
  );
  Date.now = () => Date.parse("2035-01-15T12:00:00.000Z");
  assert.equal(
    await hasCompleteAutomaticUniqueSourceProof(proofContext(), proofEvent),
    true,
    "Only an exact past-dated unsatisfied sibling may be omitted from a current source receipt.",
  );
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(proofContext(), proofEvent),
    true,
    "Public grounding must accept the same bounded past-sibling proof.",
  );
  for (const missingDate of ["2035-01-15", "2035-01-16", "2035-02-30", "bad-date"]) {
    const receipt = {
      ...basePartialReceipt,
      expectedOccurrences: [ownExpected, { ...pastExpected, date: missingDate }],
    };
    assert.equal(
      await hasCompleteAutomaticUniqueSourceProof(proofContext(receipt), proofEvent),
      false,
      `An unsatisfied ${missingDate} sibling must block machine approval.`,
    );
    assert.equal(await isCanonicallyGroundedApprovedEvent(proofContext(receipt), proofEvent), false);
  }
  const malformedReceipts = [
    { ...basePartialReceipt, expectedKeys: [ownExpected.key, pastExpected.key, pastExpected.key] },
    { ...basePartialReceipt, satisfiedKeys: [ownExpected.key, ownExpected.key] },
    { ...basePartialReceipt, satisfiedOccurrences: [
      ...basePartialReceipt.satisfiedOccurrences,
      basePartialReceipt.satisfiedOccurrences[0],
    ] },
  ];
  for (const receipt of malformedReceipts) {
    assert.equal(await hasCompleteAutomaticUniqueSourceProof(proofContext(receipt), proofEvent), false);
  }
  assert.equal(
    await hasCompleteAutomaticUniqueSourceProof(proofContext(), {
      ...proofEvent,
      normalizedFieldsJson: JSON.stringify({
        ...JSON.parse(proofFields),
        sourceOccurrenceAmbiguousProvenance: true,
      }),
    }),
    false,
    "Collision-ambiguous provenance still requires a fully satisfied receipt.",
  );
  assert.equal(
    await hasCompleteAutomaticUniqueSourceProof(proofContext(basePartialReceipt, {
      ...proofSource,
      analysisResultJson: "stale analysis",
    }), proofEvent),
    false,
    "Expiry does not relax the exact current source revision check.",
  );
  const futureRaw = JSON.stringify({
    ...JSON.parse(proofRaw),
    schedule_entries: [
      JSON.parse(proofRaw).schedule_entries[0],
      {
        ...JSON.parse(proofRaw).schedule_entries[1],
        date: "16.01.2035",
        date_evidence: { resolved_date: "2035-01-16" },
      },
    ],
  });
  const futureSource = { ...proofSource, analysisResultJson: futureRaw };
  const futureEvent = { ...proofEvent, rawExtractionJson: futureRaw };
  assert.equal(
    buildInstagramSourceOccurrenceFingerprint(futureSource),
    proofFingerprint,
    "A reanalysis can change raw schedule dates without changing the caption fingerprint.",
  );
  assert.equal(
    await hasCompleteAutomaticUniqueSourceProof(
      proofContext(basePartialReceipt, futureSource),
      futureEvent,
    ),
    false,
    "An old past receipt date cannot override a current future source schedule row.",
  );
  assert.equal(
    await isCanonicallyGroundedApprovedEvent(
      proofContext(basePartialReceipt, futureSource),
      futureEvent,
    ),
    false,
  );
} finally {
  Date.now = originalProofNow;
}

const collisionFields = {
  ...fields,
  sourceOccurrenceAmbiguousProvenance: true,
  sourceOccurrenceCollisionOrdinal: 1,
  splitEventIndex: 1,
  rowSourceText: "15.01.2035 Cobalt Concert",
  automaticUniqueCollisionProofVersion: 1,
};
const collisionReceipt = {
  expectedOccurrences: [
    { key: "qa-child-1", title: event.title, date: event.date, time: event.time, venue: event.venue, artists: event.artists },
    { key: "qa-child-2", title: "QA Workshop", date: event.date, time: event.time, venue: event.venue, artists: [] },
  ],
  satisfiedOccurrences: [
    { key: "qa-child-1", eventId: event._id },
    { key: "qa-child-2", eventId: "qa-other-event" },
  ],
};
const collisionSource = JSON.stringify({
  schedule_entries: [
    { source_text: collisionFields.rowSourceText, title: event.title, date: "15.01.2035", time: event.time, venue: event.venue, artists: event.artists },
    { source_text: "15.01.2035 QA Workshop", title: "QA Workshop", date: "15.01.2035", time: event.time, venue: event.venue, artists: [] },
  ],
});
assert.equal(
  hasExactSourceCollisionOrdinalProof(event, collisionFields, collisionSource, collisionReceipt),
  true,
  "Distinct source rows and one-to-one receipt bindings discharge a coarse-key collision.",
);
assert.equal(
  hasAutomaticUniqueStructuredSourceAttestation(JSON.stringify(collisionFields), event),
  true,
);
assert.equal(
  hasAutomaticUniqueStructuredSourceAttestation(
    JSON.stringify({ ...collisionFields, automaticUniqueCollisionProofVersion: undefined }),
    event,
  ),
  false,
  "An ambiguous source needs the versioned machine exception.",
);
assert.equal(
  hasExactSourceCollisionOrdinalProof(event, collisionFields, collisionSource, {
    ...collisionReceipt,
    expectedOccurrences: [collisionReceipt.expectedOccurrences[0], {
      ...collisionReceipt.expectedOccurrences[1],
      title: event.title,
      artists: event.artists,
    }],
  }),
  false,
  "The exception cannot authorize duplicate semantic bindings.",
);
assert.equal(
  hasExactSourceCollisionOrdinalProof(event, collisionFields,
    collisionSource.replace(collisionFields.rowSourceText, "stale source row"),
    collisionReceipt,
  ),
  false,
  "The exception fails if the current analyzed source no longer has the exact row.",
);

function makeSweepContext() {
  const rows = new Map([
    ["expired", { _id: "expired", _creationTime: 3, date: "2020-01-01", status: "pending", updatedAt: 1 }],
    ["pending-newer", {
      _id: "pending-newer", _creationTime: 2,
      date: "2099-01-01", status: "pending", updatedAt: 1,
    }],
    ["pending-older", {
      _id: "pending-older", _creationTime: 1,
      date: "2099-01-02", status: "pending", updatedAt: 1, reviewedAt: 1,
    }],
  ]);
  const holds = new Map();
  let state = null;
  let failVenueOnce = true;
  const reads = [];
  function query(table, criteria = {}, minimumDate = "") {
    const selected = () => {
      const all = table === "events" ? [...rows.values()]
        : table === "automaticApprovalHolds" ? [...holds.values()]
        : table === "automaticUniqueApprovalState" && state ? [state]
        : [];
      return all.filter((row) => (!minimumDate || row.date >= minimumDate) && Object.entries(criteria).every(([key, value]) => row[key] === value));
    };
    return {
      withIndex(_index, configure) {
        const exact = {};
        let from = "";
        const builder = {
          eq(key, value) { exact[key] = value; return this; },
          gte(key, value) {
            assert.equal(_index, "by_status_date");
            assert.equal(key, "date");
            from = value;
            return this;
          },
        };
        configure(builder);
        return query(table, { ...criteria, ...exact }, from);
      },
      order() { return this; },
      async take(limit) {
        if (table === "venues" && failVenueOnce) {
          failVenueOnce = false;
          throw new TypeError("Malformed venue directory fixture");
        }
        return selected().slice(0, limit);
      },
      async paginate({ cursor, numItems }) {
        assert.equal(table, "events");
        assert.equal(numItems, 1);
        const byDate = (a, b) => a.date.localeCompare(b.date) || a._creationTime - b._creationTime;
        const remaining = selected().filter(row => cursor === null || byDate(row, rows.get(cursor)) > 0).sort(byDate);
        const page = remaining.slice(0, numItems);
        reads.push(page[0]?._id ?? null);
        return {
          page,
          continueCursor: page[0]?._id ?? cursor,
          isDone: remaining.length <= numItems,
          pageStatus: "Done",
        };
      },
    };
  }
  const ctx = {
    db: {
      async get(id) { return rows.get(id) ?? holds.get(id) ?? (id === state?._id ? state : null); },
      query,
      async patch(id, patch) {
        if (holds.has(id)) holds.set(id, { ...holds.get(id), ...patch });
        else if (id === state?._id) state = { ...state, ...patch };
        else rows.set(id, { ...rows.get(id), ...patch });
      },
      async insert(table, value) {
        if (table === "automaticApprovalHolds") {
          const id = "qa-hold-" + (holds.size + 1);
          holds.set(id, { _id: id, ...value });
          return id;
        }
        assert.equal(table, "automaticUniqueApprovalState");
        state = { _id: "qa-sweep-state", ...value };
        return state._id;
      },
    },
  };
  return { ctx, reads, rows, holds, get state() { return state; } };
}

const sweep = makeSweepContext();
const originalWarn = console.warn;
const originalInfo = console.info;
console.warn = () => {};
console.info = () => {};
try {
  for (const obsolete of ["old-creation-cursor", "upcoming-v1:2020-02-01:obsolete"]) {
    const restarted = makeSweepContext();
    await restarted.ctx.db.insert("automaticUniqueApprovalState", { cursor: obsolete, completedCycles: 0, approvedCount: 0, scannedCount: 0 });
    await sweepPage._handler(restarted.ctx, {});
    assert.deepEqual(restarted.reads, ["pending-newer"]);
    assert.equal(restarted.rows.get("expired").status, "pending");
  }
  const first = await sweepPage._handler(sweep.ctx, {});
  assert.equal(first.scannedCount, 1);
  assert.equal(first.approvedCount, 0);
  assert.equal(first.cycleComplete, false);
  assert.equal(sweep.state.classificationErrorCount, 1);
  assert.match(sweep.state.cursor, /^upcoming-v1:\d{4}-\d{2}-\d{2}:pending-newer$/);
  assert.equal(sweep.rows.get("pending-newer").status, "pending");
  assert.equal(sweep.rows.get("pending-newer").updatedAt, 1);
  assert.equal(sweep.holds.get("qa-hold-1").holdReason, "evaluation_error");

  sweep.rows.get("pending-newer").status = "approved";
  const second = await sweepPage._handler(sweep.ctx, {});
  assert.equal(second.scannedCount, 1);
  assert.equal(second.cycleComplete, true);
  assert.deepEqual(sweep.reads, ["pending-newer", "pending-older"]);
  assert.equal(sweep.state.cursor, null);
  assert.equal(sweep.state.completedCycles, 1);
  assert.equal(sweep.holds.get("qa-hold-2").holdReason, "human_reviewed");
  assert.equal(sweep.state.classificationErrorCount, 1);
  const cooldown = await sweepPage._handler(sweep.ctx, {});
  assert.equal(cooldown.scannedCount, 0);
  assert.equal(cooldown.cycleComplete, true);
  assert.deepEqual(sweep.reads, ["pending-newer", "pending-older"]);
} finally {
  console.warn = originalWarn;
  console.info = originalInfo;
}

const proofAsOfMs = Date.parse("2035-01-15T12:00:00.000Z");
const sourceDiagnostic = await diagnoseCompleteAutomaticUniqueSourceProof(proofContext(), proofEvent, proofAsOfMs);
assert.equal(sourceDiagnostic.reason, "complete");
assert.equal(sourceDiagnostic.sourcePostId, proofSource._id);
assert.equal(sourceDiagnostic.sourceRevision, 1);
assert.deepEqual(sourceDiagnostic.missingOccurrenceKeys, [pastExpected.key]);
for (const [override, reason] of [
  [{ analysisRevision: 0 }, "source_analysis_stale"],
  [{ analysisIsEvent: false }, "source_analysis_non_event"],
  [{ analysisModel: "gpt-6-sol" }, "source_analysis_model_unsupported"],
  [{ analysisResultJson: "stale analysis" }, "source_analysis_binding_mismatch"],
]) {
  const diagnostic = await diagnoseCompleteAutomaticUniqueSourceProof(proofContext(basePartialReceipt, { ...proofSource, ...override }), proofEvent, proofAsOfMs);
  assert.equal(diagnostic.complete, false);
  assert.equal(diagnostic.reason, reason);
  assert.equal(diagnostic.sourcePostId, proofSource._id);
}
const pendingProofEvent = { ...proofEvent, status: "pending", updatedAt: 10 };
const exactReview = {
  result: { complete: true, items: [{ id: pendingProofEvent._id, expectedUpdatedAt: 10, disposition: "unique", reason: "unique_no_conflict", conflictIds: [] }] },
  reviewedEvents: new Map([[pendingProofEvent._id, pendingProofEvent]]),
  approvals: new Map([[pendingProofEvent._id, { prepared: { candidate: pendingProofEvent, venuePatch: {} }, humanReviewPatch: {} }]]),
};
const readyPreflight = await evaluateAutomaticUniqueApproval(proofContext(basePartialReceipt, proofSource, pendingProofEvent), pendingProofEvent, { asOfMs: proofAsOfMs, prebuiltReview: exactReview });
assert.equal(readyPreflight.diagnostic.eligible, true);
assert.equal(readyPreflight.diagnostic.holdReason, "eligible");
assert.equal(readyPreflight.diagnostic.repairCategory, "none");
assert.ok(readyPreflight.approval);
assert.equal(pendingProofEvent.status, "pending");
assert.equal(pendingProofEvent.updatedAt, 10);

const concertHall = { _id: "sava-centar", name: "Sava Centar", instagramHandle: "sava.centar", publicStatus: "published", category: "venue" };
const restaurant = { _id: "dolly-bell", name: "Dolly Bell Sava Centar", instagramHandle: "dolly.bell.sc", publicStatus: "published", category: "venue" };
const directory = { venues: [concertHall, restaurant], identities: [concertHall, restaurant].flatMap((venue) =>
  buildVenueIdentityClaims(venue).map((claim, index) => ({ ...claim, _id: `${venue._id}-${index}`, venueId: venue._id, active: true }))),
  sources: [{ handle: "the.clubber", role: "promoter", active: false }] };
async function venuePreflight(claim, venue, { title = "VELIKI SOLISTIČKI KONCERT MIRE ŠKORIĆ POVODOM 40 GODINA KARIJERE", handle = "tickets.rs", artists = ["MIRA Škorić"], date = "2026-11-19", extraRows = [], globalClaim = claim } = {}) {
  const sourceRow = `${title} ${date}`;
  const raw = JSON.stringify({ ...JSON.parse(event.rawExtractionJson), venue: globalClaim,
    schedule_entries: [{ date, venue: claim, title, artists, source_text: sourceRow,
      date_evidence: { resolved_date: date } }, ...extraRows] });
  const saved = { ...proofSource, handle, username: handle, analysisResultJson: raw,
    caption: `${title} ${date} ${claim}`, postedAt: "2026-10-01T12:00:00.000Z" };
  const fingerprint = buildInstagramSourceOccurrenceFingerprint(saved);
  const candidate = { ...pendingProofEvent, title, date, venue: venue.name, venueId: venue._id,
    venueInstagramHandle: venue.instagramHandle, artists, rawExtractionJson: raw,
    sourceCaption: saved.caption, sourcePostedAt: saved.postedAt,
    normalizedFieldsJson: JSON.stringify({ ...fields, title, normalizedDate: date, normalizedVenue: venue.name,
      rawVenue: claim, rowSourceText: sourceRow, artists, sourceGroundingInstagramHandle: handle,
      sourceGroundingSourceCaption: saved.caption, sourceOccurrenceSourceFingerprint: fingerprint }) };
  const expected = { ...ownExpected, date, title, venue: venue.name, artists: candidate.artists };
  const receipt = { ...basePartialReceipt, sourceFingerprint: fingerprint, expectedKeys: [expected.key],
    expectedOccurrences: [expected], satisfiedKeys: [expected.key] };
  const ctx = proofContext(receipt, saved, candidate, directory, { ...proofLink, sourceFingerprint: fingerprint });
  const review = { ...exactReview, approvals: new Map([[candidate._id, { prepared: { candidate, venuePatch: {} }, humanReviewPatch: {} }]]) };
  const asOfMs = Date.parse("2026-10-15T12:00:00.000Z");
  const originalNow = Date.now;
  try {
    Date.now = () => asOfMs;
    return await evaluateAutomaticUniqueApproval(ctx, candidate, { asOfMs, prebuiltReview: review });
  } finally {
    Date.now = originalNow;
  }
}
const staleDollyConcert = await venuePreflight("Sava Centar", restaurant);
assert.equal(staleDollyConcert.diagnostic.holdReason, "persisted_source_policy_failed");
assert.equal(staleDollyConcert.diagnostic.repairCategory, "none", "a cross-brand venue replacement is not an autonomous alias repair");
assert.equal(staleDollyConcert.approval, null);
assert.equal((await venuePreflight("Sava Centar", concertHall)).diagnostic.eligible, true);
for (const [title, artists, date] of [["Marija Mihajlov, Hedonija Music", ["Marija Mihajlov", "Hedonija Music"], "2026-10-24"], ["Dejan Vrana", ["Dejan Vrana"], "2026-10-23"]]) {
  assert.equal((await venuePreflight("Dolly Bell Sava Centar", restaurant, { title, artists, date, handle: "dolly.bell.sc" })).diagnostic.eligible, true,
    "an explicit Dolly restaurant show remains eligible under the same source proof");
}
assert.equal((await venuePreflight("Dolly Bell Sava Centar", restaurant, { handle: "other.promoter" })).diagnostic.eligible, true,
  "posting provider identity does not override an independently named physical venue");
assert.equal((await venuePreflight("", restaurant, { globalClaim: "" })).diagnostic.eligible, true,
  "an absent venue claim does not create a new approval requirement");
assert.equal((await venuePreflight("Unknown cellar", restaurant)).diagnostic.eligible, true,
  "an unresolved claim retains the existing source policy");
assert.equal((await venuePreflight("the.clubber", restaurant)).diagnostic.holdReason, "persisted_source_policy_failed",
  "an explicitly excluded provider identity is not treated as an unknown physical venue, including a paused source");
assert.equal((await venuePreflight("Dolly Bell Sava Centar", restaurant, { globalClaim: "Sava Centar",
  extraRows: [{ source_text: "Another day in Sava Centar", venue: "Sava Centar" }] })).diagnostic.eligible, true,
  "an exact selected-row venue outranks a different global parent or another day's venue");
assert.deepEqual(automaticUniqueSourceVenueClaims({ rawVenue: "Sava Centar", rowSourceText: "Friday restaurant show" }, {
  extraction_contract_version: "event_evidence_v2", is_event: true, venue: "Sava Centar", schedule_entries: [
    { source_text: "Friday restaurant show", venue: "Dolly Bell Sava Centar" },
    { source_text: "Saturday hall concert", venue: "Sava Centar" },
  ],
}), ["Dolly Bell Sava Centar"]);
const reviewedPreflight = await evaluateAutomaticUniqueApproval({}, { ...pendingProofEvent, reviewedAt: 1 }, { asOfMs: proofAsOfMs });
assert.equal(reviewedPreflight.diagnostic.holdReason, "human_reviewed");
assert.equal(reviewedPreflight.approval, null);
const conflictReview = { ...exactReview, result: { complete: true, items: [{ ...exactReview.result.items[0], disposition: "ineligible", reason: "ineligible_source_conflict" }] }, approvals: new Map() };
const conflictPreflight = await evaluateAutomaticUniqueApproval(proofContext(basePartialReceipt, proofSource, pendingProofEvent), pendingProofEvent, { asOfMs: proofAsOfMs, prebuiltReview: conflictReview });
assert.equal(conflictPreflight.diagnostic.holdReason, "ineligible_source_conflict");
assert.equal(conflictPreflight.diagnostic.repairCategory, "source_conflict_review");
assert.equal(conflictPreflight.diagnostic.sourcePostId, proofSource._id);
assert.equal(conflictPreflight.approval, null);
const incompletePreflight = await evaluateAutomaticUniqueApproval(proofContext({ ...basePartialReceipt, deferredChildCount: 1, deferredChildKeys: ["qa-deferred"] }, proofSource, pendingProofEvent), pendingProofEvent, { asOfMs: proofAsOfMs, prebuiltReview: exactReview });
assert.equal(incompletePreflight.diagnostic.holdReason, "source_proof_incomplete");
assert.equal(incompletePreflight.diagnostic.repairCategory, "occurrence_completion");
assert.equal(incompletePreflight.approval, null);

process.env.ADMIN_CLERK_USER_IDS = "qa-diagnostic-owner";
process.env.CRON_SECRET = "qa-diagnostic-secret";
const diagnosticEvent = { _id: "qa-exact-diagnostic", _creationTime: 1, status: "pending", date: "2020-01-01", updatedAt: 123 };
let diagnosticReads = 0;
let diagnosticWrites = 0;
function diagnosticQuery(table, criteria = {}) {
  return {
    withIndex(_name, configure) { const filters = {}; const q = { eq(key, value) { filters[key] = value; return q; } }; configure(q); return diagnosticQuery(table, { ...criteria, ...filters }); },
    order() { return this; },
    async take(limit) { diagnosticReads += 1; const rows = table === "events" ? [diagnosticEvent] : []; return rows.filter((row) => Object.entries(criteria).every(([key, value]) => row[key] === value)).slice(0, limit); },
  };
}
const diagnosticCtx = {
  auth: { async getUserIdentity() { return { subject: "qa-diagnostic-owner" }; } },
  db: {
    async get(id) { diagnosticReads += 1; return id === diagnosticEvent._id ? diagnosticEvent : null; }, query: diagnosticQuery,
    async patch() { diagnosticWrites += 1; throw new Error("Read-only diagnostics wrote a row."); },
    async insert() { diagnosticWrites += 1; throw new Error("Read-only diagnostics inserted a row."); },
  },
};
const exactDiagnosticArgs = { items: [{ id: diagnosticEvent._id, expectedUpdatedAt: 123 }], asOfMs: proofAsOfMs };
const exactPendingDiagnostic = await diagnosePending._handler(diagnosticCtx, exactDiagnosticArgs);
assert.equal(exactPendingDiagnostic.items[0].holdReason, "ineligible_expired_event");
assert.equal(exactPendingDiagnostic.items[0].eligible, false);
assert.equal(diagnosticWrites, 0);
assert.equal(diagnosticEvent.updatedAt, 123);
const servicePendingDiagnostic = await diagnosePending._handler({ ...diagnosticCtx, auth: { async getUserIdentity() { return null; } } }, { ...exactDiagnosticArgs, serviceSecret: "qa-diagnostic-secret" });
assert.deepEqual(servicePendingDiagnostic, exactPendingDiagnostic);
const readsBeforeUnauthorized = diagnosticReads;
await assert.rejects(() => diagnosePending._handler({ ...diagnosticCtx, auth: { async getUserIdentity() { return null; } } }, exactDiagnosticArgs), /Authentication required/);
await assert.rejects(() => diagnosePending._handler({ ...diagnosticCtx, auth: { async getUserIdentity() { return { subject: "qa-not-admin" }; } } }, exactDiagnosticArgs), /Admin access required/);
assert.equal(diagnosticReads, readsBeforeUnauthorized);
await assert.rejects(() => diagnosePending._handler(diagnosticCtx, { ...exactDiagnosticArgs, items: [{ id: diagnosticEvent._id, expectedUpdatedAt: 122 }] }), /Event changed since/);
await assert.rejects(() => diagnosePending._handler(diagnosticCtx, { ...exactDiagnosticArgs, items: [exactDiagnosticArgs.items[0], exactDiagnosticArgs.items[0]] }), /unique exact/);
await assert.rejects(() => diagnosePending._handler(diagnosticCtx, { ...exactDiagnosticArgs, asOfMs: NaN }), /clock/);
assert.equal(diagnosticWrites, 0);

function makeHappySweepContext() {
  const pending = { ...proofEvent, status: "pending", updatedAt: 10, normalizedVenueIdentity: "qa hall" };
  const tables = new Map([
    ["events", new Map([[pending._id, structuredClone(pending)]])],
    ["scrapedPosts", new Map([[proofSource._id, structuredClone(proofSource)]])],
    ["instagramEventSources", new Map([[proofLink._id, structuredClone(proofLink)]])],
    ["instagramSourceOccurrenceReceipts", new Map([[basePartialReceipt._id, structuredClone(basePartialReceipt)]])],
  ]);
  const writes = [];
  const getTable = (name) => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name); };
  function query(table, criteria = {}) {
    const selected = () => [...getTable(table).values()].filter((row) => Object.entries(criteria).every(([key, value]) => typeof value === "function" ? value(row[key]) : row[key] === value));
    return {
      withIndex(_index, configure) {
        const filters = {};
        const q = {
          eq(field, value) { filters[field] = value; return q; },
          gte(field, value) { filters[field] = date => date >= value; return q; },
        };
        configure(q);
        return query(table, { ...criteria, ...filters });
      },
      order() { return this; },
      async take(limit) { return selected().slice(0, limit); },
      async unique() { const rows = selected(); assert.ok(rows.length <= 1); return rows[0] ?? null; },
      async paginate({ cursor, numItems }) { assert.equal(cursor, null); assert.equal(numItems, 1); return { page: selected().slice(0, numItems), isDone: true, continueCursor: "", pageStatus: "Done" }; },
    };
  }
  const ctx = { db: {
    query,
    async get(id) { for (const rows of tables.values()) if (rows.has(id)) return rows.get(id); return null; },
    async patch(id, patch) { for (const [table, rows] of tables) if (rows.has(id)) { rows.set(id, { ...rows.get(id), ...structuredClone(patch) }); writes.push({ table, id, patch: structuredClone(patch) }); return; } throw new Error("Unexpected QA patch: " + id); },
    async insert(table, value) { const id = "qa-happy-" + table + "-" + (getTable(table).size + 1); getTable(table).set(id, { _id: id, _creationTime: Date.now(), ...structuredClone(value) }); writes.push({ table, id, insert: structuredClone(value) }); return id; },
  } };
  return { ctx, tables, writes, eventId: pending._id };
}
const happySweep = makeHappySweepContext();
const originalHappyNow = Date.now;
try {
  Date.now = () => proofAsOfMs;
  const unmapped = makeHappySweepContext();
  const pending = await unmapped.ctx.db.get(unmapped.eventId);
  pending.normalizedFieldsJson = JSON.stringify({
    ...JSON.parse(pending.normalizedFieldsJson),
    venueAccountFallbackVersion: 1,
    venueSource: "handle_map",
    trustedVenueSource: true,
    sourceAccountRole: "venue",
  });
  const unchanged = structuredClone(pending);
  const unmappedArgs = {
    items: [{ id: pending._id, expectedUpdatedAt: pending.updatedAt }],
    asOfMs: proofAsOfMs,
    serviceSecret: "qa-diagnostic-secret",
  };
  const accountCheck = await diagnosePending._handler(unmapped.ctx, unmappedArgs);
  assert.equal(accountCheck.items[0].holdReason, "ineligible_source_policy");
  assert.equal(accountCheck.items[0].eligible, false);
  assert.equal(unmapped.writes.length, 0);
  const accountSweep = await sweepPage._handler(unmapped.ctx, {});
  assert.equal(accountSweep.approvedCount, 0);
  assert.deepEqual(await unmapped.ctx.db.get(unmapped.eventId), unchanged);
  assert.equal([...unmapped.tables.get("automaticUniqueApprovalState").values()][0].classificationErrorCount, 0);
  assert.equal([...unmapped.tables.get("automaticApprovalHolds").values()][0].holdReason, "ineligible_source_policy");
  const readTable = unmapped.ctx.db.query;
  unmapped.ctx.db.query = (table) => {
    if (table === "instagramSources") throw new Error("Account lookup unavailable");
    return readTable(table);
  };
  await assert.rejects(diagnosePending._handler(unmapped.ctx, unmappedArgs), /Account lookup unavailable/);
  const observedBeforeApproval = await diagnosePending._handler(happySweep.ctx, { items: [{ id: happySweep.eventId, expectedUpdatedAt: 10 }], asOfMs: proofAsOfMs, serviceSecret: "qa-diagnostic-secret" });
  assert.equal(observedBeforeApproval.items[0].eligible, true);
  assert.equal(observedBeforeApproval.items[0].sourceProofReason, "complete");
  const exact = makeHappySweepContext();
  const exactArgs = { id: exact.eventId, expectedUpdatedAt: 10, expectedDate: proofEvent.date,
    sourcePostId: proofSource._id, sourceRevision: observedBeforeApproval.items[0].sourceRevision,
    sourceOccurrenceKey: proofEvent.sourceOccurrenceKey };
  const recheck = (patch = {}) => recheckExactFuturePending._handler(exact.ctx, { ...exactArgs, ...patch });
  assert.equal((await recheck()).reason, "future_day_required");
  Date.now = () => proofAsOfMs - 86_400_000;
  assert.equal((await recheck()).outcome, "held");
  Object.assign(exact.tables.get("instagramSourceOccurrenceReceipts").get(basePartialReceipt._id),
    { expectedKeys: [ownExpected.key], expectedOccurrences: [ownExpected] });
  for (const patch of [{ expectedUpdatedAt: 11 }, { expectedDate: "2035-01-16" }, { sourcePostId: "another-source" },
    { sourceRevision: exactArgs.sourceRevision + 1 }, { sourceOccurrenceKey: "another-occurrence" }]) {
    assert.equal((await recheck(patch)).outcome, "stale");
  }
  assert.equal(exact.writes.length, 0);
  assert.equal((await recheck()).outcome, "approved");
  assert.equal((await recheck()).outcome, "stale");
  assert.equal(exact.tables.get("eventAuditLog").size, 1);
  assert.equal((await exact.ctx.db.get(exact.eventId)).publicationState, "publishable");
  Date.now = () => proofAsOfMs;
  assert.equal(happySweep.writes.length, 0);
  const result = await sweepPage._handler(happySweep.ctx, {});
  assert.equal(result.approvedCount, 1);
  assert.equal(result.scannedCount, 1);
  assert.equal(result.cycleComplete, true);
  const approvedEvent = happySweep.tables.get("events").get(happySweep.eventId);
  assert.equal(approvedEvent.status, "approved");
  assert.equal(approvedEvent.automaticUniqueApprovalPolicyVersion, 1);
  assert.ok(approvedEvent.updatedAt > 10);
  assert.equal(approvedEvent.reviewedAt, undefined);
  assert.equal(approvedEvent.reviewedBy, undefined);
  assert.equal(approvedEvent.humanReviewedStructuredSourcePolicyVersion, undefined);
  assert.equal(approvedEvent.publicationState, "publishable");
  assert.equal(await isCanonicallyGroundedApprovedEvent(happySweep.ctx, approvedEvent), true);
  const finalFields = JSON.parse(approvedEvent.normalizedFieldsJson);
  assert.equal(finalFields.confidence, 0.01);
  assert.deepEqual(finalFields.moderationPendingReasons, []);
  assert.equal(happySweep.tables.get("eventAuditLog").size, 1);
  assert.equal(happySweep.tables.get("automaticUniqueApprovalState").values().next().value.approvedCount, 1);
  assert.equal(happySweep.tables.get("automaticApprovalHolds")?.size ?? 0, 0);
  assert.equal(happySweep.writes.some((write) => ["scrapedPosts", "instagramEventSources", "instagramSourceOccurrenceReceipts"].includes(write.table)), false);
} finally { Date.now = originalHappyNow; }

const scopedVenueSource = {
  ...JSON.parse(proofRaw),
  venue: "Monthly promoter program",
  schedule_entries: [
    { source_text: "Friday venue act", venue: "Hartefakt Kuća" },
    { source_text: "Saturday venue act", venue: "Evropska kuća" },
  ],
};
assert.deepEqual(readUpcomingVenueRepairClaims({ rowSourceText: "Friday venue act" }, scopedVenueSource), ["Hartefakt Kuća"]);
assert.equal(readUpcomingVenueRepairClaims({ rowSourceText: "An unmatched act" }, scopedVenueSource), null);
assert.deepEqual(readUpcomingVenueRepairClaims({ rowSourceText: "Friday venue act" }, {
  ...scopedVenueSource, schedule_entries: [...scopedVenueSource.schedule_entries, scopedVenueSource.schedule_entries[0]],
}), ["Hartefakt Kuća"]);
assert.equal(readUpcomingVenueRepairClaims({ rowSourceText: "Friday venue act" }, {
  ...scopedVenueSource, schedule_entries: [...scopedVenueSource.schedule_entries, { source_text: "Friday venue act" }],
}), null);
assert.equal(readUpcomingVenueRepairClaims({ rowSourceText: "Friday venue act" }, {
  ...scopedVenueSource, source_conflicts: [{ field: "venue" }],
}), null);

const repairVenue = {
  _id: "qa-repair-venue", _creationTime: 1, updatedAt: 1,
  name: "QA Hall", instagramHandle: "qa_hall", category: "venue", publicStatus: "published",
  aliases: ["QA Hall Theatre"],
};
const repairAccount = {
  _id: "qa-repair-account", handle: "qa_hall", role: "venue", active: true,
  venueId: repairVenue._id, updatedAt: 1,
};
function representativeFixture() {
  const fixture = makeHappySweepContext();
  fixture.tables.set("venues", new Map([[repairVenue._id, repairVenue]]));
  const rows = fixture.tables.get("events");
  const first = rows.get(fixture.eventId);
  Object.assign(first, { venueId: repairVenue._id, venueInstagramHandle: "qa_hall", normalizedVenueInstagramHandle: "qa_hall",
    timeStatus: "confirmed", normalizedFieldsJson: JSON.stringify({ ...JSON.parse(proofFields),
      timeStatus: "confirmed", timeEvidenceKind: "start_time_stated", timeEvidenceVerified: true, dateEvidenceVerified: true }) });
  const post = { ...proofSource, _id: "qa-second-post", postId: "QAEXACT2", instagramPostUrl: "https://www.instagram.com/p/QAEXACT2/" };
  const sourceIdentity = adaptInstagramScrapedPostToSourceDocument(post).sourceIdentity;
  const sourceFingerprint = buildInstagramSourceOccurrenceFingerprint(post);
  const second = { ...first, _id: "qa-second-event", _creationTime: first._creationTime + 1,
    instagramPostId: post.postId, instagramPostUrl: post.instagramPostUrl, sourceOccurrenceKey: "qa-second-key",
    normalizedFieldsJson: JSON.stringify({ ...JSON.parse(first.normalizedFieldsJson), sourceGroundingInstagramPostId: post.postId,
      sourceGroundingInstagramPostUrl: post.instagramPostUrl, sourceOccurrenceSourceFingerprint: sourceFingerprint, sourceOccurrenceKey: "qa-second-key" }) };
  const link = { ...proofLink, _id: "qa-second-link", eventId: second._id, sourceIdentity, sourceFingerprint, sourceOccurrenceKey: second.sourceOccurrenceKey };
  const receipt = { ...basePartialReceipt, _id: "qa-second-receipt", sourceFingerprint, sourceIdentity, expectedKeys: [second.sourceOccurrenceKey],
    expectedOccurrences: [{ ...ownExpected, key: second.sourceOccurrenceKey }], satisfiedKeys: [second.sourceOccurrenceKey],
    satisfiedOccurrences: [{ key: second.sourceOccurrenceKey, eventId: second._id }] };
  rows.set(second._id, second);
  for (const [table, doc] of [["scrapedPosts", post], ["instagramEventSources", link], ["instagramSourceOccurrenceReceipts", receipt]]) {
    fixture.tables.get(table).set(doc._id, doc);
  }
  return { ...fixture, rows, first, second };
}

try {
  Date.now = () => proofAsOfMs;
  const { ctx, tables, rows, first, second } = representativeFixture();
  const args = { id: first._id, expectedUpdatedAt: first.updatedAt, corroborating: [{ id: second._id, expectedUpdatedAt: second.updatedAt }] };
  const diag = async (event) => (await evaluateAutomaticUniqueApproval(ctx, event)).diagnostic;
  const grouped = representativeFixture();
  const groupedReceipt = grouped.tables.get("instagramSourceOccurrenceReceipts").get(basePartialReceipt._id);
  Object.assign(groupedReceipt, { expectedKeys: [ownExpected.key], expectedOccurrences: [ownExpected] });
  Date.now = () => proofAsOfMs - 86_400_000;
  const singleton = await recheckExactFuturePending._handler(grouped.ctx, {
    id: grouped.first._id, expectedUpdatedAt: grouped.first.updatedAt, expectedDate: grouped.first.date,
    sourcePostId: proofSource._id, sourceRevision: 1, sourceOccurrenceKey: grouped.first.sourceOccurrenceKey,
  });
  assert.equal(singleton.reason, "representative_review_required");
  assert.equal(grouped.writes.length, 0);
  Date.now = () => proofAsOfMs;
  assert.deepEqual((await diag(second)).conflictIds, [first._id], "The winner is stable even when the newer source is read first.");
  assert.equal((await diag(first)).eligible, true);
  assert.equal((await diag(second)).eligible, false);
  const receipt = tables.get("instagramSourceOccurrenceReceipts").get(basePartialReceipt._id);
  tables.get("instagramSourceOccurrenceReceipts").delete(receipt._id);
  assert.equal((await diag(second)).eligible, true, "A source missing its own receipt cannot displace a fully proven peer.");
  tables.get("instagramSourceOccurrenceReceipts").set(receipt._id, receipt);
  for (const extra of [
    { status: "approved", publicationState: "publishable" }, { status: "approved", publicationState: "hidden" },
    { status: "rejected" }, { status: "pending", reviewedBy: "admin" },
    { status: "approved", publicationState: "publishable", title: "A separate announcement", time: "TBD", timeStatus: "unknown", artists: [] },
  ]) {
    rows.set("outside", { ...first, _id: "outside", ...extra });
    assert.equal((await diag(first)).eligible, false, JSON.stringify(extra));
    rows.delete("outside");
  }
  assert.equal((await approvePendingRepresentative._handler(ctx, { ...args, corroborating: [{ id: second._id, expectedUpdatedAt: 999 }] })).outcome, "stale");
  assert.equal((await approvePendingRepresentative._handler(ctx, args)).outcome, "approved");
  assert.equal((await approvePendingRepresentative._handler(ctx, args)).outcome, "already_approved");
  assert.equal((await diag(second)).holdReason, "duplicate_same_occurrence");
  assert.equal(rows.get(second._id).status, "pending");
  assert.equal(tables.get("eventAuditLog").size, 1);
  const salon = { ...first, title: "International Performance Art Salon", artists: ["Branko Žujković", "Pino Ivančić"] };
  const work = { ...second, title: "Oproštaj / Forgiveness", artists: ["Branko Žujković"] };
  assert.equal(classifyApprovalCandidates(salon, work), "ambiguous");
  assert.equal(classifyApprovalCandidates(work, salon), "ambiguous");
  assert.equal(classifyApprovalCandidates(work, { ...work, instagramPostId: "SECOND", instagramPostUrl: "https://www.instagram.com/p/SECOND/", sourceOccurrenceKey: "SECOND" }), "proven_duplicate");
} finally { Date.now = originalHappyNow; }
function makeBlankVenueRepairContext(status = "pending") {
  const blank = makeHappySweepContext();
  const blankEvent = blank.tables.get("events").get(blank.eventId);
  Object.assign(blankEvent, { status, venue: "", normalizedVenueIdentity: undefined, normalizedFieldsJson: JSON.stringify({
    ...JSON.parse(proofFields), normalizedVenue: "", rowSourceText: event.sourceCaption,
  }) });
  Object.assign(blank.tables.get("scrapedPosts").get(proofSource._id), { updatedAt: 2 });
  Object.assign(blank.tables.get("instagramEventSources").get(proofLink._id), { updatedAt: 3 });
  blank.tables.get("instagramSourceOccurrenceReceipts").get(basePartialReceipt._id).expectedOccurrences[0].venue = "";
  blank.tables.set("venues", new Map([[repairVenue._id, repairVenue]]));
  blank.tables.set("instagramSources", new Map([[repairAccount._id, repairAccount]]));
  blank.tables.set("venueIdentities", new Map(buildVenueIdentityClaims(repairVenue).map((claim, index) => {
    const _id = `qa-repair-identity-${index}`;
    return [_id, { ...claim, _id, active: true, venueId: repairVenue._id }];
  })));
  return blank;
}
const blank = makeBlankVenueRepairContext();
const repairArgs = { id: blank.eventId, expectedUpdatedAt: 10, serviceSecret: "qa-diagnostic-secret" };
try {
  Date.now = () => proofAsOfMs;
  function namedFixture() {
    const fixture = makeBlankVenueRepairContext();
    const row = fixture.tables.get("events").get(fixture.eventId);
    row.normalizedFieldsJson = JSON.stringify({ ...JSON.parse(row.normalizedFieldsJson),
      titleUsedFallback: false, titleDerivedFromContext: false, approvalTitleSensible: true,
      sourceOccurrencePlanUnverified: false, dateEvidenceVerified: true, identityEvidenceVerified: true,
      timeEvidenceVerified: true, venueEvidenceVerified: true, moderationPendingReasons: ["unresolved_venue_identity"],
    });
    fixture.ctx.runMutation = async (_ref, args) => {
      const saved = structuredClone(fixture.tables);
      const writeCount = fixture.writes.length;
      try { return await checkNamedVenue._handler(fixture.ctx, args); }
      catch (error) {
        fixture.tables.clear();
        for (const [name, records] of saved) fixture.tables.set(name, records);
        fixture.writes.length = writeCount;
        throw error;
      }
    };
    return { ...fixture, row };
  }
  const named = namedFixture();
  assert.equal(hasNamedPendingVenueEvidence(named.row), true);
  for (const patch of [{ reviewedBy: "moderator" }, { reviewedAt: 1 }, { moderationNote: "Keep pending" },
    { status: "rejected" }, { sourceConflictFields: ["venue"] }, { sourceCaption: "The show has been postponed." },
    { date: "2000-01-01" }, { rawExtractionJson: "{}" }]) {
    assert.equal(hasNamedPendingVenueEvidence({ ...named.row, ...patch }), false);
  }
  // An owner can corroborate a schedule title in both the poster row and the caption.
  const heading = structuredClone(named.row);
  const headingFields = JSON.parse(heading.normalizedFieldsJson);
  const headingRaw = JSON.parse(heading.rawExtractionJson);
  const headline = "Kako sam naučila da vozim";
  const line = "16.01._16h " + headline;
  Object.assign(heading, { title: headline, dateEvidenceText: "16.01.", dateEvidenceResolvedDate: heading.date,
    sourceCaption: "Na programu je predstava „Kako sam naučila da vozim”." });
  heading.normalizedFieldsJson = JSON.stringify({ ...headingFields, title: headline, rowSourceText: line, identityEvidenceVerified: false,
    sourceAccountRole: "venue", moderationPendingReasons: ["missing_venue", "invalid_identity_evidence"] });
  const headingEntry = { title: headline, source_text: line, date_evidence: { is_relative: false, resolved_date: heading.date, exact_text: "16.01." } };
  heading.rawExtractionJson = JSON.stringify({ ...headingRaw, schedule_entries: [headingEntry] });
  assert.equal(hasNamedPendingVenueEvidence(heading), true);
  assert.equal(hasNamedPendingVenueEvidence({ ...heading, sourceCaption: "Druga predstava." }), false);
  assert.equal(hasNamedPendingVenueEvidence({ ...heading, rawExtractionJson: JSON.stringify({ ...headingRaw, schedule_entries: [headingEntry, headingEntry] }) }), false);
  const pinned = {
    status: "pending", venue: "", title: "SCA Judges Class", date: "2027-01-29",
    dateEvidenceResolvedDate: "2027-01-29", dateEvidenceSource: "poster", dateEvidenceIsRelative: false,
    dateEvidenceText: "29–30. JANUAR 2027; PETAK · 29. JANUAR",
    sourceCaption: "Petak, 29. januar: SCA Judges Class. Prijave.\n📍 Gastro Hub, Žorža Klemansoa 27G, Beograd",
  };
  const workshop = { venue: "Gastro Hub", title: pinned.title, source_text: "PETAK · 29. JANUAR / SCA Judges Class",
    date_evidence: { source: "poster", is_relative: false, resolved_date: pinned.date, exact_text: pinned.dateEvidenceText } };
  const workshopRaw = { extraction_contract_version: "event_evidence_v2", is_event: true, source_conflicts: [],
    schedule_entries: [workshop, { title: "", date_evidence: { resolved_date: "2027-04-24" } }] };
  pinned.rawExtractionJson = JSON.stringify(workshopRaw);
  assert.deepEqual(pinnedProgrammeRow(pinned), { place: "Gastro Hub", address: "Žorža Klemansoa 27G, Beograd" });
  for (const patch of [
    { sourceCaption: pinned.sourceCaption.replace("29.", "30.") },
    { sourceCaption: pinned.sourceCaption.replace("Gastro Hub", "Vespa") },
    { sourceCaption: pinned.sourceCaption + "\n📍 Gastro Hub, Žorža Klemansoa 27G, Beograd" },
    { sourceCaption: pinned.sourceCaption + "\nOtkazano" },
    { rawExtractionJson: JSON.stringify({ ...workshopRaw, schedule_entries: [workshop, workshop] }) },
  ]) assert.equal(pinnedProgrammeRow({ ...pinned, ...patch }), undefined);
  const namedPlan = (await previewVenueRepair._handler(named.ctx, repairArgs)).plan;
  const namedArgs = { plan: namedPlan, serviceSecret: repairArgs.serviceSecret };
  assert.equal((await recheckNamed._handler(named.ctx, { ...namedArgs, plan: { ...namedPlan, expectedReceiptUpdatedAt: -1 } })).outcome, "stale");
  assert.equal(named.writes.length, 0);
  const duplicate = { ...named.row, _id: "qa-late-competing-post", venue: repairVenue.name,
    normalizedVenueIdentity: "qa hall", venueId: repairVenue._id, status: "approved" };
  named.tables.get("events").set(duplicate._id, duplicate);
  assert.equal((await recheckNamed._handler(named.ctx, namedArgs)).outcome, "held");
  assert.equal(named.writes.length, 0);
  assert.equal(named.tables.get("events").get(named.eventId).venue, "");
  named.tables.get("events").delete(duplicate._id);
  assert.equal((await recheckNamed._handler(named.ctx, namedArgs)).outcome, "approved");
  const afterWriteCount = named.writes.length;
  assert.equal((await recheckNamed._handler(named.ctx, namedArgs)).outcome, "already_applied");
  assert.equal(named.writes.length, afterWriteCount);
  assert.equal(await isCanonicallyGroundedApprovedEvent(named.ctx, named.tables.get("events").get(named.eventId)), true);
  const repairPreview = await previewVenueRepair._handler(blank.ctx, repairArgs);
  assert.equal(repairPreview.venue, repairVenue.name);
  assert.equal(repairPreview.instagramHandle, repairVenue.instagramHandle);
  assert.equal(blank.writes.length, 0);
  const conflictingRows = makeBlankVenueRepairContext();
  const rawWithVenueConflict = JSON.stringify({ ...JSON.parse(proofRaw), schedule_entries: [
    ...JSON.parse(proofRaw).schedule_entries,
    { source_text: event.sourceCaption, venue: "Another hall" },
  ] });
  conflictingRows.tables.get("scrapedPosts").get(proofSource._id).analysisResultJson = rawWithVenueConflict;
  conflictingRows.tables.get("events").get(conflictingRows.eventId).rawExtractionJson = rawWithVenueConflict;
  await assert.rejects(() => previewVenueRepair._handler(conflictingRows.ctx, repairArgs), /does not resolve to one exact venue/);
  assert.equal(conflictingRows.writes.length, 0);
  await assert.rejects(() => applyVenueRepair._handler(blank.ctx, {
    plan: { ...repairPreview.plan, expectedSourceLinkUpdatedAt: 500 }, serviceSecret: repairArgs.serviceSecret,
  }), /evidence changed after preview/);
  assert.equal(blank.writes.length, 0);
  const repaired = await applyVenueRepair._handler(blank.ctx, { plan: repairPreview.plan, serviceSecret: repairArgs.serviceSecret });
  assert.equal(repaired.status, "approved");
  assert.equal(repaired.publicationState, "publishable");
  assert.equal(repaired.holdReason, null);
  assert.equal(blank.tables.get("events").get(blank.eventId).venueId, repairVenue._id);
  const receipt = blank.tables.get("instagramSourceOccurrenceReceipts").get(basePartialReceipt._id);
  assert.equal(receipt.expectedOccurrences[0].venue, repairVenue.name);
  assert.deepEqual(receipt.expectedOccurrences[1], pastExpected);
  assert.deepEqual(receipt.satisfiedOccurrences, basePartialReceipt.satisfiedOccurrences);
  assert.equal(await isCanonicallyGroundedApprovedEvent(blank.ctx, blank.tables.get("events").get(blank.eventId)), true);

  const approvedBlank = makeBlankVenueRepairContext("approved");
  const recheckCase = makeBlankVenueRepairContext("approved");
  const held = recheckCase.tables.get("events").get(recheckCase.eventId);
  Object.assign(held, { publicationState: "pending_verification", publicationReason: "venue_unresolved" });
  const target = { id: held._id, version: held.updatedAt };
  assert.equal(canRecheck(held), true);
  const later = { ...held, date: "2035-01-20", updatedAt: Date.now() - 2 * 3_600_000 };
  const hours = Array.from({ length: 12 }, (_, i) => Date.now() + i * 3_600_000);
  assert.equal(hours.filter(t => dueForReview(later, t, false)).length, 1);
  assert.equal(hours.filter(t => dueForReview(later, t, true)).length, 12);
  assert.equal(hours.filter(t => dueForReview({ ...later, publicationReason: "occurrence_incomplete" }, t, true)).length, 1);
  assert.equal(dueForReview({ ...later, updatedAt: Date.now() - 3_600_000 }, Date.now(), false), true);
  assert.equal(dueForReview(held, Date.now(), false), true);
  for (const patch of [{ status: "pending" }, { status: "rejected" }, { publicationState: "hidden" },
    { publicationReason: "reviewed_venue_cancellation" }, { sourceConflictFields: ["time"] },
    { date: "2035-01-14" }, { date: "2035-02-30" }, { time: "TBD", timeStatus: "confirmed" },
    { time: "invalid", timeStatus: "unknown" }, { time: "12:59" }, { time: "13:00" }]) {
    assert.equal(canRecheck({ ...held, ...patch }), false, JSON.stringify(patch));
  }
  assert.equal(canRecheck({ ...held, time: "13:01" }), true);
  for (const time of ["TBD", undefined]) {
    assert.equal(canRecheck({ ...held, time, timeStatus: "unknown" }), true);
    assert.equal(canRecheck({ ...held, time, timeStatus: "unknown", date: "2035-01-14" }), false);
  }
  assert.equal(canRecheck({ ...held, date: "2035-01-16", time: "TBD" }), true);
  assert.equal(await recheck._handler(recheckCase.ctx, { ...target, version: target.version + 1 }), false);
  assert.equal(recheckCase.writes.length, 0);
  assert.equal(await recheck._handler(recheckCase.ctx, target), true);
  assert.equal(await recheck._handler(recheckCase.ctx, target), false);
  assert.equal(recheckCase.tables.get("events").get(held._id).publicationState, "publishable");
  let next;
  const page = await recheckSweep._handler({
    runQuery: async () => ({ items: [target, target], next: "next" }),
    runMutation: async () => true,
    scheduler: { runAfter: async (_delay, _ref, args) => { next = args.continuation; } },
  }, {});
  assert.deepEqual(page, { examined: 2, errors: 0, published: 2, continued: true });
  assert.deepEqual(next, { day: "2035-01-15", cursor: "next", depth: 1, startedAt: Date.now() });
  const aliasSibling = { ...proofEvent, _id: "qa-same-date-alias", venue: "QA Hall Theatre", updatedAt: 14 };
  approvedBlank.tables.get("events").set(aliasSibling._id, aliasSibling);
  await assert.rejects(() => previewVenueRepair._handler(approvedBlank.ctx, repairArgs), /exact alias may represent the same occurrence/);
  assert.equal(approvedBlank.writes.length, 0);
  approvedBlank.tables.get("events").delete(aliasSibling._id);
  approvedBlank.tables.get("events").set(aliasSibling._id, {
    ...aliasSibling, venue: repairVenue.name, venueId: repairVenue._id,
  });
  await assert.rejects(() => previewVenueRepair._handler(approvedBlank.ctx, repairArgs), /EVENT_DUPLICATE|EVENT_AMBIGUOUS/);
  assert.equal(approvedBlank.writes.length, 0);
  approvedBlank.tables.get("events").delete(aliasSibling._id);
  const approvedPlan = await previewVenueRepair._handler(approvedBlank.ctx, repairArgs);
  const approvedRepair = await applyVenueRepair._handler(approvedBlank.ctx, { plan: approvedPlan.plan, serviceSecret: repairArgs.serviceSecret });
  assert.equal(approvedRepair.status, "approved");
  assert.equal(approvedRepair.publicationState, "publishable");

  const largeReceipt = makeBlankVenueRepairContext("approved");
  const largeSourceReceipt = largeReceipt.tables.get("instagramSourceOccurrenceReceipts").get(basePartialReceipt._id);
  const siblingIds = [];
  for (let index = 0; index < 6; index += 1) {
    const id = `qa-receipt-sibling-${index}`;
    const key = `qa-occurrence-sibling-${index}`;
    const title = `Sibling show ${index}`;
    const date = `2035-01-${16 + index}`;
    const sibling = { ...proofEvent, _id: id, sourceOccurrenceKey: key, title, date,
      normalizedFieldsJson: JSON.stringify({ ...JSON.parse(proofFields), title, normalizedDate: date, sourceOccurrenceKey: key }),
    };
    largeReceipt.tables.get("events").set(id, sibling);
    largeSourceReceipt.expectedKeys.push(key);
    largeSourceReceipt.expectedOccurrences.push({ ...ownExpected, key, date: sibling.date, title: sibling.title });
    largeSourceReceipt.satisfiedKeys.push(key);
    largeSourceReceipt.satisfiedOccurrences.push({ key, eventId: id });
    siblingIds.push(id);
  }
  const deferred = [];
  largeReceipt.ctx.scheduler = {
    async runAfter(_delay, _reference, args) { deferred.push(structuredClone(args)); },
  };
  const largePlan = await previewVenueRepair._handler(largeReceipt.ctx, repairArgs);
  const largeResult = await applyVenueRepair._handler(largeReceipt.ctx, { plan: largePlan.plan, serviceSecret: repairArgs.serviceSecret });
  const repairedEvent = largeReceipt.tables.get("events").get(largeReceipt.eventId);
  assert.equal(largeResult.publicationState, "publishable", "The exact repair must be visible even when sibling refresh is deferred.");
  assert.equal(await isCanonicallyGroundedApprovedEvent(largeReceipt.ctx, repairedEvent), true);
  assert.deepEqual(deferred, [
    { eventIds: [largeReceipt.eventId, ...siblingIds], offset: 0 },
    { eventId: largeReceipt.eventId },
  ], "The newly published event schedules discovery while its siblings await publication refresh.");
  assert.ok(siblingIds.every((id) => largeReceipt.tables.get("events").get(id).publicationReason === "derived_state_refresh_deferred"));

  const promoter = makeBlankVenueRepairContext();
  const noExplicitVenue = JSON.stringify({
    ...JSON.parse(proofRaw),
    schedule_entries: JSON.parse(proofRaw).schedule_entries.map((row, index) => index === 0 ? { ...row, venue: "" } : row),
  });
  promoter.tables.get("scrapedPosts").get(proofSource._id).analysisResultJson = noExplicitVenue;
  promoter.tables.get("events").get(promoter.eventId).rawExtractionJson = noExplicitVenue;
  promoter.tables.get("instagramSources").set(repairAccount._id, { ...repairAccount, role: "promoter" });
  await assert.rejects(() => previewVenueRepair._handler(promoter.ctx, repairArgs), /does not resolve to one exact venue/);
  assert.equal(promoter.writes.length, 0);
} finally { Date.now = originalHappyNow; }

try {
  Date.now = () => Date.parse("2027-01-02T12:00:00Z");
  {
    const sourceCaption = "15.01.2035 | 23h | 📍 QA Hall";
    const candidate = { ...proofEvent, sourceCaption, date: "2035-01-15", venue: "QA Hall", time: "23:00",
      timeStatus: "confirmed", publicationState: "pending_verification", publicationReason: "venue_unresolved" };
    const entry = { date: candidate.date, venue: candidate.venue, time: candidate.time, source_text: sourceCaption,
      date_evidence: { exact_text: "15.01.2035", resolved_date: candidate.date, source: "caption", is_relative: false },
      time_evidence: { exact_text: "23h", status: "start_time_stated", source: "caption" } };
    const analysisResultJson = JSON.stringify({ extraction_contract_version: "event_evidence_v2", is_event: true,
      source_conflicts: [], schedule_entries: [entry] });
    const posts = [0, 1].map(i => ({ ...proofSource, _id: i, caption: sourceCaption, analysisResultJson,
      postId: "repeat" + i, instagramPostUrl: "https://www.instagram.com/p/repeat" + i + "/", updatedAt: 1 }));
    const topology = { links: [], receipts: [], currentOccurrences: [] };
    for (const post of posts) {
      const sourceIdentity = adaptInstagramScrapedPostToSourceDocument(post).sourceIdentity;
      const sourceOccurrenceKey = "source-" + post._id;
      const factsJson = JSON.stringify({ localDate: candidate.date, titleClaim: "QA title", artistClaims: [], evidence: [],
        venueClaim: candidate.venue, startTime: candidate.time, timeRelation: "exact",
        policy: { approvalDisposition: "approved", pendingReasons: [], signals: [], structuredEvidenceVerified: true } });
      topology.links.push({ sourceIdentity, sourceOccurrenceKey, instagramPostId: post.postId });
      topology.receipts.push({ ...basePartialReceipt, sourceIdentity, expectedKeys: [sourceOccurrenceKey], expectedOccurrences: [entry] });
      topology.currentOccurrences.push({ sourceIdentity, sourceOccurrenceKey, venueResolutionStatus: "unresolved", factsJson,
        sourceDocumentId: post._id, sourceRevision: 1, sourceFingerprint: buildInstagramSourceOccurrenceFingerprint(post) });
    }
    const version = () => repeatedSourceVersions({ db: { get: async id => posts[id] } }, candidate, topology, proofSource.handle);
    const initial = await version();
    const savedLink = topology.links[1];
    Object.assign(candidate, { instagramPostId: posts[0].postId, instagramPostUrl: posts[0].instagramPostUrl });
    posts[1].canonicalSourceUrl = posts[1].instagramPostUrl;
    topology.currentOccurrences[1].canonicalSourceUrl = posts[1].canonicalSourceUrl;
    topology.links[1] = { ...savedLink, instagramPostId: candidate.instagramPostId, instagramPostUrl: candidate.instagramPostUrl,
      canonicalSourceUrl: posts[1].canonicalSourceUrl };
    assert.equal(await version(), initial);
    topology.links[1].canonicalSourceUrl = posts[0].instagramPostUrl;
    await assert.rejects(version);
    topology.links[1] = savedLink;
    posts[1].updatedAt++;
    assert.notEqual(await version(), initial);
    for (const changes of [{ caption: "Changed" }, { handle: "other" }, { sourceRevision: 2 }]) {
      const original = posts[1];
      posts[1] = { ...original, ...changes };
      await assert.rejects(version);
      posts[1] = original;
    }
    for (const change of [{ venue: "Another hall" }, { time: "23:30" }, { date: "2035-01-16" }]) {
      topology.receipts[1].expectedOccurrences = [{ ...entry, ...change }];
      await assert.rejects(version);
    }
  }
  const reviewed = (postId, handle, caption, locationName, entries, change = {}) => {
    const [row] = entries;
    const raw = { source_conflicts: [], schedule_entries: entries };
    const analysisResultJson = JSON.stringify(raw);
    const post = { postId, handle, username: handle, caption, locationName, analysisResultJson, ...change };
    return reviewedProgrammeVenue({
      date: row.date_evidence.resolved_date, dateEvidenceResolvedDate: row.date_evidence.resolved_date,
      dateEvidenceSource: row.date_evidence.source, dateEvidenceIsRelative: false, dateEvidenceText: row.date_evidence.exact_text,
      title: row.title, venue: row.venue, status: "approved", publicationState: "pending_verification",
      publicationReason: "venue_unresolved", instagramPostId: postId, rawExtractionJson: analysisResultJson,
      sourceCaption: caption,
    }, post, { sourceGroundingInstagramHandle: handle, sourceAccountRole: "promoter", rawVenue: row.venue,
      locationName, rowSourceText: row.source_text }, raw);
  };
  const rows = ["01-21", "01-28", "02-04", "02-11", "02-18", "03-04", "03-11", "03-18", "03-25"]
    .map((day, index) => {
      const title = index === 8 ? "Final Screening of the Antifilm Workshop" : "Workshop " + index;
      return { title, venue: index === 8 ? "Društveni centar KROV" : "",
        source_text: "Session " + (index + 1) + ", " + day + " | " + title,
        date_evidence: { exact_text: day, source: "poster", resolved_date: "2027-" + day, is_relative: false } };
    });
  const workshop = change => reviewed("4062191849870771632", "viz.antrop", "ANTIFILM- workshop", "Društveni centar KROV", rows, change);
  assert.equal(workshop(), "Društveni centar Krov");
  for (const mismatch of [{ postId: "different" }, { username: "other" }, { locationName: "Other" }, { analysisResultJson: "{}" }]) {
    assert.equal(workshop(mismatch), null);
  }
  rows[3].venue = "Another hall";
  assert.equal(workshop(), null);
  const row = { title: "Sjaj zvezda na plafonu", venue: "Poslovni centar NIS",
    source_text: "27.01. u 20.00 – „Sjaj zvezda na plafonu“\nPoslovni centar NIS",
    date_evidence: { exact_text: "27.01.", source: "caption", resolved_date: "2027-01-27", is_relative: false } };
  const nis = city => reviewed("4057677287444317107", "vecernjascena.radovic",
    "Ovog meseca vidimo se i u " + city + "!\n👉🏻 " + row.source_text, "", [row]);
  assert.equal(nis("Novom Sadu"), "Poslovni centar NIS – Novi Sad");
  assert.equal(nis("Beogradu"), null);
} finally { Date.now = originalHappyNow; }

console.log("QA passed: automatic unique approval diagnostics are read-only, authenticated, exact-versioned, source-grounded, and match the approval sweep.");
