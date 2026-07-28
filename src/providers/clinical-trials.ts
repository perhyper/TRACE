import { createHash } from "node:crypto";

import { z } from "zod";

import { isoDateSchema } from "../domain/schemas.js";
import {
  evidenceBundleSourceRecordSchema
} from "./evidence-bundle.js";
import type {
  EvidenceBundleSourceRecord
} from "./evidence-bundle.js";

const nonEmptyStringSchema = z.string().trim().min(1);
const partialDateStructSchema = z
  .object({
    date: nonEmptyStringSchema,
    type: nonEmptyStringSchema.optional()
  })
  .loose();

const identificationModuleSchema = z
  .object({
    nctId: nonEmptyStringSchema,
    briefTitle: nonEmptyStringSchema,
    officialTitle: nonEmptyStringSchema.optional(),
    organization: z
      .object({
        fullName: nonEmptyStringSchema,
        class: nonEmptyStringSchema.optional()
      })
      .loose()
      .optional()
  })
  .loose();

const statusModuleSchema = z
  .object({
    overallStatus: nonEmptyStringSchema,
    startDateStruct: partialDateStructSchema.optional(),
    primaryCompletionDateStruct: partialDateStructSchema.optional(),
    completionDateStruct: partialDateStructSchema.optional(),
    studyFirstPostDateStruct: partialDateStructSchema,
    lastUpdatePostDateStruct: partialDateStructSchema
  })
  .loose();

const sponsorModuleSchema = z
  .object({
    leadSponsor: z
      .object({
        name: nonEmptyStringSchema,
        class: nonEmptyStringSchema.optional()
      })
      .loose(),
    collaborators: z
      .array(
        z
          .object({
            name: nonEmptyStringSchema,
            class: nonEmptyStringSchema.optional()
          })
          .loose()
      )
      .optional()
  })
  .loose();

const designModuleSchema = z
  .object({
    studyType: nonEmptyStringSchema.optional(),
    phases: z.array(nonEmptyStringSchema).optional(),
    enrollmentInfo: z
      .object({
        count: z.number().int().nonnegative(),
        type: nonEmptyStringSchema.optional()
      })
      .loose()
      .optional()
  })
  .loose();

const conditionsModuleSchema = z
  .object({
    conditions: z.array(nonEmptyStringSchema).optional(),
    keywords: z.array(nonEmptyStringSchema).optional()
  })
  .loose();

const interventionsModuleSchema = z
  .object({
    interventions: z
      .array(
        z
          .object({
            type: nonEmptyStringSchema,
            name: nonEmptyStringSchema,
            description: z.string().optional()
          })
          .loose()
      )
      .optional()
  })
  .loose();

const outcomesModuleSchema = z
  .object({
    primaryOutcomes: z
      .array(
        z
          .object({
            measure: nonEmptyStringSchema,
            description: z.string().optional(),
            timeFrame: z.string().optional()
          })
          .loose()
      )
      .optional()
  })
  .loose();

const studySchema = z
  .object({
    protocolSection: z
      .object({
        identificationModule: identificationModuleSchema,
        statusModule: statusModuleSchema,
        sponsorCollaboratorsModule: sponsorModuleSchema,
        designModule: designModuleSchema.optional(),
        conditionsModule: conditionsModuleSchema.optional(),
        armsInterventionsModule: interventionsModuleSchema.optional(),
        outcomesModule: outcomesModuleSchema.optional()
      })
      .loose(),
    hasResults: z.boolean().optional()
  })
  .loose();

const studiesResponseSchema = z
  .object({
    studies: z.array(studySchema),
    nextPageToken: z.string().optional(),
    totalCount: z.number().int().nonnegative().optional()
  })
  .loose();

type ClinicalStudy = z.infer<typeof studySchema>;

export interface ClinicalTrialsOptions {
  readonly sponsor: string;
  readonly measurementDate: string;
  readonly retrievedDate: string;
  readonly fetchImplementation?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxStudies?: number;
}

export interface ClinicalTrialsResult {
  readonly sourceRecords: readonly EvidenceBundleSourceRecord[];
  readonly skippedPostCutoffNctIds: readonly string[];
  readonly totalReturned: number;
}

const defaultTimeoutMs = 20_000;
const defaultMaxResponseBytes = 20 * 1024 * 1024;
const defaultMaxStudies = 50;

