import { createHash } from "node:crypto";

import { z } from "zod";

import {
  cohortPeerNameSchema,
  factResearchIntentSchema,
  factSubjectRoleSchema,
  isoDateSchema
} from "../../domain/schemas.js";
import type { ObservedFact } from "../../domain/schemas.js";
import {
  acquiredSourceSchema,
  connectorFailureSchema
} from "../contracts.js";
import type {
  ConnectorFailure,
  ResearchConnector,
  ResearchConnectorContext,
  ResearchConnectorResult,
  ResearchTask
} from "../contracts.js";
import { evidenceBundleSourceRecordSchema } from "../../providers/evidence-bundle.js";

export const clinicalTrialQuerySchema = z
  .object({
    kind: z.literal("clinical-trial-by-nct"),
    nctId: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^NCT\d{8}$/u),
    subjectRole: factSubjectRoleSchema.default("target"),
    researchIntent: factResearchIntentSchema.optional(),
    cohortPeerName: cohortPeerNameSchema.optional()
  })
  .strict();

const dateStructSchema = z
  .object({
    date: z.string(),
    type: z.string().optional()
  })
  .loose();

const clinicalTrialStudySchema = z
  .object({
    protocolSection: z
      .object({
        identificationModule: z
          .object({
            nctId: z.string(),
            briefTitle: z.string(),
            officialTitle: z.string().optional(),
            organization: z
              .object({
                fullName: z.string().optional()
              })
              .loose()
              .optional()
          })
          .loose(),
        statusModule: z
          .object({
            overallStatus: z.string(),
            studyFirstPostDateStruct: dateStructSchema.optional(),
            lastUpdatePostDateStruct: dateStructSchema
          })
          .loose(),
        sponsorCollaboratorsModule: z
          .object({
            leadSponsor: z
              .object({
                name: z.string()
              })
              .loose()
          })
          .loose()
          .optional(),
        conditionsModule: z
          .object({
            conditions: z.array(z.string()).optional()
          })
          .loose()
          .optional(),
        designModule: z
          .object({
            phases: z.array(z.string()).optional(),
            enrollmentInfo: z
              .object({
                count: z.number().nonnegative(),
                type: z.string().optional()
              })
              .loose()
              .optional()
          })
          .loose()
          .optional(),
        armsInterventionsModule: z
          .object({
            interventions: z
              .array(
                z
                  .object({
                    name: z.string(),
                    type: z.string().optional()
                  })
                  .loose()
              )
              .optional()
          })
          .loose()
          .optional()
      })
      .loose()
  })
  .loose();

export interface ClinicalTrialsConnectorOptions {
  readonly fetchImplementation?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

class ResponseTooLargeError extends Error {
  public constructor() {
    super("Response exceeded the configured byte limit");
    this.name = "ResponseTooLargeError";
  }
}

interface ByteStreamReader {
  read(): Promise<
    | {
        readonly done: false;
        readonly value: Uint8Array;
      }
    | {
        readonly done: true;
      }
  >;
  cancel(): Promise<void>;
  releaseLock(): void;
}

export class ClinicalTrialsStudyConnector implements ResearchConnector {
  public readonly id = "clinical-trials-v2-study";
  public readonly sourceType = "clinical-trials" as const;

  readonly #fetchImplementation: typeof fetch;
  readonly #timeoutMs: number;
  readonly #maxResponseBytes: number;

  public constructor(options: ClinicalTrialsConnectorOptions = {}) {
    this.#fetchImplementation = options.fetchImplementation ?? fetch;
    this.#timeoutMs = positiveInteger(options.timeoutMs ?? 10_000, "timeoutMs");
    this.#maxResponseBytes = positiveInteger(
      options.maxResponseBytes ?? 2_000_000,
      "maxResponseBytes"
    );
  }

