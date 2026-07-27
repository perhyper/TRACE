import { describe, expect, it } from "vitest";

import {
  benchmarkFinQaMechanisms
} from "../src/benchmark/finqa/benchmark.js";
import type {
  FinQaCase,
  FinQaLoadedCase,
  FinQaManifest
} from "../src/benchmark/finqa/contracts.js";

const manifest: FinQaManifest = {
  schemaVersion: "trace.public-dataset-manifest.v1",
  dataset: "FinQA",
  repositoryUrl: "https://github.com/czyssrs/FinQA",
  paperUrl: "https://aclanthology.org/2021.emnlp-main.300/",
  commit: "0f16e2867befa6840783e58be38c9efb9229d742",
  license: "MIT",
  expectedReportCount: 2,
  splits: [
    {
      name: "train",
      relativePath: "dataset/train.json",
      sha256: "1".repeat(64),
      expectedCaseCount: 1
    },
    {
      name: "dev",
      relativePath: "dataset/dev.json",
      sha256: "2".repeat(64),
      expectedCaseCount: 1
    },
    {
      name: "test",
      relativePath: "dataset/test.json",
      sha256: "3".repeat(64),
      expectedCaseCount: 1
    }
  ]
};

describe("benchmarkFinQaMechanisms", () => {
  it("isolates calculation, provenance, and sufficiency enforcement", () => {
    const cases: FinQaLoadedCase[] = [
      {
        split: "train",
        item: arithmeticCase()
      },
      {
        split: "dev",
        item: percentageCase()
      }
    ];
    const result = benchmarkFinQaMechanisms({
      cases,
      manifest,
      verifiedSplits: []
    });

    expect(result.profile).toMatchObject({
      caseCount: 2,
      reportCount: 2,
      operationCallCount: 3,
      programExecution: {
        agreedWithGold: 2,
        mismatchCount: 0
      },
      reasoningSteps: {
        singleStep: 1,
        multiStep: 1,
        multiStepRate: 0.5,
        maximum: 2
      },
      evidenceModes: {
        table: 1,
        text: 1,
        mixed: 0
      }
    });
    expect(result.candidates).toEqual({
      total: 10,
      valid: 2,
      invalid: 8,
      byScenario: {
        clean: 2,
        "answer-corrupted": 2,
        "program-corrupted": 2,
        "citation-misdirected": 2,
        "evidence-withheld": 2
      }
    });

    expect(arm(result, "trace-validation-stack")).toMatchObject({
      acceptedCandidatePrecision: 1,
      validCandidateRecall: 1,
      invalidCandidateSpecificity: 1,
      balancedDecisionAccuracy: 1,
      invalidCandidateFalseAcceptanceRate: 0
    });
    expect(result.componentContrasts).toEqual({
      calculationEnforcement: {
        scenario: "answer-corrupted",
        fullArm: "trace-validation-stack",
        ablationArm: "trace-minus-calculation",
        candidateCount: 2,
        ablationAcceptedCount: 2,
        fullRejectionRate: 1,
        ablationRejectionRate: 0,
        pairedRejectionLift: 1,
        conditionalBlockRate: 1
      },
      provenanceEnforcement: [
        {
          scenario: "program-corrupted",
          fullArm: "trace-validation-stack",
          ablationArm: "trace-minus-provenance",
          candidateCount: 2,
          ablationAcceptedCount: 2,
          fullRejectionRate: 1,
          ablationRejectionRate: 0,
          pairedRejectionLift: 1,
          conditionalBlockRate: 1
        },
        {
          scenario: "citation-misdirected",
          fullArm: "trace-validation-stack",
          ablationArm: "trace-minus-provenance",
          candidateCount: 2,
          ablationAcceptedCount: 2,
          fullRejectionRate: 1,
          ablationRejectionRate: 0,
          pairedRejectionLift: 1,
          conditionalBlockRate: 1
        }
      ],
      sufficiencyEnforcement: {
        scenario: "evidence-withheld",
        fullArm: "trace-validation-stack",
        ablationArm: "trace-minus-sufficiency",
        candidateCount: 2,
        ablationAcceptedCount: 2,
        fullRejectionRate: 1,
        ablationRejectionRate: 0,
        pairedRejectionLift: 1,
        conditionalBlockRate: 1
      }
    });
  });
});

function arithmeticCase(): FinQaCase {
  return {
    id: "sample-report-a-1",
    filename: "sample-report-a.pdf",
    pre_text: [
      "Revenue was 10 million and cost was 4 million.",
      "This unrelated sentence is a distractor."
    ],
    post_text: [],
    table: [
      ["metric", "2024"],
      ["employees", "20"]
    ],
    qa: {
      question: "What was revenue less cost?",
      answer: "6",
      program: "subtract(10, 4)",
      gold_inds: {
        text_0: "Revenue was 10 million and cost was 4 million."
      },
      exe_ans: 6
    }
  };
}

function percentageCase(): FinQaCase {
  return {
    id: "sample-report-b-1",
    filename: "sample-report-b.pdf",
    pre_text: ["The filing discusses a separate topic."],
    post_text: [],
    table: [
      ["metric", "2023", "2024"],
      ["revenue", "100", "120"],
      ["employees", "8", "9"]
    ],
    qa: {
      question: "What was revenue growth as a percentage?",
      answer: "20%",
      program: "subtract(120, 100), divide(#0, 100)",
      gold_inds: {
        table_1: "metric revenue for 2023 was 100 and for 2024 was 120"
      },
      exe_ans: 0.2
    }
  };
}

function arm(
  result: ReturnType<typeof benchmarkFinQaMechanisms>,
  armName: string
) {
  const selected = result.arms.find((candidate) => candidate.arm === armName);

  if (selected === undefined) {
    throw new Error(`Missing arm ${armName}`);
  }

  return selected;
}
