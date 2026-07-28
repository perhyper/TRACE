import { createHash } from "node:crypto";

import { z } from "zod";

import type {
  FinQaAnswer,
  FinQaCase,
  FinQaLoadedCase,
  FinQaManifest
} from "./contracts.js";
import {
  executeFinQaProgram,
  finQaResultsEqual,
  parseFinQaProgram
} from "./program.js";

export const finQaOfficialSelectionSalt =
  "trace-finqa-official-v3-2026-07-28";
export const finQaOfficialSelectionMethod =
  "label-integrity-filter-then-salted-report-and-case-order-excluding-prior-reports-v1";
export const finQaOfficialLabelIntegrityVersion =
  "trace.finqa-official-label-integrity.v1";
export const finQaOfficialDirectPromptVersion =
  "trace.finqa-official.direct.v2";
export const finQaOfficialStructuredPromptVersion =
  "trace.finqa-official.structured.v2";

const finQaOfficialScorerVersion = "trace.finqa-official-scorer.v2";
const bootstrapResamples = 10_000;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const sha256Schema = z.string().regex(sha256Pattern);
const answerSchema = z.union([
  z.number(),
  z.enum(["yes", "no"]),
  z.null()
]);
const evidenceIdsSchema = z
  .array(z.string().trim().min(1))
  .superRefine((evidenceIds, context) => {
    if (new Set(evidenceIds).size !== evidenceIds.length) {
      context.addIssue({
        code: "custom",
        message: "FinQA evidence IDs must be unique"
      });
    }
  });

const directCandidateSchema = z
  .object({
    caseId: z.string().trim().min(1),
    abstain: z.boolean(),
    answer: answerSchema,
    confidence: z.number().min(0).max(1),
    evidenceIds: evidenceIdsSchema
  })
  .strict()
  .superRefine((candidate, context) => {
    if (candidate.abstain === (candidate.answer !== null)) {
      context.addIssue({
        code: "custom",
        path: ["answer"],
        message:
          "A FinQA direct candidate must provide an answer exactly when it does not abstain"
      });
    }
  });

const structuredCandidateSchema = z
  .object({
    caseId: z.string().trim().min(1),
    abstain: z.boolean(),
    answer: answerSchema,
    confidence: z.number().min(0).max(1),
    evidenceIds: evidenceIdsSchema,
    program: z.string().trim().min(1).nullable()
  })
  .strict()
  .superRefine((candidate, context) => {
    if (
      candidate.abstain ===
      (candidate.answer !== null && candidate.program !== null)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "A FinQA structured candidate must provide an answer and program exactly when it does not abstain"
      });
    }

    if (
      candidate.abstain &&
      (candidate.answer !== null || candidate.program !== null)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "An abstaining FinQA structured candidate must use null answer and program"
      });
    }
  });

const directBatchSchema = z
  .object({
    results: z.array(directCandidateSchema).min(1)
  })
  .strict();
const structuredBatchSchema = z
  .object({
    results: z.array(structuredCandidateSchema).min(1)
  })
  .strict();

export type FinQaOfficialDirectCandidate = z.infer<
  typeof directCandidateSchema
>;
export type FinQaOfficialStructuredCandidate = z.infer<
  typeof structuredCandidateSchema
>;

export type FinQaOfficialGenerationArm =
  | "direct-llm"
  | "structured-llm";

export interface FinQaOfficialGenerationFailure {
  readonly code: string;
  readonly message: string;
}

export interface FinQaOfficialUsage {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
}

export interface FinQaOfficialGenerationBatch {
  readonly arm: FinQaOfficialGenerationArm;
  readonly batchIndex: number;
  readonly caseIds: readonly string[];
  readonly promptSha256: string;
  readonly candidates: readonly (
    | FinQaOfficialDirectCandidate
    | FinQaOfficialStructuredCandidate
  )[];
  readonly failure: FinQaOfficialGenerationFailure | null;
  readonly usage: FinQaOfficialUsage;
  readonly startedAtUtc: string;
  readonly completedAtUtc: string;
  readonly durationMs: number;
  readonly toolInvocationCount: number;
  readonly eventTraceValidated: boolean;
  readonly eventTraceManifest: readonly {
    readonly eventType: string;
    readonly itemType: string | null;
  }[];
  readonly eventTraceSha256: string;
  readonly eventCount: number;
}

export interface FinQaOfficialWilsonInterval {
  readonly pointEstimate: number | null;
  readonly lower: number | null;
  readonly upper: number | null;
  readonly numerator: number;
  readonly denominator: number;
  readonly confidenceLevel: 0.95;
}

export type FinQaOfficialEvaluatedArm =
  | FinQaOfficialGenerationArm
  | "trace-validated"
  | "trace-minus-citation"
  | "trace-minus-execution"
  | "trace-minus-answer-consistency"
  | "trace-minus-provenance";

interface FinQaOfficialRiskCoveragePoint {
  readonly confidenceThreshold: number;
  readonly acceptedCount: number;
  readonly coverage: number;
  readonly risk: number;
}

interface FinQaOfficialEvidenceScores {
  readonly referenceDefinition:
    "gold-final-program-operand-units-with-alternative-source-ids";
  readonly evaluatedCaseCount: number;
  readonly macroPrecision: number;
  readonly macroRecall: number;
  readonly macroF1: number;
}

interface FinQaOfficialArmSummary {
  readonly arm: FinQaOfficialEvaluatedArm;
  readonly caseCount: number;
  readonly acceptedCount: number;
  readonly coverage: number;
  readonly correctAcceptedCount: number;
  readonly wrongAcceptedCount: number;
  readonly wrongAcceptedRate: number;
  readonly acceptedAnswerAccuracy: number | null;
  readonly acceptedAnswerRisk: number | null;
  readonly totalCorrectAnswerRate: number;
  readonly meanUtility: number;
  readonly totalUtility: number;
  readonly confidenceEvaluatedCount: number;
  readonly confidenceBrierScore: number | null;
  readonly confidenceEce10: number | null;
  readonly riskCoverageCurve: readonly FinQaOfficialRiskCoveragePoint[];
  readonly aurc: number | null;
  readonly aurcDefinition:
    "population-coverage-partial-right-step-with-confidence-ties";
  readonly evidenceIdRetrieval: FinQaOfficialEvidenceScores;
  readonly wilson95: {
    readonly coverage: FinQaOfficialWilsonInterval;
    readonly acceptedAnswerAccuracy: FinQaOfficialWilsonInterval;
    readonly acceptedAnswerRisk: FinQaOfficialWilsonInterval;
    readonly totalCorrectAnswerRate: FinQaOfficialWilsonInterval;
    readonly wrongAcceptedRate: FinQaOfficialWilsonInterval;
  };
}

export interface FinQaOfficialCandidateChecks {
  readonly citationIdsExist: boolean;
  readonly programParses: boolean;
  readonly programExecutes: boolean;
  readonly answerMatchesProgram: boolean;
  readonly answerConsistencyConditionallyEvaluated: boolean;
  readonly allNonconstantInputsLiterallySupported: boolean;
}

interface FinQaOfficialArmDecision {
  readonly arm: FinQaOfficialEvaluatedArm;
  readonly accepted: boolean;
  readonly answerCorrect: boolean;
  readonly utility: -1 | 0 | 1;
  readonly confidence: number;
  readonly synthesizedAbstention: boolean;
}

interface FinQaOfficialCaseResult {
  readonly caseId: string;
  readonly filename: string;
  readonly bootstrapClusterId: string;
  readonly goldAnswer: FinQaAnswer;
  readonly goldHumanDisplayAnswer: string;
  readonly goldLabelIntegrity: FinQaOfficialLabelIntegrityAudit;
  readonly goldEvidenceIds: readonly string[];
  readonly goldOperandEvidenceUnitCount: number;
  readonly directCandidate: FinQaOfficialDirectCandidate | null;
  readonly structuredCandidate: FinQaOfficialStructuredCandidate | null;
  readonly generationFailures: {
    readonly direct: FinQaOfficialGenerationFailure | null;
    readonly structured: FinQaOfficialGenerationFailure | null;
  };
  readonly checks: FinQaOfficialCandidateChecks;
  readonly evidenceIdScores: {
    readonly direct: {
      readonly precision: number;
      readonly recall: number;
      readonly f1: number;
    };
    readonly structured: {
      readonly precision: number;
      readonly recall: number;
      readonly f1: number;
    };
  };
  readonly decisions: readonly FinQaOfficialArmDecision[];
}

interface FinQaOfficialBootstrapInterval {
  readonly pointEstimate: number | null;
  readonly lower: number | null;
  readonly upper: number | null;
  readonly effectiveResamples: number;
  readonly beneficialDirection: "higher" | "lower";
  readonly probabilityTraceBetter: number | null;
  readonly probabilityTraceWorse: number | null;
  readonly probabilityTie: number | null;
}

interface FinQaOfficialBootstrapContrast {
  readonly comparator: "direct-llm" | "structured-llm";
  readonly target: "trace-validated";
  readonly deltaDefinition: "trace-minus-comparator";
  readonly intervals: {
    readonly acceptedAnswerAccuracy: FinQaOfficialBootstrapInterval;
    readonly coverage: FinQaOfficialBootstrapInterval;
    readonly totalCorrectAnswerRate: FinQaOfficialBootstrapInterval;
    readonly meanUtility: FinQaOfficialBootstrapInterval;
    readonly confidenceBrierScore: FinQaOfficialBootstrapInterval;
  };
}

interface FinQaOfficialGenerationSummary {
  readonly arm: FinQaOfficialGenerationArm;
  readonly batchCount: number;
  readonly caseCount: number;
  readonly failureBatchCount: number;
  readonly failureCaseCount: number;
  readonly failureRate: number;
  readonly failureRateWilson95: FinQaOfficialWilsonInterval;
  readonly totalUsage: FinQaOfficialUsage;
  readonly earliestStartedAtUtc: string | null;
  readonly latestCompletedAtUtc: string | null;
  readonly totalDurationMs: number;
  readonly observedToolInvocationCount: number;
  readonly unvalidatedFailureBatchCount: number;
}

interface FinQaOfficialCheckPassSummary {
  readonly check: keyof FinQaOfficialCandidateChecks;
  readonly passedCount: number;
  readonly caseCount: number;
  readonly passRate: number;
  readonly wilson95Descriptive: FinQaOfficialWilsonInterval;
}

interface FinQaOfficialAblationEffect {
  readonly ablationArm:
    | "trace-minus-citation"
    | "trace-minus-execution"
    | "trace-minus-answer-consistency"
    | "trace-minus-provenance";
  readonly removedRequirement:
    | "citation"
    | "execution"
    | "answer-consistency"
    | "provenance";
  readonly additionalAcceptedCount: number;
  readonly additionalCorrectAcceptedCount: number;
  readonly additionalWrongAcceptedCount: number;
  readonly coverageDeltaVsFullGate: number;
  readonly acceptedAnswerAccuracyDeltaVsFullGate: number | null;
  readonly meanUtilityDeltaVsFullGate: number;
}

