import { describe, expect, it } from "vitest";

import {
  evidenceBundleSchema
} from "../src/providers/evidence-bundle.js";
import type {
  EvidenceBundle,
  EvidenceBundleSourceRecord
} from "../src/providers/evidence-bundle.js";
import type {
  ResearchConnector
} from "../src/research/contracts.js";
import {
  runAdaptiveTraceResearch
} from "../src/research/trace-runtime.js";

const target = {
  legalName: "Example Cloud Ltd",
  jurisdiction: "GB",
  identifiers: [
    {
      scheme: "company-number",
      value: "12345678",
      jurisdiction: "GB"
    }
  ],
  identityConfidence: "resolved"
} satisfies EvidenceBundle["target"];

function fact(
  id: string,
  statement: string,
  value: string | number,
  unit?: string
) {
  return {
    id,
    statement,
    epistemicClass: "extracted" as const,
    value,
    ...(unit === undefined ? {} : { unit }),
    period: {
      endDate: "2025-12-31"
    }
  };
}

function record(
  id: string,
  facts: EvidenceBundleSourceRecord["observedFacts"],
  sourceClass: EvidenceBundleSourceRecord["sourceClass"]
): EvidenceBundleSourceRecord {
  return {
    id,
    sourceUrl: `https://evidence.example/${id}`,
    sourceTitle: `Example Cloud ${id}`,
    retrievedDate: "2026-07-28",
    publishedDate: "2026-03-01",
    sourceClass,
    epistemicClass: "extracted",
    shortExcerpt: "Example Cloud Ltd provides subscription SaaS software.",
    observedFacts: facts
  };
}

function initialBundle(): EvidenceBundle {
  return evidenceBundleSchema.parse({
    schemaVersion: "trace.evidence-bundle.v1",
    target,
    measurementDate: "2026-03-24",
    decisionMode: "full-analysis",
    sourceRecords: [
      record(
        "identity-and-revenue",
        [
          fact(
            "entity",
            "Example Cloud Ltd provides subscription SaaS software.",
            "Example Cloud Ltd"
          ),
          fact(
            "revenue",
            "Annual recurring revenue ARR",
            100,
            "USD millions"
          )
        ],
        "audited-filing"
      ),
      record(
        "product",
        [
          fact(
            "product",
            "Example Cloud Ltd sells cloud software subscriptions.",
            "cloud software subscriptions"
          )
        ],
        "company-primary"
      )
    ]
  });
}

describe("adaptive TRACE research runtime", () => {
  it("retries a valuation gap and upgrades a partial SaaS result", async () => {
    const connector: ResearchConnector = {
      id: "mock-market-data",
      sourceType: "document",
      execute: (_task, context) =>
        Promise.resolve({
          status: "acquired",
          source: {
            connectorId: "mock-market-data",
            sourceType: "document",
            sourceUrl: "https://market.example/saas-peers",
            sourceTitle: "SaaS peer metrics",
            retrievedAt: context.now,
            publishedDate: "2026-03-01"
          },
          sourceRecords: [
            record(
              "saas-peer-metrics",
              [
                fact("growth", "ARR year-over-year growth rate", 25, "percent"),
                fact("multiple", "Peer EV/revenue multiple", 8, "x")
              ],
              "market-data"
            )
          ]
        })
    };
    const result = await runAdaptiveTraceResearch({
      bundle: initialBundle(),
      planner: {
        plan: ({ missingInformation, attemptedTaskFingerprints }) => {
          const gap = missingInformation.find(
            (item) =>
              item.id === "missing-software-saas-market-multiple-inputs"
          );

          if (gap === undefined || attemptedTaskFingerprints.size > 0) {
            return [];
          }

          return [
            {
              id: "acquire-saas-peer-metrics",
              missingInformationId: gap.id,
              connectorId: connector.id,
              sourceType: connector.sourceType,
              query: {
                kind: "mock-market-data"
              },
              budgetCost: 1,
              priority: 100
            }
          ];
        }
      },
      connectors: new Map([[connector.id, connector]]),
      now: () => "2026-07-28T12:00:00Z"
    });

    expect(result.initialAnalysis.valuation.enterpriseValue.status).toBe(
      "abstained"
    );
    expect(result.research.tasksExecuted).toBe(1);
    expect(result.research.rounds[0]?.newEligibleEvidenceIds).toHaveLength(1);
    expect(result.finalAnalysis.route).toMatchObject({
      status: "selected",
      selectedRoute: "software-saas"
    });
    expect(result.finalAnalysis.valuation.enterpriseValue).toMatchObject({
      status: "concluded",
      range: {
        low: {
          amount: 640
        },
        base: {
          amount: 800
        },
        high: {
          amount: 960
        }
      },
      basis: {
        method: "market-multiple"
      }
    });
  });

});
