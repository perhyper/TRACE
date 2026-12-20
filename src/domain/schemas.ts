import { z } from "zod";
import { milestoneEvents, milestoneStatuses, milestoneStatus, requiresReassessment } from "./milestones.js";

const isoDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/u;
const isoDateTimePattern =
  /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/u;

function isValidIsoDate(value: string): boolean {
  const match = isoDatePattern.exec(value);

  if (match === null) {
    return false;
  }

  const yearRaw = match[1];
  const monthRaw = match[2];
  const dayRaw = match[3];

  if (yearRaw === undefined || monthRaw === undefined || dayRaw === undefined) {
    return false;
  }

  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);
  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isValidIsoDateTime(value: string): boolean {
  const match = isoDateTimePattern.exec(value);

  if (match === null) {
    return false;
  }

  const datePart = match[1];

  return datePart !== undefined && isValidIsoDate(datePart) && Number.isFinite(Date.parse(value));
}

const nonEmptyStringSchema = z.string().trim().min(1);
const evidenceIdSchema = z.string().trim().min(1).max(120);
export const cohortPeerNameSchema = nonEmptyStringSchema.max(160);

const cohortDimensionSchema = z
  .array(nonEmptyStringSchema.max(120))
  .min(1)
  .max(8)
  .transform(uniqueSortedStrings);

export const cohortComparableSchema = z
  .object({
    name: cohortPeerNameSchema,
    rationale: nonEmptyStringSchema.max(600)
  })
  .strict();

export const cohortScopeSchema = z
  .object({
    rationale: nonEmptyStringSchema.max(1_000),
    selectionDimensions: z
      .object({
        businessModel: cohortDimensionSchema,
        geography: cohortDimensionSchema,
        scale: cohortDimensionSchema,
        maturity: cohortDimensionSchema
      })
      .strict(),
    namedPeers: z.array(cohortComparableSchema).min(3).max(12),
    excludedPeers: z.array(cohortComparableSchema).max(12).default([])
  })
  .strict()
  .superRefine((scope, context) => {
    const includedNames = new Set<string>();

    for (const [index, peer] of scope.namedPeers.entries()) {
      const normalizedName = normalizeCohortPeerName(peer.name);

      if (includedNames.has(normalizedName)) {
        context.addIssue({
          code: "custom",
          path: ["namedPeers", index, "name"],
          message: `Duplicate named cohort peer: ${peer.name}`
        });
      }

      includedNames.add(normalizedName);
    }

    for (const [index, peer] of scope.excludedPeers.entries()) {
      if (includedNames.has(normalizeCohortPeerName(peer.name))) {
        context.addIssue({
          code: "custom",
          path: ["excludedPeers", index, "name"],
          message:
            `Excluded cohort peer ${peer.name} also appears in namedPeers`
        });
      }
    }
  });

export const peerMarketComparisonWindowDays = 366;

export const isoDateSchema = z
  .string()
  .refine(isValidIsoDate, "Expected a valid ISO calendar date in YYYY-MM-DD format");

export const isoDateTimeSchema = z
  .string()
  .refine(isValidIsoDateTime, "Expected a valid ISO date-time with an explicit offset");

export const sourceClassSchema = z.enum([
  "audited-filing",
  "regulatory-filing",
  "government",
  "legal-record",
  "company-primary",
  "company-secondary",
  "market-data",
  "news",
  "expert-analysis",
  "peer-reviewed",
  "commercial-data",
  "other"
]);

export const epistemicClassSchema = z.enum([
  "observed",
  "extracted",
  "calculated",
  "assumed",
  "inferred",
  "unknown"
]);

export const factMetricSchema = z.enum([
  "company-valuation",
  "transaction-value",
  "employee-count",
  "annual-recurring-revenue",
  "revenue",
  "revenue-growth",
  "ebitda",
  "cash",
  "debt",
  "book-equity",
  "tangible-book-value",
  "net-income",
  "gmv",
  "take-rate",
  "ev-revenue-multiple",
  "ev-arr-multiple",
  "ev-ebitda-multiple",
  "price-book-multiple",
  "price-earnings-multiple",
  "net-asset-value",
  "gross-assets",
  "liabilities",
  "unrisked-npv",
  "probability-of-success"
]);

export const factSubjectRoleSchema = z.enum([
  "target",
  "peer",
  "market"
]);

export const factResearchIntentSchema = z.enum([
  "target-gap",
  "peer-cohort",
  "peer-market-position"
]);

export const decisionModeSchema = z.enum([
  "evidence-ledger",
  "route-selection",
  "valuation-review",
  "full-analysis"
]);

const scalarFactValueSchema = z.union([
  nonEmptyStringSchema,
  z.number(),
  z.boolean()
]);

export const factValueSchema = z.union([
  scalarFactValueSchema,
  z.array(scalarFactValueSchema).min(1)
]);

export const factPeriodSchema = z
  .object({
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    instantDate: isoDateSchema.optional()
  })
  .strict()
  .superRefine((period, context) => {
    if (
      period.startDate === undefined &&
      period.endDate === undefined &&
      period.instantDate === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "At least one period date is required"
      });
    }
  });

export const observedFactSchema = z
  .object({
    id: evidenceIdSchema,
    statement: nonEmptyStringSchema.max(1_000),
    milestone: z.object({
      key: nonEmptyStringSchema.max(100),
      dueDate: isoDateSchema,
      event: z.enum(milestoneEvents)
    }).strict().optional(),
    epistemicClass: epistemicClassSchema,
    metric: factMetricSchema.optional(),
    subjectRole: factSubjectRoleSchema.optional(),
    researchIntent: factResearchIntentSchema.optional(),
    cohortPeerName: cohortPeerNameSchema.optional(),
    value: factValueSchema.optional(),
    unit: nonEmptyStringSchema.max(80).optional(),
    period: factPeriodSchema.optional()
  })
  .strict()
  .superRefine((fact, context) => {
    if (fact.milestone && (
      fact.subjectRole !== "target" || (fact.researchIntent && fact.researchIntent !== "target-gap") ||
      !["observed", "extracted"].includes(fact.epistemicClass) ||
      !fact.period?.instantDate || fact.period.startDate || fact.period.endDate ||
      fact.metric || fact.value !== undefined || fact.unit ||
      (fact.milestone.event === "planned" && fact.period.instantDate > fact.milestone.dueDate)
    )) {
      context.addIssue({
        code: "custom", path: ["milestone"],
        message: "Use a dated, observed or extracted target event without a numeric metric. Plans must predate or coincide with the deadline."
      });
    }

    if (
      fact.cohortPeerName !== undefined &&
      fact.researchIntent !== "peer-cohort"
    ) {
      context.addIssue({
        code: "custom",
        path: ["cohortPeerName"],
        message:
          "cohortPeerName is only valid for peer-cohort research facts"
      });
    }

    if (
      fact.cohortPeerName !== undefined &&
      fact.subjectRole !== "peer" &&
      fact.subjectRole !== "market"
    ) {
      context.addIssue({
        code: "custom",
        path: ["cohortPeerName"],
        message:
          "cohortPeerName requires subjectRole peer or market"
      });
    }
  });

