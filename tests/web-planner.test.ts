import { describe, expect, it } from "vitest";

import type {
  EvidenceRecord,
  MissingInformation
} from "../src/domain/schemas.js";
import type {
  EvidenceBundle,
  EvidenceLedger
} from "../src/providers/evidence-bundle.js";
import type {
  ResearchPlanContext,
  ResearchTask,
  ResearchTaskExecution
} from "../src/research/contracts.js";
import {
  researchTaskFingerprint
} from "../src/research/loop.js";
import {
  autonomousWebConfigSchema,
  braveWebSearchConnectorId,
  braveWebSearchQuerySchema,
  cohortResearchSpecSchema,
  createAutonomousWebPlanner
} from "../src/research/web-planner.js";

const target = {
  legalName: "Example Systems, Inc.",
  jurisdiction: "US",
  identifiers: [
    {
      scheme: "company-number",
      value: "EXAMPLE-001",
      jurisdiction: "US"
    }
  ],
  aliases: ["Example", "Example Cloud"],
  identityConfidence: "resolved"
} satisfies EvidenceBundle["target"];

const saasGap = {
  id: "missing-software-saas-market-multiple-inputs",
  topic: "SaaS market-multiple inputs",
  description:
    "Period-aligned ARR, revenue growth, and a comparison multiple are required.",
  consequence: "Enterprise value cannot be calculated.",
  requiredFor: ["enterprise-value"]
} satisfies MissingInformation;

const entityGap = {
  id: "missing-resolved-target-identity",
  topic: "Resolved target identity",
  description: "A regulator or company registry identifier is required.",
  consequence: "Target evidence cannot be safely attributed.",
  requiredFor: ["entity-resolution"]
} satisfies MissingInformation;

const genericCoverageGap = {
  id: "missing-financial-and-operating-fact-coverage",
  topic: "Financial and operating fact coverage",
  description:
    "Evidence does not contain financial or operating facts usable for route selection.",
  consequence: "TRACE cannot select a supported route.",
  requiredFor: ["routing", "sufficiency"]
} satisfies MissingInformation;

const cohortGap = {
  id: "missing-peer-cohort-prior",
  topic: "Industry- and stage-comparable company valuation cohort",
  description:
    "Additional route- and stage-relevant peer valuation sources are required.",
  consequence: "The broad prior remains highly uncertain.",
  requiredFor: ["headline-valuation", "review"]
} satisfies MissingInformation;

const peerMarketPositionGap = {
  id: "missing-peer-market-position",
  topic: "Peer and market-position context",
  description:
    "Public comparables, precedent transactions, and industry benchmarks are required.",
  consequence:
    "TRACE cannot place the target's growth and valuation inputs in market context.",
  requiredFor: ["review", "report"]
} satisfies MissingInformation;

function evidenceRecord(
  id: string,
  statement: string,
  sourceUrl = `https://company.example/${id}`
): EvidenceRecord {
  return {
    id,
    sourceUrl,
    sourceTitle: `${target.legalName} source`,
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
        subjectRole: "target",
        value: statement
      }
    ]
  };
}

function evidenceLedger(
  evidence: readonly EvidenceRecord[] = [
    evidenceRecord(
      "already-reviewed",
      "Example Systems announced a private financing round."
    )
  ]
): EvidenceLedger {
  return {
    schemaVersion: "trace.evidence-ledger.v1",
    target,
    measurementDate: "2026-03-24",
    decisionMode: "full-analysis",
    evidence: [...evidence],
    excludedRecords: [
      {
        recordId: "post-cutoff",
        reasonCode: "published-after-measurement-date",
        message: "The record was published after the measurement date.",
        sourceUrl: "https://company.example/post-cutoff",
        sourceTitle: "Post-cutoff source",
        publishedDate: "2026-03-25",
        measurementDate: "2026-03-24"
      }
    ],
    failedNotes: [],
    warnings: []
  };
}

