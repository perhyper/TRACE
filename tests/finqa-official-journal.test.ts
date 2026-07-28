import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type {
  FinQaOfficialGenerationArm,
  FinQaOfficialGenerationBatch
} from "../src/benchmark/finqa/official.js";
import {
  FinQaOfficialJournal
} from "../src/benchmark/finqa/official-journal.js";
import type {
  FinQaOfficialJournalIdentity
} from "../src/benchmark/finqa/official-journal.js";

const caseIds = ["case-1", "case-2"] as const;
const identity: FinQaOfficialJournalIdentity = {
  schemaVersion: "trace.finqa-official-journal-header.v1",
  benchmarkId: "trace-journal-test",
  configSha256: "1".repeat(64),
  freezeManifestSha256: "2".repeat(64),
  benchmarkRunCommit: "3".repeat(40),
  sampleCaseIdsSha256: "4".repeat(64),
  model: "test-model",
  codexCliVersion: "codex-cli test"
};

describe("FinQA official append-only journal", () => {
  it("creates a new journal and resumes its committed batches", async () => {
    const fixture = await journalFixture();

    try {
      const created = await FinQaOfficialJournal.open({
        path: fixture.path,
        expectedIdentity: identity,
        expectedCaseIds: caseIds
      });

      await expect(created.snapshot()).resolves.toMatchObject({
        initialBatchCount: 0,
        batchCount: 0,
        resumedFromExistingJournal: false
      });

      const direct = generationBatch(
        "direct-llm",
        1,
        caseIds[0]
      );
      await expect(created.append(direct)).resolves.toEqual(direct);

      const resumed = await FinQaOfficialJournal.open({
        path: fixture.path,
        expectedIdentity: identity,
        expectedCaseIds: caseIds
      });

      expect(resumed.get("direct-llm", 1)).toEqual(direct);
      await expect(resumed.snapshot()).resolves.toMatchObject({
        initialBatchCount: 1,
        batchCount: 1,
        resumedFromExistingJournal: true
      });

      const structured = generationBatch(
        "structured-llm",
        1,
        caseIds[0]
      );
      await resumed.append(structured);
      const completedSnapshot = await resumed.snapshot();

      expect(completedSnapshot).toMatchObject({
        initialBatchCount: 1,
        batchCount: 2,
        resumedFromExistingJournal: true
      });
      expect(completedSnapshot.sha256).toBe(
        sha256(await readFile(fixture.path))
      );

      const reopened = await FinQaOfficialJournal.open({
        path: fixture.path,
        expectedIdentity: identity,
        expectedCaseIds: caseIds
      });

      expect(reopened.get("direct-llm", 1)).toEqual(direct);
      expect(reopened.get("structured-llm", 1)).toEqual(
        structured
      );
      expect((await reopened.snapshot()).initialBatchCount).toBe(2);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("allows paired arms at one batch index but rejects a duplicate arm/index", async () => {
    const fixture = await journalFixture();

    try {
      const journal = await FinQaOfficialJournal.open({
        path: fixture.path,
        expectedIdentity: identity,
        expectedCaseIds: caseIds
      });
      const direct = generationBatch(
        "direct-llm",
        1,
        caseIds[0]
      );
      const structured = generationBatch(
        "structured-llm",
        1,
        caseIds[0]
      );

      await journal.append(direct);
      await journal.append(structured);
      await expect(journal.append(direct)).rejects.toThrow(
        /already contains direct-llm:1/u
      );

      const lines = (await readFile(fixture.path, "utf8"))
        .split(/\r?\n/u)
        .filter((line) => line.length > 0);

      expect(lines).toHaveLength(3);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("fails closed when a valid record is modified without rebuilding the hash chain", async () => {
    const fixture = await journalFixture();

    try {
      const journal = await FinQaOfficialJournal.open({
        path: fixture.path,
        expectedIdentity: identity,
        expectedCaseIds: caseIds
      });

      await journal.append(
        generationBatch("direct-llm", 1, caseIds[0])
      );
      await journal.append(
        generationBatch("direct-llm", 2, caseIds[1])
      );

      const lines = (await readFile(fixture.path, "utf8"))
        .split(/\r?\n/u)
        .filter((line) => line.length > 0);
      const firstRecord = lines[1];

      if (firstRecord === undefined) {
        throw new Error("Journal test fixture is missing record one");
      }

      const tamperedFirstRecord = firstRecord.replace(
        '"inputTokens":10',
        '"inputTokens":11'
      );

      expect(tamperedFirstRecord).not.toBe(firstRecord);
      lines[1] = tamperedFirstRecord;
      await writeFile(
        fixture.path,
        `${lines.join("\n")}\n`,
        "utf8"
      );

      await expect(
        FinQaOfficialJournal.open({
          path: fixture.path,
          expectedIdentity: identity,
          expectedCaseIds: caseIds
        })
      ).rejects.toThrow(/hash chain failed at sequence 2/u);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

async function journalFixture(): Promise<{
  readonly root: string;
  readonly path: string;
}> {
  const root = await mkdtemp(
    join(tmpdir(), "trace-finqa-journal-test-")
  );

  return {
    root,
    path: join(root, "nested", "official.jsonl")
  };
}

function generationBatch(
  arm: FinQaOfficialGenerationArm,
  batchIndex: number,
  caseId: string
): FinQaOfficialGenerationBatch {
  const candidates =
    arm === "direct-llm"
      ? [
          {
            caseId,
            abstain: false as const,
            answer: 6,
            confidence: 0.8,
            evidenceIds: ["text_0"]
          }
        ]
      : [
          {
            caseId,
            abstain: false as const,
            answer: 6,
            confidence: 0.8,
            evidenceIds: ["text_0"],
            program: "subtract(10, 4)"
          }
        ];
  const eventTraceManifest = [
    { eventType: "thread.started", itemType: null },
    { eventType: "turn.started", itemType: null },
    { eventType: "item.completed", itemType: "agent_message" },
    { eventType: "turn.completed", itemType: null }
  ];

  return {
    arm,
    batchIndex,
    caseIds: [caseId],
    promptSha256: sha256(`prompt:${arm}:${String(batchIndex)}`),
    candidates,
    failure: null,
    usage: {
      inputTokens: 10,
      cachedInputTokens: 2,
      outputTokens: 4,
      reasoningOutputTokens: 1
    },
    startedAtUtc: "2026-07-28T00:00:00.000Z",
    completedAtUtc: "2026-07-28T00:00:01.000Z",
    durationMs: 1_000,
    toolInvocationCount: 0,
    eventTraceValidated: true,
    eventTraceManifest,
    eventTraceSha256: sha256(
      JSON.stringify(eventTraceManifest)
    ),
    eventCount: eventTraceManifest.length
  };
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
