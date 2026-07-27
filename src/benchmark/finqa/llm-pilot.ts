import { createHash } from "node:crypto";

import { z } from "zod";

import type {
  FinQaAnswer,
  FinQaCase,
  FinQaLoadedCase,
  FinQaManifest
} from "./contracts.js";
import type {
  FinQaVerifiedSplit
} from "./dataset.js";
import {
  executeFinQaProgram,
  finQaResultsEqual,
  finQaSourceArguments
} from "./program.js";

export const finQaLlmPilotPromptVersion =
  "trace.finqa-gold-hidden-candidate.v1";
export const finQaLlmPilotScorerVersion =
  "trace.finqa-llm-scorer.v2";

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);

const generatedCandidateSchema = z
  .object({
    caseId: z.string().trim().min(1),
    abstain: z.boolean(),
    answer: z.union([
      z.number(),
      z.enum(["yes", "no"]),
      z.null()
    ]),
    program: z.string().trim().min(1).nullable(),
    evidenceIds: z.array(z.string().trim().min(1))
  })
  .strict()
  .superRefine((candidate, context) => {
    if (
      !candidate.abstain &&
      (candidate.answer === null || candidate.program === null)
    ) {
      context.addIssue({
        code: "custom",
        message: "A non-abstaining candidate requires an answer and program"
      });
    }

    if (
      candidate.abstain &&
      (candidate.answer !== null || candidate.program !== null)
    ) {
      context.addIssue({
        code: "custom",
        message: "An abstaining candidate must use null answer and program"
      });
    }
  });

const generatedBatchSchema = z
  .object({
    results: z.array(generatedCandidateSchema).min(1)
  })
  .strict();

const storedBatchSchema = z
  .object({
    batchIndex: z.number().int().positive(),
    caseIds: z.array(z.string().trim().min(1)).min(1),
    promptSha256: sha256Schema,
    candidates: z.array(generatedCandidateSchema).min(1),
    usage: z
      .object({
        inputTokens: z.number().int().nonnegative(),
        cachedInputTokens: z.number().int().nonnegative(),
        outputTokens: z.number().int().nonnegative(),
        reasoningOutputTokens: z.number().int().nonnegative()
      })
      .strict(),
    toolInvocationCount: z.literal(0),
    eventTraceValidated: z.literal(true),
    eventTraceSha256: sha256Schema,
    eventCount: z.number().int().positive()
  })
  .strict();

const storedPilotArtifactSchema = z
  .object({
    schemaVersion: z.literal("trace.finqa-llm-pilot.v2"),
    dataset: z
      .object({
        commit: z.string().regex(/^[a-f0-9]{40}$/u)
      })
      .loose(),
    sampling: z
      .object({
        method: z.literal("sha256-report-order-then-case-order"),
        actualCaseCount: z.number().int().positive(),
        sampleCaseIds: z.array(z.string().trim().min(1)).min(1)
      })
      .loose(),
    generation: z
      .object({
        model: z.string().trim().min(1),
        codexCliVersion: z.string().trim().min(1),
        scorerVersion: z.literal(finQaLlmPilotScorerVersion),
        batchSize: z.number().int().positive(),
        candidateSetSha256: sha256Schema
      })
      .loose(),
    batches: z.array(storedBatchSchema).min(1)
  })
  .loose();

export type FinQaGeneratedCandidate = z.infer<
  typeof generatedCandidateSchema
>;

export interface FinQaLlmBatch {
  readonly batchIndex: number;
  readonly caseIds: readonly string[];
  readonly promptSha256: string;
  readonly candidates: readonly FinQaGeneratedCandidate[];
  readonly usage: {
    readonly inputTokens: number;
    readonly cachedInputTokens: number;
    readonly outputTokens: number;
    readonly reasoningOutputTokens: number;
  };
  readonly toolInvocationCount: 0;
  readonly eventTraceValidated: boolean;
  readonly eventTraceSha256: string;
  readonly eventCount: number;
}

export interface FinQaStoredLlmPilot {
  readonly datasetCommit: string;
  readonly actualCaseCount: number;
  readonly sampleCaseIds: readonly string[];
  readonly model: string;
  readonly codexCliVersion: string;
  readonly batchSize: number;
  readonly candidateSetSha256: string;
  readonly batches: readonly FinQaLlmBatch[];
}

interface FinQaCandidateChecks {
  readonly citationIdsExist: boolean;
  readonly programExecutes: boolean;
  readonly answerMatchesProgram: boolean;
  readonly citedInputSupport: boolean;
  readonly allProgramInputsCited: boolean;
}

