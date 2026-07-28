import { createHash } from "node:crypto";

import { z } from "zod";

import {
  factResearchIntentSchema,
  factSubjectRoleSchema,
  isoDateSchema,
  sourceClassSchema
} from "../../domain/schemas.js";
import type {
  FactMetric,
  FactResearchIntent,
  FactSubjectRole
} from "../../domain/schemas.js";
import {
  evidenceBundleSourceRecordSchema
} from "../../providers/evidence-bundle.js";
import type {
  EvidenceBundleSourceRecord
} from "../../providers/evidence-bundle.js";
import {
  ResearchDocumentProviderError,
  acquireResearchDocument
} from "../../providers/research-document.js";
import type {
  FetchResearchDocumentOptions,
  ResearchDocumentMetadataCandidate,
  ResearchDocumentResult
} from "../../providers/research-document.js";
import {
  acquiredSourceSchema,
  connectorFailureSchema,
  researchIntentForTask
} from "../contracts.js";
import type {
  ConnectorFailure,
  ResearchConnector,
  ResearchConnectorContext,
  ResearchConnectorResult,
  ResearchTask
} from "../contracts.js";

const nonEmptyStringSchema = z.string().trim().min(1);
const maximumFactChunkChars = 1_000;
const genericDocumentSourceClassSchema = sourceClassSchema.exclude([
  "audited-filing",
  "regulatory-filing",
  "government",
  "legal-record",
  "market-data"
]);

export const documentUrlQuerySchema = z
  .object({
    kind: z.literal("document-url"),
    url: z.url(),
    sourceClass: genericDocumentSourceClassSchema,
    subjectRole: factSubjectRoleSchema.default("target"),
    researchIntent: factResearchIntentSchema.optional(),
    publishedDate: isoDateSchema.optional(),
    effectiveDate: isoDateSchema.optional(),
    title: nonEmptyStringSchema.max(240).optional()
  })
  .strict();

export type DocumentUrlQuery = z.infer<typeof documentUrlQuerySchema>;

export type ResearchDocumentAcquirer = (
  inputUrl: string | URL,
  options?: FetchResearchDocumentOptions
) => Promise<ResearchDocumentResult>;

export interface ResearchDocumentConnectorOptions {
  readonly documentOptions?: FetchResearchDocumentOptions;
  readonly acquire?: ResearchDocumentAcquirer;
}

interface FactChunk {
  readonly kind: "document-text" | "table-text";
  readonly sourceIndex: number;
  readonly chunkIndex: number;
  readonly chunkCount: number;
  readonly text: string;
}

export class ResearchDocumentConnector implements ResearchConnector {
  public readonly id = "research-document-url";
  public readonly sourceType = "document" as const;

  readonly #documentOptions: FetchResearchDocumentOptions;
  readonly #acquire: ResearchDocumentAcquirer;

  public constructor(options: ResearchDocumentConnectorOptions = {}) {
    this.#documentOptions = options.documentOptions ?? {};
    this.#acquire = options.acquire ?? acquireResearchDocument;
  }

