import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  open,
  realpath
} from "node:fs/promises";
import {
  isAbsolute,
  relative,
  resolve,
  sep,
  win32
} from "node:path";

import { z } from "zod";

import {
  cohortPeerNameSchema,
  factResearchIntentSchema,
  factSubjectRoleSchema,
  isoDateSchema,
  isoDateTimeSchema,
  sourceClassSchema
} from "../../domain/schemas.js";
import {
  extractResearchDocumentBytes,
  ResearchDocumentProviderError
} from "../../providers/research-document.js";
import type {
  PdfParserFactory,
  ResearchDocumentMetadataCandidate
} from "../../providers/research-document.js";
import {
  connectorFailureSchema
} from "../contracts.js";
import type {
  ConnectorFailure,
  ResearchConnector,
  ResearchConnectorContext,
  ResearchConnectorResult,
  ResearchTask
} from "../contracts.js";
import {
  ResearchDocumentConnector
} from "./document.js";

const defaultMaxBytes = 12 * 1024 * 1024;
const captureMtimeToleranceMs = 5 * 60 * 1_000;
const maximumCaptureAgeMs = 7 * 24 * 60 * 60 * 1_000;
const nonEmptyStringSchema = z.string().trim().min(1);
const canonicalUtcIsoDateTimeSchema = isoDateTimeSchema.refine(
  (value) => new Date(value).toISOString() === value,
  "Expected a canonical UTC ISO-8601 timestamp"
);
const genericDocumentSourceClassSchema = sourceClassSchema.exclude([
  "audited-filing",
  "regulatory-filing",
  "government",
  "legal-record",
  "market-data"
]);

export const localDocumentCaptureMethodSchema = z.enum([
  "codex-browser",
  "codex-computer-use",
  "direct-download"
]);

export const localDocumentContentTypeSchema = z.enum([
  "text/html",
  "application/xhtml+xml",
  "application/json",
  "application/pdf"
]);

const canonicalHttpsUrlSchema = z
  .url()
  .superRefine((value, context) => {
    const url = new URL(value);

    if (url.protocol !== "https:") {
      context.addIssue({
        code: "custom",
        message: "Local document sourceUrl must use HTTPS"
      });
    }

    if (
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.hash.length > 0
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Local document sourceUrl cannot contain credentials or a fragment"
      });
    }

    if (url.toString() !== value) {
      context.addIssue({
        code: "custom",
        message:
          "Local document sourceUrl must be in canonical URL form"
      });
    }
  });

const planRelativePathSchema = nonEmptyStringSchema
  .max(1_000)
  .refine(
    (value) =>
      !value.includes("\0") &&
      !isAbsolute(value) &&
      !win32.isAbsolute(value) &&
      !/^[A-Za-z]:/u.test(value),
    "localPath must be a plan-relative path"
  );

export const localDocumentQuerySchema = z
  .object({
    kind: z.literal("local-document"),
    localPath: planRelativePathSchema,
    sourceUrl: canonicalHttpsUrlSchema,
    capturedAt: canonicalUtcIsoDateTimeSchema,
    captureMethod: localDocumentCaptureMethodSchema,
    contentType: localDocumentContentTypeSchema,
    expectedSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    expectedByteLength: z.number().int().positive().max(defaultMaxBytes),
    sourceClass: genericDocumentSourceClassSchema,
    subjectRole: factSubjectRoleSchema.default("target"),
    researchIntent: factResearchIntentSchema.optional(),
    cohortPeerName: cohortPeerNameSchema.optional(),
    cohortPeerNames: z
      .array(cohortPeerNameSchema)
      .min(1)
      .max(12)
      .optional(),
    publishedDate: isoDateSchema.optional(),
    effectiveDate: isoDateSchema.optional(),
    title: nonEmptyStringSchema.max(240).optional()
  })
  .strict();

export type LocalDocumentQuery = z.infer<typeof localDocumentQuerySchema>;

export interface LocalDocumentConnectorOptions {
  readonly localArtifactRoot: string;
  readonly maxBytes?: number;
  readonly maxTextChars?: number;
  readonly pdfParserFactory?: PdfParserFactory;
}

