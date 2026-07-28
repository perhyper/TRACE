import { mkdir } from "node:fs/promises";

import {
  composeActiveAnswer
} from "../answers/answer.js";
import type { AnalyzeCommand } from "../cli/args.js";
import { runMetadataSchema } from "../domain/schemas.js";
import {
  loadEvidenceLedgerFromJsonFile
} from "../providers/evidence-bundle.js";
import {
  composeExecutionLog,
  composeReport,
  deterministicRunId
} from "../reports/report.js";
import {
  analysisArtifactPaths,
  writeAnalysisArtifacts
} from "../reports/artifacts.js";
import type {
  AnalysisArtifactPaths
} from "../reports/artifacts.js";
import {
  defaultTraceRuntimeVersion,
  runTraceAnalyzer
} from "../runtime/analyzer.js";

export interface AnalyzeRunOptions {
  readonly now?: () => Date;
  readonly runtimeVersion?: string;
}

export interface AnalyzeRunResult {
  readonly command: "analyze";
  readonly input: string;
  readonly out: string;
  readonly status: "completed";
  readonly runId: string;
  readonly reviewStatus: "passed" | "warnings" | "failed";
  readonly answerMode: "supported" | "best-effort";
  readonly outputs: AnalyzeOutputPaths;
}

export type AnalyzeOutputPaths = AnalysisArtifactPaths;

export async function runAnalyze(
  command: AnalyzeCommand,
  options: AnalyzeRunOptions = {}
): Promise<AnalyzeRunResult> {
  const startedAtDate = currentDate(options);
  const ledger = await loadEvidenceLedgerFromJsonFile(command.input);
  const runtimeResult = runTraceAnalyzer(ledger);
  const version = options.runtimeVersion ?? defaultTraceRuntimeVersion;
  const runId = deterministicRunId(runtimeResult, version);
  const completedAtDate = currentDate(options);
  const outputPaths = analysisArtifactPaths(command.out);
  const activeAnswer = composeActiveAnswer(runtimeResult);
  const run = runMetadataSchema.parse({
    runId,
    runtimeVersion: version,
    command: formatAnalyzeCommand(command),
    measurementDate: ledger.measurementDate,
    startedAt: startedAtDate.toISOString(),
    completedAt: completedAtDate.toISOString(),
    durationMs: Math.max(0, completedAtDate.getTime() - startedAtDate.getTime()),
    inputPath: command.input,
    outputDirectory: command.out,
    warnings: ledger.warnings.map((warning) => warning.message).sort(compareStrings)
  });
  const report = composeReport({
    ...runtimeResult,
    run
  });
  const executionLog = composeExecutionLog({
    ...runtimeResult,
    run,
    inputPath: command.input,
    outputPaths,
    activeAnswer
  });

  await mkdir(command.out, { recursive: true });
  await writeAnalysisArtifacts(outputPaths, {
    report,
    executionLog,
    activeAnswer
  });

  return {
    command: command.command,
    input: command.input,
    out: command.out,
    status: "completed",
    runId,
    reviewStatus: runtimeResult.review.status,
    answerMode: activeAnswer.mode,
    outputs: outputPaths
  };
}

function currentDate(options: AnalyzeRunOptions): Date {
  return options.now?.() ?? new Date();
}

function formatAnalyzeCommand(command: AnalyzeCommand): string {
  return `trace analyze --input ${command.input} --out ${command.out}`;
}

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}
