import { createHash } from "node:crypto";

import { z } from "zod";

import {
  cohortPeerNameSchema,
  cohortScopeSchema
} from "../domain/schemas.js";
import type {
  MissingInformation
} from "../domain/schemas.js";
import {
  inferTargetCohortFundingStage
} from "../runtime/cohort-prior.js";
import {
  inferResearchRouteHint
} from "../runtime/routing.js";
import type {
  ResearchRouteHint
} from "../runtime/routing.js";
import type {
  ResearchPlanContext,
  ResearchPlanner,
  ResearchTask,
  ResearchTaskExecution
} from "./contracts.js";
import {
  researchQueryFingerprint,
  researchTaskFingerprint
} from "./loop.js";

export const braveWebSearchConnectorId = "brave-web-search";

const nonEmptyStringSchema = z.string().trim().min(1);
const environmentVariableSchema = nonEmptyStringSchema
  .max(120)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/u);
const domainSchema = nonEmptyStringSchema
  .max(253)
  .transform((value) => value.toLowerCase().replace(/\.$/u, ""))
  .pipe(
    z.string().regex(
      /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u,
      "Expected a hostname without a scheme, path, port, or wildcard"
    )
  );
const searchLanguageSchema = nonEmptyStringSchema
  .max(16)
  .transform((value) => value.toLowerCase())
  .pipe(z.string().regex(/^[a-z]{2,8}(?:-[a-z]{2,8})?$/u));
export const cohortResearchSpecSchema = cohortScopeSchema
  .superRefine((specification, context) => {
    for (const stageIndex of [0, 1, 2]) {
      const stagePeerEntries = specification.namedPeers
        .map((peer, index) => ({ peer, index }))
        .filter(({ index }) => index % 3 === stageIndex);
      const peerClause = cohortPeerClause(
        stagePeerEntries.map(({ peer }) => peer.name)
      );

      if (
        peerClause !== undefined &&
        (
          peerClause.length > 280 ||
          queryWordCount(peerClause) > 30
        )
      ) {
        context.addIssue({
          code: "custom",
          path: [
            "namedPeers",
            stagePeerEntries[0]?.index ?? stageIndex,
            "name"
          ],
          message:
            "Named cohort peers assigned to one search stage must fit within 280 characters and 30 words"
        });
      }
    }
  });

export const autonomousWebConfigSchema = z
  .object({
    provider: z.literal("brave"),
    apiKeyEnv: environmentVariableSchema.default("BRAVE_SEARCH_API_KEY"),
    maxResultsPerQuery: z.number().int().min(1).max(20).default(3),
    allowedDomains: z
      .array(domainSchema)
      .max(20)
      .transform(uniqueSorted)
      .optional(),
    searchLanguage: searchLanguageSchema.default("en")
  })
  .strict();

export const autonomousWebStageSchema = z.enum([
  "initial",
  "recovery-1",
  "recovery-2"
]);

const boundedSearchQuerySchema = nonEmptyStringSchema
  .max(400)
  .refine(
    (value) => queryWordCount(value) <= 50,
    "Autonomous web queries must contain at most 50 whitespace-delimited words"
  );

export const braveWebSearchQuerySchema = z
  .object({
    kind: z.literal("autonomous-web-search"),
    provider: z.literal("brave"),
    intent: z
      .enum([
        "target-gap",
        "peer-cohort",
        "peer-market-position"
      ])
      .default("target-gap"),
    subjectRole: z.enum(["target", "market"]).default("target"),
    cohortPeerNames: z
      .array(cohortPeerNameSchema)
      .min(1)
      .max(12)
      .optional(),
    query: boundedSearchQuerySchema,
    stage: autonomousWebStageSchema,
    maxResults: z.number().int().min(1).max(20),
    apiKeyEnv: environmentVariableSchema,
    allowedDomains: z.array(domainSchema).max(20).optional(),
    searchLanguage: searchLanguageSchema,
    excludedUrls: z.array(z.url()).max(200).default([]),
    snippetsAreEvidence: z.literal(false)
  })
  .strict();

export type AutonomousWebConfig = z.infer<typeof autonomousWebConfigSchema>;
export type AutonomousWebStage = z.infer<typeof autonomousWebStageSchema>;
export type BraveWebSearchQuery = z.infer<typeof braveWebSearchQuerySchema>;
export type CohortResearchSpec = z.infer<typeof cohortResearchSpecSchema>;

