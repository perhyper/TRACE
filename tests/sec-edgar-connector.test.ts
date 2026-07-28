import { describe, expect, it, vi } from "vitest";

import {
  SecEdgarCompanyFactsConnector
} from "../src/research/connectors/sec-edgar.js";

function context() {
  return {
    target: {
      legalName: "Example Inc.",
      jurisdiction: "US",
      identifiers: [
        {
          scheme: "ticker" as const,
          value: "EXM",
          jurisdiction: "US"
        }
      ],
      identityConfidence: "resolved" as const
    },
    measurementDate: "2025-12-31",
    decisionMode: "full-analysis" as const,
    now: "2026-07-28T12:00:00Z",
    signal: undefined
  };
}

function task(query: Record<string, string | number>) {
  return {
    id: "sec-peer-facts",
    missingInformationId: "missing-financial-inputs",
    connectorId: "sec-edgar-companyfacts",
    sourceType: "sec-edgar" as const,
    query,
    budgetCost: 1,
    priority: 90
  };
}

describe("SEC EDGAR research connector", () => {
  it("returns cutoff-eligible company facts with acquired-source provenance", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(
        JSON.stringify({
          cik: 320193,
          entityName: "Example Inc.",
          facts: {
            "us-gaap": {
              Revenues: {
                label: "Revenue",
                description: "Revenue.",
                units: {
                  USD: [
                    {
                      start: "2024-01-01",
                      end: "2024-12-31",
                      val: 500_000_000,
                      accn: "0000320193-25-000001",
                      form: "10-K",
                      filed: "2025-02-01"
                    }
                  ]
                }
              }
            }
          }
        }),
        {
          headers: {
            "content-type": "application/json"
          }
        }
      ))
    );
    const connector = new SecEdgarCompanyFactsConnector({
      fetchImplementation
    });
    const result = await connector.execute(
      task({
        kind: "sec-companyfacts",
        cik: "320193",
        userAgent: "TRACE research contact@example.com"
      }),
      context()
    );

    expect(result.status).toBe("acquired");

    if (result.status !== "acquired") {
      throw new Error("Expected SEC acquisition");
    }

    expect(result.source).toMatchObject({
      connectorId: "sec-edgar-companyfacts",
      sourceType: "sec-edgar",
      retrievedAt: "2026-07-28T12:00:00Z"
    });
    expect(result.sourceRecords[0]?.observedFacts[0]).toMatchObject({
      value: 500_000_000,
      unit: "USD",
      metric: "revenue",
      subjectRole: "target"
    });

    const differentTargetContext = {
      ...context(),
      target: {
        ...context().target,
        legalName: "Different Holdings Ltd."
      }
    };
    const mismatch = await connector.execute(
      task({
        kind: "sec-companyfacts",
        cik: "320193",
        userAgent: "TRACE research contact@example.com"
      }),
      differentTargetContext
    );
    expect(mismatch).toMatchObject({
      status: "failed",
      failure: {
        code: "sec-target-identity-mismatch",
        retryable: false
      }
    });

    const peer = await connector.execute(
      task({
        kind: "sec-companyfacts",
        cik: "320193",
        userAgent: "TRACE research contact@example.com",
        subjectRole: "peer"
      }),
      differentTargetContext
    );
    expect(peer.status).toBe("acquired");

    if (peer.status !== "acquired") {
      throw new Error("Expected peer-scoped SEC evidence");
    }

    expect(
      peer.sourceRecords[0]?.observedFacts.every(
        (fact) => fact.subjectRole === "peer"
      )
    ).toBe(true);
  });

  it("returns a structured failure for an invalid query", async () => {
    const connector = new SecEdgarCompanyFactsConnector();
    const result = await connector.execute(
      task({
        kind: "sec-companyfacts",
        cik: "bad",
        userAgent: "TRACE"
      }),
      context()
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        stage: "extraction",
        code: "invalid-sec-companyfacts-query",
        retryable: false
      }
    });
  });
});