export const documentHashSchema = z
  .object({
    algorithm: z.literal("sha256"),
    value: z.string().regex(/^[a-f0-9]{64}$/u, "Expected a lowercase SHA-256 hex digest"),
    contentType: nonEmptyStringSchema.max(120).optional(),
    byteLength: z.number().int().positive().optional()
  })
  .strict();

export const localCaptureMethodSchema = z.enum([
  "codex-browser",
  "codex-computer-use",
  "direct-download"
]);

export const localCaptureProvenanceSchema = z
  .object({
    capturedAt: isoDateTimeSchema,
    captureMethod: localCaptureMethodSchema
  })
  .strict();

export const evidenceRecordSchema = z
  .object({
    id: evidenceIdSchema,
    sourceUrl: z.url(),
    sourceTitle: nonEmptyStringSchema.max(240),
    retrievedDate: isoDateSchema,
    publishedDate: isoDateSchema.optional(),
    effectiveDate: isoDateSchema.optional(),
    sourceClass: sourceClassSchema,
    epistemicClass: epistemicClassSchema,
    locator: nonEmptyStringSchema.max(160).optional(),
    shortExcerpt: nonEmptyStringSchema.max(1_000),
    observedFacts: z.array(observedFactSchema).min(1),
    documentHash: documentHashSchema.optional(),
    localCapture: localCaptureProvenanceSchema.optional()
  })
  .strict()
  .superRefine((record, context) => {
    if (
      record.localCapture !== undefined &&
      record.documentHash === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["documentHash"],
        message:
          "Local evidence record requires documentHash for hash-bound identity"
      });
    }

    if (
      record.localCapture !== undefined &&
      new Date(
        record.localCapture.capturedAt
      ).toISOString().slice(0, 10) !==
        record.retrievedDate
    ) {
      context.addIssue({
        code: "custom",
        path: ["localCapture", "capturedAt"],
        message:
          "Local capture date must match the evidence retrievedDate"
      });
    }
  });

export const companyIdentifierSchema = z
  .object({
    scheme: z.enum(["company-number", "lei", "isin", "ticker", "tax-id", "other"]),
    value: nonEmptyStringSchema.max(120),
    jurisdiction: nonEmptyStringSchema.max(80).optional()
  })
  .strict();

export const companyIdentitySchema = z
  .object({
    legalName: nonEmptyStringSchema.max(240),
    jurisdiction: nonEmptyStringSchema.max(80),
    identifiers: z.array(companyIdentifierSchema).min(1),
    aliases: z.array(nonEmptyStringSchema.max(240)).optional(),
    identityConfidence: z.enum(["resolved", "ambiguous", "unresolved"])
  })
  .strict();

export const missingInformationSchema = z
  .object({
    id: evidenceIdSchema,
    topic: nonEmptyStringSchema.max(160),
    description: nonEmptyStringSchema.max(1_000),
    consequence: nonEmptyStringSchema.max(1_000),
    requiredFor: z
      .array(
        z.enum([
          "entity-resolution",
          "routing",
          "sufficiency",
          "headline-valuation",
          "enterprise-value",
          "total-equity-value",
          "security-level-fair-value",
          "review",
          "report"
        ])
      )
      .min(1)
  })
  .strict();

export const abstentionSchema = z
  .object({
    reasonCode: nonEmptyStringSchema.max(120),
    explanation: nonEmptyStringSchema.max(1_500),
    missingInformation: z.array(missingInformationSchema).min(1),
    evidenceIds: z.array(evidenceIdSchema)
  })
  .strict();

export const sufficiencyCriterionSchema = z
  .object({
    criterion: nonEmptyStringSchema.max(160),
    status: z.enum(["met", "partial", "missing"]),
    explanation: nonEmptyStringSchema.max(1_000),
    evidenceIds: z.array(evidenceIdSchema)
  })
  .strict();

export const sufficiencySchema = z
  .object({
    status: z.enum(["sufficient", "insufficient"]),
    score: z.number().min(0).max(1),
    criteria: z.array(sufficiencyCriterionSchema).min(1),
    missingInformation: z.array(missingInformationSchema),
    rationale: nonEmptyStringSchema.max(1_500)
  })
  .strict();

export const analysisRouteSchema = z.enum([
  "financial-services",
  "software-saas",
  "marketplace",
  "biotech-rnpv",
  "asset-based",
  "recent-transaction",
  "general-private-company",
  "insufficient-evidence"
]);

export const routeReasonSchema = z
  .object({
    summary: nonEmptyStringSchema.max(1_000),
    evidenceIds: z.array(evidenceIdSchema).min(1)
  })
  .strict();

export const routeCandidateSchema = z
  .object({
    route: analysisRouteSchema,
    status: z.enum(["selected", "rejected", "considered"]),
    score: z.number().min(0).max(1).optional(),
    reasons: z.array(routeReasonSchema).min(1)
  })
  .strict();

export const routeDecisionSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("selected"),
      selectedRoute: analysisRouteSchema,
      selectedReasons: z.array(routeReasonSchema).min(1),
      candidates: z.array(routeCandidateSchema).min(1),
      rejectedRoutes: z.array(routeCandidateSchema)
    })
    .strict(),
  z
    .object({
      status: z.literal("abstained"),
      abstention: abstentionSchema,
      candidates: z.array(routeCandidateSchema)
    })
    .strict()
]);

export const currencyCodeSchema = z.string().regex(/^[A-Z]{3}$/u, "Expected an ISO 4217 currency code");

export const moneyAmountSchema = z
  .object({
    amount: z.number().nonnegative(),
    currency: currencyCodeSchema,
    scale: z.enum(["units", "thousands", "millions", "billions"])
  })
  .strict();

export const moneyRangeSchema = z
  .object({
    low: moneyAmountSchema,
    base: moneyAmountSchema,
    high: moneyAmountSchema
  })
  .strict()
  .superRefine((range, context) => {
    const amounts = [range.low, range.base, range.high];
    const hasMatchingUnits = amounts.every(
      (amount) => amount.currency === range.base.currency && amount.scale === range.base.scale
    );

    if (!hasMatchingUnits) {
      context.addIssue({
        code: "custom",
        message: "Money range amounts must share one currency and scale"
      });
    }

    if (range.low.amount > range.base.amount || range.base.amount > range.high.amount) {
      context.addIssue({
        code: "custom",
        message: "Money range must satisfy low <= base <= high"
      });
    }
  });

