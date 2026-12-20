import {
  activeAnswerPolicyVersion,
  activeAnswerSchema
} from "../domain/schemas.js";
import type {
  ActiveAnswer,
  ActiveAnswerConclusion,
  ActiveAnswerRoute,
  ActiveAnswerValidationWarning,
  MissingInformation,
  MoneyAmount,
  MoneyRange,
  Review,
  ValuationConclusion,
  ValuationField,
  ValuationOutput
} from "../domain/schemas.js";
import type { EvidenceLedger } from "../providers/evidence-bundle.js";
import {
  renderPeerMarketPositionMarkdown
} from "../reports/peer-market-position.js";
import {
  buildCohortPriorConclusion
} from "../runtime/cohort-prior.js";
import type {
  ReportRuntimeResult
} from "../runtime/contracts.js";
import {
  reviewRuntimeResult
} from "../runtime/reviewer.js";
import {
  valueWithRoutePlugin
} from "../runtime/routes/registry.js";
import {
  inferResearchRouteHint,
  selectBestEffortAnalysisRoute
} from "../runtime/routing.js";
import {
  valuationConclusions
} from "../runtime/valuation.js";

import { buildAnalystReview } from "./analyst-review.js";
import { requiresReassessment } from "../domain/milestones.js";

export function composeActiveAnswer(
  analysis: ReportRuntimeResult
): ActiveAnswer {
  const projection = answerProjection(analysis);
  const answerReview = projection.answerReview;
  const rangeIntegrityPassed = canExposeNumericRanges(
    answerReview,
    projection.route.basis !== "verified"
  );
  let conclusions = valuationConclusions(projection.valuation).map(
    (conclusion) =>
      projectConclusion(
        conclusion,
        projection.route,
        rangeIntegrityPassed
      )
  );
  const cohortRoute = cohortRouteForAnswer(
    projection.route.route,
    analysis.ledger
  );
  const cohortConclusion =
    analysis.sufficiency.status === "insufficient" ||
    !conclusions.some((conclusion) => conclusion.support !== "qualitative")
      ? buildCohortPriorConclusion(analysis.ledger, cohortRoute)
      : undefined;

  if (
    cohortConclusion !== undefined &&
    cohortConclusion.support === "cohort-range" &&
    (
      analysis.sufficiency.status === "insufficient" ||
      conclusions[0]?.support === "qualitative"
    )
  ) {
    conclusions = [
      cohortConclusion,
      ...conclusions.slice(1)
    ];
  }

  const warnings = collectValidationWarnings(
    analysis.review,
    answerReview,
    conclusions
  );
  const analystReview = buildAnalystReview(analysis.ledger, cohortRoute, conclusions, analysis.peerMarketPosition);
  const exceptions = analystReview.milestones.filter(requiresReassessment);
  if (exceptions.length) {
    warnings.push({
      stage: "active-answer", findingId: "milestone-reassessment", category: "evidence", severity: "warning",
      message: "A milestone exception requires fresh underwriting. Numerical results are conditional until the timeline is reconciled.",
      evidenceIds: uniqueSorted(exceptions.flatMap((item) => item.events.map((event) => event.evidenceId))),
      missingInformation: []
    });
  }
  const hasRange = conclusions.some(
    (conclusion) => conclusion.support !== "qualitative"
  );
  const hasVerifiedRange = conclusions.some(
    (conclusion) => conclusion.support === "verified-range"
  );
  const mode =
    projection.route.basis === "verified" &&
    answerReview.status !== "failed" &&
    hasVerifiedRange && exceptions.length === 0
      ? "supported"
      : "best-effort";
  const missingInformation = collectMissingInformation(
    analysis,
    projection.valuation,
    answerReview
  );
  const answer = {
    schemaVersion: "trace.answer.v2",
    policyVersion: activeAnswerPolicyVersion,
    company: analysis.ledger.target,
    measurementDate: analysis.ledger.measurementDate,
    status: "answered",
    mode,
    route: projection.route,
    peerMarketPosition: analysis.peerMarketPosition,
    conclusions,
    analystReview,
    confidence: answerConfidence(
      analysis.sufficiency.score,
      mode,
      answerReview,
      hasRange,
      conclusions.some(
        (conclusion) => conclusion.support === "cohort-range"
      )
    ),
    assumptions: collectAnswerAssumptions(
      conclusions,
      projection.route
    ),
    unresolvedValidationWarnings: warnings,
    missingInformation
  } satisfies ActiveAnswer;

  return activeAnswerSchema.parse(answer);
}

