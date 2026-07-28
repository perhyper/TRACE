import { readFile } from "node:fs/promises";

import { z } from "zod";

import {
  factSubjectRoleSchema,
  isoDateSchema,
  sourceClassSchema
} from "../domain/schemas.js";
import {
  ClinicalTrialsStudyConnector
} from "./connectors/clinical-trials.js";
import {
  ResearchDocumentConnector
} from "./connectors/document.js";
import {
  SecEdgarCompanyFactsConnector
} from "./connectors/sec-edgar.js";
import {
  researchLoopPolicySchema
} from "./contracts.js";
import type {
  ResearchConnector,
  ResearchPlanContext,
  ResearchPlanner,
  ResearchTask
} from "./contracts.js";
import {
  researchTaskFingerprint
} from "./loop.js";

const nonEmptyStringSchema = z.string().trim().min(1);
const sourceIdSchema = nonEmptyStringSchema
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
const sourceOptionsSchema = z
  .object({
    id: sourceIdSchema,
    priority: z.number().int().min(0).max(100).default(50),
    budgetCost: z.number().int().positive().max(10_000).default(1)
  })
  .strict();

const genericDocumentSourceClassSchema = sourceClassSchema.exclude([
  "audited-filing",
  "regulatory-filing",
  "government",
  "legal-record",
  "market-data"
]);

const documentSourceSchema = sourceOptionsSchema
  .extend({
    kind: z.literal("document-url"),
    url: z.url(),
    sourceClass: genericDocumentSourceClassSchema,
    subjectRole: factSubjectRoleSchema.default("target"),
    title: nonEmptyStringSchema.max(240).optional(),
    publishedDate: isoDateSchema.optional(),
    effectiveDate: isoDateSchema.optional()
  })
  .strict();

const secSourceSchema = sourceOptionsSchema
  .extend({
    kind: z.literal("sec-companyfacts"),
    cik: z.union([
      z.string().trim().regex(/^(?:CIK)?\d{1,10}$/iu),
      z.number().int().nonnegative().max(9_999_999_999)
    ]),
    userAgent: nonEmptyStringSchema.max(240),
    subjectRole: factSubjectRoleSchema.default("target")
  })
  .strict();

const clinicalTrialSourceSchema = sourceOptionsSchema
  .extend({
    kind: z.literal("clinical-trial-by-nct"),
    nctId: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^NCT\d{8}$/u),
    subjectRole: factSubjectRoleSchema.default("target")
  })
  .strict();

export const plannedResearchSourceSchema = z.discriminatedUnion("kind", [
  documentSourceSchema,
  secSourceSchema,
  clinicalTrialSourceSchema
]);

export const traceResearchPlanSchema = z
  .object({
    schemaVersion: z.literal("trace.research-plan.v1"),
    sources: z.array(plannedResearchSourceSchema).min(1),
    policy: researchLoopPolicySchema.partial().optional()
  })
  .strict()
  .superRefine((plan, context) => {
    const sourceIds = new Set<string>();

    for (const [index, source] of plan.sources.entries()) {
      if (sourceIds.has(source.id)) {
        context.addIssue({
          code: "custom",
          path: ["sources", index, "id"],
          message: `Duplicate research source id: ${source.id}`
        });
      }

      sourceIds.add(source.id);
    }
  });

export type PlannedResearchSource = z.infer<typeof plannedResearchSourceSchema>;
export type TraceResearchPlan = z.infer<typeof traceResearchPlanSchema>;

export interface PlannedResearchRuntime {
  readonly planner: ResearchPlanner;
  readonly connectors: ReadonlyMap<string, ResearchConnector>;
  readonly policy: TraceResearchPlan["policy"];
}

export interface PlannedResearchConnectorOptions {
  readonly document?: ConstructorParameters<typeof ResearchDocumentConnector>[0];
  readonly secEdgar?: ConstructorParameters<typeof SecEdgarCompanyFactsConnector>[0];
  readonly clinicalTrials?: ConstructorParameters<typeof ClinicalTrialsStudyConnector>[0];
}