export function createAutonomousWebPlanner(
  input: AutonomousWebConfig,
  cohortSpecification?: CohortResearchSpec
): ResearchPlanner {
  const config = autonomousWebConfigSchema.parse(input);
  const cohort =
    cohortSpecification === undefined
      ? undefined
      : cohortResearchSpecSchema.parse(cohortSpecification);

  return {
    plan: (context) => planAutonomousWebTasks(config, context, cohort)
  };
}

export function planAutonomousWebTasks(
  input: AutonomousWebConfig,
  context: ResearchPlanContext,
  cohortSpecification?: CohortResearchSpec
): ResearchTask[] {
  const config = autonomousWebConfigSchema.parse(input);
  const cohort =
    cohortSpecification === undefined
      ? undefined
      : cohortResearchSpecSchema.parse(cohortSpecification);

  if (hasQueryIndependentProviderFailure(context)) {
    return [];
  }

  const budgetCost = 1 + config.maxResultsPerQuery;
  const maximumTasksThisRound = Math.max(0, Math.min(
    context.remainingTaskSlots,
    context.remainingTasksThisRound ?? context.remainingTaskSlots,
    Math.floor(context.remainingBudgetUnits / budgetCost)
  ));

  if (maximumTasksThisRound === 0) {
    return [];
  }

  const excludedUrls = existingEvidenceUrls(context);
  const queryTexts = new Set(
    (context.attemptHistory ?? [])
      .filter((execution) => execution.task.connectorId === braveWebSearchConnectorId)
      .map((execution) => webQueryText(execution.task))
      .filter((query): query is string => query !== undefined)
      .map(normalizeQueryForUniqueness)
  );
  const candidates: WebTaskCandidate[] = [];
  const missingInformation = [...context.missingInformation].sort(compareGaps);

  for (const gap of missingInformation) {
    const recoveryContext = recoveryContextForGap(gap, context);

    if (recoveryContext === undefined) {
      continue;
    }

    const stage = recoveryContext.stage;
    const queryText = buildStageQuery(
      stage,
      context,
      gap,
      cohort
    );
    const cohortPeerNames =
      isCohortGap(gap)
        ? namedPeerNamesForStage(cohort, stage)
        : [];
    const normalizedQuery = normalizeQueryForUniqueness(queryText);

    if (queryTexts.has(normalizedQuery)) {
      continue;
    }

    queryTexts.add(normalizedQuery);
    const parsedQuery = braveWebSearchQuerySchema.parse({
      kind: "autonomous-web-search",
      provider: config.provider,
      intent: isPeerMarketPositionGap(gap)
        ? "peer-market-position"
        : isCohortGap(gap)
          ? "peer-cohort"
          : "target-gap",
      subjectRole: isMarketRoleGap(gap) ? "market" : "target",
      ...(cohortPeerNames.length > 0
        ? { cohortPeerNames }
        : {}),
      query: queryText,
      stage,
      maxResults: config.maxResultsPerQuery,
      apiKeyEnv: config.apiKeyEnv,
      ...(config.allowedDomains === undefined
        ? {}
        : { allowedDomains: config.allowedDomains }),
      searchLanguage: config.searchLanguage,
      excludedUrls,
      snippetsAreEvidence: false
    });
    const query: ResearchTask["query"] = {
      kind: parsedQuery.kind,
      provider: parsedQuery.provider,
      intent: parsedQuery.intent,
      subjectRole: parsedQuery.subjectRole,
      ...(parsedQuery.cohortPeerNames === undefined
        ? {}
        : { cohortPeerNames: parsedQuery.cohortPeerNames }),
      query: parsedQuery.query,
      stage: parsedQuery.stage,
      maxResults: parsedQuery.maxResults,
      apiKeyEnv: parsedQuery.apiKeyEnv,
      ...(parsedQuery.allowedDomains === undefined
        ? {}
        : { allowedDomains: parsedQuery.allowedDomains }),
      searchLanguage: parsedQuery.searchLanguage,
      excludedUrls: parsedQuery.excludedUrls,
      snippetsAreEvidence: parsedQuery.snippetsAreEvidence
    };
    const task = {
      id: taskId(stage, gap.id, queryText),
      missingInformationId: gap.id,
      connectorId: braveWebSearchConnectorId,
      sourceType: "web",
      query,
      ...(recoveryContext.recovery === undefined
        ? {}
        : { recovery: recoveryContext.recovery }),
      budgetCost,
      priority: priorityForGap(gap)
    } satisfies ResearchTask;
    const fingerprint = researchTaskFingerprint(task);
    const queryFingerprint = researchQueryFingerprint(task);

    if (
      context.attemptedTaskFingerprints.has(fingerprint) ||
      context.attemptedQueryFingerprints?.has(queryFingerprint) === true
    ) {
      continue;
    }

    const history = webHistoryForGap(gap, context);

    candidates.push({
      task,
      remainingStages: remainingLineageStages(history.length, context),
      firstAttemptIndex: firstAttemptIndex(history, context),
      isContinuation: history.length > 0
    });
  }

  return selectWebLineageCohort(
    candidates,
    context,
    maximumTasksThisRound
  );
}

