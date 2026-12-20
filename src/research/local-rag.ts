import { createHash } from "node:crypto";

import { z } from "zod";

import {
  cohortPeerNameSchema,
  cohortScopeSchema,
  companyIdentitySchema,
  decisionModeSchema,
  factResearchIntentSchema,
  factSubjectRoleSchema,
  isoDateSchema,
  isoDateTimeSchema,
  missingInformationSchema,
  sourceClassSchema
} from "../domain/schemas.js";
import type {
  FactResearchIntent,
  FactSubjectRole,
  MissingInformation,
  SourceClass
} from "../domain/schemas.js";
import {
  evidenceBundleSchema,
  normalizeEvidenceBundle
} from "../providers/evidence-bundle.js";
import type {
  EvidenceBundle
} from "../providers/evidence-bundle.js";
import {
  runTraceAnalyzer
} from "../runtime/analyzer.js";
import {
  countEligibleLedgerCohortSources
} from "../runtime/cohort-prior.js";
import {
  collectTraceMissingInformation
} from "./trace-runtime.js";
import {
  defaultResearchLoopPolicy,
  researchLoopPolicySchema
} from "./contracts.js";

const nonEmptyStringSchema = z.string().trim().min(1);
const identifierSchema = nonEmptyStringSchema
  .max(110)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
const sha256Schema = z
  .string()
  .regex(/^[a-f0-9]{64}$/u, "Expected a lowercase SHA-256 hex digest");
export const maximumLocalRagCaptureBytes = 12 * 1_024 * 1_024;
const canonicalUtcIsoDateTimeSchema = isoDateTimeSchema.refine(
  (value) => {
    const timestamp = Date.parse(value);

    return (
      Number.isFinite(timestamp) &&
      new Date(timestamp).toISOString() === value
    );
  },
  "Expected canonical UTC ISO time identical to Date.toISOString()"
);
export const localRagSourceClassSchema = sourceClassSchema.exclude([
  "audited-filing",
  "regulatory-filing",
  "government",
  "legal-record",
  "market-data"
]);

export const localRagSpecSchema = z
  .object({
    schemaVersion: z.literal("trace.local-rag-spec.v1"),
    cohort: cohortScopeSchema,
    policy: researchLoopPolicySchema.partial().optional()
  })
  .strict();

export const localRagStageSchema = z.enum([
  "initial",
  "recovery-1",
  "recovery-2"
]);

export const localRagWorkItemSchema = z
  .object({
    id: identifierSchema,
    gap: missingInformationSchema,
    researchIntent: factResearchIntentSchema,
    subjectRole: factSubjectRoleSchema,
    query: nonEmptyStringSchema.max(4_000),
    stage: localRagStageSchema,
    allowedCohortPeerNames: z
      .array(cohortPeerNameSchema)
      .max(12)
      .transform(uniqueSortedPeerNames),
    snippetsAreEvidence: z.literal(false),
    seedHash: sha256Schema,
    specHash: sha256Schema
  })
  .strict()
  .superRefine((item, context) => {
    const allowedPeerCount = item.allowedCohortPeerNames.length;

    if (
      item.researchIntent === "peer-cohort" &&
      (
        item.subjectRole !== "peer" ||
        allowedPeerCount !== 1
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["allowedCohortPeerNames"],
        message:
          "A peer-cohort work item must be peer-scoped to exactly one allowed cohort member"
      });
    }

    if (
      item.researchIntent === "peer-market-position" &&
      (
        item.subjectRole !== "market" ||
        allowedPeerCount < 3
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["allowedCohortPeerNames"],
        message:
          "A peer-market-position work item must be market-scoped to at least three allowed cohort members"
      });
    }

    if (
      item.researchIntent === "target-gap" &&
      (
        item.subjectRole !== "target" ||
        allowedPeerCount !== 0
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["subjectRole"],
        message:
          "A target-gap work item must be target-scoped without cohort peers"
      });
    }
  });