export function serializeActiveAnswerJson(answer: ActiveAnswer): string {
  return `${JSON.stringify(answer, null, 2)}\n`;
}

export function renderActiveAnswerMarkdown(
  answer: ActiveAnswer
): string {
  return [
    "# TRACE Active Answer",
    "",
    `- Status: ${answer.status}`,
    `- Company: ${answer.company.legalName}`,
    `- Measurement date: ${answer.measurementDate}`,
    `- Policy version: ${answer.policyVersion}`,
    `- Mode: ${answer.mode}`,
    `- Working route: ${answer.route.route} (${answer.route.basis})`,
    `- Confidence: ${answer.confidence.level}`,
    `- Evidence coverage score: ${formatScore(answer.confidence.evidenceCoverageScore)}`,
    "",
    ...renderAnalystReview(answer.analystReview),
    "## Working Conclusions",
    "",
    ...answer.conclusions.flatMap(renderConclusion),
    "",
    "## Route Rationale",
    "",
    answer.route.rationale,
    answer.route.evidenceIds.length > 0
      ? `Evidence: ${answer.route.evidenceIds.join(", ")}`
      : "Evidence: no target-ledger route citation; fallback classification.",
    "",
    "## Peer Market Position",
    "",
    ...renderPeerMarketPositionMarkdown(answer.peerMarketPosition),
    "",
    "## Confidence Rationale",
    "",
    ...renderList(answer.confidence.rationale),
    "",
    "## Assumptions",
    "",
    ...renderList(answer.assumptions),
    "",
    "## Unresolved Validation Warnings",
    "",
    ...renderValidationWarnings(answer.unresolvedValidationWarnings),
    "",
    "## Remaining Missing Information",
    "",
    ...renderMissingInformation(answer.missingInformation),
    "",
    "This answer is decision support, not an appraisal or investment recommendation. Validation failures lower confidence and remain visible; they do not suppress the answer."
  ].join("\n").concat("\n");
}

function answerProjection(analysis: ReportRuntimeResult): {
  readonly route: ActiveAnswerRoute;
  readonly valuation: ValuationOutput;
  readonly answerReview: Review;
} {
  if (analysis.route.status === "selected") {
    return {
      route: {
        route: nonInsufficientRoute(analysis.route.selectedRoute),
        basis: "verified",
        rationale: analysis.route.selectedReasons
          .map((reason) => reason.summary)
          .join(" "),
        evidenceIds: uniqueSorted(
          analysis.route.selectedReasons.flatMap(
            (reason) => reason.evidenceIds
          )
        )
      },
      valuation: analysis.valuation,
      answerReview: analysis.review
    };
  }

  const provisionalRoute = selectBestEffortAnalysisRoute(
    analysis.ledger
  );

  if (provisionalRoute === undefined) {
    return {
      route: {
        route: "general-private-company",
        basis: "fallback",
        rationale:
          "No cutoff-eligible target evidence supports a specialized route. Verify identity, business model and funding stage before selecting comparables.",
        evidenceIds: []
      },
      valuation: analysis.valuation,
      answerReview: analysis.review
    };
  }

  const valuation = valueWithRoutePlugin(
    analysis.ledger,
    provisionalRoute.selectedRoute
  );
  const answerReview = reviewRuntimeResult({
    ledger: analysis.ledger,
    sufficiency: analysis.sufficiency,
    route: provisionalRoute,
    valuation,
    peerMarketPosition: analysis.peerMarketPosition
  });

  return {
    route: {
      route: nonInsufficientRoute(
        provisionalRoute.selectedRoute
      ),
      basis: "provisional",
      rationale:
        "The strict sufficiency gate did not validate route selection. " +
        provisionalRoute.selectedReasons
          .map((reason) => reason.summary)
          .join(" "),
      evidenceIds: uniqueSorted(
        provisionalRoute.selectedReasons.flatMap(
          (reason) => reason.evidenceIds
        )
      )
    },
    valuation,
    answerReview
  };
}

