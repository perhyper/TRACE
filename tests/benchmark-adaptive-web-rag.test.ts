import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";
import { beforeAll, describe, expect, it } from "vitest";

import {
  loadBenchmarkManifestFromJsonFile
} from "../src/benchmark/manifest.js";
import type {
  AnalysisRoute
} from "../src/domain/schemas.js";
import {
  braveWebSearchEndpoint
} from "../src/providers/brave-search.js";
import type {
  BraveWebSearchOptions,
  BraveWebSearchResponse
} from "../src/providers/brave-search.js";
import {
  evidenceBundleSchema,
  normalizeEvidenceBundle,
  parseEvidenceBundleJson
} from "../src/providers/evidence-bundle.js";
import type {
  EvidenceBundle
} from "../src/providers/evidence-bundle.js";
import type {
  ReportRuntimeResult
} from "../src/runtime/contracts.js";
import type {
  ResearchLoopResult,
  ResearchTaskExecution
} from "../src/research/contracts.js";
import {
  BraveWebSearchConnector
} from "../src/research/connectors/web-search.js";
import {
  runAdaptiveTraceResearch
} from "../src/research/trace-runtime.js";
import type {
  AdaptiveTraceResearchResult
} from "../src/research/trace-runtime.js";
import {
  createAutonomousWebPlanner
} from "../src/research/web-planner.js";
import {
  runTraceAnalyzer
} from "../src/runtime/analyzer.js";

const fixturePath = join(
  process.cwd(),
  "fixtures",
  "research",
  "benchmark",
  "adaptive-web-rag-v1.json"
);
const manifestPath = join(
  process.cwd(),
  "eval",
  "benchmark-manifest.json"
);
const evidenceDirectory = join(
  process.cwd(),
  "fixtures",
  "evidence",
  "benchmark",
  "development"
);
const discoverySnippetSentinel =
  "DISCOVERY_SNIPPET_SENTINEL_IS_NOT_EVIDENCE";
const injectedApiKey = "adaptive-rag-benchmark-secret";

const benchmarkCaseIdSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*-\d{4}$/u);
const benchmarkPolicySchema = z
  .object({
    maxRounds: z.number().int().positive(),
    maxTasks: z.number().int().positive(),
    maxTasksPerRound: z.number().int().positive(),
    maxBudgetUnits: z.number().int().positive(),
    maxDocuments: z.number().int().positive(),
    maxEvidenceRecords: z.number().int().positive(),
    maxDurationMs: z.number().int().positive()
  })
  .strict();
const benchmarkFixtureSchema = z
  .object({
    schemaVersion: z.literal("trace.adaptive-web-rag-benchmark.v1"),
    status: z.literal("exploratory-development-only"),
    authority: z
      .object({
        claim: z.literal("mechanism-property-benchmark"),
        authoritative: z.literal(false),
        lockedTestEligible: z.literal(false),
        claimPrecisionEligible: z.literal(false),
        notes: z.string().min(1)
      })
      .strict(),
    partition: z.literal("development"),
    corpus: z
      .object({
        construction: z.string().min(1),
        selectionRule: z.literal(
          "first-cutoff-visible-record-with-exact-published-date"
        ),
        textProjection: z.literal(
          "short-excerpt-then-observed-fact-statements"
        ),
        rankingAlgorithm: z.literal(
          "case-folded-alphanumeric-token-set-overlap"
        ),
        rankingInputs: z.array(z.string().min(1)).min(1),
        prohibitedRankingInputs: z.array(z.string().min(1)).min(1),
        minimumIdentityTokenOverlap: z.number().int().positive(),
        minimumTopicalTokenOverlap: z.number().int().positive(),
        maxResultsPerQuery: z.number().int().positive().max(20),
        discoverySnippetsAreEvidence: z.literal(false)
      })
      .strict(),
    runtime: z
      .object({
        now: z.iso.datetime(),
        searchLanguage: z.string().min(2),
        policy: benchmarkPolicySchema,
        arms: z
          .array(
            z.discriminatedUnion("id", [
              z
                .object({
                  id: z.literal("seed-only"),
                  kind: z.literal("analyze-only")
                })
                .strict(),
              z
                .object({
                  id: z.literal("one-shot"),
                  kind: z.literal("production-web-planner"),
                  maxRecoveriesPerMissingInformation: z.literal(0),
                  limits: z
                    .object({
                      maxRounds: z.literal(1),
                      maxTasks: z.literal(1),
                      maxTasksPerRound: z.literal(1),
                      maxBudgetUnits: z.literal(4),
                      maxDocuments: z.literal(1)
                    })
                    .strict()
                })
                .strict(),
              z
                .object({
                  id: z.literal("static-no-recovery"),
                  kind: z.literal("production-web-planner"),
                  maxRecoveriesPerMissingInformation: z.literal(0),
                  limits: z
                    .object({
                      maxRounds: z.literal(1),
                      maxTasks: z.literal(3),
                      maxTasksPerRound: z.literal(3),
                      maxBudgetUnits: z.literal(12),
                      maxDocuments: z.literal(3)
                    })
                    .strict()
                })
                .strict(),
              z
                .object({
                  id: z.literal("adaptive"),
                  kind: z.literal("production-web-planner"),
                  maxRecoveriesPerMissingInformation: z.literal(2)
                })
                .strict()
            ])
          )
          .length(4)
      })
      .strict(),
    cases: z
      .array(
        z
          .object({
            caseId: benchmarkCaseIdSchema,
            heldOutSourceRecordId: z.string().min(1)
          })
          .strict()
      )
      .min(1)
  })
  .strict();

