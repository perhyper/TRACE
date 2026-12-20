import { readFile } from "node:fs/promises";

import { z } from "zod";

import {
  ClinicalTrialsStudyConnector,
  clinicalTrialQuerySchema
} from "./connectors/clinical-trials.js";
import {
  ResearchDocumentConnector,
  documentUrlQuerySchema
} from "./connectors/document.js";
import {
  LocalDocumentConnector,
  localDocumentQuerySchema
} from "./connectors/local-document.js";
import {
  BraveWebSearchConnector
} from "./connectors/web-search.js";
import type {
  BraveWebSearchConnectorOptions
} from "./connectors/web-search.js";
import {
  SecEdgarCompanyFactsConnector,
  secCompanyFactsQuerySchema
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
import {
  autonomousWebConfigSchema,
  braveWebSearchConnectorId,
  cohortResearchSpecSchema,
  createAutonomousWebPlanner
} from "./web-planner.js";

const nonEmptyStringSchema = z.string().trim().min(1);
const sourceIdSchema = nonEmptyStringSchema
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
const sourceOptionsSchema = z
  .object({
    id: sourceIdSchema,
    missingInformationId: sourceIdSchema.optional(),
    priority: z.number().int().min(0).max(100).default(50),
    budgetCost: z.number().int().positive().max(10_000).default(1)
  })
  .strict();

const documentSourceSchema = documentUrlQuerySchema
  .extend(sourceOptionsSchema.shape)
  .strict();

const localDocumentSourceSchema = localDocumentQuerySchema
  .extend(sourceOptionsSchema.shape)
  .strict();

const secSourceSchema = secCompanyFactsQuerySchema
  .extend(sourceOptionsSchema.shape)
  .strict();

const clinicalTrialSourceSchema = clinicalTrialQuerySchema
  .extend(sourceOptionsSchema.shape)
  .strict();

export const plannedResearchSourceSchema = z.discriminatedUnion("kind", [
  documentSourceSchema,
  localDocumentSourceSchema,
  secSourceSchema,
  clinicalTrialSourceSchema
]);

export const traceResearchPlanSchema = z
  .object({
    schemaVersion: z.literal("trace.research-plan.v1"),
    sources: z.array(plannedResearchSourceSchema).default([]),
    autonomousWeb: autonomousWebConfigSchema.optional(),
    cohort: cohortResearchSpecSchema.optional(),
    policy: researchLoopPolicySchema.partial().optional()
  })
  .strict()
  .superRefine((plan, context) => {
    const hasExplicitPeerMarketPositionSource = plan.sources.some(
      (source) =>
        (
          source.subjectRole === "peer" ||
          source.subjectRole === "market"
        ) &&
        source.researchIntent === "peer-market-position"
    );
    const isGapPinnedExplicitPlan =
      plan.sources.length > 0 &&
      plan.sources.every(
        (source) =>
          source.kind === "local-document" &&
          source.missingInformationId !== undefined
      );
    const declaredCohortPeerNames = new Map(
      (plan.cohort?.namedPeers ?? []).map((peer) => [
        normalizePeerName(peer.name),
        peer.name
      ])
    );
    const explicitPeerCohortNames = new Set(
      plan.sources
        .filter(
          (source) =>
            (
              source.subjectRole === "peer" ||
              source.subjectRole === "market"
            ) &&
            source.researchIntent === "peer-cohort" &&
            source.cohortPeerName !== undefined
        )
        .map((source) => normalizePeerName(source.cohortPeerName ?? ""))
    );

    if (
      plan.autonomousWeb === undefined &&
      !isGapPinnedExplicitPlan &&
      !hasExplicitPeerMarketPositionSource
    ) {
      context.addIssue({
        code: "custom",
        path: ["sources"],
        message:
          "A research plan requires autonomousWeb or an explicit peer-market-position source with subjectRole peer or market"
      });
    }

    if (plan.cohort === undefined) {
      context.addIssue({
        code: "custom",
        path: ["cohort"],
        message:
          "Every research plan requires an agent-built cohort specification with at least three named peers"
      });
    }

    if (
      plan.autonomousWeb === undefined &&
      !isGapPinnedExplicitPlan &&
      explicitPeerCohortNames.size < 3
    ) {
      context.addIssue({
        code: "custom",
        path: ["sources"],
        message:
          "A research plan without autonomousWeb requires explicit peer-cohort sources for at least three distinct declared peers"
      });
    }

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

      if (
        source.missingInformationId !== undefined &&
        (
          (
            source.researchIntent === "peer-cohort" &&
            source.missingInformationId !==
              "missing-peer-cohort-prior"
          ) ||
          (
            source.researchIntent ===
              "peer-market-position" &&
            source.missingInformationId !==
              "missing-peer-market-position"
          ) ||
          (
            source.researchIntent === "target-gap" &&
            (
              source.missingInformationId ===
                "missing-peer-cohort-prior" ||
              source.missingInformationId ===
                "missing-peer-market-position"
            )
          )
        )
      ) {
        context.addIssue({
          code: "custom",
          path: [
            "sources",
            index,
            "missingInformationId"
          ],
          message:
            "A source missingInformationId must agree with its researchIntent"
        });
      }

      if (
        (
          source.researchIntent === "peer-cohort" ||
          source.researchIntent === "peer-market-position"
        ) &&
        source.subjectRole === "target"
      ) {
        context.addIssue({
          code: "custom",
          path: ["sources", index, "subjectRole"],
          message:
            "Peer research intent requires subjectRole peer or market"
        });
      }

      if (
        source.researchIntent === "peer-cohort" &&
        source.cohortPeerName === undefined
      ) {
        context.addIssue({
          code: "custom",
          path: ["sources", index, "cohortPeerName"],
          message:
            "An explicit peer-cohort source requires cohortPeerName"
        });
      }

      if (
        source.cohortPeerName !== undefined &&
        source.researchIntent !== "peer-cohort"
      ) {
        context.addIssue({
          code: "custom",
          path: ["sources", index, "cohortPeerName"],
          message:
            "cohortPeerName is only valid on explicit peer-cohort sources"
        });
      }

      if (
        source.cohortPeerName !== undefined &&
        plan.cohort !== undefined &&
        !declaredCohortPeerNames.has(
          normalizePeerName(source.cohortPeerName)
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["sources", index, "cohortPeerName"],
          message:
            `Explicit cohort peer ${source.cohortPeerName} is not declared in plan.cohort.namedPeers`
        });
      }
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
  readonly localArtifactRoot?: string;
  readonly localDocument?: Omit<
    ConstructorParameters<typeof LocalDocumentConnector>[0],
    "localArtifactRoot"
  >;
  readonly secEdgar?: ConstructorParameters<typeof SecEdgarCompanyFactsConnector>[0];
  readonly clinicalTrials?: ConstructorParameters<typeof ClinicalTrialsStudyConnector>[0];
  readonly autonomousWeb?: ResearchConnector;
  readonly autonomousWebOptions?: BraveWebSearchConnectorOptions;
  readonly environment?: Readonly<Record<string, string | undefined>>;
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
  const connectorInstances: ResearchConnector[] = [
    new ResearchDocumentConnector(options.document),
    new SecEdgarCompanyFactsConnector(options.secEdgar),
    new ClinicalTrialsStudyConnector(options.clinicalTrials)
  ];
  const hasLocalDocumentSources = plan.sources.some(
    (source) => source.kind === "local-document"
  );

  if (hasLocalDocumentSources) {
    if (options.localArtifactRoot === undefined) {
      throw new Error(
        "localArtifactRoot is required when a research plan contains local-document sources"
      );
    }

    connectorInstances.push(
      new LocalDocumentConnector({
        ...options.localDocument,
        localArtifactRoot: options.localArtifactRoot
      })
    );
  }

  if (plan.autonomousWeb !== undefined) {
    const autonomousDocumentOptions =
      options.autonomousWebOptions?.document ??
      options.document;
    const autonomousWebConnector =
      options.autonomousWeb ??
      new BraveWebSearchConnector({
        ...options.autonomousWebOptions,
        resolveApiKey:
          options.autonomousWebOptions?.resolveApiKey ??
          ((environmentVariable) =>
            options.environment?.[environmentVariable]),
        ...(autonomousDocumentOptions === undefined
          ? {}
          : { document: autonomousDocumentOptions })
      });

    if (
      autonomousWebConnector.id !== braveWebSearchConnectorId ||
      autonomousWebConnector.sourceType !== "web"
    ) {
      throw new Error(
        `Autonomous web connector must use id=${braveWebSearchConnectorId} and sourceType=web`
      );
    }

    connectorInstances.push(autonomousWebConnector);
  }

  const connectors = new Map(
    connectorInstances.map((connector) => [connector.id, connector] as const)
  );
  const autonomousPlanner =
    plan.autonomousWeb === undefined
      ? undefined
      : createAutonomousWebPlanner(plan.autonomousWeb, plan.cohort);
  const planner: ResearchPlanner = {
    plan: (context) =>
      mergePlannedTasks([
        ...planResearchTasks(plan.sources, context),
        ...(autonomousPlanner?.plan(context) ?? [])
      ])
  };

  return {
    planner,
    connectors,
    policy: plan.policy
  };
}

function mergePlannedTasks(tasks: readonly ResearchTask[]): ResearchTask[] {
  const byFingerprint = new Map<string, ResearchTask>();

  for (const task of tasks) {
    const fingerprint = researchTaskFingerprint(task);
    const existing = byFingerprint.get(fingerprint);

    if (
      existing === undefined ||
      compareResearchTasks(task, existing) < 0
    ) {
      byFingerprint.set(fingerprint, task);
    }
  }

  return [...byFingerprint.values()].sort(compareResearchTasks);
}

function compareResearchTasks(
  left: ResearchTask,
  right: ResearchTask
): number {
  const priorityComparison = right.priority - left.priority;

  return priorityComparison !== 0
    ? priorityComparison
    : compareStrings(left.id, right.id);
}

function planResearchTasks(
  sources: readonly PlannedResearchSource[],
  context: ResearchPlanContext
): ResearchTask[] {
  const missingInformation = [...context.missingInformation].sort((left, right) =>
    compareStrings(left.id, right.id)
  );

  if (missingInformation.length === 0) {
    return [];
  }

  return [...sources]
    .sort(compareSources)
    .flatMap((source) => {
      const selectedGap = selectGapForSource(source, missingInformation);
      const fallbackGap = missingInformation.find(
        (gap) =>
          source.subjectRole !== "target" ||
          !isPeerResearchGap(gap.id)
      );

      if (
        (
          source.researchIntent !== undefined &&
          selectedGap === undefined
        ) ||
        (
          selectedGap === undefined &&
          fallbackGap === undefined
        )
      ) {
        return [];
      }

      const gap = selectedGap ?? fallbackGap;

      if (gap === undefined) {
        return [];
      }
      const task = taskForSource(source, gap.id);
      const fingerprint = researchTaskFingerprint(task);

      return context.attemptedTaskFingerprints.has(fingerprint) ? [] : [task];
    });
}

function selectGapForSource(
  source: PlannedResearchSource,
  missingInformation: ResearchPlanContext["missingInformation"]
) {
  if (source.missingInformationId !== undefined) {
    return missingInformation.find(
      (gap) => gap.id === source.missingInformationId
    );
  }

  if (source.researchIntent !== undefined) {
    if (source.researchIntent === "peer-market-position") {
      return missingInformation.find(
        (gap) => gap.id === "missing-peer-market-position"
      );
    }

    if (source.researchIntent === "peer-cohort") {
      return missingInformation.find(
        (gap) => gap.id === "missing-peer-cohort-prior"
      );
    }

    return missingInformation.find(
      (gap) =>
        gap.id !== "missing-peer-market-position" &&
        gap.id !== "missing-peer-cohort-prior"
    );
  }

  const preferredPattern =
    source.kind === "clinical-trial-by-nct"
      ? /\b(?:biotech|clinical|trial|program|pipeline|rnpv)\b/iu
      : source.kind === "sec-companyfacts"
        ? /\b(?:financial|revenue|income|cash|debt|asset|liabilit|equity|multiple|operating)\b/iu
        : undefined;

  if (preferredPattern === undefined) {
    return undefined;
  }

  return missingInformation.find(
    (gap) =>
      (
        source.subjectRole !== "target" ||
        !isPeerResearchGap(gap.id)
      ) &&
      preferredPattern.test(
        `${gap.id}\n${gap.topic}\n${gap.description}\n${gap.consequence}`
      )
  );
}

function isPeerResearchGap(gapId: string): boolean {
  return (
    gapId === "missing-peer-market-position" ||
    gapId === "missing-peer-cohort-prior"
  );
}

function taskForSource(
  source: PlannedResearchSource,
  missingInformationId: string
): ResearchTask {
  if (source.kind === "local-document") {
    return {
      id: `source-${source.id}`,
      missingInformationId,
      connectorId: "research-local-document",
      sourceType: "document",
      query: {
        kind: source.kind,
        localPath: source.localPath,
        sourceUrl: source.sourceUrl,
        capturedAt: source.capturedAt,
        captureMethod: source.captureMethod,
        contentType: source.contentType,
        expectedSha256: source.expectedSha256,
        expectedByteLength: source.expectedByteLength,
        sourceClass: source.sourceClass,
        subjectRole: source.subjectRole,
        ...(source.researchIntent === undefined
          ? {}
          : { researchIntent: source.researchIntent }),
        ...(source.cohortPeerName === undefined
          ? {}
          : { cohortPeerName: source.cohortPeerName }),
        ...(source.cohortPeerNames === undefined
          ? {}
          : { cohortPeerNames: source.cohortPeerNames }),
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
        ...(source.researchIntent === undefined
          ? {}
          : { researchIntent: source.researchIntent }),
        ...(source.cohortPeerName === undefined
          ? {}
          : { cohortPeerName: source.cohortPeerName }),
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
        subjectRole: source.subjectRole,
        ...(source.researchIntent === undefined
          ? {}
          : { researchIntent: source.researchIntent }),
        ...(source.cohortPeerName === undefined
          ? {}
          : { cohortPeerName: source.cohortPeerName })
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
      subjectRole: source.subjectRole,
      ...(source.researchIntent === undefined
        ? {}
        : { researchIntent: source.researchIntent }),
      ...(source.cohortPeerName === undefined
        ? {}
        : { cohortPeerName: source.cohortPeerName })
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

function normalizePeerName(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}
