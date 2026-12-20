import { ZodError } from "zod";
import { describe, expect, it } from "vitest";

import {
  evidenceRecordSchema,
  factMetricSchema,
  factResearchIntentSchema,
  peerMarketPositionSchema,
  reportSchema,
  runMetadataSchema,
  valuationOutputSchema
} from "../src/domain/schemas.js";
import type {
  Abstention,
  EvidenceRecord,
  MissingInformation,
  Report,
  RouteDecision,
  Sufficiency,
  ValuationConclusion,
  ValuationField,
  ValuationOutput
} from "../src/domain/schemas.js";

const validEvidence = {
  id: "ev-annual-report",
  sourceUrl: "https://example.com/annual-report.pdf",
  sourceTitle: "Example Annual Report 2025",
  retrievedDate: "2026-07-26",
  publishedDate: "2026-03-01",
  effectiveDate: "2025-12-31",
  sourceClass: "audited-filing",
  epistemicClass: "extracted",
  locator: "p. 7",
  shortExcerpt: "The report identifies Example Holdings Ltd as the reporting entity.",
  observedFacts: [
    {
      id: "fact-legal-name",
      statement: "Example Holdings Ltd is the reporting entity.",
      epistemicClass: "observed",
      value: "Example Holdings Ltd",
      period: {
        instantDate: "2025-12-31"
      }
    }
  ],
  documentHash: {
    algorithm: "sha256",
    value: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    contentType: "application/pdf",
    byteLength: 123_456
  }
} satisfies EvidenceRecord;

const capitalStructureMissing = {
  id: "missing-capital-structure",
  topic: "Capital structure and share rights",
  description: "The evidence bundle does not disclose share rights, preferences, or dilution.",
  consequence: "TRACE cannot support enterprise, total-equity, or security-level fair value.",
  requiredFor: ["enterprise-value", "total-equity-value", "security-level-fair-value"]
} satisfies MissingInformation;

const peerMarketPositionMissing = {
  id: "missing-peer-market-position",
  topic: "Peer and market-position context",
  description:
    "Three independent cutoff-eligible sources across two comparison bases are required.",
  consequence:
    "TRACE cannot independently place the target in a compatible peer range.",
  requiredFor: ["review", "report"]
} satisfies MissingInformation;

const capitalStructureAbstention = {
  reasonCode: "capital-structure-not-disclosed",
  explanation: "Security-level fair value requires instrument rights and cap-table evidence.",
  missingInformation: [capitalStructureMissing],
  evidenceIds: ["ev-annual-report"]
} satisfies Abstention;

function makeAbstainedValuation(field: ValuationField): ValuationConclusion {
  return {
    status: "abstained",
    field,
    abstention: capitalStructureAbstention
  };
}

const validValuation = {
  headlineValuation: {
    status: "concluded",
    field: "headline-valuation",
    range: {
      low: {
        amount: 70,
        currency: "USD",
        scale: "billions"
      },
      base: {
        amount: 75,
        currency: "USD",
        scale: "billions"
      },
      high: {
        amount: 80,
        currency: "USD",
        scale: "billions"
      }
    },
    basis: {
      method: "recent-secondary-calibration",
      description: "Observed headline transaction value is retained as a calibration input.",
      evidenceIds: ["ev-annual-report"],
      assumptions: ["The headline value is not treated as enterprise value."],
      limitations: ["Share rights and transaction terms are not disclosed."]
    }
  },
  enterpriseValue: makeAbstainedValuation("enterprise-value"),
  totalEquityValue: makeAbstainedValuation("total-equity-value"),
  securityLevelFairValue: makeAbstainedValuation("security-level-fair-value")
} satisfies ValuationOutput;

const validSufficiency = {
  status: "sufficient",
  score: 0.75,
  criteria: [
    {
      criterion: "Entity and audited statement coverage",
      status: "met",
      explanation: "The evidence identifies the legal entity and reporting period.",
      evidenceIds: ["ev-annual-report"]
    }
  ],
  missingInformation: [capitalStructureMissing],
  rationale: "The available evidence is enough for routing but not for all valuation fields."
} satisfies Sufficiency;

