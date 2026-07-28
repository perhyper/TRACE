import type { RouteValuationPlugin } from "./contracts.js";
import {
  abstainedValuation,
  composeRouteValuation,
  concludedValuation,
  findMoney,
  locatedEvidenceIds,
  periodAlignmentLimitations,
  periodsAreCompatible,
  recentTransactionOverlay,
  scenarioRange
} from "./shared.js";

const navPatterns = [
  /\bnet asset value\b/iu,
  /\badjusted nav\b/iu,
  /\bnav attributable to (?:shareholders|owners)\b/iu
];
const grossAssetPatterns = [
  /\bgross asset value\b/iu,
  /\bfair value of (?:portfolio )?assets\b/iu,
  /\bappraised asset value\b/iu
];
const liabilityPatterns = [
  /\basset-backed (?:debt|liabilities)\b/iu,
  /\bportfolio (?:debt|liabilities)\b/iu,
  /\bencumbrances and liabilities\b/iu
];

export const assetBasedPlugin: RouteValuationPlugin = {
  route: "asset-based",
  requiredFacts: [
    {
      key: "net-asset-value-or-asset-bridge",
      description:
        "A dated net asset value, or compatible gross asset value and associated liabilities.",
      requiredFor: ["total-equity-value"]
    },
    {
      key: "asset-ownership-and-encumbrances",
      description: "Ownership and encumbrance coverage for the valued assets.",
      requiredFor: ["total-equity-value"]
    }
  ],
  alternativeMetrics: [
    "A direct, dated NAV may replace a gross-assets-less-liabilities bridge.",
    "Producing assets may use an income-capitalization or DCF path in a future plugin."
  ],
  value: (ledger) => {
    const overlay = recentTransactionOverlay(ledger, "asset-based");
    const nav = findMoney(ledger, navPatterns, ["net-asset-value"]);
    const grossAssets = findMoney(ledger, grossAssetPatterns, ["gross-assets"]);
    const liabilities = findMoney(ledger, liabilityPatterns, ["liabilities"]);
    const directNavPath = nav !== undefined;
    const bridgePeriodMismatch =
      grossAssets !== undefined &&
      liabilities !== undefined &&
      compatibleMoney(grossAssets.money, liabilities.money) &&
      grossAssets.money.amount > liabilities.money.amount &&
      !periodsAreCompatible([grossAssets, liabilities]);
    const bridgePath =
      grossAssets !== undefined &&
      liabilities !== undefined &&
      compatibleMoney(grossAssets.money, liabilities.money) &&
      grossAssets.money.amount > liabilities.money.amount &&
      periodsAreCompatible([grossAssets, liabilities]);
    const evidenceIds = locatedEvidenceIds([nav, grossAssets, liabilities]);
    const enterpriseValue = abstainedValuation(
      "enterprise-value",
      "asset-based-enterprise-value-not-primary",
      "TRACE treats net asset value as an equity-oriented measure and does not relabel it as enterprise value.",
      {
        id: "missing-asset-based-enterprise-value-method",
        topic: "Asset-based enterprise-value method",
        description:
          "An operating-asset cash-flow method and a complete debt bridge would be required for enterprise value.",
        consequence: "TRACE keeps enterprise value abstained."
      },
      evidenceIds
    );

    if (!directNavPath && !bridgePath) {
      return composeRouteValuation(overlay, {
        enterpriseValue,
        totalEquityValue: abstainedValuation(
          "total-equity-value",
          bridgePeriodMismatch
            ? "asset-based-period-mismatch"
            : "asset-based-missing-nav-inputs",
          bridgePeriodMismatch
            ? "TRACE cannot combine gross assets and associated liabilities from explicitly different periods."
            : "TRACE cannot calculate asset-based equity value without a dated NAV or a compatible asset-and-liability bridge.",
          {
            id: bridgePeriodMismatch
              ? "mismatched-asset-based-periods"
              : "missing-asset-based-nav-inputs",
            topic: bridgePeriodMismatch
              ? "Asset-based period alignment"
              : "Asset-based NAV inputs",
            description: bridgePeriodMismatch
              ? "Gross asset value and associated liabilities must share a compatible fact-level reference date when both are dated."
              : "Provide a dated attributable NAV, or gross asset value and associated liabilities in compatible units.",
            consequence: "TRACE abstains from total equity value."
          },
          evidenceIds
        )
      });
    }

    let base;

    if (nav !== undefined) {
      base = nav.money;
    } else if (grossAssets !== undefined && liabilities !== undefined) {
      base = {
        ...grossAssets.money,
        amount: Number(
          (grossAssets.money.amount - liabilities.money.amount).toFixed(4)
        )
      };
    } else {
      throw new Error("Asset-based valuation path lost validated NAV inputs");
    }
    const range = scenarioRange(base, directNavPath ? 0.1 : 0.15);

    return composeRouteValuation(overlay, {
      enterpriseValue,
      totalEquityValue: concludedValuation(
        "total-equity-value",
        range,
        "asset-based",
        directNavPath
          ? "A dated attributable net asset value is used as the base equity-value indication."
          : "Compatible gross asset value less associated liabilities produces the base equity-value indication.",
        directNavPath
          ? locatedEvidenceIds([nav])
          : locatedEvidenceIds([grossAssets, liabilities]),
        [
          directNavPath
            ? "The low and high cases apply a deterministic plus/minus 10% appraisal-risk band."
            : "The low and high cases apply a deterministic plus/minus 15% bridge-risk band."
        ],
        [
          "The calculation requires ownership, encumbrance, and appraisal-date review.",
          "The scenario band is not a statistical confidence interval.",
          ...periodAlignmentLimitations(
            directNavPath
              ? "Direct NAV dating"
              : "Gross-assets and liabilities alignment",
            directNavPath ? [nav] : [grossAssets, liabilities]
          )
        ]
      )
    });
  }
};

function compatibleMoney(
  left: {
    readonly currency: string;
    readonly scale: string;
  },
  right: {
    readonly currency: string;
    readonly scale: string;
  }
): boolean {
  return left.currency === right.currency && left.scale === right.scale;
}
