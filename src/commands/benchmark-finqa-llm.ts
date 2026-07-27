import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  loadVerifiedFinQaDataset
} from "../benchmark/finqa/dataset.js";
import {
  scoreFinQaLlmPilot,
  selectFinQaLlmPilotCases
} from "../benchmark/finqa/llm-pilot.js";
import {
  generateFinQaCodexBatch,
  getCodexCliVersion,
  withFinQaPilotWorkspace
} from "../benchmark/finqa/llm-pilot-runner.js";
import type {
  FinQaLlmBatch
} from "../benchmark/finqa/llm-pilot.js";
import type {
  BenchmarkFinQaLlmCommand
} from "../cli/args.js";

export interface BenchmarkFinQaLlmResult {
  readonly command: "benchmark-finqa-llm";
  readonly status: "completed";
  readonly dataset: "FinQA";
  readonly datasetCommit: string;
  readonly model: string;
  readonly caseCount: number;
  readonly batchCount: number;
  readonly toolInvocationCount: 0;
  readonly out: string;
  readonly resultSha256: string;
}

export async function runBenchmarkFinQaLlm(
  command: BenchmarkFinQaLlmCommand
): Promise<BenchmarkFinQaLlmResult> {
  const verifiedDataset = await loadVerifiedFinQaDataset({
    datasetDirectory: command.dataset,
    manifestPath: command.manifest
  });
  const selectedCases = selectFinQaLlmPilotCases(
    verifiedDataset.cases,
    command.sampleSize
  );
  const codexCliVersion = await getCodexCliVersion(command.codexBinary);
  const batches = await withFinQaPilotWorkspace(
    async ({ directory, outputSchemaPath }) => {
      const generated: FinQaLlmBatch[] = [];
      const chunks = chunkCases(selectedCases, command.batchSize);

      for (const [index, cases] of chunks.entries()) {
        console.error(
          `Generating FinQA LLM batch ${String(index + 1)}/${String(chunks.length)} (${String(cases.length)} cases)`
        );
        generated.push(
          await generateFinQaCodexBatch({
            cases,
            batchIndex: index + 1,
            model: command.model,
            codexBinary: command.codexBinary,
            workingDirectory: directory,
            outputSchemaPath
          })
        );
      }

      return generated;
    }
  );
  const benchmark = scoreFinQaLlmPilot({
    selectedCases,
    manifest: verifiedDataset.manifest,
    verifiedSplits: verifiedDataset.splits,
    model: command.model,
    codexCliVersion,
    batchSize: command.batchSize,
    batches
  });
  const serialized = `${JSON.stringify(benchmark, null, 2)}\n`;
  const outputPath = resolve(command.out);

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, serialized, "utf8");

  return {
    command: "benchmark-finqa-llm",
    status: "completed",
    dataset: "FinQA",
    datasetCommit: verifiedDataset.manifest.commit,
    model: command.model,
    caseCount: benchmark.sampling.actualCaseCount,
    batchCount: benchmark.generation.batchCount,
    toolInvocationCount: 0,
    out: outputPath,
    resultSha256: createHash("sha256").update(serialized).digest("hex")
  };
}

function chunkCases<T>(
  values: readonly T[],
  chunkSize: number
): readonly (readonly T[])[] {
  const chunks: T[][] = [];

  for (let index = 0; index < values.length; index += chunkSize) {
    chunks.push(values.slice(index, index + chunkSize));
  }

  return chunks;
}