interface WebTaskCandidate {
  readonly task: ResearchTask;
  readonly remainingStages: number;
  readonly firstAttemptIndex: number;
  readonly isContinuation: boolean;
}

function webHistoryForGap(
  gap: MissingInformation,
  context: ResearchPlanContext
): readonly ResearchTaskExecution[] {
  return (context.attemptHistory ?? []).filter(
    (execution) =>
      execution.task.missingInformationId === gap.id &&
      execution.task.connectorId === braveWebSearchConnectorId
  );
}

function remainingLineageStages(
  completedStages: number,
  context: ResearchPlanContext
): number {
  const maximumRecoveries =
    context.maxRecoveriesPerMissingInformation ?? 2;
  const unattemptedStages = Math.max(
    1,
    1 + maximumRecoveries - completedStages
  );
  const remainingRounds = Math.max(1, context.remainingRounds ?? 1);

  return Math.min(unattemptedStages, remainingRounds);
}

function firstAttemptIndex(
  history: readonly ResearchTaskExecution[],
  context: ResearchPlanContext
): number {
  const firstAttempt = history[0];

  if (firstAttempt === undefined) {
    return Number.POSITIVE_INFINITY;
  }

  return (context.attemptHistory ?? []).indexOf(firstAttempt);
}

function selectWebLineageCohort(
  candidates: readonly WebTaskCandidate[],
  context: ResearchPlanContext,
  maximumTasksThisRound: number
): ResearchTask[] {
  const ordered = [...candidates].sort(compareWebTaskCandidates);
  const selected: WebTaskCandidate[] = [];
  let reservedBudgetUnits = 0;
  let reservedTaskSlots = 0;

  /*
   * A custom valuation cohort and broad market-position research are both
   * required comparison lineages. Reserve their first attempts before target
   * lineages so high-priority target gaps cannot consume every round. Only the
   * immediate attempt is reserved here; subsequent stages compete as
   * continuations, which keeps target research reachable under default bounds.
   */
  const mandatoryFirstAttempts = ordered
    .filter(
      (candidate) =>
        !candidate.isContinuation &&
        isMandatoryComparisonGapId(
          candidate.task.missingInformationId
        )
    )
    .sort(compareMandatoryComparisonCandidates);
  const hasScopedCohortFirstAttempt =
    mandatoryFirstAttempts.some(
      (candidate) =>
        candidate.task.missingInformationId ===
          "missing-peer-cohort-prior" &&
        Array.isArray(candidate.task.query["cohortPeerNames"]) &&
        candidate.task.query["cohortPeerNames"].length > 0
    );
  const mandatoryReservationLimit =
    maximumTasksThisRound >= 3 || !hasScopedCohortFirstAttempt
      ? 2
      : 1;

  for (const candidate of mandatoryFirstAttempts) {
    if (
      selected.length >= mandatoryReservationLimit ||
      selected.length >= maximumTasksThisRound ||
      reservedTaskSlots + 1 > context.remainingTaskSlots ||
      reservedBudgetUnits + candidate.task.budgetCost >
        context.remainingBudgetUnits
    ) {
      continue;
    }

    selected.push(candidate);
    reservedBudgetUnits += candidate.task.budgetCost;
    reservedTaskSlots += 1;
  }

  const highestPriorityTargetFirstAttempt =
    selected.length === 0
      ? undefined
      : ordered.find(
          (candidate) =>
            !candidate.isContinuation &&
            !isMandatoryComparisonGapId(
              candidate.task.missingInformationId
            )
        );

  if (
    highestPriorityTargetFirstAttempt !== undefined &&
    selected.length < maximumTasksThisRound &&
    reservedTaskSlots + 1 <= context.remainingTaskSlots &&
    reservedBudgetUnits +
      highestPriorityTargetFirstAttempt.task.budgetCost <=
      context.remainingBudgetUnits
  ) {
    selected.push(highestPriorityTargetFirstAttempt);
    reservedBudgetUnits +=
      highestPriorityTargetFirstAttempt.task.budgetCost;
    reservedTaskSlots += 1;
  }

  for (const candidate of ordered) {
    if (selected.length >= maximumTasksThisRound) {
      break;
    }

    if (selected.includes(candidate)) {
      continue;
    }

    const lineageBudgetUnits =
      candidate.remainingStages * candidate.task.budgetCost;

    if (
      reservedBudgetUnits + lineageBudgetUnits >
        context.remainingBudgetUnits ||
      reservedTaskSlots + candidate.remainingStages >
        context.remainingTaskSlots
    ) {
      continue;
    }

    selected.push(candidate);
    reservedBudgetUnits += lineageBudgetUnits;
    reservedTaskSlots += candidate.remainingStages;
  }

  if (selected.length === 0) {
    const bestEffort = ordered.find(
      (candidate) =>
        candidate.task.budgetCost <= context.remainingBudgetUnits &&
        context.remainingTaskSlots > 0
    );

    return bestEffort === undefined ? [] : [bestEffort.task];
  }

  return selected.map((candidate) => candidate.task).sort(compareTasks);
}