  public async execute(
    task: ResearchTask,
    context: ResearchConnectorContext
  ): Promise<ResearchConnectorResult> {
    const parsedQuery = documentUrlQuerySchema.safeParse(task.query);

    if (!parsedQuery.success) {
      return failedResult({
        stage: "extraction",
        code: "invalid-document-url-query",
        note:
          "Document tasks require kind=document-url, an HTTPS URL, a non-authoritative sourceClass, and optional subjectRole, title, publishedDate, or effectiveDate fields.",
        retryable: false,
        attemptedAt: context.now
      });
    }

    const query = parsedQuery.data;

    if (context.signal?.aborted === true) {
      return failedResult({
        stage: "access",
        code: "request-aborted",
        note: "Document acquisition was cancelled before the request began.",
        retryable: false,
        attemptedAt: context.now,
        sourceUrl: query.url,
        ...(query.title === undefined ? {} : { sourceTitle: query.title })
      });
    }

    let document: ResearchDocumentResult;

    try {
      const signal = combineSignals(
        this.#documentOptions.signal,
        context.signal
      );
      document = await this.#acquire(query.url, {
        ...this.#documentOptions,
        ...(signal === undefined ? {} : { signal }),
        now: () => new Date(context.now)
      });
    } catch (error) {
      return failedResult(
        providerFailure(error, query, context)
      );
    }

    try {
      if (
        query.subjectRole === "target" &&
        !documentMentionsTarget(document.normalizedText, context)
      ) {
        return failedResult({
          stage: "extraction",
          code: "document-target-identity-mismatch",
          note:
            "A target-role document must mention the resolved target legal name or one of its aliases.",
          retryable: false,
          attemptedAt: context.now,
          sourceUrl: document.finalUrl,
          sourceTitle: selectSourceTitle(document, query)
        });
      }

      const publishedDate = conservativeDocumentDate(
        query.publishedDate,
        selectPublishedDate(document.publishedDateCandidates)
      );

      if (
        publishedDate === undefined &&
        context.now.slice(0, 10) > context.measurementDate
      ) {
        return failedResult({
          stage: "extraction",
          code: "document-date-unavailable-for-cutoff",
          note:
            "A document acquired after the measurement date requires an exact declared or extracted publication date before it can enter the historical evidence ledger.",
          retryable: false,
          attemptedAt: context.now,
          sourceUrl: document.finalUrl,
          sourceTitle: selectSourceTitle(document, query)
        });
      }

      return acquiredResult(
        this.id,
        this.sourceType,
        document,
        query,
        context,
        publishedDate,
        researchIntentForTask(task)
      );
    } catch (error) {
      return failedResult({
        stage: "extraction",
        code: "document-evidence-conversion-failed",
        note: truncate(
          `The acquired document could not be converted into validated evidence records: ${errorMessage(error)}`,
          1_000
        ),
        retryable: false,
        attemptedAt: context.now,
        sourceUrl: document.finalUrl,
        sourceTitle: selectSourceTitle(document, query)
      });
    }
  }
}

function acquiredResult(
  connectorId: string,
  sourceType: "document",
  document: ResearchDocumentResult,
  query: DocumentUrlQuery,
  context: ResearchConnectorContext,
  publishedDate: string | undefined,
  researchIntent: FactResearchIntent
): Extract<ResearchConnectorResult, { status: "acquired" }> {
  const sourceTitle = selectSourceTitle(document, query);
  const effectiveDate = query.effectiveDate;
  const sourceRecords = buildSourceRecords(
    document,
    query,
    sourceTitle,
    publishedDate,
    effectiveDate,
    query.subjectRole,
    targetIdentityNames(context),
    researchIntent
  );
  const source = acquiredSourceSchema.parse({
    connectorId,
    sourceType,
    sourceUrl: document.finalUrl,
    sourceTitle,
    retrievedAt: context.now,
    ...(publishedDate === undefined ? {} : { publishedDate }),
    ...(effectiveDate === undefined ? {} : { effectiveDate }),
    contentType: document.contentType,
    byteLength: document.documentHash.byteLength,
    documentHash: {
      algorithm: "sha256",
      value: document.documentHash.value
    }
  });

  return {
    status: "acquired",
    source,
    sourceRecords
  };
}

function buildSourceRecords(
  document: ResearchDocumentResult,
  query: DocumentUrlQuery,
  sourceTitle: string,
  publishedDate: string | undefined,
  effectiveDate: string | undefined,
  subjectRole: FactSubjectRole,
  targetNames: readonly string[],
  researchIntent: FactResearchIntent
): EvidenceBundleSourceRecord[] {
  const retrievedDate = document.retrievedAt.slice(0, 10);
  const chunks = buildFactChunks(document);

  if (chunks.length === 0) {
    throw new Error("Document extraction produced no fact chunks");
  }

  return chunks.map((chunk) => {
    const digest = createHash("sha256")
      .update(
        [
          document.documentHash.value,
          chunk.kind,
          String(chunk.sourceIndex),
          String(chunk.chunkIndex),
          chunk.text
        ].join("\n")
      )
      .digest("hex")
      .slice(0, 16);
    const locator =
      chunk.kind === "document-text"
        ? `normalized document text chunk ${String(chunk.chunkIndex + 1)}/${String(chunk.chunkCount)}`
        : `table candidate ${String(chunk.sourceIndex + 1)} chunk ${String(chunk.chunkIndex + 1)}/${String(chunk.chunkCount)}`;

    return evidenceBundleSourceRecordSchema.parse({
      id: `document-${digest}`,
      sourceUrl: document.finalUrl,
      sourceTitle,
      retrievedDate,
      ...(publishedDate === undefined ? {} : { publishedDate }),
      ...(effectiveDate === undefined ? {} : { effectiveDate }),
      sourceClass: query.sourceClass,
      epistemicClass: "extracted",
      locator,
      shortExcerpt: chunk.text,
      observedFacts: buildObservedFacts(
        chunk,
        digest,
        subjectRole,
        targetNames,
        researchIntent
      ),
      documentHash: {
        algorithm: "sha256",
        value: document.documentHash.value,
        contentType: document.contentType,
        byteLength: document.documentHash.byteLength
      }
    });
  });
}

