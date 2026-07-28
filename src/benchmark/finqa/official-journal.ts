import { createHash } from "node:crypto";
import {
  mkdir,
  open,
  readFile
} from "node:fs/promises";
import { dirname } from "node:path";

import { z } from "zod";

import type {
  FinQaOfficialGenerationArm,
  FinQaOfficialGenerationBatch
} from "./official.js";

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const nonNegativeIntegerSchema = z.number().int().nonnegative();
const usageSchema = z
  .object({
    inputTokens: nonNegativeIntegerSchema,
    cachedInputTokens: nonNegativeIntegerSchema,
    outputTokens: nonNegativeIntegerSchema,
    reasoningOutputTokens: nonNegativeIntegerSchema
  })
  .strict();
const eventManifestEntrySchema = z
  .object({
    eventType: z.string().min(1),
    itemType: z.string().nullable()
  })
  .strict();
const journalBatchSchema = z
  .object({
    arm: z.enum(["direct-llm", "structured-llm"]),
    batchIndex: z.number().int().positive(),
    caseIds: z.array(z.string().min(1)).length(1),
    promptSha256: sha256Schema,
    candidates: z.array(z.unknown()),
    failure: z
      .object({
        code: z.string().min(1),
        message: z.string().min(1)
      })
      .strict()
      .nullable(),
    usage: usageSchema,
    startedAtUtc: z.iso.datetime({ offset: true }),
    completedAtUtc: z.iso.datetime({ offset: true }),
    durationMs: z.number().nonnegative(),
    toolInvocationCount: nonNegativeIntegerSchema,
    eventTraceValidated: z.boolean(),
    eventTraceManifest: z.array(eventManifestEntrySchema),
    eventTraceSha256: sha256Schema,
    eventCount: nonNegativeIntegerSchema
  })
  .strict()
  .superRefine((batch, context) => {
    if (batch.eventTraceManifest.length !== batch.eventCount) {
      context.addIssue({
        code: "custom",
        path: ["eventTraceManifest"],
        message:
          "Journal batch event manifest length must equal eventCount"
      });
    }
    if (
      Date.parse(batch.completedAtUtc) <
      Date.parse(batch.startedAtUtc)
    ) {
      context.addIssue({
        code: "custom",
        path: ["completedAtUtc"],
        message: "Journal batch UTC interval is reversed"
      });
    }
  });

const journalHeaderSchema = z
  .object({
    schemaVersion: z.literal(
      "trace.finqa-official-journal-header.v1"
    ),
    benchmarkId: z.string().min(1),
    configSha256: sha256Schema,
    freezeManifestSha256: sha256Schema,
    benchmarkRunCommit: z.string().regex(/^[a-f0-9]{40}$/u),
    sampleCaseIdsSha256: sha256Schema,
    model: z.string().min(1),
    codexCliVersion: z.string().min(1),
    runStartedAtUtc: z.iso.datetime({ offset: true })
  })
  .strict();

const journalBatchRecordSchema = z
  .object({
    schemaVersion: z.literal(
      "trace.finqa-official-journal-batch.v1"
    ),
    sequence: z.number().int().positive(),
    previousRecordSha256: sha256Schema,
    recordedAtUtc: z.iso.datetime({ offset: true }),
    batch: journalBatchSchema
  })
  .strict();

export type FinQaOfficialJournalHeader = z.infer<
  typeof journalHeaderSchema
>;
export type FinQaOfficialJournalIdentity = Omit<
  FinQaOfficialJournalHeader,
  "runStartedAtUtc"
>;

export interface FinQaOfficialJournalSnapshot {
  readonly path: string;
  readonly header: FinQaOfficialJournalHeader;
  readonly initialBatchCount: number;
  readonly batchCount: number;
  readonly resumedFromExistingJournal: boolean;
  readonly sha256: string;
}

export class FinQaOfficialJournal {
  readonly path: string;
  readonly header: FinQaOfficialJournalHeader;
  readonly initialBatchCount: number;
  private readonly batchesByKey: Map<
    string,
    FinQaOfficialGenerationBatch
  >;
  private sequence: number;
  private previousRecordSha256: string;
  private appendQueue: Promise<void> = Promise.resolve();

  private constructor(options: {
    readonly path: string;
    readonly header: FinQaOfficialJournalHeader;
    readonly batches: readonly FinQaOfficialGenerationBatch[];
    readonly previousRecordSha256: string;
  }) {
    this.path = options.path;
    this.header = options.header;
    this.initialBatchCount = options.batches.length;
    this.sequence = options.batches.length;
    this.previousRecordSha256 = options.previousRecordSha256;
    this.batchesByKey = new Map(
      options.batches.map((batch) => [
        journalBatchKey(batch.arm, batch.batchIndex),
        batch
      ])
    );
  }

  static async open(options: {
    readonly path: string;
    readonly expectedIdentity: FinQaOfficialJournalIdentity;
    readonly expectedCaseIds: readonly string[];
  }): Promise<FinQaOfficialJournal> {
    let text: string | undefined;

    try {
      text = await readFile(options.path, "utf8");
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
      ) {
        throw error;
      }
    }

