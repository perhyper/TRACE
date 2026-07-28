import { describe, expect, it } from "vitest";

import type {
  EvidenceBundle,
  EvidenceBundleSourceRecord,
  EvidenceLedger
} from "../src/providers/evidence-bundle.js";
import {
  evidenceBundleSchema,
  evidenceIdForSourceUrl,
  normalizeEvidenceBundle
} from "../src/providers/evidence-bundle.js";
import { runTraceAnalyzer } from "../src/runtime/analyzer.js";
import {
  registeredRoutePlugins,
  routeValuationPlugin,
  valueWithRoutePlugin
} from "../src/runtime/routes/registry.js";
import { valueFromRecentSecondaryTransaction } from "../src/runtime/valuation.js";

const target = {
  legalName: "Example Systems, Inc.",
  jurisdiction: "US",
  identifiers: [
    {
      scheme: "company-number",
      value: "EXAMPLE-001",
      jurisdiction: "US"
    }
  ],
  aliases: ["Example"],
  identityConfidence: "resolved"
} satisfies EvidenceBundle["target"];

function numericFact(
  id: string,
  statement: string,
  value: number,
  unit: string,
  period: NonNullable<
    EvidenceBundleSourceRecord["observedFacts"][number]["period"]
  > = {
    endDate: "2025-12-31"
  }
) {
  return {
    id,
    statement,
    epistemicClass: "extracted" as const,
    value,
    unit,
    period
  };
}

function textFact(id: string, statement: string, value: string = statement) {
  return {
    id,
    statement,
    epistemicClass: "observed" as const,
    value,
    period: {
      instantDate: "2025-12-31"
    }
  };
}

function record(
  id: string,
  facts: EvidenceBundleSourceRecord["observedFacts"],
  overrides: Partial<EvidenceBundleSourceRecord> = {}
): EvidenceBundleSourceRecord {
  return {
    id,
    sourceUrl: `https://evidence.example/${id}`,
    sourceTitle: `Example Systems evidence ${id}`,
    retrievedDate: "2026-03-24",
    publishedDate: "2026-03-01",
    sourceClass: "audited-filing",
    epistemicClass: "extracted",
    shortExcerpt: "Example Systems, Inc. disclosed operating and valuation inputs.",
    observedFacts: facts,
    ...overrides
  };
}

function ledger(
  records: readonly EvidenceBundleSourceRecord[],
  decisionMode: EvidenceBundle["decisionMode"] = "valuation-review"
): EvidenceLedger {
  return normalizeEvidenceBundle(
    evidenceBundleSchema.parse({
      schemaVersion: "trace.evidence-bundle.v1",
      target,
      measurementDate: "2026-03-24",
      decisionMode,
      sourceRecords: records,
      failedNotes: []
    })
  );
}

function expectConcludedBase(
  result: ReturnType<typeof valueWithRoutePlugin>,
  field: "enterpriseValue" | "totalEquityValue",
  expected: number
): void {
  const conclusion = result[field];

  expect(conclusion.status).toBe("concluded");

  if (conclusion.status !== "concluded") {
    throw new Error(`Expected ${field} to be concluded`);
  }

  expect(conclusion.range.base.amount).toBe(expected);
}

