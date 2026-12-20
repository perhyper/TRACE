import { performance } from "node:perf_hooks";

import { describe, expect, it } from "vitest";

import type { MissingInformation } from "../src/domain/schemas.js";
import {
  evidenceBundleSchema
} from "../src/providers/evidence-bundle.js";
import type {
  EvidenceBundle,
  EvidenceBundleSourceRecord
} from "../src/providers/evidence-bundle.js";
import {
  researchQueryFingerprint,
  researchTaskFingerprint,
  runBoundedResearchLoop
} from "../src/research/loop.js";
import type {
  ResearchConnector,
  ResearchConnectorContext,
  ResearchConnectorResult,
  ResearchTask
} from "../src/research/contracts.js";
import {
  autonomousWebConfigSchema,
  braveWebSearchConnectorId,
  braveWebSearchQuerySchema,
  createAutonomousWebPlanner
} from "../src/research/web-planner.js";

const target = {
  legalName: "Example Software Ltd",
  jurisdiction: "GB",
  identifiers: [
    {
      scheme: "company-number",
      value: "12345678",
      jurisdiction: "GB"
    }
  ],
  identityConfidence: "resolved"
} satisfies EvidenceBundle["target"];

const missingRevenue = {
  id: "missing-recurring-revenue",
  topic: "Annual recurring revenue",
  description: "No eligible source discloses annual recurring revenue.",
  consequence: "TRACE cannot calibrate a software revenue multiple.",
  requiredFor: ["headline-valuation"]
} satisfies MissingInformation;

const missingPeerMarketPosition = {
  id: "missing-peer-market-position",
  topic: "Peer and market-position context",
  description: "Peer comparison evidence is missing.",
  consequence: "Market position remains unresolved.",
  requiredFor: ["review", "report"]
} satisfies MissingInformation;

const missingPeerCohort = {
  id: "missing-peer-cohort-prior",
  topic: "Custom peer valuation cohort",
  description: "Agent-selected peer valuation evidence is missing.",
  consequence: "The valuation prior remains unsupported.",
  requiredFor: ["headline-valuation", "review"]
} satisfies MissingInformation;

function initialBundle(): EvidenceBundle {
  return evidenceBundleSchema.parse({
    schemaVersion: "trace.evidence-bundle.v1",
    target,
    measurementDate: "2026-03-24",
    decisionMode: "full-analysis",
    sourceRecords: [
      {
        id: "initial-identity",
        sourceUrl: "https://registry.example/company/12345678",
        sourceTitle: "Example Software registry entry",
        retrievedDate: "2026-07-28",
        publishedDate: "2025-12-31",
        sourceClass: "legal-record",
        epistemicClass: "extracted",
        shortExcerpt: "Example Software Ltd is an active company.",
        observedFacts: [
          {
            id: "initial-legal-name",
            statement: "Example Software Ltd is an active company.",
            epistemicClass: "extracted",
            value: "Example Software Ltd",
            period: {
              instantDate: "2025-12-31"
            }
          }
        ]
      }
    ]
  });
}

function task(
  overrides: Partial<ResearchTask> = {}
): ResearchTask {
  return {
    id: "find-recurring-revenue",
    missingInformationId: missingRevenue.id,
    connectorId: "mock-document",
    sourceType: "document",
    query: {
      kind: "mock-document",
      document: "annual-report"
    },
    budgetCost: 1,
    priority: 80,
    ...overrides
  };
}

function acquiredRecord(
  context: ResearchConnectorContext,
  overrides: Partial<EvidenceBundleSourceRecord> = {}
): EvidenceBundleSourceRecord {
  return {
    id: "acquired-annual-report",
    sourceUrl: "https://company.example/annual-report-2025.pdf",
    sourceTitle: "Example Software 2025 annual report",
    retrievedDate: context.now.slice(0, 10),
    publishedDate: "2026-03-01",
    effectiveDate: "2025-12-31",
    sourceClass: "audited-filing",
    epistemicClass: "extracted",
    locator: "p. 18",
    shortExcerpt: "Annual recurring revenue was GBP 120 million.",
    observedFacts: [
      {
        id: "fact-arr-2025",
        statement: "Annual recurring revenue was GBP 120 million.",
        epistemicClass: "extracted",
        value: 120,
        unit: "GBP millions",
        period: {
          endDate: "2025-12-31"
        }
      }
    ],
    ...overrides
  };
}

function acquiredResult(
  context: ResearchConnectorContext,
  record: EvidenceBundleSourceRecord = acquiredRecord(context)
): ResearchConnectorResult {
  return {
    status: "acquired",
    source: {
      connectorId: "mock-document",
      sourceType: "document",
      sourceUrl: record.sourceUrl,
      sourceTitle: record.sourceTitle,
      retrievedAt: context.now,
      ...(record.publishedDate !== undefined
        ? { publishedDate: record.publishedDate }
        : {}),
      ...(record.effectiveDate !== undefined
        ? { effectiveDate: record.effectiveDate }
        : {})
    },
    sourceRecords: [record]
  };
}

function connector(
  execute: (
    task: ResearchTask,
    context: ResearchConnectorContext
  ) => Promise<ResearchConnectorResult>
): ResearchConnector {
  return {
    id: "mock-document",
    sourceType: "document",
    execute
  };
}

function monotonicSequence(values: readonly number[]): () => number {
  let index = 0;

  return () => {
    const value = values[Math.min(index, values.length - 1)];
    index += 1;

    if (value === undefined) {
      throw new Error("A monotonic clock sequence requires a value.");
    }

    return value;
  };
}