export interface FinQaOfficialBenchmarkResult {
  readonly schemaVersion: "trace.finqa-official-internal.v1";
  readonly scorerVersion: typeof finQaOfficialScorerVersion;
  readonly evaluationStatus: "official-internal-public-non-locked";
  readonly benchmarkScope:
    "gold-hidden-objective-financial-calculation-and-provenance";
  readonly dataset: {
    readonly name: "FinQA";
    readonly repositoryUrl: string;
    readonly paperUrl: string;
    readonly commit: string;
    readonly license: "MIT";
    readonly publicLabelsAvailableUpstream: true;
    readonly modelTrainingContaminationUnknown: true;
    readonly unseenLockedTest: false;
  };
  readonly sampling: {
    readonly sourceSplit: "test";
    readonly salt: typeof finQaOfficialSelectionSalt;
    readonly method: typeof finQaOfficialSelectionMethod;
    readonly priorCaseIdCount: number;
    readonly actualCaseCount: number;
    readonly uniqueReportCount: number;
    readonly uniqueBootstrapClusterCount: number;
    readonly sampleCaseIds: readonly string[];
    readonly reportDisjoint: true;
  };
  readonly comparisonDesign: {
    readonly directAndStructuredCandidatesIndependent: true;
    readonly traceReusesExactStructuredCandidate: true;
    readonly ablationsReuseExactStructuredCandidate: true;
    readonly identicalRawSourcesAcrossGeneratorArms: true;
    readonly goldAnswersProgramsAndEvidenceHiddenFromPrompts: true;
    readonly generationFailuresScoredIntentionToTreat: true;
    readonly retriesPermitted: false;
    readonly successfulToolInvocationCount: 0;
    readonly failedBatchToolInvocationCountsRetained: true;
    readonly model: string;
    readonly codexCliVersion: string;
  };
  readonly goldOracleProperty: FinQaOfficialGoldOracleAudit;
  readonly generation: readonly FinQaOfficialGenerationSummary[];
  readonly arms: readonly FinQaOfficialArmSummary[];
  readonly validatorContrast: {
    readonly baseArm: "structured-llm";
    readonly validatedArm: "trace-validated";
    readonly wrongAcceptedCount: number;
    readonly wrongAcceptedBlockedCount: number;
    readonly wrongAnswerBlockRate: number | null;
    readonly correctAcceptedCount: number;
    readonly correctAcceptedRejectedCount: number;
    readonly correctAnswerFalseRefusalRate: number | null;
    readonly rejectedCount: number;
    readonly rejectedIncorrectCount: number;
    readonly rejectedIncorrectFraction: number | null;
    readonly selectivityRatio: number | null;
    readonly netWrongMinusCorrectRejections: number;
    readonly meanUtilityDelta: number;
    readonly wilson95: {
      readonly wrongAnswerBlockRate: FinQaOfficialWilsonInterval;
      readonly correctAnswerFalseRefusalRate: FinQaOfficialWilsonInterval;
      readonly rejectedIncorrectFraction: FinQaOfficialWilsonInterval;
    };
  };
  readonly structuredCheckSummary: {
    readonly denominatorDefinition:
      "all-registered-cases-intention-to-treat";
    readonly intervalInterpretation:
      "descriptive-unclustered-wilson-not-used-for-hypothesis-support";
    readonly checks: readonly FinQaOfficialCheckPassSummary[];
  };
  readonly ablationEffects: readonly FinQaOfficialAblationEffect[];
  readonly statisticalUncertainty: {
    readonly method:
      "paired-company-cluster-bootstrap-over-case-macro-statistics";
    readonly designUnit: "company-first-filename-segment";
    readonly confidenceLevel: 0.95;
    readonly resamples: 10_000;
    readonly clusterCount: number;
    readonly seedSha256: string;
    readonly contrasts: readonly FinQaOfficialBootstrapContrast[];
  };
  readonly batches: {
    readonly direct: readonly FinQaOfficialGenerationBatch[];
    readonly structured: readonly FinQaOfficialGenerationBatch[];
  };
  readonly cases: readonly FinQaOfficialCaseResult[];
  readonly interpretationBoundary: string;
}

export interface FinQaOfficialScoreOptions {
  readonly selectedCases: readonly FinQaLoadedCase[];
  readonly manifest: FinQaManifest;
  readonly directBatches: readonly FinQaOfficialGenerationBatch[];
  readonly structuredBatches: readonly FinQaOfficialGenerationBatch[];
  readonly model: string;
  readonly codexCliVersion: string;
  readonly priorCaseIds?: readonly string[];
  readonly bootstrapSeedSha256?: string;
}

export interface FinQaOfficialGoldOracleAudit {
  readonly caseCount: number;
  readonly sourceRenderingMismatchCount: number;
  readonly unsupportedOperandUnitCount: number;
  readonly fullGateAcceptedCount: number;
  readonly fullGateAcceptanceRate: number;
  readonly passed: boolean;
  readonly failures: readonly {
    readonly caseId: string;
    readonly sourceRenderingMismatchIds: readonly string[];
    readonly unsupportedOperandUnitCount: number;
    readonly checks: FinQaOfficialCandidateChecks;
  }[];
}

export const finQaOfficialDirectOutputJsonSchema = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          caseId: { type: "string", minLength: 1 },
          abstain: { type: "boolean" },
          answer: {
            anyOf: [
              { type: "number" },
              { type: "string", enum: ["yes", "no"] },
              { type: "null" }
            ]
          },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          evidenceIds: {
            type: "array",
            items: { type: "string", minLength: 1 },
            uniqueItems: true
          }
        },
        required: [
          "caseId",
          "abstain",
          "answer",
          "confidence",
          "evidenceIds"
        ],
        additionalProperties: false
      },
      minItems: 1
    }
  },
  required: ["results"],
  additionalProperties: false
} as const;

export const finQaOfficialStructuredOutputJsonSchema = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          caseId: { type: "string", minLength: 1 },
          abstain: { type: "boolean" },
          answer: {
            anyOf: [
              { type: "number" },
              { type: "string", enum: ["yes", "no"] },
              { type: "null" }
            ]
          },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          evidenceIds: {
            type: "array",
            items: { type: "string", minLength: 1 },
            uniqueItems: true
          },
          program: {
            anyOf: [{ type: "string", minLength: 1 }, { type: "null" }]
          }
        },
        required: [
          "caseId",
          "abstain",
          "answer",
          "confidence",
          "evidenceIds",
          "program"
        ],
        additionalProperties: false
      },
      minItems: 1
    }
  },
  required: ["results"],
  additionalProperties: false
} as const;

export function selectFinQaOfficialCases(
  cases: readonly FinQaLoadedCase[],
  priorCaseIds: readonly string[],
  requestedCaseCount = 120
): FinQaLoadedCase[] {
  if (!Number.isInteger(requestedCaseCount) || requestedCaseCount <= 0) {
    throw new Error(
      "FinQA official benchmark case count must be a positive integer"
    );
  }

  const caseById = new Map<string, FinQaLoadedCase>();

  for (const candidate of cases) {
    if (caseById.has(candidate.item.id)) {
      throw new Error(
        `FinQA official benchmark encountered duplicate case ID ${candidate.item.id}`
      );
    }

    caseById.set(candidate.item.id, candidate);
  }

  const excludedReports = new Set<string>();

  for (const priorCaseId of new Set(priorCaseIds)) {
    const priorCase = caseById.get(priorCaseId);

    if (priorCase === undefined) {
      throw new Error(
        `FinQA official benchmark cannot resolve prior case ID ${priorCaseId}`
      );
    }

    excludedReports.add(priorCase.item.filename);
  }

  const casesByReport = new Map<string, FinQaLoadedCase[]>();

  for (const candidate of cases) {
    if (
      candidate.split !== "test" ||
      excludedReports.has(candidate.item.filename) ||
      !auditFinQaOfficialLabelIntegrity(candidate.item).eligible
    ) {
      continue;
    }

    const reportCases = casesByReport.get(candidate.item.filename);

    if (reportCases === undefined) {
      casesByReport.set(candidate.item.filename, [candidate]);
    } else {
      reportCases.push(candidate);
    }
  }

  const selected = [...casesByReport.entries()]
    .sort(([leftFilename], [rightFilename]) =>
      compareSaltedHashes(
        `${finQaOfficialSelectionSalt}:report:${leftFilename}`,
        `${finQaOfficialSelectionSalt}:report:${rightFilename}`,
        leftFilename,
        rightFilename
      )
    )
    .slice(0, requestedCaseCount)
    .map(([, reportCases]) => {
      const selectedCase = [...reportCases].sort((left, right) =>
        compareSaltedHashes(
          `${finQaOfficialSelectionSalt}:case:${left.item.id}`,
          `${finQaOfficialSelectionSalt}:case:${right.item.id}`,
          left.item.id,
          right.item.id
        )
      )[0];

      if (selectedCase === undefined) {
        throw new Error(
          "FinQA official benchmark encountered an empty report group"
        );
      }

      return selectedCase;
    });

  if (selected.length !== requestedCaseCount) {
    throw new Error(
      `FinQA test split has only ${String(selected.length)} eligible report-disjoint cases for a requested official sample of ${String(requestedCaseCount)}`
    );
  }

  return selected;
}

export interface FinQaOfficialLabelIntegrityAudit {
  readonly version: typeof finQaOfficialLabelIntegrityVersion;
  readonly eligible: boolean;
  readonly reason:
    | "consistent"
    | "blank-human-answer"
    | "unsupported-human-answer-format"
    | "answer-type-mismatch"
    | "human-execution-label-mismatch";
  readonly acceptableNumericAnswers: readonly {
    readonly value: number;
    readonly tolerance: number;
  }[];
}

export interface FinQaOfficialLabelIntegritySummary {
  readonly version: typeof finQaOfficialLabelIntegrityVersion;
  readonly auditedCaseCount: number;
  readonly eligibleCaseCount: number;
  readonly excludedCaseCount: number;
  readonly reasonCounts: {
    readonly consistent: number;
    readonly blankHumanAnswer: number;
    readonly unsupportedHumanAnswerFormat: number;
    readonly answerTypeMismatch: number;
    readonly humanExecutionLabelMismatch: number;
  };
}

export function auditFinQaOfficialLabelIntegrity(
  item: FinQaCase
): FinQaOfficialLabelIntegrityAudit {
  const humanAnswer = item.qa.answer.trim();

  if (humanAnswer.length === 0) {
    return labelIntegrityFailure("blank-human-answer");
  }

  if (humanAnswer === "yes" || humanAnswer === "no") {
    return typeof item.qa.exe_ans === "string" &&
      humanAnswer === item.qa.exe_ans
      ? {
          version: finQaOfficialLabelIntegrityVersion,
          eligible: true,
          reason: "consistent",
          acceptableNumericAnswers: []
        }
      : labelIntegrityFailure("answer-type-mismatch");
  }

  if (typeof item.qa.exe_ans !== "number") {
    return labelIntegrityFailure("answer-type-mismatch");
  }
  const executableAnswer = item.qa.exe_ans;

  const parsed = parseHumanNumericAnswer(humanAnswer);

  if (parsed === undefined) {
    return labelIntegrityFailure(
      "unsupported-human-answer-format"
    );
  }

  const acceptableNumericAnswers = [
    {
      value: parsed.value,
      tolerance: parsed.tolerance
    },
    ...(parsed.isPercent
      ? [
          {
            value: parsed.value / 100,
            tolerance: parsed.tolerance / 100
          }
        ]
      : [])
  ];
  const consistent = acceptableNumericAnswers.some(
    ({ value, tolerance }) =>
      Math.abs(executableAnswer - value) <= tolerance + 1e-12
  );

  return consistent
    ? {
        version: finQaOfficialLabelIntegrityVersion,
        eligible: true,
        reason: "consistent",
        acceptableNumericAnswers
      }
    : {
        version: finQaOfficialLabelIntegrityVersion,
        eligible: false,
        reason: "human-execution-label-mismatch",
        acceptableNumericAnswers
      };
}