function projectConclusion(
  conclusion: ValuationConclusion,
  route: ActiveAnswerRoute,
  rangeIntegrityPassed: boolean
): ActiveAnswerConclusion {
  if (conclusion.status === "concluded" && rangeIntegrityPassed) {
    return {
      support:
        route.basis === "verified"
          ? "verified-range"
          : "provisional-range",
      field: conclusion.field,
      statement:
        `${valuationFieldLabel(conclusion.field)} working range: ` +
        `${formatMoneyRange(conclusion.range)} using ${conclusion.basis.method}.`,
      range: conclusion.range,
      method: conclusion.basis.method,
      evidenceIds: conclusion.basis.evidenceIds,
      sourceReferences: [],
      assumptions: conclusion.basis.assumptions,
      limitations: conclusion.basis.limitations
    };
  }

  const missingInformation =
    conclusion.status === "abstained"
      ? conclusion.abstention.missingInformation
      : [];
  const limitations =
    conclusion.status === "abstained"
      ? [
          conclusion.abstention.explanation,
          ...missingInformation.map(
            (missing) => missing.consequence
          )
        ]
      : [
          "A numeric candidate existed, but an unresolved structural validation failure prevented TRACE from presenting that number."
        ];
  const evidenceIds =
    conclusion.status === "abstained"
      ? conclusion.abstention.evidenceIds
      : conclusion.basis.evidenceIds;

  return {
    support: "qualitative",
    field: conclusion.field,
    statement: qualitativeWorkingConclusion(
      conclusion.field,
      route.route,
      missingInformation
    ),
    evidenceIds,
    sourceReferences: [],
    assumptions: [
      "The working method is stated without inserting an unsupported numeric input."
    ],
    limitations: uniqueSorted(limitations)
  };
}

function qualitativeWorkingConclusion(
  field: ValuationField,
  route: ActiveAnswerRoute["route"],
  missingInformation: readonly MissingInformation[]
): string {
  const missingTopics = uniqueSorted(
    missingInformation.map((missing) => missing.topic)
  );
  const suffix =
    missingTopics.length === 0
      ? "The remaining structural validation warning must be resolved before treating a number as usable."
      : `Still needed — ${missingTopics.join(", ")}.`;

  if (field === "headline-valuation") {
    return (
      "No current headline range is supported. Verify the last transaction, its terms and intervening developments before carrying its price forward. " +
      suffix
    );
  }

  if (field === "enterprise-value") {
    if (route === "financial-services" || route === "asset-based") {
      return "The selected method addresses equity directly. Enterprise value would require a separate operating case. " + suffix;
    }
    return (
      `Test ${routeFormula(route)} only after verifying the required inputs. ` +
      suffix
    );
  }

  if (field === "total-equity-value") {
    if (route === "financial-services" || route === "asset-based") {
      return `Test ${routeFormula(route)} after verifying the equity basis and period. ` + suffix;
    }
    return (
      "Reconcile enterprise value to equity using compatible cash and debt balances and checking for other claims. " +
      suffix
    );
  }

  return (
    "Security value may differ materially from the headline. Verify preferences, participation rights, dilution and the fully diluted cap table before allocating equity. " +
    suffix
  );
}

