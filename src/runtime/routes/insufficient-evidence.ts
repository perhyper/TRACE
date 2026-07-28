import { valuationOutputSchema } from "../../domain/schemas.js";
import type { RouteValuationPlugin } from "./contracts.js";
import {
  abstainedValuation,
  ledgerEvidenceIds
} from "./shared.js";

export const insufficientEvidencePlugin: RouteValuationPlugin = {
  route: "insufficient-evidence",
  requiredFacts: [
    {
      key: "route-selection-evidence",
      description: "Evidence sufficient to select an analysis route.",
      requiredFor: [
        "headline-valuation",
        "enterprise-value",
        "total-equity-value",
        "security-level-fair-value"
      ]
    }
  ],
  alternativeMetrics: [],
  value: (ledger) => {
    const evidenceIds = ledgerEvidenceIds(ledger);

    return valuationOutputSchema.parse({
      headlineValuation: abstainedValuation(
        "headline-valuation",
        "insufficient-evidence-route",
        "TRACE cannot value the target while the analysis route is insufficient-evidence.",
        {
          id: "missing-sufficient-route-evidence-headline",
          topic: "Sufficient route evidence",
          description: "The evidence does not support an executable analysis route.",
          consequence: "TRACE abstains from headline valuation."
        },
        evidenceIds
      ),
      enterpriseValue: abstainedValuation(
        "enterprise-value",
        "insufficient-evidence-route",
        "TRACE cannot value the target while the analysis route is insufficient-evidence.",
        {
          id: "missing-sufficient-route-evidence-enterprise",
          topic: "Sufficient route evidence",
          description: "The evidence does not support an executable analysis route.",
          consequence: "TRACE abstains from enterprise value."
        },
        evidenceIds
      ),
      totalEquityValue: abstainedValuation(
        "total-equity-value",
        "insufficient-evidence-route",
        "TRACE cannot value the target while the analysis route is insufficient-evidence.",
        {
          id: "missing-sufficient-route-evidence-equity",
          topic: "Sufficient route evidence",
          description: "The evidence does not support an executable analysis route.",
          consequence: "TRACE abstains from total equity value."
        },
        evidenceIds
      ),
      securityLevelFairValue: abstainedValuation(
        "security-level-fair-value",
        "insufficient-evidence-route",
        "TRACE cannot value the target while the analysis route is insufficient-evidence.",
        {
          id: "missing-sufficient-route-evidence-security",
          topic: "Sufficient route evidence",
          description: "The evidence does not support an executable analysis route.",
          consequence: "TRACE abstains from security-level fair value."
        },
        evidenceIds
      )
    });
  }
};
