import type {
  MoneyAmount,
  ValuationConclusion
} from "../../domain/schemas.js";
import type { RouteValuationPlugin } from "./contracts.js";
import {
  abstainedValuation,
  bridgeEnterpriseToEquity,
  comparisonMultipleIsCompatible,
  composeRouteValuation,
  concludedValuation,
  findMoney,
  findMultiple,
  findRatio,
  locatedEvidenceIds,
  multiplyMoney,
  periodAlignmentLimitations,
  periodsAreCompatible,
  recentTransactionOverlay,
  scenarioRange
} from "./shared.js";

const revenuePatterns = [
  /\bnet marketplace revenue\b/iu,
  /\bmarketplace net revenue\b/iu,
  /\bplatform revenue\b/iu
];
const gmvPatterns = [
  /\bgross merchandise value\b/iu,
  /\bgross transaction value\b/iu,
  /\bgmv\b/iu,
  /\bgtv\b/iu
];
const takeRatePatterns = [/\btake rate\b/iu];
const revenueMultiplePatterns = [
  /\bev\s*\/\s*(?:net )?revenue.{0,20}\bmultiple\b/iu,
  /\bmarketplace (?:revenue|net revenue) multiple\b/iu,
  /\bpeer.{0,30}\b(?:net )?revenue multiple\b/iu
];
const cashPatterns = [/\b(?:cash and cash equivalents|cash balance|net cash)\b/iu];
const debtPatterns = [/\b(?:total debt|borrowings|interest-bearing debt)\b/iu];