interface LocalArtifact {
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

type LocalDocumentErrorCode =
  | "local-artifact-root-invalid"
  | "local-path-outside-root"
  | "local-path-symlink"
  | "local-path-not-regular-file"
  | "local-document-not-found"
  | "local-document-read-failed"
  | "local-document-content-too-large"
  | "local-document-size-mismatch"
  | "local-document-hash-mismatch"
  | "local-document-content-type-mismatch"
  | "local-document-capture-time-mismatch"
  | "local-document-capture-in-future"
  | "local-document-capture-too-old"
  | "local-document-date-after-capture"
  | "local-document-fact-after-cutoff"
  | "local-document-publication-date-unverified";

class LocalDocumentError extends Error {
  public readonly code: LocalDocumentErrorCode;
  public readonly stage: "access" | "extraction";

  public constructor(
    code: LocalDocumentErrorCode,
    stage: "access" | "extraction",
    message: string,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "LocalDocumentError";
    this.code = code;
    this.stage = stage;
  }
}

export class LocalDocumentConnector implements ResearchConnector {
  public readonly id = "research-local-document";
  public readonly sourceType = "document" as const;

  readonly #localArtifactRoot: string;
  readonly #maxBytes: number;
  readonly #maxTextChars: number | undefined;
  readonly #pdfParserFactory: PdfParserFactory | undefined;

  public constructor(options: LocalDocumentConnectorOptions) {
    if (options.localArtifactRoot.trim().length === 0) {
      throw new RangeError("localArtifactRoot must not be empty");
    }

    const maxBytes = options.maxBytes ?? defaultMaxBytes;

    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new RangeError("maxBytes must be a positive safe integer");
    }

    if (
      options.maxTextChars !== undefined &&
      (
        !Number.isSafeInteger(options.maxTextChars) ||
        options.maxTextChars <= 0
      )
    ) {
      throw new RangeError("maxTextChars must be a positive safe integer");
    }

    this.#localArtifactRoot = resolve(options.localArtifactRoot);
    this.#maxBytes = maxBytes;
    this.#maxTextChars = options.maxTextChars;
    this.#pdfParserFactory = options.pdfParserFactory;
  }

