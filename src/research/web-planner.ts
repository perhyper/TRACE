import { createHash } from "node:crypto";

import { z } from "zod";

import type {
  MissingInformation
} from "../domain/schemas.js";
import type {
  ResearchPlanContext,
  ResearchPlanner,
  ResearchTask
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

export function createAutonomousWebPlanner(
  input: AutonomousWebConfig
): ResearchPlanner {
  const config = autonomousWebConfigSchema.parse(input);

  return {
    plan: (context) => planAutonomousWebTasks(config, context)
  };
}

export function planAutonomousWebTasks(
  input: AutonomousWebConfig,
  context: ResearchPlanContext
): ResearchTask[] {
  const config = autonomousWebConfigSchema.parse(input);

  if (hasQueryIndependentProviderFailure(context)) {
    return [];
  }

  const budgetCost = 1 + config.maxResultsPerQuery;
  const maximumTasks = Math.max(0, Math.min(
    context.remainingTaskSlots,
    Math.floor(context.remainingBudgetUnits / budgetCost)
  ));

  if (maximumTasks === 0) {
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
  const tasks: ResearchTask[] = [];
  const missingInformation = [...context.missingInformation].sort(compareGaps);

  for (const gap of missingInformation) {
    if (tasks.length >= maximumTasks) {
      break;
    }

    const recoveryContext = recoveryContextForGap(gap, context);

    if (recoveryContext === undefined) {
      continue;
    }

    const stage = recoveryContext.stage;
    const queryText = buildStageQuery(stage, context, gap);
    const normalizedQuery = normalizeQueryForUniqueness(queryText);

    if (queryTexts.has(normalizedQuery)) {
      continue;
    }

    queryTexts.add(normalizedQuery);
    const parsedQuery = braveWebSearchQuerySchema.parse({
      kind: "autonomous-web-search",
      provider: config.provider,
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

    tasks.push(task);
  }

  return tasks.sort(compareTasks);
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
  gap: MissingInformation
): string {
  const target = context.bundle.target;
  const legalName = quoted(target.legalName);
  const alias = preferredAlias(
    target.legalName,
    target.aliases ?? []
  );
  const route = routeProfile(gap);
  const gapKeywords = keywordsForGap(gap);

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

interface RouteProfile {
  readonly initialTerms: readonly string[];
  readonly recoveryTerms: readonly string[];
  readonly expansionTerms: readonly string[];
}

function routeProfile(gap: MissingInformation): RouteProfile {
  const text = gapText(gap);

  if (/\b(?:saas|software|arr|recurring revenue|subscription)\b/iu.test(text)) {
    return {
      initialTerms: ["ARR", "revenue growth", "audited filing"],
      recoveryTerms: ["subscription revenue", "cloud metrics", "filing"],
      expansionTerms: ["peer comparables", "market multiple", "customer metrics"]
    };
  }

  if (/\b(?:marketplace|gmv|gtv|take rate|platform)\b/iu.test(text)) {
    return {
      initialTerms: ["GMV", "take rate", "net revenue", "filing"],
      recoveryTerms: ["transaction volume", "platform revenue", "accounts"],
      expansionTerms: ["peer comparables", "unit economics", "market data"]
    };
  }

  if (/\b(?:biotech|clinical|trial|pipeline|rnpv|ptrs|program)\b/iu.test(text)) {
    return {
      initialTerms: ["clinical trial", "pipeline", "NCT", "regulatory record"],
      recoveryTerms: ["study sponsor", "trial phase", "program rights"],
      expansionTerms: ["FDA", "ClinicalTrials.gov", "peer reviewed", "licensing"]
    };
  }

  if (/\b(?:asset|nav|real estate|mineral|portfolio|liabilit)\b/iu.test(text)) {
    return {
      initialTerms: ["net asset value", "appraisal", "liabilities", "filing"],
      recoveryTerms: ["portfolio valuation", "encumbrances", "accounts"],
      expansionTerms: ["property registry", "independent appraisal", "asset peers"]
    };
  }

  if (/\b(?:financial|bank|fintech|book equity|net income|deposit)\b/iu.test(text)) {
    return {
      initialTerms: ["audited financial statements", "book equity", "net income"],
      recoveryTerms: ["bank filing", "capital accounts", "annual report"],
      expansionTerms: ["regulator", "peer bank", "price to book", "capital ratio"]
    };
  }

  if (/\b(?:transaction|secondary|share sale|tender|headline valuation)\b/iu.test(text)) {
    return {
      initialTerms: ["secondary share sale", "valuation", "official announcement"],
      recoveryTerms: ["tender offer", "fundraising", "transaction filing"],
      expansionTerms: ["investor announcement", "legal filing", "deal report"]
    };
  }

  return {
    initialTerms: ["audited financial statements", "revenue", "filing"],
    recoveryTerms: ["annual report", "company accounts", "operating metrics"],
    expansionTerms: ["regulator", "company registry", "peer comparables"]
  };
}

function keywordsForGap(gap: MissingInformation): string[] {
  const tokens = `${gap.topic} ${gap.description}`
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
  const words = parts
    .flatMap((part) => part.trim().split(/\s+/gu))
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