function buildObservedFacts(
  chunk: FactChunk,
  digest: string,
  subjectRole: FactSubjectRole,
  targetNames: readonly string[],
  researchIntent: FactResearchIntent
): EvidenceBundleSourceRecord["observedFacts"] {
  const clauses = splitFactClauses(chunk.text);
  const contextualFacts = clauses.map((clause, clauseIndex) => {
    const clauseSubjectRole: FactSubjectRole =
      subjectRole === "target"
        ? textMentionsIdentity(clause, targetNames)
          ? "target"
          : "market"
        : subjectRole;
    const clauseDigest = createHash("sha256")
      .update(
        `${digest}\ncontext\n${String(clauseIndex)}\n${clauseSubjectRole}\n${clause}`
      )
      .digest("hex")
      .slice(0, 12);

    return {
      id: `document-context-${clauseDigest}`,
      statement: truncate(clause, maximumFactChunkChars),
      epistemicClass: "extracted" as const,
      subjectRole: clauseSubjectRole,
      researchIntent
    };
  });

  return [
    ...contextualFacts,
    ...extractQuantitativeFacts(
      clauses,
      digest,
      subjectRole,
      targetNames,
      researchIntent
    )
  ];
}

function extractQuantitativeFacts(
  clauses: readonly string[],
  digest: string,
  subjectRole: FactSubjectRole,
  targetNames: readonly string[],
  researchIntent: FactResearchIntent
): EvidenceBundleSourceRecord["observedFacts"] {
  const facts: EvidenceBundleSourceRecord["observedFacts"] = [];
  const seen = new Set<string>();

  for (const clause of clauses) {
    for (const candidate of numericCandidates(clause)) {
      const candidateSubjectRole =
        subjectRole === "target" &&
        multipleMetrics.has(candidate.metric)
          ? "market"
          : subjectRole;

      if (
        candidateSubjectRole === "target" &&
        !textMentionsIdentity(clause, targetNames)
      ) {
        continue;
      }

      const key =
        `${candidate.metric}\n${String(candidate.value)}\n` +
        `${candidate.unit}\n${candidateSubjectRole}\n${clause}`;

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      const candidateDigest = createHash("sha256")
        .update(`${digest}\n${key}`)
        .digest("hex")
        .slice(0, 12);
      facts.push({
        id: `document-number-${candidateDigest}`,
        statement: truncate(clause, maximumFactChunkChars),
        epistemicClass: "extracted",
        metric: candidate.metric,
        subjectRole: candidateSubjectRole,
        researchIntent,
        value: candidate.value,
        unit: candidate.unit
      });
    }
  }

  return facts;
}

function splitFactClauses(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/u)
    .flatMap((sentence) =>
      sentence.split(/;\s+|,\s+(?=[\p{L}\p{N}])/u)
    )
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);
}

