import { describe, expect, it } from "vitest";

import type {
  FactMetric,
  ObservedFact
} from "../src/domain/schemas.js";
import type {
  EvidenceLedger
} from "../src/providers/evidence-bundle.js";
import {
  assessPeerMarketPosition
} from "../src/runtime/peer-market-position.js";
import { runTraceAnalyzer } from "../src/runtime/analyzer.js";

const target = {
  legalName: "Example Cloud Ltd",
  jurisdiction: "US",
  identifiers: [
    {
      scheme: "other",
      value: "example-cloud"
    }
  ],
  aliases: ["Example Cloud"],
  identityConfidence: "resolved"
} satisfies EvidenceLedger["target"];

function fact(
  id: string,
  statement: string,
  metric: FactMetric,
  subjectRole: NonNullable<ObservedFact["subjectRole"]>,
  value: number,
  unit: string,
  overrides: Partial<ObservedFact> = {}
): ObservedFact {
  return {
    id,
    statement,
    epistemicClass: "extracted",
    metric,
    subjectRole,
    value,
    unit,
    period: {
      instantDate: "2026-03-01"
    },
    ...overrides
  };
}

function contextFact(
  id: string,
  statement: string
): ObservedFact {
  return {
    id,
    statement,
    epistemicClass: "extracted",
    subjectRole: "target",
    value: statement
  };
}

function record(
  id: string,
  observedFacts: readonly ObservedFact[],
  overrides: Partial<EvidenceLedger["evidence"][number]> = {}
): EvidenceLedger["evidence"][number] {
  return {
    id,
    sourceUrl: `https://${id}.example/source`,
    sourceTitle: `Source ${id}`,
    retrievedDate: "2026-03-24",
    publishedDate: "2026-03-10",
    sourceClass: "market-data",
    epistemicClass: "extracted",
    shortExcerpt: "Comparable SaaS software company evidence.",
    observedFacts: [...observedFacts],
    ...overrides
  };
}

