import { describe, expect, it } from "vitest";

import {
  buildPlannedResearchRuntime,
  traceResearchPlanSchema
} from "../src/research/request.js";
import type {
  ResearchConnector
} from "../src/research/contracts.js";
import {
  braveWebSearchConnectorId
} from "../src/research/web-planner.js";
import {
  BraveWebSearchConnector
} from "../src/research/connectors/web-search.js";

function plan() {
  return {
    schemaVersion: "trace.research-plan.v1",
    sources: [
      {
        id: "company-report",
        kind: "document-url",
        url: "https://company.example/report.pdf",
        sourceClass: "company-primary",
        publishedDate: "2026-03-01",
        priority: 80
      },
      {
        id: "peer-xbrl",
        kind: "sec-companyfacts",
        cik: "320193",
        userAgent: "TRACE research contact@example.com",
        subjectRole: "peer",
        priority: 90
      },
      {
        id: "lead-trial",
        kind: "clinical-trial-by-nct",
        nctId: "nct02993146",
        priority: 70
      }
    ],
    policy: {
      maxRounds: 2,
      maxTasks: 6
    }
  };
}

describe("TRACE planned research request", () => {
  it("builds connector-backed tasks and assigns domain gaps", () => {
    const runtime = buildPlannedResearchRuntime(plan());
    const tasks = runtime.planner.plan({
      bundle: {} as never,
      ledger: {} as never,
      missingInformation: [
        {
          id: "missing-biotech-rnpv-program-inputs",
          topic: "Biotech rNPV program inputs",
          description: "Clinical trial and program evidence are missing.",
          consequence: "No program value can be calculated.",
          requiredFor: ["enterprise-value"]
        },
        {
          id: "missing-financial-and-operating-fact-coverage",
          topic: "Financial and operating fact coverage",
          description: "Revenue and cash facts are missing.",
          consequence: "No operating valuation can be calculated.",
          requiredFor: ["routing", "sufficiency"]
        }
      ],
      round: 1,
      remainingBudgetUnits: 10,
      remainingTaskSlots: 10,
      attemptedTaskFingerprints: new Set()
    });

    expect([...runtime.connectors.keys()].sort()).toEqual([
      "clinical-trials-v2-study",
      "research-document-url",
      "sec-edgar-companyfacts"
    ]);
    expect(tasks.map((task) => task.connectorId)).toEqual([
      "sec-edgar-companyfacts",
      "research-document-url",
      "clinical-trials-v2-study"
    ]);
    expect(tasks.find((task) => task.sourceType === "sec-edgar")).toMatchObject({
      missingInformationId: "missing-financial-and-operating-fact-coverage",
      query: {
        subjectRole: "peer"
      }
    });
    expect(
      tasks.find((task) => task.sourceType === "clinical-trials")
    ).toMatchObject({
      missingInformationId: "missing-biotech-rnpv-program-inputs"
    });
    expect(runtime.policy).toMatchObject({
      maxRounds: 2,
      maxTasks: 6
    });
  });

  it("rejects duplicate source ids and invalid source-specific fields", () => {
    expect(() =>
      traceResearchPlanSchema.parse({
        ...plan(),
        sources: [
          plan().sources[0],
          {
            ...plan().sources[0]
          }
        ]
      })
    ).toThrow("Duplicate research source id");

    expect(() =>
      traceResearchPlanSchema.parse({
        schemaVersion: "trace.research-plan.v1",
        sources: [
          {
            id: "bad-trial",
            kind: "clinical-trial-by-nct",
            nctId: "not-an-nct"
          }
        ]
      })
    ).toThrow();

    expect(() =>
      traceResearchPlanSchema.parse({
        schemaVersion: "trace.research-plan.v1",
        sources: [
          {
            id: "unverified-government-page",
            kind: "document-url",
            url: "https://blog.example/report",
            sourceClass: "government"
          }
        ]
      })
    ).toThrow();

    expect(() =>
      traceResearchPlanSchema.parse({
        schemaVersion: "trace.research-plan.v1",
        sources: [
          {
            id: "bad-sec-user-agent",
            kind: "sec-companyfacts",
            cik: "320193",
            userAgent: "x"
          }
        ]
      })
    ).toThrow();
  });

  it("allows autonomous web research without explicit sources and applies safe defaults", () => {
    const autonomousPlan = traceResearchPlanSchema.parse({
      schemaVersion: "trace.research-plan.v1",
      autonomousWeb: {
        provider: "brave",
        allowedDomains: ["SEC.GOV", "clinicaltrials.gov"]
      }
    });

    expect(autonomousPlan).toMatchObject({
      sources: [],
      autonomousWeb: {
        provider: "brave",
        apiKeyEnv: "BRAVE_SEARCH_API_KEY",
        maxResultsPerQuery: 3,
        allowedDomains: ["clinicaltrials.gov", "sec.gov"],
        searchLanguage: "en"
      }
    });

    expect(() =>
      traceResearchPlanSchema.parse({
        schemaVersion: "trace.research-plan.v1",
        sources: []
      })
    ).toThrow("at least one explicit source or autonomousWeb");
  });

  it("registers an injected connector that honors the autonomous web contract", () => {
    const connector = {
      id: braveWebSearchConnectorId,
      sourceType: "web",
      execute: () =>
        Promise.resolve({
          status: "failed",
          failure: {
            stage: "access",
            code: "test-only",
            note: "Test connector does not access the network.",
            retryable: false,
            attemptedAt: "2026-03-24T00:00:00Z"
          }
        })
    } satisfies ResearchConnector;
    const runtime = buildPlannedResearchRuntime(
      {
        schemaVersion: "trace.research-plan.v1",
        sources: [],
        autonomousWeb: {
          provider: "brave"
        }
      },
      {
        autonomousWeb: connector
      }
    );

    expect(runtime.connectors.get(braveWebSearchConnectorId)).toBe(connector);
  });

  it("registers the production web connector when autonomous discovery is enabled", () => {
    const runtime = buildPlannedResearchRuntime(
      {
        schemaVersion: "trace.research-plan.v1",
        sources: [],
        autonomousWeb: {
          provider: "brave"
        }
      },
      {
        environment: {}
      }
    );

    expect(
      runtime.connectors.get(braveWebSearchConnectorId)
    ).toBeInstanceOf(BraveWebSearchConnector);
  });
});