type BenchmarkFixture = z.infer<typeof benchmarkFixtureSchema>;
type BenchmarkRetrievalArm = Extract<
  BenchmarkFixture["runtime"]["arms"][number],
  { kind: "production-web-planner" }
>;
type SourceRecord = EvidenceBundle["sourceRecords"][number];

interface CorpusDocument {
  readonly sourceUrl: string;
  readonly sourceTitle: string;
  readonly publishedDate: string;
  readonly normalizedText: string;
  readonly identityTokens: ReadonlySet<string>;
  readonly documentTokens: ReadonlySet<string>;
  readonly documentHash: string;
  readonly byteLength: number;
}

interface PreparedCase {
  readonly caseId: string;
  readonly expectedRoute: AnalysisRoute;
  readonly fullBundle: EvidenceBundle;
  readonly seedBundle: EvidenceBundle;
  readonly heldOutRecord: SourceRecord;
}

interface SeedCaseResult {
  readonly caseId: string;
  readonly expectedRoute: AnalysisRoute;
  readonly armId: "seed-only";
  readonly analysis: ReportRuntimeResult;
}

interface RetrievalCaseResult {
  readonly caseId: string;
  readonly expectedRoute: AnalysisRoute;
  readonly armId: "one-shot" | "static-no-recovery" | "adaptive";
  readonly seedBundle: EvidenceBundle;
  readonly adaptiveResult: AdaptiveTraceResearchResult;
  readonly searchCalls: number;
  readonly documentCalls: number;
}

type ArmCaseResult = SeedCaseResult | RetrievalCaseResult;

interface ArmSummary {
  readonly armId: ArmCaseResult["armId"];
  readonly caseCount: number;
  readonly routeCorrect: number;
  readonly routeAbstained: number;
  readonly routeIncorrect: number;
  readonly tasksExecuted: number;
  readonly documentsAcquired: number;
  readonly budgetUnitsConsumed: number;
  readonly searchCalls: number;
  readonly documentCalls: number;
  readonly acquiredViaRecovery: number;
}

interface BenchmarkEvaluation {
  readonly fixture: BenchmarkFixture;
  readonly preparedCases: readonly PreparedCase[];
  readonly corpus: readonly CorpusDocument[];
  readonly seedResults: readonly SeedCaseResult[];
  readonly oneShotResults: readonly RetrievalCaseResult[];
  readonly staticResults: readonly RetrievalCaseResult[];
  readonly adaptiveResults: readonly RetrievalCaseResult[];
  readonly summaries: Readonly<Record<ArmCaseResult["armId"], ArmSummary>>;
  readonly serializedResult: SerializedBenchmarkResult;
}

interface SerializedCaseArmResult {
  readonly armId: ArmCaseResult["armId"];
  readonly routeStatus: "selected" | "abstained";
  readonly selectedRoute?: AnalysisRoute;
  readonly routeCorrect: boolean;
  readonly tasksExecuted: number;
  readonly documentsAcquired: number;
  readonly budgetUnitsConsumed: number;
  readonly searchCalls: number;
  readonly documentCalls: number;
  readonly acquiredViaRecovery: number;
  readonly stopReason?: ResearchLoopResult["stopReason"];
  readonly queryStages: readonly string[];
  readonly queries: readonly string[];
  readonly attemptedSourceUrls: readonly string[];
}

interface SerializedCaseResult {
  readonly caseId: string;
  readonly heldOutSourceRecordId: string;
  readonly expectedRoute: AnalysisRoute;
  readonly arms: Readonly<
    Record<ArmCaseResult["armId"], SerializedCaseArmResult>
  >;
}

