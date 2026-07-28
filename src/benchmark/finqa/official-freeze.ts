import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import {
  isAbsolute,
  relative,
  resolve,
  sep
} from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

const execFileAsync = promisify(execFile);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const gitObjectSchema = z.string().regex(/^[a-f0-9]{40}$/u);
export const finQaOfficialRequiredFrozenPaths = [
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "src/cli.ts",
  "src/cli/args.ts",
  "src/commands/benchmark-finqa-official.ts",
  "src/benchmark/finqa",
  "scripts/benchmark_mtrag_fiqa.py",
  "eval/benchmark/adaptive-web-rag-comparison-v1.json",
  "eval/benchmark/v2-design-proposal.md",
  "references/benchmark-evaluation-literature.md",
  "eval/public-datasets/finqa/manifest.json",
  "eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json",
  "eval/public-datasets/finqa/property-pilot-v1.json",
  "tests"
] as const;
const relativePathSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !isAbsolute(value), {
    message: "Official freeze paths must be relative"
  })
  .refine(
    (value) =>
      !value
        .split(/[\\/]/u)
        .some((segment) => segment === ".."),
    {
      message: "Official freeze paths cannot traverse parent directories"
    }
  );

export const finQaOfficialFreezeSchema = z
  .object({
    schemaVersion: z.literal(
      "trace.official-benchmark-freeze.v1"
    ),
    benchmarkId: z.string().trim().min(1),
    status: z.literal("frozen-before-registered-generation"),
    definitionCommit: gitObjectSchema,
    definitionTree: gitObjectSchema,
    freezeManifestPath: relativePathSchema,
    finQaConfigPath: relativePathSchema,
    preregistrationPath: relativePathSchema,
    frozenPathSetAlgorithm: z.literal(
      "trace.freeze-tree-hash.v1"
    ),
    frozenPaths: z.array(relativePathSchema).min(1),
    frozenFileCount: z.number().int().positive(),
    frozenPathSetSha256: sha256Schema,
    allowedHeadDelta: z
      .array(relativePathSchema)
      .length(1),
    mtragRepositoryCommit: gitObjectSchema
  })
  .strict()
  .superRefine((record, context) => {
    if (new Set(record.frozenPaths).size !== record.frozenPaths.length) {
      context.addIssue({
        code: "custom",
        path: ["frozenPaths"],
        message: "Official freeze paths must be unique"
      });
    }

    if (
      record.allowedHeadDelta[0] !== record.freezeManifestPath
    ) {
      context.addIssue({
        code: "custom",
        path: ["allowedHeadDelta"],
        message:
          "The only allowed post-definition path is the freeze manifest itself"
      });
    }

    for (const requiredPath of [
      record.finQaConfigPath,
      record.preregistrationPath,
      ...finQaOfficialRequiredFrozenPaths
    ]) {
      if (!pathCoveredBySet(requiredPath, record.frozenPaths)) {
        context.addIssue({
          code: "custom",
          path: ["frozenPaths"],
          message: `Official freeze path set does not cover ${requiredPath}`
        });
      }
    }
  });

export type FinQaOfficialFreeze = z.infer<
  typeof finQaOfficialFreezeSchema
>;

export interface FinQaOfficialFreezeVerification {
  readonly record: FinQaOfficialFreeze;
  readonly currentHead: string;
  readonly freezeManifestSha256: string;
  readonly frozenPathSetSha256: string;
  readonly frozenFileCount: number;
}

