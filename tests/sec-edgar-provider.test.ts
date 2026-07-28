import { describe, expect, it, vi } from "vitest";

import { fetchSecCompanyFacts } from "../src/providers/sec-edgar.js";

function secResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json"
    }
  });
}

function companyFactsFixture() {
  return {
    cik: 320193,
    entityName: "Example Software Inc.",
    facts: {
      "us-gaap": {
        RevenueFromContractWithCustomerExcludingAssessedTax: {
          label: "Revenue",
          description: "Revenue from contracts with customers.",
          units: {
            USD: [
              {
                start: "2024-01-01",
                end: "2024-12-31",
                val: 1_000_000_000,
                accn: "0000320193-25-000001",
                fy: 2024,
                fp: "FY",
                form: "10-K",
                filed: "2025-02-01"
              },
              {
                start: "2025-01-01",
                end: "2025-09-30",
                val: 900_000_000,
                accn: "0000320193-25-000099",
                fy: 2025,
                fp: "Q3",
                form: "10-Q",
                filed: "2025-11-01"
              },
              {
                start: "2025-01-01",
                end: "2025-12-31",
                val: 2_000_000_000,
                accn: "0000320193-26-000001",
                fy: 2025,
                fp: "FY",
                form: "10-K",
                filed: "2026-02-01"
              }
            ]
          }
        },
        Assets: {
          label: "Assets",
          description: "Total assets.",
          units: {
            USD: [
              {
                end: "2024-12-31",
                val: 3_000_000_000,
                accn: "0000320193-25-000001",
                fy: 2024,
                fp: "FY",
                form: "10-K",
                filed: "2025-02-01"
              }
            ]
          }
        },
        NetIncomeLoss: {
          label: "Net income",
          description: "Net income or loss.",
          units: {
            USD: [
              {
                start: "2024-01-01",
                end: "2024-12-31",
                val: 125_000_000,
                accn: "0000320193-25-000001",
                fy: 2024,
                fp: "FY",
                form: "10-K",
                filed: "2025-02-01"
              }
            ]
          }
        }
      }
    }
  };
}

function quarterlyRevenueOnlyFixture() {
  return {
    cik: 320193,
    entityName: "Quarterly Only Inc.",
    facts: {
      "us-gaap": {
        RevenueFromContractWithCustomerExcludingAssessedTax: {
          label: "Revenue",
          description: "Revenue from contracts with customers.",
          units: {
            USD: [
              {
                start: "2025-01-01",
                end: "2025-09-30",
                val: 750_000_000,
                accn: "0000320193-25-000099",
                fy: 2025,
                fp: "Q3",
                form: "10-Q",
                filed: "2025-11-01"
              }
            ]
          }
        }
      }
    }
  };
}

function debtFixture(totalAtLatestDate: boolean) {
  const latestAccession = "0000320193-25-000099";
  const totalFacts = [
    {
      end: "2024-12-31",
      val: 850_000_000,
      accn: "0000320193-25-000001",
      fy: 2024,
      fp: "FY",
      form: "10-K",
      filed: "2025-02-01"
    },
    ...(totalAtLatestDate
      ? [
          {
            end: "2025-09-30",
            val: 1_200_000_000,
            accn: latestAccession,
            fy: 2025,
            fp: "Q3",
            form: "10-Q",
            filed: "2025-11-01"
          }
        ]
      : [])
  ];

  return {
    cik: 320193,
    entityName: "Example Debt Inc.",
    facts: {
      "us-gaap": {
        LongTermDebtAndFinanceLeaseObligations: {
          label: "Long-term debt and finance lease obligations",
          description: "Reported total debt.",
          units: { USD: totalFacts }
        },
        LongTermDebtAndFinanceLeaseObligationsCurrent: {
          label: "Current debt and finance lease obligations",
          description: "Current portion including finance leases.",
          units: {
            USD: [
              {
                end: "2025-09-30",
                val: 100_000_000,
                accn: latestAccession,
                fy: 2025,
                fp: "Q3",
                form: "10-Q",
                filed: "2025-11-01"
              }
            ]
          }
        },
        LongTermDebtCurrent: {
          label: "Current long-term debt",
          description: "Overlapping narrower current-debt tag.",
          units: {
            USD: [
              {
                end: "2025-09-30",
                val: 80_000_000,
                accn: latestAccession,
                fy: 2025,
                fp: "Q3",
                form: "10-Q",
                filed: "2025-11-01"
              }
            ]
          }
        },
        LongTermDebtAndFinanceLeaseObligationsNoncurrent: {
          label: "Noncurrent debt and finance lease obligations",
          description: "Compatible noncurrent portion including finance leases.",
          units: {
            USD: [
              {
                end: "2025-09-30",
                val: 900_000_000,
                accn: latestAccession,
                fy: 2025,
                fp: "Q3",
                form: "10-Q",
                filed: "2025-11-01"
              }
            ]
          }
        }
      }
    }
  };
}

