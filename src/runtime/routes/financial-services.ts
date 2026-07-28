import type { RouteValuationPlugin } from "./contracts.js";
import {
  abstainedValuation,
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

const tangibleBookPatterns = [
  /\btangible (?:book value|common equity)\b/iu,
  /\bcommon equity tier 1 book value\b/iu
];
const totalEquityPatterns = [
  /\btotal (?:shareholders['’]? |stockholders['’]? )?equity\b/iu,
  /\bbook value of equity\b/iu
];
const priceToBookPatterns = [
  /\bprice\s*\/\s*(?:tangible )?book.{0,20}\bmultiple\b/iu,
  /\bp\s*\/\s*(?:tbv|bv|b).{0,20}\bmultiple\b/iu,
  /\bpeer (?:price-to-book|price to book).{0,20}\bmultiple\b/iu
];
const netIncomePatterns = [
  /\bnet income attributable to (?:common )?(?:shareholders|stockholders)\b/iu,
  /\bnet profit attributable to (?:shareholders|owners)\b/iu
];
const priceToEarningsPatterns = [
  /\bprice\s*\/\s*earnings.{0,20}\bmultiple\b/iu,
  /\bp\s*\/\s*e.{0,20}\bmultiple\b/iu,
  /\bpeer price-to-earnings.{0,20}\bmultiple\b/iu
];

export const financialServicesPlugin: RouteValuationPlugin = {
  route: "financial-services",
  requiredFacts: [
    {
      key: "book-equity-or-net-income",
      description: "Tangible book equity, total book equity, or attributable net income.",
      requiredFor: ["total-equity-value"]
    },
    {
      key: "financial-services-peer-multiple",
      description: "A compatible P/TBV, P/B, or P/E peer multiple.",
      requiredFor: ["total-equity-value"]
    }
  ],
  alternativeMetrics: [
    "Tangible book value with P/TBV is preferred for deposit-taking institutions.",
    "Attributable net income with P/E is an alternative when book-value inputs are unavailable."
  ],
  value: (ledger) => {
    const overlay = recentTransactionOverlay(ledger, "financial-services");
    const book =
      findMoney(ledger, tangibleBookPatterns, ["tangible-book-value"]) ??
      findMoney(ledger, totalEquityPatterns, ["book-equity"]);
    const bookMultiple = findMultiple(ledger, priceToBookPatterns, [
      "price-book-multiple"
    ]);
    const income = findMoney(ledger, netIncomePatterns, ["net-income"]);
    const earningsMultiple = findMultiple(ledger, priceToEarningsPatterns, [
      "price-earnings-multiple"
    ]);
    const bookPath = book !== undefined && bookMultiple !== undefined;
    const earningsPath = income !== undefined && earningsMultiple !== undefined;
    const inputs = bookPath
      ? [book, bookMultiple]
      : earningsPath
        ? [income, earningsMultiple]
        : [book, bookMultiple, income, earningsMultiple];
    const evidenceIds = locatedEvidenceIds(inputs);
    const enterpriseValue = abstainedValuation(
      "enterprise-value",
      "financial-services-enterprise-value-not-primary",
      "TRACE does not use a generic enterprise-value multiple for a deposit-led financial-services route.",
      {
        id: "missing-financial-services-enterprise-value-method",
        topic: "Financial-services enterprise-value method",
        description:
          "Deposits and financial liabilities make generic enterprise value non-comparable; an explicitly supported institution-specific EV method would be required.",
        consequence: "TRACE keeps enterprise value abstained."
      },
      evidenceIds
    );

    if (!bookPath && !earningsPath) {
      return composeRouteValuation(overlay, {
        enterpriseValue,
        totalEquityValue: abstainedValuation(
          "total-equity-value",
          "financial-services-missing-equity-multiple-inputs",
          "TRACE cannot apply a financial-services equity method without compatible book-value or earnings inputs and a cited peer multiple.",
          {
            id: "missing-financial-services-equity-multiple-inputs",
            topic: "Financial-services equity-multiple inputs",
            description:
              "Provide tangible or total book equity with P/TBV or P/B, or attributable net income with P/E.",
            consequence: "TRACE abstains from total equity value."
          },
          evidenceIds
        )
      });
    }

    const selectedMetric = bookPath ? book : income;
    const selectedMultiple = bookPath ? bookMultiple : earningsMultiple;

    if (selectedMetric === undefined || selectedMultiple === undefined) {
      throw new Error("Financial-services valuation path lost a validated input");
    }

    if (!comparisonMultipleIsCompatible(selectedMetric, selectedMultiple)) {
      return composeRouteValuation(overlay, {
        enterpriseValue,
        totalEquityValue: abstainedValuation(
          "total-equity-value",
          "financial-services-multiple-date-mismatch",
          "TRACE cannot apply a financial-services comparison multiple whose explicit reference date predates the selected accounting metric.",
          {
            id: "mismatched-financial-services-multiple-date",
            topic: "Financial-services comparison-multiple date",
            description:
              "A dated P/TBV, P/B, or P/E multiple must be contemporaneous with or later than the selected book-value or earnings period.",
            consequence: "TRACE abstains from total equity value."
          },
          locatedEvidenceIds([selectedMetric, selectedMultiple])
        )
      });
    }

    const range = scenarioRange(
      multiplyMoney(selectedMetric.money, selectedMultiple.value),
      bookPath ? 0.15 : 0.2
    );

    return composeRouteValuation(overlay, {
      enterpriseValue,
      totalEquityValue: concludedValuation(
        "total-equity-value",
        range,
        "market-multiple",
        bookPath
          ? "Financial-services total equity value is derived from book equity and a compatible price-to-book multiple."
          : "Financial-services total equity value is derived from attributable net income and a compatible price-to-earnings multiple.",
        locatedEvidenceIds([selectedMetric, selectedMultiple]),
        [
          bookPath
            ? "The low and high cases apply a deterministic plus/minus 15% method-risk band."
            : "The low and high cases apply a deterministic plus/minus 20% method-risk band."
        ],
        [
          "The range is an equity-value indication and is not relabelled as enterprise value.",
          "The scenario band is not a statistical confidence interval.",
          ...periodAlignmentLimitations(
            "Financial-services accounting metric and comparison-multiple dating",
            [selectedMetric, selectedMultiple]
          )
        ]
      )
    });
  }
};