export async function loadAndVerifyFinQaOfficialFreeze(options: {
  readonly repositoryRoot: string;
  readonly configPath: string;
  readonly freezePath: string;
  readonly benchmarkId: string;
}): Promise<FinQaOfficialFreezeVerification> {
  const repositoryRoot = await realpath(
    resolve(options.repositoryRoot)
  );
  const gitRoot = await realpath(
    resolve(
    (
      await git(repositoryRoot, [
        "rev-parse",
        "--show-toplevel"
      ])
    ).trim()
    )
  );

  if (gitRoot !== repositoryRoot) {
    throw new Error(
      `FinQA official benchmark must run from the Git repository root ${gitRoot}`
    );
  }

  const freezeRelativePath = repositoryRelativePath(
    repositoryRoot,
    options.freezePath
  );
  const configRelativePath = repositoryRelativePath(
    repositoryRoot,
    options.configPath
  );
  const freezeBytes = await readFile(options.freezePath);
  let parsed: unknown;

  try {
    parsed = JSON.parse(freezeBytes.toString("utf8")) as unknown;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown JSON parse error";

    throw new Error(
      `Invalid FinQA official freeze JSON: ${message}`
    );
  }

  const record = finQaOfficialFreezeSchema.parse(parsed);

  if (record.benchmarkId !== options.benchmarkId) {
    throw new Error(
      "FinQA official freeze benchmark ID differs from the preregistration"
    );
  }
  if (record.freezeManifestPath !== freezeRelativePath) {
    throw new Error(
      "FinQA official freeze path differs from its committed path lock"
    );
  }
  if (record.finQaConfigPath !== configRelativePath) {
    throw new Error(
      "FinQA official config path differs from the freeze path lock"
    );
  }

  const [currentHead, definitionTree, committedFreeze, headCount] =
    await Promise.all([
      git(repositoryRoot, ["rev-parse", "HEAD"]),
      git(repositoryRoot, [
        "rev-parse",
        `${record.definitionCommit}^{tree}`
      ]),
      git(repositoryRoot, [
        "show",
        `HEAD:${freezeRelativePath}`
      ]),
      git(repositoryRoot, [
        "rev-list",
        "--count",
        `${record.definitionCommit}..HEAD`
      ])
    ]);

  if (currentHead.trim() === record.definitionCommit) {
    throw new Error(
      "FinQA official freeze manifest must be committed after the definition commit"
    );
  }
  if (definitionTree.trim() !== record.definitionTree) {
    throw new Error(
      "FinQA official definition tree differs from the freeze lock"
    );
  }
  if (committedFreeze !== freezeBytes.toString("utf8")) {
    throw new Error(
      "FinQA official freeze manifest is not the exact committed HEAD blob"
    );
  }
  if (Number.parseInt(headCount.trim(), 10) !== 1) {
    throw new Error(
      "FinQA official run HEAD must be the single freeze commit immediately after the definition commit"
    );
  }

  await assertGitSuccess(repositoryRoot, [
    "merge-base",
    "--is-ancestor",
    record.definitionCommit,
    "HEAD"
  ]);
  const changedPaths = splitGitLines(
    await git(repositoryRoot, [
      "diff",
      "--name-only",
      record.definitionCommit,
      "HEAD"
    ])
  );
  const allowedHeadDelta = [...record.allowedHeadDelta].sort(
    compareStrings
  );

  if (
    changedPaths.length !== allowedHeadDelta.length ||
    changedPaths.some(
      (path, index) => path !== allowedHeadDelta[index]
    )
  ) {
    throw new Error(
      "FinQA official freeze commit changed paths other than the committed freeze manifest"
    );
  }

  const frozenFiles = splitGitLines(
    await git(repositoryRoot, [
      "ls-tree",
      "-r",
      "--name-only",
      record.definitionCommit,
      "--",
      ...record.frozenPaths
    ])
  );

  for (const requiredPath of [
    record.finQaConfigPath,
    record.preregistrationPath,
    ...finQaOfficialRequiredFrozenPaths
  ]) {
    await assertGitSuccess(repositoryRoot, [
      "cat-file",
      "-e",
      `${record.definitionCommit}:${requiredPath}`
    ]);
  }

  if (frozenFiles.length !== record.frozenFileCount) {
    throw new Error(
      `FinQA official frozen file count mismatch: expected ${String(record.frozenFileCount)}, received ${String(frozenFiles.length)}`
    );
  }

  await assertGitSuccess(repositoryRoot, [
    "diff",
    "--quiet",
    record.definitionCommit,
    "--",
    ...record.frozenPaths
  ]);
  const frozenPathSetSha256 = await hashTrackedPathSet(
    repositoryRoot,
    frozenFiles
  );

  if (frozenPathSetSha256 !== record.frozenPathSetSha256) {
    throw new Error(
      `FinQA official frozen path-set SHA-256 mismatch: expected ${record.frozenPathSetSha256}, received ${frozenPathSetSha256}`
    );
  }

  return {
    record,
    currentHead: currentHead.trim(),
    freezeManifestSha256: createHash("sha256")
      .update(freezeBytes)
      .digest("hex"),
    frozenPathSetSha256,
    frozenFileCount: frozenFiles.length
  };
}