export async function fetchClinicalTrialsBySponsor(
  options: ClinicalTrialsOptions
): Promise<ClinicalTrialsResult> {
  const sponsor = options.sponsor.trim();

  if (sponsor.length === 0) {
    throw new Error("ClinicalTrials.gov sponsor must not be empty");
  }

  const measurementDate = isoDateSchema.parse(options.measurementDate);
  const retrievedDate = isoDateSchema.parse(options.retrievedDate);
  const maxStudies = options.maxStudies ?? defaultMaxStudies;

  if (!Number.isInteger(maxStudies) || maxStudies <= 0 || maxStudies > 1_000) {
    throw new Error("ClinicalTrials.gov maxStudies must be an integer between 1 and 1000");
  }

  const requestUrl = new URL("https://clinicaltrials.gov/api/v2/studies");
  requestUrl.searchParams.set("query.spons", sponsor);
  requestUrl.searchParams.set("format", "json");
  requestUrl.searchParams.set("pageSize", String(maxStudies));
  requestUrl.searchParams.set("countTotal", "true");

  const fetchImplementation = options.fetchImplementation ?? fetch;
  const response = await fetchImplementation(requestUrl, {
    headers: {
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(options.timeoutMs ?? defaultTimeoutMs)
  });

  if (!response.ok) {
    throw new Error(
      `ClinicalTrials.gov request failed with HTTP ${String(response.status)}`
    );
  }

  const maxResponseBytes = options.maxResponseBytes ?? defaultMaxResponseBytes;
  const declaredLength = parseContentLength(response.headers.get("content-length"));

  if (declaredLength !== undefined && declaredLength > maxResponseBytes) {
    throw new Error(
      `ClinicalTrials.gov response exceeds maxResponseBytes (${String(declaredLength)} > ${String(maxResponseBytes)})`
    );
  }

  const jsonText = await response.text();
  const byteLength = Buffer.byteLength(jsonText);

  if (byteLength > maxResponseBytes) {
    throw new Error(
      `ClinicalTrials.gov response exceeds maxResponseBytes (${String(byteLength)} > ${String(maxResponseBytes)})`
    );
  }

  const parsedJson: unknown = JSON.parse(jsonText);
  const result = studiesResponseSchema.parse(parsedJson);
  const sourceRecords: EvidenceBundleSourceRecord[] = [];
  const skippedPostCutoffNctIds: string[] = [];

  for (const study of result.studies) {
    const module = study.protocolSection;
    const nctId = module.identificationModule.nctId;
    const firstPosted = exactIsoDate(module.statusModule.studyFirstPostDateStruct.date);
    const lastUpdated = exactIsoDate(module.statusModule.lastUpdatePostDateStruct.date);

    if (
      firstPosted === undefined ||
      lastUpdated === undefined ||
      firstPosted > measurementDate ||
      lastUpdated > measurementDate
    ) {
      skippedPostCutoffNctIds.push(nctId);
      continue;
    }

    sourceRecords.push(
      studyToSourceRecord(study, {
        retrievedDate,
        firstPosted,
        lastUpdated,
        responseHash: createHash("sha256").update(stableJson(study)).digest("hex")
      })
    );
  }

  return {
    sourceRecords: sourceRecords.sort((left, right) => compareStrings(left.id, right.id)),
    skippedPostCutoffNctIds: skippedPostCutoffNctIds.sort(compareStrings),
    totalReturned: result.totalCount ?? result.studies.length
  };
}

function studyToSourceRecord(
  study: ClinicalStudy,
  metadata: {
    readonly retrievedDate: string;
    readonly firstPosted: string;
    readonly lastUpdated: string;
    readonly responseHash: string;
  }
): EvidenceBundleSourceRecord {
  const protocol = study.protocolSection;
  const identity = protocol.identificationModule;
  const status = protocol.statusModule;
  const sponsor = protocol.sponsorCollaboratorsModule;
  const design = protocol.designModule;
  const conditions = protocol.conditionsModule?.conditions ?? [];
  const interventions =
    protocol.armsInterventionsModule?.interventions?.map(
      (intervention) => `${intervention.type}: ${intervention.name}`
    ) ?? [];
  const outcomes =
    protocol.outcomesModule?.primaryOutcomes?.map((outcome) => outcome.measure) ?? [];
  const phases = design?.phases ?? [];
  const sourceUrl = `https://clinicaltrials.gov/study/${identity.nctId}`;
  const observedFacts = [
    {
      id: `${identity.nctId.toLowerCase()}-sponsor`,
      statement:
        `${identity.nctId} lists ${sponsor.leadSponsor.name} as lead sponsor for ` +
        `${identity.briefTitle}.`,
      epistemicClass: "extracted" as const,
      value: sponsor.leadSponsor.name
    },
    {
      id: `${identity.nctId.toLowerCase()}-status`,
      statement:
        `${identity.nctId} ClinicalTrials.gov overall status is ${status.overallStatus}; ` +
        `the record was last updated ${metadata.lastUpdated}.`,
      epistemicClass: "extracted" as const,
      value: status.overallStatus,
      period: {
        instantDate: metadata.lastUpdated
      }
    },
    ...(phases.length > 0
      ? [
          {
            id: `${identity.nctId.toLowerCase()}-phase`,
            statement: `${identity.nctId} lists clinical trial phase ${phases.join(", ")}.`,
            epistemicClass: "extracted" as const,
            value: phases
          }
        ]
      : []),
    ...(design?.enrollmentInfo === undefined
      ? []
      : [
          {
            id: `${identity.nctId.toLowerCase()}-enrollment`,
            statement:
              `${identity.nctId} lists ${String(design.enrollmentInfo.count)} ` +
              `${design.enrollmentInfo.type ?? "reported"} enrollment.`,
            epistemicClass: "extracted" as const,
            value: design.enrollmentInfo.count,
            unit: "participants"
          }
        ]),
    ...(conditions.length > 0
      ? [
          {
            id: `${identity.nctId.toLowerCase()}-conditions`,
            statement: `${identity.nctId} studies conditions: ${conditions.join(", ")}.`,
            epistemicClass: "extracted" as const,
            value: conditions
          }
        ]
      : []),
    ...(interventions.length > 0
      ? [
          {
            id: `${identity.nctId.toLowerCase()}-interventions`,
            statement: `${identity.nctId} lists interventions: ${interventions.join(", ")}.`,
            epistemicClass: "extracted" as const,
            value: interventions
          }
        ]
      : []),
    ...(outcomes.length > 0
      ? [
          {
            id: `${identity.nctId.toLowerCase()}-primary-outcomes`,
            statement:
              `${identity.nctId} lists primary outcome measures: ${outcomes.join(", ")}.`,
            epistemicClass: "extracted" as const,
            value: outcomes
          }
        ]
      : [])
  ];

  return evidenceBundleSourceRecordSchema.parse({
    id: `clinicaltrials-${identity.nctId.toLowerCase()}`,
    sourceUrl,
    sourceTitle: `${identity.nctId}: ${identity.briefTitle}`,
    retrievedDate: metadata.retrievedDate,
    publishedDate: metadata.firstPosted,
    effectiveDate: metadata.lastUpdated,
    sourceClass: "government",
    epistemicClass: "extracted",
    locator: identity.nctId,
    shortExcerpt: truncate(
      [
        `${identity.nctId} is a ClinicalTrials.gov record sponsored by ${sponsor.leadSponsor.name}.`,
        `Status: ${status.overallStatus}.`,
        phases.length > 0 ? `Phase: ${phases.join(", ")}.` : undefined,
        conditions.length > 0 ? `Conditions: ${conditions.join(", ")}.` : undefined,
        interventions.length > 0 ? `Interventions: ${interventions.join(", ")}.` : undefined
      ]
        .filter((value): value is string => value !== undefined)
        .join(" "),
      1_000
    ),
    observedFacts,
    documentHash: {
      algorithm: "sha256",
      value: metadata.responseHash,
      contentType: "application/json",
      byteLength: Buffer.byteLength(stableJson(study))
    },
    originatingSource: {
      sourceUrl,
      sourceTitle: `${identity.nctId}: ${identity.briefTitle}`,
      publishedDate: metadata.firstPosted
    }
  });
}

function exactIsoDate(value: string): string | undefined {
  const result = isoDateSchema.safeParse(value);

  return result.success ? result.data : undefined;
}

function parseContentLength(value: string | null): number | undefined {
  if (value === null) {
    return undefined;
  }

  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }

  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }

  return JSON.stringify(value);
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}
