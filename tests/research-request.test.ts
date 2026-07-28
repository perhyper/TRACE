import { describe, expect, it } from "vitest";

import {
  buildPlannedResearchRuntime,
  traceResearchPlanSchema
} from "../src/research/request.js";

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
  });
});
