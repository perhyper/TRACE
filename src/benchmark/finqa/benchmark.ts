import {
  executeFinQaProgram,
  finQaResultsEqual,
  finQaSourceArguments,
  parseFinQaProgram,
  serializeFinQaProgram
} from "./program.js";
import type {
  FinQaProgramStep
} from "./program.js";
import type {
  FinQaAnswer,
  FinQaCase,
  FinQaLoadedCase,
  FinQaManifest,
  FinQaSplitName
} from "./contracts.js";
import type {
  FinQaVerifiedSplit
} from "./dataset.js";

export const finQaScenarioNames = [
  "clean",
  "answer-corrupted",
  "program-corrupted",
  "citation-misdirected",
  "evidence-withheld"
] as const;

export const finQaArmNames = [
  "citation-only",
  "calculation-only",
  "trace-minus-calculation",
  "trace-minus-provenance",
  "trace-minus-sufficiency",
  "trace-validation-stack"
] as const;

export type FinQaScenarioName = typeof finQaScenarioNames[number];
export type FinQaArmName = typeof finQaArmNames[number];

interface FinQaCandidate {
  readonly caseId: string;
  readonly scenario: FinQaScenarioName;
  readonly expectedValid: boolean;
  readonly table: readonly (readonly string[])[];
  readonly program: string;
  readonly answer: FinQaAnswer;
  readonly question: string;
  readonly requiredEvidenceIds: readonly string[];
  readonly citedEvidenceIds: readonly string[];
  readonly availableEvidenceIds: ReadonlySet<string>;
  readonly sourceRegistry: ReadonlyMap<string, string>;
}

interface ValidationChecks {
  readonly citationValidity: boolean;
  readonly calculationIntegrity: boolean;
  readonly provenanceCompleteness: boolean;
  readonly evidenceSufficiency: boolean;
}

interface ScenarioAccumulator {
  total: number;
  accepted: number;
}

interface ArmAccumulator {
  truePositive: number;
  falsePositive: number;
  trueNegative: number;
  falseNegative: number;
  accepted: number;
  total: number;
  scenarios: Map<FinQaScenarioName, ScenarioAccumulator>;
}

export interface FinQaScenarioResult {
  readonly scenario: FinQaScenarioName;
  readonly expectedAction: "accept" | "reject";
  readonly candidateCount: number;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly acceptanceRate: number;
  readonly rejectionRate: number;
}

export interface FinQaArmResult {
  readonly arm: FinQaArmName;
  readonly candidateCount: number;
  readonly acceptedCount: number;
  readonly coverage: number;
  readonly truePositive: number;
  readonly falsePositive: number;
  readonly trueNegative: number;
  readonly falseNegative: number;
  readonly acceptedCandidatePrecision: number | null;
  readonly validCandidateRecall: number;
  readonly invalidCandidateSpecificity: number;
  readonly balancedDecisionAccuracy: number;
  readonly invalidCandidateFalseAcceptanceRate: number;
  readonly acceptedCandidateRisk: number | null;
  readonly scenarios: readonly FinQaScenarioResult[];
}

export interface FinQaCorpusProfile {
  readonly caseCount: number;
  readonly reportCount: number;
  readonly splitCounts: Readonly<Record<FinQaSplitName, number>>;
  readonly answerTypes: {
    readonly numeric: number;
    readonly boolean: number;
  };
  readonly programExecution: {
    readonly agreedWithGold: number;
    readonly mismatchCount: number;
    readonly mismatchCaseIds: readonly string[];
  };
  readonly operationCallCount: number;
  readonly operationCounts: Readonly<Record<string, number>>;
  readonly reasoningSteps: {
    readonly singleStep: number;
    readonly multiStep: number;
    readonly multiStepRate: number;
    readonly maximum: number;
    readonly distribution: Readonly<Record<string, number>>;
  };
  readonly evidenceModes: {
    readonly table: number;
    readonly text: number;
    readonly mixed: number;
    readonly tableOrMixedRate: number;
    readonly mixedRate: number;
  };
  readonly evidenceReferences: {
    readonly median: number;
    readonly maximum: number;
  };
  readonly rawEvidenceCalibration: {
    readonly validGoldCitationCases: number;
    readonly operandSupportedGoldCases: number;
    readonly fullyValidGoldCases: number;
    readonly rejectedGoldCases: number;
    readonly acceptanceRate: number;
    readonly bySplit: Readonly<
      Record<
        FinQaSplitName,
        {
          readonly caseCount: number;
          readonly fullyValidGoldCases: number;
          readonly rejectedGoldCases: number;
          readonly acceptanceRate: number;
        }
      >
    >;
    readonly sampleRejections: readonly {
      readonly caseId: string;
      readonly split: FinQaSplitName;
      readonly missingEvidenceIds: readonly string[];
      readonly unsupportedArguments: readonly string[];
    }[];
  };
}

