import { z } from "zod";

import {
  isoDateSchema,
  isoDateTimeSchema,
  missingInformationSchema,
  sourceClassSchema
} from "../domain/schemas.js";
import type {
  CompanyIdentity,
  DecisionMode,
  FactResearchIntent,
  MissingInformation
} from "../domain/schemas.js";
import type {
  EvidenceBundle,
  EvidenceBundleSourceRecord,
  EvidenceLedger
} from "../providers/evidence-bundle.js";

const nonEmptyStringSchema = z.string().trim().min(1);
const identifierSchema = nonEmptyStringSchema.max(160);

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema)
  ])
);

export const jsonObjectSchema = z.record(z.string(), jsonValueSchema);

export const researchSourceTypeSchema = z.enum([
  "sec-edgar",
  "clinical-trials",
  "fda",
  "company-registry",
  "patent",
  "scholarly",
  "web",
  "document"
]);

export const sourceAuthorityTierSchema = z.enum([
  "tier-1-authoritative",
  "tier-2-primary",
  "tier-3-secondary"
]);

export const sourceTypeDefinitionSchema = z
  .object({
    sourceType: researchSourceTypeSchema,
    label: nonEmptyStringSchema.max(120),
    authorityTier: sourceAuthorityTierSchema,
    defaultSourceClass: sourceClassSchema,
    supportsStructuredData: z.boolean(),
    supportsDocuments: z.boolean(),
    description: nonEmptyStringSchema.max(500)
  })
  .strict();

export const researchRecoveryStrategySchema = z.enum([
  "query-rewrite",
  "source-expansion",
  "evidence-type-expansion"
]);

export const researchRecoverySchema = z
  .object({
    recoveryStrategy: researchRecoveryStrategySchema,
    parentTaskId: identifierSchema,
    attempt: z.number().int().min(2).max(3)
  })
  .strict();

export const researchTaskSchema = z
  .object({
    id: identifierSchema,
    missingInformationId: identifierSchema,
    connectorId: identifierSchema,
    sourceType: researchSourceTypeSchema,
    query: jsonObjectSchema,
    recovery: researchRecoverySchema.optional(),
    budgetCost: z.number().int().positive(),
    priority: z.number().int().min(0).max(100).default(50)
  })
  .strict()
  .superRefine((task, context) => {
    if (task.recovery?.parentTaskId === task.id) {
      context.addIssue({
        code: "custom",
        path: ["recovery", "parentTaskId"],
        message: "A recovery task cannot name itself as its parent"
      });
    }
  });

export const acquiredSourceSchema = z
  .object({
    connectorId: identifierSchema,
    sourceType: researchSourceTypeSchema,
    sourceUrl: z.url(),
    sourceTitle: nonEmptyStringSchema.max(240),
    retrievedAt: isoDateTimeSchema,
    publishedDate: isoDateSchema.optional(),
    effectiveDate: isoDateSchema.optional(),
    contentType: nonEmptyStringSchema.max(120).optional(),
    byteLength: z.number().int().positive().optional(),
    documentHash: z
      .object({
        algorithm: z.literal("sha256"),
        value: z.string().regex(/^[a-f0-9]{64}$/u)
      })
      .strict()
      .optional()
  })
  .strict();

export const connectorFailureSchema = z
  .object({
    stage: z.enum(["access", "extraction"]),
    code: identifierSchema,
    note: nonEmptyStringSchema.max(1_000),
    retryable: z.boolean(),
    attemptedAt: isoDateTimeSchema,
    sourceUrl: z.url().optional(),
    sourceTitle: nonEmptyStringSchema.max(240).optional()
  })
  .strict();

export const attemptedSourceUrlsSchema = z
  .array(z.url())
  .max(100);

export const researchLoopPolicySchema = z
  .object({
    maxRounds: z.number().int().positive().max(20),
    maxTasks: z.number().int().positive().max(1_000),
    maxTasksPerRound: z.number().int().positive().max(100),
    maxRecoveriesPerMissingInformation: z.number().int().min(0).max(2),
    maxBudgetUnits: z.number().int().positive().max(100_000),
    maxDocuments: z.number().int().positive().max(10_000),
    maxEvidenceRecords: z.number().int().positive().max(100_000),
    maxDurationMs: z.number().int().positive().max(86_400_000)
  })
  .strict();

export const defaultResearchLoopPolicy = researchLoopPolicySchema.parse({
  maxRounds: 3,
  maxTasks: 12,
  maxTasksPerRound: 4,
  maxRecoveriesPerMissingInformation: 2,
  maxBudgetUnits: 12,
  maxDocuments: 24,
  maxEvidenceRecords: 2_000,
  maxDurationMs: 60_000
});

export type ResearchSourceType = z.infer<typeof researchSourceTypeSchema>;
export type SourceAuthorityTier = z.infer<typeof sourceAuthorityTierSchema>;
export type SourceTypeDefinition = z.infer<typeof sourceTypeDefinitionSchema>;
export type ResearchRecoveryStrategy = z.infer<typeof researchRecoveryStrategySchema>;
export type ResearchRecovery = z.infer<typeof researchRecoverySchema>;
export type ResearchTask = z.infer<typeof researchTaskSchema>;
export type AcquiredSource = z.infer<typeof acquiredSourceSchema>;
export type ConnectorFailure = z.infer<typeof connectorFailureSchema>;
export type ResearchLoopPolicy = z.infer<typeof researchLoopPolicySchema>;