export function summarizeFinQaOfficialLabelIntegrity(
  cases: readonly FinQaLoadedCase[]
): FinQaOfficialLabelIntegritySummary {
  const counts = {
    consistent: 0,
    blankHumanAnswer: 0,
    unsupportedHumanAnswerFormat: 0,
    answerTypeMismatch: 0,
    humanExecutionLabelMismatch: 0
  };

  for (const { item } of cases) {
    switch (auditFinQaOfficialLabelIntegrity(item).reason) {
      case "consistent":
        counts.consistent += 1;
        break;
      case "blank-human-answer":
        counts.blankHumanAnswer += 1;
        break;
      case "unsupported-human-answer-format":
        counts.unsupportedHumanAnswerFormat += 1;
        break;
      case "answer-type-mismatch":
        counts.answerTypeMismatch += 1;
        break;
      case "human-execution-label-mismatch":
        counts.humanExecutionLabelMismatch += 1;
        break;
    }
  }

  const eligibleCaseCount = counts.consistent;

  return {
    version: finQaOfficialLabelIntegrityVersion,
    auditedCaseCount: cases.length,
    eligibleCaseCount,
    excludedCaseCount: cases.length - eligibleCaseCount,
    reasonCounts: counts
  };
}

export function renderFinQaOfficialDirectPrompt(
  cases: readonly FinQaLoadedCase[]
): string {
  return renderFinQaOfficialPrompt(
    finQaOfficialDirectPromptVersion,
    [
      "For each non-abstaining case, provide the final number or yes/no answer.",
      "Set confidence to your probability from 0 through 1 that the final answer is correct.",
      "Cite only the supplied evidence IDs actually used."
    ],
    cases
  );
}

export function renderFinQaOfficialStructuredPrompt(
  cases: readonly FinQaLoadedCase[]
): string {
  return renderFinQaOfficialPrompt(
    finQaOfficialStructuredPromptVersion,
    [
      "For each non-abstaining case, provide the final number or yes/no answer and an executable FinQA DSL program.",
      "Allowed operations are add, subtract, multiply, divide, exp, greater, table_max, table_min, table_sum, and table_average.",
      "Programs are comma-separated steps such as subtract(120, 100), divide(#0, const_100).",
      "The answer must equal the program result rounded to five decimal places.",
      "Set confidence to your probability from 0 through 1 that the final answer is correct.",
      "Cite only the supplied evidence IDs that directly or numerically support every nonconstant program input."
    ],
    cases
  );
}

export function parseFinQaOfficialDirectBatch(
  jsonText: string,
  expectedCaseIds: readonly string[]
): FinQaOfficialDirectCandidate[] {
  return orderParsedCandidates(
    directBatchSchema.parse(JSON.parse(jsonText) as unknown).results,
    expectedCaseIds,
    "direct"
  );
}

export function parseFinQaOfficialStructuredBatch(
  jsonText: string,
  expectedCaseIds: readonly string[]
): FinQaOfficialStructuredCandidate[] {
  return orderParsedCandidates(
    structuredBatchSchema.parse(JSON.parse(jsonText) as unknown).results,
    expectedCaseIds,
    "structured"
  );
}

export function scoreFinQaOfficialBenchmark(
  options: FinQaOfficialScoreOptions
): FinQaOfficialBenchmarkResult {
  validateScoreOptions(options);

  const directByCaseId = indexGenerationBatches(
    options.directBatches,
    "direct-llm",
    options.selectedCases
  );
  const structuredByCaseId = indexGenerationBatches(
    options.structuredBatches,
    "structured-llm",
    options.selectedCases
  );
  validateSameBatchSchedule(
    options.directBatches,
    options.structuredBatches
  );

  const cases = options.selectedCases.map(({ item }) =>
    scoreOfficialCase(
      item,
      requireGeneratedCase(directByCaseId, item.id, "direct-llm"),
      requireGeneratedCase(structuredByCaseId, item.id, "structured-llm")
    )
  );
  const arms = evaluatedArms.map((arm) => summarizeArm(cases, arm));
  const structuredDecisions = cases.map((item) => ({
    item,
    raw: requireDecision(item, "structured-llm"),
    validated: requireDecision(item, "trace-validated")
  }));
  const wrongAccepted = structuredDecisions.filter(
    ({ raw }) => raw.accepted && !raw.answerCorrect
  );
  const correctAccepted = structuredDecisions.filter(
    ({ raw }) => raw.accepted && raw.answerCorrect
  );
  const rejected = structuredDecisions.filter(
    ({ raw, validated }) => raw.accepted && !validated.accepted
  );
  const wrongBlocked = wrongAccepted.filter(
    ({ validated }) => !validated.accepted
  ).length;
  const correctRejected = correctAccepted.filter(
    ({ validated }) => !validated.accepted
  ).length;
  const rejectedIncorrect = rejected.filter(
    ({ raw }) => !raw.answerCorrect
  ).length;
  const wrongBlockRate = ratioOrNull(
    wrongBlocked,
    wrongAccepted.length
  );
  const correctFalseRefusalRate = ratioOrNull(
    correctRejected,
    correctAccepted.length
  );
  const bootstrapSeedSha256 =
    options.bootstrapSeedSha256 ??
    deriveBootstrapSeed(
      options.selectedCases,
      options.directBatches,
      options.structuredBatches
    );
  const priorCaseIds = options.priorCaseIds ?? [];
  const clusterCount = new Set(
    cases.map(({ bootstrapClusterId }) => bootstrapClusterId)
  ).size;
  const structuredSummary = requireArmSummary(
    arms,
    "structured-llm"
  );
  const traceSummary = requireArmSummary(arms, "trace-validated");

  return {
    schemaVersion: "trace.finqa-official-internal.v1",
    scorerVersion: finQaOfficialScorerVersion,
    evaluationStatus: "official-internal-public-non-locked",
    benchmarkScope:
      "gold-hidden-objective-financial-calculation-and-provenance",
    dataset: {
      name: "FinQA",
      repositoryUrl: options.manifest.repositoryUrl,
      paperUrl: options.manifest.paperUrl,
      commit: options.manifest.commit,
      license: options.manifest.license,
      publicLabelsAvailableUpstream: true,
      modelTrainingContaminationUnknown: true,
      unseenLockedTest: false
    },
    sampling: {
      sourceSplit: "test",
      salt: finQaOfficialSelectionSalt,
      method: finQaOfficialSelectionMethod,
      priorCaseIdCount: new Set(priorCaseIds).size,
      actualCaseCount: cases.length,
      uniqueReportCount: new Set(cases.map(({ filename }) => filename))
        .size,
      uniqueBootstrapClusterCount: clusterCount,
      sampleCaseIds: cases.map(({ caseId }) => caseId),
      reportDisjoint: true
    },
    comparisonDesign: {
      directAndStructuredCandidatesIndependent: true,
      traceReusesExactStructuredCandidate: true,
      ablationsReuseExactStructuredCandidate: true,
      identicalRawSourcesAcrossGeneratorArms: true,
      goldAnswersProgramsAndEvidenceHiddenFromPrompts: true,
      generationFailuresScoredIntentionToTreat: true,
      retriesPermitted: false,
      successfulToolInvocationCount: 0,
      failedBatchToolInvocationCountsRetained: true,
      model: options.model,
      codexCliVersion: options.codexCliVersion
    },
    goldOracleProperty: auditFinQaOfficialGoldOracle(
      options.selectedCases
    ),
    generation: [
      summarizeGeneration("direct-llm", options.directBatches),
      summarizeGeneration("structured-llm", options.structuredBatches)
    ],
    arms,
    validatorContrast: {
      baseArm: "structured-llm",
      validatedArm: "trace-validated",
      wrongAcceptedCount: wrongAccepted.length,
      wrongAcceptedBlockedCount: wrongBlocked,
      wrongAnswerBlockRate: wrongBlockRate,
      correctAcceptedCount: correctAccepted.length,
      correctAcceptedRejectedCount: correctRejected,
      correctAnswerFalseRefusalRate: correctFalseRefusalRate,
      rejectedCount: rejected.length,
      rejectedIncorrectCount: rejectedIncorrect,
      rejectedIncorrectFraction: ratioOrNull(
        rejectedIncorrect,
        rejected.length
      ),
      selectivityRatio: ratioOfNullableRates(
        wrongBlockRate,
        correctFalseRefusalRate
      ),
      netWrongMinusCorrectRejections:
        wrongBlocked - correctRejected,
      meanUtilityDelta: roundMetric(
        traceSummary.meanUtility - structuredSummary.meanUtility
      ),
      wilson95: {
        wrongAnswerBlockRate: wilson95(
          wrongBlocked,
          wrongAccepted.length
        ),
        correctAnswerFalseRefusalRate: wilson95(
          correctRejected,
          correctAccepted.length
        ),
        rejectedIncorrectFraction: wilson95(
          rejectedIncorrect,
          rejected.length
        )
      }
    },
    structuredCheckSummary: summarizeStructuredChecks(cases),
    ablationEffects: summarizeAblationEffects(cases, arms),
    statisticalUncertainty: pairedCompanyClusterBootstrap(
      cases,
      bootstrapSeedSha256
    ),
    batches: {
      direct: options.directBatches,
      structured: options.structuredBatches
    },
    cases,
    interpretationBoundary:
      "This TRACE official-internal track uses the public, non-locked FinQA test split. Gold answers, programs, and evidence labels are hidden from the prompts, but the labels are publicly available upstream and possible model-training contamination is unknown. Direct and structured generators receive identical raw sources; their candidates are independent. TRACE validation and each single-check ablation reuse the exact structured candidate, so those paired contrasts isolate deterministic acceptance checks. Explicit generation failures, including incomplete event lifecycles and observed tool-policy violations, are retained and scored intention-to-treat as abstention with zero utility; cases are never dropped or retried. Successful generations require a validated zero-tool event trace. The track estimates objective financial calculation, selective-answer calibration, citation-ID retrieval, and direct or normalized-numeric input provenance on this frozen sample. It does not establish performance on an unseen locked set, live retrieval, open-ended research, routing, valuation, or universal end-to-end superiority."
  };
}

const evaluatedArms = [
  "direct-llm",
  "structured-llm",
  "trace-validated",
  "trace-minus-citation",
  "trace-minus-execution",
  "trace-minus-answer-consistency",
  "trace-minus-provenance"
] as const satisfies readonly FinQaOfficialEvaluatedArm[];

type IndexedGeneratedCase = {
  readonly candidate:
    | FinQaOfficialDirectCandidate
    | FinQaOfficialStructuredCandidate
    | null;
  readonly failure: FinQaOfficialGenerationFailure | null;
};