export interface SerializedBenchmarkResult {
  readonly schemaVersion: "trace.adaptive-web-rag-benchmark-result.v1";
  readonly status: "exploratory-development-only";
  readonly claimPrecision: "not-scored-under-frozen-v1-scorer";
  readonly corpusHash: string;
  readonly summaries: Readonly<Record<ArmCaseResult["armId"], ArmSummary>>;
  readonly cases: readonly SerializedCaseResult[];
}

const lexicalStopWords = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "authoritative",
  "bank",
  "be",
  "biosciences",
  "business",
  "by",
  "company",
  "contains",
  "corporation",
  "corp",
  "coverage",
  "date",
  "does",
  "evidence",
  "fact",
  "financial",
  "for",
  "from",
  "group",
  "has",
  "high",
  "holding",
  "holdings",
  "in",
  "inc",
  "incorporated",
  "is",
  "limited",
  "ltd",
  "model",
  "of",
  "official",
  "one",
  "only",
  "or",
  "quality",
  "record",
  "relevant",
  "remains",
  "route",
  "source",
  "supports",
  "the",
  "to",
  "with"
]);

let evaluation: BenchmarkEvaluation;

beforeAll(async () => {
  evaluation = await runExploratoryBenchmark();

  if (process.env["TRACE_RAG_BENCHMARK_REPORT"] === "1") {
    console.info(
      `ADAPTIVE_WEB_RAG_BENCHMARK_RESULT=${JSON.stringify(
        evaluation.serializedResult
      )}`
    );
  }
});

describe("adaptive autonomous-web RAG development ablation", () => {
  it("reports paired route outcomes without encoding an expected performance lift", () => {
    expect(evaluation.fixture.authority).toMatchObject({
      authoritative: false,
      lockedTestEligible: false,
      claimPrecisionEligible: false
    });
    expect(evaluation.fixture.runtime.arms.map((arm) => arm.id)).toEqual([
      "seed-only",
      "one-shot",
      "static-no-recovery",
      "adaptive"
    ]);
    expect(evaluation.serializedResult.claimPrecision).toBe(
      "not-scored-under-frozen-v1-scorer"
    );

    for (const summary of Object.values(evaluation.summaries)) {
      expect(
        summary.routeCorrect +
          summary.routeAbstained +
          summary.routeIncorrect
      ).toBe(summary.caseCount);
    }

    expect(evaluation.summaries["seed-only"]).toMatchObject({
      tasksExecuted: 0,
      documentsAcquired: 0,
      budgetUnitsConsumed: 0,
      searchCalls: 0,
      documentCalls: 0
    });
  });

  it("enforces one-shot and equal three-query retrieval budgets", () => {
    for (const caseResult of evaluation.oneShotResults) {
      expect(caseResult.adaptiveResult.research).toMatchObject({
        tasksExecuted: 1,
        budgetUnitsConsumed: 4
      });
      expect(caseResult.searchCalls).toBe(1);
    }

    for (const preparedCase of evaluation.preparedCases) {
      const staticResult = requiredCaseResult(
        evaluation.staticResults,
        preparedCase.caseId
      );
      const adaptiveResult = requiredCaseResult(
        evaluation.adaptiveResults,
        preparedCase.caseId
      );

      expect(staticResult.adaptiveResult.research).toMatchObject({
        tasksExecuted: 3,
        budgetUnitsConsumed: 12
      });
      expect(
        allExecutions(staticResult.adaptiveResult.research).every(
          (execution) => execution.task.recovery === undefined
        )
      ).toBe(true);
      expect(
        staticResult.adaptiveResult.research.rounds.filter(
          (round) => round.executions.length > 0
        )
      ).toHaveLength(1);
      expect(adaptiveResult.adaptiveResult.research).toMatchObject({
        tasksExecuted: 3,
        budgetUnitsConsumed: 12
      });
      expect(staticResult.searchCalls).toBe(adaptiveResult.searchCalls);
    }
  });

  it("uses the production provenance path and bounded material recoveries", () => {
    const allRetrievalResults = [
      ...evaluation.oneShotResults,
      ...evaluation.staticResults,
      ...evaluation.adaptiveResults
    ];

    for (const caseResult of allRetrievalResults) {
      const research = caseResult.adaptiveResult.research;
      const executions = allExecutions(research);
      const normalizedQueries = executions.map((execution) =>
        normalizeQuery(requiredQueryText(execution))
      );
      const attemptedUrls = executions.flatMap(
        (execution) => execution.result.attemptedSourceUrls ?? []
      );
      const seedRecordIds = new Set(
        caseResult.seedBundle.sourceRecords.map((record) => record.id)
      );
      const acquiredRecords = research.bundle.sourceRecords.filter(
        (record) => !seedRecordIds.has(record.id)
      );

      expect(new Set(normalizedQueries).size).toBe(normalizedQueries.length);
      if (caseResult.armId !== "static-no-recovery") {
        expect(new Set(attemptedUrls).size).toBe(attemptedUrls.length);
      }
      expect(JSON.stringify(research.bundle)).not.toContain(
        discoverySnippetSentinel
      );
      expect(JSON.stringify(research.bundle)).not.toContain(injectedApiKey);
      expect(acquiredRecords.every((record) => record.documentHash !== undefined)).toBe(
        true
      );
      expect(caseResult.searchCalls).toBe(research.tasksExecuted);
      expect(caseResult.documentCalls).toBeGreaterThanOrEqual(
        research.documentsAcquired
      );

      assertRecoveryLineage(executions);
    }

    for (const caseResult of evaluation.staticResults) {
      expect(
        allExecutions(caseResult.adaptiveResult.research).every(
          (execution) => execution.task.recovery === undefined
        )
      ).toBe(true);
    }

    const adaptiveRecoveries = evaluation.adaptiveResults.flatMap(
      (caseResult) =>
        allExecutions(caseResult.adaptiveResult.research).filter(
          (execution) => execution.task.recovery !== undefined
        )
    );

    expect(adaptiveRecoveries.length).toBeGreaterThan(0);
  });

  it("keeps ranking independent of case ids, gold routes, and annotations", () => {
    expect(evaluation.fixture.corpus.prohibitedRankingInputs).toEqual([
      "benchmark case id",
      "expected route",
      "annotation",
      "expected evidence id",
      "runner output"
    ]);
    expect(evaluation.corpus).toHaveLength(evaluation.preparedCases.length);

    const ranked = rankCorpus(
      '"Monzo" bank filing capital accounts annual report',
      evaluation.corpus,
      buildCorpusIdentityVocabulary(evaluation.corpus),
      evaluation.fixture.corpus.minimumIdentityTokenOverlap,
      evaluation.fixture.corpus.minimumTopicalTokenOverlap,
      evaluation.fixture.corpus.maxResultsPerQuery
    );

    expect(ranked.length).toBeGreaterThan(0);
    expect(
      ranked.every(
        (document) =>
          intersectionSize(
            new Set(tokenize('"Monzo" bank filing capital accounts annual report')),
            document.identityTokens
          ) >= evaluation.fixture.corpus.minimumIdentityTokenOverlap
      )
    ).toBe(true);
  });

  it("reproduces the complete serialized result byte-for-byte", async () => {
    const repeated = await runExploratoryBenchmark();

    expect(stableJson(repeated.serializedResult)).toBe(
      stableJson(evaluation.serializedResult)
    );
  });
});