function compareMandatoryComparisonCandidates(
  left: WebTaskCandidate,
  right: WebTaskCandidate
): number {
  const leftRank =
    left.task.missingInformationId === "missing-peer-cohort-prior"
      ? 0
      : 1;
  const rightRank =
    right.task.missingInformationId === "missing-peer-cohort-prior"
      ? 0
      : 1;

  return leftRank - rightRank || compareWebTaskCandidates(left, right);
}

function isMandatoryComparisonGapId(gapId: string): boolean {
  return (
    gapId === "missing-peer-cohort-prior" ||
    gapId === "missing-peer-market-position"
  );
}

function compareWebTaskCandidates(
  left: WebTaskCandidate,
  right: WebTaskCandidate
): number {
  if (left.isContinuation !== right.isContinuation) {
    return left.isContinuation ? -1 : 1;
  }

  const priority = right.task.priority - left.task.priority;

  if (priority !== 0) {
    return priority;
  }

  if (left.firstAttemptIndex !== right.firstAttemptIndex) {
    return left.firstAttemptIndex - right.firstAttemptIndex;
  }

  return compareStrings(
    left.task.missingInformationId,
    right.task.missingInformationId
  );
}

function recoveryContextForGap(
  gap: MissingInformation,
  context: ResearchPlanContext
): {
  readonly stage: AutonomousWebStage;
  readonly recovery?: ResearchTask["recovery"];
} | undefined {
  const history = (context.attemptHistory ?? []).filter(
    (execution) =>
      execution.task.missingInformationId === gap.id &&
      execution.task.connectorId === braveWebSearchConnectorId
  );
  const previous = history.at(-1);

  if (previous === undefined) {
    return {
      stage: "initial"
    };
  }

  if (!resultSupportsQueryRecovery(previous.result)) {
    return undefined;
  }

  const priorRecoveries = history.filter(
    (execution) => execution.task.recovery !== undefined
  );
  const maximumRecoveries =
    context.maxRecoveriesPerMissingInformation ?? 2;

  if (priorRecoveries.length >= maximumRecoveries) {
    return undefined;
  }

  if (priorRecoveries.length === 0) {
    return {
      stage: "recovery-1",
      recovery: {
        recoveryStrategy: "query-rewrite",
        parentTaskId: previous.task.id,
        attempt: 2
      }
    };
  }

  if (priorRecoveries.length === 1) {
    return {
      stage: "recovery-2",
      recovery: {
        recoveryStrategy: "source-expansion",
        parentTaskId: previous.task.id,
        attempt: 3
      }
    };
  }

  return undefined;
}

function resultSupportsQueryRecovery(
  result: import("./contracts.js").ResearchConnectorResult
): boolean {
  if (result.status === "acquired") {
    return true;
  }

  const code = result.failure.code.toLowerCase();

  if (queryIndependentFailurePattern.test(code)) {
    return false;
  }

  return queryDependentFailurePattern.test(code);
}

const queryIndependentFailurePattern =
  /(?:api[-_]?key|auth|credential|forbidden|unauthorized|http[-_]?status|http-\d+|network|timeout|rate[-_]?limit|quota|request[-_]?aborted)/u;
const queryDependentFailurePattern =
  /(?:no[-_]?results|no[-_]?eligible|candidates?[-_]?(?:unusable|failed)|all[-_]?candidates[-_]?failed)/u;

function hasQueryIndependentProviderFailure(
  context: ResearchPlanContext
): boolean {
  return (context.attemptHistory ?? []).some(
    (execution) =>
      execution.task.connectorId === braveWebSearchConnectorId &&
      execution.result.status === "failed" &&
      queryIndependentFailurePattern.test(
        execution.result.failure.code.toLowerCase()
      )
  );
}