export const localRagWorkOrderSchema = z
  .object({
    schemaVersion: z.literal("trace.local-rag-work-order.v1"),
    target: companyIdentitySchema,
    measurementDate: isoDateSchema,
    decisionMode: decisionModeSchema,
    cohort: cohortScopeSchema,
    policy: researchLoopPolicySchema.partial().optional(),
    seedHash: sha256Schema,
    specHash: sha256Schema,
    workItems: z.array(localRagWorkItemSchema)
  })
  .strict()
  .superRefine((order, context) => {
    const workItemIds = new Set<string>();
    const expectedSpecHash = sha256(
      canonicalJson({
        schemaVersion: "trace.local-rag-spec.v1",
        cohort: order.cohort,
        ...(order.policy === undefined
          ? {}
          : { policy: order.policy })
      })
    );

    if (order.specHash !== expectedSpecHash) {
      context.addIssue({
        code: "custom",
        path: ["specHash"],
        message:
          "Work order specHash does not match its cohort and policy"
      });
    }

    for (const [index, item] of order.workItems.entries()) {
      if (workItemIds.has(item.id)) {
        context.addIssue({
          code: "custom",
          path: ["workItems", index, "id"],
          message: `Duplicate local RAG work item id: ${item.id}`
        });
      }

      workItemIds.add(item.id);

      if (item.seedHash !== order.seedHash) {
        context.addIssue({
          code: "custom",
          path: ["workItems", index, "seedHash"],
          message: "Work item seedHash must match its work order"
        });
      }

      if (item.specHash !== order.specHash) {
        context.addIssue({
          code: "custom",
          path: ["workItems", index, "specHash"],
          message: "Work item specHash must match its work order"
        });
      }
    }

    const cohortWorkItems = order.workItems.filter(
      (item) => item.researchIntent === "peer-cohort"
    );

    if (cohortWorkItems.length > 0) {
      const declaredPeerNames = new Set(
        order.cohort.namedPeers.map((peer) =>
          normalizePeerName(peer.name)
        )
      );
      const workItemPeerNames = cohortWorkItems.map((item) =>
        normalizePeerName(item.allowedCohortPeerNames[0] ?? "")
      );
      const uniqueWorkItemPeerNames = new Set(workItemPeerNames);

      if (
        workItemPeerNames.length !== declaredPeerNames.size ||
        uniqueWorkItemPeerNames.size !== declaredPeerNames.size ||
        [...declaredPeerNames].some(
          (peerName) => !uniqueWorkItemPeerNames.has(peerName)
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["workItems"],
          message:
            "Peer-cohort work items must cover every declared cohort peer exactly once"
        });
      }
    }

    const marketWorkItems = order.workItems.filter(
      (item) =>
        item.researchIntent === "peer-market-position"
    );

    if (marketWorkItems.length > 0) {
      const marketStages = new Set(
        marketWorkItems.map((item) => item.stage)
      );

      if (
        marketWorkItems.length !== localPeerMarketStages.length ||
        marketStages.size !== localPeerMarketStages.length ||
        localPeerMarketStages.some(
          (stage) => !marketStages.has(stage)
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["workItems"],
          message:
            "Peer-market-position work items must contain each required stage exactly once"
        });
      }
    }
  });

export const localRagCaptureMethodSchema = z.enum([
  "codex-browser",
  "codex-computer-use",
  "direct-download"
]);

export const localRagContentTypeSchema = z.enum([
  "text/html",
  "application/xhtml+xml",
  "application/json",
  "application/pdf"
]);

export const localRagCaptureSchema = z
  .object({
    id: identifierSchema,
    workItemId: identifierSchema,
    relativePath: nonEmptyStringSchema
      .max(500)
      .refine(isSafeRelativePath, "Expected a safe plan-relative file path"),
    sourceUrl: nonEmptyStringSchema
      .max(2_048)
      .refine(
        isCanonicalHttpsUrl,
        "Expected a canonical HTTPS URL without credentials or a fragment"
      ),
    sourceTitle: nonEmptyStringSchema.max(240),
    capturedAt: canonicalUtcIsoDateTimeSchema,
    captureMethod: localRagCaptureMethodSchema,
    contentType: localRagContentTypeSchema,
    byteLength: z
      .number()
      .int()
      .positive()
      .max(maximumLocalRagCaptureBytes),
    sha256: sha256Schema,
    sourceClass: localRagSourceClassSchema,
    publishedDate: isoDateSchema.optional(),
    effectiveDate: isoDateSchema.optional(),
    cohortPeerName: cohortPeerNameSchema.optional()
  })
  .strict();