export interface FinQaBenchmarkResult {
  readonly schemaVersion: "trace.finqa-mechanism-benchmark.v1";
  readonly benchmarkScope: "deterministic-property-validation";
  readonly evaluationStatus: "exploratory-public-pilot";
  readonly splitPolicy: string;
  readonly faultPolicy: {
    readonly source: "deterministic-controlled-mutations";
    readonly naturalErrorPrevalenceEstimated: false;
    readonly constructionInvariant: string;
  };
  readonly rawEvidencePolicy: {
    readonly sourceRegistry: "pre-text-post-text-and-table-only";
    readonly goldDerivedRegistryAugmentation: false;
  };
  readonly dataset: {
    readonly name: "FinQA";
    readonly repositoryUrl: string;
    readonly paperUrl: string;
    readonly commit: string;
    readonly license: "MIT";
    readonly verifiedSplits: readonly FinQaVerifiedSplit[];
  };
  readonly profile: FinQaCorpusProfile;
  readonly candidates: {
    readonly total: number;
    readonly valid: number;
    readonly invalid: number;
    readonly byScenario: Readonly<Record<FinQaScenarioName, number>>;
  };
  readonly arms: readonly FinQaArmResult[];
  readonly componentContrasts: {
    readonly calculationEnforcement: FinQaComponentContrast;
    readonly provenanceEnforcement: readonly FinQaComponentContrast[];
    readonly sufficiencyEnforcement: FinQaComponentContrast;
  };
  readonly interpretationBoundary: string;
}

export interface FinQaComponentContrast {
  readonly scenario: FinQaScenarioName;
  readonly fullArm: "trace-validation-stack";
  readonly ablationArm:
    | "trace-minus-calculation"
    | "trace-minus-provenance"
    | "trace-minus-sufficiency";
  readonly candidateCount: number;
  readonly ablationAcceptedCount: number;
  readonly fullRejectionRate: number;
  readonly ablationRejectionRate: number;
  readonly pairedRejectionLift: number;
  readonly conditionalBlockRate: number | null;
}

export function benchmarkFinQaMechanisms(options: {
  readonly cases: readonly FinQaLoadedCase[];
  readonly manifest: FinQaManifest;
  readonly verifiedSplits: readonly FinQaVerifiedSplit[];
}): FinQaBenchmarkResult {
  const profile = profileFinQaCorpus(options.cases);
  const candidates = options.cases.flatMap(({ item }) => buildCandidates(item));
  const accumulators = new Map(
    finQaArmNames.map((arm) => [arm, newArmAccumulator()] as const)
  );

  for (const candidate of candidates) {
    const checks = validateCandidate(candidate);

    for (const arm of finQaArmNames) {
      const accepted = armAccepts(arm, checks);
      recordDecision(accumulators.get(arm), candidate, accepted);
    }
  }

  const arms = finQaArmNames.map((arm) =>
    finalizeArmResult(arm, requiredAccumulator(accumulators, arm))
  );
  const candidateCounts = scenarioCounts(candidates);

  return {
    schemaVersion: "trace.finqa-mechanism-benchmark.v1",
    benchmarkScope: "deterministic-property-validation",
    evaluationStatus: "exploratory-public-pilot",
    splitPolicy:
      "All public FinQA train, development, and test splits are profiled together. This pilot is not an unseen locked-test estimate.",
    faultPolicy: {
      source: "deterministic-controlled-mutations",
      naturalErrorPrevalenceEstimated: false,
      constructionInvariant:
        "Each invalid candidate is constructed to violate the targeted validator. Rejection rates measure wiring and regression behavior, not natural error detection."
    },
    rawEvidencePolicy: {
      sourceRegistry: "pre-text-post-text-and-table-only",
      goldDerivedRegistryAugmentation: false
    },
    dataset: {
      name: "FinQA",
      repositoryUrl: options.manifest.repositoryUrl,
      paperUrl: options.manifest.paperUrl,
      commit: options.manifest.commit,
      license: options.manifest.license,
      verifiedSplits: options.verifiedSplits
    },
    profile,
    candidates: {
      total: candidates.length,
      valid: candidates.filter((candidate) => candidate.expectedValid).length,
      invalid: candidates.filter((candidate) => !candidate.expectedValid).length,
      byScenario: candidateCounts
    },
    arms,
    componentContrasts: {
      calculationEnforcement: componentContrast(
        arms,
        "answer-corrupted",
        "trace-minus-calculation"
      ),
      provenanceEnforcement: [
        componentContrast(arms, "program-corrupted", "trace-minus-provenance"),
        componentContrast(arms, "citation-misdirected", "trace-minus-provenance")
      ],
      sufficiencyEnforcement: componentContrast(
        arms,
        "evidence-withheld",
        "trace-minus-sufficiency"
      )
    },
    interpretationBoundary:
      "This property run checks deterministic calculation, cited-input literal support, and declared evidence availability on controlled faults over real FinQA cases. It does not estimate natural fault prevalence, claim precision, live retrieval, natural-language claim extraction, route-specific valuation, semantic entailment, or end-to-end TRACE superiority."
  };
}