export const valuationFieldSchema = z.enum([
  "headline-valuation",
  "enterprise-value",
  "total-equity-value",
  "security-level-fair-value"
]);

export const valuationBasisSchema = z
  .object({
    method: z.enum([
      "recent-secondary-calibration",
      "market-multiple",
      "discounted-cash-flow",
      "risk-adjusted-npv",
      "asset-based",
      "not-applicable"
    ]),
    description: nonEmptyStringSchema.max(1_500),
    evidenceIds: z.array(evidenceIdSchema).min(1),
    assumptions: z.array(nonEmptyStringSchema.max(1_000)),
    limitations: z.array(nonEmptyStringSchema.max(1_000))
  })
  .strict();

export const concludedValuationSchema = z
  .object({
    status: z.literal("concluded"),
    field: valuationFieldSchema,
    range: moneyRangeSchema,
    basis: valuationBasisSchema
  })
  .strict();

export const abstainedValuationSchema = z
  .object({
    status: z.literal("abstained"),
    field: valuationFieldSchema,
    abstention: abstentionSchema
  })
  .strict();

export const valuationConclusionSchema = z.discriminatedUnion("status", [
  concludedValuationSchema,
  abstainedValuationSchema
]);

export const valuationOutputSchema = z
  .object({
    headlineValuation: valuationConclusionSchema,
    enterpriseValue: valuationConclusionSchema,
    totalEquityValue: valuationConclusionSchema,
    securityLevelFairValue: valuationConclusionSchema
  })
  .strict()
  .superRefine((valuation, context) => {
    const expectedFields = {
      headlineValuation: "headline-valuation",
      enterpriseValue: "enterprise-value",
      totalEquityValue: "total-equity-value",
      securityLevelFairValue: "security-level-fair-value"
    } as const;

    for (const [key, expectedField] of Object.entries(expectedFields)) {
      const conclusion = valuation[key as keyof typeof expectedFields];

      if (conclusion.field !== expectedField) {
        context.addIssue({
          code: "custom",
          path: [key, "field"],
          message: `Expected valuation field ${expectedField}`
        });
      }
    }
  });

export const reviewFindingSchema = z
  .object({
    id: evidenceIdSchema,
    severity: z.enum(["pass", "warning", "fail"]),
    category: z.enum([
      "entity",
      "evidence",
      "cutoff",
      "route",
      "calculation",
      "valuation-separation",
      "abstention",
      "report"
    ]),
    message: nonEmptyStringSchema.max(1_000),
    evidenceIds: z.array(evidenceIdSchema),
    missingInformation: z.array(missingInformationSchema)
  })
  .strict();

export const reviewSchema = z
  .object({
    status: z.enum(["passed", "warnings", "failed"]),
    reviewerVersion: nonEmptyStringSchema.max(80),
    findings: z.array(reviewFindingSchema)
  })
  .strict();

export const activeAnswerRouteSchema = z
  .object({
    route: z.enum([
      "financial-services",
      "software-saas",
      "marketplace",
      "biotech-rnpv",
      "asset-based",
      "recent-transaction",
      "general-private-company"
    ]),
    basis: z.enum(["verified", "provisional", "fallback"]),
    rationale: nonEmptyStringSchema.max(1_500),
    evidenceIds: z.array(evidenceIdSchema)
  })
  .strict();

export const peerMarketPositionBasisSchema = z.enum([
  "operating-performance",
  "valuation-transaction",
  "market-multiple"
]);

export const peerMarketPositionLabelSchema = z.enum([
  "below-observed-range",
  "within-observed-range",
  "above-observed-range",
  "position-unresolved"
]);

const peerMarketPositionRouteSchema = z.enum([
  "financial-services",
  "software-saas",
  "marketplace",
  "biotech-rnpv",
  "asset-based",
  "general-private-company"
]);

const peerMarketObservationSchema = z
  .object({
    basis: peerMarketPositionBasisSchema,
    metric: factMetricSchema,
    subjectRole: z.enum(["peer", "market"]),
    value: z.number(),
    unit: nonEmptyStringSchema.max(80).optional(),
    normalizedValue: z.number(),
    normalizedUnit: nonEmptyStringSchema.max(80).optional(),
    comparisonQualifier: nonEmptyStringSchema.max(80).optional(),
    evidenceId: evidenceIdSchema,
    factId: evidenceIdSchema,
    sourceKey: nonEmptyStringSchema.max(1_000),
    publishedDate: isoDateSchema,
    referenceDate: isoDateSchema
  })
  .strict();

const peerMarketTargetObservationSchema = z
  .object({
    metric: factMetricSchema,
    value: z.number(),
    unit: nonEmptyStringSchema.max(80).optional(),
    normalizedValue: z.number(),
    normalizedUnit: nonEmptyStringSchema.max(80).optional(),
    comparisonQualifier: nonEmptyStringSchema.max(80).optional(),
    evidenceIds: z.array(evidenceIdSchema).min(1),
    factIds: z.array(evidenceIdSchema).min(1),
    referenceDate: isoDateSchema
  })
  .strict();

const peerMarketMetricAssessmentSchema = z
  .object({
    basis: peerMarketPositionBasisSchema,
    metric: factMetricSchema,
    normalizedUnit: nonEmptyStringSchema.max(80).optional(),
    comparisonQualifier: nonEmptyStringSchema.max(80).optional(),
    observedRange: z
      .object({
        low: z.number(),
        high: z.number()
      })
      .strict()
      .refine(
        (range) => range.low <= range.high,
        "Peer observed range must satisfy low <= high"
      ),
    observationCount: z.number().int().positive(),
    sourceCount: z.number().int().positive(),
    evidenceIds: z.array(evidenceIdSchema).min(1),
    factIds: z.array(evidenceIdSchema).min(1),
    target: peerMarketTargetObservationSchema.optional(),
    position: peerMarketPositionLabelSchema
  })
  .strict();

const peerDefinitionSensitiveMetrics = new Set<string>([
  "revenue-growth",
  "revenue",
  "ebitda",
  "net-income",
  "gmv",
  "company-valuation",
  "transaction-value",
  "unrisked-npv",
  "probability-of-success",
  "ev-revenue-multiple",
  "ev-arr-multiple",
  "ev-ebitda-multiple",
  "price-book-multiple",
  "price-earnings-multiple"
]);