export const localRagCaptureManifestSchema = z
  .object({
    schemaVersion: z.literal("trace.local-rag-capture-manifest.v1"),
    seedHash: sha256Schema,
    specHash: sha256Schema,
    captures: z.array(localRagCaptureSchema).min(1).max(100)
  })
  .strict()
  .superRefine((manifest, context) => {
    const captureIds = new Set<string>();
    const relativePaths = new Set<string>();
    const workItemUrls = new Set<string>();

    for (const [index, capture] of manifest.captures.entries()) {
      if (captureIds.has(capture.id)) {
        context.addIssue({
          code: "custom",
          path: ["captures", index, "id"],
          message: `Duplicate local RAG capture id: ${capture.id}`
        });
      }

      captureIds.add(capture.id);

      if (relativePaths.has(capture.relativePath)) {
        context.addIssue({
          code: "custom",
          path: ["captures", index, "relativePath"],
          message:
            `Duplicate local RAG capture path: ${capture.relativePath}`
        });
      }

      relativePaths.add(capture.relativePath);
      const workItemUrl =
        `${capture.workItemId}\u0000${capture.sourceUrl}`;

      if (workItemUrls.has(workItemUrl)) {
        context.addIssue({
          code: "custom",
          path: ["captures", index, "sourceUrl"],
          message:
            "A work item cannot cite the same canonical source URL twice"
        });
      }

      workItemUrls.add(workItemUrl);
    }
  });

export type LocalRagSpec = z.infer<typeof localRagSpecSchema>;
export type LocalRagStage = z.infer<typeof localRagStageSchema>;
export type LocalRagWorkItem = z.infer<typeof localRagWorkItemSchema>;
export type LocalRagWorkOrder = z.infer<typeof localRagWorkOrderSchema>;
export type LocalRagCaptureMethod = z.infer<
  typeof localRagCaptureMethodSchema
>;
export type LocalRagContentType = z.infer<
  typeof localRagContentTypeSchema
>;
export type LocalRagCapture = z.infer<typeof localRagCaptureSchema>;
export type LocalRagCaptureManifest = z.infer<
  typeof localRagCaptureManifestSchema
>;

export interface CompiledLocalDocumentSource {
  readonly id: string;
  readonly kind: "local-document";
  readonly missingInformationId: string;
  readonly localPath: string;
  readonly sourceUrl: string;
  readonly sourceClass: SourceClass;
  readonly subjectRole: FactSubjectRole;
  readonly researchIntent: FactResearchIntent;
  readonly capturedAt: string;
  readonly captureMethod: LocalRagCaptureMethod;
  readonly contentType: LocalRagContentType;
  readonly expectedByteLength: number;
  readonly expectedSha256: string;
  readonly title: string;
  readonly cohortPeerName?: string;
  readonly cohortPeerNames?: readonly string[];
  readonly publishedDate?: string;
  readonly effectiveDate?: string;
  readonly priority: number;
  readonly budgetCost: number;
}

export interface CompiledLocalRagResearchPlan {
  readonly schemaVersion: "trace.research-plan.v1";
  readonly sources: readonly CompiledLocalDocumentSource[];
  readonly cohort: LocalRagSpec["cohort"];
  readonly policy?: LocalRagSpec["policy"];
}