function buildStageQuery(
  stage: AutonomousWebStage,
  context: ResearchPlanContext,
  gap: MissingInformation,
  cohortSpecification: CohortResearchSpec | undefined
): string {
  const target = context.bundle.target;
  const legalName = quoted(target.legalName);
  const alias = preferredAlias(
    target.legalName,
    target.aliases ?? []
  );
  const route = queryProfile(gap, context);
  const gapKeywords = queryTermsForGap(gap);

  if (isPeerMarketPositionGap(gap)) {
    return buildPeerMarketPositionStageQuery(
      stage,
      route,
      targetIndustryTerms(context),
      context.ledger.measurementDate.slice(0, 4),
      cohortSpecification
    );
  }

  if (isCohortGap(gap)) {
    return buildCohortStageQuery(
      stage,
      route,
      inferTargetCohortFundingStage(context.ledger),
      cohortSpecification
    );
  }

  switch (stage) {
    case "initial":
      return boundedQuery([
        legalName,
        ...gapKeywords,
        ...route.initialTerms,
        "authoritative",
        "official"
      ]);
    case "recovery-1":
      return boundedQuery([
        quoted(alias ?? target.legalName),
        ...route.recoveryTerms,
        ...gapKeywords.slice(0, 4),
        "annual report",
        "regulatory filing",
        "accounts"
      ]);
    case "recovery-2":
      return boundedQuery([
        legalName,
        ...(alias === undefined ? [] : [quoted(alias)]),
        ...route.expansionTerms,
        ...gapKeywords.slice(0, 3),
        "regulator",
        "registry",
        "investor presentation",
        "press release",
        "triangulation"
      ]);
  }
}

function buildPeerMarketPositionStageQuery(
  stage: AutonomousWebStage,
  route: RouteProfile,
  industryTerms: readonly string[],
  measurementYear: string,
  cohortSpecification: CohortResearchSpec | undefined
): string {
  const cohortTerms = cohortSelectionTerms(cohortSpecification);

  switch (stage) {
    case "initial":
      return boundedQuery([
        ...route.initialTerms,
        ...industryTerms,
        ...cohortTerms,
        measurementYear,
        "public company comparables",
        "operating growth",
        "revenue growth",
        "trading multiples",
        "EV revenue",
        "EV EBITDA"
      ]);
    case "recovery-1":
      return boundedQuery([
        ...route.initialTerms,
        ...route.recoveryTerms,
        ...industryTerms,
        ...cohortTerms,
        measurementYear,
        "M&A",
        "precedent transactions",
        "transaction multiples",
        "private financing",
        "valuation"
      ]);
    case "recovery-2":
      return boundedQuery([
        ...route.initialTerms,
        ...route.expansionTerms,
        ...industryTerms,
        ...cohortTerms,
        measurementYear,
        "industry aggregate",
        "growth benchmark",
        "median valuation multiples",
        "public data"
      ]);
  }
}

function targetIndustryTerms(
  context: ResearchPlanContext
): string[] {
  const identityTokens = new Set(
    [
      context.ledger.target.legalName,
      ...(context.ledger.target.aliases ?? [])
    ]
      .flatMap(tokenizeQueryText)
  );
  const selected: string[] = [];

  for (const record of [...context.ledger.evidence].sort(
    (left, right) => compareStrings(left.id, right.id)
  )) {
    for (const fact of [...record.observedFacts].sort(
      (left, right) => compareStrings(left.id, right.id)
    )) {
      if (
        fact.subjectRole !== undefined &&
        fact.subjectRole !== "target"
      ) {
        continue;
      }

      for (const token of tokenizeQueryText(fact.statement)) {
        if (
          token.length < 4 ||
          identityTokens.has(token) ||
          peerIndustryStopWords.has(token) ||
          selected.includes(token)
        ) {
          continue;
        }

        selected.push(token);

        if (selected.length >= 4) {
          return selected;
        }
      }
    }
  }

  return selected;
}

function tokenizeQueryText(value: string): string[] {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}][\p{L}\p{N}-]*/gu) ?? [];
}

const peerIndustryStopWords = new Set([
  "annual",
  "billion",
  "business",
  "company",
  "completed",
  "customer",
  "customers",
  "evidence",
  "growth",
  "market",
  "metric",
  "metrics",
  "million",
  "operating",
  "percent",
  "private",
  "product",
  "provides",
  "reported",
  "revenue",
  "saas",
  "series",
  "software",
  "subscription",
  "target",
  "transaction",
  "valuation"
]);

