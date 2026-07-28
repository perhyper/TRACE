import type {
  MissingInformation,
  ValuationConclusion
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
} from "../reports/report.js";
import {
  runTraceAnalyzer
} from "../runtime/analyzer.js";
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
  const valuationMissingInformation = valuationConclusions(analysis)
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
    ...analysis.review.findings.flatMap((finding) => finding.missingInformation)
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

function valuationConclusions(
  analysis: ReportRuntimeResult
): readonly ValuationConclusion[] {
  return [
    analysis.valuation.headlineValuation,
    analysis.valuation.enterpriseValue,
    analysis.valuation.totalEquityValue,
    analysis.valuation.securityLevelFairValue
  ];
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