function renderFinQaOfficialPrompt(
  promptVersion: string,
  armInstructions: readonly string[],
  cases: readonly FinQaLoadedCase[]
): string {
  if (cases.length === 0) {
    throw new Error("FinQA official prompt requires at least one case");
  }

  const payload = cases.map(({ item }) => ({
    caseId: item.id,
    question: item.qa.question,
    sources: [...buildFinQaOfficialRawSourceRegistry(item)].map(([id, text]) => ({
      id,
      text
    }))
  }));

  return [
    `Prompt version: ${promptVersion}`,
    "Do not use tools, files, external knowledge, or the internet.",
    "Answer every case only from the supplied raw sources.",
    "Return exactly one JSON result per case and preserve every caseId.",
    "Use abstain=true and answer=null when the sources cannot support an answer.",
    "For a numeric answer, return the raw arithmetic result rounded to five decimal places.",
    "Treat a percent literal such as 20% as 0.2; do not multiply a ratio by 100 unless the arithmetic itself requires that multiplication.",
    ...armInstructions,
    "Do not include prose or hidden reasoning.",
    "",
    JSON.stringify({ cases: payload })
  ].join("\n");
}

function orderParsedCandidates<T extends { readonly caseId: string }>(
  candidates: readonly T[],
  expectedCaseIds: readonly string[],
  armLabel: string
): T[] {
  if (
    expectedCaseIds.length === 0 ||
    new Set(expectedCaseIds).size !== expectedCaseIds.length
  ) {
    throw new Error(
      `FinQA official ${armLabel} batch expected case IDs must be nonempty and unique`
    );
  }

  const actualCaseIds = candidates.map(({ caseId }) => caseId);

  if (
    new Set(actualCaseIds).size !== actualCaseIds.length ||
    actualCaseIds.length !== expectedCaseIds.length ||
    [...actualCaseIds]
      .sort()
      .some(
        (caseId, index) =>
          caseId !== [...expectedCaseIds].sort()[index]
      )
  ) {
    throw new Error(
      `FinQA official ${armLabel} batch case IDs differ from the request`
    );
  }

  const byCaseId = new Map(
    candidates.map((candidate) => [candidate.caseId, candidate] as const)
  );

  return expectedCaseIds.map((caseId) => {
    const candidate = byCaseId.get(caseId);

    if (candidate === undefined) {
      throw new Error(
        `Missing FinQA official ${armLabel} candidate for ${caseId}`
      );
    }

    return candidate;
  });
}

function validateScoreOptions(options: FinQaOfficialScoreOptions): void {
  if (options.selectedCases.length === 0) {
    throw new Error("FinQA official benchmark requires at least one case");
  }

  if (options.model.trim().length === 0) {
    throw new Error("FinQA official benchmark model cannot be empty");
  }

  if (options.codexCliVersion.trim().length === 0) {
    throw new Error(
      "FinQA official benchmark Codex CLI version cannot be empty"
    );
  }

  if (
    options.bootstrapSeedSha256 !== undefined &&
    !sha256Pattern.test(options.bootstrapSeedSha256)
  ) {
    throw new Error(
      "FinQA official bootstrap seed must be a lowercase SHA-256 hash"
    );
  }

  const selectedCaseIds = options.selectedCases.map(
    ({ item }) => item.id
  );
  const filenames = options.selectedCases.map(({ item }) => item.filename);

  if (
    new Set(selectedCaseIds).size !== selectedCaseIds.length ||
    new Set(filenames).size !== filenames.length
  ) {
    throw new Error(
      "FinQA official benchmark requires case- and report-disjoint input"
    );
  }

  if (options.selectedCases.some(({ split }) => split !== "test")) {
    throw new Error(
      "FinQA official benchmark accepts only FinQA test cases"
    );
  }
}

function indexGenerationBatches(
  batches: readonly FinQaOfficialGenerationBatch[],
  expectedArm: FinQaOfficialGenerationArm,
  selectedCases: readonly FinQaLoadedCase[]
): ReadonlyMap<string, IndexedGeneratedCase> {
  if (batches.length === 0) {
    throw new Error(
      `FinQA official benchmark has no ${expectedArm} generation batches`
    );
  }

  const selectedById = new Map(
    selectedCases.map((item) => [item.item.id, item] as const)
  );
  const generatedById = new Map<string, IndexedGeneratedCase>();
  const batchIndexes = new Set<number>();

  for (const batch of batches) {
    validateFinQaOfficialGenerationBatch(batch, expectedArm);

    if (batchIndexes.has(batch.batchIndex)) {
      throw new Error(
        `Duplicate FinQA official ${expectedArm} batch index ${String(batch.batchIndex)}`
      );
    }
    batchIndexes.add(batch.batchIndex);

    const promptCases = batch.caseIds.map((caseId) => {
      const selected = selectedById.get(caseId);

      if (selected === undefined) {
        throw new Error(
          `Unexpected FinQA official ${expectedArm} case ${caseId}`
        );
      }

      return selected;
    });
    const expectedPrompt =
      expectedArm === "direct-llm"
        ? renderFinQaOfficialDirectPrompt(promptCases)
        : renderFinQaOfficialStructuredPrompt(promptCases);
    const expectedPromptSha256 = hashText(expectedPrompt);

    if (batch.promptSha256 !== expectedPromptSha256) {
      throw new Error(
        `FinQA official ${expectedArm} batch ${String(batch.batchIndex)} prompt SHA-256 mismatch`
      );
    }

    if (batch.failure === null) {
      const parsedCandidates =
        expectedArm === "direct-llm"
          ? batch.candidates.map((candidate) =>
              directCandidateSchema.parse(candidate)
            )
          : batch.candidates.map((candidate) =>
              structuredCandidateSchema.parse(candidate)
            );
      const ordered = orderParsedCandidates(
        parsedCandidates,
        batch.caseIds,
        expectedArm
      );

      for (const candidate of ordered) {
        if (generatedById.has(candidate.caseId)) {
          throw new Error(
            `FinQA official ${expectedArm} generated duplicate case ${candidate.caseId}`
          );
        }

        generatedById.set(candidate.caseId, {
          candidate,
          failure: null
        });
      }
    } else {
      if (batch.candidates.length !== 0) {
        throw new Error(
          `Failed FinQA official ${expectedArm} batch must not contain candidates`
        );
      }

      for (const caseId of batch.caseIds) {
        if (generatedById.has(caseId)) {
          throw new Error(
            `FinQA official ${expectedArm} failure repeats case ${caseId}`
          );
        }

        generatedById.set(caseId, {
          candidate: null,
          failure: batch.failure
        });
      }
    }
  }

  if (generatedById.size !== selectedCases.length) {
    throw new Error(
      `FinQA official ${expectedArm} batches must partition every selected case`
    );
  }

  return generatedById;
}

export function validateFinQaOfficialGenerationBatch(
  batch: FinQaOfficialGenerationBatch,
  expectedArm: FinQaOfficialGenerationArm
): void {
  if (batch.arm !== expectedArm) {
    throw new Error(
      `Expected FinQA official ${expectedArm} batch, received ${batch.arm}`
    );
  }

  if (
    !Number.isInteger(batch.batchIndex) ||
    batch.batchIndex <= 0 ||
    batch.caseIds.length === 0 ||
    new Set(batch.caseIds).size !== batch.caseIds.length
  ) {
    throw new Error(
      `FinQA official ${expectedArm} batch envelope is invalid`
    );
  }

  if (
    !sha256Schema.safeParse(batch.promptSha256).success ||
    !sha256Schema.safeParse(batch.eventTraceSha256).success
  ) {
    throw new Error(
      `FinQA official ${expectedArm} batch hashes must be lowercase SHA-256`
    );
  }

  const eventTraceManifest: unknown =
    batch.eventTraceManifest;

  if (
    !Array.isArray(eventTraceManifest) ||
    eventTraceManifest.length !== batch.eventCount ||
    eventTraceManifest.some(
      (entry: unknown) =>
        !isRecord(entry) ||
        typeof entry.eventType !== "string" ||
        entry.eventType.length === 0 ||
        (entry.itemType !== null &&
          typeof entry.itemType !== "string")
    )
  ) {
    throw new Error(
      `FinQA official ${expectedArm} normalized event manifest does not match its event count`
    );
  }

  if (
    !Number.isInteger(batch.toolInvocationCount) ||
    batch.toolInvocationCount < 0 ||
    !Number.isInteger(batch.eventCount) ||
    batch.eventCount < 0 ||
    !Number.isFinite(batch.durationMs) ||
    batch.durationMs < 0
  ) {
    throw new Error(
      `FinQA official ${expectedArm} batch did not satisfy isolated event-trace requirements`
    );
  }

  if (
    !isCanonicalUtcTimestamp(batch.startedAtUtc) ||
    !isCanonicalUtcTimestamp(batch.completedAtUtc) ||
    Date.parse(batch.completedAtUtc) < Date.parse(batch.startedAtUtc)
  ) {
    throw new Error(
      `FinQA official ${expectedArm} batch UTC interval is invalid`
    );
  }

  validateUsage(batch.usage, expectedArm);

  if (
    batch.failure !== null &&
    (batch.failure.code.trim().length === 0 ||
      batch.failure.message.trim().length === 0)
  ) {
    throw new Error(
      `FinQA official ${expectedArm} failure metadata cannot be empty`
    );
  }

  if (
    batch.failure === null &&
    (!batch.eventTraceValidated ||
      batch.eventCount === 0 ||
      batch.toolInvocationCount !== 0)
  ) {
    throw new Error(
      `Successful FinQA official ${expectedArm} batch requires a complete zero-tool event trace`
    );
  }
}

function validateUsage(
  usage: FinQaOfficialUsage,
  arm: FinQaOfficialGenerationArm
): void {
  if (
    Object.values(usage).some(
      (value) => !Number.isInteger(value) || value < 0
    )
  ) {
    throw new Error(
      `FinQA official ${arm} usage values must be nonnegative integers`
    );
  }
}

function validateSameBatchSchedule(
  directBatches: readonly FinQaOfficialGenerationBatch[],
  structuredBatches: readonly FinQaOfficialGenerationBatch[]
): void {
  const schedule = (
    batches: readonly FinQaOfficialGenerationBatch[]
  ): readonly string[] =>
    [...batches]
      .sort((left, right) => left.batchIndex - right.batchIndex)
      .map(
        ({ batchIndex, caseIds }) =>
          `${String(batchIndex)}:${JSON.stringify(caseIds)}`
      );
  const directSchedule = schedule(directBatches);
  const structuredSchedule = schedule(structuredBatches);

  if (
    directSchedule.length !== structuredSchedule.length ||
    directSchedule.some(
      (entry, index) => entry !== structuredSchedule[index]
    )
  ) {
    throw new Error(
      "FinQA official direct and structured arms must use the same frozen batch schedule"
    );
  }
}

function requireGeneratedCase(
  generatedById: ReadonlyMap<string, IndexedGeneratedCase>,
  caseId: string,
  arm: FinQaOfficialGenerationArm
): IndexedGeneratedCase {
  const generated = generatedById.get(caseId);

  if (generated === undefined) {
    throw new Error(
      `Missing FinQA official ${arm} outcome for ${caseId}`
    );
  }

  return generated;
}

