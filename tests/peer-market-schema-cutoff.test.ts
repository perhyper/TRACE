import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { composeActiveAnswer } from "../src/answers/answer.js";
import {
  activeAnswerSchema,
  reportSchema
} from "../src/domain/schemas.js";
import type {
  ActiveAnswer,
  PeerMarketPosition,
  Report
} from "../src/domain/schemas.js";
import {
  loadEvidenceLedgerFromJsonFile
} from "../src/providers/evidence-bundle.js";
import { composeReport } from "../src/reports/report.js";
import { runTraceAnalyzer } from "../src/runtime/analyzer.js";

const zapierFixturePath = fileURLToPath(
  new URL(
    "../fixtures/evidence/case-study/zapier-2021-evidence-bundle.json",
    import.meta.url
  )
);

interface CutoffCase {
  readonly expectedPath: readonly (string | number)[];
  readonly mutate: (
    peerMarketPosition: PeerMarketPosition,
    futureDate: string
  ) => void;
}

const cutoffCases: readonly CutoffCase[] = [
  {
    expectedPath: [
      "peerMarketPosition",
      "observations",
      0,
      "publishedDate"
    ],
    mutate: (peerMarketPosition, futureDate) => {
      const observation = peerMarketPosition.observations[0];

      if (observation === undefined) {
        throw new Error("Expected a peer observation fixture");
      }

      observation.publishedDate = futureDate;
    }
  },
  {
    expectedPath: [
      "peerMarketPosition",
      "observations",
      0,
      "referenceDate"
    ],
    mutate: (peerMarketPosition, futureDate) => {
      const observation = peerMarketPosition.observations[0];

      if (observation === undefined) {
        throw new Error("Expected a peer observation fixture");
      }

      observation.referenceDate = futureDate;
    }
  },
  {
    expectedPath: [
      "peerMarketPosition",
      "metricAssessments",
      0,
      "target",
      "referenceDate"
    ],
    mutate: (peerMarketPosition, futureDate) => {
      const target =
        peerMarketPosition.metricAssessments[0]?.target;

      if (target === undefined) {
        throw new Error("Expected a peer target fixture");
      }

      target.referenceDate = futureDate;
    }
  }
];

describe("peer market-position serialization cutoff", () => {
  it("enforces the measurement date in report v2", async () => {
    const { report } = await buildSerializedDocuments();

    expect(reportSchema.parse(report)).toEqual(report);

    for (const cutoffCase of cutoffCases) {
      const candidate = structuredClone(report);

      cutoffCase.mutate(
        candidate.peerMarketPosition,
        dateAfter(candidate.measurementDate)
      );

      const result = reportSchema.safeParse(candidate);

      expect(result.success).toBe(false);

      if (result.success) {
        throw new Error("Expected report v2 to reject future peer evidence");
      }

      expect(result.error.issues.map((issue) => issue.path)).toContainEqual(
        cutoffCase.expectedPath
      );
    }
  });

  it("enforces the measurement date in answer v2", async () => {
    const { answer } = await buildSerializedDocuments();

    expect(activeAnswerSchema.parse(answer)).toEqual(answer);

    for (const cutoffCase of cutoffCases) {
      const candidate = structuredClone(answer);

      cutoffCase.mutate(
        candidate.peerMarketPosition,
        dateAfter(candidate.measurementDate)
      );

      const result = activeAnswerSchema.safeParse(candidate);

      expect(result.success).toBe(false);

      if (result.success) {
        throw new Error("Expected answer v2 to reject future peer evidence");
      }

      expect(result.error.issues.map((issue) => issue.path)).toContainEqual(
        cutoffCase.expectedPath
      );
    }
  });
});

async function buildSerializedDocuments(): Promise<{
  report: Report;
  answer: ActiveAnswer;
}> {
  const analysis = runTraceAnalyzer(
    await loadEvidenceLedgerFromJsonFile(zapierFixturePath)
  );
  const measurementDate = analysis.ledger.measurementDate;
  const report = composeReport({
    ...analysis,
    run: {
      runId: "run-peer-market-schema-cutoff",
      runtimeVersion: "test",
      command: "trace test peer-market-schema-cutoff",
      measurementDate,
      startedAt: "2026-07-29T00:00:00Z",
      warnings: []
    }
  });
  const answer = composeActiveAnswer(analysis);

  return {
    report: {
      ...report,
      peerMarketPosition: withTargetReference(
        report.peerMarketPosition,
        measurementDate
      )
    },
    answer: {
      ...answer,
      peerMarketPosition: withTargetReference(
        answer.peerMarketPosition,
        measurementDate
      )
    }
  };
}

function withTargetReference(
  peerMarketPosition: PeerMarketPosition,
  referenceDate: string
): PeerMarketPosition {
  const assessment = peerMarketPosition.metricAssessments[0];

  if (assessment === undefined) {
    throw new Error("Expected a peer metric assessment fixture");
  }

  return {
    ...peerMarketPosition,
    metricAssessments: peerMarketPosition.metricAssessments.map(
      (candidate, index) =>
        index === 0
          ? {
              ...candidate,
              target: {
                metric: candidate.metric,
                value: candidate.observedRange.low,
                normalizedValue: candidate.observedRange.low,
                ...(candidate.normalizedUnit === undefined
                  ? {}
                  : {
                      unit: candidate.normalizedUnit,
                      normalizedUnit: candidate.normalizedUnit
                    }),
                ...(candidate.comparisonQualifier === undefined
                  ? {}
                  : {
                      comparisonQualifier:
                        candidate.comparisonQualifier
                    }),
                evidenceIds: ["target-peer-cutoff-evidence"],
                factIds: ["target-peer-cutoff-fact"],
                referenceDate
              }
            }
          : candidate
    )
  };
}

function dateAfter(date: string): string {
  const followingDate = new Date(`${date}T00:00:00Z`);

  followingDate.setUTCDate(followingDate.getUTCDate() + 1);

  return followingDate.toISOString().slice(0, 10);
}