function routeFormula(
  route: ActiveAnswerRoute["route"]
): string {
  switch (route) {
    case "financial-services":
      return "book equity × P/B or attributable income × P/E";
    case "software-saas":
      return "target ARR or revenue × a stage- and growth-compatible EV/ARR or EV/revenue multiple";
    case "marketplace":
      return "reconciled net marketplace revenue × an EV/net-revenue multiple";
    case "biotech-rnpv":
      return "program-level unrisked NPV × a cited probability of technical and regulatory success";
    case "asset-based":
      return "attributable NAV or gross assets less associated liabilities";
    case "recent-transaction":
      return "a route-appropriate operating method, using the recent transaction only as a company-level calibration overlay";
    case "general-private-company":
      return "positive target EBITDA × EV/EBITDA, or target revenue × EV/revenue";
  }
}

function cohortRouteForAnswer(
  route: ActiveAnswerRoute["route"],
  ledger: EvidenceLedger
): ActiveAnswerRoute["route"] {
  if (route !== "recent-transaction") {
    return route;
  }

  return inferResearchRouteHint(ledger) ?? "general-private-company";
}

function canExposeNumericRanges(
  review: Review,
  provisionalRoute: boolean
): boolean {
  return !review.findings.some(
    (finding) =>
      finding.severity === "fail" &&
      !(
        provisionalRoute &&
        finding.id === "review-route-appropriateness"
      )
  );
}

function collectValidationWarnings(
  strictReview: Review,
  answerReview: Review,
  conclusions: readonly ActiveAnswerConclusion[]
): ActiveAnswerValidationWarning[] {
  const warnings = [
    ...reviewWarnings("strict-runtime", strictReview),
    ...(strictReview === answerReview
      ? []
      : reviewWarnings("active-answer", answerReview))
  ];

  if (
    conclusions.some(
      (conclusion) => conclusion.support === "cohort-range"
    )
  ) {
    warnings.push({
      stage: "active-answer",
      findingId: "active-answer-cohort-prior",
      severity: "warning",
      category: "evidence",
      message:
        "The active headline range is a high-uncertainty cohort prior. It passed range-order and provenance-schema checks but is not a target-specific verified valuation.",
      evidenceIds: uniqueSorted(
        conclusions.flatMap((conclusion) =>
          conclusion.support === "cohort-range"
            ? conclusion.evidenceIds
            : []
        )
      ),
      missingInformation: []
    });
  }

  return [
    ...new Map(
      warnings.map((warning) => [
        [
          warning.stage,
          warning.findingId,
          warning.severity,
          warning.message
        ].join("\n"),
        warning
      ])
    ).values()
  ].sort(compareValidationWarnings);
}

function reviewWarnings(
  stage: ActiveAnswerValidationWarning["stage"],
  review: Review
): ActiveAnswerValidationWarning[] {
  return review.findings.flatMap((finding) =>
    finding.severity === "pass"
      ? []
      : [
          {
            stage,
            findingId: finding.id,
            severity: finding.severity,
            category: finding.category,
            message: finding.message,
            evidenceIds: finding.evidenceIds,
            missingInformation: finding.missingInformation
          }
        ]
  );
}

function answerConfidence(
  evidenceCoverageScore: number,
  mode: ActiveAnswer["mode"],
  review: Review,
  hasRange: boolean,
  usesCohort: boolean
): ActiveAnswer["confidence"] {
  const level =
    mode === "supported" &&
    review.status === "passed" &&
    hasRange &&
    evidenceCoverageScore >= 0.8
      ? "high"
      : mode === "supported" &&
          review.status !== "failed" &&
          hasRange
        ? "medium"
        : "low";
  const rationale = uniqueSorted([
    `Strict evidence sufficiency score is ${formatScore(evidenceCoverageScore)}; it is coverage, not a probability that the answer is correct.`,
    review.status === "failed"
      ? "The active projection retains at least one failed deterministic review finding."
      : review.status === "warnings"
        ? "The active projection retains deterministic review warnings."
        : "The active projection passed the deterministic reviewer.",
    hasRange
      ? "At least one numeric range passed the applicable structural checks."
      : "No numeric target-specific range passed structural checks; the answer is conditional and qualitative.",
    usesCohort
      ? "A cohort prior is present, so confidence remains low even though a range is delivered."
      : "No cohort-prior penalty is applied."
  ]);

  return {
    level,
    evidenceCoverageScore,
    rationale
  };
}

