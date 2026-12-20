import { execFile } from "node:child_process";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  afterEach,
  describe,
  expect,
  it
} from "vitest";

import {
  parseLocalRagArgs,
  runLocalRagCommand
} from "../scripts/local-rag.js";
import {
  localRagCaptureManifestSchema,
  localRagWorkOrderSchema
} from "../src/research/local-rag.js";

const executeFile = promisify(execFile);
const repositoryRoot = dirname(
  fileURLToPath(new URL("../package.json", import.meta.url))
);
const evidenceFixture = join(
  repositoryRoot,
  "fixtures/evidence/revolut-2025-evidence-bundle.json"
);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) =>
      rm(path, { recursive: true, force: true })
    )
  );
});

describe("local RAG workflow script", () => {
  it("has a runnable package entrypoint and rejects duplicate singleton flags", async () => {
    const { stdout } = await executeFile(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/local-rag.ts",
        "--help"
      ],
      { cwd: repositoryRoot }
    );

    expect(stdout).toContain(
      "npm run local-rag -- prepare"
    );
    expect(stdout).toContain("The script never invokes Brave");
    expect(() =>
      parseLocalRagArgs([
        "prepare",
        "--input",
        "one.json",
        "--input",
        "two.json",
        "--spec",
        "spec.json",
        "--session",
        "tmp/session"
      ])
    ).toThrow("Duplicate argument: --input");
    expect(() =>
      parseLocalRagArgs([
        "add",
        "--captured-at",
        "2020-01-01T00:00:00.000Z"
      ])
    ).toThrow("Unknown argument: --captured-at");
  });

  it("prepares, stages, verifies, and runs a browser-capture-only research session", async () => {
    const temporaryRoot = await mkdtemp(
      join(tmpdir(), "trace-local-rag-script-")
    );
    temporaryRoots.push(temporaryRoot);
    const specificationPath = join(
      temporaryRoot,
      "specification.json"
    );
    const sessionPath = join(temporaryRoot, "session");
    const outputPath = join(temporaryRoot, "output");

    await writeFile(
      specificationPath,
      serializeJson(localRagSpecification()),
      "utf8"
    );
    await runLocalRagCommand(
      parseLocalRagArgs([
        "prepare",
        "--input",
        evidenceFixture,
        "--spec",
        specificationPath,
        "--session",
        sessionPath
      ])
    );

    const workOrder = localRagWorkOrderSchema.parse(
      JSON.parse(
        await readFile(
          join(sessionPath, "work-order.json"),
          "utf8"
        )
      ) as unknown
    );
    const requiredItems = workOrder.workItems.filter(
      (item) =>
        item.researchIntent === "peer-cohort" ||
        item.researchIntent === "peer-market-position"
    );

    expect(
      requiredItems.filter(
        (item) => item.researchIntent === "peer-cohort"
      )
    ).toHaveLength(3);
    expect(
      requiredItems
        .filter(
          (item) =>
            item.researchIntent === "peer-market-position"
        )
        .map((item) => item.stage)
        .sort()
    ).toEqual(["initial", "recovery-1", "recovery-2"]);

    await writeFile(
      join(sessionPath, ".local-rag.lock"),
      "held by test\n",
      "utf8"
    );
    await expect(
      runLocalRagCommand(
        parseLocalRagArgs([
          "run",
          "--session",
          sessionPath,
          "--out",
          outputPath
        ])
      )
    ).rejects.toThrow(
      "already being modified or run"
    );
    await unlink(join(sessionPath, ".local-rag.lock"));

    const captureStart = Date.now();

    for (const [index, item] of requiredItems.entries()) {
      const sourcePath = join(
        temporaryRoot,
        `source-${String(index)}.html`
      );
      const cohortPeer = item.allowedCohortPeerNames[0];
      const documentText =
        item.researchIntent === "peer-cohort"
          ? `${cohortPeer ?? "Peer"} had a company valuation of USD ${String(index + 4)} billion on 2026-03-01.`
          : marketDocumentText(item.stage);

      await writeFile(
        sourcePath,
        `<html><head><title>Source ${String(index)}</title><meta property="article:published_time" content="2026-03-20T08:00:00Z"></head><body><p>${documentText}</p></body></html>`,
        "utf8"
      );

      await runLocalRagCommand(
        parseLocalRagArgs([
          "add",
          "--session",
          sessionPath,
          "--work-item",
          item.id,
          "--file",
          sourcePath,
          "--source-url",
          `https://publisher-${String(index)}.example/source.html`,
          "--title",
          `Source ${String(index)}`,
          "--source-class",
          "news",
          "--capture-method",
          "codex-browser",
          "--content-type",
          "text/html",
          "--published-date",
          "2026-03-20",
          ...(item.researchIntent === "peer-cohort"
            ? ["--cohort-peer", required(cohortPeer)]
            : [])
        ])
      );
    }

    const manifest = localRagCaptureManifestSchema.parse(
      JSON.parse(
        await readFile(
          join(sessionPath, "capture-manifest.json"),
          "utf8"
        )
      ) as unknown
    );

    expect(manifest.captures).toHaveLength(6);
    const captureEnd = Date.now();

    expect(
      manifest.captures.every((capture) => {
        const capturedAt = Date.parse(capture.capturedAt);

        return (
          capturedAt >= captureStart &&
          capturedAt <= captureEnd
        );
      })
    ).toBe(true);

    const runResult = await runLocalRagCommand(
      parseLocalRagArgs([
        "run",
        "--session",
        sessionPath,
        "--out",
        outputPath
      ])
    );
    const canonicalSessionPath = await realpath(sessionPath);

    expect(runResult).toMatchObject({
      command: "run",
      session: canonicalSessionPath,
      research: {
        command: "research",
        plan: join(
          canonicalSessionPath,
          "compiled-research-plan.json"
        )
      }
    });
    const researchLog = JSON.parse(
      await readFile(
        join(outputPath, "research-log.json"),
        "utf8"
      )
    ) as {
      readonly schemaVersion: string;
      readonly tasksExecuted: number;
      readonly rounds: readonly {
        readonly executions: readonly {
          readonly task: {
            readonly query: {
              readonly kind?: string;
            };
          };
        }[];
      }[];
    };

    expect(researchLog).toMatchObject({
      schemaVersion: "trace.research-log.v1"
    });
    expect(researchLog.tasksExecuted).toBe(6);
    expect(
      researchLog.rounds.flatMap((round) =>
        round.executions.map(
          (execution) => execution.task.query.kind
        )
      )
    ).toEqual(Array(6).fill("local-document"));
    const enrichedBundle = JSON.parse(
      await readFile(
        join(outputPath, "enriched-evidence-bundle.json"),
        "utf8"
      )
    ) as {
      readonly sourceRecords: readonly {
        readonly localCapture?: {
          readonly capturedAt: string;
          readonly captureMethod: string;
        };
      }[];
    };
    const capturedRecords = enrichedBundle.sourceRecords.filter(
      (record) => record.localCapture !== undefined
    );
    const manifestCaptureTimes = new Set(
      manifest.captures.map((capture) => capture.capturedAt)
    );

    expect(capturedRecords).toHaveLength(6);
    expect(
      capturedRecords.every(
        (record) =>
          record.localCapture?.captureMethod === "codex-browser" &&
          manifestCaptureTimes.has(
            required(record.localCapture).capturedAt
          )
      )
    ).toBe(true);
    expect(
      await readFile(
        join(outputPath, "report.md"),
        "utf8"
      )
    ).toContain("local:codex-browser @");

    const firstCapture = required(manifest.captures[0]);
    await writeFile(
      join(sessionPath, firstCapture.relativePath),
      "<html><body>tampered</body></html>",
      "utf8"
    );
    await expect(
      runLocalRagCommand(
        parseLocalRagArgs([
          "run",
          "--session",
          sessionPath,
          "--out",
          outputPath
        ])
      )
    ).rejects.toThrow(/byte length mismatch|SHA-256 mismatch/u);
  });
});