async function runExploratoryBenchmark(): Promise<BenchmarkEvaluation> {
  const fixture = benchmarkFixtureSchema.parse(
    JSON.parse(await readFile(fixturePath, "utf8")) as unknown
  );
  const manifest = await loadBenchmarkManifestFromJsonFile(manifestPath);
  const developmentCases = manifest.scoredCases
    .filter((caseEntry) => caseEntry.partition === fixture.partition)
    .sort((left, right) => compareStrings(left.caseId, right.caseId));
  const manifestCaseById = new Map(
    developmentCases.map((caseEntry) => [caseEntry.caseId, caseEntry] as const)
  );
  const configuredCaseIds = fixture.cases
    .map((caseEntry) => caseEntry.caseId)
    .sort(compareStrings);
  const manifestCaseIds = developmentCases
    .map((caseEntry) => caseEntry.caseId)
    .sort(compareStrings);

  if (stableJson(configuredCaseIds) !== stableJson(manifestCaseIds)) {
    throw new Error(
      "The exploratory RAG benchmark must cover every development case exactly once."
    );
  }

  const preparedCases = await Promise.all(
    fixture.cases.map(async (caseEntry): Promise<PreparedCase> => {
      const manifestCase = manifestCaseById.get(caseEntry.caseId);

      if (manifestCase === undefined) {
        throw new Error(`Unknown development case ${caseEntry.caseId}`);
      }

      const bundlePath = join(
        evidenceDirectory,
        `${caseEntry.caseId}-evidence-bundle.json`
      );
      const fullBundle = parseEvidenceBundleJson(
        await readFile(bundlePath, "utf8")
      );
      const heldOutRecord = fullBundle.sourceRecords.find(
        (record) =>
          record.publishedDate !== undefined &&
          record.publishedDate <= fullBundle.measurementDate
      );

      if (heldOutRecord === undefined) {
        throw new Error(
          `Case ${caseEntry.caseId} has no exact-dated cutoff-visible holdout record.`
        );
      }

      if (heldOutRecord.id !== caseEntry.heldOutSourceRecordId) {
        throw new Error(
          `Case ${caseEntry.caseId} holdout changed from ${caseEntry.heldOutSourceRecordId} to ${heldOutRecord.id}.`
        );
      }

      const seedBundle = evidenceBundleSchema.parse({
        ...fullBundle,
        sourceRecords: fullBundle.sourceRecords.filter(
          (record) => record.id !== heldOutRecord.id
        )
      });

      return {
        caseId: caseEntry.caseId,
        expectedRoute: manifestCase.sectorRoute,
        fullBundle,
        seedBundle,
        heldOutRecord
      };
    })
  );
  const sortedPreparedCases = [...preparedCases].sort((left, right) =>
    compareStrings(left.caseId, right.caseId)
  );
  const corpus = sortedPreparedCases.map(buildCorpusDocument);
  const identityVocabulary = buildCorpusIdentityVocabulary(corpus);
  const seedResults = sortedPreparedCases.map(
    (preparedCase): SeedCaseResult => ({
      caseId: preparedCase.caseId,
      expectedRoute: preparedCase.expectedRoute,
      armId: "seed-only",
      analysis: runTraceAnalyzer(
        normalizeEvidenceBundle(preparedCase.seedBundle)
      )
    })
  );
  const oneShotArm = requiredRetrievalArm(fixture, "one-shot");
  const staticArm = requiredRetrievalArm(fixture, "static-no-recovery");
  const adaptiveArm = requiredRetrievalArm(fixture, "adaptive");
  const oneShotResults = await Promise.all(
    sortedPreparedCases.map((preparedCase) =>
      runRetrievalArm(
        fixture,
        oneShotArm,
        preparedCase,
        corpus,
        identityVocabulary
      )
    )
  );
  const staticResults = await Promise.all(
    sortedPreparedCases.map((preparedCase) =>
      runRetrievalArm(
        fixture,
        staticArm,
        preparedCase,
        corpus,
        identityVocabulary
      )
    )
  );
  const adaptiveResults = await Promise.all(
    sortedPreparedCases.map((preparedCase) =>
      runRetrievalArm(
        fixture,
        adaptiveArm,
        preparedCase,
        corpus,
        identityVocabulary
      )
    )
  );
  const summaries = {
    "seed-only": summarizeArm("seed-only", seedResults),
    "one-shot": summarizeArm("one-shot", oneShotResults),
    "static-no-recovery": summarizeArm(
      "static-no-recovery",
      staticResults
    ),
    adaptive: summarizeArm("adaptive", adaptiveResults)
  };
  const serializedResult = serializeBenchmarkResult({
    preparedCases: sortedPreparedCases,
    corpus,
    seedResults,
    oneShotResults,
    staticResults,
    adaptiveResults,
    summaries
  });

  return {
    fixture,
    preparedCases: sortedPreparedCases,
    corpus,
    seedResults,
    oneShotResults,
    staticResults,
    adaptiveResults,
    summaries,
    serializedResult
  };
}