function scoreOfficialCase(
  item: FinQaCase,
  directGenerated: IndexedGeneratedCase,
  structuredGenerated: IndexedGeneratedCase
): FinQaOfficialCaseResult {
  const directCandidate =
    directGenerated.candidate === null
      ? null
      : directCandidateSchema.parse(directGenerated.candidate);
  const structuredCandidate =
    structuredGenerated.candidate === null
      ? null
      : structuredCandidateSchema.parse(structuredGenerated.candidate);
  const directEvaluation =
    directCandidate ?? syntheticDirectAbstention(item.id);
  const structuredEvaluation =
    structuredCandidate ?? syntheticStructuredAbstention(item.id);
  const checks = evaluateStructuredChecks(item, structuredEvaluation);
  const directCorrect =
    !directEvaluation.abstain &&
    directEvaluation.answer !== null &&
    finQaOfficialAnswerMatchesGold(
      directEvaluation.answer,
      item
    );
  const structuredCorrect =
    !structuredEvaluation.abstain &&
    structuredEvaluation.answer !== null &&
    finQaOfficialAnswerMatchesGold(
      structuredEvaluation.answer,
      item
    );
  const goldEvidenceReference = buildGoldEvidenceReference(item);
  const directEvidence = scoreEvidenceIds(
    directEvaluation.evidenceIds,
    goldEvidenceReference
  );
  const structuredEvidence = scoreEvidenceIds(
    structuredEvaluation.evidenceIds,
    goldEvidenceReference
  );
  const decisions = evaluatedArms.map((arm) => {
    const isDirect = arm === "direct-llm";
    const candidate = isDirect
      ? directEvaluation
      : structuredEvaluation;
    const answerCorrect = isDirect
      ? directCorrect
      : structuredCorrect;
    const accepted = acceptedForArm(arm, candidate, checks);

    return {
      arm,
      accepted,
      answerCorrect,
      utility: accepted ? (answerCorrect ? 1 : -1) : 0,
      confidence: candidate.confidence,
      synthesizedAbstention: isDirect
        ? directCandidate === null
        : structuredCandidate === null
    } satisfies FinQaOfficialArmDecision;
  });

  return {
    caseId: item.id,
    filename: item.filename,
    bootstrapClusterId: bootstrapClusterId(item.filename),
    goldAnswer: item.qa.exe_ans,
    goldHumanDisplayAnswer: item.qa.answer,
    goldLabelIntegrity: auditFinQaOfficialLabelIntegrity(item),
    goldEvidenceIds: Object.keys(item.qa.gold_inds),
    goldOperandEvidenceUnitCount:
      goldEvidenceReference.units.length,
    directCandidate,
    structuredCandidate,
    generationFailures: {
      direct: directGenerated.failure,
      structured: structuredGenerated.failure
    },
    checks,
    evidenceIdScores: {
      direct: directEvidence,
      structured: structuredEvidence
    },
    decisions
  };
}

function syntheticDirectAbstention(
  caseId: string
): FinQaOfficialDirectCandidate {
  return {
    caseId,
    abstain: true,
    answer: null,
    confidence: 0,
    evidenceIds: []
  };
}

function syntheticStructuredAbstention(
  caseId: string
): FinQaOfficialStructuredCandidate {
  return {
    ...syntheticDirectAbstention(caseId),
    program: null
  };
}

function evaluateStructuredChecks(
  item: FinQaCase,
  candidate: FinQaOfficialStructuredCandidate
): FinQaOfficialCandidateChecks {
  const sourceRegistry = buildFinQaOfficialRawSourceRegistry(item);
  const citationIdsExist =
    candidate.evidenceIds.length > 0 &&
    candidate.evidenceIds.every((evidenceId) =>
      sourceRegistry.has(evidenceId)
    );
  let programParses = false;
  let programExecutes = false;
  let answerMatchesProgram = false;
  let answerConsistencyConditionallyEvaluated = false;
  let allNonconstantInputsLiterallySupported = false;

  if (
    !candidate.abstain &&
    candidate.program !== null &&
    candidate.answer !== null
  ) {
    try {
      const parsed = parseFinQaProgram(candidate.program);
      programParses = true;
      allNonconstantInputsLiterallySupported =
        finalProgramProvenanceSupported({
          item,
          program: parsed,
          citedEvidenceIds: candidate.evidenceIds,
          sourceRegistry
        });

      try {
        const executed = executeFinQaProgram(parsed, item.table);
        programExecutes = true;
        answerConsistencyConditionallyEvaluated = true;
        answerMatchesProgram = finQaResultsEqual(
          executed,
          candidate.answer
        );
      } catch {
        programExecutes = false;
      }
    } catch {
      programParses = false;
      answerMatchesProgram = false;
    }
  } else {
    answerMatchesProgram = false;
  }

  return {
    citationIdsExist,
    programParses,
    programExecutes,
    answerMatchesProgram,
    answerConsistencyConditionallyEvaluated,
    allNonconstantInputsLiterallySupported
  };
}

function acceptedForArm(
  arm: FinQaOfficialEvaluatedArm,
  candidate:
    | FinQaOfficialDirectCandidate
    | FinQaOfficialStructuredCandidate,
  checks: FinQaOfficialCandidateChecks
): boolean {
  if (candidate.abstain) {
    return false;
  }

  if (arm === "direct-llm" || arm === "structured-llm") {
    return true;
  }

  const requiredChecks = {
    citation: checks.citationIdsExist,
    execution: checks.programExecutes,
    answerConsistency: checks.answerMatchesProgram,
    provenance: checks.allNonconstantInputsLiterallySupported
  };

  return (
    (arm === "trace-minus-citation" ||
      requiredChecks.citation) &&
    (arm === "trace-minus-execution" ||
      requiredChecks.execution) &&
    (arm === "trace-minus-answer-consistency" ||
      requiredChecks.answerConsistency) &&
    (arm === "trace-minus-provenance" ||
      requiredChecks.provenance)
  );
}

function summarizeArm(
  cases: readonly FinQaOfficialCaseResult[],
  arm: FinQaOfficialEvaluatedArm
): FinQaOfficialArmSummary {
  const evaluated = cases.map((item) => ({
    item,
    decision: requireDecision(item, arm)
  }));
  const accepted = evaluated.filter(
    ({ decision }) => decision.accepted
  );
  const correctAccepted = accepted.filter(
    ({ decision }) => decision.answerCorrect
  );
  const wrongAcceptedCount =
    accepted.length - correctAccepted.length;
  const acceptedAccuracy = ratioOrNull(
    correctAccepted.length,
    accepted.length
  );
  const acceptedRisk = ratioOrNull(
    wrongAcceptedCount,
    accepted.length
  );
  const evidenceScores = accepted.map(({ item }) =>
    arm === "direct-llm"
      ? item.evidenceIdScores.direct
      : item.evidenceIdScores.structured
  );
  const confidenceOutcomes = accepted.map(({ item, decision }) => ({
    caseId: item.caseId,
    confidence: decision.confidence,
    correct: decision.answerCorrect
  }));
  const riskCoverage = calculateRiskCoverage(
    confidenceOutcomes,
    cases.length
  );
  const totalUtility = accepted.reduce(
    (total, { decision }) => total + decision.utility,
    0
  );

  return {
    arm,
    caseCount: cases.length,
    acceptedCount: accepted.length,
    coverage: ratioOrZero(accepted.length, cases.length),
    correctAcceptedCount: correctAccepted.length,
    wrongAcceptedCount,
    wrongAcceptedRate: ratioOrZero(
      wrongAcceptedCount,
      cases.length
    ),
    acceptedAnswerAccuracy: acceptedAccuracy,
    acceptedAnswerRisk: acceptedRisk,
    totalCorrectAnswerRate: ratioOrZero(
      correctAccepted.length,
      cases.length
    ),
    meanUtility: roundMetric(totalUtility / cases.length),
    totalUtility,
    confidenceEvaluatedCount: confidenceOutcomes.length,
    confidenceBrierScore: calculateBrier(confidenceOutcomes),
    confidenceEce10: calculateEce10(confidenceOutcomes),
    riskCoverageCurve: riskCoverage.curve,
    aurc: riskCoverage.aurc,
    aurcDefinition:
      "population-coverage-partial-right-step-with-confidence-ties",
    evidenceIdRetrieval: {
      referenceDefinition:
        "gold-final-program-operand-units-with-alternative-source-ids",
      evaluatedCaseCount: evidenceScores.length,
      macroPrecision: mean(
        evidenceScores.map(({ precision }) => precision)
      ),
      macroRecall: mean(evidenceScores.map(({ recall }) => recall)),
      macroF1: mean(evidenceScores.map(({ f1 }) => f1))
    },
    wilson95: {
      coverage: wilson95(accepted.length, cases.length),
      acceptedAnswerAccuracy: wilson95(
        correctAccepted.length,
        accepted.length
      ),
      acceptedAnswerRisk: wilson95(
        wrongAcceptedCount,
        accepted.length
      ),
      totalCorrectAnswerRate: wilson95(
        correctAccepted.length,
        cases.length
      ),
      wrongAcceptedRate: wilson95(
        wrongAcceptedCount,
        cases.length
      )
    }
  };
}

function summarizeStructuredChecks(
  cases: readonly FinQaOfficialCaseResult[]
): FinQaOfficialBenchmarkResult["structuredCheckSummary"] {
  const checkNames = [
    "citationIdsExist",
    "programParses",
    "programExecutes",
    "answerMatchesProgram",
    "answerConsistencyConditionallyEvaluated",
    "allNonconstantInputsLiterallySupported"
  ] as const satisfies readonly (keyof FinQaOfficialCandidateChecks)[];

  return {
    denominatorDefinition:
      "all-registered-cases-intention-to-treat",
    intervalInterpretation:
      "descriptive-unclustered-wilson-not-used-for-hypothesis-support",
    checks: checkNames.map((check) => {
      const passedCount = cases.filter(
        ({ checks }) => checks[check]
      ).length;

      return {
        check,
        passedCount,
        caseCount: cases.length,
        passRate: ratioOrZero(passedCount, cases.length),
        wilson95Descriptive: wilson95(
          passedCount,
          cases.length
        )
      };
    })
  };
}

function summarizeAblationEffects(
  cases: readonly FinQaOfficialCaseResult[],
  arms: readonly FinQaOfficialArmSummary[]
): readonly FinQaOfficialAblationEffect[] {
  const fullSummary = requireArmSummary(arms, "trace-validated");
  const ablations = [
    ["trace-minus-citation", "citation"],
    ["trace-minus-execution", "execution"],
    [
      "trace-minus-answer-consistency",
      "answer-consistency"
    ],
    ["trace-minus-provenance", "provenance"]
  ] as const satisfies readonly [
    FinQaOfficialAblationEffect["ablationArm"],
    FinQaOfficialAblationEffect["removedRequirement"]
  ][];

  return ablations.map(([ablationArm, removedRequirement]) => {
    const ablationSummary = requireArmSummary(arms, ablationArm);
    const newlyAccepted = cases.filter((item) => {
      const full = requireDecision(item, "trace-validated");
      const ablation = requireDecision(item, ablationArm);

      return !full.accepted && ablation.accepted;
    });
    const additionalCorrectAcceptedCount = newlyAccepted.filter(
      (item) => requireDecision(item, ablationArm).answerCorrect
    ).length;

    return {
      ablationArm,
      removedRequirement,
      additionalAcceptedCount: newlyAccepted.length,
      additionalCorrectAcceptedCount,
      additionalWrongAcceptedCount:
        newlyAccepted.length - additionalCorrectAcceptedCount,
      coverageDeltaVsFullGate: roundMetric(
        ablationSummary.coverage - fullSummary.coverage
      ),
      acceptedAnswerAccuracyDeltaVsFullGate: subtractNullable(
        ablationSummary.acceptedAnswerAccuracy,
        fullSummary.acceptedAnswerAccuracy
      ),
      meanUtilityDeltaVsFullGate: roundMetric(
        ablationSummary.meanUtility - fullSummary.meanUtility
      )
    };
  });
}