export function prepareLocalRagWorkOrder(
  bundleInput: EvidenceBundle,
  specificationInput: LocalRagSpec
): LocalRagWorkOrder {
  const bundle = evidenceBundleSchema.parse(bundleInput);
  const specification = localRagSpecSchema.parse(specificationInput);

  if (
    bundle.cohortScope !== undefined &&
    canonicalJson(bundle.cohortScope) !==
      canonicalJson(specification.cohort)
  ) {
    throw new Error(
      "The local RAG cohort specification conflicts with bundle.cohortScope"
    );
  }

  const scopedBundle = evidenceBundleSchema.parse({
    ...bundle,
    cohortScope: specification.cohort
  });
  const analysis = runTraceAnalyzer(
    normalizeEvidenceBundle(scopedBundle)
  );
  const missingInformation = ensureMandatoryComparisonGaps(
    collectTraceMissingInformation(analysis),
    analysis
  );
  const seedHash = sha256(canonicalJson(bundle));
  const specHash = sha256(canonicalJson(specification));
  const route = analysis.peerMarketPosition.route;
  const peerNames = uniqueSortedPeerNames(
    specification.cohort.namedPeers.map((peer) => peer.name)
  );
  const workItems = missingInformation
    .flatMap((gap) =>
      workItemsForGap({
        gap,
        bundle,
        specification,
        route,
        peerNames,
        seedHash,
        specHash
      })
    )
    .sort(compareWorkItems);

  return localRagWorkOrderSchema.parse({
    schemaVersion: "trace.local-rag-work-order.v1",
    target: bundle.target,
    measurementDate: bundle.measurementDate,
    decisionMode: bundle.decisionMode,
    cohort: specification.cohort,
    ...(specification.policy === undefined
      ? {}
      : { policy: specification.policy }),
    seedHash,
    specHash,
    workItems
  });
}

export function compileLocalRagResearchPlan(
  workOrderInput: LocalRagWorkOrder,
  manifestInput: LocalRagCaptureManifest
): CompiledLocalRagResearchPlan {
  const workOrder = localRagWorkOrderSchema.parse(workOrderInput);
  const manifest = localRagCaptureManifestSchema.parse(manifestInput);

  if (manifest.seedHash !== workOrder.seedHash) {
    throw new Error(
      "Capture manifest seedHash does not match the local RAG work order"
    );
  }

  if (manifest.specHash !== workOrder.specHash) {
    throw new Error(
      "Capture manifest specHash does not match the local RAG work order"
    );
  }

  const workItemsById = new Map(
    workOrder.workItems.map((item) => [item.id, item] as const)
  );
  const sources = [...manifest.captures]
    .sort(compareCaptures)
    .map((capture) =>
      compileCapture(capture, workItemsById, workOrder.measurementDate)
    );
  const cohortWorkItems = workOrder.workItems.filter(
    (item) => item.researchIntent === "peer-cohort"
  );

  if (cohortWorkItems.length > 0) {
    const capturesByWorkItemId = new Set(
      manifest.captures.map((capture) => capture.workItemId)
    );
    const missingWorkItem = cohortWorkItems.find(
      (item) => !capturesByWorkItemId.has(item.id)
    );

    if (missingWorkItem !== undefined) {
      throw new Error(
        `A local RAG plan must capture every peer-cohort work item; missing ${missingWorkItem.allowedCohortPeerNames[0] ?? missingWorkItem.id}`
      );
    }

    const coveredPeers = new Set(
      sources
        .filter(
          (source) => source.researchIntent === "peer-cohort"
        )
        .map((source) => source.cohortPeerName)
        .filter((name): name is string => name !== undefined)
        .map(normalizePeerName)
    );
    const declaredPeers = new Set(
      workOrder.cohort.namedPeers.map((peer) =>
        normalizePeerName(peer.name)
      )
    );

    if (
      coveredPeers.size !== declaredPeers.size ||
      [...declaredPeers].some(
        (peerName) => !coveredPeers.has(peerName)
      )
    ) {
      throw new Error(
        "A local RAG plan must capture every declared cohort peer"
      );
    }
  }

  const marketWorkItems = workOrder.workItems.filter(
    (item) => item.researchIntent === "peer-market-position"
  );

  if (marketWorkItems.length > 0) {
    const capturesByWorkItemId = new Set(
      manifest.captures.map((capture) => capture.workItemId)
    );
    const missingStage = marketWorkItems.find(
      (item) => !capturesByWorkItemId.has(item.id)
    );

    if (missingStage !== undefined) {
      throw new Error(
        `A local RAG plan must capture the open peer-market-position stage ${missingStage.stage}`
      );
    }

    ensureDistinctMarketCaptureProvenance(
      marketWorkItems,
      manifest.captures
    );
  }

  return {
    schemaVersion: "trace.research-plan.v1",
    sources,
    cohort: workOrder.cohort,
    policy: localRagExecutionPolicy(
      workOrder.policy,
      sources
    )
  };
}

