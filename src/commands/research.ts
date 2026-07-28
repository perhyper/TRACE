import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  composeActiveAnswer,
  renderActiveAnswerMarkdown,
  serializeActiveAnswerJson
} from "../answers/answer.js";
import type {
  ActiveAnswerOutputPaths
} from "../answers/answer.js";
import type {
  ResearchCommand
} from "../cli/args.js";
import {
  runMetadataSchema
} from "../domain/schemas.js";
import {
  loadEvidenceBundleFromJsonFile
} from "../providers/evidence-bundle.js";
import {
  composeExecutionLog,
  composeReport,
  deterministicRunId,
  renderMarkdownReport,
  serializeExecutionLog,
  serializeReportJson
} from "../reports/report.js";
import type {
  ReportOutputPaths
} from "../reports/report.js";
import {
  buildPlannedResearchRuntime,
  loadTraceResearchPlan
} from "../research/request.js";
import type {
  PlannedResearchConnectorOptions
} from "../research/request.js";
import {
  runAdaptiveTraceResearch
} from "../research/trace-runtime.js";
import type {
  ResearchLoopPolicy
} from "../research/contracts.js";
import {
  defaultTraceRuntimeVersion
} from "../runtime/analyzer.js";

export interface ResearchRunOptions {
  readonly now?: () => Date;
  readonly runtimeVersion?: string;
  readonly connectorOptions?: PlannedResearchConnectorOptions;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

export interface ResearchRunResult {
  readonly command: "research";
  readonly input: string;
  readonly plan: string;
  readonly out: string;
  readonly status: "completed" | "partial";
  readonly runId: string;
  readonly reviewStatus: "passed" | "warnings" | "failed";
  readonly answerMode: "supported" | "best-effort";
  readonly researchStopReason: string;
  readonly tasksExecuted: number;
  readonly outputs: ResearchOutputPaths;
}

export interface ResearchOutputPaths
  extends ReportOutputPaths,
    ActiveAnswerOutputPaths {
  readonly enrichedEvidenceBundle: string;
  readonly researchLog: string;
}

export async function runResearch(
  command: ResearchCommand,
  options: ResearchRunOptions = {}
): Promise<ResearchRunResult> {
  const startedAtDate = currentDate(options);
  const bundle = await loadEvidenceBundleFromJsonFile(command.input);
  const plan = await loadTraceResearchPlan(command.plan);
  const plannedRuntime = buildPlannedResearchRuntime(
    plan,
    {
      ...options.connectorOptions,
      environment:
        options.connectorOptions?.environment ??
        options.environment ??
        process.env
    }
  );
  const policy =
    plannedRuntime.policy === undefined
      ? undefined
      : compactResearchPolicy(plannedRuntime.policy);
  const adaptiveResult = await runAdaptiveTraceResearch({
    bundle,
    planner: plannedRuntime.planner,
    connectors: plannedRuntime.connectors,
    ...(policy === undefined ? {} : { policy }),
    now: () => currentDate(options).toISOString()
  });
  const runtimeResult = adaptiveResult.finalAnalysis;
  const activeAnswer = composeActiveAnswer(runtimeResult);
  const version = options.runtimeVersion ?? defaultTraceRuntimeVersion;
  const runId = deterministicRunId(runtimeResult, version);
  const completedAtDate = currentDate(options);
  const outputPaths = researchOutputPaths(command.out);
  const run = runMetadataSchema.parse({
    runId,
    runtimeVersion: version,
    command: formatResearchCommand(command),
    measurementDate: runtimeResult.ledger.measurementDate,
    startedAt: startedAtDate.toISOString(),
    completedAt: completedAtDate.toISOString(),
    durationMs: Math.max(
      0,
      completedAtDate.getTime() - startedAtDate.getTime()
    ),
    inputPath: command.input,
    outputDirectory: command.out,
    warnings: runtimeResult.ledger.warnings
      .map((warning) => warning.message)
      .sort(compareStrings)
  });
  const report = composeReport({
    ...runtimeResult,
    run
  });
  const executionLog = composeExecutionLog({
    ...runtimeResult,
    run,
    inputPath: command.input,
    outputPaths: {
      jsonReport: outputPaths.jsonReport,
      markdownReport: outputPaths.markdownReport,
      executionLog: outputPaths.executionLog,
      activeAnswerJson: outputPaths.activeAnswerJson,
      activeAnswerMarkdown: outputPaths.activeAnswerMarkdown
    },
    activeAnswer
  });
  const research = adaptiveResult.research;

  const researchLog = {
    schemaVersion: "trace.research-log.v1",
    runId,
    runtimeVersion: version,
    inputPath: command.input,
    planPath: command.plan,
    initial: analysisSummary(adaptiveResult.initialAnalysis),
    final: analysisSummary(adaptiveResult.finalAnalysis),
    stopReason: research.stopReason,
    tasksExecuted: research.tasksExecuted,
    budgetUnitsConsumed: research.budgetUnitsConsumed,
    budgetUnitsRemaining: research.budgetUnitsRemaining,
    documentsAcquired: research.documentsAcquired,
    evidenceRecordsAcquired: research.evidenceRecordsAcquired,
    durationMs: research.durationMs,
    resolvedMissingInformationIds: research.resolvedMissingInformationIds,
    remainingMissingInformation: research.remainingMissingInformation,
    rounds: research.rounds
  };

  await mkdir(command.out, { recursive: true });
  await Promise.all([
    writeFile(outputPaths.jsonReport, serializeReportJson(report), "utf8"),
    writeFile(outputPaths.markdownReport, renderMarkdownReport(report), "utf8"),
    writeFile(
      outputPaths.executionLog,
      serializeExecutionLog(executionLog),
      "utf8"
    ),
    writeFile(
      outputPaths.enrichedEvidenceBundle,
      serializeJson(research.bundle),
      "utf8"
    ),
    writeFile(outputPaths.researchLog, serializeJson(researchLog), "utf8"),
    writeFile(
      outputPaths.activeAnswerJson,
      serializeActiveAnswerJson(activeAnswer),
      "utf8"
    ),
    writeFile(
      outputPaths.activeAnswerMarkdown,
      renderActiveAnswerMarkdown(activeAnswer),
      "utf8"
    )
  ]);

  return {
    command: command.command,
    input: command.input,
    plan: command.plan,
    out: command.out,
    status:
      research.remainingMissingInformation.length > 0
        ? "partial"
        : "completed",
    runId,
    reviewStatus: runtimeResult.review.status,
    answerMode: activeAnswer.mode,
    researchStopReason: research.stopReason,
    tasksExecuted: research.tasksExecuted,
    outputs: outputPaths
  };
}

function analysisSummary(
  analysis: ReturnType<typeof import("../runtime/analyzer.js").runTraceAnalyzer>
) {
  return {
    evidenceCount: analysis.ledger.evidence.length,
    sufficiencyStatus: analysis.sufficiency.status,
    sufficiencyScore: analysis.sufficiency.score,
    route:
      analysis.route.status === "selected"
        ? analysis.route.selectedRoute
        : "abstained",
    concludedValuationFields: Object.values(analysis.valuation)
      .filter((conclusion) => conclusion.status === "concluded")
      .map((conclusion) => conclusion.field)
      .sort(compareStrings),
    reviewStatus: analysis.review.status
  };
}

function researchOutputPaths(outputDirectory: string): ResearchOutputPaths {
  return {
    jsonReport: join(outputDirectory, "report.json"),
    markdownReport: join(outputDirectory, "report.md"),
    executionLog: join(outputDirectory, "execution-log.json"),
    activeAnswerJson: join(
      outputDirectory,
      "active-answer.json"
    ),
    activeAnswerMarkdown: join(
      outputDirectory,
      "active-answer.md"
    ),
    enrichedEvidenceBundle: join(
      outputDirectory,
      "enriched-evidence-bundle.json"
    ),
    researchLog: join(outputDirectory, "research-log.json")
  };
}

function formatResearchCommand(command: ResearchCommand): string {
  const fullCommand =
    `trace research --input ${command.input} ` +
    `--plan ${command.plan} --out ${command.out}`;

  return fullCommand.length <= 240
    ? fullCommand
    : "trace research --input <input> --plan <plan> --out <output>";
}

function currentDate(options: ResearchRunOptions): Date {
  return options.now?.() ?? new Date();
}

function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function compactResearchPolicy(
  policy: TraceResearchPlanPolicy
): Partial<ResearchLoopPolicy> {
  return {
    ...(policy.maxRounds === undefined ? {} : { maxRounds: policy.maxRounds }),
    ...(policy.maxTasks === undefined ? {} : { maxTasks: policy.maxTasks }),
    ...(policy.maxTasksPerRound === undefined
      ? {}
      : { maxTasksPerRound: policy.maxTasksPerRound }),
    ...(policy.maxRecoveriesPerMissingInformation === undefined
      ? {}
      : {
          maxRecoveriesPerMissingInformation:
            policy.maxRecoveriesPerMissingInformation
        }),
    ...(policy.maxBudgetUnits === undefined
      ? {}
      : { maxBudgetUnits: policy.maxBudgetUnits }),
    ...(policy.maxDocuments === undefined
      ? {}
      : { maxDocuments: policy.maxDocuments }),
    ...(policy.maxEvidenceRecords === undefined
      ? {}
      : { maxEvidenceRecords: policy.maxEvidenceRecords }),
    ...(policy.maxDurationMs === undefined
      ? {}
      : { maxDurationMs: policy.maxDurationMs })
  };
}

type TraceResearchPlanPolicy = NonNullable<
  ReturnType<typeof buildPlannedResearchRuntime>["policy"]
>;

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}