const peerCanonicalBasisByMetric: Partial<
  Record<
    z.infer<typeof factMetricSchema>,
    z.infer<typeof peerMarketPositionBasisSchema>
  >
> = {
  "employee-count": "operating-performance",
  "annual-recurring-revenue": "operating-performance",
  revenue: "operating-performance",
  "revenue-growth": "operating-performance",
  ebitda: "operating-performance",
  "book-equity": "operating-performance",
  "tangible-book-value": "operating-performance",
  "net-income": "operating-performance",
  gmv: "operating-performance",
  "take-rate": "operating-performance",
  "net-asset-value": "operating-performance",
  "gross-assets": "operating-performance",
  "unrisked-npv": "operating-performance",
  "probability-of-success": "operating-performance",
  "company-valuation": "valuation-transaction",
  "transaction-value": "valuation-transaction",
  "ev-revenue-multiple": "market-multiple",
  "ev-arr-multiple": "market-multiple",
  "ev-ebitda-multiple": "market-multiple",
  "price-book-multiple": "market-multiple",
  "price-earnings-multiple": "market-multiple"
};

export const peerMarketPositionSchema = z
  .object({
    status: z.enum(["sufficient", "insufficient"]),
    route: peerMarketPositionRouteSchema,
    sourceCount: z.number().int().nonnegative(),
    basisCount: z.number().int().min(0).max(3),
    coveredBases: z.array(peerMarketPositionBasisSchema).max(3),
    missingBases: z.array(peerMarketPositionBasisSchema).max(3),
    evidenceIds: z.array(evidenceIdSchema),
    observations: z.array(peerMarketObservationSchema),
    metricAssessments: z.array(peerMarketMetricAssessmentSchema),
    rationale: nonEmptyStringSchema.max(1_500)
  })
  .strict()
  .superRefine((assessment, context) => {
    const coveredBases = new Set(assessment.coveredBases);
    const missingBases = new Set(assessment.missingBases);
    const observedSources = new Set(
      assessment.observations.map((observation) => observation.sourceKey)
    );
    const observedBases = new Set(
      assessment.observations.map((observation) => observation.basis)
    );
    const observedEvidenceIds = new Set(
      assessment.observations.map((observation) => observation.evidenceId)
    );
    const expectedStatus =
      observedSources.size >= 3 && observedBases.size >= 2
        ? "sufficient"
        : "insufficient";

    for (
      const [observationIndex, observation] of
      assessment.observations.entries()
    ) {
      if (
        peerCanonicalBasisByMetric[observation.metric] !==
        observation.basis
      ) {
        context.addIssue({
          code: "custom",
          path: ["observations", observationIndex, "basis"],
          message:
            "Peer observation basis must match the metric's canonical comparison basis"
        });
      }
    }

    if (
      assessment.basisCount !== observedBases.size ||
      assessment.basisCount !== coveredBases.size ||
      coveredBases.size !== assessment.coveredBases.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["basisCount"],
        message: "Peer basisCount must equal the number of unique covered bases"
      });
    }

    if (
      observedBases.size !== coveredBases.size ||
      [...observedBases].some((basis) => !coveredBases.has(basis))
    ) {
      context.addIssue({
        code: "custom",
        path: ["coveredBases"],
        message:
          "Peer coveredBases must equal the bases represented by observations"
      });
    }

    if (assessment.sourceCount !== observedSources.size) {
      context.addIssue({
        code: "custom",
        path: ["sourceCount"],
        message:
          "Peer sourceCount must equal unique observation source keys"
      });
    }

    const declaredEvidenceIds = new Set(assessment.evidenceIds);

    if (
      declaredEvidenceIds.size !== assessment.evidenceIds.length ||
      declaredEvidenceIds.size !== observedEvidenceIds.size ||
      [...observedEvidenceIds].some(
        (evidenceId) => !declaredEvidenceIds.has(evidenceId)
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["evidenceIds"],
        message:
          "Peer evidenceIds must be unique and equal observation evidence IDs"
      });
    }

    if (
      missingBases.size !== assessment.missingBases.length ||
      [...coveredBases].some((basis) => missingBases.has(basis)) ||
      coveredBases.size + missingBases.size !== 3
    ) {
      context.addIssue({
        code: "custom",
        path: ["missingBases"],
        message:
          "Covered and missing peer bases must be unique, disjoint, and exhaustive"
      });
    }

    const observationGroupKeys = new Set(
      assessment.observations.map((observation) =>
        [
          observation.basis,
          observation.metric,
          observation.normalizedUnit ?? "",
          observation.comparisonQualifier ?? ""
        ].join("\n")
      )
    );
    const assessmentGroupKeys = new Set<string>();

    for (
      const [assessmentIndex, metricAssessment] of
      assessment.metricAssessments.entries()
    ) {
      if (
        peerCanonicalBasisByMetric[metricAssessment.metric] !==
        metricAssessment.basis
      ) {
        context.addIssue({
          code: "custom",
          path: [
            "metricAssessments",
            assessmentIndex,
            "basis"
          ],
          message:
            "Peer metric-assessment basis must match the metric's canonical comparison basis"
        });
      }

      const groupKey = [
        metricAssessment.basis,
        metricAssessment.metric,
        metricAssessment.normalizedUnit ?? "",
        metricAssessment.comparisonQualifier ?? ""
      ].join("\n");
      const group = assessment.observations.filter(
        (observation) =>
          observation.basis === metricAssessment.basis &&
          observation.metric === metricAssessment.metric &&
          observation.normalizedUnit ===
            metricAssessment.normalizedUnit &&
          observation.comparisonQualifier ===
            metricAssessment.comparisonQualifier
      );
      const groupSources = new Set(
        group.map((observation) => observation.sourceKey)
      );
      const groupEvidenceIds = new Set(
        group.map((observation) => observation.evidenceId)
      );
      const groupFactIds = new Set(
        group.map((observation) => observation.factId)
      );
      const groupValues = group.map(
        (observation) => observation.normalizedValue
      );
      const declaredGroupEvidenceIds = new Set(
        metricAssessment.evidenceIds
      );
      const declaredGroupFactIds = new Set(metricAssessment.factIds);

      assessmentGroupKeys.add(groupKey);

      if (
        group.length === 0 ||
        metricAssessment.observationCount !== group.length ||
        metricAssessment.sourceCount !== groupSources.size ||
        Math.min(...groupValues) !== metricAssessment.observedRange.low ||
        Math.max(...groupValues) !== metricAssessment.observedRange.high ||
        declaredGroupEvidenceIds.size !==
          metricAssessment.evidenceIds.length ||
        declaredGroupEvidenceIds.size !== groupEvidenceIds.size ||
        [...groupEvidenceIds].some(
          (evidenceId) => !declaredGroupEvidenceIds.has(evidenceId)
        ) ||
        declaredGroupFactIds.size !== metricAssessment.factIds.length ||
        declaredGroupFactIds.size !== groupFactIds.size ||
        [...groupFactIds].some(
          (factId) => !declaredGroupFactIds.has(factId)
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["metricAssessments", assessmentIndex],
          message:
            "Peer metric assessment must be derived exactly from its observation group"
        });
      }

      const target = metricAssessment.target;
      const targetMetricMatches =
        target === undefined ||
        target.metric === metricAssessment.metric;

      if (!targetMetricMatches) {
        context.addIssue({
          code: "custom",
          path: [
            "metricAssessments",
            assessmentIndex,
            "target",
            "metric"
          ],
          message:
            "Peer target metric must equal the metric assessment metric"
        });
      }

      const expectedResolvedPosition =
        target === undefined
          ? undefined
          : target.normalizedValue <
              metricAssessment.observedRange.low
            ? "below-observed-range"
            : target.normalizedValue >
                metricAssessment.observedRange.high
              ? "above-observed-range"
              : "within-observed-range";
      const positionCannotResolve =
        target === undefined ||
        metricAssessment.sourceCount < 2 ||
        metricAssessment.normalizedUnit === undefined ||
        !targetMetricMatches ||
        target.normalizedUnit !== metricAssessment.normalizedUnit ||
        target.comparisonQualifier !==
          metricAssessment.comparisonQualifier ||
        (
          peerDefinitionSensitiveMetrics.has(
            metricAssessment.metric
          ) &&
          metricAssessment.comparisonQualifier === undefined
        ) ||
        !peerTargetDatesAreComparable(
          target,
          group
        );

      if (
        (
          positionCannotResolve &&
          metricAssessment.position !== "position-unresolved"
        ) ||
        (
          metricAssessment.position !== "position-unresolved" &&
          metricAssessment.position !== expectedResolvedPosition
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["metricAssessments", assessmentIndex, "position"],
          message:
            "Peer position must match the compatible target value and observed range"
        });
      }
    }

    if (
      assessmentGroupKeys.size !==
        assessment.metricAssessments.length ||
      assessmentGroupKeys.size !== observationGroupKeys.size ||
      [...observationGroupKeys].some(
        (groupKey) => !assessmentGroupKeys.has(groupKey)
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["metricAssessments"],
        message:
          "Peer metric assessments must cover each unique observation group exactly once"
      });
    }

    if (assessment.status !== expectedStatus) {
      context.addIssue({
        code: "custom",
        path: ["status"],
        message:
          "Peer market-position status must require three sources and two bases"
      });
    }
  });