function numericCandidates(
  clause: string
): readonly {
  readonly value: number;
  readonly unit: string;
  readonly metric: FactMetric;
}[] {
  const candidates: {
    value: number;
    unit: string;
    metric: FactMetric;
  }[] = [];
  const normalized = clause.replaceAll(",", "");
  const percentagePattern =
    /(?<value>-?\d+(?:\.\d+)?)\s*(?:%|percent(?:age)?(?:\s+points?)?)/giu;
  const multiplePattern = /(?<value>\d+(?:\.\d+)?)\s*[x×]\b/giu;
  const employeePattern =
    /(?:\b(?:employees?|headcount)\b\s*(?:(?:was|were|is|of|stood at|total(?:ed)?|:|=)\s*)?(?<after>\d+(?:\.\d+)?)|(?<before>\d+(?:\.\d+)?)\s+(?:employees?|staff members?|people)\b|\bteam of\s+(?<teamOf>\d+(?:\.\d+)?)\b|(?<personTeam>\d+(?:\.\d+)?)[ -]person team\b)/giu;
  const moneyPattern =
    /(?:(?<currencyBefore>USD|GBP|EUR|US\$|\$|£|€)\s*)?(?<value>\d+(?:\.\d+)?)\s*(?<scale>billions?|bn|b|millions?|mm|m|thousands?|000s|k)?\s*(?<currencyAfter>USD|GBP|EUR|US\$|\$|£|€)?/giu;

  const percentageMatches = [...normalized.matchAll(percentagePattern)];
  const percentageMetric = percentageMetricForClause(clause);

  const percentageMatch = percentageMatches.length === 1
    ? percentageMatches[0]
    : undefined;

  if (percentageMatch !== undefined && percentageMetric !== undefined) {
    const match = percentageMatch;
    const value = Number(match.groups?.["value"]);

    if (Number.isFinite(value)) {
      candidates.push({
        value,
        unit: "percent",
        metric: percentageMetric
      });
    }
  }

  const multipleMatches = [...normalized.matchAll(multiplePattern)];
  const multipleMetric = multipleMetricForClause(clause);

  const multipleMatch = multipleMatches.length === 1
    ? multipleMatches[0]
    : undefined;

  if (multipleMatch !== undefined && multipleMetric !== undefined) {
    const match = multipleMatch;
    const value = Number(match.groups?.["value"]);

    if (Number.isFinite(value) && value > 0) {
      candidates.push({
        value,
        unit: "x",
        metric: multipleMetric
      });
    }
  }

  const moneyMatches = [...normalized.matchAll(moneyPattern)].filter(
    (match) =>
      (match.groups?.["currencyBefore"] ??
        match.groups?.["currencyAfter"]) !== undefined &&
      match.groups?.["scale"] !== undefined
  );
  const moneyMetric = moneyMetricForClause(clause);

  const moneyMatch =
    moneyMetric === "company-valuation"
      ? closestMoneyMatchToValuation(normalized, moneyMatches)
      : moneyMetric === "transaction-value"
        ? closestMoneyMatchToTransaction(normalized, moneyMatches)
      : moneyMatches.length === 1
        ? moneyMatches[0]
        : undefined;

  if (moneyMatch !== undefined && moneyMetric !== undefined) {
    const match = moneyMatch;
    const currencyToken =
      match.groups?.["currencyBefore"] ?? match.groups?.["currencyAfter"];
    const scaleToken = match.groups?.["scale"];

    if (currencyToken !== undefined && scaleToken !== undefined) {
      const value = Number(match.groups?.["value"]);
      const currency = normalizeCurrency(currencyToken);
      const scale = normalizeMoneyScale(scaleToken);

      if (Number.isFinite(value) && currency !== undefined) {
        candidates.push({
          value,
          unit: `${currency} ${scale}`,
          metric: moneyMetric
        });
      }
    }
  }

  const employeeMatches = [...normalized.matchAll(employeePattern)];
  const employeeMatch =
    employeeMatches.length === 1 ? employeeMatches[0] : undefined;

  if (employeeMatch !== undefined) {
    const value = Number(
      employeeMatch.groups?.["after"] ??
        employeeMatch.groups?.["before"] ??
        employeeMatch.groups?.["teamOf"] ??
        employeeMatch.groups?.["personTeam"]
    );

    if (Number.isFinite(value) && value > 0) {
      candidates.push({
        value,
        unit: "employees",
        metric: "employee-count"
      });
    }
  }

  return candidates;
}

function closestMoneyMatchToValuation(
  clause: string,
  moneyMatches: readonly RegExpMatchArray[]
): RegExpMatchArray | undefined {
  const change = /\bvaluation\b[^.]{0,80}\bfrom\b[^.]{0,60}\bto\b/iu.exec(
    clause
  );

  if (change?.index !== undefined) {
    const toIndex =
      change.index + change[0].toLowerCase().lastIndexOf("to") + 2;
    const changedValue = firstMoneyAfter(
      moneyMatches,
      toIndex,
      40
    );

    if (changedValue !== undefined) {
      return changedValue;
    }
  }

  const afterValuePattern =
    /\b(?:valued at|valuation\s+(?:of|at|was|is|reached|rose to|increased to)|(?:post[- ]money|pre[- ]money|headline|implied)\s+valuation\s+(?:of|at|was|is))\b/giu;

  for (const match of clause.matchAll(afterValuePattern)) {
    const selected = firstMoneyAfter(
      moneyMatches,
      match.index + match[0].length,
      40
    );

    if (selected !== undefined) {
      return selected;
    }
  }

  const valuationIndexes = [
    ...clause.matchAll(
      /\b(?:post[- ]money|pre[- ]money|headline|implied)?\s*valuation\b/giu
    )
  ].map((match) => match.index);

  for (const valuationIndex of valuationIndexes) {
    const selected = lastMoneyBefore(
      moneyMatches,
      valuationIndex,
      40
    );

    if (selected !== undefined) {
      return selected;
    }
  }

  return moneyMatches.length === 1 ? moneyMatches[0] : undefined;
}