function localRagSpecification() {
  return {
    schemaVersion: "trace.local-rag-spec.v1",
    cohort: {
      rationale:
        "Compare scaled digital-finance platforms with similar regulation and consumer breadth.",
      selectionDimensions: {
        businessModel: ["digital financial platform"],
        geography: ["Europe", "United States"],
        scale: ["scaled platform"],
        maturity: ["late-stage or public"]
      },
      namedPeers: [
        {
          name: "Monzo",
          rationale: "Comparable UK digital banking platform."
        },
        {
          name: "N26",
          rationale: "Comparable European digital bank."
        },
        {
          name: "Chime",
          rationale: "Comparable scaled consumer fintech."
        }
      ],
      excludedPeers: [
        {
          name: "Revolut",
          rationale: "The target cannot be its own peer."
        }
      ]
    },
    policy: {
      maxRounds: 3,
      maxTasks: 20,
      maxTasksPerRound: 8
    }
  };
}

function marketDocumentText(stage: string): string {
  if (stage === "initial") {
    return "A public digital bank reported annual revenue growth of 30 percent in 2025.";
  }

  if (stage === "recovery-1") {
    return "A digital banking acquisition had a transaction value of USD 4 billion on 2026-03-01.";
  }

  return "The digital banking industry median enterprise-value-to-revenue multiple was 5x on 2026-03-10.";
}

function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function required<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error("Expected a test fixture value");
  }

  return value;
}