describe("SEC EDGAR company facts provider", () => {
  it("extracts latest cutoff-eligible concepts with provenance", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.resolve(secResponse(companyFactsFixture()))
    );

    const result = await fetchSecCompanyFacts({
      cik: "320193",
      measurementDate: "2025-12-31",
      retrievedDate: "2026-07-28",
      userAgent: "TRACE research contact@example.com",
      fetchImplementation
    });

    expect(fetchImplementation).toHaveBeenCalledOnce();
    expect(fetchImplementation.mock.calls[0]?.[0]).toBe(
      "https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json"
    );
    expect(result.sourceRecords).toHaveLength(1);
    expect(result.selectedConcepts).toEqual([
      "Assets",
      "NetIncomeLoss",
      "RevenueFromContractWithCustomerExcludingAssessedTax"
    ]);

    const record = result.sourceRecords[0];
    expect(record?.sourceClass).toBe("regulatory-filing");
    expect(record?.documentHash?.byteLength).toBeGreaterThan(0);
    expect(record?.observedFacts.map((fact) => fact.value)).toEqual([
      3_000_000_000,
      125_000_000,
      1_000_000_000
    ]);
    expect(
      record?.observedFacts.find((fact) => fact.value === 1_000_000_000)
        ?.statement
    ).toContain(
      "reported annual revenue"
    );
    expect(record?.observedFacts.some((fact) => fact.value === 900_000_000)).toBe(false);
    expect(record?.observedFacts.some((fact) => fact.value === 2_000_000_000)).toBe(false);
    expect(result.missingConceptGroups).toContain("cash");
  });

  it("omits quarterly or YTD revenue when no cutoff-eligible annual flow exists", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.resolve(secResponse(quarterlyRevenueOnlyFixture()))
    );
    const result = await fetchSecCompanyFacts({
      cik: "320193",
      measurementDate: "2025-12-31",
      retrievedDate: "2026-07-28",
      userAgent: "TRACE research contact@example.com",
      fetchImplementation
    });

    expect(result.sourceRecords).toEqual([]);
    expect(result.selectedConcepts).toEqual([]);
    expect(result.missingConceptGroups).toContain("revenue");
  });

  it("aggregates compatible current and noncurrent debt without adding overlapping current tags", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.resolve(secResponse(debtFixture(false)))
    );
    const result = await fetchSecCompanyFacts({
      cik: "320193",
      measurementDate: "2025-12-31",
      retrievedDate: "2026-07-28",
      userAgent: "TRACE research contact@example.com",
      fetchImplementation
    });
    const debtFact = result.sourceRecords[0]?.observedFacts[0];

    expect(result.selectedConcepts).toEqual([
      "LongTermDebtAndFinanceLeaseObligationsCurrent",
      "LongTermDebtAndFinanceLeaseObligationsNoncurrent"
    ]);
    expect(debtFact).toMatchObject({
      epistemicClass: "calculated",
      value: 1_000_000_000,
      unit: "USD",
      period: {
        instantDate: "2025-09-30"
      }
    });
    expect(debtFact?.statement).toContain(
      "by summing compatible SEC XBRL components"
    );
    expect(debtFact?.statement).toContain(
      "LongTermDebtAndFinanceLeaseObligationsCurrent 100000000 USD"
    );
    expect(debtFact?.statement).toContain(
      "LongTermDebtAndFinanceLeaseObligationsNoncurrent 900000000 USD"
    );
    expect(debtFact?.statement).not.toContain(" 1080000000 ");
    expect(result.missingConceptGroups).not.toContain("long-term debt");
  });

  it("prefers a reported total over component sums at the same balance-sheet date", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.resolve(secResponse(debtFixture(true)))
    );
    const result = await fetchSecCompanyFacts({
      cik: "320193",
      measurementDate: "2025-12-31",
      retrievedDate: "2026-07-28",
      userAgent: "TRACE research contact@example.com",
      fetchImplementation
    });
    const debtFact = result.sourceRecords[0]?.observedFacts[0];

    expect(result.selectedConcepts).toEqual([
      "LongTermDebtAndFinanceLeaseObligations"
    ]);
    expect(debtFact).toMatchObject({
      epistemicClass: "extracted",
      value: 1_200_000_000
    });
    expect(debtFact?.statement).not.toContain("by summing");
  });

  it("fails closed on an invalid CIK or missing SEC user agent", async () => {
    await expect(
      fetchSecCompanyFacts({
        cik: "not-a-cik",
        measurementDate: "2025-12-31",
        retrievedDate: "2026-07-28",
        userAgent: "TRACE"
      })
    ).rejects.toThrow("SEC CIK");

    await expect(
      fetchSecCompanyFacts({
        cik: "320193",
        measurementDate: "2025-12-31",
        retrievedDate: "2026-07-28",
        userAgent: ""
      })
    ).rejects.toThrow("User-Agent");
  });

  it("enforces response-size and HTTP failure limits", async () => {
    const oversizedFetch = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response("{}", {
        headers: {
          "content-length": "100"
        }
      }))
    );

    await expect(
      fetchSecCompanyFacts({
        cik: "320193",
        measurementDate: "2025-12-31",
        retrievedDate: "2026-07-28",
        userAgent: "TRACE research contact@example.com",
        fetchImplementation: oversizedFetch,
        maxResponseBytes: 10
      })
    ).rejects.toThrow("maxResponseBytes");

    const failedFetch = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response("unavailable", {
        status: 503
      }))
    );

    await expect(
      fetchSecCompanyFacts({
        cik: "320193",
        measurementDate: "2025-12-31",
        retrievedDate: "2026-07-28",
        userAgent: "TRACE research contact@example.com",
        fetchImplementation: failedFetch
      })
    ).rejects.toThrow("HTTP 503");
  });
});
