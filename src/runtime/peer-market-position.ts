import type {
  AnalysisRoute,
  FactMetric,
  FactSubjectRole
} from "../domain/schemas.js";
import type {
  EvidenceLedger
} from "../providers/evidence-bundle.js";
import {
  collectPeerObservations,
  collectTargetObservations,
  peerRouteForAssessment
} from "./peer-evidence-scope.js";
import {
  buildMetricAssessments,
  peerMarketBases
} from "./peer-metric-normalization.js";
import type {
  ResearchRouteHint
} from "./routing.js";

export type PeerMarketPositionBasis =
  | "operating-performance"
  | "valuation-transaction"
  | "market-multiple";

export type PeerMarketPosition =
  | "below-observed-range"
  | "within-observed-range"
  | "above-observed-range"
  | "position-unresolved";

export type PeerMarketPositionStatus =
  | "sufficient"
  | "insufficient";

export type PeerMarketPositionRoute =
  | ResearchRouteHint
  | "general-private-company";

export type PeerMarketMetric = FactMetric;

export interface PeerMarketObservation {
  readonly basis: PeerMarketPositionBasis;
  readonly metric: PeerMarketMetric;
  readonly subjectRole: Extract<FactSubjectRole, "peer" | "market">;
  readonly value: number;
  readonly unit?: string;
  readonly normalizedValue: number;
  readonly normalizedUnit?: string;
  readonly comparisonQualifier?: string;
  readonly evidenceId: string;
  readonly factId: string;
  readonly sourceKey: string;
  readonly publishedDate: string;
  readonly referenceDate: string;
}

export interface PeerMarketTargetObservation {
  readonly metric: PeerMarketMetric;
  readonly value: number;
  readonly unit?: string;
  readonly normalizedValue: number;
  readonly normalizedUnit?: string;
  readonly comparisonQualifier?: string;
  readonly evidenceIds: readonly string[];
  readonly factIds: readonly string[];
  readonly referenceDate: string;
}

export interface PeerMarketMetricAssessment {
  readonly basis: PeerMarketPositionBasis;
  readonly metric: PeerMarketMetric;
  readonly normalizedUnit?: string;
  readonly comparisonQualifier?: string;
  readonly observedRange: {
    readonly low: number;
    readonly high: number;
  };
  readonly observationCount: number;
  readonly sourceCount: number;
  readonly evidenceIds: readonly string[];
  readonly factIds: readonly string[];
  readonly target?: PeerMarketTargetObservation;
  readonly position: PeerMarketPosition;
}

export interface PeerMarketPositionAssessment {
  readonly status: PeerMarketPositionStatus;
  readonly route: PeerMarketPositionRoute;
  readonly sourceCount: number;
  readonly basisCount: number;
  readonly coveredBases: readonly PeerMarketPositionBasis[];
  readonly missingBases: readonly PeerMarketPositionBasis[];
  readonly evidenceIds: readonly string[];
  readonly observations: readonly PeerMarketObservation[];
  readonly metricAssessments: readonly PeerMarketMetricAssessment[];
  readonly rationale: string;
}

export const minimumPeerMarketSources = 3;
export const minimumPeerMarketBases = 2;

export function assessPeerMarketPosition(
  ledger: EvidenceLedger,
  selectedRoute?: AnalysisRoute
): PeerMarketPositionAssessment {
  const route = peerRouteForAssessment(ledger, selectedRoute);
  const observations = collectPeerObservations(ledger, route);
  const targetObservations = collectTargetObservations(ledger);
  const coveredBases = peerMarketBases.filter((basis) =>
    observations.some((observation) => observation.basis === basis)
  );
  const missingBases = peerMarketBases.filter(
    (basis) => !coveredBases.includes(basis)
  );
  const sourceCount = new Set(
    observations.map((observation) => observation.sourceKey)
  ).size;
  const basisCount = coveredBases.length;
  const status =
    sourceCount >= minimumPeerMarketSources &&
    basisCount >= minimumPeerMarketBases
      ? "sufficient"
      : "insufficient";
  const evidenceIds = uniqueSorted(
    observations.map((observation) => observation.evidenceId)
  );
  const metricAssessments = buildMetricAssessments(
    observations,
    targetObservations
  );

  return {
    status,
    route,
    sourceCount,
    basisCount,
    coveredBases,
    missingBases,
    evidenceIds,
    observations,
    metricAssessments,
    rationale:
      status === "sufficient"
        ? `Peer market-position evidence spans ${String(basisCount)} basis(es) across ${String(sourceCount)} independent cutoff-eligible source(s), meeting the minimum of ${String(minimumPeerMarketBases)} bases and ${String(minimumPeerMarketSources)} sources.`
        : `Peer market-position evidence spans ${String(basisCount)} basis(es) across ${String(sourceCount)} independent cutoff-eligible source(s); TRACE requires at least ${String(minimumPeerMarketBases)} bases and ${String(minimumPeerMarketSources)} sources.`
  };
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