function peerTargetDatesAreComparable(
  target: z.infer<typeof peerMarketTargetObservationSchema>,
  observations: readonly z.infer<typeof peerMarketObservationSchema>[]
): boolean {
  const targetDate = Date.parse(`${target.referenceDate}T00:00:00Z`);
  const maximumGapInDays = peerMarketComparisonWindowDays;

  return (
    Number.isFinite(targetDate) &&
    observations.every((observation) => {
      const observationDate = Date.parse(
        `${observation.referenceDate}T00:00:00Z`
      );

      return (
        Number.isFinite(observationDate) &&
        Math.abs(observationDate - targetDate) / 86_400_000 <=
          maximumGapInDays
      );
    })
  );
}

function refinePeerMarketPositionMeasurementCutoff(
  document: {
    measurementDate: string;
    peerMarketPosition: z.infer<typeof peerMarketPositionSchema>;
  },
  context: z.RefinementCtx
): void {
  for (
    const [observationIndex, observation] of
    document.peerMarketPosition.observations.entries()
  ) {
    if (observation.publishedDate > document.measurementDate) {
      context.addIssue({
        code: "custom",
        path: [
          "peerMarketPosition",
          "observations",
          observationIndex,
          "publishedDate"
        ],
        message:
          "Peer observation publishedDate must not postdate the measurement date"
      });
    }

    if (observation.referenceDate > document.measurementDate) {
      context.addIssue({
        code: "custom",
        path: [
          "peerMarketPosition",
          "observations",
          observationIndex,
          "referenceDate"
        ],
        message:
          "Peer observation referenceDate must not postdate the measurement date"
      });
    }
  }

  for (
    const [assessmentIndex, assessment] of
    document.peerMarketPosition.metricAssessments.entries()
  ) {
    if (
      assessment.target !== undefined &&
      assessment.target.referenceDate > document.measurementDate
    ) {
      context.addIssue({
        code: "custom",
        path: [
          "peerMarketPosition",
          "metricAssessments",
          assessmentIndex,
          "target",
          "referenceDate"
        ],
        message:
          "Peer target referenceDate must not postdate the measurement date"
      });
    }
  }
}

function peerMarketPositionRequiresGap(
  assessment: z.infer<typeof peerMarketPositionSchema>
): boolean {
  return !(
    assessment.status === "sufficient" &&
    assessment.metricAssessments.some(
      (metric) => metric.position !== "position-unresolved"
    )
  );
}

function hasPeerMarketPositionGap(
  missingInformation: readonly z.infer<
    typeof missingInformationSchema
  >[]
): boolean {
  return missingInformation.some(
    (missing) => missing.id === "missing-peer-market-position"
  );
}

export const activeAnswerPolicyVersion =
  "trace-active-answer-policy-2026-12-19-v4" as const;
export const activeAnswerPolicyVersionSchema = z.enum([
  "trace-active-answer-policy-2026-07-29-v2",
  "trace-active-answer-policy-2026-07-30-v3",
  activeAnswerPolicyVersion
]);

const activeAnswerSourceReferenceSchema = z
  .object({
    id: evidenceIdSchema,
    title: nonEmptyStringSchema.max(240),
    url: z.url(),
    publishedDate: isoDateSchema,
    asOfDescription: nonEmptyStringSchema.max(500)
  })
  .strict();

