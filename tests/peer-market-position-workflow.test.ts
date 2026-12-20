import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { composeActiveAnswer } from "../src/answers/answer.js";
import {
  loadEvidenceBundleFromJsonFile,
  normalizeEvidenceBundle
} from "../src/providers/evidence-bundle.js";
import type {
  EvidenceBundle
} from "../src/providers/evidence-bundle.js";
import type {
  ResearchConnector,
  ResearchLoopPolicy,
  ResearchTask
} from "../src/research/contracts.js";
import {
  collectTraceMissingInformation,
  runAdaptiveTraceResearch
} from "../src/research/trace-runtime.js";
import {
  autonomousWebConfigSchema,
  braveWebSearchConnectorId,
  braveWebSearchQuerySchema,
  createAutonomousWebPlanner
} from "../src/research/web-planner.js";
import { runTraceAnalyzer } from "../src/runtime/analyzer.js";

const zapierFixturePath = fileURLToPath(
  new URL(
    "../fixtures/evidence/case-study/zapier-2021-evidence-bundle.json",
    import.meta.url
  )
);

describe("mandatory peer market-position workflow", () => {
  it("opens a peer gap without suppressing an already concluded target valuation", async () => {
    const analysis = runTraceAnalyzer(
      normalizeEvidenceBundle(await loadPeerWorkflowBundle())
    );
    const answer = composeActiveAnswer(analysis);

    expect(analysis.valuation.headlineValuation.status).toBe(
      "concluded"
    );
    expect(analysis.peerMarketPosition).toMatchObject({
      status: "insufficient",
      sourceCount: 1,
      basisCount: 1,
      coveredBases: ["market-multiple"]
    });
    const missingInformationIds =
      collectTraceMissingInformation(analysis).map(
        (missing) => missing.id
      );

    expect(missingInformationIds).toContain(
      "missing-peer-market-position"
    );
    expect(missingInformationIds).toContain(
      "missing-peer-cohort-prior"
    );
    expect(
      analysis.review.findings.find(
        (finding) =>
          finding.id === "review-peer-market-position"
      )
    ).toMatchObject({
      severity: "warning"
    });
    expect(answer.conclusions[0]).toMatchObject({
      support: "verified-range",
      field: "headline-valuation"
    });
    expect(answer.peerMarketPosition.status).toBe("insufficient");
    expect(
      answer.unresolvedValidationWarnings.filter(
        (warning) =>
          warning.findingId === "review-peer-market-position"
      )
    ).toHaveLength(1);
  });

  it("executes the peer search under the default budget even with higher-priority target gaps", async () => {
    const result = await runFailingWebResearch();
    const peerTasks = result.tasks.filter(
      (task) =>
        task.missingInformationId ===
        "missing-peer-market-position"
    );
    const cohortTasks = result.tasks.filter(
      (task) =>
        task.missingInformationId ===
        "missing-peer-cohort-prior"
    );

    expect(peerTasks.length).toBeGreaterThanOrEqual(1);
    expect(cohortTasks.length).toBeGreaterThanOrEqual(1);
    expect(
      braveWebSearchQuerySchema.parse(peerTasks[0]?.query).stage
    ).toBe("initial");
    expect(
      result.finalAnalysis.valuation.headlineValuation.status
    ).toBe("concluded");
  });

  it("changes peer direction twice, stops, and preserves the target answer after three failures", async () => {
    const result = await runFailingWebResearch({
      maxRounds: 3,
      maxTasks: 6,
      maxTasksPerRound: 2,
      maxRecoveriesPerMissingInformation: 2,
      maxBudgetUnits: 24,
      maxDocuments: 24,
      maxEvidenceRecords: 2_000,
      maxDurationMs: 60_000
    });
    const peerTasks = result.tasks.filter(
      (task) =>
        task.missingInformationId ===
        "missing-peer-market-position"
    );
    const answer = composeActiveAnswer(result.finalAnalysis);

    expect(
      peerTasks.map(
        (task) =>
          braveWebSearchQuerySchema.parse(task.query).stage
      )
    ).toEqual(["initial", "recovery-1", "recovery-2"]);
    expect(result.research.stopReason).toBe("max-rounds");
    expect(
      result.research.remainingMissingInformation.map(
        (missing) => missing.id
      )
    ).toContain("missing-peer-market-position");
    expect(
      result.finalAnalysis.valuation.headlineValuation.status
    ).toBe("concluded");
    expect(answer.status).toBe("answered");
    expect(answer.conclusions[0]).toMatchObject({
      support: "verified-range",
      field: "headline-valuation"
    });
    expect(answer.peerMarketPosition).toMatchObject({
      status: "insufficient"
    });
  });
});

async function runFailingWebResearch(
  policy?: ResearchLoopPolicy
) {
  const tasks: ResearchTask[] = [];
  const connector: ResearchConnector = {
    id: braveWebSearchConnectorId,
    sourceType: "web",
    execute: (task, context) => {
      tasks.push(task);

      return Promise.resolve({
        status: "failed",
        failure: {
          stage: "access",
          code: "no-results",
          note:
            "The deterministic test search returned no eligible result.",
          retryable: true,
          attemptedAt: context.now
        }
      });
    }
  };
  const research = await runAdaptiveTraceResearch({
    bundle: await loadPeerWorkflowBundle(),
    planner: createAutonomousWebPlanner(
      autonomousWebConfigSchema.parse({
        provider: "brave"
      })
    ),
    connectors: new Map([[connector.id, connector]]),
    ...(policy === undefined ? {} : { policy }),
    now: () => "2026-07-29T00:00:00Z"
  });

  return {
    ...research,
    tasks
  };
}

async function loadPeerWorkflowBundle(): Promise<EvidenceBundle> {
  const bundle = await loadEvidenceBundleFromJsonFile(
    zapierFixturePath
  );

  return {
    ...bundle,
    sourceRecords: [
      ...bundle.sourceRecords,
      {
        id: "test-zapier-company-product-profile",
        sourceUrl:
          "https://company.example/zapier-product-profile",
        sourceTitle: "Zapier product profile",
        retrievedDate: "2021-03-23",
        publishedDate: "2021-03-15",
        sourceClass: "company-primary",
        epistemicClass: "extracted",
        shortExcerpt:
          "Zapier, Inc. provides subscription automation software to customers.",
        observedFacts: [
          {
            id: "test-zapier-product-profile-fact",
            statement:
              "Zapier, Inc. provides subscription automation software to customers.",
            epistemicClass: "extracted",
            subjectRole: "target",
            researchIntent: "target-gap",
            value:
              "subscription automation software for customers"
          }
        ]
      }
    ]
  };
}
