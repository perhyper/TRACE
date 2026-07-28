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
  findRatio,
  locatedEvidenceIds,
  multiplyMoney,
  periodAlignmentLimitations,
  periodsAreCompatible,
  recentTransactionOverlay,
  scenarioRange
} from "./shared.js";

const recurringRevenuePatterns = [
  /\bannual recurring revenue\b/iu,
  /\barr\b/iu,
  /\brecurring revenue\b/iu
];
const revenuePatterns = [
  /\b(?:annual|total|subscription|software) revenue\b/iu,
  /\brevenue for (?:the )?(?:year|period)\b/iu
];
const growthPatterns = [
  /\b(?:arr|revenue).{0,40}\b(?:growth|grew|increase(?:d)?)\b/iu,
  /\b(?:growth|year-over-year growth|yoy growth) rate\b/iu
];
const revenueMultiplePatterns = [
  /\bev\s*\/\s*(?:revenue|arr).{0,30}\bmultiple\b/iu,
  /\benterprise value to (?:revenue|arr).{0,20}\bmultiple\b/iu,
  /\b(?:peer|comparable|market).{0,50}\b(?:revenue|arr) multiple\b/iu
];
const cashPatterns = [/\b(?:cash and cash equivalents|cash balance|net cash)\b/iu];
const debtPatterns = [/\b(?:total debt|borrowings|interest-bearing debt)\b/iu];