const activeAnswerRangeConclusionSchema = z
  .object({
    support: z.enum([
      "verified-range",
      "provisional-range",
      "cohort-range"
    ]),
    field: valuationFieldSchema,
    statement: nonEmptyStringSchema.max(2_000),
    range: moneyRangeSchema,
    method: z.union([
      valuationBasisSchema.shape.method,
      z.literal("cohort-prior")
    ]),
    evidenceIds: z.array(evidenceIdSchema),
    sourceReferences: z.array(activeAnswerSourceReferenceSchema),
    cohort: z
      .object({
        industryRoute: activeAnswerRouteSchema.shape.route,
        inferredStage: z.enum([
          "pre-seed",
          "seed",
          "series-a",
          "series-b",
          "series-c",
          "series-d-plus",
          "unknown"
        ]),
        anchorCount: z.number().int().positive(),
        financingBasis: z.enum(["pre-money", "post-money", "secondary", "unspecified"]).optional(),
        omissionTest: z.object({
          lowBase: moneyAmountSchema, highBase: moneyAmountSchema
        }).strict().optional(),
        comparisonDimensions: z.array(
          z.enum([
            "industry",
            "funding-stage",
            "scale",
            "geography",
            "broad-market"
          ])
        ).min(1),
        members: z.array(
          z
            .object({
              label: nonEmptyStringSchema.max(240),
              peerName: cohortPeerNameSchema.optional(),
              value: moneyAmountSchema,
              evidenceId: evidenceIdSchema.optional(),
              factId: evidenceIdSchema.optional(),
              sourceReferenceId: evidenceIdSchema.optional(),
              sourceQuality: z.enum(["high", "medium", "low"]),
              similarityScore: z.number().min(0).max(1)
            })
            .strict()
        ).min(1),
        rangePolicy: nonEmptyStringSchema.max(1_000)
      })
      .strict()
      .optional(),
    assumptions: z.array(nonEmptyStringSchema.max(1_000)),
    limitations: z.array(nonEmptyStringSchema.max(1_000))
  })
  .strict()
  .superRefine((conclusion, context) => {
    const isCohortRange = conclusion.support === "cohort-range";

    if (
      isCohortRange &&
      conclusion.cohort === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["cohort"],
        message: "A cohort range requires cohort metadata"
      });
    }

    if (
      !isCohortRange &&
      conclusion.cohort !== undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["cohort"],
        message: "Only a cohort range may include cohort metadata"
      });
    }

    if (
      !isCohortRange &&
      conclusion.evidenceIds.length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["evidenceIds"],
        message: "A non-cohort range requires ledger evidence"
      });
    }

    if (isCohortRange !== (conclusion.method === "cohort-prior")) {
      context.addIssue({
        code: "custom",
        path: ["method"],
        message:
          "Cohort-range support and the cohort-prior method must be used together"
      });
    }

    if (conclusion.cohort === undefined) {
      return;
    }

    if (conclusion.field !== "headline-valuation") {
      context.addIssue({
        code: "custom",
        path: ["field"],
        message:
          "A cohort prior may only support the headline-valuation field"
      });
    }

    if (conclusion.cohort.anchorCount !== conclusion.cohort.members.length) {
      context.addIssue({
        code: "custom",
        path: ["cohort", "anchorCount"],
        message: "Cohort anchor count must equal the number of members"
      });
    }

    const sourceReferenceIds = new Set(
      conclusion.sourceReferences.map((source) => source.id)
    );
    const normalizedLabels = new Set<string>();

    for (const [index, member] of conclusion.cohort.members.entries()) {
      const hasLedgerProvenance =
        member.evidenceId !== undefined && member.factId !== undefined;
      const hasSourceProvenance = member.sourceReferenceId !== undefined;

      if (hasLedgerProvenance === hasSourceProvenance) {
        context.addIssue({
          code: "custom",
          path: ["cohort", "members", index],
          message:
            "Each cohort member requires exactly one ledger or source-reference provenance"
        });
      }

      if (
        member.sourceReferenceId !== undefined &&
        !sourceReferenceIds.has(member.sourceReferenceId)
      ) {
        context.addIssue({
          code: "custom",
          path: ["cohort", "members", index, "sourceReferenceId"],
          message: "Cohort member references an unknown source reference"
        });
      }

      const normalizedLabel = member.label
        .normalize("NFKC")
        .toLowerCase()
        .replace(/\s+/gu, " ")
        .trim();

      if (normalizedLabels.has(normalizedLabel)) {
        context.addIssue({
          code: "custom",
          path: ["cohort", "members", index, "label"],
          message: "Cohort member labels must be unique"
        });
      }

      normalizedLabels.add(normalizedLabel);
    }

    if (
      conclusion.evidenceIds.length === 0 &&
      conclusion.sourceReferences.length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceReferences"],
        message: "A cohort range requires ledger or external provenance"
      });
    }
  });

const activeAnswerQualitativeConclusionSchema = z
  .object({
    support: z.literal("qualitative"),
    field: valuationFieldSchema,
    statement: nonEmptyStringSchema.max(2_000),
    evidenceIds: z.array(evidenceIdSchema),
    sourceReferences: z.array(activeAnswerSourceReferenceSchema),
    assumptions: z.array(nonEmptyStringSchema.max(1_000)),
    limitations: z.array(nonEmptyStringSchema.max(1_000))
  })
  .strict();

export const activeAnswerConclusionSchema = z.discriminatedUnion("support", [
  activeAnswerRangeConclusionSchema,
  activeAnswerQualitativeConclusionSchema
]);

export const activeAnswerValidationWarningSchema = z
  .object({
    stage: z.enum(["strict-runtime", "active-answer"]),
    findingId: evidenceIdSchema,
    severity: z.enum(["warning", "fail"]),
    category: reviewFindingSchema.shape.category,
    message: nonEmptyStringSchema.max(1_000),
    evidenceIds: z.array(evidenceIdSchema),
    missingInformation: z.array(missingInformationSchema)
  })
  .strict();

export const analystReviewSchema = z.object({
  approach: z.enum(["operating-method", "transaction-calibration", "peer-context", "milestones", "evidence-recovery"]),
  reasoning: nonEmptyStringSchema,
  challenge: nonEmptyStringSchema,
  nextSteps: z.array(nonEmptyStringSchema).min(1),
  milestones: z.array(z.object({
    key: nonEmptyStringSchema,
    dueDate: isoDateSchema,
    status: z.enum(milestoneStatuses),
    events: z.array(z.object({
      date: isoDateSchema, event: z.enum(milestoneEvents), statement: nonEmptyStringSchema,
      evidenceId: evidenceIdSchema, factId: evidenceIdSchema
    }).strict()).min(1)
  }).strict()),
  financingReferences: z.array(z.object({
    referenceDate: isoDateSchema,
    basis: z.enum(["pre-money", "post-money", "secondary", "unspecified", "mixed"]),
    amount: moneyAmountSchema, evidenceId: evidenceIdSchema, factId: evidenceIdSchema
  }).strict())
}).strict();

export type AnalystReview = z.infer<typeof analystReviewSchema>;

