import { createHash } from "node:crypto";

import {
  BraveSearchProviderError,
  searchBraveWeb
} from "../../providers/brave-search.js";
import type {
  BraveWebSearchOptions,
  BraveWebSearchResponse
} from "../../providers/brave-search.js";
import {
  connectorFailureSchema
} from "../contracts.js";
import type {
  ConnectorFailure,
  ResearchConnector,
  ResearchConnectorContext,
  ResearchConnectorResult,
  ResearchTask
} from "../contracts.js";
import {
  braveWebSearchQuerySchema
} from "../web-planner.js";
import {
  ResearchDocumentConnector
} from "./document.js";
import type {
  ResearchDocumentConnectorOptions
} from "./document.js";

export type BraveWebSearchFunction = (
  options: BraveWebSearchOptions
) => Promise<BraveWebSearchResponse>;

export interface BraveWebSearchConnectorOptions {
  readonly resolveApiKey?: (environmentVariable: string) => string | undefined;
  readonly search?: BraveWebSearchFunction;
  readonly searchOptions?: Omit<
    BraveWebSearchOptions,
    | "apiKey"
    | "query"
    | "count"
    | "searchLanguage"
    | "signal"
    | "now"
  >;
  readonly document?: ResearchDocumentConnectorOptions;
  readonly documentConnector?: ResearchDocumentConnector;
}

export class BraveWebSearchConnector implements ResearchConnector {
  public readonly id = "brave-web-search";
  public readonly sourceType = "web" as const;

  readonly #resolveApiKey: (
    environmentVariable: string
  ) => string | undefined;
  readonly #search: BraveWebSearchFunction;
  readonly #searchOptions: BraveWebSearchConnectorOptions["searchOptions"];
  readonly #documentConnector: ResearchDocumentConnector;

  public constructor(options: BraveWebSearchConnectorOptions = {}) {
    this.#resolveApiKey = options.resolveApiKey ?? (() => undefined);
    this.#search = options.search ?? searchBraveWeb;
    this.#searchOptions = options.searchOptions;
    this.#documentConnector =
      options.documentConnector ??
      new ResearchDocumentConnector(options.document);
  }

  public async execute(
    task: ResearchTask,
    context: ResearchConnectorContext
  ): Promise<ResearchConnectorResult> {
    const parsedQuery = braveWebSearchQuerySchema.safeParse(task.query);

    if (!parsedQuery.success) {
      return failedResult({
        stage: "extraction",
        code: "invalid-autonomous-web-query",
        note:
          "Autonomous web tasks require a bounded Brave query, recovery stage, result limit, API-key environment variable name, and snippetsAreEvidence=false.",
        retryable: false,
        attemptedAt: context.now
      });
    }

    const query = parsedQuery.data;
    let apiKey: string | undefined;

    try {
      apiKey = this.#resolveApiKey(query.apiKeyEnv)?.trim();
    } catch {
      return failedResult({
        stage: "access",
        code: "brave-search-api-key-resolution-failed",
        note:
          `TRACE could not resolve the configured Brave Search credential variable ${query.apiKeyEnv}.`,
        retryable: false,
        attemptedAt: context.now
      });
    }

    if (apiKey === undefined || apiKey.length === 0) {
      return failedResult({
        stage: "access",
        code: "brave-search-api-key-missing",
        note:
          `Autonomous web research requires ${query.apiKeyEnv}; the variable name is logged, but its value is never persisted.`,
        retryable: false,
        attemptedAt: context.now
      });
    }

    let discovery: BraveWebSearchResponse;

    try {
      discovery = await this.#search({
        ...this.#searchOptions,
        apiKey,
        query: query.query,
        count: query.maxResults,
        safesearch: "strict",
        searchLanguage: query.searchLanguage,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
        now: () => new Date(context.now)
      });
    } catch (error) {
      return failedResult(searchFailure(error, context));
    }

    const candidates = eligibleCandidates(
      discovery,
      query.allowedDomains,
      query.excludedUrls
    );

    if (candidates.length === 0) {
      return failedResult({
        stage: "access",
        code:
          discovery.results.length === 0
            ? "brave-search-no-results"
            : "brave-search-no-eligible-results",
        note:
          discovery.results.length === 0
            ? "The bounded web query returned no discovery candidates; a materially different query or source expansion may recover the gap."
            : "All discovery candidates were outside the allowed domains or already present in the evidence and attempt history.",
        retryable: true,
        attemptedAt: context.now
      });
    }

    const failures: ConnectorFailure[] = [];
    const attemptedSourceUrls: string[] = [];

    for (const candidate of candidates) {
      if (context.signal?.aborted === true) {
        return {
          ...failedResult({
            stage: "access",
            code: "request-aborted",
            note: "Autonomous web document acquisition was cancelled.",
            retryable: false,
            attemptedAt: context.now,
            sourceUrl: candidate.url
          }),
          ...(attemptedSourceUrls.length === 0
            ? {}
            : { attemptedSourceUrls })
        };
      }

      attemptedSourceUrls.push(candidate.url);
      const documentResult = await this.#documentConnector.execute(
        documentTask(task, candidate.url),
        context
      );

      if (documentResult.status === "acquired") {
        return {
          status: "acquired",
          source: {
            ...documentResult.source,
            connectorId: this.id,
            sourceType: this.sourceType
          },
          sourceRecords: documentResult.sourceRecords,
          attemptedSourceUrls
        };
      }

      failures.push(documentResult.failure);
    }

    const representativeFailure = failures.at(-1);
    const failureCodes = Array.from(
      new Set(failures.map((failure) => failure.code))
    ).sort(compareStrings);

    return {
      ...failedResult({
        stage: "access",
        code: "brave-search-all-candidates-failed",
        note: truncate(
          `Search returned ${String(candidates.length)} candidate source(s), but each failed independent pinned document acquisition or evidence conversion. Candidate failure codes: ${failureCodes.join(", ") || "unknown"}. A changed query or source class may recover the gap.`,
          1_000
        ),
        retryable: true,
        attemptedAt: context.now,
        ...(representativeFailure?.sourceUrl === undefined
          ? { sourceUrl: candidates.at(-1)?.url }
          : { sourceUrl: representativeFailure.sourceUrl }),
        ...(representativeFailure?.sourceTitle === undefined
          ? {}
          : { sourceTitle: representativeFailure.sourceTitle })
      }),
      attemptedSourceUrls
    };
  }
}