export async function hashFinQaOfficialDefinitionPathSet(options: {
  readonly repositoryRoot: string;
  readonly definitionCommit: string;
  readonly frozenPaths: readonly string[];
}): Promise<{
  readonly sha256: string;
  readonly fileCount: number;
  readonly files: readonly string[];
}> {
  const files = splitGitLines(
    await git(options.repositoryRoot, [
      "ls-tree",
      "-r",
      "--name-only",
      options.definitionCommit,
      "--",
      ...options.frozenPaths
    ])
  );

  return {
    sha256: await hashGitObjectPathSet(
      options.repositoryRoot,
      options.definitionCommit,
      files
    ),
    fileCount: files.length,
    files
  };
}

async function hashTrackedPathSet(
  repositoryRoot: string,
  files: readonly string[]
): Promise<string> {
  const hash = createHash("sha256");

  hash.update("trace.freeze-tree-hash.v1\n");
  for (const path of files) {
    const bytes = await readFile(resolve(repositoryRoot, path));

    updatePathSetHash(hash, path, bytes);
  }

  return hash.digest("hex");
}

async function hashGitObjectPathSet(
  repositoryRoot: string,
  commit: string,
  files: readonly string[]
): Promise<string> {
  const hash = createHash("sha256");

  hash.update("trace.freeze-tree-hash.v1\n");
  for (const path of files) {
    const bytes = Buffer.from(
      await git(repositoryRoot, ["show", `${commit}:${path}`]),
      "utf8"
    );

    updatePathSetHash(hash, path, bytes);
  }

  return hash.digest("hex");
}

function updatePathSetHash(
  hash: ReturnType<typeof createHash>,
  path: string,
  bytes: Buffer
): void {
  hash.update(`path:${String(path.length)}:${path}\n`);
  hash.update(`bytes:${String(bytes.length)}\n`);
  hash.update(bytes);
  hash.update("\n");
}

function repositoryRelativePath(
  repositoryRoot: string,
  path: string
): string {
  const relativePath = relative(
    repositoryRoot,
    resolve(path)
  )
    .split(sep)
    .join("/");

  if (
    relativePath === "" ||
    relativePath === ".." ||
    relativePath.startsWith("../") ||
    isAbsolute(relativePath)
  ) {
    throw new Error(
      `FinQA official path must stay inside the repository: ${path}`
    );
  }

  return relativePath;
}

function pathCoveredBySet(
  path: string,
  frozenPaths: readonly string[]
): boolean {
  return frozenPaths.some(
    (frozenPath) =>
      path === frozenPath ||
      path.startsWith(`${frozenPath.replace(/\/+$/u, "")}/`)
  );
}

function splitGitLines(value: string): string[] {
  return value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .sort(compareStrings);
}

async function git(
  repositoryRoot: string,
  args: readonly string[]
): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  });

  return stdout;
}

async function assertGitSuccess(
  repositoryRoot: string,
  args: readonly string[]
): Promise<void> {
  await execFileAsync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  });
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