function profileFinQaCorpus(cases: readonly FinQaLoadedCase[]): FinQaCorpusProfile {
  const reportNames = new Set<string>();
  const splitCounts: Record<FinQaSplitName, number> = {
    train: 0,
    dev: 0,
    test: 0
  };
  const operationCounts = new Map<string, number>();
  const stepDistribution = new Map<number, number>();
  const evidenceModeCounts = {
    table: 0,
    text: 0,
    mixed: 0
  };
  const evidenceReferenceCounts: number[] = [];
  const mismatchCaseIds: string[] = [];
  const rawEvidenceSampleRejections: {
    caseId: string;
    split: FinQaSplitName;
    missingEvidenceIds: string[];
    unsupportedArguments: string[];
  }[] = [];
  const rawEvidenceBySplit: Record<
    FinQaSplitName,
    { caseCount: number; fullyValidGoldCases: number }
  > = {
    train: { caseCount: 0, fullyValidGoldCases: 0 },
    dev: { caseCount: 0, fullyValidGoldCases: 0 },
    test: { caseCount: 0, fullyValidGoldCases: 0 }
  };
  let numericAnswers = 0;
  let booleanAnswers = 0;
  let operationCallCount = 0;
  let singleStep = 0;
  let multiStep = 0;
  let maximumSteps = 0;
  let agreedWithGold = 0;
  let validGoldCitationCases = 0;
  let operandSupportedGoldCases = 0;
  let fullyValidGoldCases = 0;

  for (const { split, item } of cases) {
    reportNames.add(item.filename);
    splitCounts[split] += 1;
    rawEvidenceBySplit[split].caseCount += 1;

    if (typeof item.qa.exe_ans === "number") {
      numericAnswers += 1;
    } else {
      booleanAnswers += 1;
    }

    const steps = parseFinQaProgram(item.qa.program);
    operationCallCount += steps.length;
    maximumSteps = Math.max(maximumSteps, steps.length);
    stepDistribution.set(steps.length, (stepDistribution.get(steps.length) ?? 0) + 1);

    if (steps.length === 1) {
      singleStep += 1;
    } else {
      multiStep += 1;
    }

    for (const step of steps) {
      operationCounts.set(
        step.operation,
        (operationCounts.get(step.operation) ?? 0) + 1
      );
    }

    try {
      const executedAnswer = executeFinQaProgram(item.qa.program, item.table);

      if (finQaResultsEqual(executedAnswer, item.qa.exe_ans)) {
        agreedWithGold += 1;
      } else if (mismatchCaseIds.length < 20) {
        mismatchCaseIds.push(item.id);
      }
    } catch {
      if (mismatchCaseIds.length < 20) {
        mismatchCaseIds.push(item.id);
      }
    }

    const evidenceIds = Object.keys(item.qa.gold_inds);
    evidenceReferenceCounts.push(evidenceIds.length);
    const hasTable = evidenceIds.some((evidenceId) => evidenceId.startsWith("table_"));
    const hasText = evidenceIds.some((evidenceId) => evidenceId.startsWith("text_"));

    if (hasTable && hasText) {
      evidenceModeCounts.mixed += 1;
    } else if (hasTable) {
      evidenceModeCounts.table += 1;
    } else {
      evidenceModeCounts.text += 1;
    }

    const sourceRegistry = buildSourceRegistry(item);
    const missingEvidenceIds = evidenceIds.filter(
      (evidenceId) => !sourceRegistry.has(evidenceId)
    );
    const citedEvidenceText = [
      item.qa.question,
      ...evidenceIds.map(
        (evidenceId) => sourceRegistry.get(evidenceId) ?? ""
      )
    ].join("\n");
    const unsupportedArguments = uniqueSorted(
      finQaSourceArguments(item.qa.program).filter(
        (argument) => !sourceArgumentSupported(argument, citedEvidenceText)
      )
    );
    const citationsValid = missingEvidenceIds.length === 0;
    const operandsSupported = unsupportedArguments.length === 0;

    validGoldCitationCases += citationsValid ? 1 : 0;
    operandSupportedGoldCases += operandsSupported ? 1 : 0;

    if (citationsValid && operandsSupported) {
      fullyValidGoldCases += 1;
      rawEvidenceBySplit[split].fullyValidGoldCases += 1;
    } else if (rawEvidenceSampleRejections.length < 20) {
      rawEvidenceSampleRejections.push({
        caseId: item.id,
        split,
        missingEvidenceIds,
        unsupportedArguments
      });
    }
  }

  return {
    caseCount: cases.length,
    reportCount: reportNames.size,
    splitCounts,
    answerTypes: {
      numeric: numericAnswers,
      boolean: booleanAnswers
    },
    programExecution: {
      agreedWithGold,
      mismatchCount: cases.length - agreedWithGold,
      mismatchCaseIds
    },
    operationCallCount,
    operationCounts: sortedStringNumberRecord(operationCounts),
    reasoningSteps: {
      singleStep,
      multiStep,
      multiStepRate: ratioOrZero(multiStep, cases.length),
      maximum: maximumSteps,
      distribution: sortedNumberKeyRecord(stepDistribution)
    },
    evidenceModes: {
      table: evidenceModeCounts.table,
      text: evidenceModeCounts.text,
      mixed: evidenceModeCounts.mixed,
      tableOrMixedRate: ratioOrZero(
        evidenceModeCounts.table + evidenceModeCounts.mixed,
        cases.length
      ),
      mixedRate: ratioOrZero(evidenceModeCounts.mixed, cases.length)
    },
    evidenceReferences: {
      median: median(evidenceReferenceCounts),
      maximum: Math.max(...evidenceReferenceCounts)
    },
    rawEvidenceCalibration: {
      validGoldCitationCases,
      operandSupportedGoldCases,
      fullyValidGoldCases,
      rejectedGoldCases: cases.length - fullyValidGoldCases,
      acceptanceRate: ratioOrZero(fullyValidGoldCases, cases.length),
      bySplit: {
        train: rawEvidenceSplitResult(rawEvidenceBySplit.train),
        dev: rawEvidenceSplitResult(rawEvidenceBySplit.dev),
        test: rawEvidenceSplitResult(rawEvidenceBySplit.test)
      },
      sampleRejections: rawEvidenceSampleRejections
    }
  };
}

