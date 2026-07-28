import { describe, expect, it } from "vitest";

import type {
  EvidenceRecord,
  ValuationOutput
} from "../src/domain/schemas.js";
import type {
  EvidenceLedger
} from "../src/providers/evidence-bundle.js";
import { runTraceAnalyzer } from "../src/runtime/analyzer.js";
import { reviewRuntimeResult } from "../src/runtime/reviewer.js";

const target = {
  legalName: "Example Cloud Ltd",
  jurisdiction: "US",
  identifiers: [
    {
      scheme: "other" as const,
      value: "example-cloud"
    }
  ],
  aliases: ["Example Cloud"],
  identityConfidence: "resolved" as const
};

describe("reviewer target fact scope", () => {
  it("does not let broad-peer evidence improve target identity or coverage review", () => {
    const baseline = runTraceAnalyzer(ledger([]));
    const withBroadPeer = runTraceAnalyzer(
      ledger([
        record(
          "broad-peer-identity",
          "Example Cloud Ltd appears in a market peer landscape that reports public-company growth.",
          "market",
          "peer-market-position"
        )
      ])
    );

    expect(
      finding(baseline, "review-entity-certainty")
    ).toMatchObject({
      severity: "warning",
      evidenceIds: []
    });
    expect(
      finding(withBroadPeer, "review-entity-certainty")
    ).toEqual(finding(baseline, "review-entity-certainty"));
    expect(
      finding(withBroadPeer, "review-evidence-coverage")
    ).toEqual(finding(baseline, "review-evidence-coverage"));
    expect(
      finding(withBroadPeer, "review-evidence-coverage")
    ).toMatchObject({
      severity: "fail",
      evidenceIds: []
    });
  });

  it("does not let broad-peer security terms satisfy the target security guard", () => {
    const targetRecord = record(
      "target-profile",
      "Example Cloud Ltd sells subscription SaaS software.",
      "target",
      "target-gap"
    );
    const broadPeerRights = record(
      "broad-peer-rights",
      "A public peer discloses voting rights, liquidation preferences, fully diluted shares, options, and a complete cap table.",
      "market",
      "peer-market-position"
    );
    const baseline = runTraceAnalyzer(ledger([targetRecord]));
    const withBroadPeer = runTraceAnalyzer(
      ledger([targetRecord, broadPeerRights])
    );
    const baselineReview = reviewRuntimeResult({
      ...baseline,
      valuation: withConcludedSecurityValue(
        baseline.valuation,
        targetRecord.id
      )
    });
    const broadPeerReview = reviewRuntimeResult({
      ...withBroadPeer,
      valuation: withConcludedSecurityValue(
        withBroadPeer.valuation,
        targetRecord.id
      )
    });
    const baselineFinding = baselineReview.findings.find(
      (candidate) => candidate.id === "review-abstention-triggers"
    );
    const broadPeerFinding = broadPeerReview.findings.find(
      (candidate) => candidate.id === "review-abstention-triggers"
    );

    expect(broadPeerFinding).toEqual(baselineFinding);
    expect(broadPeerFinding).toMatchObject({
      severity: "fail",
      missingInformation: [
        expect.objectContaining({ id: "missing-cap-table" }),
        expect.objectContaining({ id: "missing-dilution" }),
        expect.objectContaining({ id: "missing-share-preferences" }),
        expect.objectContaining({ id: "missing-share-rights" })
      ]
    });
  });
});

function ledger(
  evidence: readonly EvidenceRecord[]
): EvidenceLedger {
  return {
    schemaVersion: "trace.evidence-ledger.v1",
    target,
    measurementDate: "2026-03-24",
    decisionMode: "full-analysis",
    evidence: [...evidence],
    excludedRecords: [],
    failedNotes: [],
    warnings: []
  };
}

function record(
  id: string,
  statement: string,
  subjectRole: "target" | "peer" | "market",
  researchIntent:
    | "target-gap"
    | "peer-cohort"
    | "peer-market-position"
): EvidenceRecord {
  return {
    id,
    sourceUrl: `https://${id}.example/source`,
    sourceTitle: `Source ${id}`,
    retrievedDate: "2026-03-24",
    publishedDate: "2026-03-20",
    sourceClass: "company-primary",
    epistemicClass: "extracted",
    shortExcerpt: statement,
    observedFacts: [
      {
        id: `${id}-fact`,
        statement,
        epistemicClass: "extracted",
        subjectRole,
        researchIntent,
        value: statement
      }
    ]
  };
}

function finding(
  analysis: ReturnType<typeof runTraceAnalyzer>,
  id: string
) {
  return analysis.review.findings.find(
    (candidate) => candidate.id === id
  );
}

function withConcludedSecurityValue(
  valuation: ValuationOutput,
  evidenceId: string
): ValuationOutput {
  return {
    ...valuation,
    securityLevelFairValue: {
      status: "concluded",
      field: "security-level-fair-value",
      range: {
        low: {
          amount: 8,
          currency: "USD",
          scale: "millions"
        },
        base: {
          amount: 10,
          currency: "USD",
          scale: "millions"
        },
        high: {
          amount: 12,
          currency: "USD",
          scale: "millions"
        }
      },
      basis: {
        method: "market-multiple",
        description:
          "Synthetic reviewer-regression conclusion.",
        evidenceIds: [evidenceId],
        assumptions: [],
        limitations: []
      }
    }
  };
}
