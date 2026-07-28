import type {
  AnalysisRoute,
  ValuationField,
  ValuationOutput
} from "../../domain/schemas.js";
import type { EvidenceLedger } from "../../providers/evidence-bundle.js";

export interface RouteFactRequirement {
  readonly key: string;
  readonly description: string;
  readonly requiredFor: readonly ValuationField[];
}

export interface RouteValuationPlugin {
  readonly route: AnalysisRoute;
  readonly requiredFacts: readonly RouteFactRequirement[];
  readonly alternativeMetrics: readonly string[];
  readonly value: (ledger: EvidenceLedger) => ValuationOutput;
}
