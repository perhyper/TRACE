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
      },
      {
        id: "peer-market-context",
        kind: "document-url",
        url: "https://peer.example/market-context",
        sourceClass: "other",
        subjectRole: "market",
        researchIntent: "peer-market-position",
        priority: 60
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

  it("binds explicit sources by declared research intent", () => {
    const runtime = buildPlannedResearchRuntime({
      schemaVersion: "trace.research-plan.v1",
      sources: [
        {
          id: "valuation-multiple",
          kind: "document-url",
          url: "https://market.example/valuation-multiple",
          sourceClass: "other",
          subjectRole: "market",
          researchIntent: "target-gap"
        },
        {
          id: "broad-peer-context",
          kind: "document-url",
          url: "https://market.example/broad-peer-context",
          sourceClass: "other",
          subjectRole: "market",
          researchIntent: "peer-market-position"
        },
        {
          id: "public-peer-growth",
          kind: "sec-companyfacts",
          cik: "320193",
          userAgent: "TRACE research contact@example.com",
          subjectRole: "peer",
          researchIntent: "peer-market-position"
        },
        {
          id: "peer-trial-cohort",
          kind: "clinical-trial-by-nct",
          nctId: "NCT02993146",
          subjectRole: "peer",
          researchIntent: "peer-cohort"
        }
      ]
    });
    const tasks = runtime.planner.plan({
      bundle: {} as never,
      ledger: {} as never,
      missingInformation: [
        {
          id: "missing-peer-market-position",
          topic: "Peer and market-position context",
          description: "Broad peer evidence is missing.",
          consequence: "Market position remains unresolved.",
          requiredFor: ["review", "report"]
        },
        {
          id: "missing-peer-cohort-prior",
          topic: "Peer valuation cohort",
          description: "A peer cohort is missing.",
          consequence: "The cohort prior remains unresolved.",
          requiredFor: ["headline-valuation", "review"]
        },
        {
          id: "missing-software-saas-market-multiple-inputs",
          topic: "SaaS market-multiple inputs",
          description: "A valuation-calibration multiple is missing.",
          consequence: "Enterprise value cannot be calculated.",
          requiredFor: ["enterprise-value"]
        }
      ],
      round: 1,
      remainingBudgetUnits: 10,
      remainingTaskSlots: 10,
      attemptedTaskFingerprints: new Set()
    });

    expect(
      tasks.find((candidate) => candidate.id === "source-valuation-multiple")
    ).toMatchObject({
      missingInformationId:
        "missing-software-saas-market-multiple-inputs",
      query: {
        subjectRole: "market",
        researchIntent: "target-gap"
      }
    });
    expect(
      tasks.find((candidate) => candidate.id === "source-broad-peer-context")
    ).toMatchObject({
      missingInformationId: "missing-peer-market-position",
      query: {
        subjectRole: "market",
        researchIntent: "peer-market-position"
      }
    });
    expect(
      tasks.find((candidate) => candidate.id === "source-public-peer-growth")
    ).toMatchObject({
      missingInformationId: "missing-peer-market-position",
      query: {
        subjectRole: "peer",
        researchIntent: "peer-market-position"
      }
    });
    expect(
      tasks.find((candidate) => candidate.id === "source-peer-trial-cohort")
    ).toMatchObject({
      missingInformationId: "missing-peer-cohort-prior",
      query: {
        subjectRole: "peer",
        researchIntent: "peer-cohort"
      }
    });
  });

  it("rejects target-only and undeclared peer research plans", () => {
    const targetOnlyPlan = {
      schemaVersion: "trace.research-plan.v1",
      sources: [
        {
          id: "target-announcement",
          kind: "document-url",
          url: "https://company.example/announcement",
          sourceClass: "company-primary",
          subjectRole: "target"
        }
      ]
    };

    expect(() =>
      traceResearchPlanSchema.parse(targetOnlyPlan)
    ).toThrow("explicit peer-market-position source");

    expect(() =>
      traceResearchPlanSchema.parse({
        ...targetOnlyPlan,
        sources: [
          {
            ...targetOnlyPlan.sources[0],
            subjectRole: "peer"
          }
        ]
      })
    ).toThrow("explicit peer-market-position source");

    expect(() =>
      traceResearchPlanSchema.parse({
        ...targetOnlyPlan,
        sources: [
          {
            ...targetOnlyPlan.sources[0],
            subjectRole: "market",
            researchIntent: "target-gap"
          }
        ]
      })
    ).toThrow("explicit peer-market-position source");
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

    expect(() =>
      traceResearchPlanSchema.parse({
        schemaVersion: "trace.research-plan.v1",
        sources: [
          {
            id: "invalid-peer-target-role",
            kind: "document-url",
            url: "https://market.example/peer",
            sourceClass: "market-data",
            subjectRole: "target",
            researchIntent: "peer-market-position"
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
    ).toThrow("autonomousWeb or an explicit peer-market-position source");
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