const validRoute = {
  status: "selected",
  selectedRoute: "financial-services",
  selectedReasons: [
    {
      summary: "Audited evidence supports a financial-services route.",
      evidenceIds: ["ev-annual-report"]
    }
  ],
  candidates: [
    {
      route: "financial-services",
      status: "selected",
      score: 0.9,
      reasons: [
        {
          summary: "The entity has bank-like audited statement evidence.",
          evidenceIds: ["ev-annual-report"]
        }
      ]
    }
  ],
  rejectedRoutes: [
    {
      route: "software-saas",
      status: "rejected",
      score: 0.2,
      reasons: [
        {
          summary: "The available evidence does not support a generic SaaS route.",
          evidenceIds: ["ev-annual-report"]
        }
      ]
    }
  ]
} satisfies RouteDecision;

const validReport = {
  schemaVersion: "trace.report.v2",
  company: {
    legalName: "Example Holdings Ltd",
    jurisdiction: "GB",
    identifiers: [
      {
        scheme: "company-number",
        value: "12345678",
        jurisdiction: "GB"
      }
    ],
    aliases: ["Example"],
    identityConfidence: "resolved"
  },
  measurementDate: "2026-03-24",
  decisionMode: "valuation-review",
  evidence: [validEvidence],
  sufficiency: validSufficiency,
  route: validRoute,
  valuation: validValuation,
  peerMarketPosition: {
    status: "insufficient",
    route: "financial-services",
    sourceCount: 0,
    basisCount: 0,
    coveredBases: [],
    missingBases: [
      "operating-performance",
      "valuation-transaction",
      "market-multiple"
    ],
    evidenceIds: [],
    observations: [],
    metricAssessments: [],
    rationale:
      "No eligible peer market-position observations are available."
  },
  review: {
    status: "warnings",
    reviewerVersion: "0.1.0",
    findings: [
      {
        id: "finding-abstention",
        severity: "warning",
        category: "abstention",
        message: "Security-level fair value is explicitly abstained.",
        evidenceIds: ["ev-annual-report"],
        missingInformation: [capitalStructureMissing]
      },
      {
        id: "review-peer-market-position",
        severity: "warning",
        category: "evidence",
        message:
          "Peer market-position evidence remains insufficient.",
        evidenceIds: [],
        missingInformation: [peerMarketPositionMissing]
      }
    ]
  },
  sections: {
    facts: ["Example Holdings Ltd is the reporting entity."],
    inferences: ["The route is selected from audited evidence coverage."],
    conflicts: [],
    limitations: ["Security-level fair value is not concluded."],
    counterarguments: ["The headline valuation may not transfer to every security."],
    missingInformation: [
      capitalStructureMissing,
      peerMarketPositionMissing
    ],
    nextDiligenceQuestions: ["What rights attach to the securities being valued?"]
  },
  run: {
    runId: "run-example-20260324",
    runtimeVersion: "0.1.0",
    command: "trace analyze --input fixtures/example.json --out examples/output/example",
    measurementDate: "2026-03-24",
    startedAt: "2026-07-26T00:00:00Z",
    completedAt: "2026-07-26T00:00:01Z",
    durationMs: 1_000,
    inputPath: "fixtures/example.json",
    outputDirectory: "examples/output/example",
    warnings: ["Security-level fair value abstained."]
  }
} satisfies Report;

