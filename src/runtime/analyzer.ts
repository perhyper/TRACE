import packageMetadata from "../../package.json" with { type: "json" };

import {
  peerMarketPositionSchema,
  valuationOutputSchema
} from "../domain/schemas.js";
import type {
  RouteDecision,
  ValuationField,
  ValuationOutput
} from "../domain/schemas.js";
import type { EvidenceLedger } from "../providers/evidence-bundle.js";
import type { ReportRuntimeResult } from "./contracts.js";
import { assessPeerMarketPosition } from "./peer-market-position.js";
import { reviewRuntimeResult } from "./reviewer.js";
import { valueWithRoutePlugin } from "./routes/registry.js";
import { selectAnalysisRoute } from "./routing.js";

export const defaultTraceRuntimeVersion = packageMetadata.version;

export function runTraceAnalyzer(ledger: EvidenceLedger): ReportRuntimeResult {
  const routeResult = selectAnalysisRoute(ledger);
  const valuation =
    routeResult.route.status === "selected"
      ? valueWithRoutePlugin(ledger, routeResult.route.selectedRoute)
      : abstainValuationForRouteAbstention(routeResult.route);
  const peerMarketPosition = peerMarketPositionSchema.parse(
    assessPeerMarketPosition(
      ledger,
      routeResult.route.status === "selected"
        ? routeResult.route.selectedRoute
        : undefined
    )
  );

  return {
    ledger,
    sufficiency: routeResult.sufficiency,
    route: routeResult.route,
    valuation,
    peerMarketPosition,
    review: reviewRuntimeResult({
      ledger,
      sufficiency: routeResult.sufficiency,
      route: routeResult.route,
      valuation,
      peerMarketPosition
    })
  };
}

function abstainValuationForRouteAbstention(
  route: Extract<RouteDecision, { status: "abstained" }>
): ValuationOutput {
  return valuationOutputSchema.parse({
    headlineValuation: routeAbstainedValuation("headline-valuation", route),
    enterpriseValue: routeAbstainedValuation("enterprise-value", route),
    totalEquityValue: routeAbstainedValuation("total-equity-value", route),
    securityLevelFairValue: routeAbstainedValuation("security-level-fair-value", route)
  });
}

function routeAbstainedValuation(
  field: ValuationField,
  route: Extract<RouteDecision, { status: "abstained" }>
) {
  return {
    status: "abstained" as const,
    field,
    abstention: {
      reasonCode: "route-abstained",
      explanation:
        "TRACE abstains from valuation because the sufficiency gate did not support selecting an analysis route.",
      missingInformation: [
        {
          id: `missing-selected-route-for-${field}`,
          topic: "Selected analysis route",
          description: route.abstention.explanation,
          consequence: `TRACE cannot support ${field} while route selection is abstained.`,
          requiredFor: [field]
        }
      ],
      evidenceIds: route.abstention.evidenceIds
    }
  };
}