export const softwareSaasPlugin: RouteValuationPlugin = {
  route: "software-saas",
  requiredFacts: [
    {
      key: "arr-or-revenue",
      description: "Period-aligned ARR or revenue with currency and scale.",
      requiredFor: ["enterprise-value"]
    },
    {
      key: "arr-or-revenue-growth",
      description: "A period-aligned ARR or revenue growth rate.",
      requiredFor: ["enterprise-value"]
    },
    {
      key: "peer-ev-revenue-multiple",
      description: "An evidence-backed EV/revenue or EV/ARR multiple.",
      requiredFor: ["enterprise-value"]
    }
  ],
  alternativeMetrics: [
    "ARR may replace revenue when it is explicitly period-aligned and recurring.",
    "A cash-flow forecast may support a future DCF plugin path."
  ],
  value: (ledger) => {
    const overlay = recentTransactionOverlay(ledger, "software-saas");
    const metric =
      findMoney(ledger, recurringRevenuePatterns, ["annual-recurring-revenue"]) ??
      findMoney(ledger, revenuePatterns, ["revenue"]);
    const growth = findRatio(ledger, growthPatterns, ["revenue-growth"]);
    const multiple = findMultiple(ledger, revenueMultiplePatterns, [
      "ev-revenue-multiple",
      "ev-arr-multiple"
    ]);
    const evidenceIds = locatedEvidenceIds([metric, growth, multiple]);

    if (
      metric === undefined ||
      growth === undefined ||
      multiple === undefined ||
      growth.value <= -1 ||
      growth.value > 10
    ) {
      const enterpriseValue = abstainedValuation(
        "enterprise-value",
        "software-saas-missing-market-multiple-inputs",
        "TRACE cannot apply a SaaS market-multiple method without typed revenue or ARR, growth, and peer-multiple inputs.",
        {
          id: "missing-software-saas-market-multiple-inputs",
          topic: "SaaS market-multiple inputs",
          description:
            "Period-aligned ARR or revenue, its growth rate, and an evidence-backed EV/revenue or EV/ARR multiple are required.",
          consequence: "TRACE abstains from SaaS enterprise value."
        },
        evidenceIds
      );

      return composeRouteValuation(overlay, {
        enterpriseValue,
        totalEquityValue: abstainedValuation(
          "total-equity-value",
          "software-saas-enterprise-value-unavailable",
          "TRACE cannot bridge to SaaS total equity value while enterprise value is unavailable.",
          {
            id: "missing-software-saas-enterprise-value",
            topic: "SaaS enterprise value",
            description:
              "A supported SaaS enterprise value must be established before an equity bridge can be applied.",
            consequence: "TRACE abstains from total equity value."
          },
          evidenceIds
        )
      });
    }

    if (!periodsAreCompatible([metric, growth])) {
      const enterpriseValue = abstainedValuation(
        "enterprise-value",
        "software-saas-period-mismatch",
        "TRACE cannot combine SaaS revenue or ARR with a growth observation from an explicitly different period.",
        {
          id: "mismatched-software-saas-periods",
          topic: "SaaS input period alignment",
          description:
            "ARR or revenue and its growth rate must share a compatible fact-level period end when both are dated.",
          consequence: "TRACE abstains from SaaS enterprise value."
        },
        evidenceIds
      );

      return composeRouteValuation(overlay, {
        enterpriseValue,
        totalEquityValue: abstainedValuation(
          "total-equity-value",
          "software-saas-enterprise-value-unavailable",
          "TRACE cannot bridge to SaaS total equity value while period-aligned enterprise value is unavailable.",
          {
            id: "missing-software-saas-enterprise-value",
            topic: "SaaS enterprise value",
            description:
              "A supported, period-aligned SaaS enterprise value must be established before an equity bridge can be applied.",
            consequence: "TRACE abstains from total equity value."
          },
          evidenceIds
        )
      });
    }

    if (!comparisonMultipleIsCompatible(metric, multiple)) {
      const enterpriseValue = abstainedValuation(
        "enterprise-value",
        "software-saas-multiple-date-mismatch",
        "TRACE cannot apply a comparison multiple whose explicit reference date predates the selected SaaS operating metric.",
        {
          id: "mismatched-software-saas-multiple-date",
          topic: "SaaS comparison-multiple date",
          description:
            "A dated EV/revenue or EV/ARR multiple must be contemporaneous with or later than the selected operating period.",
          consequence: "TRACE abstains from SaaS enterprise value."
        },
        evidenceIds
      );

      return composeRouteValuation(overlay, {
        enterpriseValue,
        totalEquityValue: abstainedValuation(
          "total-equity-value",
          "software-saas-enterprise-value-unavailable",
          "TRACE cannot bridge to SaaS total equity value while enterprise value is unavailable.",
          {
            id: "missing-software-saas-enterprise-value",
            topic: "SaaS enterprise value",
            description:
              "A supported SaaS enterprise value must be established before an equity bridge can be applied.",
            consequence: "TRACE abstains from total equity value."
          },
          evidenceIds
        )
      });
    }

    const enterpriseRange = scenarioRange(
      multiplyMoney(metric.money, multiple.value),
      0.2
    );
    const enterpriseValue = concludedValuation(
      "enterprise-value",
      enterpriseRange,
      "market-multiple",
      "Period-aligned SaaS ARR or revenue is multiplied by an evidence-backed EV/revenue metric.",
      evidenceIds,
      [
        `The observed growth rate of ${formatRatio(growth.value)} is used as a route-method eligibility check, not as an uncited multiple adjustment.`,
        "The low and high cases apply a deterministic plus/minus 20% method-risk band around the evidence-derived base multiple."
      ],
      [
        "The scenario band is a policy sensitivity range, not a statistical confidence interval.",
        "ARR and accounting revenue are not interchangeable unless the cited fact explicitly establishes the chosen metric.",
        ...periodAlignmentLimitations(
          "SaaS operating metric, growth, and comparison-multiple dating",
          [metric, growth, multiple]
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
      totalEquityValue = abstainedValuation(
        "total-equity-value",
        "software-saas-missing-equity-bridge",
        "TRACE has a SaaS enterprise-value range but cannot bridge it to total equity value without compatible cash and debt facts.",
        {
          id: "missing-software-saas-equity-bridge",
          topic: "SaaS equity bridge",
          description:
            "Cash and debt observations in a compatible currency and scale are required.",
          consequence: "TRACE abstains from total equity value."
        },
        locatedEvidenceIds([metric, growth, multiple, cash, debt])
      );
    } else {
      totalEquityValue = concludedValuation(
        "total-equity-value",
        equityRange,
        "market-multiple",
        "SaaS enterprise value is bridged to total equity value using cited cash and debt.",
        locatedEvidenceIds([metric, growth, multiple, cash, debt]),
        ["Total equity value equals enterprise value plus cash less debt."],
        [
          "The bridge does not allocate value to a specific security class.",
          ...periodAlignmentLimitations(
            "SaaS operating metric, cash, and debt alignment",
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

function formatRatio(value: number): string {
  return `${String(Number((value * 100).toFixed(2)))}%`;
}