describe("core domain schemas", () => {
  it("validates a complete report contract", () => {
    expect(reportSchema.parse(validReport)).toEqual(validReport);
  });

  it("requires evidence source URLs", () => {
    const withoutSourceUrl: Record<string, unknown> = { ...validEvidence };

    delete withoutSourceUrl.sourceUrl;

    expect(() => evidenceRecordSchema.parse(withoutSourceUrl)).toThrow(ZodError);
  });

  it("rejects unknown fields", () => {
    expect(() =>
      evidenceRecordSchema.parse({
        ...validEvidence,
        searchSnippet: "Discovery snippets are not evidence."
      })
    ).toThrow(ZodError);
  });

  it("rejects invalid calendar dates", () => {
    expect(() =>
      evidenceRecordSchema.parse({
        ...validEvidence,
        retrievedDate: "2026-02-30"
      })
    ).toThrow(ZodError);

    expect(() =>
      runMetadataSchema.parse({
        ...validReport.run,
        startedAt: "2026-02-30T00:00:00Z"
      })
    ).toThrow(ZodError);
  });

  it("requires local capture time to agree with retrievedDate", () => {
    expect(
      evidenceRecordSchema.parse({
        ...validEvidence,
        localCapture: {
          capturedAt: "2026-07-26T12:00:00Z",
          captureMethod: "codex-browser"
        }
      }).localCapture
    ).toEqual({
      capturedAt: "2026-07-26T12:00:00Z",
      captureMethod: "codex-browser"
    });
    expect(() =>
      evidenceRecordSchema.parse({
        ...validEvidence,
        localCapture: {
          capturedAt: "2026-07-25T23:59:59Z",
          captureMethod: "codex-browser"
        }
      })
    ).toThrow("Local capture date must match");
  });

  it("rejects invalid source classes", () => {
    expect(() =>
      evidenceRecordSchema.parse({
        ...validEvidence,
        sourceClass: "search-snippet"
      })
    ).toThrow(ZodError);
  });

  it("recognizes M&A transaction values as a distinct typed metric", () => {
    expect(factMetricSchema.parse("transaction-value")).toBe(
      "transaction-value"
    );
  });

  it("keeps peer research intent distinct from valuation-target research", () => {
    expect(factResearchIntentSchema.options).toEqual([
      "target-gap",
      "peer-cohort",
      "peer-market-position"
    ]);
  });

  it("enforces peer market-position coverage thresholds", () => {
    expect(() =>
      peerMarketPositionSchema.parse({
        ...validReport.peerMarketPosition,
        status: "sufficient"
      })
    ).toThrow(ZodError);

    expect(() =>
      peerMarketPositionSchema.parse({
        ...validReport.peerMarketPosition,
        status: "sufficient",
        sourceCount: 3,
        basisCount: 2,
        coveredBases: [
          "operating-performance",
          "valuation-transaction"
        ],
        missingBases: ["market-multiple"],
        rationale:
          "Declared coverage must not be accepted without observations."
      })
    ).toThrow(ZodError);

    expect(() =>
      peerMarketPositionSchema.parse({
        status: "insufficient",
        route: "software-saas",
        sourceCount: 2,
        basisCount: 1,
        coveredBases: ["operating-performance"],
        missingBases: [
          "valuation-transaction",
          "market-multiple"
        ],
        evidenceIds: ["peer-a", "peer-b"],
        observations: [
          {
            basis: "operating-performance",
            metric: "employee-count",
            subjectRole: "peer",
            value: 10,
            unit: "employees",
            normalizedValue: 10,
            normalizedUnit: "employees",
            evidenceId: "peer-a",
            factId: "peer-a-employees",
            sourceKey: "publisher:a.example",
            publishedDate: "2026-03-01",
            referenceDate: "2026-03-01"
          },
          {
            basis: "operating-performance",
            metric: "employee-count",
            subjectRole: "peer",
            value: 20,
            unit: "employees",
            normalizedValue: 20,
            normalizedUnit: "employees",
            evidenceId: "peer-b",
            factId: "peer-b-employees",
            sourceKey: "publisher:b.example",
            publishedDate: "2026-03-01",
            referenceDate: "2026-03-01"
          }
        ],
        metricAssessments: [
          {
            basis: "operating-performance",
            metric: "employee-count",
            normalizedUnit: "employees",
            observedRange: {
              low: 10,
              high: 20
            },
            observationCount: 2,
            sourceCount: 2,
            evidenceIds: ["peer-a", "peer-b"],
            factIds: [
              "peer-a-employees",
              "peer-b-employees"
            ],
            target: {
              metric: "employee-count",
              value: 5,
              unit: "employees",
              normalizedValue: 5,
              normalizedUnit: "employees",
              evidenceIds: ["target"],
              factIds: ["target-employees"],
              referenceDate: "2026-03-01"
            },
            position: "above-observed-range"
          }
        ],
        rationale:
          "The declared position contradicts the target and peer range."
      })
    ).toThrow(ZodError);
  });

  it("keeps valuation output fields separated", () => {
    const missingEnterpriseValue: Record<string, unknown> = { ...validValuation };

    delete missingEnterpriseValue.enterpriseValue;

    expect(() => valuationOutputSchema.parse(missingEnterpriseValue)).toThrow(ZodError);
    expect(() =>
      valuationOutputSchema.parse({
        ...validValuation,
        valuation: validValuation.headlineValuation
      })
    ).toThrow(ZodError);
    expect(() =>
      valuationOutputSchema.parse({
        ...validValuation,
        enterpriseValue: {
          ...validValuation.enterpriseValue,
          field: "headline-valuation"
        }
      })
    ).toThrow(ZodError);
  });

  it("requires missing-information detail for abstentions", () => {
    expect(() =>
      valuationOutputSchema.parse({
        ...validValuation,
        securityLevelFairValue: {
          ...validValuation.securityLevelFairValue,
          abstention: {
            ...capitalStructureAbstention,
            missingInformation: []
          }
        }
      })
    ).toThrow(ZodError);
  });
});