function ledger(
  evidence: readonly EvidenceLedger["evidence"][number][]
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

function targetProfile(
  additionalFacts: readonly ObservedFact[] = []
): EvidenceLedger["evidence"][number] {
  return record(
    "target-profile",
    [
      contextFact(
        "target-business-model",
        "Example Cloud Ltd sells subscription SaaS software."
      ),
      ...additionalFacts
    ],
    {
      sourceClass: "company-primary",
      shortExcerpt:
        "Example Cloud Ltd sells subscription SaaS software."
    }
  );
}

describe("peer market-position assessment", () => {
  it("admits only legacy or peer-market-position research into peer coverage", () => {
    const analysis = runTraceAnalyzer(
      ledger([
        targetProfile([
          fact(
            "target-growth",
            "Example Cloud Ltd year-over-year revenue growth was 50 percent.",
            "revenue-growth",
            "target",
            50,
            "percent"
          )
        ]),
        record("target-gap-peer-a", [
          fact(
            "target-gap-peer-a-fact",
            "SaaS software Peer Alpha year-over-year revenue growth was 20 percent.",
            "revenue-growth",
            "peer",
            20,
            "percent",
            {
              researchIntent: "target-gap"
            }
          )
        ]),
        record("target-gap-peer-b", [
          fact(
            "target-gap-peer-b-fact",
            "SaaS software Peer Beta year-over-year revenue growth was 40 percent.",
            "revenue-growth",
            "peer",
            40,
            "percent",
            {
              researchIntent: "target-gap"
            }
          )
        ]),
        record("cohort-transaction", [
          fact(
            "cohort-transaction-fact",
            "SaaS software Peer Gamma was acquired for USD 300 million.",
            "transaction-value",
            "market",
            300,
            "USD millions",
            {
              researchIntent: "peer-cohort"
            }
          )
        ])
      ])
    );

    expect(analysis.peerMarketPosition).toMatchObject({
      status: "insufficient",
      sourceCount: 0,
      basisCount: 0,
      observations: []
    });
    expect(
      analysis.review.findings
        .flatMap((finding) => finding.missingInformation)
        .map((gap) => gap.id)
    ).toContain("missing-peer-market-position");
  });

  it("requires at least three independent sources across at least two bases", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile([
          fact(
            "target-growth",
            "Example Cloud Ltd year-over-year revenue growth was 50 percent.",
            "revenue-growth",
            "target",
            50,
            "percent"
          ),
          fact(
            "target-valuation",
            "Example Cloud Ltd had a USD 500 million company valuation.",
            "company-valuation",
            "target",
            500,
            "USD millions"
          )
        ]),
        record("growth-peer-a", [
          fact(
            "growth-a",
            "SaaS software Peer Alpha year-over-year revenue growth was 20 percent.",
            "revenue-growth",
            "peer",
            20,
            "percent"
          )
        ]),
        record("growth-peer-b", [
          fact(
            "growth-b",
            "SaaS software Peer Beta year-over-year revenue growth was 40 percent.",
            "revenue-growth",
            "peer",
            40,
            "%"
          )
        ]),
        record("valuation-peer", [
          fact(
            "valuation-peer-value",
            "SaaS software Peer Gamma completed an acquisition with a USD 300 million transaction value.",
            "transaction-value",
            "market",
            300,
            "USD millions"
          )
        ])
      ])
    );

    expect(assessment).toMatchObject({
      status: "sufficient",
      route: "software-saas",
      sourceCount: 3,
      basisCount: 2,
      coveredBases: [
        "operating-performance",
        "valuation-transaction"
      ],
      missingBases: ["market-multiple"]
    });

    const growth = assessment.metricAssessments.find(
      (candidate) => candidate.metric === "revenue-growth"
    );

    expect(growth).toMatchObject({
      normalizedUnit: "percent",
      observedRange: {
        low: 20,
        high: 40
      },
      sourceCount: 2,
      position: "above-observed-range",
      target: {
        normalizedValue: 50
      }
    });

    const transaction = assessment.metricAssessments.find(
      (candidate) => candidate.metric === "transaction-value"
    );

    expect(transaction).toMatchObject({
      basis: "valuation-transaction",
      sourceCount: 1,
      position: "position-unresolved"
    });
  });

  it("keeps every market-multiple metric in its own comparison group", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile(),
        record("revenue-multiple-a", [
          fact(
            "ev-revenue-a",
            "SaaS software peers traded at a 5x EV/revenue multiple.",
            "ev-revenue-multiple",
            "market",
            5,
            "x"
          )
        ]),
        record("revenue-multiple-b", [
          fact(
            "ev-revenue-b",
            "SaaS software peers traded at a 7x EV/revenue multiple.",
            "ev-revenue-multiple",
            "market",
            7,
            "×"
          )
        ]),
        record("earnings-multiple", [
          fact(
            "pe-multiple",
            "Listed SaaS software peers traded at a 20x price-to-earnings multiple.",
            "price-earnings-multiple",
            "peer",
            20,
            "x"
          )
        ])
      ])
    );

    expect(assessment).toMatchObject({
      status: "insufficient",
      sourceCount: 3,
      basisCount: 1,
      coveredBases: ["market-multiple"]
    });
    expect(
      assessment.metricAssessments.map((candidate) => [
        candidate.metric,
        candidate.observedRange
      ])
    ).toEqual([
      [
        "ev-revenue-multiple",
        {
          low: 5,
          high: 7
        }
      ],
      [
        "price-earnings-multiple",
        {
          low: 20,
          high: 20
        }
      ]
    ]);
  });

  it("does not resolve definition-sensitive comparisons from publication dates alone", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile([
          fact(
            "target-forward-multiple",
            "Example Cloud Ltd had a 10x forward NTM EV/revenue multiple.",
            "ev-revenue-multiple",
            "target",
            10,
            "x",
            {
              period: undefined
            }
          )
        ]),
        record("publication-only-peer-a", [
          fact(
            "publication-only-peer-a-fact",
            "SaaS software Peer Alpha traded at an 8x forward NTM EV/revenue multiple.",
            "ev-revenue-multiple",
            "peer",
            8,
            "x",
            {
              period: undefined
            }
          )
        ]),
        record("publication-only-peer-b", [
          fact(
            "publication-only-peer-b-fact",
            "SaaS software Peer Beta traded at a 12x forward NTM EV/revenue multiple.",
            "ev-revenue-multiple",
            "peer",
            12,
            "x",
            {
              period: undefined
            }
          )
        ])
      ])
    );

    expect(assessment.metricAssessments).toHaveLength(1);
    expect(assessment.metricAssessments[0]).toMatchObject({
      metric: "ev-revenue-multiple",
      sourceCount: 2,
      position: "position-unresolved"
    });
    expect(
      assessment.metricAssessments[0]?.comparisonQualifier
    ).toBeUndefined();
  });

  it("enforces cutoff, provenance, epistemic, contamination, route, and source-deduplication gates", () => {
    const duplicateHash = "a".repeat(64);
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile(),
        record(
          "eligible-peer",
          [
            fact(
              "eligible-growth",
              "SaaS software Peer Alpha revenue growth was 20 percent.",
              "revenue-growth",
              "peer",
              20,
              "percent"
            )
          ],
          {
            sourceUrl: "https://market.example/peer-a",
            documentHash: {
              algorithm: "sha256",
              value: duplicateHash
            }
          }
        ),
        record(
          "same-document-other-url",
          [
            fact(
              "duplicate-growth",
              "SaaS software Peer Alpha revenue growth was 30 percent.",
              "revenue-growth",
              "market",
              30,
              "percent"
            )
          ],
          {
            sourceUrl: "https://mirror.example/peer-a",
            documentHash: {
              algorithm: "sha256",
              value: duplicateHash
            }
          }
        ),
        record(
          "future-publication",
          [
            fact(
              "future-growth",
              "SaaS software Peer Future revenue growth was 90 percent.",
              "revenue-growth",
              "peer",
              90,
              "percent"
            )
          ],
          {
            publishedDate: "2026-03-25"
          }
        ),
        record(
          "undated-publication",
          [
            fact(
              "undated-growth",
              "SaaS software Peer Undated revenue growth was 80 percent.",
              "revenue-growth",
              "peer",
              80,
              "percent"
            )
          ],
          {
            publishedDate: undefined
          }
        ),
        record("future-fact-period", [
          fact(
            "future-period-growth",
            "SaaS software Peer Period revenue growth was 70 percent.",
            "revenue-growth",
            "peer",
            70,
            "percent",
            {
              period: {
                instantDate: "2026-03-25"
              }
            }
          )
        ]),
        record("assumed-peer", [
          fact(
            "assumed-growth",
            "SaaS software Peer Assumed revenue growth was 60 percent.",
            "revenue-growth",
            "peer",
            60,
            "percent",
            {
              epistemicClass: "assumed"
            }
          )
        ]),
        record("target-contaminated-peer", [
          fact(
            "contaminated-growth",
            "Example Cloud revenue growth was 55 percent.",
            "revenue-growth",
            "market",
            55,
            "percent"
          )
        ]),
        record(
          "route-mismatched-peer",
          [
            fact(
              "fintech-growth",
              "Fintech payments bank Peer Bank revenue growth was 45 percent.",
              "revenue-growth",
              "peer",
              45,
              "percent"
            )
          ],
          {
            shortExcerpt:
              "A fintech payments bank and deposit-taking institution."
          }
        )
      ])
    );

    expect(assessment).toMatchObject({
      status: "insufficient",
      route: "software-saas",
      sourceCount: 1,
      basisCount: 1
    });
    expect(
      assessment.observations.map((observation) =>
        observation.factId
      )
    ).toEqual(["eligible-growth", "duplicate-growth"]);
    expect(
      new Set(
        assessment.observations.map(
          (observation) => observation.sourceKey
        )
      ).size
    ).toBe(1);
  });

  it("rejects peer facts when evidence-record metadata identifies the target", () => {
    const genericPeerFact = (
      id: string,
      value: number
    ): ObservedFact =>
      fact(
        id,
        "A SaaS software company reported revenue growth.",
        "revenue-growth",
        "peer",
        value,
        "percent"
      );
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile(),
        record(
          "eligible-peer-primary",
          [genericPeerFact("eligible-primary-growth", 20)],
          {
            sourceClass: "company-primary",
            sourceUrl: "https://peer-alpha.example/results",
            sourceTitle: "Peer Alpha annual results",
            locator: "Peer Alpha results, p. 4",
            shortExcerpt:
              "Peer Alpha is a comparable SaaS software company."
          }
        ),
        record(
          "target-url",
          [genericPeerFact("target-url-growth", 30)],
          {
            sourceUrl:
              "https://investors.examplecloud.com/annual-results"
          }
        ),
        record(
          "target-title",
          [genericPeerFact("target-title-growth", 40)],
          {
            sourceTitle: "Example Cloud Ltd annual results"
          }
        ),
        record(
          "target-excerpt",
          [genericPeerFact("target-excerpt-growth", 50)],
          {
            shortExcerpt:
              "Example Cloud reported its annual SaaS software results."
          }
        ),
        record(
          "target-locator",
          [genericPeerFact("target-locator-growth", 60)],
          {
            locator: "Example Cloud investor presentation, p. 8"
          }
        )
      ])
    );

    expect(
      assessment.observations.map((observation) =>
        observation.factId
      )
    ).toEqual(["eligible-primary-growth"]);
    expect(assessment).toMatchObject({
      status: "insufficient",
      sourceCount: 1,
      basisCount: 1
    });
  });

  it("rejects every peer fact from a record that also carries target-role evidence", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile(),
        record(
          "mixed-role-document",
          [
            contextFact(
              "generic-target-context",
              "The company sells subscription SaaS software."
            ),
            fact(
              "generic-mislabeled-growth",
              "The company reported revenue growth of 55 percent.",
              "revenue-growth",
              "market",
              55,
              "percent"
            )
          ],
          {
            sourceUrl: "https://documents.example/annual-results",
            sourceTitle: "Annual results",
            locator: "p. 8",
            shortExcerpt:
              "Annual results for a subscription SaaS software company."
          }
        )
      ])
    );

    expect(assessment.observations).toEqual([]);
    expect(assessment).toMatchObject({
      status: "insufficient",
      sourceCount: 0,
      basisCount: 0
    });
  });

  it("deduplicates sources by either canonical URL or document hash", () => {
    const sharedHash = "b".repeat(64);
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile(),
        record(
          "canonical-url-a",
          [
            fact(
              "canonical-growth",
              "SaaS software Peer URL revenue growth was 20 percent.",
              "revenue-growth",
              "peer",
              20,
              "percent"
            )
          ],
          {
            sourceUrl: "https://MARKET.example/shared-peer/"
          }
        ),
        record(
          "canonical-url-b",
          [
            fact(
              "canonical-transaction",
              "SaaS software Peer URL had a USD 200 million transaction value.",
              "transaction-value",
              "market",
              200,
              "USD millions"
            )
          ],
          {
            sourceUrl: "https://market.example/shared-peer"
          }
        ),
        record(
          "hash-source-a",
          [
            fact(
              "hash-multiple",
              "SaaS software peers traded at a 6x EV/revenue multiple.",
              "ev-revenue-multiple",
              "market",
              6,
              "x"
            )
          ],
          {
            sourceUrl: "https://first.example/market-report",
            documentHash: {
              algorithm: "sha256",
              value: sharedHash
            }
          }
        ),
        record(
          "hash-source-b",
          [
            fact(
              "hash-growth",
              "SaaS software Peer Hash revenue growth was 30 percent.",
              "revenue-growth",
              "peer",
              30,
              "percent"
            )
          ],
          {
            sourceUrl: "https://second.example/mirrored-report",
            documentHash: {
              algorithm: "sha256",
              value: sharedHash
            }
          }
        )
      ])
    );
    const byFactId = new Map(
      assessment.observations.map((observation) => [
        observation.factId,
        observation.sourceKey
      ])
    );

    expect(assessment).toMatchObject({
      status: "insufficient",
      sourceCount: 2,
      basisCount: 3
    });
    expect(byFactId.get("canonical-growth")).toBe(
      byFactId.get("canonical-transaction")
    );
    expect(byFactId.get("hash-multiple")).toBe(
      byFactId.get("hash-growth")
    );
    expect(byFactId.get("canonical-growth")).not.toBe(
      byFactId.get("hash-multiple")
    );
  });

  it("normalizes compatible money scales and leaves one-source or incompatible-unit positions unresolved", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile([
          fact(
            "target-revenue",
            "Example Cloud Ltd reported USD 900 million revenue.",
            "revenue",
            "target",
            900,
            "USD millions",
            {
              period: {
                startDate: "2025-01-01",
                endDate: "2025-12-31"
              }
            }
          ),
          fact(
            "target-valuation-eur",
            "Example Cloud Ltd had a EUR 500 million valuation.",
            "company-valuation",
            "target",
            500,
            "EUR millions"
          )
        ]),
        record("revenue-peer-a", [
          fact(
            "revenue-a",
            "SaaS software Peer Alpha reported USD 1 billion revenue.",
            "revenue",
            "peer",
            1,
            "USD billions",
            {
              period: {
                startDate: "2025-01-01",
                endDate: "2025-12-31"
              }
            }
          )
        ]),
        record("revenue-peer-b", [
          fact(
            "revenue-b",
            "SaaS software Peer Beta reported USD 1.1 billion revenue.",
            "revenue",
            "peer",
            1.1,
            "USD billions",
            {
              period: {
                startDate: "2025-01-01",
                endDate: "2025-12-31"
              }
            }
          )
        ]),
        record("valuation-peer-usd", [
          fact(
            "valuation-usd",
            "SaaS software Peer Gamma had a USD 300 million valuation.",
            "company-valuation",
            "peer",
            300,
            "USD millions"
          )
        ])
      ])
    );
    const revenue = assessment.metricAssessments.find(
      (candidate) => candidate.metric === "revenue"
    );
    const valuation = assessment.metricAssessments.find(
      (candidate) => candidate.metric === "company-valuation"
    );

    expect(revenue).toMatchObject({
      normalizedUnit: "USD millions",
      observedRange: {
        low: 1_000,
        high: 1_100
      },
      sourceCount: 2,
      position: "below-observed-range",
      target: {
        normalizedValue: 900
      }
    });
    expect(valuation).toMatchObject({
      normalizedUnit: "USD millions",
      sourceCount: 1,
      position: "position-unresolved"
    });
    expect(valuation?.target).toBeUndefined();
  });

  it("uses the underlying operating route when transaction evidence is present", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile([
          fact(
            "target-secondary",
            "Example Cloud Ltd completed a secondary transaction at a USD 500 million valuation.",
            "company-valuation",
            "target",
            500,
            "USD millions"
          )
        ]),
        record("software-peer-a", [
          fact(
            "software-growth-a",
            "SaaS software Peer Alpha revenue growth was 20 percent.",
            "revenue-growth",
            "peer",
            20,
            "percent"
          )
        ]),
        record("software-peer-b", [
          fact(
            "software-growth-b",
            "SaaS software Peer Beta revenue growth was 30 percent.",
            "revenue-growth",
            "peer",
            30,
            "percent"
          )
        ]),
        record(
          "financial-peer",
          [
            fact(
              "financial-growth",
              "Payments bank Peer Finance revenue growth was 40 percent.",
              "revenue-growth",
              "peer",
              40,
              "percent"
            )
          ],
          {
            shortExcerpt:
              "A regulated payments bank with customer deposits."
          }
        )
      ])
    );

    expect(assessment.route).toBe("software-saas");
    expect(
      assessment.observations.map((observation) =>
        observation.factId
      )
    ).toEqual(["software-growth-a", "software-growth-b"]);
  });

  it("keeps ARR growth separate from public-company year-over-year revenue growth", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile([
          fact(
            "target-arr-growth",
            "Example Cloud Ltd minimum ARR growth was 40 percent, not a full-year YoY rate.",
            "revenue-growth",
            "target",
            40,
            "percent"
          )
        ]),
        record("public-growth-a", [
          fact(
            "public-yoy-a",
            "Public SaaS software Peer Alpha year-over-year revenue growth was 20 percent.",
            "revenue-growth",
            "peer",
            20,
            "percent"
          )
        ]),
        record("public-growth-b", [
          fact(
            "public-yoy-b",
            "Public SaaS software Peer Beta year-over-year revenue growth was 30 percent.",
            "revenue-growth",
            "peer",
            30,
            "percent"
          )
        ])
      ])
    );
    const publicGrowth = assessment.metricAssessments.find(
      (candidate) =>
        candidate.comparisonQualifier === "revenue-yoy-growth"
    );

    expect(publicGrowth).toMatchObject({
      metric: "revenue-growth",
      comparisonQualifier: "revenue-yoy-growth",
      sourceCount: 2,
      position: "position-unresolved"
    });
    expect(publicGrowth?.target).toBeUndefined();
  });

  it("uses phase-compatible biotech program evidence alongside M&A precedents", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        record(
          "target-biotech",
          [
            contextFact(
              "target-biotech-context",
              "Example Cloud Ltd is an oncology biotech company."
            ),
            fact(
              "target-phase-two-pos",
              "Example Cloud Ltd Phase 2 probability of success was 30 percent.",
              "probability-of-success",
              "target",
              30,
              "percent"
            )
          ],
          {
            shortExcerpt:
              "Example Cloud Ltd is an oncology biotech company."
          }
        ),
        record(
          "biotech-program-a",
          [
            fact(
              "peer-phase-two-a",
              "Oncology biotech Peer Alpha Phase 2 probability of success was 20 percent.",
              "probability-of-success",
              "peer",
              20,
              "percent"
            )
          ],
          {
            shortExcerpt: "Oncology biotech Phase 2 program data."
          }
        ),
        record(
          "biotech-program-b",
          [
            fact(
              "peer-phase-two-b",
              "Pharmaceutical Peer Beta Phase 2 probability of success was 40 percent.",
              "probability-of-success",
              "peer",
              40,
              "percent"
            )
          ],
          {
            shortExcerpt:
              "Pharmaceutical oncology Phase 2 program data."
          }
        ),
        record(
          "biotech-acquisition",
          [
            fact(
              "peer-biotech-deal",
              "Biotech company Peer Gamma was acquired for a USD 900 million transaction value.",
              "transaction-value",
              "market",
              900,
              "USD millions"
            )
          ],
          {
            shortExcerpt:
              "Biotech oncology company acquisition precedent."
          }
        )
      ]),
      "biotech-rnpv"
    );
    const probability = assessment.metricAssessments.find(
      (candidate) =>
        candidate.metric === "probability-of-success"
    );

    expect(assessment).toMatchObject({
      status: "sufficient",
      route: "biotech-rnpv",
      sourceCount: 3,
      basisCount: 2,
      coveredBases: [
        "operating-performance",
        "valuation-transaction"
      ]
    });
    expect(probability).toMatchObject({
      comparisonQualifier: "probability-of-success-phase-2",
      sourceCount: 2,
      position: "within-observed-range",
      target: {
        normalizedValue: 30
      }
    });
  });

  it("keeps a review gap when coverage is broad but no target metric is comparable", () => {
    const analysis = runTraceAnalyzer(
      ledger([
        targetProfile(),
        record("broad-growth-a", [
          fact(
            "broad-growth-a-fact",
            "SaaS software Peer Alpha year-over-year revenue growth was 20 percent.",
            "revenue-growth",
            "peer",
            20,
            "percent"
          )
        ]),
        record("broad-growth-b", [
          fact(
            "broad-growth-b-fact",
            "SaaS software Peer Beta year-over-year revenue growth was 30 percent.",
            "revenue-growth",
            "peer",
            30,
            "percent"
          )
        ]),
        record("broad-deal", [
          fact(
            "broad-deal-fact",
            "SaaS software company Peer Gamma was acquired for USD 500 million.",
            "transaction-value",
            "market",
            500,
            "USD millions"
          )
        ])
      ])
    );
    const finding = analysis.review.findings.find(
      (candidate) =>
        candidate.id === "review-peer-market-position"
    );

    expect(analysis.peerMarketPosition.status).toBe("sufficient");
    expect(
      analysis.peerMarketPosition.metricAssessments.every(
        (metric) => metric.position === "position-unresolved"
      )
    ).toBe(true);
    expect(finding).toMatchObject({
      severity: "warning",
      missingInformation: [
        expect.objectContaining({
          id: "missing-peer-market-position"
        })
      ]
    });
  });

  it("does not count stale, unitless, invalid, or same-publisher pages as independent coverage", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile(),
        record(
          "publisher-growth",
          [
            fact(
              "publisher-growth-fact",
              "SaaS software Peer Alpha year-over-year revenue growth was 20 percent.",
              "revenue-growth",
              "peer",
              20,
              "percent"
            )
          ],
          {
            sourceUrl: "https://reports.publisher.example/growth"
          }
        ),
        record(
          "publisher-multiple",
          [
            fact(
              "publisher-multiple-fact",
              "SaaS software peers traded at a 6x EV/revenue multiple.",
              "ev-revenue-multiple",
              "market",
              6,
              "x"
            )
          ],
          {
            sourceUrl: "https://data.publisher.example/multiples"
          }
        ),
        record(
          "publisher-deal",
          [
            fact(
              "publisher-deal-fact",
              "SaaS software company Peer Beta was acquired for USD 500 million.",
              "transaction-value",
              "market",
              500,
              "USD millions"
            )
          ],
          {
            sourceUrl: "https://publisher.example/deals"
          }
        ),
        record(
          "stale-peer",
          [
            fact(
              "stale-peer-fact",
              "SaaS software Peer Old year-over-year revenue growth was 90 percent.",
              "revenue-growth",
              "peer",
              90,
              "percent",
              {
                period: {
                  instantDate: "2015-12-31"
                }
              }
            )
          ],
          {
            publishedDate: "2016-01-15"
          }
        ),
        record("unitless-peer", [
          fact(
            "unitless-peer-fact",
            "SaaS software Peer Unitless had a transaction value.",
            "transaction-value",
            "peer",
            100,
            "",
            {
              unit: undefined
            }
          )
        ]),
        record("invalid-peer", [
          fact(
            "invalid-peer-fact",
            "SaaS software Peer Invalid had a negative transaction value.",
            "transaction-value",
            "peer",
            -100,
            "USD millions"
          )
        ])
      ])
    );

    expect(assessment).toMatchObject({
      status: "insufficient",
      sourceCount: 1,
      basisCount: 3
    });
    expect(
      assessment.observations.map((observation) => observation.factId)
    ).toEqual(
      expect.arrayContaining([
        "publisher-growth-fact",
        "publisher-multiple-fact",
        "publisher-deal-fact"
      ])
    );
    expect(assessment.observations).toHaveLength(3);
  });

  it("keeps all peer bases to the same 366-day currentness boundary", () => {
    const atBoundary = {
      period: {
        instantDate: "2025-03-23"
      }
    };
    const outsideBoundary = {
      period: {
        instantDate: "2025-03-22"
      }
    };
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile(),
        record("boundary-peer", [
          fact(
            "boundary-growth",
            "SaaS software Peer Current year-over-year revenue growth was 20 percent.",
            "revenue-growth",
            "peer",
            20,
            "percent",
            atBoundary
          ),
          fact(
            "boundary-valuation",
            "SaaS software Peer Current had a USD 500 million company valuation.",
            "company-valuation",
            "peer",
            500,
            "USD millions",
            atBoundary
          ),
          fact(
            "boundary-multiple",
            "SaaS software Peer Current traded at a 6x forward EV/revenue multiple.",
            "ev-revenue-multiple",
            "peer",
            6,
            "x",
            atBoundary
          )
        ]),
        record("outside-boundary-peer", [
          fact(
            "outside-growth",
            "SaaS software Peer Stale year-over-year revenue growth was 90 percent.",
            "revenue-growth",
            "peer",
            90,
            "percent",
            outsideBoundary
          ),
          fact(
            "outside-valuation",
            "SaaS software Peer Stale had a USD 900 million company valuation.",
            "company-valuation",
            "peer",
            900,
            "USD millions",
            outsideBoundary
          ),
          fact(
            "outside-multiple",
            "SaaS software Peer Stale traded at a 12x forward EV/revenue multiple.",
            "ev-revenue-multiple",
            "peer",
            12,
            "x",
            outsideBoundary
          )
        ])
      ])
    );
    const observedFactIds = assessment.observations.map(
      (observation) => observation.factId
    );

    expect(observedFactIds).toEqual(
      expect.arrayContaining([
        "boundary-growth",
        "boundary-valuation",
        "boundary-multiple"
      ])
    );
    expect(
      observedFactIds.filter((factId) => factId.startsWith("outside-"))
    ).toEqual([]);
  });

  it("treats SEC filings as issuer evidence rather than one shared repository publisher", () => {
    const assessment = assessPeerMarketPosition(
      ledger([
        targetProfile(),
        record(
          "issuer-one-growth",
          [
            fact(
              "issuer-one-growth-fact",
              "Public SaaS software issuer one year-over-year revenue growth was 20 percent.",
              "revenue-growth",
              "peer",
              20,
              "percent"
            )
          ],
          {
            sourceClass: "regulatory-filing",
            sourceUrl:
              "https://data.sec.gov/api/xbrl/companyfacts/CIK0000000001.json"
          }
        ),
        record(
          "issuer-one-multiple",
          [
            fact(
              "issuer-one-multiple-fact",
              "Public SaaS software issuer one traded at a 5x EV/revenue multiple.",
              "ev-revenue-multiple",
              "market",
              5,
              "x"
            )
          ],
          {
            sourceClass: "regulatory-filing",
            sourceUrl:
              "https://www.sec.gov/Archives/edgar/data/0000000001/report.htm"
          }
        ),
        record(
          "issuer-two-growth",
          [
            fact(
              "issuer-two-growth-fact",
              "Public SaaS software issuer two year-over-year revenue growth was 30 percent.",
              "revenue-growth",
              "peer",
              30,
              "percent"
            )
          ],
          {
            sourceClass: "regulatory-filing",
            sourceUrl:
              "https://data.sec.gov/api/xbrl/companyfacts/CIK0000000002.json"
          }
        )
      ])
    );
    const byFactId = new Map(
      assessment.observations.map((observation) => [
        observation.factId,
        observation.sourceKey
      ])
    );

    expect(assessment.sourceCount).toBe(2);
    expect(byFactId.get("issuer-one-growth-fact")).toBe(
      byFactId.get("issuer-one-multiple-fact")
    );
    expect(byFactId.get("issuer-one-growth-fact")).not.toBe(
      byFactId.get("issuer-two-growth-fact")
    );
  });

  it("uses the analyzer-selected route and catches no-alias target domains without substring false positives", () => {
    const tiedRouteLedger = ledger([
      record(
        "target-tied-route",
        [
          contextFact(
            "target-tied-route-fact",
            "Example Cloud Ltd provides subscription SaaS software and a marketplace for buyers and sellers."
          )
        ],
        {
          shortExcerpt:
            "Example Cloud Ltd provides subscription SaaS software and a marketplace for buyers and sellers."
        }
      ),
      record(
        "target-tied-route-operations",
        [
          contextFact(
            "target-tied-route-operations-fact",
            "Example Cloud Ltd reports revenue from its subscription SaaS software marketplace for buyers and sellers."
          )
        ],
        {
          shortExcerpt:
            "Example Cloud Ltd reports revenue from its subscription SaaS software marketplace for buyers and sellers."
        }
      ),
      record(
        "biotech-mismatch",
        [
          fact(
            "biotech-mismatch-fact",
            "Oncology pharmaceutical Peer Alpha Phase 2 probability of success was 30 percent.",
            "probability-of-success",
            "peer",
            30,
            "percent"
          )
        ],
        {
          shortExcerpt:
            "Oncology pharmaceutical Phase 2 clinical program."
        }
      )
    ]);
    const analysis = runTraceAnalyzer(tiedRouteLedger);

    expect(analysis.route).toMatchObject({
      status: "selected",
      selectedRoute: "software-saas"
    });
    expect(analysis.peerMarketPosition.route).toBe("software-saas");
    expect(analysis.peerMarketPosition.observations).toEqual([]);

    const boxLedger = {
      ...ledger([
        record(
          "box-target-domain",
          [
            fact(
              "box-mislabeled-growth",
              "The software company reported year-over-year revenue growth of 30 percent.",
              "revenue-growth",
              "peer",
              30,
              "percent"
            )
          ],
          {
            sourceUrl: "https://box.com/results",
            sourceTitle: "Box results"
          }
        ),
        record(
          "dropbox-peer",
          [
            fact(
              "dropbox-growth",
              "Dropbox SaaS software reported year-over-year revenue growth of 25 percent.",
              "revenue-growth",
              "peer",
              25,
              "percent"
            )
          ],
          {
            sourceUrl: "https://dropbox.com/results",
            sourceTitle: "Dropbox results"
          }
        )
      ]),
      target: {
        ...target,
        legalName: "Box, Inc.",
        aliases: undefined,
        identifiers: [
          {
            scheme: "ticker" as const,
            value: "BOX"
          }
        ]
      }
    };
    const boxAssessment = assessPeerMarketPosition(
      boxLedger,
      "software-saas"
    );

    expect(
      boxAssessment.observations.map(
        (observation) => observation.factId
      )
    ).toEqual(["dropbox-growth"]);
  });
});
