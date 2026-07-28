import { describe, expect, it } from "vitest";

import type {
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

function context(
  round: number,
  missingInformation: readonly MissingInformation[] = [saasGap],
  attemptedTaskFingerprints: ReadonlySet<string> = new Set(),
  remainingTaskSlots = 10,
  attemptHistory: readonly ResearchTaskExecution[] = []
): ResearchPlanContext {
  return {
    bundle: {
      target
    } as EvidenceBundle,
    ledger: {
      evidence: [
        {
          sourceUrl: "https://company.example/already-reviewed"
        }
      ],
      excludedRecords: [
        {
          sourceUrl: "https://company.example/post-cutoff"
        }
      ]
    } as EvidenceLedger,
    missingInformation,
    round,
    remainingBudgetUnits: 10,
    remainingTaskSlots,
    attemptedTaskFingerprints,
    attemptHistory,
    maxRecoveriesPerMissingInformation: 2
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
  });
});