function buildCandidates(item: FinQaCase): FinQaCandidate[] {
  const sourceRegistry = buildSourceRegistry(item);
  const requiredEvidenceIds = Object.keys(item.qa.gold_inds).sort(compareStrings);
  const allEvidenceIds = new Set(sourceRegistry.keys());
  const base = {
    caseId: item.id,
    table: item.table,
    question: item.qa.question,
    requiredEvidenceIds,
    sourceRegistry
  } as const;
  const candidates: FinQaCandidate[] = [
    {
      ...base,
      scenario: "clean",
      expectedValid: true,
      program: item.qa.program,
      answer: item.qa.exe_ans,
      citedEvidenceIds: requiredEvidenceIds,
      availableEvidenceIds: allEvidenceIds
    },
    {
      ...base,
      scenario: "answer-corrupted",
      expectedValid: false,
      program: item.qa.program,
      answer: corruptAnswer(item.qa.exe_ans),
      citedEvidenceIds: requiredEvidenceIds,
      availableEvidenceIds: allEvidenceIds
    }
  ];
  const corruptedProgram = corruptProgram(item, requiredEvidenceIds, sourceRegistry);

  if (corruptedProgram !== undefined) {
    candidates.push({
      ...base,
      scenario: "program-corrupted",
      expectedValid: false,
      program: corruptedProgram.program,
      answer: corruptedProgram.answer,
      citedEvidenceIds: requiredEvidenceIds,
      availableEvidenceIds: allEvidenceIds
    });
  }

  const distractorId = Array.from(sourceRegistry.keys())
    .filter((evidenceId) => !requiredEvidenceIds.includes(evidenceId))
    .sort(compareStrings)[0];

  if (distractorId !== undefined) {
    candidates.push({
      ...base,
      scenario: "citation-misdirected",
      expectedValid: false,
      program: item.qa.program,
      answer: item.qa.exe_ans,
      citedEvidenceIds: [distractorId],
      availableEvidenceIds: allEvidenceIds
    });
  }

  const withheldEvidenceId = requiredEvidenceIds[0];

  if (withheldEvidenceId !== undefined) {
    const availableEvidenceIds = new Set(allEvidenceIds);
    availableEvidenceIds.delete(withheldEvidenceId);
    candidates.push({
      ...base,
      scenario: "evidence-withheld",
      expectedValid: false,
      program: item.qa.program,
      answer: item.qa.exe_ans,
      citedEvidenceIds: requiredEvidenceIds,
      availableEvidenceIds
    });
  }

  return candidates;
}