describe("route valuation plugin registry", () => {
  it("registers one dedicated plugin for every analysis route", () => {
    const plugins = registeredRoutePlugins();

    expect(plugins.map((plugin) => plugin.route).sort()).toEqual([
      "asset-based",
      "biotech-rnpv",
      "financial-services",
      "general-private-company",
      "insufficient-evidence",
      "marketplace",
      "recent-transaction",
      "software-saas"
    ]);
    expect(new Set(plugins.map((plugin) => plugin.value)).size).toBe(plugins.length);
    expect(
      plugins
        .filter((plugin) => plugin.route !== "insufficient-evidence")
        .every((plugin) => plugin.requiredFacts.length > 0)
    ).toBe(true);
  });

  it("dispatches SaaS ARR, growth, and EV/revenue inputs through the analyzer", () => {
    const saasLedger = ledger(
      [
        record("saas-arr", [
          textFact(
            "saas-identity",
            "Example Systems, Inc. provides subscription SaaS software."
          ),
          numericFact("saas-arr-value", "Annual recurring revenue ARR", 100, "USD millions")
        ]),
        record(
          "saas-growth",
          [
            textFact("saas-product", "The company sells cloud software subscriptions."),
            numericFact("saas-growth-value", "ARR year-over-year growth rate", 25, "percent")
          ],
          {
            sourceClass: "company-primary"
          }
        ),
        record(
          "saas-multiple",
          [
            textFact("saas-market-context", "Comparable public software SaaS companies."),
            numericFact("saas-multiple-value", "Peer EV/revenue multiple", 8, "x")
          ],
          {
            sourceClass: "market-data"
          }
        )
      ],
      "full-analysis"
    );
    const result = runTraceAnalyzer(saasLedger);

    expect(result.route.status).toBe("selected");

    if (result.route.status !== "selected") {
      throw new Error("Expected a selected route");
    }

    expect(result.route.selectedRoute).toBe("software-saas");
    expectConcludedBase(result.valuation, "enterpriseValue", 800);
    expect(result.valuation.enterpriseValue).toMatchObject({
      status: "concluded",
      basis: {
        method: "market-multiple"
      }
    });
  });

  it("does not let broad peer-research multiples replace a valuation-calibration multiple", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("saas-target-inputs", [
          numericFact(
            "saas-arr",
            "Annual recurring revenue ARR",
            100,
            "USD millions"
          ),
          numericFact(
            "saas-growth",
            "ARR year-over-year growth rate",
            25,
            "percent"
          )
        ]),
        record(
          "valuation-calibration-multiple",
          [
            {
              ...numericFact(
                "valuation-calibration-multiple-value",
                "Comparable SaaS EV/revenue multiple",
                8,
                "x"
              ),
              metric: "ev-revenue-multiple",
              subjectRole: "market",
              researchIntent: "target-gap"
            }
          ],
          {
            sourceClass: "market-data"
          }
        ),
        record(
          "broad-peer-position-multiple",
          [
            {
              ...numericFact(
                "broad-peer-position-multiple-value",
                "A broad public SaaS peer set traded at a 20x EV/revenue multiple.",
                20,
                "x",
                { instantDate: "2026-03-20" }
              ),
              metric: "ev-revenue-multiple",
              subjectRole: "market",
              researchIntent: "peer-market-position"
            }
          ],
          {
            sourceClass: "market-data"
          }
        ),
        record(
          "broad-cohort-multiple",
          [
            {
              ...numericFact(
                "broad-cohort-multiple-value",
                "A broad private-company cohort reported a 30x EV/revenue multiple.",
                30,
                "x",
                { instantDate: "2026-03-20" }
              ),
              metric: "ev-revenue-multiple",
              subjectRole: "peer",
              researchIntent: "peer-cohort"
            }
          ],
          {
            sourceClass: "market-data"
          }
        )
      ]),
      "software-saas"
    );

    expectConcludedBase(result, "enterpriseValue", 800);

    if (result.enterpriseValue.status !== "concluded") {
      throw new Error("Expected a concluded enterprise value");
    }

    expect(result.enterpriseValue.basis.evidenceIds).not.toContain(
      evidenceIdForSourceUrl(
        "https://evidence.example/broad-peer-position-multiple"
      )
    );
    expect(result.enterpriseValue.basis.evidenceIds).not.toContain(
      evidenceIdForSourceUrl(
        "https://evidence.example/broad-cohort-multiple"
      )
    );
  });

  it.each(["target", "market"] as const)(
    "preserves a legitimate %s-role target-gap multiple",
    (subjectRole) => {
      const result = valueWithRoutePlugin(
        ledger([
          record("saas-target-inputs", [
            numericFact(
              "saas-arr",
              "Annual recurring revenue ARR",
              100,
              "USD millions"
            ),
            numericFact(
              "saas-growth",
              "ARR year-over-year growth rate",
              25,
              "percent"
            )
          ]),
          record(
            `legitimate-${subjectRole}-multiple`,
            [
              {
                ...numericFact(
                  `legitimate-${subjectRole}-multiple-value`,
                  "Evidence-backed SaaS EV/revenue multiple",
                  8,
                  "x"
                ),
                metric: "ev-revenue-multiple",
                subjectRole,
                researchIntent: "target-gap"
              }
            ],
            {
              sourceClass: "market-data"
            }
          )
        ]),
        "software-saas"
      );

      expectConcludedBase(result, "enterpriseValue", 800);
    }
  );

  it("uses the latest cutoff-eligible fact period instead of fact-id order", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("saas-period-selection", [
          numericFact(
            "a-old-arr",
            "Annual recurring revenue ARR",
            50,
            "USD millions",
            { endDate: "2024-12-31" }
          ),
          numericFact(
            "m-post-cutoff-arr",
            "Annual recurring revenue ARR",
            999,
            "USD millions",
            { endDate: "2026-12-31" }
          ),
          numericFact(
            "z-latest-eligible-arr",
            "Annual recurring revenue ARR",
            100,
            "USD millions",
            { endDate: "2025-12-31" }
          ),
          numericFact(
            "saas-growth",
            "ARR year-over-year growth rate",
            25,
            "percent",
            { endDate: "2025-12-31" }
          ),
          numericFact(
            "saas-multiple",
            "Peer EV/revenue multiple",
            8,
            "x",
            { instantDate: "2026-03-24" }
          )
        ])
      ]),
      "software-saas"
    );

    expectConcludedBase(result, "enterpriseValue", 800);
  });

  it("abstains when latest SaaS operating and growth periods conflict", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("saas-period-mismatch", [
          numericFact(
            "saas-arr",
            "Annual recurring revenue ARR",
            100,
            "USD millions",
            { endDate: "2025-12-31" }
          ),
          numericFact(
            "saas-growth",
            "ARR year-over-year growth rate",
            25,
            "percent",
            { endDate: "2024-12-31" }
          ),
          numericFact(
            "saas-multiple",
            "Peer EV/revenue multiple",
            8,
            "x",
            { instantDate: "2026-03-24" }
          )
        ])
      ]),
      "software-saas"
    );

    expect(result.enterpriseValue).toMatchObject({
      status: "abstained",
      abstention: {
        reasonCode: "software-saas-period-mismatch"
      }
    });
  });

  it("abstains instead of choosing between conflicting same-period metrics by id", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("saas-same-period-conflict", [
          numericFact(
            "a-arr",
            "Annual recurring revenue ARR",
            100,
            "USD millions"
          ),
          numericFact(
            "z-arr",
            "Annual recurring revenue ARR",
            120,
            "USD millions"
          ),
          numericFact(
            "saas-growth",
            "ARR year-over-year growth rate",
            25,
            "percent"
          ),
          numericFact(
            "saas-multiple",
            "Peer EV/revenue multiple",
            8,
            "x"
          )
        ])
      ]),
      "software-saas"
    );

    expect(result.enterpriseValue.status).toBe("abstained");
  });

  it("uses book equity rather than generic enterprise value for financial services", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("financial", [
          numericFact("financial-book", "Tangible book value", 500, "USD millions"),
          numericFact(
            "financial-multiple",
            "Peer price-to-book multiple",
            2,
            "x"
          )
        ])
      ]),
      "financial-services"
    );

    expect(result.enterpriseValue).toMatchObject({
      status: "abstained",
      abstention: {
        reasonCode: "financial-services-enterprise-value-not-primary"
      }
    });
    expectConcludedBase(result, "totalEquityValue", 1_000);
  });

  it("validates marketplace take rate before applying a revenue multiple", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("marketplace", [
          numericFact(
            "marketplace-revenue",
            "Net marketplace revenue",
            200,
            "USD millions"
          ),
          numericFact(
            "marketplace-gmv",
            "Gross merchandise value GMV",
            1_000,
            "USD millions"
          ),
          numericFact("marketplace-take-rate", "Take rate", 20, "percent"),
          numericFact(
            "marketplace-multiple",
            "Peer marketplace net revenue multiple",
            4,
            "x"
          )
        ])
      ]),
      "marketplace"
    );

    expectConcludedBase(result, "enterpriseValue", 800);
  });

  it("applies an evidence-derived probability to biotech unrisked NPV", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("biotech", [
          numericFact(
            "biotech-unrisked-npv",
            "Program unrisked NPV",
            1_000,
            "USD millions"
          ),
          numericFact(
            "biotech-probability",
            "Probability of technical and regulatory success",
            40,
            "percent"
          )
        ])
      ]),
      "biotech-rnpv"
    );

    expectConcludedBase(result, "enterpriseValue", 400);
    expect(result.enterpriseValue).toMatchObject({
      status: "concluded",
      basis: {
        method: "risk-adjusted-npv"
      }
    });
  });

  it("calculates asset-based equity from gross assets less associated liabilities", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("assets", [
          numericFact("gross-assets", "Gross asset value", 1_000, "USD millions"),
          numericFact(
            "asset-liabilities",
            "Portfolio liabilities",
            300,
            "USD millions"
          )
        ])
      ]),
      "asset-based"
    );

    expectConcludedBase(result, "totalEquityValue", 700);
    expect(result.totalEquityValue).toMatchObject({
      status: "concluded",
      basis: {
        method: "asset-based"
      }
    });
  });

  it("rejects an asset bridge assembled from explicitly different periods", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("asset-period-mismatch", [
          numericFact(
            "gross-assets",
            "Gross asset value",
            1_000,
            "USD millions",
            { instantDate: "2025-12-31" }
          ),
          numericFact(
            "asset-liabilities",
            "Portfolio liabilities",
            300,
            "USD millions",
            { instantDate: "2024-12-31" }
          )
        ])
      ]),
      "asset-based"
    );

    expect(result.totalEquityValue).toMatchObject({
      status: "abstained",
      abstention: {
        reasonCode: "asset-based-period-mismatch"
      }
    });
  });

  it("uses EBITDA and a compatible multiple on the general fallback route", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("general", [
          numericFact("general-ebitda", "Adjusted EBITDA", 50, "USD millions"),
          numericFact("general-multiple", "Peer EBITDA multiple", 10, "x")
        ])
      ]),
      "general-private-company"
    );

    expectConcludedBase(result, "enterpriseValue", 500);
  });

  it("keeps enterprise value but abstains from an equity bridge with mismatched balance-sheet dates", () => {
    const result = valueWithRoutePlugin(
      ledger([
        record("general-equity-period-mismatch", [
          numericFact(
            "general-ebitda",
            "Adjusted EBITDA",
            50,
            "USD millions",
            { endDate: "2025-12-31" }
          ),
          numericFact(
            "general-multiple",
            "Peer EBITDA multiple",
            10,
            "x",
            { instantDate: "2026-03-24" }
          ),
          numericFact(
            "general-cash",
            "Cash and cash equivalents",
            20,
            "USD millions",
            { instantDate: "2025-12-31" }
          ),
          numericFact(
            "general-debt",
            "Total debt",
            10,
            "USD millions",
            { instantDate: "2024-12-31" }
          )
        ])
      ]),
      "general-private-company"
    );

    expectConcludedBase(result, "enterpriseValue", 500);
    expect(result.totalEquityValue).toMatchObject({
      status: "abstained",
      abstention: {
        reasonCode: "general-private-company-missing-equity-bridge"
      }
    });
  });

  it("keeps distinct route-specific gaps when valuation inputs are missing", () => {
    const sparseLedger = ledger([
      record("sparse", [
        textFact("sparse-fact", "Example Systems, Inc. has a private business.")
      ])
    ]);
    const reasons = [
      valueWithRoutePlugin(sparseLedger, "software-saas").enterpriseValue,
      valueWithRoutePlugin(sparseLedger, "marketplace").enterpriseValue,
      valueWithRoutePlugin(sparseLedger, "biotech-rnpv").enterpriseValue,
      valueWithRoutePlugin(sparseLedger, "general-private-company").enterpriseValue
    ].map((conclusion) =>
      conclusion.status === "abstained"
        ? conclusion.abstention.reasonCode
        : "unexpected-conclusion"
    );
    const asset = valueWithRoutePlugin(sparseLedger, "asset-based").totalEquityValue;
    const financial = valueWithRoutePlugin(
      sparseLedger,
      "financial-services"
    ).totalEquityValue;

    expect(new Set(reasons).size).toBe(reasons.length);
    expect(asset).toMatchObject({
      status: "abstained",
      abstention: {
        reasonCode: "asset-based-missing-nav-inputs"
      }
    });
    expect(financial).toMatchObject({
      status: "abstained",
      abstention: {
        reasonCode: "financial-services-missing-equity-multiple-inputs"
      }
    });
  });

  it("reuses the existing recent-secondary implementation only for the transaction plugin", () => {
    const transactionLedger = ledger([
      record("secondary", [
        textFact(
          "transaction-date",
          "The secondary share sale completed on 2025-12-31.",
          "2025-12-31"
        ),
        numericFact(
          "headline-valuation",
          "The secondary share sale established an implied headline valuation.",
          2,
          "USD billions"
        ),
        textFact(
          "transaction-type",
          "The transaction was a secondary share sale.",
          "secondary"
        )
      ])
    ]);

    expect(routeValuationPlugin("recent-transaction").value(transactionLedger)).toEqual(
      valueFromRecentSecondaryTransaction(transactionLedger, "recent-transaction")
    );
  });
});