interface FinQaLlmCaseResult {
  readonly caseId: string;
  readonly filename: string;
  readonly generationBatchIndex: number;
  readonly goldAnswer: FinQaAnswer;
  readonly candidate: FinQaGeneratedCandidate;
  readonly answerCorrect: boolean;
  readonly checks: FinQaCandidateChecks;
  readonly rawGeneratorAccepted: boolean;
  readonly validatedGeneratorAccepted: boolean;
  readonly evidenceIdScores: {
    readonly precision: number;
    readonly recall: number;
    readonly f1: number;
  };
}

interface FinQaLlmArmResult {
  readonly arm: "raw-generator" | "validated-generator";
  readonly caseCount: number;
  readonly acceptedCount: number;
  readonly coverage: number;
  readonly correctAcceptedCount: number;
  readonly incorrectAcceptedCount: number;
  readonly acceptedAnswerAccuracy: number | null;
  readonly totalCorrectAnswerRate: number;
}

interface FinQaMetricInterval {
  readonly pointEstimate: number | null;
  readonly lower: number | null;
  readonly upper: number | null;
  readonly effectiveResamples: number;
}

export interface FinQaLlmPilotResult {
  readonly schemaVersion: "trace.finqa-llm-pilot.v2";
  readonly evaluationStatus: "exploratory-public-pilot";
  readonly benchmarkScope: "gold-hidden-financial-qa-generation";
  readonly dataset: {
    readonly name: "FinQA";
    readonly repositoryUrl: string;
    readonly paperUrl: string;
    readonly commit: string;
    readonly license: "MIT";
    readonly verifiedSplits: readonly FinQaVerifiedSplit[];
  };
  readonly sampling: {
    readonly sourceSplit: "test";
    readonly method: "sha256-report-order-then-case-order";
    readonly goldHiddenFromPrompt: true;
    readonly publicLabelsAvailableUpstream: true;
    readonly modelTrainingContaminationUnknown: true;
    readonly requestedCaseCount: number;
    readonly actualCaseCount: number;
    readonly uniqueReportCount: number;
    readonly sampleCaseIds: readonly string[];
  };
  readonly generation: {
    readonly model: string;
    readonly codexCliVersion: string;
    readonly promptVersion: typeof finQaLlmPilotPromptVersion;
    readonly scorerVersion: typeof finQaLlmPilotScorerVersion;
    readonly promptOnly: true;
    readonly toolInvocationCount: 0;
    readonly eventTraceValidated: true;
    readonly rawEventTracesStored: false;
    readonly eventTraceHashesStored: true;
    readonly modelSnapshotPinned: false;
    readonly candidateGenerationByteRepeatable: false;
    readonly storedCandidateRescoringByteRepeatable: true;
    readonly batchSize: number;
    readonly batchCount: number;
    readonly totalUsage: FinQaLlmBatch["usage"];
    readonly candidateSetSha256: string;
  };
  readonly arms: readonly FinQaLlmArmResult[];
  readonly validatorContrast: {
    readonly pairedCandidateReuse: true;
    readonly wrongRawAnswerCount: number;
    readonly wrongRawAnswerBlockedCount: number;
    readonly wrongAnswerBlockRate: number | null;
    readonly correctRawAnswerCount: number;
    readonly correctRawAnswerRejectedCount: number;
    readonly correctAnswerFalseRefusalRate: number | null;
    readonly rejectedCount: number;
    readonly rejectedIncorrectCount: number;
    readonly rejectedIncorrectFraction: number | null;
    readonly selectivityRiskRatio: number | null;
    readonly acceptedAnswerAccuracyDelta: number | null;
    readonly coverageDelta: number;
    readonly totalCorrectAnswerRateDelta: number;
  };
  readonly statisticalUncertainty: {
    readonly designUnit: "generation-batch";
    readonly method: "paired-generation-batch-cluster-bootstrap";
    readonly confidenceLevel: 0.95;
    readonly resamples: 10_000;
    readonly clusterCount: number;
    readonly minimumClusterCountForIntervals: 20;
    readonly smallClusterWarning: string | null;
    readonly seedSha256: string;
    readonly intervals: {
      readonly acceptedAnswerAccuracyDelta: FinQaMetricInterval;
      readonly coverageDelta: FinQaMetricInterval;
      readonly totalCorrectAnswerRateDelta: FinQaMetricInterval;
    };
  };
  readonly evidenceIdRetrieval: {
    readonly evaluatedCaseCount: number;
    readonly macroPrecision: number;
    readonly macroRecall: number;
    readonly macroF1: number;
  };
  readonly batches: readonly FinQaLlmBatch[];
  readonly cases: readonly FinQaLlmCaseResult[];
  readonly interpretationBoundary: string;
}

