import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  loadVerifiedFinQaDataset
} from "../benchmark/finqa/dataset.js";
import {
  parseStoredFinQaLlmPilot,
  renderFinQaLlmBatchPrompt,
  scoreFinQaLlmPilot,
  selectFinQaLlmPilotCases
} from "../benchmark/finqa/llm-pilot.js";
import type {
  FinQaLlmBatch
} from "../benchmark/finqa/llm-pilot.js";
import type {
  BenchmarkFinQaLlmRescoreCommand
} from "../cli/args.js";

export interface BenchmarkFinQaLlmRescoreResult {
  readonly command: "benchmark-finqa-llm-rescore";
  readonly status: "completed";
  readonly dataset: "FinQA";
  readonly datasetCommit: string;
  readonly caseCount: number;
  readonly batchCount: number;
  readonly candidateSetSha256: string;
  readonly out: string;
  readonly resultSha256: string;
  readonly byteMatchesInput: boolean;
}

export async function runBenchmarkFinQaLlmRescore(
  command: BenchmarkFinQaLlmRescoreCommand
): Promise<BenchmarkFinQaLlmRescoreResult> {
  const inputPath = resolve(command.input);
  const outputPath = resolve(command.out);

  if (inputPath === outputPath) {
    throw new Error(
      "FinQA rescore input and output paths must be different"
    );
  }

  const verifiedDataset = await loadVerifiedFinQaDataset({
    datasetDirectory: command.dataset,
    manifestPath: command.manifest
  });
  const inputText = await readFile(inputPath, "utf8");
  const stored = parseStoredFinQaLlmPilot(inputText);

  if (stored.datasetCommit !== verifiedDataset.manifest.commit) {
    throw new Error(
      `Stored FinQA pilot commit ${stored.datasetCommit} does not match verified dataset commit ${verifiedDataset.manifest.commit}`
    );
  }

  const selectedCases = selectFinQaLlmPilotCases(
    verifiedDataset.cases,
    stored.actualCaseCount
  );
  const selectedCaseIds = selectedCases.map(({ item }) => item.id);

  if (
    selectedCaseIds.some(
      (caseId, index) => caseId !== stored.sampleCaseIds[index]
    )
  ) {
    throw new Error(
      "Stored FinQA sample IDs do not match the deterministic selector"
    );
  }

  validateStoredPromptHashes(selectedCases, stored.batches);

  const benchmark = scoreFinQaLlmPilot({
    selectedCases,
    manifest: verifiedDataset.manifest,
    verifiedSplits: verifiedDataset.splits,
    model: stored.model,
    codexCliVersion: stored.codexCliVersion,
    batchSize: stored.batchSize,
    batches: stored.batches
  });
  const serialized = `${JSON.stringify(benchmark, null, 2)}\n`;

  await mkdir(dirname(outputPath), { recursive: true });
  await writeAtomically(outputPath, serialized);

  return {
    command: "benchmark-finqa-llm-rescore",
    status: "completed",
    dataset: "FinQA",
    datasetCommit: verifiedDataset.manifest.commit,
    caseCount: benchmark.sampling.actualCaseCount,
    batchCount: benchmark.generation.batchCount,
    candidateSetSha256: benchmark.generation.candidateSetSha256,
    out: outputPath,
    resultSha256: createHash("sha256")
      .update(serialized)
      .digest("hex"),
    byteMatchesInput: serialized === inputText
  };
}

async function writeAtomically(
  outputPath: string,
  contents: string
): Promise<void> {
  const temporaryPath = `${outputPath}.tmp-${process.pid.toString()}-${randomUUID()}`;

  try {
    await writeFile(temporaryPath, contents, {
      encoding: "utf8",
      flag: "wx"
    });
    await rename(temporaryPath, outputPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

function validateStoredPromptHashes(
  selectedCases: Parameters<typeof renderFinQaLlmBatchPrompt>[0],
  batches: readonly FinQaLlmBatch[]
): void {
  const selectedById = new Map(
    selectedCases.map((item) => [item.item.id, item] as const)
  );

  for (const batch of batches) {
    const cases = batch.caseIds.map((caseId) => {
      const selected = selectedById.get(caseId);

      if (selected === undefined) {
        throw new Error(
          `Stored FinQA batch ${String(batch.batchIndex)} contains unselected case ${caseId}`
        );
      }

      return selected;
    });
    const actualPromptSha256 = createHash("sha256")
      .update(renderFinQaLlmBatchPrompt(cases))
      .digest("hex");

    if (actualPromptSha256 !== batch.promptSha256) {
      throw new Error(
        `Stored FinQA batch ${String(batch.batchIndex)} prompt SHA-256 mismatch: expected ${batch.promptSha256}, received ${actualPromptSha256}`
      );
    }
  }
}