export const activeAnswerSchema = z
  .object({
    schemaVersion: z.literal("trace.answer.v2"),
    policyVersion: activeAnswerPolicyVersionSchema,
    company: companyIdentitySchema,
    measurementDate: isoDateSchema,
    status: z.literal("answered"),
    mode: z.enum(["supported", "best-effort"]),
    route: activeAnswerRouteSchema,
    peerMarketPosition: peerMarketPositionSchema,
    conclusions: z.array(activeAnswerConclusionSchema).length(4),
    analystReview: analystReviewSchema.optional(),
    confidence: z
      .object({
        level: z.enum(["high", "medium", "low"]),
        evidenceCoverageScore: z.number().min(0).max(1),
        rationale: z.array(nonEmptyStringSchema.max(1_000)).min(1)
      })
      .strict(),
    assumptions: z.array(nonEmptyStringSchema.max(1_000)),
    unresolvedValidationWarnings: z.array(
      activeAnswerValidationWarningSchema
    ),
    missingInformation: z.array(missingInformationSchema)
  })
  .strict()
  .superRefine((answer, context) => {
    const review = answer.analystReview;
    if (answer.policyVersion === activeAnswerPolicyVersion && !review) {
      context.addIssue({ code: "custom", path: ["analystReview"], message: "Analyst review required" });
    }
    if (review && (review.financingReferences.some((ref) => ref.referenceDate > answer.measurementDate) ||
      review.milestones.some((item) => item.events.some((event) => event.date > answer.measurementDate)))) {
      context.addIssue({ code: "custom", path: ["analystReview"], message: "Post-cutoff review evidence" });
    }
    if (review?.milestones.some((item) => milestoneStatus(item, answer.measurementDate) !== item.status ||
      item.events.some((event) => event.event === "planned" && event.date > item.dueDate))) {
      context.addIssue({ code: "custom", path: ["analystReview", "milestones"], message: "Inconsistent milestone timeline" });
    }
    if (review?.milestones.some(requiresReassessment) &&
        (answer.mode !== "best-effort" || answer.confidence.level !== "low" ||
          !answer.unresolvedValidationWarnings.some((warning) => warning.findingId === "milestone-reassessment"))) {
      context.addIssue({ code: "custom", path: ["analystReview"], message: "Milestone exceptions require reassessment and low confidence" });
    }

    const expectedFields = [
      "headline-valuation",
      "enterprise-value",
      "total-equity-value",
      "security-level-fair-value"
    ] as const;

    for (const [index, expectedField] of expectedFields.entries()) {
      if (answer.conclusions[index]?.field !== expectedField) {
        context.addIssue({
          code: "custom",
          path: ["conclusions", index, "field"],
          message: `Expected active-answer field ${expectedField}`
        });
      }
    }

    for (const [conclusionIndex, conclusion] of answer.conclusions.entries()) {
      for (const [sourceIndex, source] of conclusion.sourceReferences.entries()) {
        if (source.publishedDate > answer.measurementDate) {
          context.addIssue({
            code: "custom",
            path: [
              "conclusions",
              conclusionIndex,
              "sourceReferences",
              sourceIndex,
              "publishedDate"
            ],
            message:
              "Active-answer source references must not postdate the measurement date"
          });
        }
      }
    }

    const requiresPeerGap = peerMarketPositionRequiresGap(
      answer.peerMarketPosition
    );
    const peerWarnings =
      answer.unresolvedValidationWarnings.filter(
        (warning) =>
          warning.findingId === "review-peer-market-position"
      );
    const hasValidPeerWarning = peerWarnings.some(
      (warning) =>
        warning.severity === "warning" &&
        hasPeerMarketPositionGap(warning.missingInformation)
    );

    if (
      (requiresPeerGap && !hasValidPeerWarning) ||
      (!requiresPeerGap && peerWarnings.length > 0)
    ) {
      context.addIssue({
        code: "custom",
        path: ["unresolvedValidationWarnings"],
        message: requiresPeerGap
          ? "An unresolved peer market position requires its reviewer warning and missing-information gap"
          : "A resolved peer market position must not retain its reviewer warning"
      });
    }

    const answerHasPeerGap = hasPeerMarketPositionGap(
      answer.missingInformation
    );

    if (requiresPeerGap !== answerHasPeerGap) {
      context.addIssue({
        code: "custom",
        path: ["missingInformation"],
        message: requiresPeerGap
          ? "An unresolved peer market position requires missing-peer-market-position"
          : "A resolved peer market position must not retain missing-peer-market-position"
      });
    }
  })
  .superRefine(refinePeerMarketPositionMeasurementCutoff);

export const runMetadataSchema = z
  .object({
    runId: nonEmptyStringSchema.max(160),
    runtimeVersion: nonEmptyStringSchema.max(80),
    command: nonEmptyStringSchema.max(240),
    measurementDate: isoDateSchema,
    startedAt: isoDateTimeSchema,
    completedAt: isoDateTimeSchema.optional(),
    durationMs: z.number().nonnegative().optional(),
    inputPath: nonEmptyStringSchema.max(500).optional(),
    outputDirectory: nonEmptyStringSchema.max(500).optional(),
    warnings: z.array(nonEmptyStringSchema.max(1_000))
  })
  .strict();

export const reportSectionsSchema = z
  .object({
    facts: z.array(nonEmptyStringSchema.max(1_000)),
    inferences: z.array(nonEmptyStringSchema.max(1_000)),
    conflicts: z.array(nonEmptyStringSchema.max(1_000)),
    limitations: z.array(nonEmptyStringSchema.max(1_000)),
    counterarguments: z.array(nonEmptyStringSchema.max(1_000)),
    missingInformation: z.array(missingInformationSchema),
    nextDiligenceQuestions: z.array(nonEmptyStringSchema.max(1_000))
  })
  .strict();