export const finQaLlmBatchOutputJsonSchema = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          caseId: { type: "string" },
          abstain: { type: "boolean" },
          answer: {
            anyOf: [
              { type: "number" },
              { type: "string", enum: ["yes", "no"] },
              { type: "null" }
            ]
          },
          program: {
            anyOf: [{ type: "string" }, { type: "null" }]
          },
          evidenceIds: {
            type: "array",
            items: { type: "string" }
          }
        },
        required: [
          "caseId",
          "abstain",
          "answer",
          "program",
          "evidenceIds"
        ],
        additionalProperties: false
      }
    }
  },
  required: ["results"],
  additionalProperties: false
} as const;

export function selectFinQaLlmPilotCases(
  cases: readonly FinQaLoadedCase[],
  requestedCaseCount: number
): FinQaLoadedCase[] {
  if (!Number.isInteger(requestedCaseCount) || requestedCaseCount <= 0) {
    throw new Error("FinQA LLM pilot case count must be a positive integer");
  }

  const casesByReport = new Map<string, FinQaLoadedCase[]>();

  for (const candidate of cases.filter(({ split }) => split === "test")) {
    const reportCases = casesByReport.get(candidate.item.filename);

    if (reportCases === undefined) {
      casesByReport.set(candidate.item.filename, [candidate]);
    } else {
      reportCases.push(candidate);
    }
  }

  const selected = Array.from(casesByReport.entries())
    .sort(([leftFilename], [rightFilename]) =>
      compareStableHashes(leftFilename, rightFilename)
    )
    .slice(0, requestedCaseCount)
    .map(([, reportCases]) => {
      const selectedCase = [...reportCases].sort((left, right) =>
        compareStableHashes(left.item.id, right.item.id)
      )[0];

      if (selectedCase === undefined) {
        throw new Error("FinQA LLM pilot encountered an empty report group");
      }

      return selectedCase;
    });

  if (selected.length !== requestedCaseCount) {
    throw new Error(
      `FinQA test split has only ${String(selected.length)} report-disjoint cases for a requested sample of ${String(requestedCaseCount)}`
    );
  }

  return selected;
}

export function renderFinQaLlmBatchPrompt(
  cases: readonly FinQaLoadedCase[]
): string {
  const payload = cases.map(({ item }) => ({
    caseId: item.id,
    question: item.qa.question,
    sources: Array.from(buildRawSourceRegistry(item), ([id, text]) => ({
      id,
      text
    }))
  }));

  return [
    `Prompt version: ${finQaLlmPilotPromptVersion}`,
    "Do not use tools, files, external knowledge, or the internet.",
    "For every case, answer only from the supplied raw sources.",
    "Return exactly one JSON result per case and preserve each caseId.",
    "Use abstain=true only when the supplied sources cannot support an answer.",
    "For a non-abstaining result, provide:",
    "- answer: the final number, or yes/no;",
    "- program: an executable FinQA DSL program;",
    "- evidenceIds: only source IDs actually used.",
    "Allowed DSL operations are add, subtract, multiply, divide, exp, greater, table_max, table_min, table_sum, and table_average.",
    "Programs are comma-separated steps such as subtract(120, 100), divide(#0, 100).",
    "Use const_100, const_1000, and similar constants when needed. A percentage literal such as 20% evaluates to 0.2.",
    "The answer must equal the executed program result rounded to five decimal places.",
    "Do not include prose or hidden reasoning.",
    "",
    JSON.stringify({ cases: payload })
  ].join("\n");
}

export function parseFinQaGeneratedBatch(
  jsonText: string,
  expectedCaseIds: readonly string[]
): FinQaGeneratedCandidate[] {
  const parsed = generatedBatchSchema.parse(JSON.parse(jsonText) as unknown);
  const expected = [...expectedCaseIds].sort();
  const actual = parsed.results.map(({ caseId }) => caseId).sort();

  if (new Set(actual).size !== actual.length) {
    throw new Error("FinQA LLM batch contains duplicate case IDs");
  }

  if (
    expected.length !== actual.length ||
    expected.some((caseId, index) => caseId !== actual[index])
  ) {
    throw new Error(
      `FinQA LLM batch case IDs differ from the request: expected ${expected.join(", ")}, received ${actual.join(", ")}`
    );
  }

  const byCaseId = new Map(
    parsed.results.map((candidate) => [candidate.caseId, candidate] as const)
  );

  return expectedCaseIds.map((caseId) => {
    const candidate = byCaseId.get(caseId);

    if (candidate === undefined) {
      throw new Error(`Missing FinQA LLM candidate for ${caseId}`);
    }

    return candidate;
  });
}