export const marketplacePlugin: RouteValuationPlugin = {
  route: "marketplace",
  requiredFacts: [
    {
      key: "net-revenue",
      description: "Period-aligned net marketplace or platform revenue.",
      requiredFor: ["enterprise-value"]
    },
    {
      key: "gmv-and-take-rate",
      description: "Compatible GMV/GTV and take-rate facts for unit-economics validation.",
      requiredFor: ["enterprise-value"]
    },
    {
      key: "marketplace-revenue-multiple",
      description: "An evidence-backed marketplace EV/net-revenue multiple.",
      requiredFor: ["enterprise-value"]
    }
  ],
  alternativeMetrics: [
    "Contribution profit can replace net revenue in a future unit-economics path.",
    "GMV multiples are calibration-only unless revenue recognition is validated."
  ],
  value: (ledger) => {
    const overlay = recentTransactionOverlay(ledger, "marketplace");
    const revenue = findMoney(ledger, revenuePatterns, ["revenue"]);
    const gmv = findMoney(ledger, gmvPatterns, ["gmv"]);
    const takeRate = findRatio(ledger, takeRatePatterns, ["take-rate"]);
    const multiple = findMultiple(ledger, revenueMultiplePatterns, [
      "ev-revenue-multiple"
    ]);
    const evidenceIds = locatedEvidenceIds([revenue, gmv, takeRate, multiple]);

    if (
      revenue === undefined ||
      gmv === undefined ||
      takeRate === undefined ||
      multiple === undefined
    ) {
      return composeRouteValuation(overlay, {
        enterpriseValue: marketplaceEnterpriseAbstention(
          "marketplace-missing-unit-economics-inputs",
          "TRACE cannot apply a marketplace revenue method without net revenue, GMV/GTV, take rate, and a peer multiple.",
          evidenceIds
        ),
        totalEquityValue: marketplaceEquityAbstention(evidenceIds)
      });
    }

    if (!periodsAreCompatible([revenue, gmv, takeRate])) {
      return composeRouteValuation(overlay, {
        enterpriseValue: marketplaceEnterpriseAbstention(
          "marketplace-period-mismatch",
          "Reported net revenue, GMV/GTV, and take rate use explicitly different periods.",
          evidenceIds
        ),
        totalEquityValue: marketplaceEquityAbstention(evidenceIds)
      });
    }

    if (!comparisonMultipleIsCompatible(revenue, multiple)) {
      return composeRouteValuation(overlay, {
        enterpriseValue: marketplaceEnterpriseAbstention(
          "marketplace-multiple-date-mismatch",
          "TRACE cannot apply a marketplace comparison multiple whose explicit reference date predates the selected net-revenue period.",
          evidenceIds
        ),
        totalEquityValue: marketplaceEquityAbstention(evidenceIds)
      });
    }

    const impliedTakeRate = moneyRatio(revenue.money, gmv.money);

    if (
      impliedTakeRate === undefined ||
      takeRate.value <= 0 ||
      takeRate.value > 1 ||
      Math.abs(impliedTakeRate - takeRate.value) >
        Math.max(0.02, Math.abs(takeRate.value) * 0.25)
    ) {
      return composeRouteValuation(overlay, {
        enterpriseValue: marketplaceEnterpriseAbstention(
          "marketplace-unit-economics-inconsistent",
          "Reported net revenue, GMV/GTV, and take rate do not reconcile within TRACE's deterministic tolerance.",
          evidenceIds
        ),
        totalEquityValue: marketplaceEquityAbstention(evidenceIds)
      });
    }

    const enterpriseRange = scenarioRange(
      multiplyMoney(revenue.money, multiple.value),
      0.25
    );
    const enterpriseValue = concludedValuation(
      "enterprise-value",
      enterpriseRange,
      "market-multiple",
      "Validated marketplace net revenue is multiplied by an evidence-backed EV/net-revenue multiple.",
      evidenceIds,
      [
        `Observed take rate ${formatRatio(takeRate.value)} reconciles to net revenue divided by GMV/GTV within tolerance.`,
        "The low and high cases apply a deterministic plus/minus 25% method-risk band."
      ],
      [
        "Gross merchandise value is not treated as accounting revenue.",
        "The scenario band is not a statistical confidence interval.",
        ...periodAlignmentLimitations(
          "Marketplace revenue, GMV/GTV, take-rate, and comparison-multiple dating",
          [revenue, gmv, takeRate, multiple]
        )
      ]
    );
    const cash = findMoney(ledger, cashPatterns, ["cash"]);
    const debt = findMoney(ledger, debtPatterns, ["debt"]);
    const equityRange =
      cash !== undefined && debt !== undefined
        ? bridgeEnterpriseToEquity(enterpriseRange, cash, debt, revenue)
        : undefined;
    let totalEquityValue: ValuationConclusion;

    if (equityRange === undefined || cash === undefined || debt === undefined) {
      totalEquityValue = marketplaceEquityAbstention(
        locatedEvidenceIds([revenue, gmv, takeRate, multiple, cash, debt])
      );
    } else {
      totalEquityValue = concludedValuation(
        "total-equity-value",
        equityRange,
        "market-multiple",
        "Marketplace enterprise value is bridged to equity using cited cash and debt.",
        locatedEvidenceIds([revenue, gmv, takeRate, multiple, cash, debt]),
        ["Total equity value equals enterprise value plus cash less debt."],
        [
          "No security-class allocation is attempted.",
          ...periodAlignmentLimitations(
            "Marketplace revenue, cash, and debt alignment",
            [revenue, cash, debt]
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

function marketplaceEnterpriseAbstention(
  reasonCode: string,
  explanation: string,
  evidenceIds: readonly string[]
): ValuationConclusion {
  return abstainedValuation(
    "enterprise-value",
    reasonCode,
    explanation,
    {
      id: "missing-marketplace-unit-economics",
      topic: "Marketplace unit economics",
      description:
        "Net revenue, GMV/GTV, take rate, and a compatible revenue multiple must be present and mutually consistent.",
      consequence: "TRACE abstains from marketplace enterprise value."
    },
    evidenceIds
  );
}

function marketplaceEquityAbstention(
  evidenceIds: readonly string[]
): ValuationConclusion {
  return abstainedValuation(
    "total-equity-value",
    "marketplace-missing-equity-bridge",
    "TRACE cannot bridge marketplace enterprise value to total equity value without compatible cash and debt.",
    {
      id: "missing-marketplace-equity-bridge",
      topic: "Marketplace equity bridge",
      description: "Compatible cash and debt facts are required.",
      consequence: "TRACE abstains from total equity value."
    },
    evidenceIds
  );
}

function moneyRatio(
  numerator: MoneyAmount,
  denominator: MoneyAmount
): number | undefined {
  if (numerator.currency !== denominator.currency || denominator.amount <= 0) {
    return undefined;
  }

  const factors = {
    units: 1,
    thousands: 1_000,
    millions: 1_000_000,
    billions: 1_000_000_000
  } as const;
  const numeratorFactor = factors[numerator.scale];
  const denominatorFactor = factors[denominator.scale];

  return (numerator.amount * numeratorFactor) / (denominator.amount * denominatorFactor);
}

function formatRatio(value: number): string {
  return `${String(Number((value * 100).toFixed(2)))}%`;
}