  public async execute(
    task: ResearchTask,
    context: ResearchConnectorContext
  ): Promise<ResearchConnectorResult> {
    const parsedQuery = localDocumentQuerySchema.safeParse(task.query);

    if (!parsedQuery.success) {
      return failedResult({
        stage: "extraction",
        code: "invalid-local-document-query",
        note:
          "Local document tasks require an integrity-pinned plan-relative artifact, canonical HTTPS source URL, exact capture time, capture method, and supported declared content type.",
        retryable: false,
        attemptedAt: context.now
      });
    }

    const query = parsedQuery.data;

    if (context.signal?.aborted === true) {
      return failedResult({
        stage: "access",
        code: "request-aborted",
        note:
          "Local document acquisition was cancelled before the read began.",
        retryable: false,
        attemptedAt: context.now,
        sourceUrl: query.sourceUrl,
        ...(query.title === undefined ? {} : { sourceTitle: query.title })
      });
    }

    try {
      validateCaptureDates(query, context);
      const artifact = await readVerifiedLocalArtifact(
        this.#localArtifactRoot,
        query,
        this.#maxBytes
      );
      validateDeclaredContentType(
        artifact.bytes,
        query.contentType
      );
      const document = await extractResearchDocumentBytes({
        sourceUrl: query.sourceUrl,
        bytes: artifact.bytes,
        contentType: query.contentType,
        retrievedAt: query.capturedAt,
        ...(this.#maxTextChars === undefined
          ? {}
          : { maxTextChars: this.#maxTextChars }),
        ...(this.#pdfParserFactory === undefined
          ? {}
          : { pdfParserFactory: this.#pdfParserFactory })
      });

      validateExtractedPublicationDates(
        document.publishedDateCandidates,
        query.capturedAt
      );
      validateCutoffPublicationProof(
        query,
        document.publishedDateCandidates,
        context
      );

      const documentConnector = new ResearchDocumentConnector({
        acquire: () => Promise.resolve(document)
      });
      const documentTask: ResearchTask = {
        ...task,
        connectorId: documentConnector.id,
        query: {
          kind: "document-url",
          url: query.sourceUrl,
          sourceClass: query.sourceClass,
          subjectRole: query.subjectRole,
          ...(query.researchIntent === undefined
            ? {}
            : { researchIntent: query.researchIntent }),
          ...(query.cohortPeerName === undefined
            ? {}
            : { cohortPeerName: query.cohortPeerName }),
          ...(query.cohortPeerNames === undefined
            ? {}
            : { cohortPeerNames: query.cohortPeerNames }),
          ...(query.publishedDate === undefined
            ? {}
            : { publishedDate: query.publishedDate }),
          ...(query.effectiveDate === undefined
            ? {}
            : { effectiveDate: query.effectiveDate }),
          ...(query.title === undefined ? {} : { title: query.title })
        }
      };
      const result = await documentConnector.execute(
        documentTask,
        {
          ...context,
          now: query.capturedAt
        }
      );

      if (result.status === "failed") {
        return {
          status: "failed",
          failure: connectorFailureSchema.parse({
            ...result.failure,
            attemptedAt: context.now,
            sourceUrl: query.sourceUrl
          })
        };
      }

      const futureFactDate = result.sourceRecords
        .flatMap((record) =>
          record.observedFacts.flatMap((fact) => [
            fact.period?.startDate,
            fact.period?.endDate,
            fact.period?.instantDate,
            ...explicitCalendarDates(fact.statement)
          ])
        )
        .filter((date): date is string => date !== undefined)
        .sort()
        .find((date) => date > context.measurementDate);

      if (futureFactDate !== undefined) {
        throw new LocalDocumentError(
          "local-document-fact-after-cutoff",
          "extraction",
          `Local document fact date ${futureFactDate} is later than measurementDate ${context.measurementDate}.`
        );
      }

      return {
        status: "acquired",
        source: {
          ...result.source,
          connectorId: this.id,
          sourceUrl: query.sourceUrl,
          retrievedAt: query.capturedAt
        },
        sourceRecords: result.sourceRecords.map((record) => ({
          ...record,
          sourceUrl: query.sourceUrl,
          retrievedDate: utcDate(query.capturedAt),
          localCapture: {
            capturedAt: query.capturedAt,
            captureMethod: query.captureMethod
          }
        }))
      };
    } catch (error) {
      return failedResult(
        localDocumentFailure(error, query, context)
      );
    }
  }
}

async function readVerifiedLocalArtifact(
  localArtifactRoot: string,
  query: LocalDocumentQuery,
  maxBytes: number
): Promise<LocalArtifact> {
  const candidatePath = resolve(localArtifactRoot, query.localPath);

  if (!pathIsStrictlyWithin(localArtifactRoot, candidatePath)) {
    throw new LocalDocumentError(
      "local-path-outside-root",
      "access",
      "Local document path resolves outside localArtifactRoot."
    );
  }

  let rootRealPath: string;

  try {
    const rootStat = await lstat(localArtifactRoot);

    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new LocalDocumentError(
        "local-artifact-root-invalid",
        "access",
        "localArtifactRoot must be a real directory, not a symlink."
      );
    }

    rootRealPath = await realpath(localArtifactRoot);
    await rejectSymlinkComponents(localArtifactRoot, candidatePath);
  } catch (error) {
    if (error instanceof LocalDocumentError) {
      throw error;
    }

    throw filesystemError(
      error,
      "local-artifact-root-invalid",
      "localArtifactRoot could not be validated."
    );
  }

  let candidateRealPath: string;

  try {
    candidateRealPath = await realpath(candidatePath);
  } catch (error) {
    throw filesystemError(
      error,
      "local-document-not-found",
      "Local document artifact could not be resolved."
    );
  }

  if (!pathIsStrictlyWithin(rootRealPath, candidateRealPath)) {
    throw new LocalDocumentError(
      "local-path-outside-root",
      "access",
      "Local document real path escapes localArtifactRoot."
    );
  }

  let fileHandle;

  try {
    fileHandle = await open(
      candidateRealPath,
      constants.O_RDONLY | constants.O_NOFOLLOW
    );
    const beforeRead = await fileHandle.stat();

    if (!beforeRead.isFile()) {
      throw new LocalDocumentError(
        "local-path-not-regular-file",
        "access",
        "Local document artifact is not a regular file."
      );
    }

    if (beforeRead.size > maxBytes) {
      throw new LocalDocumentError(
        "local-document-content-too-large",
        "access",
        `Local document exceeds the ${String(maxBytes)} byte limit.`
      );
    }

    if (beforeRead.size !== query.expectedByteLength) {
      throw new LocalDocumentError(
        "local-document-size-mismatch",
        "extraction",
        `Local document byte length does not match expectedByteLength ${String(query.expectedByteLength)}.`
      );
    }

    if (
      Math.abs(
        beforeRead.mtimeMs - Date.parse(query.capturedAt)
      ) > captureMtimeToleranceMs
    ) {
      throw new LocalDocumentError(
        "local-document-capture-time-mismatch",
        "extraction",
        "Local document file modification time does not match capturedAt."
      );
    }

    const openedPathStat = await lstat(candidateRealPath);
    const openedRealPath = await realpath(candidateRealPath);

    if (
      openedPathStat.isSymbolicLink() ||
      openedPathStat.dev !== beforeRead.dev ||
      openedPathStat.ino !== beforeRead.ino ||
      !pathIsStrictlyWithin(rootRealPath, openedRealPath)
    ) {
      throw new LocalDocumentError(
        "local-path-outside-root",
        "access",
        "Local document path changed during validation."
      );
    }

    const bytes = await fileHandle.readFile();
    const afterRead = await fileHandle.stat();

    if (
      beforeRead.dev !== afterRead.dev ||
      beforeRead.ino !== afterRead.ino ||
      beforeRead.size !== afterRead.size ||
      beforeRead.mtimeMs !== afterRead.mtimeMs ||
      afterRead.size !== bytes.byteLength
    ) {
      throw new LocalDocumentError(
        "local-document-size-mismatch",
        "extraction",
        "Local document changed while it was being read."
      );
    }

    const sha256 = createHash("sha256").update(bytes).digest("hex");

    if (sha256 !== query.expectedSha256) {
      throw new LocalDocumentError(
        "local-document-hash-mismatch",
        "extraction",
        "Local document SHA-256 does not match expectedSha256."
      );
    }

    return {
      bytes,
      sha256
    };
  } catch (error) {
    if (error instanceof LocalDocumentError) {
      throw error;
    }

    throw filesystemError(
      error,
      "local-document-read-failed",
      "Local document artifact could not be read."
    );
  } finally {
    await fileHandle?.close();
  }
}

async function rejectSymlinkComponents(
  localArtifactRoot: string,
  candidatePath: string
): Promise<void> {
  const relativePath = relative(localArtifactRoot, candidatePath);
  const components = relativePath.split(sep).filter((part) => part.length > 0);
  let currentPath = localArtifactRoot;

  for (const component of components) {
    currentPath = resolve(currentPath, component);
    let stats;

    try {
      stats = await lstat(currentPath);
    } catch (error) {
      throw filesystemError(
        error,
        "local-document-not-found",
        "Local document path contains a missing component."
      );
    }

    if (stats.isSymbolicLink()) {
      throw new LocalDocumentError(
        "local-path-symlink",
        "access",
        "Local document path cannot contain symlinks."
      );
    }
  }
}

function validateCaptureDates(
  query: LocalDocumentQuery,
  context: ResearchConnectorContext
): void {
  const capturedAt = Date.parse(query.capturedAt);
  const researchNow = Date.parse(context.now);

  if (capturedAt > researchNow) {
    throw new LocalDocumentError(
      "local-document-capture-in-future",
      "extraction",
      "Local document capturedAt is later than the research clock."
    );
  }

  if (researchNow - capturedAt > maximumCaptureAgeMs) {
    throw new LocalDocumentError(
      "local-document-capture-too-old",
      "extraction",
      "Local document capture is more than seven days older than the research run; reacquire it before use."
    );
  }

  const captureDate = utcDate(query.capturedAt);
  const invalidDeclaredDate = [
    query.publishedDate,
    query.effectiveDate
  ]
    .filter((date): date is string => date !== undefined)
    .find((date) => date > captureDate);

  if (invalidDeclaredDate !== undefined) {
    throw new LocalDocumentError(
      "local-document-date-after-capture",
      "extraction",
      `Declared document date ${invalidDeclaredDate} is later than capturedAt.`
    );
  }
}

function validateExtractedPublicationDates(
  candidates: readonly ResearchDocumentMetadataCandidate[],
  capturedAt: string
): void {
  const captureDate = utcDate(capturedAt);
  const futureDate = candidates
    .map((candidate) => candidateDate(candidate.value))
    .filter((date): date is string => date !== undefined)
    .find((date) => date > captureDate);

  if (futureDate !== undefined) {
    throw new LocalDocumentError(
      "local-document-date-after-capture",
      "extraction",
      `Extracted publication date ${futureDate} is later than capturedAt.`
    );
  }
}

function validateCutoffPublicationProof(
  query: LocalDocumentQuery,
  candidates: readonly ResearchDocumentMetadataCandidate[],
  context: ResearchConnectorContext
): void {
  if (utcDate(query.capturedAt) <= context.measurementDate) {
    return;
  }

  const extractedDates = candidates
    .map((candidate) => candidateDate(candidate.value))
    .filter((date): date is string => date !== undefined);

  if (
    extractedDates.length === 0 ||
    (
      query.publishedDate !== undefined &&
      !extractedDates.includes(query.publishedDate)
    )
  ) {
    throw new LocalDocumentError(
      "local-document-publication-date-unverified",
      "extraction",
      "A local document captured after the measurement date requires an embedded publication date matching the declared publishedDate."
    );
  }
}

function candidateDate(value: string): string | undefined {
  const trimmed = value.trim();

  if (isoDateSchema.safeParse(trimmed).success) {
    return trimmed;
  }

  const timestamp = Date.parse(trimmed);

  return Number.isFinite(timestamp)
    ? new Date(timestamp).toISOString().slice(0, 10)
    : undefined;
}

function utcDate(value: string): string {
  return new Date(value).toISOString().slice(0, 10);
}

function explicitCalendarDates(statement: string): string[] {
  const dates = new Set<string>();
  const matches = statement.matchAll(
    /\b(?:FY\s*)?((?:19|20)\d{2})(?:-(\d{2})-(\d{2}))?\b/giu
  );

  for (const match of matches) {
    const year = match[1];
    const month = match[2];
    const day = match[3];

    if (year === undefined) {
      continue;
    }

    if (month === undefined || day === undefined) {
      dates.add(`${year}-01-01`);
      continue;
    }

    const candidate = `${year}-${month}-${day}`;

    if (isoDateSchema.safeParse(candidate).success) {
      dates.add(candidate);
    }
  }

  return [...dates].sort();
}

function validateDeclaredContentType(
  bytes: Uint8Array,
  contentType: LocalDocumentQuery["contentType"]
): void {
  const pdfMagic =
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d;
  const imageMagic =
    startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]) ||
    startsWith(bytes, [0xff, 0xd8, 0xff]) ||
    startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) ||
    (
      startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
      asciiSlice(bytes, 8, 12) === "WEBP"
    );