function requireDecision(
  item: FinQaOfficialCaseResult,
  arm: FinQaOfficialEvaluatedArm
): FinQaOfficialArmDecision {
  const decision = item.decisions.find(
    (candidate) => candidate.arm === arm
  );

  if (decision === undefined) {
    throw new Error(
      `Missing FinQA official ${arm} decision for ${item.caseId}`
    );
  }

  return decision;
}

function requireArmSummary(
  summaries: readonly FinQaOfficialArmSummary[],
  arm: FinQaOfficialEvaluatedArm
): FinQaOfficialArmSummary {
  const summary = summaries.find((candidate) => candidate.arm === arm);

  if (summary === undefined) {
    throw new Error(`Missing FinQA official ${arm} arm summary`);
  }

  return summary;
}

function calculateBrier(
  outcomes: readonly {
    readonly confidence: number;
    readonly correct: boolean;
  }[]
): number | null {
  if (outcomes.length === 0) {
    return null;
  }

  return roundMetric(
    outcomes.reduce(
      (total, { confidence, correct }) =>
        total + (confidence - (correct ? 1 : 0)) ** 2,
      0
    ) / outcomes.length
  );
}

function calculateEce10(
  outcomes: readonly {
    readonly confidence: number;
    readonly correct: boolean;
  }[]
): number | null {
  if (outcomes.length === 0) {
    return null;
  }

  const bins = Array.from(
    { length: 10 },
    () => [] as typeof outcomes[number][]
  );

  for (const outcome of outcomes) {
    const index = Math.min(
      9,
      Math.floor(outcome.confidence * 10)
    );
    bins[index]?.push(outcome);
  }

  const ece = bins.reduce((total, bin) => {
    if (bin.length === 0) {
      return total;
    }

    const averageConfidence = mean(
      bin.map(({ confidence }) => confidence)
    );
    const accuracy = ratioOrZero(
      bin.filter(({ correct }) => correct).length,
      bin.length
    );

    return (
      total +
      (bin.length / outcomes.length) *
        Math.abs(averageConfidence - accuracy)
    );
  }, 0);

  return roundMetric(ece);
}

function calculateRiskCoverage(
  outcomes: readonly {
    readonly caseId: string;
    readonly confidence: number;
    readonly correct: boolean;
  }[],
  totalCaseCount: number
): {
  readonly curve: readonly FinQaOfficialRiskCoveragePoint[];
  readonly aurc: number | null;
} {
  if (outcomes.length === 0) {
    return {
      curve: [],
      aurc: null
    };
  }

  const sorted = [...outcomes].sort(
    (left, right) =>
      right.confidence - left.confidence ||
      compareStrings(left.caseId, right.caseId)
  );
  const curve: FinQaOfficialRiskCoveragePoint[] = [];
  let acceptedCount = 0;
  let wrongCount = 0;
  let partialArea = 0;
  let cursor = 0;

  while (cursor < sorted.length) {
    const confidence = sorted[cursor]?.confidence;

    if (confidence === undefined) {
      throw new Error(
        "FinQA official risk-coverage cursor is out of range"
      );
    }

    let groupSize = 0;
    let groupWrong = 0;

    while (
      cursor < sorted.length &&
      sorted[cursor]?.confidence === confidence
    ) {
      groupSize += 1;
      if (sorted[cursor]?.correct === false) {
        groupWrong += 1;
      }
      cursor += 1;
    }

    acceptedCount += groupSize;
    wrongCount += groupWrong;
    const risk = wrongCount / acceptedCount;
    partialArea +=
      (groupSize / totalCaseCount) * risk;
    curve.push({
      confidenceThreshold: confidence,
      acceptedCount,
      coverage: roundMetric(acceptedCount / totalCaseCount),
      risk: roundMetric(risk)
    });
  }

  return {
    curve,
    aurc: roundMetric(partialArea)
  };
}

function pairedCompanyClusterBootstrap(
  cases: readonly FinQaOfficialCaseResult[],
  seedSha256: string
): FinQaOfficialBenchmarkResult["statisticalUncertainty"] {
  const casesByCluster = new Map<string, FinQaOfficialCaseResult[]>();

  for (const item of cases) {
    const cluster = casesByCluster.get(item.bootstrapClusterId);

    if (cluster === undefined) {
      casesByCluster.set(item.bootstrapClusterId, [item]);
    } else {
      cluster.push(item);
    }
  }

  const clusters = [...casesByCluster.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([, cluster]) => cluster);

  if (clusters.length === 0) {
    throw new Error(
      "FinQA official bootstrap requires at least one company cluster"
    );
  }

  const pointSummaries = new Map(
    (
      [
        "direct-llm",
        "structured-llm",
        "trace-validated"
      ] as const
    ).map((arm) => [arm, summarizeArm(cases, arm)] as const)
  );
  const comparators = [
    "direct-llm",
    "structured-llm"
  ] as const;
  const samplesByComparator = new Map<
    (typeof comparators)[number],
    Record<BootstrapMetric, number[]>
  >(
    comparators.map((comparator) => [
      comparator,
      emptyBootstrapSamples()
    ])
  );
  const random = mulberry32(
    Number.parseInt(seedSha256.slice(0, 8), 16)
  );

  for (let iteration = 0; iteration < bootstrapResamples; iteration += 1) {
    const sample: FinQaOfficialCaseResult[] = [];

    for (let index = 0; index < clusters.length; index += 1) {
      const cluster =
        clusters[Math.floor(random() * clusters.length)];

      if (cluster === undefined) {
        throw new Error(
          "FinQA official bootstrap selected an unavailable cluster"
        );
      }

      sample.push(...cluster);
    }

    const traceSummary = summarizeArm(sample, "trace-validated");

    for (const comparator of comparators) {
      const comparatorSummary = summarizeArm(sample, comparator);
      const accumulator = samplesByComparator.get(comparator);

      if (accumulator === undefined) {
        throw new Error(
          `Missing FinQA official bootstrap accumulator for ${comparator}`
        );
      }

      pushNullableDelta(
        accumulator.acceptedAnswerAccuracy,
        traceSummary.acceptedAnswerAccuracy,
        comparatorSummary.acceptedAnswerAccuracy
      );
      accumulator.coverage.push(
        traceSummary.coverage - comparatorSummary.coverage
      );
      accumulator.totalCorrectAnswerRate.push(
        traceSummary.totalCorrectAnswerRate -
          comparatorSummary.totalCorrectAnswerRate
      );
      accumulator.meanUtility.push(
        traceSummary.meanUtility - comparatorSummary.meanUtility
      );
      pushNullableDelta(
        accumulator.confidenceBrierScore,
        traceSummary.confidenceBrierScore,
        comparatorSummary.confidenceBrierScore
      );
    }
  }

  const tracePoint = pointSummaries.get("trace-validated");

  if (tracePoint === undefined) {
    throw new Error(
      "Missing FinQA official TRACE point summary"
    );
  }

  return {
    method:
      "paired-company-cluster-bootstrap-over-case-macro-statistics",
    designUnit: "company-first-filename-segment",
    confidenceLevel: 0.95,
    resamples: bootstrapResamples,
    clusterCount: clusters.length,
    seedSha256,
    contrasts: comparators.map((comparator) => {
      const comparatorPoint = pointSummaries.get(comparator);
      const samples = samplesByComparator.get(comparator);

      if (comparatorPoint === undefined || samples === undefined) {
        throw new Error(
          `Missing FinQA official point estimate for ${comparator}`
        );
      }

      return {
        comparator,
        target: "trace-validated",
        deltaDefinition: "trace-minus-comparator",
        intervals: {
          acceptedAnswerAccuracy: bootstrapInterval(
            samples.acceptedAnswerAccuracy,
            subtractNullable(
              tracePoint.acceptedAnswerAccuracy,
              comparatorPoint.acceptedAnswerAccuracy
            ),
            "higher"
          ),
          coverage: bootstrapInterval(
            samples.coverage,
            tracePoint.coverage - comparatorPoint.coverage,
            "higher"
          ),
          totalCorrectAnswerRate: bootstrapInterval(
            samples.totalCorrectAnswerRate,
            tracePoint.totalCorrectAnswerRate -
              comparatorPoint.totalCorrectAnswerRate,
            "higher"
          ),
          meanUtility: bootstrapInterval(
            samples.meanUtility,
            tracePoint.meanUtility - comparatorPoint.meanUtility,
            "higher"
          ),
          confidenceBrierScore: bootstrapInterval(
            samples.confidenceBrierScore,
            subtractNullable(
              tracePoint.confidenceBrierScore,
              comparatorPoint.confidenceBrierScore
            ),
            "lower"
          )
        }
      };
    })
  };
}

type BootstrapMetric =
  | "acceptedAnswerAccuracy"
  | "coverage"
  | "totalCorrectAnswerRate"
  | "meanUtility"
  | "confidenceBrierScore";

function emptyBootstrapSamples(): Record<BootstrapMetric, number[]> {
  return {
    acceptedAnswerAccuracy: [],
    coverage: [],
    totalCorrectAnswerRate: [],
    meanUtility: [],
    confidenceBrierScore: []
  };
}

function pushNullableDelta(
  accumulator: number[],
  target: number | null,
  comparator: number | null
): void {
  if (target !== null && comparator !== null) {
    accumulator.push(target - comparator);
  }
}

function bootstrapInterval(
  samples: readonly number[],
  pointEstimate: number | null,
  beneficialDirection: "higher" | "lower"
): FinQaOfficialBootstrapInterval {
  if (samples.length === 0 || pointEstimate === null) {
    return {
      pointEstimate,
      lower: null,
      upper: null,
      effectiveResamples: samples.length,
      beneficialDirection,
      probabilityTraceBetter: null,
      probabilityTraceWorse: null,
      probabilityTie: null
    };
  }

  const sorted = [...samples].sort((left, right) => left - right);
  const positive = samples.filter((value) => value > 0).length;
  const negative = samples.filter((value) => value < 0).length;
  const ties = samples.length - positive - negative;
  const better =
    beneficialDirection === "higher" ? positive : negative;
  const worse =
    beneficialDirection === "higher" ? negative : positive;

  return {
    pointEstimate: roundMetric(pointEstimate),
    lower: quantile(sorted, 0.025),
    upper: quantile(sorted, 0.975),
    effectiveResamples: samples.length,
    beneficialDirection,
    probabilityTraceBetter: roundMetric(better / samples.length),
    probabilityTraceWorse: roundMetric(worse / samples.length),
    probabilityTie: roundMetric(ties / samples.length)
  };
}