function localRagExecutionPolicy(
  requestedPolicy: LocalRagSpec["policy"],
  sources: readonly CompiledLocalDocumentSource[]
) {
  const basePolicy = researchLoopPolicySchema.parse({
    ...defaultResearchLoopPolicy,
    ...requestedPolicy
  });
  const requiredTasks = sources.length;
  const requiredBudget = sources.reduce(
    (sum, source) => sum + source.budgetCost,
    0
  );

  return researchLoopPolicySchema.parse({
    ...basePolicy,
    maxTasks: Math.max(
      basePolicy.maxTasks,
      requiredTasks
    ),
    maxTasksPerRound: Math.max(
      basePolicy.maxTasksPerRound,
      requiredTasks
    ),
    maxBudgetUnits: Math.max(
      basePolicy.maxBudgetUnits,
      requiredBudget
    ),
    maxDocuments: Math.max(
      basePolicy.maxDocuments,
      requiredTasks
    ),
    maxEvidenceRecords: Math.max(
      basePolicy.maxEvidenceRecords,
      requiredTasks * 100
    ),
    maxDurationMs: Math.max(
      basePolicy.maxDurationMs,
      defaultResearchLoopPolicy.maxDurationMs
    )
  });
}

function ensureDistinctMarketCaptureProvenance(
  marketWorkItems: readonly LocalRagWorkItem[],
  captures: readonly LocalRagCapture[]
): void {
  const marketStagesByWorkItemId = new Map(
    marketWorkItems.map(
      (item) => [item.id, item.stage] as const
    )
  );
  const urlStages = new Map<string, LocalRagStage>();
  const hashStages = new Map<string, LocalRagStage>();

  for (const capture of captures) {
    const stage = marketStagesByWorkItemId.get(
      capture.workItemId
    );

    if (stage === undefined) {
      continue;
    }

    const priorUrlStage = urlStages.get(capture.sourceUrl);

    if (
      priorUrlStage !== undefined &&
      priorUrlStage !== stage
    ) {
      throw new Error(
        `Peer-market-position stages ${priorUrlStage} and ${stage} cannot use the same canonical source URL`
      );
    }

    urlStages.set(capture.sourceUrl, stage);
    const priorHashStage = hashStages.get(capture.sha256);

    if (
      priorHashStage !== undefined &&
      priorHashStage !== stage
    ) {
      throw new Error(
        `Peer-market-position stages ${priorHashStage} and ${stage} cannot use the same SHA-256`
      );
    }

    hashStages.set(capture.sha256, stage);
  }
}

function ensureMandatoryComparisonGaps(
  gaps: readonly MissingInformation[],
  analysis: ReturnType<typeof runTraceAnalyzer>
): MissingInformation[] {
  const byId = new Map(gaps.map((gap) => [gap.id, gap] as const));

  if (
    analysis.ledger.decisionMode !== "valuation-review" &&
    analysis.ledger.decisionMode !== "full-analysis"
  ) {
    return [...byId.values()].sort(compareGaps);
  }

  if (
    analysis.peerMarketPosition.status === "insufficient" &&
    !byId.has("missing-peer-market-position")
  ) {
    byId.set(
      "missing-peer-market-position",
      missingPeerMarketPosition(analysis)
    );
  }

  const cohortSourceCount = countEligibleLedgerCohortSources(
    analysis.ledger,
    analysis.peerMarketPosition.route
  );

  if (
    cohortSourceCount < 3 &&
    !byId.has("missing-peer-cohort-prior")
  ) {
    byId.set(
      "missing-peer-cohort-prior",
      missingPeerCohort(cohortSourceCount)
    );
  }

  return [...byId.values()].sort(compareGaps);
}