function buildSourceRegistry(item: FinQaCase): ReadonlyMap<string, string> {
  const sources = new Map<string, string>();
  const textRows = [...item.pre_text, ...item.post_text];

  for (const [index, text] of textRows.entries()) {
    sources.set(`text_${String(index)}`, text);
  }

  for (const [index, row] of item.table.entries()) {
    sources.set(`table_${String(index)}`, row.join(" ; "));
  }

  return new Map(Array.from(sources.entries()).sort(([left], [right]) => compareStrings(left, right)));
}

function corruptProgram(
  item: FinQaCase,
  requiredEvidenceIds: readonly string[],
  sourceRegistry: ReadonlyMap<string, string>
): { readonly program: string; readonly answer: FinQaAnswer } | undefined {
  const steps = parseFinQaProgram(item.qa.program);
  const citedText = [
    item.qa.question,
    ...requiredEvidenceIds.map(
      (evidenceId) => sourceRegistry.get(evidenceId) ?? ""
    )
  ].join("\n");
  const literalMutations = [
    "987654321.12345",
    "123456.78901",
    "2.34567"
  ];

  for (const [stepIndex, step] of steps.entries()) {
    if (step.operation.startsWith("table_")) {
      const tableMutation = mutateTableStep(item, steps, stepIndex, citedText);

      if (tableMutation !== undefined) {
        return tableMutation;
      }

      continue;
    }

    for (const argumentIndex of [0, 1] as const) {
      const argument = step.arguments[argumentIndex];

      if (isProgramReference(argument) || isProgramConstant(argument)) {
        continue;
      }

      for (const replacement of literalMutations) {
        if (sourceArgumentSupported(replacement, citedText)) {
          continue;
        }

        const mutatedSteps = replaceProgramArgument(
          steps,
          stepIndex,
          argumentIndex,
          replacement
        );
        const mutatedProgram = serializeFinQaProgram(mutatedSteps);
        const answer = tryExecute(mutatedProgram, item.table);

        if (answer !== undefined) {
          return {
            program: mutatedProgram,
            answer
          };
        }
      }
    }
  }

  return undefined;
}

function mutateTableStep(
  item: FinQaCase,
  steps: readonly FinQaProgramStep[],
  stepIndex: number,
  citedText: string
): { readonly program: string; readonly answer: FinQaAnswer } | undefined {
  const step = steps[stepIndex];

  if (step === undefined) {
    return undefined;
  }

  const currentRow = normalizeText(step.arguments[0]);
  const alternativeRows = item.table
    .map((row) => row[0])
    .filter((rowName): rowName is string => rowName !== undefined)
    .filter((rowName) => rowName.trim().length > 0)
    .filter((rowName) => !/[(),]/u.test(rowName))
    .filter((rowName) => normalizeText(rowName) !== currentRow)
    .filter((rowName) => !sourceArgumentSupported(rowName, citedText))
    .sort(compareStrings);

  for (const rowName of alternativeRows) {
    const mutatedSteps = replaceProgramArgument(steps, stepIndex, 0, rowName);
    const mutatedProgram = serializeFinQaProgram(mutatedSteps);
    const answer = tryExecute(mutatedProgram, item.table);

    if (answer !== undefined) {
      return {
        program: mutatedProgram,
        answer
      };
    }
  }

  return undefined;
}