function closestMoneyMatchToTransaction(
  clause: string,
  moneyMatches: readonly RegExpMatchArray[]
): RegExpMatchArray | undefined {
  const change =
    /\b(?:transaction value|deal value|purchase price|(?:total )?consideration)\b[^.]{0,80}\bfrom\b[^.]{0,60}\bto\b/iu.exec(
      clause
    );

  if (change?.index !== undefined) {
    const toIndex =
      change.index + change[0].toLowerCase().lastIndexOf("to") + 2;
    const changedValue = firstMoneyAfter(
      moneyMatches,
      toIndex,
      40
    );

    if (changedValue !== undefined) {
      return changedValue;
    }
  }

  const afterValuePattern =
    /\b(?:transaction value|deal value|purchase price|(?:total )?consideration)\s*(?:of|at|was|is|total(?:ed)?|amount(?:ed)? to|equal(?:ed)?)\b/giu;

  for (const match of clause.matchAll(afterValuePattern)) {
    const selected = firstMoneyAfter(
      moneyMatches,
      match.index + match[0].length,
      40
    );

    if (selected !== undefined) {
      return selected;
    }
  }

  for (const anchor of acquisitionTransactionAnchors(clause)) {
    const selected = firstMoneyAfter(
      moneyMatches,
      anchor.end,
      40
    );

    if (selected !== undefined) {
      return selected;
    }
  }

  const transactionIndexes = [
    ...clause.matchAll(
      /\b(?:transaction value|deal value|purchase price|(?:total )?consideration)\b/giu
    )
  ].map((match) => match.index);

  for (const transactionIndex of transactionIndexes) {
    const selected = lastMoneyBefore(
      moneyMatches,
      transactionIndex,
      40
    );

    if (selected !== undefined) {
      return selected;
    }
  }

  return moneyMatches.length === 1 ? moneyMatches[0] : undefined;
}

function firstMoneyAfter(
  moneyMatches: readonly RegExpMatchArray[],
  index: number,
  maximumGap: number
): RegExpMatchArray | undefined {
  return moneyMatches.find(
    (match) =>
      match.index !== undefined &&
      match.index >= index &&
      match.index - index <= maximumGap
  );
}

function lastMoneyBefore(
  moneyMatches: readonly RegExpMatchArray[],
  index: number,
  maximumGap: number
): RegExpMatchArray | undefined {
  return [...moneyMatches]
    .reverse()
    .find(
      (match) =>
        match.index !== undefined &&
        match.index + match[0].length <= index &&
        index - (match.index + match[0].length) <= maximumGap
    );
}

const multipleMetrics = new Set<FactMetric>([
  "ev-revenue-multiple",
  "ev-arr-multiple",
  "ev-ebitda-multiple",
  "price-book-multiple",
  "price-earnings-multiple"
]);

function percentageMetricForClause(clause: string): FactMetric | undefined {
  const metrics: FactMetric[] = [];

  if (/\b(?:arr|revenue).{0,50}\b(?:growth|grew|increase)|\b(?:yoy|year-over-year) growth\b/iu.test(clause)) {
    metrics.push("revenue-growth");
  }

  if (/\btake rate\b/iu.test(clause)) {
    metrics.push("take-rate");
  }

  if (/\b(?:ptrs|probability of (?:technical and regulatory )?success)\b/iu.test(clause)) {
    metrics.push("probability-of-success");
  }

  return uniqueMetric(metrics);
}

function multipleMetricForClause(clause: string): FactMetric | undefined {
  const metrics: FactMetric[] = [];

  if (/\b(?:ev\s*\/\s*arr|enterprise value to arr)\b/iu.test(clause)) {
    metrics.push("ev-arr-multiple");
  }

  if (/\b(?:ev\s*\/\s*ebitda|enterprise value to ebitda|ebitda multiple)\b/iu.test(clause)) {
    metrics.push("ev-ebitda-multiple");
  }

  if (/\b(?:ev\s*\/\s*(?:net )?revenue|enterprise value to (?:net )?revenue|revenue multiple)\b/iu.test(clause)) {
    metrics.push("ev-revenue-multiple");
  }

  if (/\b(?:p\s*\/\s*(?:t?bv|b|book)|price[- ]to[- ](?:tangible )?book)\b/iu.test(clause)) {
    metrics.push("price-book-multiple");
  }

  if (/\b(?:p\s*\/\s*e|price[- ]to[- ]earnings)\b/iu.test(clause)) {
    metrics.push("price-earnings-multiple");
  }

  return uniqueMetric(metrics);
}

