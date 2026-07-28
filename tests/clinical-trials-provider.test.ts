import { describe, expect, it, vi } from "vitest";

import {
  fetchClinicalTrialsBySponsor
} from "../src/providers/clinical-trials.js";

function clinicalTrialsResponse(): Response {
  return new Response(
    JSON.stringify({
      totalCount: 2,
      studies: [
        study("NCT00000001", "2024-01-10", "2025-01-15"),
        study("NCT00000002", "2024-02-10", "2026-01-15")
      ]
    }),
    {
      headers: {
        "content-type": "application/json"
      }
    }
  );
}

function study(nctId: string, firstPosted: string, lastUpdated: string) {
  return {
    protocolSection: {
      identificationModule: {
        nctId,
        briefTitle: "A study of Example-101",
        organization: {
          fullName: "Example Bio"
        }
      },
      statusModule: {
        overallStatus: "RECRUITING",
        studyFirstPostDateStruct: {
          date: firstPosted,
          type: "ACTUAL"
        },
        lastUpdatePostDateStruct: {
          date: lastUpdated,
          type: "ACTUAL"
        }
      },
      sponsorCollaboratorsModule: {
        leadSponsor: {
          name: "Example Bio",
          class: "INDUSTRY"
        }
      },
      designModule: {
        studyType: "INTERVENTIONAL",
        phases: ["PHASE2"],
        enrollmentInfo: {
          count: 120,
          type: "ESTIMATED"
        }
      },
      conditionsModule: {
        conditions: ["Example disease"]
      },
      armsInterventionsModule: {
        interventions: [
          {
            type: "DRUG",
            name: "Example-101"
          }
        ]
      },
      outcomesModule: {
        primaryOutcomes: [
          {
            measure: "Progression-free survival"
          }
        ]
      }
    },
    hasResults: false
  };
}

describe("ClinicalTrials.gov provider", () => {
  it("normalizes sponsor studies and excludes current records updated after cutoff", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.resolve(clinicalTrialsResponse())
    );

    const result = await fetchClinicalTrialsBySponsor({
      sponsor: "Example Bio",
      measurementDate: "2025-12-31",
      retrievedDate: "2026-07-28",
      fetchImplementation
    });

    expect(fetchImplementation).toHaveBeenCalledOnce();
    const requestedUrl = fetchImplementation.mock.calls[0]?.[0];
    expect(
      requestedUrl instanceof URL
        ? requestedUrl.href
        : typeof requestedUrl === "string"
          ? requestedUrl
          : requestedUrl?.url
    ).toContain("query.spons=Example+Bio");
    expect(result.totalReturned).toBe(2);
    expect(result.skippedPostCutoffNctIds).toEqual(["NCT00000002"]);
    expect(result.sourceRecords).toHaveLength(1);

    const record = result.sourceRecords[0];
    expect(record).toMatchObject({
      id: "clinicaltrials-nct00000001",
      sourceClass: "government",
      publishedDate: "2024-01-10",
      effectiveDate: "2025-01-15"
    });
    expect(record?.observedFacts.map((fact) => fact.id)).toEqual([
      "nct00000001-sponsor",
      "nct00000001-status",
      "nct00000001-phase",
      "nct00000001-enrollment",
      "nct00000001-conditions",
      "nct00000001-interventions",
      "nct00000001-primary-outcomes"
    ]);
    expect(record?.observedFacts).toContainEqual(
      expect.objectContaining({
        id: "nct00000001-phase",
        value: ["PHASE2"]
      })
    );
  });

  it("validates sponsor, limits, HTTP status, and response size", async () => {
    await expect(
      fetchClinicalTrialsBySponsor({
        sponsor: " ",
        measurementDate: "2025-12-31",
        retrievedDate: "2026-07-28"
      })
    ).rejects.toThrow("sponsor");

    await expect(
      fetchClinicalTrialsBySponsor({
        sponsor: "Example Bio",
        measurementDate: "2025-12-31",
        retrievedDate: "2026-07-28",
        maxStudies: 1_001
      })
    ).rejects.toThrow("maxStudies");

    const failedFetch = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response("unavailable", {
        status: 429
      }))
    );
    await expect(
      fetchClinicalTrialsBySponsor({
        sponsor: "Example Bio",
        measurementDate: "2025-12-31",
        retrievedDate: "2026-07-28",
        fetchImplementation: failedFetch
      })
    ).rejects.toThrow("HTTP 429");

    const oversizedFetch = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response("{}", {
        headers: {
          "content-length": "100"
        }
      }))
    );
    await expect(
      fetchClinicalTrialsBySponsor({
        sponsor: "Example Bio",
        measurementDate: "2025-12-31",
        retrievedDate: "2026-07-28",
        fetchImplementation: oversizedFetch,
        maxResponseBytes: 10
      })
    ).rejects.toThrow("maxResponseBytes");
  });
});