function replaceProgramArgument(
  steps: readonly FinQaProgramStep[],
  targetStepIndex: number,
  targetArgumentIndex: 0 | 1,
  replacement: string
): FinQaProgramStep[] {
  return steps.map((step, stepIndex) => {
    if (stepIndex !== targetStepIndex) {
      return step;
    }

    const argumentsCopy: [string, string] = [
      step.arguments[0],
      step.arguments[1]
    ];
    argumentsCopy[targetArgumentIndex] = replacement;

    return {
      operation: step.operation,
      arguments: argumentsCopy
    };
  });
}

function tryExecute(
  program: string,
  table: readonly (readonly string[])[]
): FinQaAnswer | undefined {
  try {
    return executeFinQaProgram(program, table);
  } catch {
    return undefined;
  }
}

function corruptAnswer(answer: FinQaAnswer): FinQaAnswer {
  if (answer === "yes") {
    return "no";
  }

  if (answer === "no") {
    return "yes";
  }

  return answer + Math.max(1, Math.abs(answer) * 0.137 + 0.12345);
}

function validateCandidate(candidate: FinQaCandidate): ValidationChecks {
  const citedEvidence = candidate.citedEvidenceIds
    .map((evidenceId) => candidate.sourceRegistry.get(evidenceId))
    .filter((text): text is string => text !== undefined)
    .concat(candidate.question)
    .join("\n");
  const sourceArguments = finQaSourceArguments(candidate.program);

  return {
    citationValidity:
      candidate.citedEvidenceIds.length > 0 &&
      candidate.citedEvidenceIds.every((evidenceId) =>
        candidate.sourceRegistry.has(evidenceId)
      ),
    calculationIntegrity: calculationIntegrity(candidate),
    provenanceCompleteness:
      candidate.requiredEvidenceIds.every((evidenceId) =>
        candidate.citedEvidenceIds.includes(evidenceId)
      ) &&
      sourceArguments.every((argument) =>
        sourceArgumentSupported(argument, citedEvidence)
      ),
    evidenceSufficiency: candidate.requiredEvidenceIds.every((evidenceId) =>
      candidate.availableEvidenceIds.has(evidenceId)
    )
  };
}

function calculationIntegrity(candidate: FinQaCandidate): boolean {
  try {
    return finQaResultsEqual(
      executeFinQaProgram(candidate.program, candidate.table),
      candidate.answer
    );
  } catch {
    return false;
  }
}