  if (
    imageMagic ||
    (contentType === "application/pdf" && !pdfMagic) ||
    (contentType !== "application/pdf" && pdfMagic)
  ) {
    throw new LocalDocumentError(
      "local-document-content-type-mismatch",
      "extraction",
      "Local document bytes do not match the declared contentType."
    );
  }

  if (contentType === "application/pdf") {
    return;
  }

  let text: string;

  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new LocalDocumentError(
      "local-document-content-type-mismatch",
      "extraction",
      "Local text document is not valid UTF-8.",
      error
    );
  }

  if (text.includes("\0")) {
    throw new LocalDocumentError(
      "local-document-content-type-mismatch",
      "extraction",
      "Local text document contains binary null bytes."
    );
  }

  if (
    (
      contentType === "text/html" ||
      contentType === "application/xhtml+xml"
    ) &&
    (
      !text.trimStart().startsWith("<") ||
      !/<(?:html|head|body|main|article|section|table|div|p)\b/iu.test(text)
    )
  ) {
    throw new LocalDocumentError(
      "local-document-content-type-mismatch",
      "extraction",
      "Local HTML/XHTML artifact does not contain a recognizable document tree."
    );
  }
}

function startsWith(
  bytes: Uint8Array,
  prefix: readonly number[]
): boolean {
  return (
    bytes.byteLength >= prefix.length &&
    prefix.every((value, index) => bytes[index] === value)
  );
}

