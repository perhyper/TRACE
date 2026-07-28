import type { ValuationConclusion } from "../../domain/schemas.js";
import type { RouteValuationPlugin } from "./contracts.js";
import {
  abstainedValuation,
  bridgeEnterpriseToEquity,
  comparisonMultipleIsCompatible,
  composeRouteValuation,
  concludedValuation,
  findMoney,
  findMultiple,
  locatedEvidenceIds,
  multiplyMoney,
  periodAlignmentLimitations,
  recentTransactionOverlay,
  scenarioRange
} from "./shared.js";

const ebitdaPatterns = [
  /\badjusted ebitda\b/iu,
  /\bebitda for (?:the )?(?:year|period)\b/iu
];
const revenuePatterns = [
  /\btotal revenue\b/iu,
  /\brevenue for (?:the )?(?:year|period)\b/iu
];
const ebitdaMultiplePatterns = [
  /\bev\s*\/\s*ebitda.{0,20}\bmultiple\b/iu,
  /\benterprise value to ebitda.{0,20}\bmultiple\b/iu,
  /\bpeer ebitda multiple\b/iu
];
const revenueMultiplePatterns = [
  /\bev\s*\/\s*revenue.{0,20}\bmultiple\b/iu,
  /\benterprise value to revenue.{0,20}\bmultiple\b/iu,
  /\bpeer revenue multiple\b/iu
];
const cashPatterns = [/\b(?:cash and cash equivalents|cash balance|net cash)\b/iu];
const debtPatterns = [/\b(?:total debt|borrowings|interest-bearing debt)\b/iu];

export const generalPrivateCompanyPlugin: RouteValuationPlugin = {
  route: "general-private-company",
  requiredFacts: [
    {
      key: "operating-metric",
      description: "Period-aligned EBITDA or revenue with currency and scale.",
      requiredFor: ["enterprise-value"]
    },
    {
      key: "compatible-peer-multiple",
      description: "A compatible EV/EBITDA or EV/revenue peer multiple.",
      requiredFor: ["enterprise-value"]
    }
  ],
  alternativeMetrics: [
    "EBITDA with EV/EBITDA is preferred when EBITDA is meaningful and positive.",
    "Revenue with EV/revenue is a fallback when earnings are not meaningful."
  ],
  value: (ledger) => {
    const overlay = recentTransactionOverlay(ledger, "general-private-company");
    const ebitda = findMoney(ledger, ebitdaPatterns, ["ebitda"]);
    const ebitdaMultiple = findMultiple(ledger, ebitdaMultiplePatterns, [
      "ev-ebitda-multiple"
    ]);
    const revenue = findMoney(ledger, revenuePatterns, ["revenue"]);
    const revenueMultiple = findMultiple(ledger, revenueMultiplePatterns, [
      "ev-revenue-multiple"
    ]);
    const earningsPath =
      ebitda !== undefined &&
      ebitda.money.amount > 0 &&
      ebitdaMultiple !== undefined;
    const revenuePath = revenue !== undefined && revenueMultiple !== undefined;
    const metric = earningsPath ? ebitda : revenuePath ? revenue : undefined;
    const multiple = earningsPath
      ? ebitdaMultiple
      : revenuePath
        ? revenueMultiple
        : undefined;
    const evidenceIds = locatedEvidenceIds([
      ebitda,
      ebitdaMultiple,
      revenue,
      revenueMultiple
    ]);

    if (metric === undefined || multiple === undefined) {
      return composeRouteValuation(overlay, {
        enterpriseValue: abstainedValuation(
          "enterprise-value",
          "general-private-company-missing-multiple-inputs",
          "TRACE cannot apply a general private-company method without a compatible operating metric and peer multiple.",
          {
            id: "missing-general-private-company-multiple-inputs",
            topic: "General private-company multiple inputs",
            description:
              "Provide positive EBITDA with EV/EBITDA or revenue with EV/revenue in compatible periods.",
            consequence: "TRACE abstains from enterprise value."
          },
          evidenceIds
        ),
        totalEquityValue: generalEquityAbstention(evidenceIds)
      });
    }

    if (!comparisonMultipleIsCompatible(metric, multiple)) {
      const evidenceIdsForMismatch = locatedEvidenceIds([metric, multiple]);

      return composeRouteValuation(overlay, {
        enterpriseValue: abstainedValuation(
          "enterprise-value",
          "general-private-company-multiple-date-mismatch",
          "TRACE cannot apply a comparison multiple whose explicit reference date predates the selected operating metric.",
          {
            id: "mismatched-general-private-company-multiple-date",
            topic: "General-route comparison-multiple date",
            description:
              "A dated EV/EBITDA or EV/revenue multiple must be contemporaneous with or later than the selected operating period.",
            consequence: "TRACE abstains from enterprise value."
          },
          evidenceIdsForMismatch
        ),
        totalEquityValue: generalEquityAbstention(evidenceIdsForMismatch)
      });
    }

    const enterpriseRange = scenarioRange(
      multiplyMoney(metric.money, multiple.value),
      0.25
    );
    const enterpriseValue = concludedValuation(
      "enterprise-value",
      enterpriseRange,
      "market-multiple",
      earningsPath
        ? "Positive EBITDA is multiplied by an evidence-backed EV/EBITDA peer multiple."
        : "Revenue is multiplied by an evidence-backed EV/revenue peer multiple.",
      locatedEvidenceIds([metric, multiple]),
      ["The low and high cases apply a deterministic plus/minus 25% method-risk band."],
      [
        "The general route is a fallback and should not displace a supported sector-specific method.",
        "The scenario band is not a statistical confidence interval.",
        ...periodAlignmentLimitations(
          "General-route operating metric and comparison-multiple dating",
          [metric, multiple]
        )
      ]
    );
    const cash = findMoney(ledger, cashPatterns, ["cash"]);
    const debt = findMoney(ledger, debtPatterns, ["debt"]);
    const equityRange =
      cash !== undefined && debt !== undefined
        ? bridgeEnterpriseToEquity(enterpriseRange, cash, debt, metric)
        : undefined;
    let totalEquityValue: ValuationConclusion;

    if (equityRange === undefined || cash === undefined || debt === undefined) {
      totalEquityValue = generalEquityAbstention(
        locatedEvidenceIds([metric, multiple, cash, debt])
      );
    } else {
      totalEquityValue = concludedValuation(
        "total-equity-value",
        equityRange,
        "market-multiple",
        "General-route enterprise value is bridged to equity using cited cash and debt.",
        locatedEvidenceIds([metric, multiple, cash, debt]),
        ["Total equity value equals enterprise value plus cash less debt."],
        [
          "No security-class allocation is attempted.",
          ...periodAlignmentLimitations(
            "General-route operating metric, cash, and debt alignment",
            [metric, cash, debt]
          )
        ]
      );
    }

    return composeRouteValuation(overlay, {
      enterpriseValue,
      totalEquityValue
    });
  }
};

function generalEquityAbstention(
  evidenceIds: readonly string[]
): ValuationConclusion {
  return abstainedValuation(
    "total-equity-value",
    "general-private-company-missing-equity-bridge",
    "TRACE cannot bridge general-route enterprise value to total equity value without compatible cash and debt.",
    {
      id: "missing-general-private-company-equity-bridge",
      topic: "General private-company equity bridge",
      description: "Compatible cash and debt facts are required.",
      consequence: "TRACE abstains from total equity value."
    },
    evidenceIds
  );
}