  public async execute(
    task: ResearchTask,
    context: ResearchConnectorContext
  ): Promise<ResearchConnectorResult> {
    const parsedQuery = clinicalTrialQuerySchema.safeParse(task.query);

    if (!parsedQuery.success) {
      return failedResult({
        stage: "extraction",
        code: "invalid-clinical-trial-query",
        note: "ClinicalTrials.gov queries require kind=clinical-trial-by-nct and an NCT identifier.",
        retryable: false,
        attemptedAt: context.now
      });
    }

    const nctId = parsedQuery.data.nctId;
    const sourceUrl = `https://clinicaltrials.gov/api/v2/studies/${encodeURIComponent(nctId)}`;
    const sourceTitle = `ClinicalTrials.gov study ${nctId}`;
    const timeoutSignal = AbortSignal.timeout(this.#timeoutMs);
    const signal =
      context.signal === undefined
        ? timeoutSignal
        : AbortSignal.any([context.signal, timeoutSignal]);
    let response: Response;

    try {
      response = await this.#fetchImplementation(sourceUrl, {
        method: "GET",
        headers: {
          accept: "application/json"
        },
        redirect: "error",
        signal
      });
    } catch (error) {
      const timedOut = timeoutSignal.aborted;

      return failedResult({
        stage: "access",
        code: timedOut ? "request-timeout" : "network-error",
        note: timedOut
          ? "ClinicalTrials.gov did not respond before the connector timeout."
          : `ClinicalTrials.gov request failed: ${errorMessage(error)}`,
        retryable: true,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    if (!response.ok) {
      return failedResult({
        stage: "access",
        code: `http-${String(response.status)}`,
        note: `ClinicalTrials.gov returned HTTP ${String(response.status)}.`,
        retryable: response.status === 429 || response.status >= 500,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    const declaredLength = Number(response.headers.get("content-length"));

    if (
      Number.isFinite(declaredLength) &&
      declaredLength > this.#maxResponseBytes
    ) {
      return failedResult({
        stage: "access",
        code: "response-too-large",
        note: `ClinicalTrials.gov response exceeded the ${String(this.#maxResponseBytes)} byte connector limit.`,
        retryable: false,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    let body: Uint8Array;

    try {
      body = await readBoundedBody(response, this.#maxResponseBytes);
    } catch (error) {
      const responseTooLarge = error instanceof ResponseTooLargeError;

      return failedResult({
        stage: "access",
        code: responseTooLarge
          ? "response-too-large"
          : "response-read-error",
        note: responseTooLarge
          ? `ClinicalTrials.gov response exceeded the ${String(this.#maxResponseBytes)} byte connector limit.`
          : `ClinicalTrials.gov response could not be read: ${errorMessage(error)}`,
        retryable: !responseTooLarge,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    if (body.byteLength === 0 || body.byteLength > this.#maxResponseBytes) {
      return failedResult({
        stage: "access",
        code:
          body.byteLength === 0 ? "empty-response" : "response-too-large",
        note:
          body.byteLength === 0
            ? "ClinicalTrials.gov returned an empty response."
            : `ClinicalTrials.gov response exceeded the ${String(this.#maxResponseBytes)} byte connector limit.`,
        retryable: body.byteLength === 0,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    let decoded: unknown;

    try {
      decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch (error) {
      return failedResult({
        stage: "extraction",
        code: "invalid-json",
        note: `ClinicalTrials.gov response was not valid UTF-8 JSON: ${errorMessage(error)}`,
        retryable: false,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    const parsedStudy = clinicalTrialStudySchema.safeParse(decoded);

    if (!parsedStudy.success) {
      return failedResult({
        stage: "extraction",
        code: "unexpected-response-schema",
        note: "ClinicalTrials.gov response did not contain the required study identity, status, and update-date fields.",
        retryable: false,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    const study = parsedStudy.data.protocolSection;
    const returnedNctId = study.identificationModule.nctId.toUpperCase();

    if (returnedNctId !== nctId) {
      return failedResult({
        stage: "extraction",
        code: "study-identity-mismatch",
        note: `ClinicalTrials.gov returned ${returnedNctId} for requested study ${nctId}.`,
        retryable: false,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    if (
      parsedQuery.data.subjectRole === "target" &&
      !clinicalStudyMatchesTarget(study, context)
    ) {
      return failedResult({
        stage: "extraction",
        code: "clinical-trial-target-identity-mismatch",
        note:
          "The ClinicalTrials.gov sponsor or study organization does not match the resolved TRACE target.",
        retryable: false,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    const lastUpdatedDate =
      study.statusModule.lastUpdatePostDateStruct.date;

    if (!isIsoDate(lastUpdatedDate)) {
      return failedResult({
        stage: "extraction",
        code: "missing-cutoff-date",
        note: "ClinicalTrials.gov response lacked a full last-update publication date, so the connector refused to emit cutoff-eligible evidence.",
        retryable: false,
        attemptedAt: context.now,
        sourceUrl,
        sourceTitle
      });
    }

    const documentHash = createHash("sha256").update(body).digest("hex");
    const contentType = normalizedContentType(
      response.headers.get("content-type")
    );
    const title = truncate(
      `ClinicalTrials.gov ${nctId}: ${study.identificationModule.briefTitle}`,
      240
    );
    const observedFacts = buildObservedFacts(
      study,
      nctId,
      lastUpdatedDate,
      parsedQuery.data.subjectRole
    );
    const retrievedDate = context.now.slice(0, 10);
    const sourceRecord = evidenceBundleSourceRecordSchema.parse({
      id: `ctgov-${nctId.toLowerCase()}-${lastUpdatedDate}`,
      sourceUrl,
      sourceTitle: title,
      retrievedDate,
      publishedDate: lastUpdatedDate,
      effectiveDate: lastUpdatedDate,
      sourceClass: "government",
      epistemicClass: "extracted",
      locator: `protocolSection for ${nctId}`,
      shortExcerpt: truncate(
        `${nctId} is listed with overall status ${study.statusModule.overallStatus}; the registry record was last posted on ${lastUpdatedDate}.`,
        1_000
      ),
      observedFacts,
      documentHash: {
        algorithm: "sha256",
        value: documentHash,
        contentType,
        byteLength: body.byteLength
      }
    });
    const source = acquiredSourceSchema.parse({
      connectorId: this.id,
      sourceType: this.sourceType,
      sourceUrl,
      sourceTitle: title,
      retrievedAt: context.now,
      publishedDate: lastUpdatedDate,
      effectiveDate: lastUpdatedDate,
      contentType,
      byteLength: body.byteLength,
      documentHash: {
        algorithm: "sha256",
        value: documentHash
      }
    });

    return {
      status: "acquired",
      source,
      sourceRecords: [sourceRecord]
    };
  }
}

function buildObservedFacts(
  study: z.infer<typeof clinicalTrialStudySchema>["protocolSection"],
  nctId: string,
  lastUpdatedDate: string,
  subjectRole: "target" | "peer" | "market"
): ObservedFact[] {
  const facts: ObservedFact[] = [
    {
      id: `ct-${nctId.toLowerCase()}-identity`,
      statement: `${nctId} is registered as "${truncate(study.identificationModule.briefTitle, 700)}".`,
      epistemicClass: "extracted",
      subjectRole,
      value: nctId,
      period: {
        instantDate: lastUpdatedDate
      }
    },
    {
      id: `ct-${nctId.toLowerCase()}-status`,
      statement: `${nctId} has overall study status ${study.statusModule.overallStatus}.`,
      epistemicClass: "extracted",
      subjectRole,
      value: study.statusModule.overallStatus,
      period: {
        instantDate: lastUpdatedDate
      }
    }
  ];
  const firstPostedDate =
    study.statusModule.studyFirstPostDateStruct?.date;

  if (firstPostedDate !== undefined && isIsoDate(firstPostedDate)) {
    facts.push({
      id: `ct-${nctId.toLowerCase()}-first-posted`,
      statement: `${nctId} was first posted on ${firstPostedDate}.`,
      epistemicClass: "extracted",
      subjectRole,
      value: firstPostedDate,
      period: {
        instantDate: firstPostedDate
      }
    });
  }

  const sponsor =
    study.sponsorCollaboratorsModule?.leadSponsor.name ??
    study.identificationModule.organization?.fullName;

  if (sponsor !== undefined && sponsor.trim().length > 0) {
    facts.push({
      id: `ct-${nctId.toLowerCase()}-sponsor`,
      statement: `${truncate(sponsor, 700)} is listed as the sponsor or study organization for ${nctId}.`,
      epistemicClass: "extracted",
      subjectRole,
      value: truncate(sponsor, 1_000),
      period: {
        instantDate: lastUpdatedDate
      }
    });
  }

  const phases = uniqueNonEmpty(study.designModule?.phases ?? []);

  if (phases.length > 0) {
    facts.push({
      id: `ct-${nctId.toLowerCase()}-phases`,
      statement: `${nctId} lists phase information: ${truncate(phases.join(", "), 800)}.`,
      epistemicClass: "extracted",
      subjectRole,
      value: phases,
      period: {
        instantDate: lastUpdatedDate
      }
    });
  }

  const enrollment = study.designModule?.enrollmentInfo;

  if (enrollment !== undefined) {
    facts.push({
      id: `ct-${nctId.toLowerCase()}-enrollment`,
      statement: `${nctId} lists enrollment of ${String(enrollment.count)} participants${enrollment.type === undefined ? "" : ` (${enrollment.type})`}.`,
      epistemicClass: "extracted",
      subjectRole,
      value: enrollment.count,
      unit: "participants",
      period: {
        instantDate: lastUpdatedDate
      }
    });
  }

  const conditions = uniqueNonEmpty(
    study.conditionsModule?.conditions ?? []
  ).slice(0, 20);

  if (conditions.length > 0) {
    facts.push({
      id: `ct-${nctId.toLowerCase()}-conditions`,
      statement: `${nctId} lists conditions: ${truncate(conditions.join(", "), 800)}.`,
      epistemicClass: "extracted",
      subjectRole,
      value: conditions,
      period: {
        instantDate: lastUpdatedDate
      }
    });
  }

  const interventions = uniqueNonEmpty(
    (study.armsInterventionsModule?.interventions ?? []).map(
      (intervention) => intervention.name
    )
  ).slice(0, 20);

  if (interventions.length > 0) {
    facts.push({
      id: `ct-${nctId.toLowerCase()}-interventions`,
      statement: `${nctId} lists interventions: ${truncate(interventions.join(", "), 800)}.`,
      epistemicClass: "extracted",
      subjectRole,
      value: interventions,
      period: {
        instantDate: lastUpdatedDate
      }
    });
  }

  return facts;
}

function clinicalStudyMatchesTarget(
  study: z.infer<typeof clinicalTrialStudySchema>["protocolSection"],
  context: ResearchConnectorContext
): boolean {
  const studyOrganizations = [
    study.sponsorCollaboratorsModule?.leadSponsor.name,
    study.identificationModule.organization?.fullName
  ]
    .filter((value): value is string => value !== undefined)
    .map(normalizeOrganizationName);
  const targetNames = [
    context.target.legalName,
    ...(context.target.aliases ?? [])
  ].map(normalizeOrganizationName);

  return studyOrganizations.some((organization) =>
    targetNames.some(
      (target) =>
        target.length >= 4 &&
        target === organization
    )
  );
}

function normalizeOrganizationName(value: string): string {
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

function failedResult(
  failure: ConnectorFailure
): Extract<ResearchConnectorResult, { status: "failed" }> {
  return {
    status: "failed",
    failure: connectorFailureSchema.parse(failure)
  };
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }

  return value;
}

async function readBoundedBody(
  response: Response,
  maximumBytes: number
): Promise<Uint8Array> {
  if (response.body === null) {
    return new Uint8Array();
  }

  const reader = response.body.getReader() as ByteStreamReader;
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  let done = false;

  try {
    while (!done) {
      const chunk = await reader.read();

      if (chunk.done) {
        done = true;
        continue;
      }

      byteLength += chunk.value.byteLength;

      if (byteLength > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ResponseTooLargeError();
      }

      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(byteLength);
  let offset = 0;

  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
}

function isIsoDate(value: string): boolean {
  return isoDateSchema.safeParse(value).success;
}

function normalizedContentType(value: string | null): string {
  const normalized = value?.split(";", 1)[0]?.trim();

  return normalized === undefined || normalized.length === 0
    ? "application/json"
    : truncate(normalized, 120);
}

function uniqueNonEmpty(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort(
    (left, right) => left.localeCompare(right)
  );
}

function truncate(value: string, maximumLength: number): string {
  return value.length <= maximumLength
    ? value
    : `${value.slice(0, Math.max(0, maximumLength - 1))}…`;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  return truncate(message, 800);
}
