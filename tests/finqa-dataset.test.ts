import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  FinQaDatasetError,
  loadVerifiedFinQaDataset
} from "../src/benchmark/finqa/dataset.js";
import type {
  FinQaCase,
  FinQaManifest,
  FinQaSplitName
} from "../src/benchmark/finqa/contracts.js";

describe("loadVerifiedFinQaDataset", () => {
  it("loads only files that match the pinned manifest", async () => {
    const fixture = await writeDatasetFixture();
    const result = await loadVerifiedFinQaDataset({
      datasetDirectory: fixture.datasetDirectory,
      manifestPath: fixture.manifestPath
    });

    expect(result.cases.map(({ split, item }) => [split, item.id])).toEqual([
      ["train", "train-case"],
      ["dev", "dev-case"],
      ["test", "test-case"]
    ]);
    expect(result.splits).toHaveLength(3);
    expect(result.splits.every((split) => split.caseCount === 1)).toBe(true);
  });

  it("rejects dataset bytes that differ from the pinned checksum", async () => {
    const fixture = await writeDatasetFixture();

    await writeFile(
      join(fixture.datasetDirectory, "dataset", "test.json"),
      "[]\n",
      "utf8"
    );

    await expect(
      loadVerifiedFinQaDataset({
        datasetDirectory: fixture.datasetDirectory,
        manifestPath: fixture.manifestPath
      })
    ).rejects.toThrow(FinQaDatasetError);
  });
});

async function writeDatasetFixture(): Promise<{
  readonly datasetDirectory: string;
  readonly manifestPath: string;
}> {
  const datasetDirectory = await mkdtemp(join(tmpdir(), "trace-finqa-dataset-"));
  const splitDirectory = join(datasetDirectory, "dataset");
  const manifestPath = join(datasetDirectory, "manifest.json");
  const splitNames = ["train", "dev", "test"] as const;
  const splits: FinQaManifest["splits"][number][] = [];

  await mkdir(splitDirectory);

  for (const split of splitNames) {
    const serialized = `${JSON.stringify([finQaCase(split)], null, 2)}\n`;
    const relativePath = `dataset/${split}.json` as const;

    await writeFile(join(datasetDirectory, relativePath), serialized, "utf8");
    splits.push({
      name: split,
      relativePath,
      sha256: createHash("sha256").update(serialized).digest("hex"),
      expectedCaseCount: 1
    });
  }

  const manifest: FinQaManifest = {
    schemaVersion: "trace.public-dataset-manifest.v1",
    dataset: "FinQA",
    repositoryUrl: "https://github.com/czyssrs/FinQA",
    paperUrl: "https://aclanthology.org/2021.emnlp-main.300/",
    commit: "0f16e2867befa6840783e58be38c9efb9229d742",
    license: "MIT",
    expectedReportCount: 3,
    splits
  };

  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );

  return {
    datasetDirectory,
    manifestPath
  };
}

function finQaCase(split: FinQaSplitName): FinQaCase {
  return {
    id: `${split}-case`,
    filename: `${split}-report.pdf`,
    pre_text: [`The ${split} report records one and two.`],
    post_text: [],
    table: [["metric", "value"], ["sample", "1"]],
    qa: {
      question: "What is one plus two?",
      answer: "3",
      program: "add(1, 2)",
      gold_inds: {
        text_0: `The ${split} report records one and two.`
      },
      exe_ans: 3
    }
  };
}