async function runRetrievalArm(
  fixture: BenchmarkFixture,
  arm: BenchmarkRetrievalArm,
  preparedCase: PreparedCase,
  corpus: readonly CorpusDocument[],
  identityVocabulary: ReadonlySet<string>
): Promise<RetrievalCaseResult> {
  let searchCalls = 0;
  let documentCalls = 0;
  const corpusByUrl = new Map(
    corpus.map((document) => [document.sourceUrl, document] as const)
  );
  const search = (
    options: BraveWebSearchOptions
  ): Promise<BraveWebSearchResponse> => {
    searchCalls += 1;
    const requestedCount =
      options.count ?? fixture.corpus.maxResultsPerQuery;
    const rankedDocuments = rankCorpus(
      options.query,
      corpus,
      identityVocabulary,
      fixture.corpus.minimumIdentityTokenOverlap,
      fixture.corpus.minimumTopicalTokenOverlap,
      requestedCount
    );

    return Promise.resolve({
      provider: "brave-web-search",
      kind: "discovery-metadata",
      endpoint: braveWebSearchEndpoint,
      query: options.query,
      safesearch: options.safesearch ?? "strict",
      ...(options.searchLanguage === undefined
        ? {}
        : { searchLanguage: options.searchLanguage }),
      requestedCount,
      retrievedAt: fixture.runtime.now,
      retrievalPolicy: "revalidate-with-pinned-document-provider",
      results: rankedDocuments.map((document, index) => ({
        rank: index + 1,
        title: document.sourceTitle,
        url: document.sourceUrl,
        discoverySnippet: discoverySnippetSentinel
      }))
    });
  };
  const connector = new BraveWebSearchConnector({
    resolveApiKey: () => injectedApiKey,
    search,
    document: {
      acquire: (inputUrl) => {
        documentCalls += 1;
        const sourceUrl = String(inputUrl);
        const document = corpusByUrl.get(sourceUrl);

        if (document === undefined) {
          return Promise.reject(
            new Error(`The fixed corpus does not contain ${sourceUrl}.`)
          );
        }

        return Promise.resolve({
          sourceUrl,
          finalUrl: sourceUrl,
          retrievedAt: fixture.runtime.now,
          kind: "text",
          contentType: "text/plain",
          documentHash: {
            algorithm: "sha256",
            value: document.documentHash,
            contentType: "text/plain",
            byteLength: document.byteLength
          },
          titleCandidates: [
            {
              value: document.sourceTitle,
              source: "fixed-development-corpus"
            }
          ],
          publishedDateCandidates: [
            {
              value: document.publishedDate,
              source: "fixed-development-corpus"
            }
          ],
          normalizedText: document.normalizedText,
          pageCount: 1,
          tableTextCandidates: []
        });
      }
    }
  });
  const planner = createAutonomousWebPlanner({
    provider: "brave",
    apiKeyEnv: "ADAPTIVE_RAG_BENCHMARK_KEY",
    maxResultsPerQuery: fixture.corpus.maxResultsPerQuery,
    searchLanguage: fixture.runtime.searchLanguage
  });
  const adaptiveResult = await runAdaptiveTraceResearch({
    bundle: preparedCase.seedBundle,
    planner,
    connectors: new Map([[connector.id, connector]]),
    policy: {
      ...fixture.runtime.policy,
      ...("limits" in arm ? arm.limits : {}),
      maxRecoveriesPerMissingInformation:
        arm.maxRecoveriesPerMissingInformation
    },
    now: () => fixture.runtime.now
  });

  return {
    caseId: preparedCase.caseId,
    expectedRoute: preparedCase.expectedRoute,
    armId: arm.id,
    seedBundle: preparedCase.seedBundle,
    adaptiveResult,
    searchCalls,
    documentCalls
  };
}

