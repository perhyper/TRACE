import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  renderActiveAnswerMarkdown,
  serializeActiveAnswerJson
} from "../answers/answer.js";
import type {
  ActiveAnswer,
  ExecutionLog,
  Report
} from "../domain/schemas.js";
import {
  renderMarkdownReport,
  serializeExecutionLog,
  serializeReportJson
} from "./report.js";
import type { ReportOutputPaths } from "./report.js";

export interface AnalysisArtifactPaths extends ReportOutputPaths {
  readonly activeAnswerJson: string;
  readonly activeAnswerMarkdown: string;
}

export function analysisArtifactPaths(
  outputDirectory: string
): AnalysisArtifactPaths {
  return {
    jsonReport: join(outputDirectory, "report.json"),
    markdownReport: join(outputDirectory, "report.md"),
    executionLog: join(outputDirectory, "execution-log.json"),
    activeAnswerJson: join(outputDirectory, "active-answer.json"),
    activeAnswerMarkdown: join(outputDirectory, "active-answer.md")
  };
}

export async function writeAnalysisArtifacts(
  paths: AnalysisArtifactPaths,
  artifacts: {
    readonly report: Report;
    readonly executionLog: ExecutionLog;
    readonly activeAnswer: ActiveAnswer;
  }
): Promise<void> {
  await Promise.all([
    writeFile(paths.jsonReport, serializeReportJson(artifacts.report), "utf8"),
    writeFile(
      paths.markdownReport,
      renderMarkdownReport(artifacts.report),
      "utf8"
    ),
    writeFile(
      paths.executionLog,
      serializeExecutionLog(artifacts.executionLog),
      "utf8"
    ),
    writeFile(
      paths.activeAnswerJson,
      serializeActiveAnswerJson(artifacts.activeAnswer),
      "utf8"
    ),
    writeFile(
      paths.activeAnswerMarkdown,
      renderActiveAnswerMarkdown(artifacts.activeAnswer),
      "utf8"
    )
  ]);
}
