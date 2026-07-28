import type { ValuationConclusion } from "../../domain/schemas.js";
import type { RouteValuationPlugin } from "./contracts.js";
import {
  abstainedValuation,
  bridgeEnterpriseToEquity,
  composeRouteValuation,
  concludedValuation,
  findMoney,
  findRatio,
  locatedEvidenceIds,
  multiplyMoney,
  periodAlignmentLimitations,
  periodsAreCompatible,
  recentTransactionOverlay,
  scenarioRange
} from "./shared.js";

const unriskedNpvPatterns = [
  /\bunrisked (?:net present value|npv)\b/iu,
  /\bunadjusted (?:net present value|npv)\b/iu,
  /\bprogram (?:net present value|npv)\b/iu
];
const probabilityPatterns = [
  /\bprobability of (?:technical and regulatory )?success\b/iu,
  /\bprobability-adjusted success\b/iu,
  /\bptrs\b/iu
];
const cashPatterns = [/\b(?:cash and cash equivalents|cash balance|net cash)\b/iu];
const debtPatterns = [/\b(?:total debt|borrowings|interest-bearing debt)\b/iu];

export const biotechRnpvPlugin: RouteValuationPlugin = {
  route: "biotech-rnpv",
  requiredFacts: [
    {
      key: "program-unrisked-npv",
      description: "An indication- and rights-specific unrisked program NPV.",
      requiredFor: ["enterprise-value"]
    },
    {
      key: "program-probability-of-success",
      description: "A cited probability of technical and regulatory success.",
      requiredFor: ["enterprise-value"]
    }
  ],
  alternativeMetrics: [
    "A full asset-level cash-flow forecast can replace a precomputed unrisked NPV.",
    "Approved commercial products should use product cash flows rather than pipeline PTRS."
  ],
  value: (ledger) => {
    const overlay = recentTransactionOverlay(ledger, "biotech-rnpv");
    const unriskedNpv = findMoney(ledger, unriskedNpvPatterns, [
      "unrisked-npv"
    ]);
    const probability = findRatio(ledger, probabilityPatterns, [
      "probability-of-success"
    ]);
    const evidenceIds = locatedEvidenceIds([unriskedNpv, probability]);

    if (
      unriskedNpv === undefined ||
      probability === undefined ||
      probability.value <= 0 ||
      probability.value > 1
    ) {
      const enterpriseValue = abstainedValuation(
        "enterprise-value",
        "biotech-rnpv-missing-program-inputs",
        "TRACE cannot calculate biotech rNPV without a program-specific unrisked NPV and a cited probability of success.",
        {
          id: "missing-biotech-rnpv-program-inputs",
          topic: "Biotech rNPV program inputs",
          description:
            "The ledger must establish the program or indication, economic rights, an unrisked NPV, and a probability of technical and regulatory success.",
          consequence: "TRACE abstains from biotech enterprise value."
        },
        evidenceIds
      );

      return composeRouteValuation(overlay, {
        enterpriseValue,
        totalEquityValue: biotechEquityAbstention(evidenceIds)
      });
    }

    if (!periodsAreCompatible([unriskedNpv, probability])) {
      const enterpriseValue = abstainedValuation(
        "enterprise-value",
        "biotech-rnpv-period-mismatch",
        "TRACE cannot combine an unrisked program NPV with a success probability from an explicitly different period.",
        {
          id: "mismatched-biotech-rnpv-periods",
          topic: "Biotech rNPV period alignment",
          description:
            "The program NPV and probability of success must share a compatible fact-level reference date when both are dated.",
          consequence: "TRACE abstains from biotech enterprise value."
        },
        evidenceIds
      );

      return composeRouteValuation(overlay, {
        enterpriseValue,
        totalEquityValue: biotechEquityAbstention(evidenceIds)
      });
    }

    const enterpriseRange = scenarioRange(
      multiplyMoney(unriskedNpv.money, probability.value),
      0.3
    );
    const enterpriseValue = concludedValuation(
      "enterprise-value",
      enterpriseRange,
      "risk-adjusted-npv",
      "Program-specific unrisked NPV is multiplied by a cited probability of technical and regulatory success.",
      evidenceIds,
      [
        `The evidence-derived probability of success is ${formatRatio(probability.value)}.`,
        "The low and high cases apply a deterministic plus/minus 30% development-risk sensitivity."
      ],
      [
        "Registered trial status or phase alone is not treated as proof of clinical success.",
        "The scenario band is not a statistical confidence interval and does not replace asset-level sensitivity analysis.",
        ...periodAlignmentLimitations(
          "Biotech program NPV and probability alignment",
          [unriskedNpv, probability]
        )
      ]
    );
    const cash = findMoney(ledger, cashPatterns, ["cash"]);
    const debt = findMoney(ledger, debtPatterns, ["debt"]);
    const equityRange =
      cash !== undefined && debt !== undefined
        ? bridgeEnterpriseToEquity(enterpriseRange, cash, debt, unriskedNpv)
        : undefined;
    let totalEquityValue: ValuationConclusion;

    if (equityRange === undefined || cash === undefined || debt === undefined) {
      totalEquityValue = biotechEquityAbstention(
        locatedEvidenceIds([unriskedNpv, probability, cash, debt])
      );
    } else {
      totalEquityValue = concludedValuation(
        "total-equity-value",
        equityRange,
        "risk-adjusted-npv",
        "Biotech rNPV enterprise value is bridged to total equity value using cited cash and debt.",
        locatedEvidenceIds([unriskedNpv, probability, cash, debt]),
        ["Total equity value equals risk-adjusted enterprise value plus cash less debt."],
        [
          "The bridge does not model future financing dilution or allocate value across security classes.",
          ...periodAlignmentLimitations(
            "Biotech program NPV, cash, and debt alignment",
            [unriskedNpv, cash, debt]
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

function biotechEquityAbstention(
  evidenceIds: readonly string[]
): ValuationConclusion {
  return abstainedValuation(
    "total-equity-value",
    "biotech-rnpv-missing-equity-bridge",
    "TRACE cannot bridge biotech rNPV to total equity value without compatible cash and debt facts.",
    {
      id: "missing-biotech-rnpv-equity-bridge",
      topic: "Biotech equity bridge",
      description: "Compatible cash and debt observations are required.",
      consequence: "TRACE abstains from total equity value."
    },
    evidenceIds
  );
}

function formatRatio(value: number): string {
  return `${String(Number((value * 100).toFixed(2)))}%`;
}