function buildCorpusDocument(preparedCase: PreparedCase): CorpusDocument {
  const record = preparedCase.heldOutRecord;
  const publishedDate = record.publishedDate;

  if (publishedDate === undefined) {
    throw new Error(`Holdout ${record.id} lacks an exact publication date.`);
  }

  const normalizedText = [
    record.shortExcerpt,
    ...record.observedFacts.map((fact) => fact.statement)
  ].join(" ");
  const bytes = Buffer.from(normalizedText, "utf8");
  const documentTokens = new Set(
    tokenize(`${record.sourceTitle} ${normalizedText}`)
  );
  const identityNames = [
    preparedCase.fullBundle.target.legalName,
    ...(preparedCase.fullBundle.target.aliases ?? [])
  ];

  return {
    sourceUrl: record.sourceUrl,
    sourceTitle: record.sourceTitle,
    publishedDate,
    normalizedText,
    identityTokens: new Set(
      tokenize(identityNames.join(" ")).filter(
        (token) =>
          !lexicalStopWords.has(token) && documentTokens.has(token)
      )
    ),
    documentTokens,
    documentHash: createHash("sha256").update(bytes).digest("hex"),
    byteLength: bytes.byteLength
  };
}

function buildCorpusIdentityVocabulary(
  corpus: readonly CorpusDocument[]
): ReadonlySet<string> {
  return new Set(
    corpus.flatMap((document) => [...document.identityTokens])
  );
}

function rankCorpus(
  query: string,
  corpus: readonly CorpusDocument[],
  identityVocabulary: ReadonlySet<string>,
  minimumIdentityTokenOverlap: number,
  minimumTopicalTokenOverlap: number,
  maximumResults: number
): CorpusDocument[] {
  const queryTokens = new Set(tokenize(query));
  const queryTopicalTokens = [...queryTokens].filter(
    (token) =>
      !identityVocabulary.has(token) && !lexicalStopWords.has(token)
  );

  return corpus
    .map((document) => {
      const identityOverlap = intersectionSize(
        queryTokens,
        document.identityTokens
      );
      const topicalOverlap = queryTopicalTokens.filter((token) =>
        document.documentTokens.has(token)
      ).length;

      return {
        document,
        identityOverlap,
        topicalOverlap,
        score: identityOverlap * 100 + topicalOverlap
      };
    })
    .filter(
      (candidate) =>
        candidate.identityOverlap >= minimumIdentityTokenOverlap &&
        candidate.topicalOverlap >= minimumTopicalTokenOverlap
    )
    .sort((left, right) => {
      if (left.score !== right.score) {
        return right.score - left.score;
      }

      if (left.topicalOverlap !== right.topicalOverlap) {
        return right.topicalOverlap - left.topicalOverlap;
      }

      return compareStrings(
        left.document.sourceUrl,
        right.document.sourceUrl
      );
    })
    .slice(0, maximumResults)
    .map((candidate) => candidate.document);
}