    if (text === undefined) {
      await mkdir(dirname(options.path), { recursive: true });
      const header = journalHeaderSchema.parse({
        ...options.expectedIdentity,
        runStartedAtUtc: new Date().toISOString()
      });
      const headerText = JSON.stringify(header);
      const handle = await open(options.path, "wx", 0o600);

      try {
        await handle.writeFile(`${headerText}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }

      return new FinQaOfficialJournal({
        path: options.path,
        header,
        batches: [],
        previousRecordSha256: hashText(headerText)
      });
    }

    const parsed = parseJournal(
      text,
      options.expectedIdentity,
      options.expectedCaseIds
    );

    return new FinQaOfficialJournal({
      path: options.path,
      header: parsed.header,
      batches: parsed.batches,
      previousRecordSha256: parsed.previousRecordSha256
    });
  }

  get(
    arm: FinQaOfficialGenerationArm,
    batchIndex: number
  ): FinQaOfficialGenerationBatch | undefined {
    return this.batchesByKey.get(
      journalBatchKey(arm, batchIndex)
    );
  }

  async append(
    batch: FinQaOfficialGenerationBatch
  ): Promise<FinQaOfficialGenerationBatch> {
    this.appendQueue = this.appendQueue.then(async () => {
      const key = journalBatchKey(batch.arm, batch.batchIndex);

      if (this.batchesByKey.has(key)) {
        throw new Error(
          `FinQA official journal already contains ${key}`
        );
      }

      const record = {
        schemaVersion:
          "trace.finqa-official-journal-batch.v1" as const,
        sequence: this.sequence + 1,
        previousRecordSha256: this.previousRecordSha256,
        recordedAtUtc: new Date().toISOString(),
        batch
      };
      const parsed = journalBatchRecordSchema.parse(record);
      const serialized = JSON.stringify(parsed);
      const handle = await open(this.path, "a", 0o600);

      try {
        await handle.writeFile(`${serialized}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }

      this.sequence = parsed.sequence;
      this.previousRecordSha256 = hashText(serialized);
      this.batchesByKey.set(key, batch);
    });

    await this.appendQueue;
    return batch;
  }

  async snapshot(): Promise<FinQaOfficialJournalSnapshot> {
    await this.appendQueue;
    const bytes = await readFile(this.path);

    return {
      path: this.path,
      header: this.header,
      initialBatchCount: this.initialBatchCount,
      batchCount: this.batchesByKey.size,
      resumedFromExistingJournal: this.initialBatchCount > 0,
      sha256: createHash("sha256").update(bytes).digest("hex")
    };
  }
}

function parseJournal(
  text: string,
  expectedIdentity: FinQaOfficialJournalIdentity,
  expectedCaseIds: readonly string[]
): {
  readonly header: FinQaOfficialJournalHeader;
  readonly batches: readonly FinQaOfficialGenerationBatch[];
  readonly previousRecordSha256: string;
} {
  const lines = text
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0);
  const headerText = lines[0];

  if (headerText === undefined) {
    throw new Error("FinQA official journal is empty");
  }

  const header = journalHeaderSchema.parse(
    JSON.parse(headerText) as unknown
  );

  const identity: FinQaOfficialJournalIdentity = {
    schemaVersion: header.schemaVersion,
    benchmarkId: header.benchmarkId,
    configSha256: header.configSha256,
    freezeManifestSha256: header.freezeManifestSha256,
    benchmarkRunCommit: header.benchmarkRunCommit,
    sampleCaseIdsSha256: header.sampleCaseIdsSha256,
    model: header.model,
    codexCliVersion: header.codexCliVersion
  };

  if (JSON.stringify(identity) !== JSON.stringify(expectedIdentity)) {
    throw new Error(
      "FinQA official journal header differs from the frozen run identity"
    );
  }

  const batches: FinQaOfficialGenerationBatch[] = [];
  const keys = new Set<string>();
  let previousRecordSha256 = hashText(headerText);

  for (const [index, line] of lines.slice(1).entries()) {
    const record = journalBatchRecordSchema.parse(
      JSON.parse(line) as unknown
    );

    if (
      record.sequence !== index + 1 ||
      record.previousRecordSha256 !== previousRecordSha256
    ) {
      throw new Error(
        `FinQA official journal hash chain failed at sequence ${String(index + 1)}`
      );
    }

    const expectedCaseId =
      expectedCaseIds[record.batch.batchIndex - 1];

    if (
      expectedCaseId === undefined ||
      record.batch.caseIds[0] !== expectedCaseId
    ) {
      throw new Error(
        `FinQA official journal batch ${String(record.batch.batchIndex)} differs from the frozen sample schedule`
      );
    }

    const key = journalBatchKey(
      record.batch.arm,
      record.batch.batchIndex
    );

    if (keys.has(key)) {
      throw new Error(
        `FinQA official journal contains duplicate batch ${key}`
      );
    }
    keys.add(key);
    batches.push(
      record.batch as FinQaOfficialGenerationBatch
    );
    previousRecordSha256 = hashText(line);
  }

  return {
    header,
    batches,
    previousRecordSha256
  };
}

function journalBatchKey(
  arm: FinQaOfficialGenerationArm,
  batchIndex: number
): string {
  return `${arm}:${String(batchIndex)}`;
}

function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