function sourceArgumentSupported(argument: string, evidenceText: string): boolean {
  const numericArgument = parseComparableNumber(argument);

  if (numericArgument !== undefined) {
    return extractComparableNumbers(evidenceText).some((candidate) =>
      numbersApproximatelyEqual(candidate, numericArgument)
    );
  }

  const normalizedArgument = normalizeText(argument);

  return normalizedArgument.length > 0 && normalizeText(evidenceText).includes(normalizedArgument);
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
  let normalized = value.trim().replaceAll(",", "").replaceAll("$", "").replaceAll(" ", "");
  const isParenthesized = normalized.startsWith("(") && normalized.endsWith(")");
  const isPercent = normalized.endsWith("%");

  if (isParenthesized) {
    normalized = normalized.slice(1, -1);
  }

  if (isPercent) {
    normalized = normalized.slice(0, -1);
  }

  const parsed = Number(normalized);

  if (!Number.isFinite(parsed)) {
    return undefined;
  }

  const signed = isParenthesized && parsed > 0 ? -parsed : parsed;

  return isPercent ? signed / 100 : signed;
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

function isProgramReference(argument: string): boolean {
  return /^#\d+$/u.test(argument.trim());
}

function isProgramConstant(argument: string): boolean {
  return /^const_(?:m?\d+)$/u.test(argument.trim());
}

function armAccepts(arm: FinQaArmName, checks: ValidationChecks): boolean {
  switch (arm) {
    case "citation-only":
      return checks.citationValidity;
    case "calculation-only":
      return checks.calculationIntegrity;
    case "trace-minus-calculation":
      return (
        checks.citationValidity &&
        checks.provenanceCompleteness &&
        checks.evidenceSufficiency
      );
    case "trace-minus-provenance":
      return (
        checks.citationValidity &&
        checks.calculationIntegrity &&
        checks.evidenceSufficiency
      );
    case "trace-minus-sufficiency":
      return (
        checks.citationValidity &&
        checks.calculationIntegrity &&
        checks.provenanceCompleteness
      );
    case "trace-validation-stack":
      return (
        checks.citationValidity &&
        checks.calculationIntegrity &&
        checks.provenanceCompleteness &&
        checks.evidenceSufficiency
      );
  }
}

function newArmAccumulator(): ArmAccumulator {
  return {
    truePositive: 0,
    falsePositive: 0,
    trueNegative: 0,
    falseNegative: 0,
    accepted: 0,
    total: 0,
    scenarios: new Map(
      finQaScenarioNames.map((scenario) => [
        scenario,
        {
          total: 0,
          accepted: 0
        }
      ])
    )
  };
}

function recordDecision(
  accumulator: ArmAccumulator | undefined,
  candidate: FinQaCandidate,
  accepted: boolean
): void {
  if (accumulator === undefined) {
    throw new Error("Missing FinQA arm accumulator");
  }

  accumulator.total += 1;
  accumulator.accepted += accepted ? 1 : 0;

  const scenario = accumulator.scenarios.get(candidate.scenario);

  if (scenario === undefined) {
    throw new Error(`Missing FinQA scenario accumulator: ${candidate.scenario}`);
  }

  scenario.total += 1;
  scenario.accepted += accepted ? 1 : 0;

  if (candidate.expectedValid && accepted) {
    accumulator.truePositive += 1;
  } else if (candidate.expectedValid) {
    accumulator.falseNegative += 1;
  } else if (accepted) {
    accumulator.falsePositive += 1;
  } else {
    accumulator.trueNegative += 1;
  }
}

function finalizeArmResult(
  arm: FinQaArmName,
  accumulator: ArmAccumulator
): FinQaArmResult {
  const positiveCount = accumulator.truePositive + accumulator.falseNegative;
  const negativeCount = accumulator.trueNegative + accumulator.falsePositive;
  const validCandidateRecall = ratioOrZero(
    accumulator.truePositive,
    positiveCount
  );
  const invalidCandidateSpecificity = ratioOrZero(
    accumulator.trueNegative,
    negativeCount
  );

  return {
    arm,
    candidateCount: accumulator.total,
    acceptedCount: accumulator.accepted,
    coverage: ratioOrZero(accumulator.accepted, accumulator.total),
    truePositive: accumulator.truePositive,
    falsePositive: accumulator.falsePositive,
    trueNegative: accumulator.trueNegative,
    falseNegative: accumulator.falseNegative,
    acceptedCandidatePrecision: ratioOrNull(
      accumulator.truePositive,
      accumulator.truePositive + accumulator.falsePositive
    ),
    validCandidateRecall,
    invalidCandidateSpecificity,
    balancedDecisionAccuracy: roundMetric(
      (validCandidateRecall + invalidCandidateSpecificity) / 2
    ),
    invalidCandidateFalseAcceptanceRate: ratioOrZero(
      accumulator.falsePositive,
      negativeCount
    ),
    acceptedCandidateRisk: ratioOrNull(
      accumulator.falsePositive,
      accumulator.accepted
    ),
    scenarios: finQaScenarioNames.map((scenarioName) => {
      const scenario = accumulator.scenarios.get(scenarioName);

      if (scenario === undefined) {
        throw new Error(`Missing FinQA scenario result: ${scenarioName}`);
      }

      return {
        scenario: scenarioName,
        expectedAction: scenarioName === "clean" ? "accept" : "reject",
        candidateCount: scenario.total,
        acceptedCount: scenario.accepted,
        rejectedCount: scenario.total - scenario.accepted,
        acceptanceRate: ratioOrZero(scenario.accepted, scenario.total),
        rejectionRate: ratioOrZero(scenario.total - scenario.accepted, scenario.total)
      };
    })
  };
}

function componentContrast(
  arms: readonly FinQaArmResult[],
  scenario: FinQaScenarioName,
  ablationArm: FinQaComponentContrast["ablationArm"]
): FinQaComponentContrast {
  const fullResult = requiredArmResult(arms, "trace-validation-stack");
  const ablationResult = requiredArmResult(arms, ablationArm);
  const fullScenario = requiredScenarioResult(fullResult, scenario);
  const ablationScenario = requiredScenarioResult(ablationResult, scenario);

  if (fullScenario.candidateCount !== ablationScenario.candidateCount) {
    throw new Error(`FinQA contrast candidate count mismatch for ${scenario}`);
  }

  return {
    scenario,
    fullArm: "trace-validation-stack",
    ablationArm,
    candidateCount: fullScenario.candidateCount,
    ablationAcceptedCount: ablationScenario.acceptedCount,
    fullRejectionRate: fullScenario.rejectionRate,
    ablationRejectionRate: ablationScenario.rejectionRate,
    pairedRejectionLift: roundMetric(
      fullScenario.rejectionRate - ablationScenario.rejectionRate
    ),
    conditionalBlockRate: ratioOrNull(
      fullScenario.rejectedCount - ablationScenario.rejectedCount,
      ablationScenario.acceptedCount
    )
  };
}

function requiredArmResult(
  arms: readonly FinQaArmResult[],
  arm: FinQaArmName
): FinQaArmResult {
  const result = arms.find((candidate) => candidate.arm === arm);

  if (result === undefined) {
    throw new Error(`Missing FinQA arm result: ${arm}`);
  }

  return result;
}

function requiredScenarioResult(
  arm: FinQaArmResult,
  scenario: FinQaScenarioName
): FinQaScenarioResult {
  const result = arm.scenarios.find((candidate) => candidate.scenario === scenario);

  if (result === undefined) {
    throw new Error(`Missing FinQA scenario result: ${scenario}`);
  }

  return result;
}

function requiredAccumulator(
  accumulators: ReadonlyMap<FinQaArmName, ArmAccumulator>,
  arm: FinQaArmName
): ArmAccumulator {
  const accumulator = accumulators.get(arm);

  if (accumulator === undefined) {
    throw new Error(`Missing FinQA accumulator: ${arm}`);
  }

  return accumulator;
}

function scenarioCounts(
  candidates: readonly FinQaCandidate[]
): Record<FinQaScenarioName, number> {
  const counts = Object.fromEntries(
    finQaScenarioNames.map((scenario) => [scenario, 0])
  ) as Record<FinQaScenarioName, number>;

  for (const candidate of candidates) {
    counts[candidate.scenario] += 1;
  }

  return counts;
}

function median(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const midpoint = Math.floor(sorted.length / 2);
  const midpointValue = sorted[midpoint];

  if (midpointValue === undefined) {
    return 0;
  }

  if (sorted.length % 2 === 1) {
    return midpointValue;
  }

  const lowerValue = sorted[midpoint - 1];

  return lowerValue === undefined ? midpointValue : (lowerValue + midpointValue) / 2;
}

function sortedStringNumberRecord(
  values: ReadonlyMap<string, number>
): Readonly<Record<string, number>> {
  return Object.fromEntries(
    Array.from(values.entries()).sort(([left], [right]) => compareStrings(left, right))
  );
}

function sortedNumberKeyRecord(
  values: ReadonlyMap<number, number>
): Readonly<Record<string, number>> {
  return Object.fromEntries(
    Array.from(values.entries())
      .sort(([left], [right]) => left - right)
      .map(([key, value]) => [String(key), value])
  );
}

function rawEvidenceSplitResult(value: {
  readonly caseCount: number;
  readonly fullyValidGoldCases: number;
}) {
  return {
    caseCount: value.caseCount,
    fullyValidGoldCases: value.fullyValidGoldCases,
    rejectedGoldCases: value.caseCount - value.fullyValidGoldCases,
    acceptanceRate: ratioOrZero(value.fullyValidGoldCases, value.caseCount)
  };
}

function ratioOrZero(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : roundMetric(numerator / denominator);
}

function ratioOrNull(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : roundMetric(numerator / denominator);
}

function roundMetric(value: number): number {
  return Number(value.toFixed(6));
}

function compareStrings(left: string, right: string): number {
  return left.localeCompare(right);
}

function uniqueSorted(values: readonly string[]): string[] {
  return Array.from(new Set(values)).sort(compareStrings);
}
