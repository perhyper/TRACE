import { z } from "zod";

import {
  cohortPeerNameSchema,
  factResearchIntentSchema,
  factSubjectRoleSchema
} from "../../domain/schemas.js";
import {
  fetchSecCompanyFacts
} from "../../providers/sec-edgar.js";
import {
  evidenceBundleSourceRecordSchema
} from "../../providers/evidence-bundle.js";
import type {
  ResearchConnector,
  ResearchConnectorContext,
  ResearchConnectorResult,
  ResearchTask
} from "../contracts.js";

export const secCompanyFactsQuerySchema = z
  .object({
    kind: z.literal("sec-companyfacts"),
    cik: z.union([
      z.string().trim().regex(/^(?:CIK)?\d{1,10}$/iu),
      z.number().int().nonnegative().max(9_999_999_999)
    ]),
    userAgent: z.string().trim().min(3).max(240),
    subjectRole: factSubjectRoleSchema.default("target"),
    researchIntent: factResearchIntentSchema.optional(),
    cohortPeerName: cohortPeerNameSchema.optional()
  })
  .strict();

export interface SecEdgarConnectorOptions {
  readonly fetchImplementation?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

export class SecEdgarCompanyFactsConnector implements ResearchConnector {
  public readonly id = "sec-edgar-companyfacts";
  public readonly sourceType = "sec-edgar" as const;

  readonly #fetchImplementation: typeof fetch;
  readonly #timeoutMs: number | undefined;
  readonly #maxResponseBytes: number | undefined;

  public constructor(options: SecEdgarConnectorOptions = {}) {
    this.#fetchImplementation = options.fetchImplementation ?? fetch;
    this.#timeoutMs = options.timeoutMs;
    this.#maxResponseBytes = options.maxResponseBytes;
  }

  public async execute(
    task: ResearchTask,
    context: ResearchConnectorContext
  ): Promise<ResearchConnectorResult> {
    const queryResult = secCompanyFactsQuerySchema.safeParse(task.query);

    if (!queryResult.success) {
      return {
        status: "failed",
        failure: {
          stage: "extraction",
          code: "invalid-sec-companyfacts-query",
          note: "SEC companyfacts tasks require a CIK and descriptive User-Agent.",
          retryable: false,
          attemptedAt: context.now
        }
      };
    }

    const sourceUrl = secCompanyFactsUrl(queryResult.data.cik);

    try {
      const result = await fetchSecCompanyFacts({
        cik: queryResult.data.cik,
        measurementDate: context.measurementDate,
        retrievedDate: context.now.slice(0, 10),
        userAgent: queryResult.data.userAgent,
        fetchImplementation: this.#fetchImplementation,
        ...(this.#timeoutMs === undefined ? {} : { timeoutMs: this.#timeoutMs }),
        ...(this.#maxResponseBytes === undefined
          ? {}
          : { maxResponseBytes: this.#maxResponseBytes }),
        ...(context.signal === undefined ? {} : { signal: context.signal })
      });
      const sourceRecord = result.sourceRecords[0];

      if (sourceRecord === undefined) {
        return {
          status: "failed",
          failure: {
            stage: "extraction",
            code: "no-cutoff-eligible-sec-facts",
            note:
              "SEC companyfacts returned no supported concepts filed on or before the measurement date.",
            retryable: false,
            attemptedAt: context.now,
            sourceUrl,
            sourceTitle: "SEC EDGAR XBRL company facts"
          }
        };
      }

      if (
        queryResult.data.subjectRole === "target" &&
        !secEntityMatchesTarget(result.entityName, result.cik, context)
      ) {
        return {
          status: "failed",
          failure: {
            stage: "extraction",
            code: "sec-target-identity-mismatch",
            note:
              `SEC entity ${result.entityName} (CIK ${result.cik}) does not match the resolved TRACE target.`,
            retryable: false,
            attemptedAt: context.now,
            sourceUrl,
            sourceTitle: sourceRecord.sourceTitle
          }
        };
      }

      const scopedSourceRecords = result.sourceRecords.map((record) =>
        evidenceBundleSourceRecordSchema.parse({
          ...record,
          observedFacts: record.observedFacts.map((fact) => ({
            ...fact,
            subjectRole: queryResult.data.subjectRole
          }))
        })
      );

      return {
        status: "acquired",
        source: {
          connectorId: this.id,
          sourceType: this.sourceType,
          sourceUrl,
          sourceTitle: sourceRecord.sourceTitle,
          retrievedAt: context.now,
          ...(sourceRecord.publishedDate === undefined
            ? {}
            : { publishedDate: sourceRecord.publishedDate }),
          ...(sourceRecord.effectiveDate === undefined
            ? {}
            : { effectiveDate: sourceRecord.effectiveDate }),
          ...(sourceRecord.documentHash?.contentType === undefined
            ? {}
            : { contentType: sourceRecord.documentHash.contentType }),
          ...(sourceRecord.documentHash?.byteLength === undefined
            ? {}
            : { byteLength: sourceRecord.documentHash.byteLength }),
          ...(sourceRecord.documentHash === undefined
            ? {}
            : {
                documentHash: {
                  algorithm: sourceRecord.documentHash.algorithm,
                  value: sourceRecord.documentHash.value
                }
              })
        },
        sourceRecords: scopedSourceRecords
      };
    } catch (error) {
      return {
        status: "failed",
        failure: {
          stage: "access",
          code: isAbortError(error) ? "request-timeout-or-aborted" : "sec-request-failed",
          note: `SEC EDGAR request failed: ${errorMessage(error)}`,
          retryable: true,
          attemptedAt: context.now,
          sourceUrl,
          sourceTitle: "SEC EDGAR XBRL company facts"
        }
      };
    }
  }
}

function secEntityMatchesTarget(
  entityName: string,
  cik: string,
  context: ResearchConnectorContext
): boolean {
  const targetCiks = context.target.identifiers
    .filter(
      (identifier) =>
        identifier.scheme === "other" &&
        /^CIK\d{1,10}$/iu.test(identifier.value.trim())
    )
    .map((identifier) =>
      identifier.value.trim().replace(/^CIK/iu, "").padStart(10, "0")
    );

  if (targetCiks.length > 0) {
    return targetCiks.includes(cik);
  }

  const targetNames = [
    context.target.legalName,
    ...(context.target.aliases ?? [])
  ].map(normalizeCompanyName);
  const normalizedEntityName = normalizeCompanyName(entityName);

  return targetNames.some(
    (targetName) =>
      targetName.length >= 4 &&
      targetName === normalizedEntityName
  );
}

function normalizeCompanyName(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(
      /\b(?:incorporated|inc|corporation|corp|company|co|limited|ltd|plc|llc)\b/gu,
      " "
    )
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function secCompanyFactsUrl(cik: string | number): string {
  const digits = String(cik).replace(/^CIK/iu, "").padStart(10, "0");

  return `https://data.sec.gov/api/xbrl/companyfacts/CIK${digits}.json`;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
