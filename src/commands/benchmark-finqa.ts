import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type {
  BenchmarkFinQaCommand
} from "../cli/args.js";
import {
  benchmarkFinQaMechanisms
} from "../benchmark/finqa/benchmark.js";
import {
  loadVerifiedFinQaDataset
} from "../benchmark/finqa/dataset.js";

export interface BenchmarkFinQaResult {
  readonly command: "benchmark-finqa";
  readonly status: "completed";
  readonly dataset: "FinQA";
  readonly datasetCommit: string;
  readonly caseCount: number;
  readonly candidateCount: number;
  readonly out: string;
  readonly resultSha256: string;
}

export async function runBenchmarkFinQa(
  command: BenchmarkFinQaCommand
): Promise<BenchmarkFinQaResult> {
  const verifiedDataset = await loadVerifiedFinQaDataset({
    datasetDirectory: command.dataset,
    manifestPath: command.manifest
  });
  const benchmark = benchmarkFinQaMechanisms({
    cases: verifiedDataset.cases,
    manifest: verifiedDataset.manifest,
    verifiedSplits: verifiedDataset.splits
  });
  const serialized = `${JSON.stringify(benchmark, null, 2)}\n`;
  const outputPath = resolve(command.out);

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, serialized, "utf8");

  return {
    command: "benchmark-finqa",
    status: "completed",
    dataset: "FinQA",
    datasetCommit: verifiedDataset.manifest.commit,
    caseCount: benchmark.profile.caseCount,
    candidateCount: benchmark.candidates.total,
    out: outputPath,
    resultSha256: createHash("sha256").update(serialized).digest("hex")
  };
}