export const reportSchema = z
  .object({
    schemaVersion: z.literal("trace.report.v2"),
    company: companyIdentitySchema,
    measurementDate: isoDateSchema,
    decisionMode: decisionModeSchema,
    evidence: z.array(evidenceRecordSchema),
    sufficiency: sufficiencySchema,
    route: routeDecisionSchema,
    valuation: valuationOutputSchema,
    peerMarketPosition: peerMarketPositionSchema,
    review: reviewSchema,
    sections: reportSectionsSchema,
    run: runMetadataSchema
  })
  .strict()
  .superRefine(refinePeerMarketPositionMeasurementCutoff)
  .superRefine((report, context) => {
    const expectedReviewStatus =
      report.review.findings.some(
        (finding) => finding.severity === "fail"
      )
        ? "failed"
        : report.review.findings.some(
              (finding) => finding.severity === "warning"
            )
          ? "warnings"
          : "passed";

    if (report.review.status !== expectedReviewStatus) {
      context.addIssue({
        code: "custom",
        path: ["review", "status"],
        message:
          "Report review status must be derived from finding severities"
      });
    }

    const requiresPeerGap = peerMarketPositionRequiresGap(
      report.peerMarketPosition
    );
    const peerFinding = report.review.findings.find(
      (finding) =>
        finding.id === "review-peer-market-position"
    );
    const hasValidPeerFinding =
      peerFinding !== undefined &&
      (
        requiresPeerGap
          ? (
              peerFinding.severity === "warning" &&
              hasPeerMarketPositionGap(
                peerFinding.missingInformation
              )
            )
          : (
              peerFinding.severity === "pass" &&
              !hasPeerMarketPositionGap(
                peerFinding.missingInformation
              )
            )
      );

    if (!hasValidPeerFinding) {
      context.addIssue({
        code: "custom",
        path: ["review", "findings"],
        message: requiresPeerGap
          ? "An unresolved peer market position requires the reviewer warning and missing-information gap"
          : "A resolved peer market position requires a passing peer reviewer finding without the gap"
      });
    }

    const sectionsHavePeerGap = hasPeerMarketPositionGap(
      report.sections.missingInformation
    );

    if (requiresPeerGap !== sectionsHavePeerGap) {
      context.addIssue({
        code: "custom",
        path: ["sections", "missingInformation"],
        message: requiresPeerGap
          ? "An unresolved peer market position requires missing-peer-market-position in report sections"
          : "A resolved peer market position must not retain missing-peer-market-position in report sections"
      });
    }
  });

export const executionLogSchema = z
  .object({
    schemaVersion: z.literal("trace.execution-log.v1"),
    runId: nonEmptyStringSchema.max(160),
    runtimeVersion: nonEmptyStringSchema.max(80),
    measurementDate: isoDateSchema,
    inputPath: nonEmptyStringSchema.max(500),
    outputPaths: z
      .object({
        jsonReport: nonEmptyStringSchema.max(500),
        markdownReport: nonEmptyStringSchema.max(500),
        executionLog: nonEmptyStringSchema.max(500),
        activeAnswerJson: nonEmptyStringSchema.max(500).optional(),
        activeAnswerMarkdown: nonEmptyStringSchema.max(500).optional()
      })
      .strict(),
    startedAt: isoDateTimeSchema,
    completedAt: isoDateTimeSchema,
    durationMs: z.number().nonnegative(),
    validationWarnings: z.array(nonEmptyStringSchema.max(1_000)),
    reviewerFindings: z.array(reviewFindingSchema),
    deterministicIdentifiers: z
      .object({
        evidenceLedgerHash: nonEmptyStringSchema.max(80),
        runtimeResultHash: nonEmptyStringSchema.max(80),
        activeAnswerHash: nonEmptyStringSchema.max(80).optional()
      })
      .strict()
  })
  .strict();

export type IsoDate = z.infer<typeof isoDateSchema>;
export type IsoDateTime = z.infer<typeof isoDateTimeSchema>;
export type SourceClass = z.infer<typeof sourceClassSchema>;
export type EpistemicClass = z.infer<typeof epistemicClassSchema>;
export type FactMetric = z.infer<typeof factMetricSchema>;
export type FactSubjectRole = z.infer<typeof factSubjectRoleSchema>;
export type FactResearchIntent = z.infer<typeof factResearchIntentSchema>;
export type CohortComparable = z.infer<typeof cohortComparableSchema>;
export type CohortScope = z.infer<typeof cohortScopeSchema>;
export type DecisionMode = z.infer<typeof decisionModeSchema>;
export type FactValue = z.infer<typeof factValueSchema>;
export type FactPeriod = z.infer<typeof factPeriodSchema>;
export type ObservedFact = z.infer<typeof observedFactSchema>;
export type DocumentHash = z.infer<typeof documentHashSchema>;
export type LocalCaptureMethod = z.infer<
  typeof localCaptureMethodSchema
>;
export type LocalCaptureProvenance = z.infer<
  typeof localCaptureProvenanceSchema
>;
export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;
export type CompanyIdentifier = z.infer<typeof companyIdentifierSchema>;
export type CompanyIdentity = z.infer<typeof companyIdentitySchema>;
export type MissingInformation = z.infer<typeof missingInformationSchema>;
export type Abstention = z.infer<typeof abstentionSchema>;
export type SufficiencyCriterion = z.infer<typeof sufficiencyCriterionSchema>;
export type Sufficiency = z.infer<typeof sufficiencySchema>;
export type AnalysisRoute = z.infer<typeof analysisRouteSchema>;
export type RouteReason = z.infer<typeof routeReasonSchema>;
export type RouteCandidate = z.infer<typeof routeCandidateSchema>;
export type RouteDecision = z.infer<typeof routeDecisionSchema>;
export type CurrencyCode = z.infer<typeof currencyCodeSchema>;
export type MoneyAmount = z.infer<typeof moneyAmountSchema>;
export type MoneyRange = z.infer<typeof moneyRangeSchema>;
export type ValuationField = z.infer<typeof valuationFieldSchema>;
export type ValuationBasis = z.infer<typeof valuationBasisSchema>;
export type ConcludedValuation = z.infer<typeof concludedValuationSchema>;
export type AbstainedValuation = z.infer<typeof abstainedValuationSchema>;
export type ValuationConclusion = z.infer<typeof valuationConclusionSchema>;
export type ValuationOutput = z.infer<typeof valuationOutputSchema>;
export type ReviewFinding = z.infer<typeof reviewFindingSchema>;
export type Review = z.infer<typeof reviewSchema>;
export type ActiveAnswerRoute = z.infer<typeof activeAnswerRouteSchema>;
export type PeerMarketPositionBasis = z.infer<
  typeof peerMarketPositionBasisSchema
>;
export type PeerMarketPositionLabel = z.infer<
  typeof peerMarketPositionLabelSchema
>;
export type PeerMarketPosition = z.infer<
  typeof peerMarketPositionSchema
>;
export type ActiveAnswerConclusion = z.infer<
  typeof activeAnswerConclusionSchema
>;
export type ActiveAnswerValidationWarning = z.infer<
  typeof activeAnswerValidationWarningSchema
>;
export type ActiveAnswer = z.infer<typeof activeAnswerSchema>;
export type RunMetadata = z.infer<typeof runMetadataSchema>;

function normalizeCohortPeerName(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function uniqueSortedStrings(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0
  );
}
export type ReportSections = z.infer<typeof reportSectionsSchema>;
export type Report = z.infer<typeof reportSchema>;
export type ExecutionLog = z.infer<typeof executionLogSchema>;