function collectAnswerAssumptions(
  conclusions: readonly ActiveAnswerConclusion[],
  route: ActiveAnswerRoute
): string[] {
  return uniqueSorted([
    ...conclusions.flatMap((conclusion) => conclusion.assumptions),
    route.basis === "verified"
      ? "The strict sufficiency gate selected the working route."
      : "The working route is provisional and does not overwrite the strict route diagnostic.",
    "Validation failures are disclosed as confidence and usability limits rather than converted into a refusal."
  ]);
}

function collectMissingInformation(
  analysis: ReportRuntimeResult,
  answerValuation: ValuationOutput,
  answerReview: Review
): MissingInformation[] {
  const candidates = [
    ...analysis.sufficiency.missingInformation,
    ...(analysis.route.status === "abstained"
      ? analysis.route.abstention.missingInformation
      : []),
    ...valuationConclusions(analysis.valuation).flatMap((conclusion) =>
      conclusion.status === "abstained"
        ? conclusion.abstention.missingInformation
        : []
    ),
    ...valuationConclusions(answerValuation).flatMap((conclusion) =>
      conclusion.status === "abstained"
        ? conclusion.abstention.missingInformation
        : []
    ),
    ...analysis.review.findings.flatMap(
      (finding) => finding.missingInformation
    ),
    ...answerReview.findings.flatMap(
      (finding) => finding.missingInformation
    )
  ];

  return [
    ...new Map(
      candidates.map((missing) => [missing.id, missing])
    ).values()
  ].sort((left, right) => compareStrings(left.id, right.id));
}

function renderAnalystReview(review: ActiveAnswer["analystReview"]): string[] {
  if (!review) return [];
  return [
    "## Analyst review", "", review.reasoning, "",
    "**What could change the conclusion**", "", review.challenge, "",
    ...(review.financingReferences.length ? [
      "### Reported pricing context", "",
      "Reference dates may reflect publication. Verify closing dates and terms before using a price.", "",
      ...review.financingReferences.map((ref) =>
        `- ${ref.referenceDate} — ${formatMoneyAmount(ref.amount)} (${ref.basis}) [${ref.evidenceId} / ${ref.factId}]`),
      ""
    ] : []),
    ...(review.milestones.length ? [
      "### Milestone review", "",
      ...review.milestones.flatMap((item) => [
        `- **${item.key}** due ${item.dueDate} — ${item.status}`,
        ...item.events.map((event) =>
          `  - ${event.date} (${event.event}) ${event.statement} [${event.evidenceId} / ${event.factId}]`)
      ]), ""
    ] : []),
    "### Diligence priorities", "",
    ...review.nextSteps.map((step, index) => `${String(index + 1)}. ${step}`), ""
  ];
}