describe("bounded research loop", () => {
  it("expands an evidence bundle and completes when a mock connector resolves missing information", async () => {
    const mockConnector = connector((_task, context) =>
      Promise.resolve(acquiredResult(context))
    );
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [task()]
      },
      assessor: {
        assess: ({ ledger, previousMissingInformation }) =>
          ledger.evidence.some((record) =>
            record.observedFacts.some((fact) =>
              fact.statement.includes("Annual recurring revenue")
            )
          )
            ? []
            : previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxDocuments: 1
      },
      now: () => "2026-07-28T10:00:00Z",
      monotonicNow: () => 50
    });

    expect(result.stopReason).toBe("complete");
    expect(result.resolvedMissingInformationIds).toEqual([
      missingRevenue.id
    ]);
    expect(result.tasksExecuted).toBe(1);
    expect(result.documentsAcquired).toBe(1);
    expect(result.budgetUnitsConsumed).toBe(1);
    expect(result.durationMs).toBe(0);
    expect(result.bundle.sourceRecords).toHaveLength(2);
    expect(result.ledger.evidence).toHaveLength(2);
    expect(
      result.ledger.evidence.flatMap((record) => record.observedFacts)
        .find((fact) => fact.statement.includes("Annual recurring revenue"))
    ).toMatchObject({
      researchIntent: "target-gap"
    });
    expect(result.rounds[0]?.newEligibleEvidenceIds).toHaveLength(1);
    expect(result.rounds[0]?.decision).toBe("complete");
  });

  it("stamps custom connector facts with the task's peer research intent", async () => {
    const mockConnector = connector((_task, context) =>
      Promise.resolve(
        acquiredResult(
          context,
          acquiredRecord(context, {
            id: "peer-market-multiple",
            sourceUrl: "https://market.example/peer-multiple",
            sourceTitle: "Peer comparison multiple",
            sourceClass: "market-data",
            shortExcerpt:
              "Public software peers traded at a 20x EV/revenue multiple.",
            observedFacts: [
              {
                id: "peer-multiple-fact",
                statement:
                  "Public software peers traded at a 20x EV/revenue multiple.",
                epistemicClass: "extracted",
                metric: "ev-revenue-multiple",
                subjectRole: "market",
                value: 20,
                unit: "x",
                period: {
                  instantDate: "2026-03-20"
                }
              }
            ]
          })
        )
      )
    );
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingPeerMarketPosition],
      planner: {
        plan: () => [
          task({
            id: "find-peer-market-position",
            missingInformationId: missingPeerMarketPosition.id
          })
        ]
      },
      assessor: {
        assess: () => []
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxRounds: 1
      },
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(
      result.ledger.evidence.flatMap((record) => record.observedFacts)
        .find((fact) => fact.metric === "ev-revenue-multiple")
    ).toMatchObject({
      subjectRole: "market",
      researchIntent: "peer-market-position",
      value: 20
    });
  });

  it("attributes cohort valuations to exactly one declared peer and merges the same source across intents", async () => {
    const scopedBundle = evidenceBundleSchema.parse({
      ...initialBundle(),
      cohortScope: {
        rationale: "Use named subscription-software comparables.",
        selectionDimensions: {
          businessModel: ["subscription software"],
          geography: ["Europe"],
          scale: ["growth stage"],
          maturity: ["recurring revenue"]
        },
        namedPeers: [
          { name: "Peer Alpha", rationale: "Business-model match." },
          { name: "Peer Beta", rationale: "Scale match." },
          { name: "Peer Gamma", rationale: "Maturity match." }
        ],
        excludedPeers: [
          {
            name: "Peer Delta",
            rationale: "Explicitly outside the selected cohort."
          }
        ]
      }
    });
    const sharedRecord = (context: ResearchConnectorContext) =>
      acquiredRecord(context, {
        id: "shared-peer-valuation",
        sourceUrl: "https://market.example/shared-peer-valuation",
        sourceTitle: "Peer financing summary",
        sourceClass: "market-data",
        shortExcerpt:
          "Peer Alpha was valued at USD 500 million. Peer Alpha and Peer Beta were valued at USD 600 million.",
        observedFacts: [
          {
            id: "peer-alpha-valuation",
            statement:
              "Peer Alpha was valued at USD 500 million.",
            epistemicClass: "extracted",
            metric: "company-valuation",
            subjectRole: "market",
            value: 500,
            unit: "USD millions",
            period: { instantDate: "2026-03-20" }
          },
          {
            id: "ambiguous-peer-valuation",
            statement:
              "Peer Alpha and Peer Beta were valued at USD 600 million.",
            epistemicClass: "extracted",
            metric: "company-valuation",
            subjectRole: "market",
            value: 600,
            unit: "USD millions",
            period: { instantDate: "2026-03-20" }
          },
          {
            id: "excluded-peer-contaminated-valuation",
            statement:
              "Peer Alpha and excluded Peer Delta were compared at a USD 700 million valuation.",
            epistemicClass: "extracted",
            metric: "company-valuation",
            subjectRole: "market",
            value: 700,
            unit: "USD millions",
            period: { instantDate: "2026-03-20" }
          }
        ]
      });
    const mockConnector = connector((_task, context) =>
      Promise.resolve(acquiredResult(context, sharedRecord(context)))
    );
    const cohortTask = task({
      id: "shared-source-cohort",
      missingInformationId: missingPeerCohort.id,
      query: {
        kind: "mock-document",
        cohortPeerNames: ["Peer Alpha", "Peer Beta", "Peer Gamma"]
      },
      priority: 90
    });
    const marketTask = task({
      id: "shared-source-market",
      missingInformationId: missingPeerMarketPosition.id,
      query: {
        kind: "mock-document"
      },
      priority: 80
    });
    const result = await runBoundedResearchLoop({
      bundle: scopedBundle,
      missingInformation: [
        missingPeerCohort,
        missingPeerMarketPosition
      ],
      planner: {
        plan: () => [cohortTask, marketTask]
      },
      assessor: {
        assess: () => []
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxRounds: 1,
        maxTasks: 2,
        maxTasksPerRound: 2,
        maxBudgetUnits: 2
      },
      now: () => "2026-07-28T10:00:00Z"
    });
    const sharedBundleRecord = result.bundle.sourceRecords.find(
      (record) => record.id === "shared-peer-valuation"
    );
    const cohortFacts = sharedBundleRecord?.observedFacts.filter(
      (fact) => fact.researchIntent === "peer-cohort"
    );

    expect(result.tasksExecuted).toBe(2);
    expect(
      result.bundle.sourceRecords.filter(
        (record) => record.id === "shared-peer-valuation"
      )
    ).toHaveLength(1);
    expect(
      sharedBundleRecord?.observedFacts.some(
        (fact) => fact.researchIntent === "peer-market-position"
      )
    ).toBe(true);
    expect(
      cohortFacts?.find((fact) => fact.value === 500)
    ).toMatchObject({
      cohortPeerName: "Peer Alpha"
    });
    expect(
      cohortFacts?.find((fact) => fact.value === 600)
        ?.cohortPeerName
    ).toBeUndefined();
    expect(
      cohortFacts?.find((fact) => fact.value === 700)
        ?.cohortPeerName
    ).toBeUndefined();
  });

  it("does not attribute a rival's valuation to the singular cohort peer", async () => {
    const scopedBundle = evidenceBundleSchema.parse({
      ...initialBundle(),
      cohortScope: {
        rationale: "Use named digital-finance comparables.",
        selectionDimensions: {
          businessModel: ["digital banking"],
          geography: ["Europe and United States"],
          scale: ["growth stage"],
          maturity: ["scaled consumer fintech"]
        },
        namedPeers: [
          { name: "Monzo", rationale: "Digital-bank comparator." },
          { name: "Starling", rationale: "UK banking comparator." },
          { name: "Revolut", rationale: "Scaled fintech comparator." }
        ],
        excludedPeers: []
      }
    });
    const statements = [
      {
        id: "direct-subject",
        statement: "Monzo was valued at USD 5 billion.",
        value: 5,
        attributed: true
      },
      {
        id: "valuation-owner",
        statement: "Monzo had a company valuation of USD 6 billion.",
        value: 6,
        attributed: true
      },
      {
        id: "possessive-owner",
        statement: "Monzo's valuation was USD 7 billion.",
        value: 7,
        attributed: true
      },
      {
        id: "financing-subject",
        statement:
          "Monzo raised USD 500 million at a USD 8 billion post-money valuation.",
        value: 8,
        attributed: true
      },
      {
        id: "described-company-owner",
        statement:
          "Monzo is a growth-stage fintech company with a company valuation of USD 9 billion.",
        value: 9,
        attributed: true
      },
      {
        id: "rival-modifier",
        statement: "Monzo rival Chime was valued at USD 25 billion.",
        value: 25,
        attributed: false
      },
      {
        id: "rival-appositive",
        statement:
          "Chime, a rival to Monzo, was valued at USD 26 billion.",
        value: 26,
        attributed: false
      },
      {
        id: "reported-other-company",
        statement: "Monzo said Chime was valued at USD 27 billion.",
        value: 27,
        attributed: false
      },
      {
        id: "prepositional-owner",
        statement:
          "Chime, a rival to Monzo, had a company valuation of USD 28 billion.",
        value: 28,
        attributed: false
      },
      {
        id: "raised-concerns",
        statement:
          "Monzo raised concerns at Chime's USD 29 billion valuation.",
        value: 29,
        attributed: false
      }
    ] as const;
    const mockConnector = connector((_task, context) =>
      Promise.resolve(
        acquiredResult(
          context,
          acquiredRecord(context, {
            id: "singular-peer-valuations",
            sourceUrl:
              "https://market.example/singular-peer-valuations",
            sourceTitle: "Digital-finance valuation summary",
            sourceClass: "market-data",
            shortExcerpt:
              "The source discusses valuations for Monzo and other digital-finance companies.",
            observedFacts: statements.map((candidate) => ({
              id: candidate.id,
              statement: candidate.statement,
              epistemicClass: "extracted" as const,
              metric: "company-valuation" as const,
              subjectRole: "market" as const,
              value: candidate.value,
              unit: "USD billions",
              period: { instantDate: "2026-03-20" }
            }))
          })
        )
      )
    );
    const result = await runBoundedResearchLoop({
      bundle: scopedBundle,
      missingInformation: [missingPeerCohort],
      planner: {
        plan: () => [
          task({
            id: "find-monzo-valuation",
            missingInformationId: missingPeerCohort.id,
            query: {
              kind: "mock-document",
              cohortPeerName: "Monzo",
              cohortPeerNames: [
                "Monzo",
                "Chime",
                "Starling"
              ]
            }
          })
        ]
      },
      assessor: {
        assess: () => []
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxRounds: 1,
        maxTasks: 1,
        maxTasksPerRound: 1,
        maxBudgetUnits: 1
      },
      now: () => "2026-07-28T10:00:00Z"
    });
    const facts = result.bundle.sourceRecords
      .find((record) => record.id === "singular-peer-valuations")
      ?.observedFacts;

    for (const candidate of statements) {
      const fact = facts?.find((item) => item.id === candidate.id);

      expect(fact).toBeDefined();

      if (candidate.attributed) {
        expect(fact).toMatchObject({
          cohortPeerName: "Monzo"
        });
      } else {
        expect(fact?.cohortPeerName).toBeUndefined();
      }
    }
  });

  it("reserves a final-round slot for an unattempted mandatory peer task in a mixed plan", async () => {
    const primaryTargetTask = task({
      id: "explicit-target-primary",
      query: {
        kind: "mock-document",
        document: "explicit-target-primary"
      },
      priority: 100
    });
    const secondaryTargetTask = task({
      id: "explicit-target-secondary",
      query: {
        kind: "mock-document",
        document: "explicit-target-secondary"
      },
      priority: 90
    });
    const mandatoryPeerTask = task({
      id: "autonomous-peer-market-position",
      missingInformationId: missingPeerMarketPosition.id,
      query: {
        kind: "mock-document",
        document: "autonomous-peer-market-position"
      },
      priority: 10
    });
    const mockConnector = connector((_researchTask, context) =>
      Promise.resolve({
        status: "failed",
        failure: {
          stage: "access",
          code: "no-result",
          note: "No eligible document was acquired.",
          retryable: false,
          attemptedAt: context.now
        }
      })
    );
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [
        missingRevenue,
        missingPeerMarketPosition
      ],
      planner: {
        plan: () => [
          secondaryTargetTask,
          mandatoryPeerTask,
          primaryTargetTask
        ]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxRounds: 1,
        maxTasks: 2,
        maxTasksPerRound: 2,
        maxBudgetUnits: 2
      },
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.rounds[0]?.plannedTaskIds).toEqual([
      primaryTargetTask.id,
      secondaryTargetTask.id,
      mandatoryPeerTask.id
    ]);
    expect(
      result.rounds[0]?.executions.map(
        (execution) => execution.task.id
      )
    ).toEqual([
      primaryTargetTask.id,
      mandatoryPeerTask.id
    ]);
    expect(result.tasksExecuted).toBe(2);
    expect(result.budgetUnitsConsumed).toBe(2);
  });

  it("executes first attempts for both comparison gaps under default bounds", async () => {
    const targetGaps = [
      "revenue",
      "growth",
      "retention",
      "margin",
      "cash"
    ].map(
      (dimension) =>
        ({
          ...missingRevenue,
          id: `missing-target-${dimension}`,
          topic: `Target ${dimension}`
        }) satisfies MissingInformation
    );
    const webConnector: ResearchConnector = {
      id: braveWebSearchConnectorId,
      sourceType: "web",
      execute: (_task, context) =>
        Promise.resolve({
          status: "failed",
          failure: {
            stage: "extraction",
            code: "no-results",
            note: "The query returned no eligible documents.",
            retryable: false,
            attemptedAt: context.now
          }
        })
    };
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [
        ...targetGaps,
        missingPeerCohort,
        missingPeerMarketPosition
      ],
      planner: createAutonomousWebPlanner(
        autonomousWebConfigSchema.parse({
          provider: "brave"
        }),
        {
          rationale:
            "Compare similarly scaled subscription software companies.",
          selectionDimensions: {
            businessModel: ["subscription software"],
            geography: ["UK and Europe"],
            scale: ["growth stage"],
            maturity: ["recurring revenue"]
          },
          namedPeers: [
            {
              name: "Peer Alpha",
              rationale: "Subscription software comparator."
            },
            {
              name: "Peer Beta",
              rationale: "European growth comparator."
            },
            {
              name: "Peer Gamma",
              rationale: "Recurring-revenue comparator."
            }
          ],
          excludedPeers: []
        }
      ),
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[webConnector.id, webConnector]]),
      now: () => "2026-07-28T10:00:00Z"
    });
    const firstRoundGapIds = result.rounds[0]?.executions.map(
      (execution) => execution.task.missingInformationId
    );

    expect(firstRoundGapIds).toContain(missingPeerCohort.id);
    expect(firstRoundGapIds).toContain(
      missingPeerMarketPosition.id
    );
  });

  it("preserves post-cutoff acquisition provenance but stops when it adds no eligible evidence", async () => {
    const mockConnector = connector((_task, context) =>
      Promise.resolve(acquiredResult(
        context,
        acquiredRecord(context, {
          id: "future-annual-report",
          publishedDate: "2026-03-25"
        })
      ))
    );
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [task()]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.stopReason).toBe("no-new-evidence");
    expect(
      result.bundle.sourceRecords.some(
        (record) => record.id === "future-annual-report"
      )
    ).toBe(true);
    expect(result.ledger.excludedRecords).toEqual([
      expect.objectContaining({
        recordId: "future-annual-report",
        publishedDate: "2026-03-25",
        measurementDate: "2026-03-24"
      })
    ]);
    expect(result.rounds[0]?.newEligibleEvidenceIds).toEqual([]);
    expect(result.remainingMissingInformation).toEqual([missingRevenue]);
  });

  it("treats a newly extracted fact from an existing source as research progress", async () => {
    const mockConnector = connector((_task, context) =>
      Promise.resolve(
        acquiredResult(
          context,
          acquiredRecord(context, {
            id: "registry-with-additional-fact",
            sourceUrl: "https://registry.example/company/12345678",
            sourceTitle: "Example Software registry entry",
            publishedDate: "2025-12-31",
            sourceClass: "legal-record",
            observedFacts: [
              {
                id: "new-registry-fact",
                statement: "The registry filing includes a newly extracted accounting reference.",
                epistemicClass: "extracted",
                value: "accounting-reference"
              }
            ]
          })
        )
      )
    );
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [task()]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxRounds: 1
      },
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.stopReason).toBe("max-rounds");
    expect(result.ledger.evidence).toHaveLength(1);
    expect(result.ledger.evidence[0]?.observedFacts).toHaveLength(2);
    expect(result.rounds[0]?.newEligibleEvidenceIds).toHaveLength(1);
  });

  it("records connector failures as bundle failed notes and stops without progress", async () => {
    const mockConnector = connector((_task, context) => Promise.resolve({
      status: "failed",
      failure: {
        stage: "access",
        code: "http-503",
        note: "The source was temporarily unavailable.",
        retryable: true,
        attemptedAt: context.now,
        sourceUrl: "https://company.example/annual-report-2025.pdf",
        sourceTitle: "Example Software 2025 annual report"
      }
    }));
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [task()]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.stopReason).toBe("no-new-evidence");
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0]?.decision).toBe("retry");
    expect(result.rounds[1]?.decision).toBe("no-new-evidence");
    expect(result.rounds[1]?.plannedTaskIds).toEqual([]);
    expect(result.tasksExecuted).toBe(1);
    expect(result.bundle.failedNotes).toEqual([
      expect.objectContaining({
        stage: "access",
        attemptedAt: "2026-07-28T10:00:00Z",
        note: "[http-503] The source was temporarily unavailable."
      })
    ]);
  });

  it("does not replay a retryable task before expanding to a preconfigured alternative source", async () => {
    const primaryTask = task({
      id: "find-revenue-primary",
      query: {
        kind: "mock-document",
        document: "temporarily-unavailable-primary"
      },
      priority: 90
    });
    const alternativeTask = task({
      id: "find-revenue-alternative",
      query: {
        kind: "mock-document",
        document: "available-alternative-source"
      },
      priority: 80
    });
    let primaryAttempts = 0;
    const mockConnector = connector((researchTask, context) => {
      if (researchTask.id === primaryTask.id) {
        primaryAttempts += 1;

        return Promise.resolve({
          status: "failed",
          failure: {
            stage: "access",
            code: "http-503",
            note: "The primary source was temporarily unavailable.",
            retryable: true,
            attemptedAt: context.now,
            sourceUrl: "https://company.example/primary.pdf",
            sourceTitle: "Primary source"
          }
        });
      }

      return Promise.resolve(acquiredResult(context));
    });
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [primaryTask, alternativeTask]
      },
      assessor: {
        assess: ({ ledger, previousMissingInformation }) =>
          ledger.evidence.some((record) =>
            record.observedFacts.some((fact) =>
              fact.statement.includes("Annual recurring revenue")
            )
          )
            ? []
            : previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxRounds: 4,
        maxTasksPerRound: 1,
        maxRecoveriesPerMissingInformation: 0
      },
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.stopReason).toBe("complete");
    expect(primaryAttempts).toBe(1);
    expect(result.rounds.map((round) =>
      round.executions[0]?.task.id
    )).toEqual([
      "find-revenue-primary",
      "find-revenue-alternative"
    ]);
  });

  it("allows at most two materially distinct recoveries and preserves their audit lineage", async () => {
    const initialTask = task({
      id: "find-revenue-initial",
      query: {
        kind: "mock-document",
        document: "primary-annual-report"
      }
    });
    const firstRecovery = task({
      id: "find-revenue-query-rewrite",
      query: {
        kind: "mock-document",
        document: "rewritten-annual-report-query"
      },
      recovery: {
        recoveryStrategy: "query-rewrite",
        parentTaskId: initialTask.id,
        attempt: 2
      }
    });
    const secondRecovery = task({
      id: "find-revenue-source-expansion",
      query: {
        kind: "mock-document",
        document: "expanded-secondary-source"
      },
      recovery: {
        recoveryStrategy: "source-expansion",
        parentTaskId: firstRecovery.id,
        attempt: 3
      }
    });
    const overLimitRecovery = task({
      id: "find-revenue-over-limit",
      query: {
        kind: "mock-document",
        document: "fourth-distinct-query"
      },
      recovery: {
        recoveryStrategy: "source-expansion",
        parentTaskId: secondRecovery.id,
        attempt: 3
      }
    });
    const mockConnector = connector((_researchTask, context) =>
      Promise.resolve({
        status: "failed",
        failure: {
          stage: "access",
          code: "http-503",
          note: "The selected source was temporarily unavailable.",
          retryable: true,
          attemptedAt: context.now
        }
      })
    );
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: ({ attemptHistory }) => {
          const attempts = attemptHistory?.length ?? 0;

          if (attempts === 0) {
            return [initialTask];
          }

          if (attempts === 1) {
            return [firstRecovery];
          }

          if (attempts === 2) {
            return [secondRecovery];
          }

          return [overLimitRecovery];
        }
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxRounds: 4,
        maxRecoveriesPerMissingInformation: 2
      },
      now: () => "2026-07-28T10:00:00Z"
    });
    const executions = result.rounds.flatMap((round) => round.executions);

    expect(result.stopReason).toBe("no-new-evidence");
    expect(result.tasksExecuted).toBe(3);
    expect(executions.map((execution) => execution.task.id)).toEqual([
      initialTask.id,
      firstRecovery.id,
      secondRecovery.id
    ]);
    expect(executions.map((execution) => execution.task.recovery)).toEqual([
      undefined,
      firstRecovery.recovery,
      secondRecovery.recovery
    ]);
    expect(new Set(
      executions.map((execution) => execution.taskFingerprint)
    ).size).toBe(3);
    expect(new Set(
      executions.map((execution) => execution.queryFingerprint)
    ).size).toBe(3);
    expect(result.rounds[3]?.plannedTaskIds).toEqual([]);
  });

  it("makes an autonomous initial, rewrite, and source expansion reachable under the default budget", async () => {
    const gaps = ["retention", "pricing", "growth", "customers"].map(
      (dimension) =>
        ({
          id: `missing-software-saas-${dimension}`,
          topic: `SaaS ${dimension}`,
          description: `A ${dimension} fact is required.`,
          consequence: "Enterprise value cannot be calculated.",
          requiredFor: ["enterprise-value"]
        }) satisfies MissingInformation
    );
    const webConnector: ResearchConnector = {
      id: braveWebSearchConnectorId,
      sourceType: "web",
      execute: (_task, context) =>
        Promise.resolve({
          status: "failed",
          failure: {
            stage: "extraction",
            code: "no-results",
            note: "The query returned no eligible documents.",
            retryable: false,
            attemptedAt: context.now
          }
        })
    };
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: gaps,
      planner: createAutonomousWebPlanner(
        autonomousWebConfigSchema.parse({
          provider: "brave"
        })
      ),
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[webConnector.id, webConnector]]),
      policy: {
        maxRounds: 3,
        maxTasks: 3,
        maxTasksPerRound: 4,
        maxBudgetUnits: 12,
        maxRecoveriesPerMissingInformation: 2
      },
      now: () => "2026-07-28T10:00:00Z"
    });
    const executions = result.rounds.flatMap((round) => round.executions);
    const queries = executions.map((execution) =>
      braveWebSearchQuerySchema.parse(execution.task.query)
    );

    expect(result.tasksExecuted).toBe(3);
    expect(result.budgetUnitsConsumed).toBe(12);
    expect(queries.map((query) => query.stage)).toEqual([
      "initial",
      "recovery-1",
      "recovery-2"
    ]);
    expect(
      new Set(
        executions.map(
          (execution) => execution.task.missingInformationId
        )
      ).size
    ).toBe(1);
    expect(executions[1]?.task.recovery?.parentTaskId).toBe(
      executions[0]?.task.id
    );
    expect(executions[2]?.task.recovery?.parentTaskId).toBe(
      executions[1]?.task.id
    );
  });

  it("blocks an identical query even when recovery changes connector and task fingerprint", async () => {
    const initialTask = task({
      id: "find-revenue-primary-query"
    });
    const replayTask = task({
      id: "find-revenue-same-query-other-connector",
      connectorId: "mock-document-alternative",
      recovery: {
        recoveryStrategy: "evidence-type-expansion",
        parentTaskId: initialTask.id,
        attempt: 2
      }
    });
    let connectorCalls = 0;
    const failingExecution = (
      _researchTask: ResearchTask,
      context: ResearchConnectorContext
    ): Promise<ResearchConnectorResult> => {
      connectorCalls += 1;

      return Promise.resolve({
        status: "failed",
        failure: {
          stage: "access",
          code: "http-503",
          note: "The source was temporarily unavailable.",
          retryable: true,
          attemptedAt: context.now
        }
      });
    };
    const primaryConnector = connector(failingExecution);
    const alternativeConnector: ResearchConnector = {
      ...connector(failingExecution),
      id: "mock-document-alternative"
    };
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: ({ round }) => round === 1
          ? [initialTask]
          : [replayTask]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([
        [primaryConnector.id, primaryConnector],
        [alternativeConnector.id, alternativeConnector]
      ]),
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(researchTaskFingerprint(replayTask)).not.toBe(
      researchTaskFingerprint(initialTask)
    );
    expect(researchQueryFingerprint(replayTask)).toBe(
      researchQueryFingerprint(initialTask)
    );
    expect(result.stopReason).toBe("no-new-evidence");
    expect(result.tasksExecuted).toBe(1);
    expect(connectorCalls).toBe(1);
    expect(result.rounds[1]?.plannedTaskIds).toEqual([]);
  });

  it("does not treat web recovery bookkeeping as a changed natural-language query", () => {
    const initialTask = task({
      id: "web-search-initial",
      connectorId: "brave-web-search",
      sourceType: "web",
      query: {
        kind: "autonomous-web-search",
        provider: "brave",
        query: "\"Example Software Ltd\" annual report",
        stage: "initial",
        maxResults: 3,
        apiKeyEnv: "BRAVE_SEARCH_API_KEY",
        searchLanguage: "en",
        excludedUrls: [],
        snippetsAreEvidence: false
      }
    });
    const cosmeticReplay = task({
      id: "web-search-cosmetic-recovery",
      connectorId: "brave-web-search",
      sourceType: "web",
      query: {
        kind: "autonomous-web-search",
        provider: "brave",
        query: " example software ltd -- ANNUAL   REPORT ",
        stage: "recovery-1",
        maxResults: 20,
        apiKeyEnv: "ALTERNATE_BRAVE_KEY",
        searchLanguage: "en",
        excludedUrls: ["https://example.com/already-tried"],
        snippetsAreEvidence: false
      },
      recovery: {
        recoveryStrategy: "query-rewrite",
        parentTaskId: initialTask.id,
        attempt: 2
      }
    });

    expect(researchTaskFingerprint(cosmeticReplay)).not.toBe(
      researchTaskFingerprint(initialTask)
    );
    expect(researchQueryFingerprint(cosmeticReplay)).toBe(
      researchQueryFingerprint(initialTask)
    );
  });

  it("rejects recovery metadata without a prior parent or with a skipped attempt", async () => {
    const mockConnector = connector((_researchTask, context) =>
      Promise.resolve({
        status: "failed",
        failure: {
          stage: "access",
          code: "http-503",
          note: "The source was temporarily unavailable.",
          retryable: true,
          attemptedAt: context.now
        }
      })
    );
    const missingParentRecovery = task({
      id: "recovery-with-missing-parent",
      query: {
        kind: "mock-document",
        document: "missing-parent-query"
      },
      recovery: {
        recoveryStrategy: "query-rewrite",
        parentTaskId: "never-attempted-task",
        attempt: 2
      }
    });

    await expect(runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [missingParentRecovery]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]])
    })).rejects.toThrow("is not in prior attempt history");

    const initialTask = task({
      id: "sequence-initial",
      query: {
        kind: "mock-document",
        document: "sequence-initial"
      }
    });
    const skippedAttempt = task({
      id: "sequence-skips-attempt-two",
      query: {
        kind: "mock-document",
        document: "sequence-skips-attempt-two"
      },
      recovery: {
        recoveryStrategy: "query-rewrite",
        parentTaskId: initialTask.id,
        attempt: 3
      }
    });

    await expect(runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: ({ round }) => round === 1
          ? [initialTask]
          : [skippedAttempt]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]])
    })).rejects.toThrow("declares recovery attempt 3 but expected 2");
  });

  it("tries an unattempted alternative after a failed source", async () => {
    const primaryTask = task({
      id: "find-revenue-primary",
      query: {
        kind: "mock-document",
        document: "blocked-primary-source"
      },
      priority: 90
    });
    const alternativeTask = task({
      id: "find-revenue-alternative",
      query: {
        kind: "mock-document",
        document: "available-alternative-source"
      },
      priority: 80
    });
    const mockConnector = connector((researchTask, context) => {
      if (researchTask.id === primaryTask.id) {
        return Promise.resolve({
          status: "failed",
          failure: {
            stage: "access",
            code: "http-403",
            note: "The primary source denied access.",
            retryable: false,
            attemptedAt: context.now,
            sourceUrl: "https://company.example/blocked-primary.pdf",
            sourceTitle: "Blocked primary source"
          }
        });
      }

      return Promise.resolve(acquiredResult(context));
    });
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [primaryTask, alternativeTask]
      },
      assessor: {
        assess: ({ ledger, previousMissingInformation }) =>
          ledger.evidence.some((record) =>
            record.observedFacts.some((fact) =>
              fact.statement.includes("Annual recurring revenue")
            )
          )
            ? []
            : previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxTasksPerRound: 1
      },
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.stopReason).toBe("complete");
    expect(result.tasksExecuted).toBe(2);
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds.map((round) => round.decision)).toEqual([
      "retry",
      "complete"
    ]);
    expect(
      result.rounds.map((round) =>
        round.executions.map((execution) => execution.task.id)
      )
    ).toEqual([
      ["find-revenue-primary"],
      ["find-revenue-alternative"]
    ]);
    expect(result.bundle.failedNotes).toHaveLength(1);
    expect(result.documentsAcquired).toBe(1);
  });

  it("enforces max rounds while evidence continues to grow", async () => {
    let acquisition = 0;
    const mockConnector = connector((_task, context) => {
      acquisition += 1;

      return Promise.resolve(acquiredResult(
        context,
        acquiredRecord(context, {
          id: `partial-source-${String(acquisition)}`,
          sourceUrl: `https://company.example/partial-${String(acquisition)}.pdf`,
          sourceTitle: `Partial source ${String(acquisition)}`,
          observedFacts: [
            {
              id: `partial-fact-${String(acquisition)}`,
              statement: `Partial supporting fact ${String(acquisition)}.`,
              epistemicClass: "extracted",
              value: acquisition
            }
          ]
        })
      ));
    });
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: ({ round }) => [
          task({
            id: `partial-task-${String(round)}`,
            query: {
              kind: "mock-document",
              round
            }
          })
        ]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxRounds: 2,
        maxBudgetUnits: 10
      },
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.stopReason).toBe("max-rounds");
    expect(result.rounds).toHaveLength(2);
    expect(result.tasksExecuted).toBe(2);
    expect(result.ledger.evidence).toHaveLength(3);
  });

  it("stops before execution when no planned task fits the remaining query budget", async () => {
    const mockConnector = connector((_task, context) =>
      Promise.resolve(acquiredResult(context))
    );
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [
          task({
            budgetCost: 2
          })
        ]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxBudgetUnits: 1
      },
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.stopReason).toBe("budget-exhausted");
    expect(result.tasksExecuted).toBe(0);
    expect(result.rounds[0]?.plannedTaskIds).toEqual([
      "find-recurring-revenue"
    ]);
  });

  it("stops explicitly when the planner has no route to the missing information", async () => {
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => []
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map(),
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.stopReason).toBe("no-tasks");
    expect(result.rounds[0]?.executions).toEqual([]);
  });

  it("caps a multi-record connector result without counting chunks as documents", async () => {
    const mockConnector = connector((_task, context) => {
      const records = ["document-c", "document-a", "document-d", "document-b"]
        .map((id) =>
          acquiredRecord(context, {
            id,
            sourceUrl: `https://company.example/${id}.pdf`,
            sourceTitle: id,
            observedFacts: [
              {
                id: `fact-${id}`,
                statement: `Supporting fact from ${id}.`,
                epistemicClass: "extracted",
                value: id
              }
            ]
          })
        );
      const provenanceRecord = records[0];

      if (provenanceRecord === undefined) {
        throw new Error("Expected a provenance record.");
      }

      return Promise.resolve({
        ...acquiredResult(context, provenanceRecord),
        sourceRecords: records
      });
    });
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [task()]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxEvidenceRecords: 2
      },
      now: () => "2026-07-28T10:00:00Z",
      monotonicNow: () => 0
    });

    expect(result.stopReason).toBe("evidence-record-limit");
    expect(result.documentsAcquired).toBe(1);
    expect(result.evidenceRecordsAcquired).toBe(2);
    expect(result.bundle.sourceRecords.map((record) => record.id)).toEqual([
      "initial-identity",
      "document-c",
      "document-a"
    ]);
    expect(
      result.rounds[0]?.executions[0]?.result.status === "acquired"
        ? result.rounds[0].executions[0].result.sourceRecords.map(
            (record) => record.id
          )
        : []
    ).toEqual(["document-c", "document-a"]);
  });

  it("stops at the duration limit before starting a connector", async () => {
    let connectorCalls = 0;
    const mockConnector = connector((_task, context) => {
      connectorCalls += 1;

      return Promise.resolve(acquiredResult(context));
    });
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [task()]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxDurationMs: 5
      },
      now: () => "2026-07-28T10:00:00Z",
      monotonicNow: monotonicSequence([0, 0, 0, 5, 5])
    });

    expect(result.stopReason).toBe("duration-limit");
    expect(result.durationMs).toBe(5);
    expect(result.tasksExecuted).toBe(0);
    expect(result.documentsAcquired).toBe(0);
    expect(connectorCalls).toBe(0);
    expect(result.rounds[0]?.plannedTaskIds).toEqual([
      "find-recurring-revenue"
    ]);
    expect(result.rounds[0]?.executions).toEqual([]);
  });

  it("retains admitted documents when a connector crosses the duration limit", async () => {
    let assessorCalls = 0;
    const mockConnector = connector((_task, context) =>
      Promise.resolve(acquiredResult(context))
    );
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [task()]
      },
      assessor: {
        assess: ({ previousMissingInformation }) => {
          assessorCalls += 1;

          return previousMissingInformation;
        }
      },
      connectors: new Map([[mockConnector.id, mockConnector]]),
      policy: {
        maxDurationMs: 5
      },
      now: () => "2026-07-28T10:00:00Z",
      monotonicNow: monotonicSequence([0, 0, 0, 0, 7, 7])
    });

    expect(result.stopReason).toBe("duration-limit");
    expect(result.durationMs).toBe(7);
    expect(result.tasksExecuted).toBe(1);
    expect(result.documentsAcquired).toBe(1);
    expect(result.bundle.sourceRecords).toHaveLength(2);
    expect(result.rounds[0]?.executions).toHaveLength(1);
    expect(assessorCalls).toBe(0);
  });

  it("rejects an injected monotonic clock that moves backwards", async () => {
    await expect(runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => []
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map(),
      monotonicNow: monotonicSequence([10, 9])
    })).rejects.toThrow("monotonic clock moved backwards");
  });

  it("converts connector exceptions into evidence failures", async () => {
    const brokenConnector = connector(() =>
      Promise.reject(new Error("connector implementation bug"))
    );
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [task()]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[brokenConnector.id, brokenConnector]]),
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(result.stopReason).toBe("no-new-evidence");
    expect(result.rounds[0]?.executions[0]?.result).toMatchObject({
      status: "failed",
      failure: {
        code: "connector-exception",
        retryable: true
      }
    });
  });

  it("enforces a hard deadline around a non-returning connector", async () => {
    const hangingConnector = connector(
      () => new Promise<ResearchConnectorResult>(() => undefined)
    );
    const startedAt = performance.now();
    const result = await runBoundedResearchLoop({
      bundle: initialBundle(),
      missingInformation: [missingRevenue],
      planner: {
        plan: () => [task()]
      },
      assessor: {
        assess: ({ previousMissingInformation }) =>
          previousMissingInformation
      },
      connectors: new Map([[hangingConnector.id, hangingConnector]]),
      policy: {
        maxDurationMs: 20
      },
      now: () => "2026-07-28T10:00:00Z"
    });

    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(result.stopReason).toBe("duration-limit");
    expect(result.rounds[0]?.executions[0]?.result).toMatchObject({
      status: "failed",
      failure: {
        code: "task-deadline-exceeded",
        retryable: false
      }
    });
  });
});