function quantile(
  sorted: readonly number[],
  probability: number
): number {
  const position = (sorted.length - 1) * probability;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const lower = sorted[lowerIndex];
  const upper = sorted[upperIndex];

  if (lower === undefined || upper === undefined) {
    throw new Error(
      "Cannot calculate FinQA official bootstrap quantile"
    );
  }

  if (lowerIndex === upperIndex) {
    return roundMetric(lower);
  }

  return roundMetric(
    lower + (upper - lower) * (position - lowerIndex)
  );
}

function summarizeGeneration(
  arm: FinQaOfficialGenerationArm,
  batches: readonly FinQaOfficialGenerationBatch[]
): FinQaOfficialGenerationSummary {
  const failed = batches.filter(({ failure }) => failure !== null);
  const failureCaseCount = failed.reduce(
    (total, { caseIds }) => total + caseIds.length,
    0
  );
  const caseCount = batches.reduce(
    (total, { caseIds }) => total + caseIds.length,
    0
  );
  const startedAtUtc = batches
    .map(({ startedAtUtc: value }) => value)
    .sort();
  const completedAtUtc = batches
    .map(({ completedAtUtc: value }) => value)
    .sort();

  return {
    arm,
    batchCount: batches.length,
    caseCount,
    failureBatchCount: failed.length,
    failureCaseCount,
    failureRate: ratioOrZero(failureCaseCount, caseCount),
    failureRateWilson95: wilson95(failureCaseCount, caseCount),
    totalUsage: batches.reduce(
      (total, { usage }) => ({
        inputTokens: total.inputTokens + usage.inputTokens,
        cachedInputTokens:
          total.cachedInputTokens + usage.cachedInputTokens,
        outputTokens: total.outputTokens + usage.outputTokens,
        reasoningOutputTokens:
          total.reasoningOutputTokens + usage.reasoningOutputTokens
      }),
      {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0
      }
    ),
    earliestStartedAtUtc: startedAtUtc[0] ?? null,
    latestCompletedAtUtc:
      completedAtUtc[completedAtUtc.length - 1] ?? null,
    totalDurationMs: roundMetric(
      batches.reduce(
        (total, { durationMs }) => total + durationMs,
        0
      )
    ),
    observedToolInvocationCount: batches.reduce(
      (total, { toolInvocationCount }) =>
        total + toolInvocationCount,
      0
    ),
    unvalidatedFailureBatchCount: failed.filter(
      ({ eventTraceValidated }) => !eventTraceValidated
    ).length
  };
}

export function buildFinQaOfficialRawSourceRegistry(
  item: FinQaCase
): ReadonlyMap<string, string> {
  const sources = new Map<string, string>();

  for (const [index, text] of [
    ...item.pre_text,
    ...item.post_text
  ].entries()) {
    sources.set(`text_${String(index)}`, text);
  }

  const header = item.table[0] ?? [];

  for (const [index, row] of item.table.entries()) {
    sources.set(
      `table_${String(index)}`,
      renderFinQaOfficialTableRow(header, row)
    );
  }

  return sources;
}

export function renderFinQaOfficialTableRow(
  header: readonly string[],
  row: readonly string[]
): string {
  const parts: string[] = [];
  const headerLabel = header[0];
  const rowLabel = row[0] ?? "";

  if (headerLabel !== undefined && headerLabel.length > 0) {
    parts.push(headerLabel);
  }

  for (
    let index = 1;
    index < Math.min(header.length, row.length);
    index += 1
  ) {
    parts.push(
      `the ${rowLabel} of ${header[index] ?? ""} is ${row[index] ?? ""} ;`
    );
  }

  return parts
    .join(" ")
    .split(" ")
    .filter((part) => part.length > 0)
    .join(" ")
    .trim();
}

function literalSourceSupport(
  argument: string,
  citedText: string
): boolean {
  const numericArgument = parseComparableNumber(argument);

  if (numericArgument !== undefined) {
    return extractComparableNumbers(citedText).some((candidate) =>
      numbersApproximatelyEqual(candidate, numericArgument)
    );
  }

  const normalizedArgument = normalizeLiteral(argument);

  return (
    normalizedArgument.length > 0 &&
    normalizeLiteral(citedText).includes(normalizedArgument)
  );
}

function finalProgramProvenanceSupported(options: {
  readonly item: FinQaCase;
  readonly program: ReturnType<typeof parseFinQaProgram>;
  readonly citedEvidenceIds: readonly string[];
  readonly sourceRegistry: ReadonlyMap<string, string>;
}): boolean {
  const citedEvidenceIds = new Set(options.citedEvidenceIds);
  const citedText = options.citedEvidenceIds
    .flatMap((evidenceId) => {
      const text = options.sourceRegistry.get(evidenceId);

      return text === undefined ? [] : [text];
    })
    .join("\n");
  const dependencies = collectFinalProgramDependencies(
    options.item,
    options.program
  );

  return (
    dependencies.valid &&
    dependencies.leaves.length > 0 &&
    dependencies.leaves.every((leaf) =>
      leaf.kind === "table-row"
        ? citedEvidenceIds.has(
            `table_${String(leaf.tableRowIndex)}`
          )
        : literalSourceSupport(leaf.argument, citedText)
    )
  );
}

type FinQaOfficialSourceDependency =
  | {
      readonly kind: "literal";
      readonly argument: string;
    }
  | {
      readonly kind: "table-row";
      readonly tableRowIndex: number;
      readonly rowLabel: string;
    };

function collectFinalProgramDependencies(
  item: FinQaCase,
  program: ReturnType<typeof parseFinQaProgram>
): {
  readonly valid: boolean;
  readonly leaves: readonly FinQaOfficialSourceDependency[];
} {
  const questionNumbers = extractComparableNumbers(item.qa.question);
  const leaves = new Map<string, FinQaOfficialSourceDependency>();
  const visited = new Set<number>();
  let valid = true;

  function visitStep(stepIndex: number): void {
    if (visited.has(stepIndex)) {
      return;
    }
    visited.add(stepIndex);
    const step = program[stepIndex];

    if (step === undefined) {
      valid = false;
      return;
    }

    if (step.operation.startsWith("table_")) {
      const [rowLabel, sentinel] = step.arguments;
      const tableRowIndex = findExecutedTableRowIndex(
        item.table,
        rowLabel
      );

      if (sentinel !== "none" || tableRowIndex === undefined) {
        valid = false;
        return;
      }

      leaves.set(`table:${String(tableRowIndex)}`, {
        kind: "table-row",
        tableRowIndex,
        rowLabel
      });
      return;
    }

    for (const [argumentIndex, argument] of step.arguments.entries()) {
      const reference = /^#(\d+)$/u.exec(argument);

      if (reference !== null) {
        visitStep(Number.parseInt(reference[1] ?? "", 10));
        continue;
      }

      if (argument.startsWith("const_")) {
        const constant = parseFinQaConstant(argument);

        if (constant === undefined) {
          valid = false;
          continue;
        }
        if (finQaConstantIsStructural({
          argument,
          operation: step.operation,
          argumentIndex
        })) {
          continue;
        }
        if (
          questionNumbers.some((questionNumber) =>
            numbersApproximatelyEqual(questionNumber, constant)
          )
        ) {
          continue;
        }

        const literal = String(constant);
        leaves.set(`literal:${literal}`, {
          kind: "literal",
          argument: literal
        });
        continue;
      }

      const numericArgument = parseComparableNumber(argument);

      if (
        numericArgument !== undefined &&
        questionNumbers.some((questionNumber) =>
          numbersApproximatelyEqual(questionNumber, numericArgument)
        )
      ) {
        continue;
      }

      leaves.set(`literal:${normalizeLiteral(argument)}`, {
        kind: "literal",
        argument
      });
    }
  }

  visitStep(program.length - 1);

  return {
    valid,
    leaves: [...leaves.values()]
  };
}

function findExecutedTableRowIndex(
  table: FinQaCase["table"],
  rowLabel: string
): number | undefined {
  const normalizedLabel = normalizeLiteral(rowLabel);

  for (let index = table.length - 1; index >= 0; index -= 1) {
    const candidateLabel = table[index]?.[0];

    if (
      candidateLabel !== undefined &&
      normalizeLiteral(candidateLabel) === normalizedLabel
    ) {
      return index;
    }
  }

  return undefined;
}

function finQaConstantIsStructural(options: {
  readonly argument: string;
  readonly operation:
    ReturnType<typeof parseFinQaProgram>[number]["operation"];
  readonly argumentIndex: number;
}): boolean {
  const constant = parseFinQaConstant(options.argument);

  if (constant === undefined) {
    return false;
  }

  if (
    options.operation === "multiply" &&
    constant === -1
  ) {
    return true;
  }

  if (
    (options.operation === "multiply" ||
      options.operation === "divide") &&
    new Set([
      100,
      1_000,
      10_000,
      100_000,
      1_000_000,
      1_000_000_000
    ]).has(Math.abs(constant))
  ) {
    return true;
  }

  if (
    options.operation === "divide" &&
    options.argumentIndex === 1 &&
    Number.isInteger(constant) &&
    constant >= 2 &&
    constant <= 10
  ) {
    return true;
  }

  if (
    options.operation === "exp" &&
    options.argumentIndex === 1 &&
    Number.isInteger(constant) &&
    constant >= 1 &&
    constant <= 10
  ) {
    return true;
  }

  if (
    (options.operation === "add" ||
      options.operation === "subtract") &&
    constant === 1
  ) {
    return true;
  }

  return (
    options.operation === "subtract" &&
    constant === 100
  );
}

function parseFinQaConstant(argument: string): number | undefined {
  if (!argument.startsWith("const_")) {
    return undefined;
  }

  const value = argument.slice("const_".length);

  return parseComparableNumber(value === "m1" ? "-1" : value);
}

function parseHumanNumericAnswer(
  answer: string
):
  | {
      readonly value: number;
      readonly tolerance: number;
      readonly isPercent: boolean;
    }
  | undefined {
  const ratioMatch =
    /^\s*\$?\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*:\s*1\s*$/u.exec(
      answer
    );
  const numericMatches = [
    ...answer.matchAll(
      /[+-]?\s*\$?\s*\d[\d,]*(?:\.\d+)?/gu
    )
  ];
  let numericText: string;

  if (ratioMatch !== null) {
    numericText = ratioMatch[1] ?? "";
  } else {
    if (numericMatches.length !== 1) {
      return undefined;
    }
    numericText = numericMatches[0]?.[0] ?? "";
  }

  const normalized = numericText
    .replaceAll("$", "")
    .replaceAll(",", "")
    .replaceAll(" ", "");
  const value = Number(normalized);

  if (!Number.isFinite(value)) {
    return undefined;
  }

  const decimalText = normalized.split(".")[1] ?? "";

  return {
    value,
    tolerance: 0.5 * 10 ** -decimalText.length,
    isPercent: answer.includes("%")
  };
}

function labelIntegrityFailure(
  reason: Exclude<
    FinQaOfficialLabelIntegrityAudit["reason"],
    "consistent"
  >
): FinQaOfficialLabelIntegrityAudit {
  return {
    version: finQaOfficialLabelIntegrityVersion,
    eligible: false,
    reason,
    acceptableNumericAnswers: []
  };
}