function context(
  round: number,
  missingInformation: readonly MissingInformation[] = [saasGap],
  attemptedTaskFingerprints: ReadonlySet<string> = new Set(),
  remainingTaskSlots = 10,
  attemptHistory: readonly ResearchTaskExecution[] = [],
  overrides: Partial<ResearchPlanContext> = {}
): ResearchPlanContext {
  return {
    bundle: {
      target
    } as EvidenceBundle,
    ledger: evidenceLedger(),
    missingInformation,
    round,
    remainingBudgetUnits: 10,
    remainingTaskSlots,
    attemptedTaskFingerprints,
    attemptHistory,
    maxRecoveriesPerMissingInformation: 2,
    ...overrides
  };
}

function failedExecution(
  task: ResearchTask,
  code: string,
  sourceUrl?: string,
  attemptedSourceUrls?: readonly string[]
): ResearchTaskExecution {
  return {
    task,
    result: {
      status: "failed",
      ...(attemptedSourceUrls === undefined
        ? {}
        : { attemptedSourceUrls }),
      failure: {
        stage: "extraction",
        code,
        note: "The search completed but did not yield usable acquired evidence.",
        retryable: false,
        attemptedAt: "2026-03-24T00:00:00Z",
        ...(sourceUrl === undefined ? {} : { sourceUrl })
      }
    }
  };
}