function buildCohortStageQuery(
  stage: AutonomousWebStage,
  route: RouteProfile,
  fundingStage: ReturnType<typeof inferTargetCohortFundingStage>,
  cohortSpecification: CohortResearchSpec | undefined
): string {
  const stageTerms =
    fundingStage === "unknown"
      ? ["funding stage", "seed Series A Series B Series C"]
      : [fundingStage.replaceAll("-", " "), "funding round"];
  const peerClause = namedPeerClauseForStage(
    cohortSpecification,
    stage
  );
  const cohortTerms = cohortSelectionTerms(cohortSpecification);
  const peerTerms =
    peerClause === undefined
      ? []
      : [peerClause, "comparable company valuation evidence"];

  switch (stage) {
    case "initial":
      return boundedQuery([
        ...peerTerms,
        ...route.initialTerms,
        ...cohortTerms,
        ...stageTerms,
        "comparable private companies",
        "financing valuations"
      ]);
    case "recovery-1":
      return boundedQuery([
        ...peerTerms,
        ...route.recoveryTerms,
        ...cohortTerms,
        ...stageTerms,
        "similar startups",
        "pre-money post-money valuation",
        "priced round"
      ]);
    case "recovery-2":
      return boundedQuery([
        ...peerTerms,
        ...route.expansionTerms,
        ...cohortTerms,
        ...stageTerms,
        "private market valuation benchmarks",
        "industry stage cohort",
        "median valuation",
        "public data"
      ]);
  }
}

function namedPeerClauseForStage(
  cohortSpecification: CohortResearchSpec | undefined,
  stage: AutonomousWebStage
): string | undefined {
  return cohortPeerClause(
    namedPeerNamesForStage(cohortSpecification, stage)
  );
}

function namedPeerNamesForStage(
  cohortSpecification: CohortResearchSpec | undefined,
  stage: AutonomousWebStage
): string[] {
  const stageIndex =
    stage === "initial"
      ? 0
      : stage === "recovery-1"
        ? 1
        : 2;
  return cohortSpecification?.namedPeers
    .filter((_peer, index) => index % 3 === stageIndex)
    .map((peer) => peer.name) ?? [];
}

function cohortPeerClause(
  peerNames: readonly string[]
): string | undefined {
  if (peerNames.length === 0) {
    return undefined;
  }

  const quotedNames = peerNames.map(quoted);

  return quotedNames.length === 1
    ? quotedNames[0]
    : `(${quotedNames.join(" OR ")})`;
}

function cohortSelectionTerms(
  cohortSpecification: CohortResearchSpec | undefined
): string[] {
  if (cohortSpecification === undefined) {
    return [];
  }

  const dimensions = cohortSpecification.selectionDimensions;

  return [
    ...dimensions.businessModel.slice(0, 2),
    ...dimensions.geography.slice(0, 2),
    ...dimensions.scale.slice(0, 2),
    ...dimensions.maturity.slice(0, 2)
  ];
}

interface RouteProfile {
  readonly initialTerms: readonly string[];
  readonly recoveryTerms: readonly string[];
  readonly expansionTerms: readonly string[];
}

type QueryProfileName = ResearchRouteHint | "recent-transaction" | "neutral";

function queryProfile(
  gap: MissingInformation,
  context: ResearchPlanContext
): RouteProfile {
  if (isMarketRoleGap(gap)) {
    return routeProfile(
      inferResearchRouteHint(context.ledger) ?? "neutral"
    );
  }

  if (isGenericResearchGap(gap)) {
    return routeProfile(inferResearchRouteHint(context.ledger) ?? "neutral");
  }

  const text = gapText(gap);

  if (/\b(?:saas|software|arr|recurring revenue|subscription)\b/iu.test(text)) {
    return routeProfile("software-saas");
  }

  if (/\b(?:marketplace|gmv|gtv|take rate|platform)\b/iu.test(text)) {
    return routeProfile("marketplace");
  }

  if (/\b(?:biotech|clinical|trial|pipeline|rnpv|ptrs|program)\b/iu.test(text)) {
    return routeProfile("biotech-rnpv");
  }

  if (/\b(?:asset|nav|real estate|mineral|portfolio|liabilit)\b/iu.test(text)) {
    return routeProfile("asset-based");
  }

  if (/\b(?:financial|bank|fintech|book equity|net income|deposit)\b/iu.test(text)) {
    return routeProfile("financial-services");
  }

  if (/\b(?:transaction|secondary|share sale|tender|headline valuation)\b/iu.test(text)) {
    return routeProfile("recent-transaction");
  }

  return routeProfile("neutral");
}