function renderConclusion(
  conclusion: ActiveAnswerConclusion
): string[] {
  const rows = [
    `### ${valuationFieldLabel(conclusion.field)}`,
    `- Support: ${conclusion.support}`,
    `- Answer: ${conclusion.statement}`
  ];

  if (conclusion.support !== "qualitative") {
    rows.push(
      `- Range: ${formatMoneyRange(conclusion.range)}`,
      `- Method: ${conclusion.method}`
    );
  }

  rows.push(
    `- Ledger evidence: ${conclusion.evidenceIds.length > 0 ? conclusion.evidenceIds.join(", ") : "None"}`,
    "- External source references:",
    ...(
      conclusion.sourceReferences.length === 0
        ? ["  - None"]
        : conclusion.sourceReferences.map(
            (source) =>
              `  - [${source.title}](${source.url}) (${source.publishedDate}; ${source.asOfDescription})`
          )
    ),
    "- Assumptions:",
    ...renderList(conclusion.assumptions, "  "),
    "- Limitations:",
    ...renderList(conclusion.limitations, "  ")
  );

  if (
    conclusion.support === "cohort-range" &&
    conclusion.cohort !== undefined
  ) {
    rows.push(
      ...(conclusion.cohort.financingBasis ? [
        `- The comparison uses ${conclusion.cohort.financingBasis} financing terms.`
      ] : []),
      ...(conclusion.cohort.omissionTest ? [
        `- Removing each anchor in turn moves the base across ${formatMoneyAmount(conclusion.cohort.omissionTest.lowBase)} to ${formatMoneyAmount(conclusion.cohort.omissionTest.highBase)}. This tests dependence on individual observations.`
      ] : []),
      "- Cohort members:",
      ...conclusion.cohort.members.map(
        (member) =>
          `  - ${member.label}: ${formatMoneyAmount(member.value)}; source-quality=${member.sourceQuality}; similarity=${formatScore(member.similarityScore)}`
      ),
      `- Range policy: ${conclusion.cohort.rangePolicy}`
    );
  }

  return [...rows, ""];
}

function renderValidationWarnings(
  warnings: readonly ActiveAnswerValidationWarning[]
): string[] {
  if (warnings.length === 0) {
    return ["- None."];
  }

  return [
    "| Stage | Finding | Severity | Category | Message |",
    "| --- | --- | --- | --- | --- |",
    ...warnings.map(
      (warning) =>
        `| ${warning.stage} | ${warning.findingId} | ${warning.severity} | ${warning.category} | ${warning.message} |`
    )
  ];
}

function renderMissingInformation(
  values: readonly MissingInformation[]
): string[] {
  if (values.length === 0) {
    return ["- None identified."];
  }

  return [
    "| ID | Topic | Consequence |",
    "| --- | --- | --- |",
    ...values.map(
      (missing) =>
        `| ${missing.id} | ${missing.topic} | ${missing.consequence} |`
    )
  ];
}

function renderList(
  values: readonly string[],
  prefix = ""
): string[] {
  return values.length === 0
    ? [`${prefix}- None.`]
    : values.map((value) => `${prefix}- ${value}`);
}

function nonInsufficientRoute(
  route: Exclude<
    import("../domain/schemas.js").AnalysisRoute,
    "insufficient-evidence"
  > | import("../domain/schemas.js").AnalysisRoute
): ActiveAnswerRoute["route"] {
  return route === "insufficient-evidence"
    ? "general-private-company"
    : route;
}

function valuationFieldLabel(field: ValuationField): string {
  switch (field) {
    case "headline-valuation":
      return "Headline Valuation";
    case "enterprise-value":
      return "Enterprise Value";
    case "total-equity-value":
      return "Total Equity Value";
    case "security-level-fair-value":
      return "Security-Level Fair Value";
  }
}

function formatMoneyRange(
  range: MoneyRange
): string {
  return [
    `low ${formatMoneyAmount(range.low)}`,
    `base ${formatMoneyAmount(range.base)}`,
    `high ${formatMoneyAmount(range.high)}`
  ].join("; ");
}

function formatMoneyAmount(
  amount: MoneyAmount
): string {
  const scale = amount.scale === "units" ? "" : " " + amount.scale.slice(0, -1);
  return `${amount.currency} ${String(amount.amount)}${scale}`;
}

function formatScore(value: number): string {
  return value.toFixed(4).replace(/0+$/u, "").replace(/\.$/u, "");
}

function compareValidationWarnings(
  left: ActiveAnswerValidationWarning,
  right: ActiveAnswerValidationWarning
): number {
  return compareStrings(
    `${left.stage}\n${left.findingId}\n${left.message}`,
    `${right.stage}\n${right.findingId}\n${right.message}`
  );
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
