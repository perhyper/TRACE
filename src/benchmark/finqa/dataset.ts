import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import {
  parseFinQaDatasetJson,
  parseFinQaManifestJson
} from "./contracts.js";
import type {
  FinQaLoadedCase,
  FinQaManifest,
  FinQaSplitName
} from "./contracts.js";

export interface FinQaVerifiedSplit {
  readonly name: FinQaSplitName;
  readonly relativePath: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly caseCount: number;
}

export interface FinQaVerifiedDataset {
  readonly manifest: FinQaManifest;
  readonly cases: readonly FinQaLoadedCase[];
  readonly splits: readonly FinQaVerifiedSplit[];
}

export class FinQaDatasetError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "FinQaDatasetError";
  }
}

export async function loadVerifiedFinQaDataset(options: {
  readonly datasetDirectory: string;
  readonly manifestPath: string;
}): Promise<FinQaVerifiedDataset> {
  const manifestText = await readFile(options.manifestPath, "utf8");
  const manifest = parseFinQaManifestJson(manifestText);
  const datasetRoot = resolve(options.datasetDirectory);
  const cases: FinQaLoadedCase[] = [];
  const verifiedSplits: FinQaVerifiedSplit[] = [];
  const seenIds = new Set<string>();

  for (const split of manifest.splits) {
    const splitPath = resolveDatasetPath(datasetRoot, split.relativePath);
    const buffer = await readFile(splitPath);
    const actualHash = createHash("sha256").update(buffer).digest("hex");

    if (actualHash !== split.sha256) {
      throw new FinQaDatasetError(
        `FinQA ${split.name} SHA-256 mismatch: expected ${split.sha256}, received ${actualHash}`
      );
    }

    const parsedCases = parseFinQaDatasetJson(buffer.toString("utf8"));

    if (parsedCases.length !== split.expectedCaseCount) {
      throw new FinQaDatasetError(
        `FinQA ${split.name} case count mismatch: expected ${String(split.expectedCaseCount)}, received ${String(parsedCases.length)}`
      );
    }

    for (const item of parsedCases) {
      if (seenIds.has(item.id)) {
        throw new FinQaDatasetError(`Duplicate FinQA case id across public splits: ${item.id}`);
      }

      seenIds.add(item.id);
      cases.push({
        split: split.name,
        item
      });
    }

    verifiedSplits.push({
      name: split.name,
      relativePath: split.relativePath,
      sha256: actualHash,
      byteLength: buffer.byteLength,
      caseCount: parsedCases.length
    });
  }

  const reportCount = new Set(cases.map(({ item }) => item.filename)).size;

  if (reportCount !== manifest.expectedReportCount) {
    throw new FinQaDatasetError(
      `FinQA report count mismatch: expected ${String(manifest.expectedReportCount)}, received ${String(reportCount)}`
    );
  }

  return {
    manifest,
    cases,
    splits: verifiedSplits
  };
}

function resolveDatasetPath(datasetRoot: string, relativePath: string): string {
  if (isAbsolute(relativePath)) {
    throw new FinQaDatasetError(`FinQA manifest path must be relative: ${relativePath}`);
  }

  const resolvedPath = resolve(datasetRoot, relativePath);
  const relativePathFromRoot = relative(datasetRoot, resolvedPath);

  if (
    relativePathFromRoot === ".." ||
    relativePathFromRoot.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(relativePathFromRoot)
  ) {
    throw new FinQaDatasetError(`FinQA manifest path escapes the dataset root: ${relativePath}`);
  }

  return resolvedPath;
}