function missingPeerMarketPosition(
  analysis: ReturnType<typeof runTraceAnalyzer>
): MissingInformation {
  return missingInformationSchema.parse({
    id: "missing-peer-market-position",
    topic: "Current peer market position",
    description:
      `Only ${String(analysis.peerMarketPosition.sourceCount)} independent source(s) across ${String(analysis.peerMarketPosition.basisCount)} comparison basis(es) currently support the target's peer market position.`,
    consequence:
      "TRACE cannot place the target relative to its current peer market without three independent sources spanning at least two comparison bases.",
    requiredFor: ["review", "report"]
  });
}

function missingPeerCohort(
  sourceCount: number
): MissingInformation {
  return missingInformationSchema.parse({
    id: "missing-peer-cohort-prior",
    topic: "Industry- and stage-comparable company valuation cohort",
    description:
      `Only ${String(sourceCount)} independent, recent, cutoff-eligible cohort source(s) are available. Execute the agent-built cohort work order.`,
    consequence:
      "TRACE cannot triangulate the target against a current custom cohort without three independent comparable observations.",
    requiredFor: ["headline-valuation", "review"]
  });
}

interface WorkItemContext {
  readonly gap: MissingInformation;
  readonly bundle: EvidenceBundle;
  readonly specification: LocalRagSpec;
  readonly route: string;
  readonly peerNames: readonly string[];
  readonly seedHash: string;
  readonly specHash: string;
}

function workItemsForGap(
  context: WorkItemContext
): LocalRagWorkItem[] {
  if (context.gap.id === "missing-peer-cohort-prior") {
    return context.peerNames.map((peerName) =>
      createWorkItem(
        context,
        "peer-cohort",
        "peer",
        [peerName],
        peerName
      )
    );
  }

  if (context.gap.id === "missing-peer-market-position") {
    return localPeerMarketStages.map((stage) =>
      createWorkItem(
        context,
        "peer-market-position",
        "market",
        context.peerNames,
        undefined,
        stage
      )
    );
  }

  return [
    createWorkItem(
      context,
      "target-gap",
      "target",
      []
    )
  ];
}

function createWorkItem(
  context: WorkItemContext,
  researchIntent: FactResearchIntent,
  subjectRole: FactSubjectRole,
  allowedCohortPeerNames: readonly string[],
  cohortPeerName?: string,
  stage: LocalRagStage = "initial"
): LocalRagWorkItem {
  const identity = [
    context.seedHash,
    context.specHash,
    context.gap.id,
    researchIntent,
    cohortPeerName ?? "",
    stage
  ].join("\u0000");
  const suffix = sha256(identity).slice(0, 16);
  const gapSlug = slugify(context.gap.id).slice(0, 60);

  return localRagWorkItemSchema.parse({
    id: `local-${gapSlug}-${stage}-${suffix}`,
    gap: context.gap,
    researchIntent,
    subjectRole,
    query: queryForWorkItem(
      context,
      researchIntent,
      cohortPeerName,
      stage
    ),
    stage,
    allowedCohortPeerNames,
    snippetsAreEvidence: false,
    seedHash: context.seedHash,
    specHash: context.specHash
  });
}

