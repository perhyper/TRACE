import type {
  ActiveAnswerRoute,
  MissingInformation
} from "../domain/schemas.js";
import {
  evidenceBundleSchema,
  normalizeEvidenceBundle
} from "../providers/evidence-bundle.js";
import type {
  EvidenceBundle
} from "../providers/evidence-bundle.js";
import type {
  ReportRuntimeResult
} from "../runtime/contracts.js";
import {
  runTraceAnalyzer
} from "../runtime/analyzer.js";
import {
  countEligibleLedgerCohortSources
} from "../runtime/cohort-prior.js";
import {
  inferResearchRouteHint,
  selectBestEffortAnalysisRoute
} from "../runtime/routing.js";
import {
  valuationConclusions
} from "../runtime/valuation.js";
import {
  runBoundedResearchLoop
} from "./loop.js";
import type {
  ResearchConnector,
  ResearchLoopPolicy,
  ResearchLoopResult,
  ResearchPlanner
} from "./contracts.js";

export interface AdaptiveTraceResearchInput {
  readonly bundle: EvidenceBundle;
  readonly planner: ResearchPlanner;
  readonly connectors: ReadonlyMap<string, ResearchConnector>;
  readonly policy?: Partial<ResearchLoopPolicy>;
  readonly now?: () => string;
  readonly signal?: AbortSignal;
}

export interface AdaptiveTraceResearchResult {
  readonly initialAnalysis: ReportRuntimeResult;
  readonly finalAnalysis: ReportRuntimeResult;
  readonly research: ResearchLoopResult;
}

export async function runAdaptiveTraceResearch(
  input: AdaptiveTraceResearchInput
): Promise<AdaptiveTraceResearchResult> {
  const bundle = evidenceBundleSchema.parse(input.bundle);
  const initialAnalysis = runTraceAnalyzer(normalizeEvidenceBundle(bundle));
  const initialMissingInformation = collectTraceMissingInformation(initialAnalysis);

  const research = await runBoundedResearchLoop({
    bundle,
    missingInformation: initialMissingInformation,
    planner: input.planner,
    assessor: {
      assess: ({ ledger }) =>
        collectTraceMissingInformation(runTraceAnalyzer(ledger))
    },
    connectors: input.connectors,
    ...(input.policy !== undefined ? { policy: input.policy } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {})
  });
  const finalAnalysis = runTraceAnalyzer(research.ledger);

  return {
    initialAnalysis,
    finalAnalysis,
    research
  };
}

export function collectTraceMissingInformation(
  analysis: ReportRuntimeResult
): MissingInformation[] {
  const valuationMissingInformation = valuationConclusions(analysis.valuation)
    .flatMap((conclusion) =>
      conclusion.status === "abstained"
        ? conclusion.abstention.missingInformation
        : []
    );
  const routeMissingInformation =
    analysis.route.status === "abstained"
      ? analysis.route.abstention.missingInformation
      : [];
  const candidates = [
    ...analysis.sufficiency.missingInformation,
    ...routeMissingInformation,
    ...valuationMissingInformation,
    ...analysis.review.findings.flatMap((finding) => finding.missingInformation),
    ...cohortPriorMissingInformation(analysis)
  ];
  const byId = new Map<string, MissingInformation>();

  for (const missingInformation of candidates) {
    if (!byId.has(missingInformation.id)) {
      byId.set(missingInformation.id, missingInformation);
    }
  }

  return [...byId.values()].sort((left, right) =>
    compareStrings(left.id, right.id)
  );
}

function cohortPriorMissingInformation(
  analysis: ReportRuntimeResult
): MissingInformation[] {
  if (
    analysis.ledger.decisionMode !== "valuation-review" &&
    analysis.ledger.decisionMode !== "full-analysis"
  ) {
    return [];
  }

  const cohortRoute = workingCohortRoute(analysis);

  if (
    analysis.route.status === "abstained" &&
    cohortRoute === "general-private-company" &&
    inferResearchRouteHint(analysis.ledger) === undefined
  ) {
    return [];
  }

  const observedCohortSources = countEligibleLedgerCohortSources(
    analysis.ledger,
    cohortRoute
  );

  if (observedCohortSources >= 3) {
    return [];
  }

  return [
    {
      id: "missing-peer-cohort-prior",
      topic: "Industry- and stage-comparable company valuation cohort",
      description:
        `Only ${String(observedCohortSources)} independent, recent, cutoff-eligible source(s) contain route- and maturity-relevant peer or market company-valuation anchors. ` +
        "TRACE should execute the agent-built cohort plan and retrieve additional comparable financing observations.",
      consequence:
        "Without three current comparable observations, TRACE cannot triangulate the target conclusion against a custom cohort even when another valuation path has already concluded.",
      requiredFor: ["headline-valuation", "review"]
    }
  ];
}

function workingCohortRoute(
  analysis: ReportRuntimeResult
): ActiveAnswerRoute["route"] {
  if (
    analysis.route.status === "selected" &&
    analysis.route.selectedRoute !== "insufficient-evidence" &&
    analysis.route.selectedRoute !== "recent-transaction"
  ) {
    return analysis.route.selectedRoute;
  }

  const inferredOperatingRoute = inferResearchRouteHint(
    analysis.ledger
  );

  if (inferredOperatingRoute !== undefined) {
    return inferredOperatingRoute;
  }

  const provisional = selectBestEffortAnalysisRoute(
    analysis.ledger
  );

  return provisional === undefined ||
    provisional.selectedRoute === "insufficient-evidence" ||
    provisional.selectedRoute === "recent-transaction"
    ? "general-private-company"
    : provisional.selectedRoute;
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