export function researchIntentForTask(
  task: Pick<ResearchTask, "missingInformationId" | "query">
): FactResearchIntent {
  if (task.missingInformationId === "missing-peer-market-position") {
    return "peer-market-position";
  }

  if (task.missingInformationId === "missing-peer-cohort-prior") {
    return "peer-cohort";
  }

  const declaredIntent = task.query["researchIntent"];

  if (
    declaredIntent === "target-gap" ||
    declaredIntent === "peer-cohort" ||
    declaredIntent === "peer-market-position"
  ) {
    return declaredIntent;
  }

  return "target-gap";
}

export type ResearchConnectorResult =
  | {
      readonly status: "acquired";
      readonly source: AcquiredSource;
      readonly sourceRecords: readonly EvidenceBundleSourceRecord[];
      readonly attemptedSourceUrls?: readonly string[];
    }
  | {
      readonly status: "failed";
      readonly failure: ConnectorFailure;
      readonly attemptedSourceUrls?: readonly string[];
    };

export interface ResearchConnectorContext {
  readonly target: CompanyIdentity;
  readonly measurementDate: string;
  readonly decisionMode: DecisionMode;
  readonly now: string;
  readonly signal: AbortSignal | undefined;
}

export interface ResearchConnector {
  readonly id: string;
  readonly sourceType: ResearchSourceType;
  execute(
    task: ResearchTask,
    context: ResearchConnectorContext
  ): Promise<ResearchConnectorResult>;
}

export interface ResearchPlanContext {
  readonly bundle: EvidenceBundle;
  readonly ledger: EvidenceLedger;
  readonly missingInformation: readonly MissingInformation[];
  readonly round: number;
  readonly remainingRounds?: number;
  readonly remainingBudgetUnits: number;
  readonly remainingTaskSlots: number;
  readonly remainingTasksThisRound?: number;
  readonly remainingDocumentSlots?: number;
  readonly remainingEvidenceRecordSlots?: number;
  readonly remainingDurationMs?: number;
  readonly attemptedTaskFingerprints: ReadonlySet<string>;
  readonly attemptedQueryFingerprints?: ReadonlySet<string>;
  readonly attemptHistory?: readonly ResearchTaskExecution[];
  readonly maxRecoveriesPerMissingInformation?: number;
}

export interface ResearchPlanner {
  plan(context: ResearchPlanContext): readonly ResearchTask[];
}

export interface MissingInformationAssessmentContext {
  readonly bundle: EvidenceBundle;
  readonly ledger: EvidenceLedger;
  readonly previousMissingInformation: readonly MissingInformation[];
  readonly round: number;
}

export interface MissingInformationAssessor {
  assess(
    context: MissingInformationAssessmentContext
  ): readonly MissingInformation[];
}

export const researchStopReasonSchema = z.enum([
  "complete",
  "no-tasks",
  "no-new-evidence",
  "max-rounds",
  "budget-exhausted",
  "task-limit",
  "document-limit",
  "evidence-record-limit",
  "duration-limit",
  "cancelled"
]);

export type ResearchStopReason = z.infer<typeof researchStopReasonSchema>;

export interface ResearchTaskExecution {
  readonly task: ResearchTask;
  readonly taskFingerprint?: string;
  readonly queryFingerprint?: string;
  readonly result: ResearchConnectorResult;
}

export interface ResearchRoundResult {
  readonly round: number;
  readonly plannedTaskIds: readonly string[];
  readonly executions: readonly ResearchTaskExecution[];
  readonly eligibleEvidenceIdsBefore: readonly string[];
  readonly eligibleEvidenceIdsAfter: readonly string[];
  readonly newEligibleEvidenceIds: readonly string[];
  readonly remainingMissingInformation: readonly MissingInformation[];
  readonly decision: "retry" | ResearchStopReason;
}

export interface ResearchLoopResult {
  readonly bundle: EvidenceBundle;
  readonly ledger: EvidenceLedger;
  readonly remainingMissingInformation: readonly MissingInformation[];
  readonly resolvedMissingInformationIds: readonly string[];
  readonly rounds: readonly ResearchRoundResult[];
  readonly stopReason: ResearchStopReason;
  readonly tasksExecuted: number;
  readonly documentsAcquired: number;
  readonly evidenceRecordsAcquired: number;
  readonly budgetUnitsConsumed: number;
  readonly budgetUnitsRemaining: number;
  readonly durationMs: number;
}

export interface ResearchLoopInput {
  readonly bundle: EvidenceBundle;
  readonly missingInformation: readonly MissingInformation[];
  readonly planner: ResearchPlanner;
  readonly assessor: MissingInformationAssessor;
  readonly connectors: ReadonlyMap<string, ResearchConnector>;
  readonly policy?: Partial<ResearchLoopPolicy>;
  readonly now?: () => string;
  readonly monotonicNow?: () => number;
  readonly signal?: AbortSignal;
}

export function parseMissingInformation(
  input: readonly MissingInformation[]
): MissingInformation[] {
  return z.array(missingInformationSchema).parse(input);
}