describe("autonomous web research planner", () => {
  it("classifies the target before a target-free, stage-specific cohort search", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const stageLedger = evidenceLedger([
      evidenceRecord(
        "software-stage",
        "Example Systems provides Series C subscription SaaS software."
      )
    ]);
    const firstTask = planner.plan(
      context(
        1,
        [genericCoverageGap, cohortGap],
        new Set(),
        10,
        [],
        {
          ledger: stageLedger,
          remainingBudgetUnits: 12
        }
      )
    )[0];
    const cohortTask = planner.plan(
      context(2, [cohortGap], new Set(), 10, [], {
        ledger: stageLedger,
        remainingBudgetUnits: 12
      })
    )[0];

    expect(firstTask?.missingInformationId).toBe(
      genericCoverageGap.id
    );

    if (cohortTask === undefined) {
      throw new Error("Expected a cohort search task");
    }

    const query = braveWebSearchQuerySchema.parse(
      cohortTask.query
    );

    expect(cohortTask.priority).toBe(92);
    expect(query.intent).toBe("peer-cohort");
    expect(query.subjectRole).toBe("market");
    expect(query.query.toLowerCase()).toContain("software");
    expect(query.query.toLowerCase()).toContain("series c");
    expect(query.query).not.toContain(target.legalName);
    expect(query.query).not.toContain('"Example"');
  });

  it("uses an agent-built cohort specification across three distinct peer searches", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      }),
      {
        rationale:
          "Use scaled workflow-automation SaaS companies with comparable maturity.",
        selectionDimensions: {
          businessModel: ["workflow automation SaaS"],
          geography: ["global"],
          scale: ["late-stage"],
          maturity: ["scaled recurring revenue"]
        },
        namedPeers: [
          {
            name: "UiPath",
            rationale: "Workflow automation comparator."
          },
          {
            name: "monday.com",
            rationale: "Workflow platform comparator."
          },
          {
            name: "Asana",
            rationale: "Work-management comparator."
          }
        ],
        excludedPeers: []
      }
    );
    const stageLedger = evidenceLedger([
      evidenceRecord(
        "software-stage",
        "Example Systems provides Series C workflow automation SaaS software."
      )
    ]);
    const first = planner.plan(
      context(1, [cohortGap], new Set(), 10, [], {
        ledger: stageLedger,
        remainingRounds: 3,
        remainingBudgetUnits: 12
      })
    )[0];

    if (first === undefined) {
      throw new Error("Expected a first custom cohort task");
    }

    const second = planner.plan(
      context(
        2,
        [cohortGap],
        new Set(),
        10,
        [failedExecution(first, "no-results")],
        {
          ledger: stageLedger,
          remainingRounds: 2,
          remainingBudgetUnits: 8
        }
      )
    )[0];

    if (second === undefined) {
      throw new Error("Expected a second custom cohort task");
    }

    const third = planner.plan(
      context(
        3,
        [cohortGap],
        new Set(),
        10,
        [
          failedExecution(first, "no-results"),
          failedExecution(second, "no-results")
        ],
        {
          ledger: stageLedger,
          remainingRounds: 1,
          remainingBudgetUnits: 4
        }
      )
    )[0];

    if (third === undefined) {
      throw new Error("Expected a third custom cohort task");
    }

    const parsedQueries = [first, second, third].map((task) =>
      braveWebSearchQuerySchema.parse(task.query)
    );
    const queries = parsedQueries.map((query) => query.query);

    expect(queries[0]).toContain('"UiPath"');
    expect(queries[1]).toContain('"monday.com"');
    expect(queries[2]).toContain('"Asana"');
    expect(
      parsedQueries.map((query) => query.cohortPeerNames)
    ).toEqual([["UiPath"], ["monday.com"], ["Asana"]]);
    expect(
      queries.every(
        (query) =>
          query.includes("workflow automation SaaS") &&
          query.includes("global") &&
          query.includes("late-stage") &&
          query.includes("scaled recurring revenue") &&
          !query.includes(target.legalName)
      )
    ).toBe(true);
  });

  it("covers every declared peer across the three bounded cohort stages", () => {
    const peerNames = [
      "Peer Alpha",
      "Peer Beta",
      "Peer Gamma",
      "Peer Delta",
      "Peer Epsilon",
      "Peer Zeta",
      "Peer Eta",
      "Peer Theta",
      "Peer Iota",
      "Peer Kappa",
      "Peer Lambda",
      "Peer Mu"
    ];
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      }),
      {
        rationale:
          "Cover the full agent-selected workflow software comparison set.",
        selectionDimensions: {
          businessModel: ["workflow automation SaaS"],
          geography: ["global"],
          scale: ["late-stage"],
          maturity: ["scaled recurring revenue"]
        },
        namedPeers: peerNames.map((name) => ({
          name,
          rationale: `${name} is an agent-selected comparator.`
        })),
        excludedPeers: []
      }
    );
    const stageLedger = evidenceLedger([
      evidenceRecord(
        "software-stage",
        "Example Systems provides Series C workflow automation SaaS software."
      )
    ]);
    const first = planner.plan(
      context(1, [cohortGap], new Set(), 10, [], {
        ledger: stageLedger,
        remainingRounds: 3,
        remainingBudgetUnits: 12
      })
    )[0];

    if (first === undefined) {
      throw new Error("Expected an initial full-cohort task");
    }

    const second = planner.plan(
      context(
        2,
        [cohortGap],
        new Set(),
        10,
        [failedExecution(first, "no-results")],
        {
          ledger: stageLedger,
          remainingRounds: 2,
          remainingBudgetUnits: 8
        }
      )
    )[0];

    if (second === undefined) {
      throw new Error("Expected a second full-cohort task");
    }

    const third = planner.plan(
      context(
        3,
        [cohortGap],
        new Set(),
        10,
        [
          failedExecution(first, "no-results"),
          failedExecution(second, "no-results")
        ],
        {
          ledger: stageLedger,
          remainingRounds: 1,
          remainingBudgetUnits: 4
        }
      )
    )[0];

    if (third === undefined) {
      throw new Error("Expected a third full-cohort task");
    }

    const queryTexts = [first, second, third].map(
      (plannedTask) =>
        braveWebSearchQuerySchema.parse(plannedTask.query).query
    );

    for (const peerName of peerNames) {
      expect(
        queryTexts.filter((query) =>
          query.includes(`"${peerName}"`)
        )
      ).toHaveLength(1);
    }

    expect(
      queryTexts.every(
        (query) =>
          query.includes("comparable company valuation evidence") &&
          query.length <= 400 &&
          query.trim().split(/\s+/u).length <= 50
      )
    ).toBe(true);
  });

  it("uses three target-free market-position searches for distinct comparison evidence", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const stageLedger = evidenceLedger([
      evidenceRecord(
        "software-stage",
        "Example Systems provides Series C workflow automation SaaS software."
      )
    ]);
    const initial = planner.plan(
      context(1, [peerMarketPositionGap], new Set(), 10, [], {
        ledger: stageLedger,
        remainingRounds: 3,
        remainingBudgetUnits: 12
      })
    )[0];

    if (initial === undefined) {
      throw new Error("Expected an initial market-position task");
    }

    const initialExecution = failedExecution(
      initial,
      "all-candidates-failed"
    );
    const recoveryOne = planner.plan(
      context(
        2,
        [peerMarketPositionGap],
        new Set(),
        10,
        [initialExecution],
        {
          ledger: stageLedger,
          remainingRounds: 2,
          remainingBudgetUnits: 8
        }
      )
    )[0];

    if (recoveryOne === undefined) {
      throw new Error("Expected a precedent-transaction recovery task");
    }

    const recoveryOneExecution = failedExecution(
      recoveryOne,
      "candidates-unusable"
    );
    const recoveryTwo = planner.plan(
      context(
        3,
        [peerMarketPositionGap],
        new Set(),
        10,
        [initialExecution, recoveryOneExecution],
        {
          ledger: stageLedger,
          remainingRounds: 1,
          remainingBudgetUnits: 4
        }
      )
    )[0];

    if (recoveryTwo === undefined) {
      throw new Error("Expected an industry-aggregate recovery task");
    }

    const queries = [initial, recoveryOne, recoveryTwo].map((task) =>
      braveWebSearchQuerySchema.parse(task.query)
    );
    const queryTexts = queries.map((query) => query.query.toLowerCase());

    expect([initial, recoveryOne, recoveryTwo].map((task) => task.priority)).toEqual([
      69,
      69,
      69
    ]);
    expect(queries.map((query) => query.stage)).toEqual([
      "initial",
      "recovery-1",
      "recovery-2"
    ]);
    expect(
      queries.every(
        (query) => query.intent === "peer-market-position"
      )
    ).toBe(true);
    expect(queries.every((query) => query.subjectRole === "market")).toBe(true);
    expect(queryTexts.every((query) => query.includes("software"))).toBe(true);
    expect(queryTexts.every((query) => query.includes("workflow"))).toBe(true);
    expect(queryTexts.every((query) => query.includes("automation"))).toBe(true);
    expect(queryTexts.every((query) => query.includes("2026"))).toBe(true);
    expect(
      queryTexts.every(
        (query) =>
          !query.includes(target.legalName.toLowerCase()) &&
          !query.includes('"example"')
      )
    ).toBe(true);

    expect(queryTexts[0]).toContain("public company comparables");
    expect(queryTexts[0]).toContain("operating growth");
    expect(queryTexts[0]).toContain("trading multiples");
    expect(queryTexts[0]).not.toContain("precedent transactions");
    expect(queryTexts[0]).not.toContain("industry aggregate");

    expect(queryTexts[1]).toContain("m&a");
    expect(queryTexts[1]).toContain("precedent transactions");
    expect(queryTexts[1]).toContain("private financing");
    expect(queryTexts[1]).not.toContain("public company comparables");
    expect(queryTexts[1]).not.toContain("industry aggregate");

    expect(queryTexts[2]).toContain("industry aggregate");
    expect(queryTexts[2]).toContain("growth benchmark");
    expect(queryTexts[2]).toContain("median valuation multiples");
    expect(queryTexts[2]).not.toContain("public company comparables");
    expect(queryTexts[2]).not.toContain("precedent transactions");
  });

  it("prioritizes decision-controlling target gaps over market positioning", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const tasks = planner.plan(
      context(1, [peerMarketPositionGap, saasGap], new Set(), 10, [], {
        remainingRounds: 3,
        remainingBudgetUnits: 12,
        remainingTasksThisRound: 4
      })
    );

    expect(tasks.map((task) => task.missingInformationId)).toEqual([
      saasGap.id,
      peerMarketPositionGap.id
    ]);
    expect(tasks.map((task) => task.priority)).toEqual([90, 69]);
  });

  it("reserves first attempts for both comparison gaps before target gaps can crowd them out", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const tasks = planner.plan(
      context(
        1,
        [
          entityGap,
          genericCoverageGap,
          saasGap,
          cohortGap,
          peerMarketPositionGap
        ],
        new Set(),
        16,
        [],
        {
          remainingRounds: 3,
          remainingBudgetUnits: 32,
          remainingTasksThisRound: 4
        }
      )
    );
    const selectedGapIds = tasks.map(
      (task) => task.missingInformationId
    );

    expect(tasks).toHaveLength(4);
    expect(selectedGapIds).toContain(cohortGap.id);
    expect(selectedGapIds).toContain(peerMarketPositionGap.id);
    expect(selectedGapIds).toContain(entityGap.id);
  });

  it("uses two constrained slots for the custom cohort and highest-priority target before broad peer context", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      }),
      {
        rationale: "Use named workflow-software comparables.",
        selectionDimensions: {
          businessModel: ["workflow software"],
          geography: ["global"],
          scale: ["growth stage"],
          maturity: ["recurring revenue"]
        },
        namedPeers: [
          { name: "UiPath", rationale: "Workflow comparator." },
          { name: "monday.com", rationale: "Platform comparator." },
          { name: "Asana", rationale: "Work-management comparator." }
        ],
        excludedPeers: []
      }
    );
    const tasks = planner.plan(
      context(
        1,
        [peerMarketPositionGap, cohortGap, entityGap, saasGap],
        new Set(),
        10,
        [],
        {
          remainingRounds: 3,
          remainingBudgetUnits: 8,
          remainingTasksThisRound: 2
        }
      )
    );
    const selectedGapIds = tasks.map(
      (task) => task.missingInformationId
    );

    expect(tasks).toHaveLength(2);
    expect(selectedGapIds).toContain(cohortGap.id);
    expect(selectedGapIds).toContain(entityGap.id);
    expect(selectedGapIds).not.toContain(peerMarketPositionGap.id);
  });

  it("uses a constrained global slot for an unattempted mandatory peer gap", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const tasks = planner.plan(
      context(
        3,
        [peerMarketPositionGap, saasGap],
        new Set(),
        1,
        [],
        {
          remainingRounds: 3,
          remainingBudgetUnits: 4,
          remainingTasksThisRound: 1
        }
      )
    );

    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.missingInformationId).toBe(
      peerMarketPositionGap.id
    );
  });

  it("emits three materially distinct bounded recovery stages and then stops", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave",
        maxResultsPerQuery: 6,
        allowedDomains: ["sec.gov", "example.com"],
        searchLanguage: "en"
      })
    );
    const initial = planner.plan(context(1))[0];

    if (initial === undefined) {
      throw new Error("Expected an initial web task");
    }

    const initialExecution = failedExecution(
      initial,
      "all-candidates-failed",
      "https://search-result.example/unusable",
      [
        "https://search-result.example/first-failure",
        "https://search-result.example/unusable"
      ]
    );
    const recoveryOne = planner.plan(
      context(2, [saasGap], new Set(), 10, [initialExecution])
    )[0];

    if (recoveryOne === undefined) {
      throw new Error("Expected a query-rewrite recovery task");
    }

    const recoveryOneExecution = failedExecution(
      recoveryOne,
      "candidates-unusable"
    );
    const recoveryTwo = planner.plan(
      context(
        3,
        [saasGap],
        new Set(),
        10,
        [initialExecution, recoveryOneExecution]
      )
    )[0];

    if (recoveryTwo === undefined) {
      throw new Error("Expected a source-expansion recovery task");
    }

    const tasks = [initial, recoveryOne, recoveryTwo];
    const queries = tasks.map((task) =>
      braveWebSearchQuerySchema.parse(task.query)
    );

    expect(tasks.every((task) => task.connectorId === braveWebSearchConnectorId)).toBe(
      true
    );
    expect(tasks.every((task) => task.sourceType === "web")).toBe(true);
    expect(queries.map((query) => query.stage)).toEqual([
      "initial",
      "recovery-1",
      "recovery-2"
    ]);
    expect(new Set(queries.map((query) => query.query.toLowerCase())).size).toBe(3);
    expect(queries[0]?.query).toContain('"Example Systems, Inc."');
    expect(queries[0]?.query).toContain("authoritative");
    expect(queries[1]?.query).toContain('"Example"');
    expect(queries[1]?.query).toContain("regulatory filing");
    expect(queries[2]?.query).toContain("triangulation");
    expect(queries[2]?.query).toContain("investor presentation");
    expect(tasks.map((task) => task.budgetCost)).toEqual([7, 7, 7]);
    expect(tasks[1]?.recovery).toEqual({
      recoveryStrategy: "query-rewrite",
      parentTaskId: initial.id,
      attempt: 2
    });
    expect(tasks[2]?.recovery).toEqual({
      recoveryStrategy: "source-expansion",
      parentTaskId: recoveryOne.id,
      attempt: 3
    });

    queries.forEach((query, index) => {
      expect(query.query.length).toBeLessThanOrEqual(400);
      expect(query.query.trim().split(/\s+/u).length).toBeLessThanOrEqual(50);
      expect(query.maxResults).toBe(6);
      expect(query.apiKeyEnv).toBe("BRAVE_SEARCH_API_KEY");
      expect(query.allowedDomains).toEqual(["example.com", "sec.gov"]);
      expect(query.searchLanguage).toBe("en");
      expect(query.snippetsAreEvidence).toBe(false);
      expect(query.excludedUrls).toEqual([
        "https://company.example/already-reviewed",
        "https://company.example/post-cutoff",
        ...(index === 0
          ? []
          : [
              "https://search-result.example/first-failure",
              "https://search-result.example/unusable"
            ])
      ]);
    });

    expect(
      planner.plan(
        context(
          4,
          [saasGap],
          new Set(),
          10,
          [
            initialExecution,
            recoveryOneExecution,
            failedExecution(recoveryTwo, "all-candidates-failed")
          ]
        )
      )
    ).toEqual([]);
  });

  it("uses only cutoff-eligible ledger evidence for conservative route-aware queries", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const softwareTask = planner.plan(
      context(1, [genericCoverageGap], new Set(), 1, [], {
        ledger: evidenceLedger([
          evidenceRecord(
            "linear-product",
            "Example Systems provides subscription software for issue tracking and developer tools."
          )
        ])
      })
    )[0];
    const biotechTask = planner.plan(
      context(1, [genericCoverageGap], new Set(), 1, [], {
        ledger: evidenceLedger([
          evidenceRecord(
            "mammoth-program",
            "Example Systems develops CRISPR diagnostics and a clinical trial pipeline."
          )
        ])
      })
    )[0];
    const neutralTask = planner.plan(
      context(1, [genericCoverageGap], new Set(), 1, [], {
        bundle: {
          target,
          sourceRecords: [
            {
              shortExcerpt:
                "Post-cutoff evidence calls the company subscription SaaS."
            }
          ]
        } as unknown as EvidenceBundle,
        ledger: evidenceLedger([
          evidenceRecord(
            "valuation-only",
            "Example Systems raised a financing round at a headline valuation."
          )
        ])
      })
    )[0];

    if (
      softwareTask === undefined ||
      biotechTask === undefined ||
      neutralTask === undefined
    ) {
      throw new Error("Expected route-aware web tasks");
    }

    const softwareQuery = braveWebSearchQuerySchema
      .parse(softwareTask.query)
      .query.toLowerCase();
    const biotechQuery = braveWebSearchQuerySchema
      .parse(biotechTask.query)
      .query.toLowerCase();
    const neutralQuery = braveWebSearchQuerySchema
      .parse(neutralTask.query)
      .query.toLowerCase();

    expect(softwareQuery).toContain("software");
    expect(softwareQuery).toContain("subscription");
    expect(softwareQuery).not.toContain("book equity");
    expect(softwareQuery).not.toContain("net income");
    expect(biotechQuery).toContain("crispr");
    expect(biotechQuery).toContain("clinical trial");
    expect(neutralQuery).toContain("business model");
    expect(neutralQuery).toContain("product");
    expect(neutralQuery).not.toContain("saas");
    expect(neutralQuery).not.toContain("book equity");
  });

  it("prioritizes decision-controlling gaps, respects slots, and blocks repeats", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const firstTasks = planner.plan(
      context(1, [saasGap, entityGap], new Set(), 1)
    );
    const firstTask = firstTasks[0];

    expect(firstTasks).toHaveLength(1);
    expect(firstTask?.missingInformationId).toBe(entityGap.id);
    expect(firstTask?.priority).toBe(100);

    if (firstTask === undefined) {
      throw new Error("Expected one prioritized web task");
    }

    expect(
      planner.plan(
        context(
          1,
          [entityGap],
          new Set([researchTaskFingerprint(firstTask)]),
          1
        )
      )
    ).toEqual([]);
  });

  it("keeps distinct gaps distinct and never labels snippets as evidence", () => {
    const secondSaasGap = {
      ...saasGap,
      id: "missing-software-saas-equity-bridge",
      topic: "SaaS cash and debt bridge",
      description: "Period-aligned cash and debt facts are required.",
      requiredFor: ["total-equity-value"]
    } satisfies MissingInformation;
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const tasks = planner.plan(context(1, [saasGap, secondSaasGap]));
    const queries = tasks.map((task) =>
      braveWebSearchQuerySchema.parse(task.query)
    );

    expect(tasks).toHaveLength(2);
    expect(new Set(queries.map((query) => query.query)).size).toBe(2);
    expect(queries.map((query) => query.snippetsAreEvidence)).toEqual([
      false,
      false
    ]);
  });

  it("reserves the default budget for one reachable three-stage lineage", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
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
    const initial = planner.plan(
      context(1, gaps, new Set(), 3, [], {
        remainingRounds: 3,
        remainingBudgetUnits: 12,
        remainingTasksThisRound: 3
      })
    );

    expect(initial).toHaveLength(1);

    const initialTask = initial[0];

    if (initialTask === undefined) {
      throw new Error("Expected one reserved initial task");
    }

    const initialExecution = failedExecution(initialTask, "no-results");
    const recoveryOne = planner.plan(
      context(
        2,
        gaps,
        new Set([researchTaskFingerprint(initialTask)]),
        2,
        [initialExecution],
        {
          remainingRounds: 2,
          remainingBudgetUnits: 8,
          remainingTasksThisRound: 2
        }
      )
    );

    expect(recoveryOne).toHaveLength(1);

    const recoveryOneTask = recoveryOne[0];

    if (recoveryOneTask === undefined) {
      throw new Error("Expected one query-rewrite task");
    }

    const recoveryOneExecution = failedExecution(
      recoveryOneTask,
      "no-results"
    );
    const recoveryTwo = planner.plan(
      context(
        3,
        gaps,
        new Set([
          researchTaskFingerprint(initialTask),
          researchTaskFingerprint(recoveryOneTask)
        ]),
        1,
        [initialExecution, recoveryOneExecution],
        {
          remainingRounds: 1,
          remainingBudgetUnits: 4,
          remainingTasksThisRound: 1
        }
      )
    );
    const stages = [initialTask, recoveryOneTask, recoveryTwo[0]].map(
      (plannedTask) =>
        braveWebSearchQuerySchema.parse(plannedTask?.query).stage
    );

    expect(stages).toEqual(["initial", "recovery-1", "recovery-2"]);
    expect(
      [initialTask, recoveryOneTask, recoveryTwo[0]].map(
        (plannedTask) => plannedTask?.missingInformationId
      )
    ).toEqual([
      initialTask.missingInformationId,
      initialTask.missingInformationId,
      initialTask.missingInformationId
    ]);
    expect(recoveryOneTask.recovery?.parentTaskId).toBe(initialTask.id);
    expect(recoveryTwo[0]?.recovery?.parentTaskId).toBe(
      recoveryOneTask.id
    );
  });

  it("admits two complete lineages when the caller provides twice the budget", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const gaps = ["retention", "pricing", "growth"].map(
      (dimension) =>
        ({
          id: `missing-software-saas-${dimension}`,
          topic: `SaaS ${dimension}`,
          description: `A ${dimension} fact is required.`,
          consequence: "Enterprise value cannot be calculated.",
          requiredFor: ["enterprise-value"]
        }) satisfies MissingInformation
    );
    const initials = planner.plan(
      context(1, gaps, new Set(), 6, [], {
        remainingRounds: 3,
        remainingBudgetUnits: 24,
        remainingTasksThisRound: 4
      })
    );
    const initialExecutions = initials.map((plannedTask) =>
      failedExecution(plannedTask, "no-results")
    );
    const recoveriesOne = planner.plan(
      context(
        2,
        gaps,
        new Set(initials.map(researchTaskFingerprint)),
        4,
        initialExecutions,
        {
          remainingRounds: 2,
          remainingBudgetUnits: 16,
          remainingTasksThisRound: 4
        }
      )
    );
    const recoveryOneExecutions = recoveriesOne.map((plannedTask) =>
      failedExecution(plannedTask, "no-results")
    );
    const recoveriesTwo = planner.plan(
      context(
        3,
        gaps,
        new Set(
          [...initials, ...recoveriesOne].map(researchTaskFingerprint)
        ),
        2,
        [...initialExecutions, ...recoveryOneExecutions],
        {
          remainingRounds: 1,
          remainingBudgetUnits: 8,
          remainingTasksThisRound: 2
        }
      )
    );

    expect(initials).toHaveLength(2);
    expect(recoveriesOne).toHaveLength(2);
    expect(recoveriesTwo).toHaveLength(2);
    expect(
      initials.map((plannedTask) =>
        braveWebSearchQuerySchema.parse(plannedTask.query).stage
      )
    ).toEqual(["initial", "initial"]);
    expect(
      recoveriesOne.map((plannedTask) =>
        braveWebSearchQuerySchema.parse(plannedTask.query).stage
      )
    ).toEqual(["recovery-1", "recovery-1"]);
    expect(
      recoveriesTwo.map((plannedTask) =>
        braveWebSearchQuerySchema.parse(plannedTask.query).stage
      )
    ).toEqual(["recovery-2", "recovery-2"]);
    expect(
      recoveriesOne.map((plannedTask) => plannedTask.missingInformationId)
    ).toEqual(initials.map((plannedTask) => plannedTask.missingInformationId));
    expect(
      recoveriesTwo.map((plannedTask) => plannedTask.missingInformationId)
    ).toEqual(initials.map((plannedTask) => plannedTask.missingInformationId));
  });

  it("does not spend a recovery query on query-independent provider failures", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const initial = planner.plan(context(1))[0];

    if (initial === undefined) {
      throw new Error("Expected an initial web task");
    }

    for (const code of [
      "web-search-api-key-missing",
      "http-status",
      "network-error",
      "request-timeout"
    ]) {
      expect(
        planner.plan(
          context(
            2,
            [saasGap],
            new Set(),
            10,
            [failedExecution(initial, code)]
          )
        )
      ).toEqual([]);
    }
  });

  it("stops the provider globally after a credential failure instead of trying another gap", () => {
    const planner = createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    );
    const initial = planner.plan(context(1, [entityGap]))[0];

    if (initial === undefined) {
      throw new Error("Expected an initial web task");
    }

    expect(
      planner.plan(
        context(
          2,
          [saasGap],
          new Set(),
          10,
          [failedExecution(initial, "brave-search-api-key-missing")]
        )
      )
    ).toEqual([]);
  });

  it("rejects unsafe config and query shapes", () => {
    expect(
      autonomousWebConfigSchema.parse({
        provider: "brave",
        searchLanguage: "zh-hans"
      }).searchLanguage
    ).toBe("zh-hans");

    expect(() =>
      autonomousWebConfigSchema.parse({
        provider: "brave",
        apiKeyEnv: "literal-secret-value!",
        allowedDomains: ["https://sec.gov/search"]
      })
    ).toThrow();

    expect(() =>
      braveWebSearchQuerySchema.parse({
        kind: "autonomous-web-search",
        provider: "brave",
        query: Array.from({ length: 51 }, (_, index) => `word${String(index)}`).join(
          " "
        ),
        stage: "initial",
        maxResults: 5,
        apiKeyEnv: "BRAVE_SEARCH_API_KEY",
        searchLanguage: "en",
        snippetsAreEvidence: false
      })
    ).toThrow("at most 50");

    expect(() =>
      braveWebSearchQuerySchema.parse({
        kind: "autonomous-web-search",
        provider: "brave",
        query: '"Example Systems" annual report',
        stage: "initial",
        maxResults: 5,
        apiKeyEnv: "BRAVE_SEARCH_API_KEY",
        searchLanguage: "en",
        snippetsAreEvidence: true
      })
    ).toThrow();

    expect(() =>
      cohortResearchSpecSchema.parse({
        rationale: "The agent selected a broad comparison set.",
        selectionDimensions: {
          businessModel: ["subscription software"],
          geography: ["global"],
          scale: ["growth stage"],
          maturity: ["recurring revenue"]
        },
        namedPeers: Array.from({ length: 12 }, (_, index) => ({
          name:
            `Comparable Enterprise Platform Holding Company Number ${String(index)} With Extended Legal Name`,
          rationale: "Agent-selected comparator."
        })),
        excludedPeers: []
      })
    ).toThrow("must fit within 280 characters and 30 words");
  });
});