export function parseStoredFinQaLlmPilot(
  jsonText: string
): FinQaStoredLlmPilot {
  const parsed = storedPilotArtifactSchema.parse(
    JSON.parse(jsonText) as unknown
  );
  const candidates = parsed.batches.flatMap(({ candidates }) => candidates);
  const candidateSetSha256 = hashCandidateSet(candidates);

  if (candidateSetSha256 !== parsed.generation.candidateSetSha256) {
    throw new Error(
      `Stored FinQA candidate set SHA-256 mismatch: expected ${parsed.generation.candidateSetSha256}, received ${candidateSetSha256}`
    );
  }

  if (
    parsed.sampling.sampleCaseIds.length !==
    parsed.sampling.actualCaseCount
  ) {
    throw new Error(
      "Stored FinQA sample case count does not match its case ID list"
    );
  }

  const seenBatchIndexes = new Set<number>();
  const storedCaseIds: string[] = [];

  for (const batch of parsed.batches) {
    if (seenBatchIndexes.has(batch.batchIndex)) {
      throw new Error(
        `Stored FinQA pilot contains duplicate batch index ${String(batch.batchIndex)}`
      );
    }
    seenBatchIndexes.add(batch.batchIndex);

    const requested = [...batch.caseIds].sort();
    const generated = batch.candidates
      .map(({ caseId }) => caseId)
      .sort();

    if (
      new Set(requested).size !== requested.length ||
      new Set(generated).size !== generated.length ||
      requested.length !== generated.length ||
      requested.some((caseId, index) => caseId !== generated[index])
    ) {
      throw new Error(
        `Stored FinQA batch ${String(batch.batchIndex)} candidate IDs do not match its case IDs`
      );
    }

    storedCaseIds.push(...batch.caseIds);
  }

  if (
    new Set(storedCaseIds).size !== storedCaseIds.length ||
    storedCaseIds.length !== parsed.sampling.sampleCaseIds.length ||
    [...storedCaseIds].sort().some(
      (caseId, index) =>
        caseId !== [...parsed.sampling.sampleCaseIds].sort()[index]
    )
  ) {
    throw new Error(
      "Stored FinQA batches do not partition the recorded sample case IDs"
    );
  }

  return {
    datasetCommit: parsed.dataset.commit,
    actualCaseCount: parsed.sampling.actualCaseCount,
    sampleCaseIds: parsed.sampling.sampleCaseIds,
    model: parsed.generation.model,
    codexCliVersion: parsed.generation.codexCliVersion,
    batchSize: parsed.generation.batchSize,
    candidateSetSha256,
    batches: parsed.batches
  };
}