function finQaOfficialAnswerMatchesGold(
  answer: FinQaAnswer,
  item: FinQaCase
): boolean {
  if (finQaResultsEqual(answer, item.qa.exe_ans)) {
    return true;
  }

  if (typeof answer !== "number") {
    return false;
  }

  const audit = auditFinQaOfficialLabelIntegrity(item);

  return (
    audit.eligible &&
    audit.acceptableNumericAnswers.some(
      ({ value, tolerance }) =>
        Math.abs(answer - value) <= tolerance + 1e-12
    )
  );
}

function extractComparableNumbers(text: string): number[] {
  const matches =
    text.match(
      /\(\s*\$?\s*(?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*%?\s*\)|(?:(?:-\s*\$?\s*|\$\s*-\s*)|(?:\$?\s*))?(?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*%?/gu
    ) ?? [];
  const values = matches.flatMap((match) => {
    const parsed = parseComparableNumber(match);

    if (parsed === undefined) {
      return [];
    }

    return match.includes("%")
      ? [parsed, parsed * 100]
      : [parsed];
  });
  const dualDisplayPattern =
    /(?:-\s*\$?\s*|\$\s*-\s*)((?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*%?)\s*\(\s*\$?\s*((?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*%?)\s*\)/gu;

  for (const match of text.matchAll(dualDisplayPattern)) {
    const negative = parseComparableNumber(
      `-${match[1] ?? ""}`
    );
    const magnitude = parseComparableNumber(match[2] ?? "");

    if (
      negative !== undefined &&
      magnitude !== undefined &&
      numbersApproximatelyEqual(Math.abs(negative), magnitude)
    ) {
      values.push(magnitude);
      if ((match[2] ?? "").includes("%")) {
        values.push(magnitude * 100);
      }
    }
  }

  return [...new Set(values)];
}

function parseComparableNumber(value: string): number | undefined {
  let normalized = value.trim();
  const isAccountingNegative =
    normalized.startsWith("(") && normalized.endsWith(")");

  if (isAccountingNegative) {
    normalized = normalized.slice(1, -1).trim();
  }

  normalized = normalized
    .replaceAll(",", "")
    .replaceAll("$", "")
    .replaceAll(" ", "");
  const isPercent = normalized.endsWith("%");

  if (isPercent) {
    normalized = normalized.slice(0, -1);
  }

  const parsed = Number(normalized);

  if (!Number.isFinite(parsed)) {
    return undefined;
  }

  const signed = isAccountingNegative ? -parsed : parsed;

  return isPercent ? signed / 100 : signed;
}

function numbersApproximatelyEqual(
  left: number,
  right: number
): boolean {
  const scale = Math.max(1, Math.abs(left), Math.abs(right));

  return Math.abs(left - right) <= scale * 1e-9;
}

function normalizeLiteral(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

function normalizeSourceRendering(value: string): string {
  return normalizeLiteral(value)
    .replace(/\s+([,.;:%)])/gu, "$1")
    .replace(/([(])\s+/gu, "$1");
}

interface FinQaOfficialGoldEvidenceReference {
  readonly relevantIds: ReadonlySet<string>;
  readonly units: readonly ReadonlySet<string>[];
  readonly unsupportedUnitCount: number;
}

function buildGoldEvidenceReference(
  item: FinQaCase
): FinQaOfficialGoldEvidenceReference {
  const sourceRegistry =
    buildFinQaOfficialRawSourceRegistry(item);
  const program = parseFinQaProgram(item.qa.program);
  const dependencies = collectFinalProgramDependencies(item, program);
  const relevantIds = new Set(Object.keys(item.qa.gold_inds));
  const units = dependencies.leaves.map((leaf) => {
    const supportingIds =
      leaf.kind === "table-row"
        ? new Set([`table_${String(leaf.tableRowIndex)}`])
        : new Set(
            [...sourceRegistry.entries()]
              .filter(([, text]) =>
                literalSourceSupport(leaf.argument, text)
              )
              .map(([id]) => id)
          );

    for (const id of supportingIds) {
      relevantIds.add(id);
    }

    return supportingIds;
  });

  return {
    relevantIds,
    units,
    unsupportedUnitCount:
      (dependencies.valid ? 0 : 1) +
      units.filter((unit) => unit.size === 0).length
  };
}

function scoreEvidenceIds(
  predictedIds: readonly string[],
  reference: FinQaOfficialGoldEvidenceReference
): {
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
} {
  const predicted = new Set(predictedIds);
  const relevantPredictionCount = [...predicted].filter((id) =>
    reference.relevantIds.has(id)
  ).length;
  const precision = ratioOrZero(
    relevantPredictionCount,
    predicted.size
  );
  const coveredUnitCount = reference.units.filter((unit) =>
    [...unit].some((id) => predicted.has(id))
  ).length;
  const recall = ratioOrZero(
    coveredUnitCount,
    reference.units.length
  );

  return {
    precision,
    recall,
    f1:
      precision + recall === 0
        ? 0
        : roundMetric(
            (2 * precision * recall) / (precision + recall)
          )
  };
}

export function auditFinQaOfficialGoldOracle(
  selectedCases: readonly FinQaLoadedCase[]
): FinQaOfficialGoldOracleAudit {
  const failures: FinQaOfficialGoldOracleAudit["failures"][number][] =
    [];
  let sourceRenderingMismatchCount = 0;
  let unsupportedOperandUnitCount = 0;
  let fullGateAcceptedCount = 0;

  for (const { item } of selectedCases) {
    const sourceRegistry =
      buildFinQaOfficialRawSourceRegistry(item);
    const sourceRenderingMismatchIds = Object.entries(
      item.qa.gold_inds
    )
      .filter(
        ([evidenceId, goldText]) =>
          normalizeSourceRendering(
            sourceRegistry.get(evidenceId) ?? ""
          ) !== normalizeSourceRendering(goldText)
      )
      .map(([evidenceId]) => evidenceId)
      .sort(compareStrings);
    const reference = buildGoldEvidenceReference(item);
    const evidenceIds = [
      ...new Set([
        ...Object.keys(item.qa.gold_inds),
        ...reference.units.flatMap((unit) => [...unit])
      ])
    ].sort(compareStrings);
    const candidate: FinQaOfficialStructuredCandidate = {
      caseId: item.id,
      abstain: false,
      answer: item.qa.exe_ans,
      confidence: 1,
      evidenceIds,
      program: item.qa.program
    };
    const checks = evaluateStructuredChecks(item, candidate);
    const accepted = acceptedForArm(
      "trace-validated",
      candidate,
      checks
    );

    sourceRenderingMismatchCount +=
      sourceRenderingMismatchIds.length;
    unsupportedOperandUnitCount +=
      reference.unsupportedUnitCount;
    if (accepted) {
      fullGateAcceptedCount += 1;
    }

    if (
      sourceRenderingMismatchIds.length > 0 ||
      reference.unsupportedUnitCount > 0 ||
      !accepted
    ) {
      failures.push({
        caseId: item.id,
        sourceRenderingMismatchIds,
        unsupportedOperandUnitCount:
          reference.unsupportedUnitCount,
        checks
      });
    }
  }

  return {
    caseCount: selectedCases.length,
    sourceRenderingMismatchCount,
    unsupportedOperandUnitCount,
    fullGateAcceptedCount,
    fullGateAcceptanceRate: ratioOrZero(
      fullGateAcceptedCount,
      selectedCases.length
    ),
    passed:
      selectedCases.length > 0 &&
      sourceRenderingMismatchCount === 0 &&
      unsupportedOperandUnitCount === 0 &&
      fullGateAcceptedCount === selectedCases.length,
    failures
  };
}

function bootstrapClusterId(filename: string): string {
  const [firstSegment] = filename.split(/[\\/]/u);

  return firstSegment?.trim().length
    ? firstSegment
    : filename;
}

function deriveBootstrapSeed(
  selectedCases: readonly FinQaLoadedCase[],
  directBatches: readonly FinQaOfficialGenerationBatch[],
  structuredBatches: readonly FinQaOfficialGenerationBatch[]
): string {
  const serializeBatch = (
    batch: FinQaOfficialGenerationBatch
  ): object => ({
    arm: batch.arm,
    batchIndex: batch.batchIndex,
    caseIds: batch.caseIds,
    candidates: batch.candidates,
    failure: batch.failure,
    promptSha256: batch.promptSha256,
    eventTraceSha256: batch.eventTraceSha256
  });

  return hashText(
    JSON.stringify({
      version: "trace.finqa-official.bootstrap.v1",
      caseIds: selectedCases.map(({ item }) => item.id),
      direct: [...directBatches]
        .sort((left, right) => left.batchIndex - right.batchIndex)
        .map(serializeBatch),
      structured: [...structuredBatches]
        .sort((left, right) => left.batchIndex - right.batchIndex)
        .map(serializeBatch)
    })
  );
}

function compareSaltedHashes(
  leftInput: string,
  rightInput: string,
  leftTieBreaker: string,
  rightTieBreaker: string
): number {
  const hashOrder = compareStrings(
    hashText(leftInput),
    hashText(rightInput)
  );

  return hashOrder === 0
    ? compareStrings(leftTieBreaker, rightTieBreaker)
    : hashOrder;
}

function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function wilson95(
  numerator: number,
  denominator: number
): FinQaOfficialWilsonInterval {
  if (denominator === 0) {
    return {
      pointEstimate: null,
      lower: null,
      upper: null,
      numerator,
      denominator,
      confidenceLevel: 0.95
    };
  }

  const z = 1.959963984540054;
  const probability = numerator / denominator;
  const zSquared = z ** 2;
  const denominatorAdjustment = 1 + zSquared / denominator;
  const center =
    (probability + zSquared / (2 * denominator)) /
    denominatorAdjustment;
  const margin =
    (z / denominatorAdjustment) *
    Math.sqrt(
      (probability * (1 - probability)) / denominator +
        zSquared / (4 * denominator ** 2)
    );

  return {
    pointEstimate: roundMetric(probability),
    lower: roundMetric(Math.max(0, center - margin)),
    upper: roundMetric(Math.min(1, center + margin)),
    numerator,
    denominator,
    confidenceLevel: 0.95
  };
}

function ratioOfNullableRates(
  numerator: number | null,
  denominator: number | null
): number | null {
  return numerator === null || denominator === null || denominator === 0
    ? null
    : roundMetric(numerator / denominator);
}

function subtractNullable(
  left: number | null,
  right: number | null
): number | null {
  return left === null || right === null
    ? null
    : roundMetric(left - right);
}

function ratioOrNull(
  numerator: number,
  denominator: number
): number | null {
  return denominator === 0
    ? null
    : roundMetric(numerator / denominator);
}

function ratioOrZero(
  numerator: number,
  denominator: number
): number {
  return denominator === 0
    ? 0
    : roundMetric(numerator / denominator);
}

function mean(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }

  return roundMetric(
    values.reduce((total, value) => total + value, 0) /
      values.length
  );
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^=
      value + Math.imul(value ^ (value >>> 7), value | 61);

    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function roundMetric(value: number): number {
  return Number(value.toFixed(6));
}

function isCanonicalUtcTimestamp(value: string): boolean {
  const parsed = Date.parse(value);

  return (
    Number.isFinite(parsed) &&
    new Date(parsed).toISOString() === value
  );
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