function asciiSlice(
  bytes: Uint8Array,
  start: number,
  end: number
): string {
  return String.fromCharCode(...bytes.slice(start, end));
}

function pathIsStrictlyWithin(
  rootPath: string,
  candidatePath: string
): boolean {
  const relativePath = relative(rootPath, candidatePath);

  return (
    relativePath.length > 0 &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !isAbsolute(relativePath)
  );
}

function filesystemError(
  error: unknown,
  fallbackCode: LocalDocumentErrorCode,
  fallbackMessage: string
): LocalDocumentError {
  if (isNodeError(error) && error.code === "ELOOP") {
    return new LocalDocumentError(
      "local-path-symlink",
      "access",
      "Local document path cannot contain symlinks.",
      error
    );
  }

  if (
    isNodeError(error) &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  ) {
    return new LocalDocumentError(
      "local-document-not-found",
      "access",
      "Local document artifact does not exist.",
      error
    );
  }

  return new LocalDocumentError(
    fallbackCode,
    "access",
    fallbackMessage,
    error
  );
}

function localDocumentFailure(
  error: unknown,
  query: LocalDocumentQuery,
  context: ResearchConnectorContext
): ConnectorFailure {
  if (context.signal?.aborted === true) {
    return connectorFailureSchema.parse({
      stage: "access",
      code: "request-aborted",
      note: "Local document acquisition was cancelled.",
      retryable: false,
      attemptedAt: context.now,
      sourceUrl: query.sourceUrl,
      ...(query.title === undefined ? {} : { sourceTitle: query.title })
    });
  }

  if (error instanceof LocalDocumentError) {
    return connectorFailureSchema.parse({
      stage: error.stage,
      code: error.code,
      note: truncate(error.message, 1_000),
      retryable: false,
      attemptedAt: context.now,
      sourceUrl: query.sourceUrl,
      ...(query.title === undefined ? {} : { sourceTitle: query.title })
    });
  }

  if (error instanceof ResearchDocumentProviderError) {
    return connectorFailureSchema.parse({
      stage: "extraction",
      code: error.code,
      note: truncate(error.message, 1_000),
      retryable: false,
      attemptedAt: context.now,
      sourceUrl: query.sourceUrl,
      ...(query.title === undefined ? {} : { sourceTitle: query.title })
    });
  }

  return connectorFailureSchema.parse({
    stage: "access",
    code: "local-document-read-failed",
    note: truncate(
      `Local document acquisition failed: ${errorMessage(error)}`,
      1_000
    ),
    retryable: false,
    attemptedAt: context.now,
    sourceUrl: query.sourceUrl,
    ...(query.title === undefined ? {} : { sourceTitle: query.title })
  });
}

function failedResult(
  failure: ConnectorFailure
): Extract<ResearchConnectorResult, { status: "failed" }> {
  return {
    status: "failed",
    failure: connectorFailureSchema.parse(failure)
  };
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function truncate(value: string, maximumLength: number): string {
  return value.length <= maximumLength
    ? value
    : `${value.slice(0, Math.max(0, maximumLength - 1))}…`;
}