export function scoreFinQaLlmPilot(options: {
  readonly selectedCases: readonly FinQaLoadedCase[];
  readonly manifest: FinQaManifest;
  readonly verifiedSplits: readonly FinQaVerifiedSplit[];
  readonly model: string;
  readonly codexCliVersion: string;
  readonly batchSize: number;
  readonly batches: readonly FinQaLlmBatch[];
}): FinQaLlmPilotResult {
  if (
    options.batches.some(
      ({ eventTraceValidated }) => !eventTraceValidated
    )
  ) {
    throw new Error(
      "FinQA LLM pilot requires every generation event trace to be validated"
    );
  }

  const candidates = options.batches.flatMap((batch) => batch.candidates);
  const batchIndexByCaseId = new Map<string, number>();

  for (const batch of options.batches) {
    for (const caseId of batch.caseIds) {
      if (batchIndexByCaseId.has(caseId)) {
        throw new Error(
          `Generated FinQA pilot case appears in multiple batches: ${caseId}`
        );
      }

      batchIndexByCaseId.set(caseId, batch.batchIndex);
    }
  }
  const candidateByCaseId = new Map(
    candidates.map((candidate) => [candidate.caseId, candidate] as const)
  );
  const caseResults = options.selectedCases.map(({ item }) => {
    const candidate = candidateByCaseId.get(item.id);

    if (candidate === undefined) {
      throw new Error(`Missing generated FinQA pilot candidate: ${item.id}`);
    }

    const generationBatchIndex = batchIndexByCaseId.get(item.id);

    if (generationBatchIndex === undefined) {
      throw new Error(
        `Missing generated FinQA pilot batch assignment: ${item.id}`
      );
    }

    return scoreCase(item, candidate, generationBatchIndex);
  });

  if (candidateByCaseId.size !== caseResults.length) {
    throw new Error("Generated FinQA pilot candidates include unexpected cases");
  }

  const rawArm = summarizeArm(caseResults, "raw-generator");
  const validatedArm = summarizeArm(caseResults, "validated-generator");
  const wrongRawCases = caseResults.filter(
    (result) => result.rawGeneratorAccepted && !result.answerCorrect
  );
  const correctRawCases = caseResults.filter(
    (result) => result.rawGeneratorAccepted && result.answerCorrect
  );
  const rejectedCases = caseResults.filter(
    (result) =>
      result.rawGeneratorAccepted && !result.validatedGeneratorAccepted
  );
  const evidenceScores = caseResults.map(({ evidenceIdScores }) => evidenceIdScores);
  const candidateSetSha256 = hashCandidateSet(candidates);
  const bootstrapSeedSha256 = createHash("sha256")
    .update(`trace.finqa-llm-pilot.bootstrap.v1:${candidateSetSha256}`)
    .digest("hex");
  const statisticalUncertainty = pairedBootstrapIntervals(
    caseResults,
    options.batches,
    bootstrapSeedSha256
  );

  return {
    schemaVersion: "trace.finqa-llm-pilot.v2",
    evaluationStatus: "exploratory-public-pilot",
    benchmarkScope: "gold-hidden-financial-qa-generation",
    dataset: {
      name: "FinQA",
      repositoryUrl: options.manifest.repositoryUrl,
      paperUrl: options.manifest.paperUrl,
      commit: options.manifest.commit,
      license: options.manifest.license,
      verifiedSplits: options.verifiedSplits
    },
    sampling: {
      sourceSplit: "test",
      method: "sha256-report-order-then-case-order",
      goldHiddenFromPrompt: true,
      publicLabelsAvailableUpstream: true,
      modelTrainingContaminationUnknown: true,
      requestedCaseCount: options.selectedCases.length,
      actualCaseCount: options.selectedCases.length,
      uniqueReportCount: new Set(
        options.selectedCases.map(({ item }) => item.filename)
      ).size,
      sampleCaseIds: options.selectedCases.map(({ item }) => item.id)
    },
    generation: {
      model: options.model,
      codexCliVersion: options.codexCliVersion,
      promptVersion: finQaLlmPilotPromptVersion,
      scorerVersion: finQaLlmPilotScorerVersion,
      promptOnly: true,
      toolInvocationCount: 0,
      eventTraceValidated: true,
      rawEventTracesStored: false,
      eventTraceHashesStored: true,
      modelSnapshotPinned: false,
      candidateGenerationByteRepeatable: false,
      storedCandidateRescoringByteRepeatable: true,
      batchSize: options.batchSize,
      batchCount: options.batches.length,
      totalUsage: sumUsage(options.batches),
      candidateSetSha256
    },
    arms: [rawArm, validatedArm],
    validatorContrast: {
      pairedCandidateReuse: true,
      wrongRawAnswerCount: wrongRawCases.length,
      wrongRawAnswerBlockedCount: wrongRawCases.filter(
        (result) => !result.validatedGeneratorAccepted
      ).length,
      wrongAnswerBlockRate: ratioOrNull(
        wrongRawCases.filter(
          (result) => !result.validatedGeneratorAccepted
        ).length,
        wrongRawCases.length
      ),
      correctRawAnswerCount: correctRawCases.length,
      correctRawAnswerRejectedCount: correctRawCases.filter(
        (result) => !result.validatedGeneratorAccepted
      ).length,
      correctAnswerFalseRefusalRate: ratioOrNull(
        correctRawCases.filter(
          (result) => !result.validatedGeneratorAccepted
        ).length,
        correctRawCases.length
      ),
      rejectedCount: rejectedCases.length,
      rejectedIncorrectCount: rejectedCases.filter(
        (result) => !result.answerCorrect
      ).length,
      rejectedIncorrectFraction: ratioOrNull(
        rejectedCases.filter((result) => !result.answerCorrect).length,
        rejectedCases.length
      ),
      selectivityRiskRatio: ratioOfNullableRates(
        ratioOrNull(
          wrongRawCases.filter(
            (result) => !result.validatedGeneratorAccepted
          ).length,
          wrongRawCases.length
        ),
        ratioOrNull(
          correctRawCases.filter(
            (result) => !result.validatedGeneratorAccepted
          ).length,
          correctRawCases.length
        )
      ),
      acceptedAnswerAccuracyDelta: subtractNullable(
        validatedArm.acceptedAnswerAccuracy,
        rawArm.acceptedAnswerAccuracy
      ),
      coverageDelta: roundMetric(validatedArm.coverage - rawArm.coverage),
      totalCorrectAnswerRateDelta: roundMetric(
        validatedArm.totalCorrectAnswerRate -
          rawArm.totalCorrectAnswerRate
      )
    },
    statisticalUncertainty,
    evidenceIdRetrieval: {
      evaluatedCaseCount: evidenceScores.length,
      macroPrecision: mean(evidenceScores.map(({ precision }) => precision)),
      macroRecall: mean(evidenceScores.map(({ recall }) => recall)),
      macroF1: mean(evidenceScores.map(({ f1 }) => f1))
    },
    batches: options.batches,
    cases: caseResults,
    interpretationBoundary:
      "This public, non-locked pilot hides FinQA gold answers, programs, and evidence labels from one prompt-only generator, then reuses each exact stored candidate for raw and deterministic-validation decisions. FinQA labels are publicly available upstream and possible model-training contamination is unknown. The model alias is not an immutable snapshot, so generation is not byte-repeatable; stored-candidate rescoring is. The run estimates only selective calculation/cited-input validation on this sample; it does not evaluate live retrieval, natural unanswerable behavior, long-form claims, routing, valuation, or end-to-end TRACE superiority."
  };
}