function routeProfile(profile: QueryProfileName): RouteProfile {
  switch (profile) {
    case "software-saas":
      return {
        initialTerms: ["software", "SaaS", "subscription", "product"],
        recoveryTerms: ["developer tools", "paid plans", "customer use cases", "cloud"],
        expansionTerms: ["company blog", "product launch", "pricing page", "industry source"]
      };
    case "marketplace":
      return {
        initialTerms: ["marketplace", "GMV", "take rate", "platform"],
        recoveryTerms: ["buyers", "sellers", "transaction volume", "platform revenue"],
        expansionTerms: ["company blog", "unit economics", "market data", "industry source"]
      };
    case "biotech-rnpv":
      return {
        initialTerms: ["biotechnology", "CRISPR", "clinical trial", "pipeline"],
        recoveryTerms: ["diagnostics", "therapeutics", "study sponsor", "trial phase"],
        expansionTerms: ["FDA", "ClinicalTrials.gov", "peer reviewed", "licensing"]
      };
    case "asset-based":
      return {
        initialTerms: ["net asset value", "portfolio assets", "appraisal", "liabilities"],
        recoveryTerms: ["portfolio valuation", "encumbrances", "accounts"],
        expansionTerms: ["property registry", "independent appraisal", "asset peers"]
      };
    case "financial-services":
      return {
        initialTerms: ["bank", "banking services", "customer deposits", "operating metrics"],
        recoveryTerms: ["bank filing", "capital accounts", "annual report"],
        expansionTerms: ["regulator", "peer bank", "price to book", "capital ratio"]
      };
    case "recent-transaction":
      return {
        initialTerms: ["secondary share sale", "valuation", "official announcement"],
        recoveryTerms: ["tender offer", "fundraising", "transaction filing"],
        expansionTerms: ["investor announcement", "legal filing", "deal report"]
      };
    case "neutral":
      return {
        initialTerms: ["business model", "product", "services", "pricing", "customers"],
        recoveryTerms: [
          "product overview",
          "customer use cases",
          "company profile",
          "prospectus",
          "Form S-1"
        ],
        expansionTerms: ["company newsroom", "investor presentation", "regulator", "registry", "industry source"]
      };
  }
}

function isGenericResearchGap(gap: MissingInformation): boolean {
  return (
    gap.requiredFor.includes("routing") ||
    gap.requiredFor.includes("sufficiency") ||
    gap.requiredFor.includes("entity-resolution")
  );
}

function isCohortGap(gap: MissingInformation): boolean {
  return gap.id === "missing-peer-cohort-prior";
}

function isPeerMarketPositionGap(gap: MissingInformation): boolean {
  return gap.id === "missing-peer-market-position";
}

function isMarketRoleGap(gap: MissingInformation): boolean {
  return isCohortGap(gap) || isPeerMarketPositionGap(gap);
}

function queryTermsForGap(gap: MissingInformation): string[] {
  const stableText = `${gap.id}\n${gap.topic}`;

  if (isCohortGap(gap)) {
    return [
      "comparable private companies",
      "funding stage",
      "valuation cohort",
      "median valuation"
    ];
  }

  if (gap.requiredFor.includes("entity-resolution")) {
    return ["legal name", "company registry", "company number"];
  }

  if (/\broute[- ]defining\b|\bbusiness[- ]model\b/iu.test(stableText)) {
    return ["business model", "product", "services", "pricing", "customers"];
  }

  if (/\bfinancial\b|\boperating\b/iu.test(stableText)) {
    return ["operating metrics", "revenue", "customers", "business model"];
  }

  if (/\bmeasurement[- ]date\b|\beligible\b|\bcutoff\b/iu.test(stableText)) {
    return ["official company source", "annual report", "filing date"];
  }

  if (/\bsource quality\b|\bauthority\b|\bauthoritative\b/iu.test(stableText)) {
    return ["official source", "annual report", "regulatory filing"];
  }

  if (/\bcap(?:italization)? table\b|\bequity bridge\b/iu.test(stableText)) {
    return ["capitalization", "cash", "debt", "share count"];
  }

  if (
    gap.requiredFor.includes("routing") ||
    gap.requiredFor.includes("sufficiency")
  ) {
    return ["business model", "product", "services", "official source"];
  }

  return keywordsForGap(gap);
}

function keywordsForGap(gap: MissingInformation): string[] {
  const tokens = `${gap.id} ${gap.topic}`
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}][\p{L}\p{N}./-]*/gu) ?? [];
  const selected: string[] = [];

  for (const token of tokens) {
    if (
      token.length < 3 ||
      gapStopWords.has(token) ||
      selected.includes(token)
    ) {
      continue;
    }

    selected.push(token);

    if (selected.length >= 6) {
      break;
    }
  }

  return selected;
}