function summarizeArm(
  armId: ArmCaseResult["armId"],
  results: readonly ArmCaseResult[]
): ArmSummary {
  let routeCorrect = 0;
  let routeAbstained = 0;
  let routeIncorrect = 0;
  let tasksExecuted = 0;
  let documentsAcquired = 0;
  let budgetUnitsConsumed = 0;
  let searchCalls = 0;
  let documentCalls = 0;
  let acquiredViaRecovery = 0;

  for (const result of results) {
    const analysis =
      result.armId === "seed-only"
        ? result.analysis
        : result.adaptiveResult.finalAnalysis;

    if (routeMatches(analysis, result.expectedRoute)) {
      routeCorrect += 1;
    } else if (analysis.route.status === "abstained") {
      routeAbstained += 1;
    } else {
      routeIncorrect += 1;
    }

    if (result.armId !== "seed-only") {
      const research = result.adaptiveResult.research;

      tasksExecuted += research.tasksExecuted;
      documentsAcquired += research.documentsAcquired;
      budgetUnitsConsumed += research.budgetUnitsConsumed;
      searchCalls += result.searchCalls;
      documentCalls += result.documentCalls;
      acquiredViaRecovery += allExecutions(research).filter(
        (execution) =>
          execution.task.recovery !== undefined &&
          execution.result.status === "acquired"
      ).length;
    }
  }

  return {
    armId,
    caseCount: results.length,
    routeCorrect,
    routeAbstained,
    routeIncorrect,
    tasksExecuted,
    documentsAcquired,
    budgetUnitsConsumed,
    searchCalls,
    documentCalls,
    acquiredViaRecovery
  };
}

function serializeBenchmarkResult(input: {
  readonly preparedCases: readonly PreparedCase[];
  readonly corpus: readonly CorpusDocument[];
  readonly seedResults: readonly SeedCaseResult[];
  readonly oneShotResults: readonly RetrievalCaseResult[];
  readonly staticResults: readonly RetrievalCaseResult[];
  readonly adaptiveResults: readonly RetrievalCaseResult[];
  readonly summaries: Readonly<
    Record<ArmCaseResult["armId"], ArmSummary>
  >;
}): SerializedBenchmarkResult {
  const cases = input.preparedCases.map(
    (preparedCase): SerializedCaseResult => ({
      caseId: preparedCase.caseId,
      heldOutSourceRecordId: preparedCase.heldOutRecord.id,
      expectedRoute: preparedCase.expectedRoute,
      arms: {
        "seed-only": serializeSeedResult(
          requiredSeedCaseResult(input.seedResults, preparedCase.caseId)
        ),
        "one-shot": serializeRetrievalResult(
          requiredCaseResult(input.oneShotResults, preparedCase.caseId)
        ),
        "static-no-recovery": serializeRetrievalResult(
          requiredCaseResult(input.staticResults, preparedCase.caseId)
        ),
        adaptive: serializeRetrievalResult(
          requiredCaseResult(input.adaptiveResults, preparedCase.caseId)
        )
      }
    })
  );
  const corpusHash = createHash("sha256")
    .update(
      stableJson(
        [...input.corpus]
          .sort((left, right) =>
            compareStrings(left.sourceUrl, right.sourceUrl)
          )
          .map((document) => ({
            sourceUrl: document.sourceUrl,
            sourceTitle: document.sourceTitle,
            publishedDate: document.publishedDate,
            documentHash: document.documentHash
          }))
      )
    )
    .digest("hex");

  return {
    schemaVersion: "trace.adaptive-web-rag-benchmark-result.v1",
    status: "exploratory-development-only",
    claimPrecision: "not-scored-under-frozen-v1-scorer",
    corpusHash: `sha256:${corpusHash}`,
    summaries: input.summaries,
    cases
  };
}

function serializeSeedResult(
  result: SeedCaseResult
): SerializedCaseArmResult {
  return {
    armId: result.armId,
    ...serializedRoute(result.analysis, result.expectedRoute),
    tasksExecuted: 0,
    documentsAcquired: 0,
    budgetUnitsConsumed: 0,
    searchCalls: 0,
    documentCalls: 0,
    acquiredViaRecovery: 0,
    queryStages: [],
    queries: [],
    attemptedSourceUrls: []
  };
}