function scoreCase(
  item: FinQaCase,
  candidate: FinQaGeneratedCandidate,
  generationBatchIndex: number
): FinQaLlmCaseResult {
  const sourceRegistry = buildRawSourceRegistry(item);
  const rawGeneratorAccepted = !candidate.abstain;
  let programExecutes = false;
  let answerMatchesProgram = false;
  let citedInputSupport = false;
  let allProgramInputsCited = false;

  if (
    rawGeneratorAccepted &&
    candidate.program !== null &&
    candidate.answer !== null
  ) {
    try {
      const executed = executeFinQaProgram(candidate.program, item.table);
      programExecutes = true;
      answerMatchesProgram = finQaResultsEqual(executed, candidate.answer);
      const sourceArguments = finQaSourceArguments(candidate.program);
      const citedEvidenceText = candidate.evidenceIds
        .map((evidenceId) => sourceRegistry.get(evidenceId) ?? "")
        .join("\n");
      citedInputSupport = sourceArguments.every(
        (argument) =>
          sourceArgumentSupported(argument, item.qa.question) ||
          sourceArgumentSupported(argument, citedEvidenceText)
      );
      allProgramInputsCited =
        sourceArguments.length > 0 &&
        sourceArguments.every((argument) =>
          sourceArgumentSupported(argument, citedEvidenceText)
        );
    } catch {
      programExecutes = false;
    }
  }

  const citationIdsExist =
    candidate.evidenceIds.length > 0 &&
    candidate.evidenceIds.every((evidenceId) =>
      sourceRegistry.has(evidenceId)
    );
  const validatedGeneratorAccepted =
    rawGeneratorAccepted &&
    citationIdsExist &&
    programExecutes &&
    answerMatchesProgram &&
    citedInputSupport &&
    allProgramInputsCited;
  const answerCorrect =
    rawGeneratorAccepted &&
    candidate.answer !== null &&
    finQaResultsEqual(candidate.answer, item.qa.exe_ans);

  return {
    caseId: item.id,
    filename: item.filename,
    generationBatchIndex,
    goldAnswer: item.qa.exe_ans,
    candidate,
    answerCorrect,
    checks: {
      citationIdsExist,
      programExecutes,
      answerMatchesProgram,
      citedInputSupport,
      allProgramInputsCited
    },
    rawGeneratorAccepted,
    validatedGeneratorAccepted,
    evidenceIdScores: scoreEvidenceIds(
      candidate.evidenceIds,
      Object.keys(item.qa.gold_inds)
    )
  };
}

function summarizeArm(
  cases: readonly FinQaLlmCaseResult[],
  arm: FinQaLlmArmResult["arm"]
): FinQaLlmArmResult {
  const accepted = cases.filter((result) =>
    arm === "raw-generator"
      ? result.rawGeneratorAccepted
      : result.validatedGeneratorAccepted
  );
  const correctAccepted = accepted.filter(({ answerCorrect }) => answerCorrect);

  return {
    arm,
    caseCount: cases.length,
    acceptedCount: accepted.length,
    coverage: ratioOrZero(accepted.length, cases.length),
    correctAcceptedCount: correctAccepted.length,
    incorrectAcceptedCount: accepted.length - correctAccepted.length,
    acceptedAnswerAccuracy: ratioOrNull(
      correctAccepted.length,
      accepted.length
    ),
    totalCorrectAnswerRate: ratioOrZero(
      correctAccepted.length,
      cases.length
    )
  };
}