function moneyMetricForClause(clause: string): FactMetric | undefined {
  const metrics: FactMetric[] = [];

  if (
    /\b(?:post[- ]money|pre[- ]money|headline|implied)?\s*valuation\b|\bvalued at\b/iu.test(
      clause
    ) &&
    !/\benterprise value\b/iu.test(clause)
  ) {
    metrics.push("company-valuation");
  } else if (
    /\b(?:transaction value|deal value|purchase price|(?:total )?consideration)\b/iu.test(
      clause
    ) ||
    acquisitionTransactionAnchors(clause).length > 0
  ) {
    metrics.push("transaction-value");
  } else if (/\b(?:annual recurring revenue|arr)\b/iu.test(clause)) {
    metrics.push("annual-recurring-revenue");
  } else if (/\brevenue\b/iu.test(clause)) {
    metrics.push("revenue");
  }

  addMetricWhen(metrics, "ebitda", /\bebitda\b/iu, clause);
  addMetricWhen(
    metrics,
    "cash",
    /\b(?:cash and cash equivalents|cash balance|net cash|cash)\b/iu,
    clause
  );
  addMetricWhen(
    metrics,
    "debt",
    /\b(?:total debt|borrowings|interest-bearing debt|debt)\b/iu,
    clause
  );
  addMetricWhen(
    metrics,
    "tangible-book-value",
    /\btangible (?:book value|common equity)\b/iu,
    clause
  );
  addMetricWhen(
    metrics,
    "book-equity",
    /\b(?:total )?(?:shareholders['’]? |stockholders['’]? )?equity\b|\bbook value of equity\b/iu,
    clause
  );
  addMetricWhen(
    metrics,
    "net-income",
    /\b(?:net income|net profit)\b/iu,
    clause
  );
  addMetricWhen(
    metrics,
    "gmv",
    /\b(?:gross merchandise value|gross transaction value|gmv|gtv)\b/iu,
    clause
  );
  addMetricWhen(
    metrics,
    "net-asset-value",
    /\b(?:net asset value|adjusted nav)\b/iu,
    clause
  );
  addMetricWhen(
    metrics,
    "gross-assets",
    /\b(?:gross asset value|fair value of (?:portfolio )?assets|appraised asset value)\b/iu,
    clause
  );
  addMetricWhen(
    metrics,
    "liabilities",
    /\b(?:portfolio liabilities|asset-backed liabilities|encumbrances and liabilities)\b/iu,
    clause
  );
  addMetricWhen(
    metrics,
    "unrisked-npv",
    /\b(?:unrisked|unadjusted|program) (?:net present value|npv)\b/iu,
    clause
  );

  return uniqueMetric(metrics);
}

interface AcquisitionTransactionAnchor {
  readonly start: number;
  readonly end: number;
}

function acquisitionTransactionAnchors(
  clause: string
): AcquisitionTransactionAnchor[] {
  const matches: AcquisitionTransactionAnchor[] = [];
  const patterns = [
    /(?<object>[^.;]{1,80}?)\s+(?:was|is|will be|has been)\s+acquired\s+for\b/giu,
    /\b(?:acquired|acquires|will acquire|to acquire)\s+(?<object>[^.;]{1,100}?)\s+for\b/giu,
    /\b(?:acquisition|takeover)\s+of\s+(?<object>[^.;]{1,100}?)\s+for\b/giu
  ];

  for (const pattern of patterns) {
    for (const match of clause.matchAll(pattern)) {
      const object = match.groups?.["object"];

      if (
        object === undefined ||
        !looksLikeAcquisitionObject(object)
      ) {
        continue;
      }

      matches.push({
        start: match.index,
        end: match.index + match[0].length
      });
    }
  }

  return matches.sort(
    (left, right) => left.start - right.start || left.end - right.end
  );
}