function serializeRetrievalResult(
  result: RetrievalCaseResult
): SerializedCaseArmResult {
  const research = result.adaptiveResult.research;
  const executions = allExecutions(research);

  return {
    armId: result.armId,
    ...serializedRoute(
      result.adaptiveResult.finalAnalysis,
      result.expectedRoute
    ),
    tasksExecuted: research.tasksExecuted,
    documentsAcquired: research.documentsAcquired,
    budgetUnitsConsumed: research.budgetUnitsConsumed,
    searchCalls: result.searchCalls,
    documentCalls: result.documentCalls,
    acquiredViaRecovery: executions.filter(
      (execution) =>
        execution.task.recovery !== undefined &&
        execution.result.status === "acquired"
    ).length,
    stopReason: research.stopReason,
    queryStages: executions.map((execution) => {
      const stage = execution.task.query["stage"];

      return typeof stage === "string" ? stage : "unknown";
    }),
    queries: executions.map(requiredQueryText),
    attemptedSourceUrls: executions.flatMap(
      (execution) => execution.result.attemptedSourceUrls ?? []
    )
  };
}

function serializedRoute(
  analysis: ReportRuntimeResult,
  expectedRoute: AnalysisRoute
): Pick<
  SerializedCaseArmResult,
  "routeStatus" | "selectedRoute" | "routeCorrect"
> {
  if (analysis.route.status === "selected") {
    return {
      routeStatus: "selected",
      selectedRoute: analysis.route.selectedRoute,
      routeCorrect: analysis.route.selectedRoute === expectedRoute
    };
  }

  return {
    routeStatus: "abstained",
    routeCorrect: false
  };
}

function routeMatches(
  analysis: ReportRuntimeResult,
  expectedRoute: AnalysisRoute
): boolean {
  return (
    analysis.route.status === "selected" &&
    analysis.route.selectedRoute === expectedRoute
  );
}

function allExecutions(
  research: ResearchLoopResult
): ResearchTaskExecution[] {
  return research.rounds.flatMap((round) => round.executions);
}

function assertRecoveryLineage(
  executions: readonly ResearchTaskExecution[]
): void {
  const executionByTaskId = new Map(
    executions.map((execution) => [execution.task.id, execution] as const)
  );
  const recoveryCountByGap = new Map<string, number>();

  for (const execution of executions) {
    const recovery = execution.task.recovery;

    if (recovery === undefined) {
      continue;
    }

    const parent = executionByTaskId.get(recovery.parentTaskId);

    expect(parent).toBeDefined();
    expect(parent?.task.missingInformationId).toBe(
      execution.task.missingInformationId
    );
    expect(executions.indexOf(parent as ResearchTaskExecution)).toBeLessThan(
      executions.indexOf(execution)
    );
    expect(recovery).toMatchObject(
      recovery.attempt === 2
        ? {
            recoveryStrategy: "query-rewrite",
            attempt: 2
          }
        : {
            recoveryStrategy: "source-expansion",
            attempt: 3
          }
    );
    recoveryCountByGap.set(
      execution.task.missingInformationId,
      (recoveryCountByGap.get(execution.task.missingInformationId) ?? 0) + 1
    );
  }

  expect(
    [...recoveryCountByGap.values()].every((count) => count <= 2)
  ).toBe(true);
}

function requiredQueryText(execution: ResearchTaskExecution): string {
  const query = execution.task.query["query"];

  if (typeof query !== "string") {
    throw new Error(`Task ${execution.task.id} has no natural-language query.`);
  }

  return query;
}

function requiredRetrievalArm(
  fixture: BenchmarkFixture,
  armId: BenchmarkRetrievalArm["id"]
): BenchmarkRetrievalArm {
  const arm = fixture.runtime.arms.find(
    (candidate): candidate is BenchmarkRetrievalArm =>
      candidate.kind === "production-web-planner" &&
      candidate.id === armId
  );

  if (arm === undefined) {
    throw new Error(`Missing retrieval arm ${armId}.`);
  }

  return arm;
}

function requiredCaseResult(
  results: readonly RetrievalCaseResult[],
  caseId: string
): RetrievalCaseResult {
  const result = results.find((candidate) => candidate.caseId === caseId);

  if (result === undefined) {
    throw new Error(`Missing result for ${caseId}.`);
  }

  return result;
}

function requiredSeedCaseResult(
  results: readonly SeedCaseResult[],
  caseId: string
): SeedCaseResult {
  const result = results.find((candidate) => candidate.caseId === caseId);

  if (result === undefined) {
    throw new Error(`Missing seed result for ${caseId}.`);
  }

  return result;
}

function intersectionSize(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>
): number {
  let count = 0;

  for (const value of left) {
    if (right.has(value)) {
      count += 1;
    }
  }

  return count;
}

function tokenize(value: string): string[] {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .match(/[a-z0-9]+/gu) ?? [];
}

function normalizeQuery(value: string): string {
  return tokenize(value).join(" ");
}

function stableJson(value: unknown): string {
  return JSON.stringify(value);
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