function buildRawSourceRegistry(
  item: FinQaCase
): ReadonlyMap<string, string> {
  const sources = new Map<string, string>();

  for (const [index, text] of [
    ...item.pre_text,
    ...item.post_text
  ].entries()) {
    sources.set(`text_${String(index)}`, text);
  }

  for (const [index, row] of item.table.entries()) {
    sources.set(`table_${String(index)}`, row.join(" | "));
  }

  return sources;
}

function sourceArgumentSupported(
  argument: string,
  evidenceText: string
): boolean {
  const numericArgument = parseComparableNumber(argument);

  if (numericArgument !== undefined) {
    return extractComparableNumbers(evidenceText).some((candidate) =>
      numbersApproximatelyEqual(candidate, numericArgument)
    );
  }

  const normalizedArgument = normalizeText(argument);

  return (
    normalizedArgument.length > 0 &&
    normalizeText(evidenceText).includes(normalizedArgument)
  );
}

function extractComparableNumbers(text: string): number[] {
  const matches = text.match(
    /(?:-\s*)?\$?\s*(?:-\s*)?(?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*%?/gu
  ) ?? [];

  return matches.flatMap((match) => {
    const parsed = parseComparableNumber(match);

    if (parsed === undefined) {
      return [];
    }

    const values = match.includes("%") ? [parsed, parsed * 100] : [parsed];

    if (parsed < 0) {
      values.push(Math.abs(parsed));
    }

    return Array.from(new Set(values));
  });
}

function parseComparableNumber(value: string): number | undefined {
  let normalized = value
    .trim()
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

  return isPercent ? parsed / 100 : parsed;
}

function numbersApproximatelyEqual(left: number, right: number): boolean {
  const scale = Math.max(1, Math.abs(left), Math.abs(right));

  return Math.abs(left - right) <= scale * 1e-9;
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.-]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function scoreEvidenceIds(
  predictedIds: readonly string[],
  goldIds: readonly string[]
) {
  const predicted = new Set(predictedIds);
  const gold = new Set(goldIds);
  const intersectionCount = Array.from(predicted).filter((id) =>
    gold.has(id)
  ).length;
  const precision = ratioOrZero(intersectionCount, predicted.size);
  const recall = ratioOrZero(intersectionCount, gold.size);

  return {
    precision,
    recall,
    f1:
      precision + recall === 0
        ? 0
        : roundMetric((2 * precision * recall) / (precision + recall))
  };
}

function sumUsage(
  batches: readonly FinQaLlmBatch[]
): FinQaLlmBatch["usage"] {
  return batches.reduce(
    (total, batch) => ({
      inputTokens: total.inputTokens + batch.usage.inputTokens,
      cachedInputTokens:
        total.cachedInputTokens + batch.usage.cachedInputTokens,
      outputTokens: total.outputTokens + batch.usage.outputTokens,
      reasoningOutputTokens:
        total.reasoningOutputTokens + batch.usage.reasoningOutputTokens
    }),
    {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0
    }
  );
}

function pairedBootstrapIntervals(
  cases: readonly FinQaLlmCaseResult[],
  batches: readonly FinQaLlmBatch[],
  seedSha256: string
): FinQaLlmPilotResult["statisticalUncertainty"] {
  if (cases.length === 0) {
    throw new Error("FinQA LLM pilot requires at least one case");
  }

  const uniqueReports = new Set(cases.map(({ filename }) => filename));

  if (uniqueReports.size !== cases.length) {
    throw new Error(
      "FinQA LLM pilot requires report-disjoint cases"
    );
  }

  const caseById = new Map(cases.map((item) => [item.caseId, item] as const));
  const clusters = batches.map((batch) =>
    batch.caseIds.map((caseId) => {
      const item = caseById.get(caseId);

      if (
        item === undefined ||
        item.generationBatchIndex !== batch.batchIndex
      ) {
        throw new Error(
          `FinQA bootstrap cannot resolve batch case ${caseId}`
        );
      }

      return item;
    })
  );
  const clusteredCaseIds = clusters.flatMap((cluster) =>
    cluster.map(({ caseId }) => caseId)
  );

  if (
    clusters.length === 0 ||
    new Set(clusteredCaseIds).size !== cases.length ||
    clusteredCaseIds.length !== cases.length
  ) {
    throw new Error(
      "FinQA bootstrap batches do not partition the selected cases"
    );
  }

  const random = mulberry32(Number.parseInt(seedSha256.slice(0, 8), 16));
  const acceptedAccuracyDeltas: number[] = [];
  const coverageDeltas: number[] = [];
  const totalCorrectRateDeltas: number[] = [];
  const resamples = 10_000;
  const minimumClusterCountForIntervals = 20;
  const reportIntervals =
    clusters.length >= minimumClusterCountForIntervals;

  for (
    let iteration = 0;
    reportIntervals && iteration < resamples;
    iteration += 1
  ) {
    const sample: FinQaLlmCaseResult[] = [];

    for (let index = 0; index < clusters.length; index += 1) {
      const selected = clusters[Math.floor(random() * clusters.length)];

      if (selected === undefined) {
        throw new Error("FinQA bootstrap selected an unavailable batch");
      }

      sample.push(...selected);
    }

    const rawArm = summarizeArm(sample, "raw-generator");
    const validatedArm = summarizeArm(sample, "validated-generator");
    const acceptedAccuracyDelta = subtractNullable(
      validatedArm.acceptedAnswerAccuracy,
      rawArm.acceptedAnswerAccuracy
    );

    if (acceptedAccuracyDelta !== null) {
      acceptedAccuracyDeltas.push(acceptedAccuracyDelta);
    }
    coverageDeltas.push(
      roundMetric(validatedArm.coverage - rawArm.coverage)
    );
    totalCorrectRateDeltas.push(
      roundMetric(
        validatedArm.totalCorrectAnswerRate -
          rawArm.totalCorrectAnswerRate
      )
    );
  }

  const rawArm = summarizeArm(cases, "raw-generator");
  const validatedArm = summarizeArm(cases, "validated-generator");

  return {
    designUnit: "generation-batch",
    method: "paired-generation-batch-cluster-bootstrap",
    confidenceLevel: 0.95,
    resamples,
    clusterCount: clusters.length,
    minimumClusterCountForIntervals,
    smallClusterWarning:
      !reportIntervals
        ? `Only ${String(clusters.length)} generation batches are available; intervals require at least ${String(minimumClusterCountForIntervals)} and are suppressed.`
        : null,
    seedSha256,
    intervals: {
      acceptedAnswerAccuracyDelta: percentileInterval(
        acceptedAccuracyDeltas,
        subtractNullable(
          validatedArm.acceptedAnswerAccuracy,
          rawArm.acceptedAnswerAccuracy
        )
      ),
      coverageDelta: percentileInterval(
        coverageDeltas,
        roundMetric(validatedArm.coverage - rawArm.coverage)
      ),
      totalCorrectAnswerRateDelta: percentileInterval(
        totalCorrectRateDeltas,
        roundMetric(
          validatedArm.totalCorrectAnswerRate -
            rawArm.totalCorrectAnswerRate
        )
      )
    }
  };
}

function percentileInterval(
  values: readonly number[],
  pointEstimate: number | null,
  expectedResamples = 10_000
): FinQaMetricInterval {
  if (values.length !== expectedResamples || pointEstimate === null) {
    return {
      pointEstimate,
      lower: null,
      upper: null,
      effectiveResamples: values.length
    };
  }

  const sorted = [...values].sort((left, right) => left - right);

  return {
    pointEstimate,
    lower: quantile(sorted, 0.025),
    upper: quantile(sorted, 0.975),
    effectiveResamples: sorted.length
  };
}

function quantile(sorted: readonly number[], probability: number): number {
  const index = Math.floor((sorted.length - 1) * probability);
  const value = sorted[index];

  if (value === undefined) {
    throw new Error("Cannot calculate a FinQA bootstrap quantile");
  }

  return roundMetric(value);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function stableCaseHash(caseId: string): string {
  return createHash("sha256").update(caseId).digest("hex");
}

function hashCandidateSet(
  candidates: readonly FinQaGeneratedCandidate[]
): string {
  return createHash("sha256")
    .update(`${JSON.stringify(candidates)}\n`)
    .digest("hex");
}

function compareStableHashes(left: string, right: string): number {
  const hashOrder = stableCaseHash(left).localeCompare(stableCaseHash(right));

  return hashOrder === 0 ? left.localeCompare(right) : hashOrder;
}

function ratioOfNullableRates(
  numerator: number | null,
  denominator: number | null
): number | null {
  return numerator === null || denominator === null || denominator === 0
    ? null
    : roundMetric(numerator / denominator);
}

function mean(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }

  return roundMetric(
    values.reduce((total, value) => total + value, 0) / values.length
  );
}

function subtractNullable(
  left: number | null,
  right: number | null
): number | null {
  return left === null || right === null
    ? null
    : roundMetric(left - right);
}

function ratioOrZero(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : roundMetric(numerator / denominator);
}

function ratioOrNull(
  numerator: number,
  denominator: number
): number | null {
  return denominator === 0 ? null : roundMetric(numerator / denominator);
}

function roundMetric(value: number): number {
  return Number(value.toFixed(6));
}