function looksLikeAcquisitionObject(value: string): boolean {
  const normalized = value.replace(/\s+/gu, " ").trim();
  const lower = normalized.toLowerCase();

  if (
    /\b(?:company|business|firm|startup|subsidiary|division|operations|shares?|equity|assets?)\b/u.test(
      lower
    )
  ) {
    return true;
  }

  const words =
    normalized.match(/[\p{L}\p{N}&'.-]+/gu) ?? [];
  const capitalizedWords = words.filter((word) =>
    /^(?:[\p{Lu}][\p{L}\p{N}&'.-]*|[\p{Lu}\p{N}]{2,})$/u.test(
      word
    )
  );

  return (
    capitalizedWords.length >= 2 ||
    (words.length === 1 && capitalizedWords.length === 1)
  );
}

function addMetricWhen(
  metrics: FactMetric[],
  metric: FactMetric,
  pattern: RegExp,
  clause: string
): void {
  if (pattern.test(clause)) {
    metrics.push(metric);
  }
}

function uniqueMetric(metrics: readonly FactMetric[]): FactMetric | undefined {
  const unique = [...new Set(metrics)];

  return unique.length === 1 ? unique[0] : undefined;
}

function normalizeCurrency(value: string): "USD" | "GBP" | "EUR" | undefined {
  if (/^(?:USD|US\$|\$)$/iu.test(value)) {
    return "USD";
  }

  if (/^(?:GBP|£)$/iu.test(value)) {
    return "GBP";
  }

  if (/^(?:EUR|€)$/iu.test(value)) {
    return "EUR";
  }

  return undefined;
}

function normalizeMoneyScale(value: string): string {
  if (/^(?:billion|billions|bn|b)$/iu.test(value)) {
    return "billions";
  }

  if (/^(?:million|millions|mm|m)$/iu.test(value)) {
    return "millions";
  }

  return "thousands";
}

function buildFactChunks(document: ResearchDocumentResult): FactChunk[] {
  const chunks: FactChunk[] = [];
  const documentChunks = chunkText(
    document.normalizedText,
    maximumFactChunkChars
  );

  documentChunks.forEach((text, chunkIndex) => {
    chunks.push({
      kind: "document-text",
      sourceIndex: 0,
      chunkIndex,
      chunkCount: documentChunks.length,
      text
    });
  });

  document.tableTextCandidates.forEach((tableText, sourceIndex) => {
    const tableChunks = chunkText(tableText, maximumFactChunkChars);

    tableChunks.forEach((text, chunkIndex) => {
      chunks.push({
        kind: "table-text",
        sourceIndex,
        chunkIndex,
        chunkCount: tableChunks.length,
        text
      });
    });
  });

  return chunks;
}

function chunkText(value: string, maximumChars: number): string[] {
  const lines = value
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => line.length > 0);
  const chunks: string[] = [];
  let current = "";

  const flush = (): void => {
    if (current.length > 0) {
      chunks.push(current);
      current = "";
    }
  };

  for (const line of lines) {
    for (const part of splitLongLine(line, maximumChars)) {
      const separator = current.length === 0 ? "" : "\n";

      if (current.length + separator.length + part.length <= maximumChars) {
        current = `${current}${separator}${part}`;
      } else {
        flush();
        current = part;
      }
    }
  }

  flush();
  return chunks;
}

function splitLongLine(value: string, maximumChars: number): string[] {
  const parts: string[] = [];
  let remaining = value;

  while (remaining.length > maximumChars) {
    const candidate = remaining.slice(0, maximumChars + 1);
    const whitespaceIndex = candidate.lastIndexOf(" ");
    const splitIndex =
      whitespaceIndex >= Math.floor(maximumChars / 2)
        ? whitespaceIndex
        : maximumChars;
    const part = remaining.slice(0, splitIndex).trim();

    if (part.length > 0) {
      parts.push(part);
    }

    remaining = remaining.slice(splitIndex).trimStart();
  }

  if (remaining.length > 0) {
    parts.push(remaining);
  }

  return parts;
}

function selectSourceTitle(
  document: ResearchDocumentResult,
  query: DocumentUrlQuery
): string {
  if (query.title !== undefined) {
    return query.title;
  }

  const preferredSources = [
    "html:title",
    "html:meta:og:title",
    "http:x-document-title",
    "http:content-disposition",
    "url:path"
  ];

  for (const source of preferredSources) {
    const candidate = document.titleCandidates.find(
      (item) => item.source === source
    );

    if (candidate !== undefined) {
      return truncate(candidate.value, 240);
    }
  }

  const fallback = document.titleCandidates[0]?.value;

  if (fallback !== undefined) {
    return truncate(fallback, 240);
  }

  const url = new URL(document.finalUrl);
  return truncate(`Research document from ${url.hostname}`, 240);
}

function selectPublishedDate(
  candidates: readonly ResearchDocumentMetadataCandidate[]
): string | undefined {
  return candidates
    .map((candidate) => toIsoDate(candidate.value))
    .filter((date): date is string => date !== undefined)
    .sort(compareStrings)
    .at(-1);
}

function conservativeDocumentDate(
  declaredDate: string | undefined,
  extractedDate: string | undefined
): string | undefined {
  if (declaredDate === undefined) {
    return extractedDate;
  }

  if (extractedDate === undefined) {
    return declaredDate;
  }

  return declaredDate >= extractedDate ? declaredDate : extractedDate;
}

function toIsoDate(value: string): string | undefined {
  const trimmedValue = value.trim();

  if (isoDateSchema.safeParse(trimmedValue).success) {
    return trimmedValue;
  }

  const leadingCalendarDate = /^(?<date>\d{4}-\d{2}-\d{2})T/u.exec(
    trimmedValue
  )?.groups?.["date"];

  if (
    !/(?:(?:GMT|UTC)\b|Z$|[+-]\d{2}:?\d{2}$)/iu.test(
      trimmedValue
    )
  ) {
    return undefined;
  }

  const timestamp = Date.parse(trimmedValue);

  if (Number.isNaN(timestamp)) {
    return undefined;
  }

  const utcDate = new Date(timestamp).toISOString().slice(0, 10);

  if (
    leadingCalendarDate !== undefined &&
    isoDateSchema.safeParse(leadingCalendarDate).success
  ) {
    return leadingCalendarDate >= utcDate
      ? leadingCalendarDate
      : utcDate;
  }

  return utcDate;
}

function documentMentionsTarget(
  text: string,
  context: ResearchConnectorContext
): boolean {
  return textMentionsIdentity(text, targetIdentityNames(context));
}

function targetIdentityNames(
  context: ResearchConnectorContext
): string[] {
  return [
    context.target.legalName,
    ...(context.target.aliases ?? [])
  ]
    .map(normalizeIdentityText)
    .filter((name) => name.length >= 3);
}

function textMentionsIdentity(
  text: string,
  normalizedNames: readonly string[]
): boolean {
  const normalizedText = normalizeIdentityText(text);

  const paddedText = ` ${normalizedText} `;

  return normalizedNames.some((name) =>
    paddedText.includes(` ${name} `)
  );
}

function normalizeIdentityText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function combineSignals(
  first: AbortSignal | undefined,
  second: AbortSignal | undefined
): AbortSignal | undefined {
  if (first === undefined) {
    return second;
  }

  if (second === undefined) {
    return first;
  }

  return AbortSignal.any([first, second]);
}

function providerFailure(
  error: unknown,
  query: DocumentUrlQuery,
  context: ResearchConnectorContext
): ConnectorFailure {
  if (context.signal?.aborted === true) {
    return connectorFailureSchema.parse({
      stage: "access",
      code: "request-aborted",
      note: "Document acquisition was cancelled.",
      retryable: false,
      attemptedAt: context.now,
      sourceUrl: query.url,
      ...(query.title === undefined ? {} : { sourceTitle: query.title })
    });
  }

  if (error instanceof ResearchDocumentProviderError) {
    const stage = extractionFailureCodes.has(error.code)
      ? "extraction"
      : "access";
    const retryable =
      error.code === "timeout" ||
      error.code === "network-error" ||
      error.code === "dns-resolution-failed" ||
      (error.code === "http-status" &&
        (error.status === 408 ||
          error.status === 425 ||
          error.status === 429 ||
          (error.status !== undefined && error.status >= 500)));

    return connectorFailureSchema.parse({
      stage,
      code: error.code,
      note: truncate(error.message, 1_000),
      retryable,
      attemptedAt: context.now,
      sourceUrl: query.url,
      ...(query.title === undefined ? {} : { sourceTitle: query.title })
    });
  }

  return connectorFailureSchema.parse({
    stage: "access",
    code: "unexpected-document-provider-error",
    note: truncate(
      `Document provider failed unexpectedly: ${errorMessage(error)}`,
      1_000
    ),
    retryable: true,
    attemptedAt: context.now,
    sourceUrl: query.url,
    ...(query.title === undefined ? {} : { sourceTitle: query.title })
  });
}

const extractionFailureCodes = new Set<
  ResearchDocumentProviderError["code"]
>([
  "unsupported-content-type",
  "invalid-content",
  "empty-extraction",
  "pdf-parse-failed"
]);

function failedResult(
  failure: ConnectorFailure
): Extract<ResearchConnectorResult, { status: "failed" }> {
  return {
    status: "failed",
    failure: connectorFailureSchema.parse(failure)
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