/*
 * Generic sufficiency prose is deliberately excluded from query construction:
 * it describes why evidence is missing, not the target facts worth retrieving.
 */
const gapStopWords = new Set([
  "and",
  "are",
  "can",
  "cannot",
  "company",
  "could",
  "evidence",
  "for",
  "from",
  "information",
  "input",
  "inputs",
  "missing",
  "must",
  "not",
  "required",
  "the",
  "this",
  "value",
  "valuation",
  "with"
]);

function preferredAlias(
  legalName: string,
  aliases: readonly string[]
): string | undefined {
  const normalizedLegalName = normalizeIdentity(legalName);

  return aliases
    .map((alias) => alias.trim())
    .filter((alias) => alias.length > 0)
    .sort(compareStrings)
    .find((alias) => normalizeIdentity(alias) !== normalizedLegalName);
}

function normalizeIdentity(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "");
}

function quoted(value: string): string {
  const normalized = value
    .replaceAll('"', " ")
    .replace(/\s+/gu, " ")
    .trim();

  return `"${normalized}"`;
}

function boundedQuery(parts: readonly string[]): string {
  const seenParts = new Set<string>();
  const words = parts
    .flatMap((part) => {
      const trimmed = part.trim();
      const normalized = normalizeQueryForUniqueness(trimmed);

      if (normalized.length === 0 || seenParts.has(normalized)) {
        return [];
      }

      seenParts.add(normalized);

      return trimmed.split(/\s+/gu);
    })
    .filter((word) => word.length > 0);
  const selected: string[] = [];
  let characterCount = 0;

  for (const word of words) {
    if (selected.length >= 50) {
      break;
    }

    const nextCount = characterCount + (selected.length === 0 ? 0 : 1) + word.length;

    if (nextCount > 400) {
      break;
    }

    selected.push(word);
    characterCount = nextCount;
  }

  return selected.join(" ");
}

function queryWordCount(value: string): number {
  return value.trim().split(/\s+/gu).filter(Boolean).length;
}

function normalizeQueryForUniqueness(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function existingEvidenceUrls(context: ResearchPlanContext): string[] {
  return uniqueSorted([
    ...context.ledger.evidence.map((record) => record.sourceUrl),
    ...context.ledger.excludedRecords.map((record) => record.sourceUrl),
    ...(context.attemptHistory ?? []).flatMap((execution) =>
      [
        ...(execution.result.attemptedSourceUrls ?? []),
        ...(execution.result.status === "failed" &&
        execution.result.failure.sourceUrl !== undefined
          ? [execution.result.failure.sourceUrl]
          : [])
      ]
    )
  ]).slice(0, 200);
}

function webQueryText(task: ResearchTask): string | undefined {
  const value = task.query["query"];

  return typeof value === "string" ? value : undefined;
}

function priorityForGap(gap: MissingInformation): number {
  if (gap.requiredFor.includes("entity-resolution")) {
    return 100;
  }

  if (isPeerMarketPositionGap(gap)) {
    return 69;
  }

  if (isCohortGap(gap)) {
    return 92;
  }

  if (
    gap.requiredFor.includes("routing") ||
    gap.requiredFor.includes("sufficiency")
  ) {
    return 95;
  }

  if (
    gap.requiredFor.includes("enterprise-value") ||
    gap.requiredFor.includes("total-equity-value")
  ) {
    return 90;
  }

  if (gap.requiredFor.includes("headline-valuation")) {
    return 85;
  }

  if (gap.requiredFor.includes("security-level-fair-value")) {
    return 80;
  }

  return 70;
}

function compareGaps(
  left: MissingInformation,
  right: MissingInformation
): number {
  const priority = priorityForGap(right) - priorityForGap(left);

  return priority !== 0 ? priority : compareStrings(left.id, right.id);
}

function compareTasks(left: ResearchTask, right: ResearchTask): number {
  const priority = right.priority - left.priority;

  return priority !== 0 ? priority : compareStrings(left.id, right.id);
}

function taskId(
  stage: AutonomousWebStage,
  missingInformationId: string,
  query: string
): string {
  const slug = missingInformationId
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);
  const digest = createHash("sha256")
    .update(`${stage}\n${missingInformationId}\n${query}`)
    .digest("hex")
    .slice(0, 12);

  return `web-${stage}-${slug.length === 0 ? "gap" : slug}-${digest}`;
}

function gapText(gap: MissingInformation): string {
  return [
    gap.id,
    gap.topic,
    gap.description,
    gap.consequence,
    ...gap.requiredFor
  ].join("\n");
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareStrings);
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