function documentTask(
  parentTask: ResearchTask,
  url: string
): ResearchTask {
  const digest = createHash("sha256")
    .update(`${parentTask.id}\n${url}`)
    .digest("hex")
    .slice(0, 16);

  return {
    id: `web-document-${digest}`,
    missingInformationId: parentTask.missingInformationId,
    connectorId: "research-document-url",
    sourceType: "document",
    query: {
      kind: "document-url",
      url,
      sourceClass: "other",
      subjectRole: parentTask.query["subjectRole"] === "market"
        ? "market"
        : "target",
      ...(typeof parentTask.query["intent"] === "string"
        ? { researchIntent: parentTask.query["intent"] }
        : {}),
      ...(Array.isArray(parentTask.query["cohortPeerNames"])
        ? { cohortPeerNames: parentTask.query["cohortPeerNames"] }
        : {})
    },
    budgetCost: 1,
    priority: parentTask.priority
  };
}

function eligibleCandidates(
  discovery: BraveWebSearchResponse,
  allowedDomains: readonly string[] | undefined,
  excludedUrls: readonly string[]
): BraveWebSearchResponse["results"] {
  const excluded = new Set(
    excludedUrls
      .map(canonicalUrl)
      .filter((url): url is string => url !== undefined)
  );

  return discovery.results.filter((candidate) => {
    const canonical = canonicalUrl(candidate.url);

    if (canonical === undefined || excluded.has(canonical)) {
      return false;
    }

    if (allowedDomains === undefined || allowedDomains.length === 0) {
      return true;
    }

    const hostname = new URL(canonical).hostname.toLowerCase();

    return allowedDomains.some(
      (domain) =>
        hostname === domain || hostname.endsWith(`.${domain}`)
    );
  });
}

function canonicalUrl(value: string): string | undefined {
  try {
    const url = new URL(value);

    if (url.protocol !== "https:") {
      return undefined;
    }

    url.hash = "";

    return url.toString();
  } catch {
    return undefined;
  }
}

function searchFailure(
  error: unknown,
  context: ResearchConnectorContext
): ConnectorFailure {
  if (context.signal?.aborted === true) {
    return connectorFailureSchema.parse({
      stage: "access",
      code: "request-aborted",
      note: "Autonomous web search was cancelled.",
      retryable: false,
      attemptedAt: context.now
    });
  }

  if (error instanceof BraveSearchProviderError) {
    return connectorFailureSchema.parse({
      stage: "access",
      code: `brave-search-${error.code}`,
      note: truncate(error.message, 1_000),
      retryable: error.retryable,
      attemptedAt: context.now
    });
  }

  return connectorFailureSchema.parse({
    stage: "access",
    code: "brave-search-provider-exception",
    note: "The autonomous web search provider failed unexpectedly.",
    retryable: false,
    attemptedAt: context.now
  });
}

function failedResult(
  failure: ConnectorFailure
): Extract<ResearchConnectorResult, { status: "failed" }> {
  return {
    status: "failed",
    failure: connectorFailureSchema.parse(failure)
  };
}

function truncate(value: string, maximumLength: number): string {
  return value.length <= maximumLength
    ? value
    : `${value.slice(0, Math.max(0, maximumLength - 1))}…`;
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