export async function loadTraceResearchPlan(
  inputPath: string
): Promise<TraceResearchPlan> {
  const jsonText = await readFile(inputPath, "utf8");
  const parsedJson: unknown = JSON.parse(jsonText);

  return traceResearchPlanSchema.parse(parsedJson);
}

export function buildPlannedResearchRuntime(
  input: unknown,
  options: PlannedResearchConnectorOptions = {}
): PlannedResearchRuntime {
  const plan = traceResearchPlanSchema.parse(input);
  const connectorInstances = [
    new ResearchDocumentConnector(options.document),
    new SecEdgarCompanyFactsConnector(options.secEdgar),
    new ClinicalTrialsStudyConnector(options.clinicalTrials)
  ];
  const connectors = new Map(
    connectorInstances.map((connector) => [connector.id, connector] as const)
  );
  const planner: ResearchPlanner = {
    plan: (context) => planResearchTasks(plan.sources, context)
  };

  return {
    planner,
    connectors,
    policy: plan.policy
  };
}

function planResearchTasks(
  sources: readonly PlannedResearchSource[],
  context: ResearchPlanContext
): ResearchTask[] {
  const missingInformation = [...context.missingInformation].sort((left, right) =>
    compareStrings(left.id, right.id)
  );
  const fallbackGap = missingInformation[0];

  if (fallbackGap === undefined) {
    return [];
  }

  return [...sources]
    .sort(compareSources)
    .flatMap((source) => {
      const gap = selectGapForSource(source, missingInformation) ?? fallbackGap;
      const task = taskForSource(source, gap.id);
      const fingerprint = researchTaskFingerprint(task);

      return context.attemptedTaskFingerprints.has(fingerprint) ? [] : [task];
    });
}

function selectGapForSource(
  source: PlannedResearchSource,
  missingInformation: ResearchPlanContext["missingInformation"]
) {
  const preferredPattern =
    source.kind === "clinical-trial-by-nct"
      ? /\b(?:biotech|clinical|trial|program|pipeline|rnpv)\b/iu
      : source.kind === "sec-companyfacts"
        ? /\b(?:financial|revenue|income|cash|debt|asset|liabilit|equity|multiple|operating)\b/iu
        : undefined;

  if (preferredPattern === undefined) {
    return undefined;
  }

  return missingInformation.find((gap) =>
    preferredPattern.test(
      `${gap.id}\n${gap.topic}\n${gap.description}\n${gap.consequence}`
    )
  );
}

function taskForSource(
  source: PlannedResearchSource,
  missingInformationId: string
): ResearchTask {
  if (source.kind === "document-url") {
    return {
      id: `source-${source.id}`,
      missingInformationId,
      connectorId: "research-document-url",
      sourceType: "document",
      query: {
        kind: source.kind,
        url: source.url,
        sourceClass: source.sourceClass,
        subjectRole: source.subjectRole,
        ...(source.title === undefined ? {} : { title: source.title }),
        ...(source.publishedDate === undefined
          ? {}
          : { publishedDate: source.publishedDate }),
        ...(source.effectiveDate === undefined
          ? {}
          : { effectiveDate: source.effectiveDate })
      },
      budgetCost: source.budgetCost,
      priority: source.priority
    };
  }

  if (source.kind === "sec-companyfacts") {
    return {
      id: `source-${source.id}`,
      missingInformationId,
      connectorId: "sec-edgar-companyfacts",
      sourceType: "sec-edgar",
      query: {
        kind: source.kind,
        cik: source.cik,
        userAgent: source.userAgent,
        subjectRole: source.subjectRole
      },
      budgetCost: source.budgetCost,
      priority: source.priority
    };
  }

  return {
    id: `source-${source.id}`,
    missingInformationId,
    connectorId: "clinical-trials-v2-study",
    sourceType: "clinical-trials",
    query: {
      kind: source.kind,
      nctId: source.nctId,
      subjectRole: source.subjectRole
    },
    budgetCost: source.budgetCost,
    priority: source.priority
  };
}

function compareSources(
  left: PlannedResearchSource,
  right: PlannedResearchSource
): number {
  const priorityComparison = right.priority - left.priority;

  return priorityComparison !== 0
    ? priorityComparison
    : compareStrings(left.id, right.id);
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