function queryForWorkItem(
  context: WorkItemContext,
  researchIntent: FactResearchIntent,
  cohortPeerName: string | undefined,
  stage: LocalRagStage
): string {
  const targetName = context.bundle.target.legalName;
  const date = context.bundle.measurementDate;
  const dimensions = cohortDimensions(context.specification);

  if (researchIntent === "peer-cohort") {
    return [
      `Retrieve current, dated primary or high-quality independent evidence for ${cohortPeerName ?? "the declared peer"} as a valuation comparable for ${targetName} at ${date}.`,
      `Route: ${context.route}. Cohort dimensions: ${dimensions}.`,
      "Capture the original full document, its canonical HTTPS URL, publication or effective date, exact bytes, and SHA-256.",
      "Search-result snippets and screenshots are discovery aids only and are not evidence."
    ].join(" ");
  }

  if (researchIntent === "peer-market-position") {
    return [
      `Retrieve current evidence that positions ${targetName} against the declared cohort at ${date}.`,
      `Research stage: ${stage}. Route: ${context.route}. Cohort: ${context.peerNames.join(", ")}.`,
      peerMarketStageDirection(stage),
      "Capture original full documents; snippets and screenshots are not evidence."
    ].join(" ");
  }

  return [
    `Retrieve authoritative, dated evidence for ${targetName} at ${date} to resolve: ${context.gap.topic}.`,
    context.gap.description,
    `Route: ${context.route}. Required for: ${context.gap.requiredFor.join(", ")}.`,
    "Capture the original full document; snippets and screenshots are not evidence."
  ].join(" ");
}

const localPeerMarketStages = [
  "initial",
  "recovery-1",
  "recovery-2"
] as const satisfies readonly LocalRagStage[];

function peerMarketStageDirection(
  stage: LocalRagStage
): string {
  if (stage === "initial") {
    return "Prioritize public operating performance and current trading multiples from primary issuer materials or independent market documents.";
  }

  if (stage === "recovery-1") {
    return "Change direction to current M&A transactions and private financing valuations involving the target or declared peers.";
  }

  return "Change direction to current industry aggregates and benchmark distributions that independently contextualize the target and declared peers.";
}

function cohortDimensions(
  specification: LocalRagSpec
): string {
  const dimensions = specification.cohort.selectionDimensions;

  return [
    `business model=${dimensions.businessModel.join("/")}`,
    `geography=${dimensions.geography.join("/")}`,
    `scale=${dimensions.scale.join("/")}`,
    `maturity=${dimensions.maturity.join("/")}`
  ].join("; ");
}

function compileCapture(
  capture: LocalRagCapture,
  workItemsById: ReadonlyMap<string, LocalRagWorkItem>,
  measurementDate: string
): CompiledLocalDocumentSource {
  const workItem = workItemsById.get(capture.workItemId);

  if (workItem === undefined) {
    throw new Error(
      `Capture ${capture.id} references unknown work item ${capture.workItemId}`
    );
  }

  if (
    capture.publishedDate !== undefined &&
    capture.publishedDate > measurementDate
  ) {
    throw new Error(
      `Capture ${capture.id} was published after the measurement date`
    );
  }

  const capturedDate = canonicalUtcDate(capture.capturedAt);

  if (
    capturedDate > measurementDate &&
    capture.publishedDate === undefined
  ) {
    throw new Error(
      `Capture ${capture.id} requires publishedDate because it was acquired after the measurement date`
    );
  }

  const cohortPeerName = mappedCohortPeerName(capture, workItem);

  return {
    id: `local-${capture.id}`,
    kind: "local-document",
    missingInformationId: workItem.gap.id,
    localPath: capture.relativePath,
    sourceUrl: capture.sourceUrl,
    sourceClass: capture.sourceClass,
    subjectRole: workItem.subjectRole,
    researchIntent: workItem.researchIntent,
    capturedAt: capture.capturedAt,
    captureMethod: capture.captureMethod,
    contentType: capture.contentType,
    expectedByteLength: capture.byteLength,
    expectedSha256: capture.sha256,
    title: capture.sourceTitle,
    ...(cohortPeerName === undefined
      ? {}
      : { cohortPeerName }),
    ...(workItem.researchIntent === "peer-cohort"
      ? {
          cohortPeerNames: uniqueSortedPeerNames(
            [...workItemsById.values()]
              .filter(
                (item) =>
                  item.researchIntent === "peer-cohort"
              )
              .flatMap(
                (item) => item.allowedCohortPeerNames
              )
          )
        }
      : {}),
    ...(capture.publishedDate === undefined
      ? {}
      : { publishedDate: capture.publishedDate }),
    ...(capture.effectiveDate === undefined
      ? {}
      : { effectiveDate: capture.effectiveDate }),
    priority: priorityForIntent(workItem.researchIntent),
    budgetCost: 1
  };
}

