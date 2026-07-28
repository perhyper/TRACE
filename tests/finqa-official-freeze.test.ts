import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import {
  finQaOfficialRequiredFrozenPaths,
  hashFinQaOfficialDefinitionPathSet,
  loadAndVerifyFinQaOfficialFreeze
} from "../src/benchmark/finqa/official-freeze.js";
import type {
  FinQaOfficialFreeze
} from "../src/benchmark/finqa/official-freeze.js";

const execFileAsync = promisify(execFile);
const benchmarkId = "trace-finqa-freeze-test";
const configRelativePath = "eval/config.json";
const preregistrationRelativePath = "eval/preregistration.md";
const freezeRelativePath = "eval/freeze.json";
const frozenPaths = [
  configRelativePath,
  preregistrationRelativePath,
  ...finQaOfficialRequiredFrozenPaths
] as const;

describe("FinQA official definition freeze", () => {
  it("accepts the single committed freeze-only delta and verifies the frozen path hash", async () => {
    const fixture = await createFrozenRepository();

    try {
      const verified = await loadAndVerifyFinQaOfficialFreeze({
        repositoryRoot: fixture.root,
        configPath: fixture.configPath,
        freezePath: fixture.freezePath,
        benchmarkId
      });

      expect(verified).toMatchObject({
        record: fixture.record,
        currentHead: fixture.freezeCommit,
        frozenPathSetSha256:
          fixture.record.frozenPathSetSha256,
        frozenFileCount: fixture.record.frozenFileCount
      });
      expect(verified.freezeManifestSha256).toBe(
        sha256(fixture.freezeText)
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a freeze commit that changes any path besides the freeze manifest", async () => {
    const fixture = await createFrozenRepository({
      includeUnexpectedHeadDelta: true
    });

    try {
      await expect(
        loadAndVerifyFinQaOfficialFreeze({
          repositoryRoot: fixture.root,
          configPath: fixture.configPath,
          freezePath: fixture.freezePath,
          benchmarkId
        })
      ).rejects.toThrow(
        /changed paths other than the committed freeze manifest/u
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a freeze manifest whose frozen path-set hash is wrong", async () => {
    const fixture = await createFrozenRepository({
      corruptFrozenPathSetSha256: true
    });

    try {
      await expect(
        loadAndVerifyFinQaOfficialFreeze({
          repositoryRoot: fixture.root,
          configPath: fixture.configPath,
          freezePath: fixture.freezePath,
          benchmarkId
        })
      ).rejects.toThrow(/frozen path-set SHA-256 mismatch/u);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

interface FrozenRepositoryFixture {
  readonly root: string;
  readonly configPath: string;
  readonly freezePath: string;
  readonly freezeCommit: string;
  readonly freezeText: string;
  readonly record: FinQaOfficialFreeze;
}

async function createFrozenRepository(options: {
  readonly includeUnexpectedHeadDelta?: boolean;
  readonly corruptFrozenPathSetSha256?: boolean;
} = {}): Promise<FrozenRepositoryFixture> {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "trace-finqa-freeze-test-")
  );
  const root = await realpath(temporaryRoot);
  const configPath = join(root, configRelativePath);
  const freezePath = join(root, freezeRelativePath);

  await Promise.all([
    mkdir(join(root, "eval"), { recursive: true }),
    ...finQaOfficialRequiredFrozenPaths.map((path) =>
      mkdir(dirname(join(root, path)), { recursive: true })
    )
  ]);
  await Promise.all([
    writeFile(
      configPath,
      `${JSON.stringify({ benchmarkId })}\n`,
      "utf8"
    ),
    writeFile(
      join(root, preregistrationRelativePath),
      "# Frozen preregistration\n",
      "utf8"
    ),
    ...finQaOfficialRequiredFrozenPaths.map((path) =>
      writeFile(
        join(root, path),
        `fixture for ${path}\n`,
        "utf8"
      )
    )
  ]);

  await git(root, ["init", "--quiet"]);
  await git(root, ["config", "user.name", "TRACE Test"]);
  await git(root, [
    "config",
    "user.email",
    "trace-test@example.invalid"
  ]);
  await git(root, ["config", "commit.gpgsign", "false"]);
  await git(root, ["add", "."]);
  await git(root, [
    "commit",
    "--quiet",
    "-m",
    "freeze definition"
  ]);

  const definitionCommit = await git(root, [
    "rev-parse",
    "HEAD"
  ]);
  const definitionTree = await git(root, [
    "rev-parse",
    "HEAD^{tree}"
  ]);
  const pathSet = await hashFinQaOfficialDefinitionPathSet({
    repositoryRoot: root,
    definitionCommit,
    frozenPaths
  });
  const record: FinQaOfficialFreeze = {
    schemaVersion: "trace.official-benchmark-freeze.v1",
    benchmarkId,
    status: "frozen-before-registered-generation",
    definitionCommit,
    definitionTree,
    freezeManifestPath: freezeRelativePath,
    finQaConfigPath: configRelativePath,
    preregistrationPath: preregistrationRelativePath,
    frozenPathSetAlgorithm: "trace.freeze-tree-hash.v1",
    frozenPaths: [...frozenPaths],
    frozenFileCount: pathSet.fileCount,
    frozenPathSetSha256:
      options.corruptFrozenPathSetSha256 === true
        ? "f".repeat(64)
        : pathSet.sha256,
    allowedHeadDelta: [freezeRelativePath],
    mtragRepositoryCommit: "1".repeat(40)
  };
  const freezeText = `${JSON.stringify(record, null, 2)}\n`;

  await writeFile(freezePath, freezeText, "utf8");

  if (options.includeUnexpectedHeadDelta === true) {
    await writeFile(
      join(root, "unexpected.txt"),
      "not part of the allowed freeze delta\n",
      "utf8"
    );
  }

  await git(root, ["add", "."]);
  await git(root, [
    "commit",
    "--quiet",
    "-m",
    "commit freeze manifest"
  ]);

  return {
    root,
    configPath,
    freezePath,
    freezeCommit: await git(root, ["rev-parse", "HEAD"]),
    freezeText,
    record
  };
}

async function git(
  repositoryRoot: string,
  args: readonly string[]
): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8"
  });

  return stdout.trim();
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
