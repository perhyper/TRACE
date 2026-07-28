import type {
  PeerMarketPosition,
  Review,
  RouteDecision,
  Sufficiency,
  ValuationOutput
} from "../domain/schemas.js";
import type { EvidenceLedger } from "../providers/evidence-bundle.js";

export interface ReportRuntimeResult {
  readonly ledger: EvidenceLedger;
  readonly sufficiency: Sufficiency;
  readonly route: RouteDecision;
  readonly valuation: ValuationOutput;
  readonly peerMarketPosition: PeerMarketPosition;
  readonly review: Review;
}