function canonicalUtcDate(value: string): string {
  return new Date(Date.parse(value)).toISOString().slice(0, 10);
}

function mappedCohortPeerName(
  capture: LocalRagCapture,
  workItem: LocalRagWorkItem
): string | undefined {
  if (workItem.researchIntent !== "peer-cohort") {
    if (capture.cohortPeerName !== undefined) {
      throw new Error(
        `Capture ${capture.id} cannot declare cohortPeerName for ${workItem.researchIntent}`
      );
    }

    return undefined;
  }

  if (capture.cohortPeerName === undefined) {
    throw new Error(
      `Capture ${capture.id} requires cohortPeerName for peer-cohort work`
    );
  }

  const normalizedCaptureName = normalizePeerName(
    capture.cohortPeerName
  );
  const canonicalName = workItem.allowedCohortPeerNames.find(
    (peerName) =>
      normalizePeerName(peerName) === normalizedCaptureName
  );

  if (canonicalName === undefined) {
    throw new Error(
      `Capture ${capture.id} names off-plan cohort peer ${capture.cohortPeerName}`
    );
  }

  return canonicalName;
}

function priorityForIntent(
  intent: FactResearchIntent
): number {
  if (intent === "peer-market-position") {
    return 90;
  }

  if (intent === "peer-cohort") {
    return 95;
  }

  return 80;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entryValue]) => entryValue !== undefined)
        .sort(([left], [right]) => compareStrings(left, right))
        .map(([key, entryValue]) => [key, canonicalize(entryValue)])
    );
  }

  return value;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function uniqueSortedPeerNames(
  names: readonly string[]
): string[] {
  const canonicalNames = new Map<string, string>();

  for (const name of names) {
    const normalized = normalizePeerName(name);
    const existing = canonicalNames.get(normalized);

    if (existing === undefined || compareStrings(name, existing) < 0) {
      canonicalNames.set(normalized, name);
    }
  }

  return [...canonicalNames.values()].sort((left, right) =>
    compareStrings(normalizePeerName(left), normalizePeerName(right))
  );
}

function normalizePeerName(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function isSafeRelativePath(value: string): boolean {
  if (
    value.startsWith("/") ||
    value.startsWith("\\") ||
    /^[A-Za-z]:[\\/]/u.test(value) ||
    value.includes("\\") ||
    value.includes("\u0000")
  ) {
    return false;
  }

  const segments = value.split("/");

  return segments.every(
    (segment) =>
      segment.length > 0 &&
      segment !== "." &&
      segment !== ".."
  );
}

function isCanonicalHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);

    return (
      url.protocol === "https:" &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.hash.length === 0 &&
      url.href === value
    );
  } catch {
    return false;
  }
}

function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "") || "gap";
}

function compareWorkItems(
  left: LocalRagWorkItem,
  right: LocalRagWorkItem
): number {
  const gapComparison = compareStrings(left.gap.id, right.gap.id);

  if (gapComparison !== 0) {
    return gapComparison;
  }

  const peerComparison = compareStrings(
    left.allowedCohortPeerNames.map(normalizePeerName).join("\u0000"),
    right.allowedCohortPeerNames.map(normalizePeerName).join("\u0000")
  );

  if (peerComparison !== 0) {
    return peerComparison;
  }

  const stageComparison =
    localPeerMarketStages.indexOf(left.stage) -
    localPeerMarketStages.indexOf(right.stage);

  return stageComparison !== 0
    ? stageComparison
    : compareStrings(left.id, right.id);
}

function compareCaptures(
  left: LocalRagCapture,
  right: LocalRagCapture
): number {
  return compareStrings(left.id, right.id);
}

function compareGaps(
  left: MissingInformation,
  right: MissingInformation
): number {
  return compareStrings(left.id, right.id);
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
