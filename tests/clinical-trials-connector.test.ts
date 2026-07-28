import { describe, expect, it, vi } from "vitest";

import type {
  ResearchConnectorContext,
  ResearchTask
} from "../src/research/contracts.js";
import {
  ClinicalTrialsStudyConnector
} from "../src/research/connectors/clinical-trials.js";

const task = {
  id: "fetch-nct02993146",
  missingInformationId: "missing-clinical-stage",
  connectorId: "clinical-trials-v2-study",
  sourceType: "clinical-trials",
  query: {
    kind: "clinical-trial-by-nct",
    nctId: "NCT02993146"
  },
  budgetCost: 1,
  priority: 90
} satisfies ResearchTask;

const context = {
  target: {
    legalName: "Example Therapeutics Inc.",
    jurisdiction: "US",
    identifiers: [
      {
        scheme: "other",
        value: "Example Therapeutics"
      }
    ],
    identityConfidence: "resolved"
  },
  measurementDate: "2026-03-24",
  decisionMode: "full-analysis",
  now: "2026-07-28T10:00:00Z",
  signal: undefined
} satisfies ResearchConnectorContext;

function studyPayload(lastUpdateDate = "2026-03-01") {
  return {
    protocolSection: {
      identificationModule: {
        nctId: "NCT02993146",
        briefTitle: "A Phase 1 Study of Example Drug",
        organization: {
          fullName: "Example Therapeutics Inc."
        }
      },
      statusModule: {
        overallStatus: "ACTIVE_NOT_RECRUITING",
        studyFirstPostDateStruct: {
          date: "2016-12-15",
          type: "ACTUAL"
        },
        lastUpdatePostDateStruct: {
          date: lastUpdateDate,
          type: "ACTUAL"
        }
      },
      sponsorCollaboratorsModule: {
        leadSponsor: {
          name: "Example Therapeutics Inc."
        }
      },
      conditionsModule: {
        conditions: ["Solid Tumor"]
      },
      designModule: {
        phases: ["PHASE1"],
        enrollmentInfo: {
          count: 42,
          type: "ACTUAL"
        }
      },
      armsInterventionsModule: {
        interventions: [
          {
            type: "DRUG",
            name: "Example Drug"
          }
        ]
      }
    }
  };
}

describe("ClinicalTrials.gov connector", () => {
  it("turns a bounded API response into hashed, dated evidence records", async () => {
    const body = JSON.stringify(studyPayload());
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(body, {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8"
        }
      }))
    );
    const connector = new ClinicalTrialsStudyConnector({
      fetchImplementation
    });
    const result = await connector.execute(task, context);

    expect(fetchImplementation).toHaveBeenCalledWith(
      "https://clinicaltrials.gov/api/v2/studies/NCT02993146",
      expect.objectContaining({
        method: "GET",
        redirect: "error"
      })
    );
    expect(result.status).toBe("acquired");

    if (result.status !== "acquired") {
      throw new Error("Expected acquired ClinicalTrials.gov evidence");
    }

    expect(result.source).toEqual(
      expect.objectContaining({
        connectorId: "clinical-trials-v2-study",
        sourceType: "clinical-trials",
        retrievedAt: context.now,
        publishedDate: "2026-03-01",
        effectiveDate: "2026-03-01",
        contentType: "application/json",
        byteLength: Buffer.byteLength(body)
      })
    );
    expect(result.source.documentHash?.value).toMatch(/^[a-f0-9]{64}$/u);
    expect(result.sourceRecords).toHaveLength(1);
    expect(result.sourceRecords[0]).toEqual(
      expect.objectContaining({
        id: "ctgov-nct02993146-2026-03-01",
        retrievedDate: "2026-07-28",
        publishedDate: "2026-03-01",
        sourceClass: "government",
        epistemicClass: "extracted"
      })
    );
    expect(result.sourceRecords[0]?.documentHash?.value).toBe(
      result.source.documentHash?.value
    );
    expect(
      result.sourceRecords[0]?.observedFacts.map((fact) => fact.id)
    ).toEqual(
      expect.arrayContaining([
        "ct-nct02993146-identity",
        "ct-nct02993146-status",
        "ct-nct02993146-sponsor",
        "ct-nct02993146-phases",
        "ct-nct02993146-enrollment",
        "ct-nct02993146-conditions",
        "ct-nct02993146-interventions"
      ])
    );
    expect(
      result.sourceRecords[0]?.observedFacts.every(
        (fact) => fact.subjectRole === "target"
      )
    ).toBe(true);

    const mismatch = await connector.execute(task, {
      ...context,
      target: {
        ...context.target,
        legalName: "Different Biotech Ltd."
      }
    });
    expect(mismatch).toMatchObject({
      status: "failed",
      failure: {
        code: "clinical-trial-target-identity-mismatch",
        retryable: false
      }
    });
  });

  it("refuses to emit evidence when the registry response lacks a full cutoff date", async () => {
    const connector = new ClinicalTrialsStudyConnector({
      fetchImplementation: () =>
        Promise.resolve(new Response(JSON.stringify(studyPayload("2026-03")), {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }))
    });
    const result = await connector.execute(task, context);

    expect(result.status).toBe("failed");

    if (result.status !== "failed") {
      throw new Error("Expected a cutoff-date extraction failure");
    }

    expect(result.failure.stage).toBe("extraction");
    expect(result.failure.code).toBe("missing-cutoff-date");
    expect(result.failure.retryable).toBe(false);
    expect(result.failure.sourceUrl).toBe(
      "https://clinicaltrials.gov/api/v2/studies/NCT02993146"
    );
  });

  it("marks transient API failures as retryable without fabricating evidence", async () => {
    const connector = new ClinicalTrialsStudyConnector({
      fetchImplementation: () =>
        Promise.resolve(new Response("temporarily unavailable", {
          status: 503
        }))
    });
    const result = await connector.execute(task, context);

    expect(result.status).toBe("failed");

    if (result.status !== "failed") {
      throw new Error("Expected a transient access failure");
    }

    expect(result.failure.stage).toBe("access");
    expect(result.failure.code).toBe("http-503");
    expect(result.failure.retryable).toBe(true);
  });

  it("enforces the response byte ceiling even without a content-length header", async () => {
    const connector = new ClinicalTrialsStudyConnector({
      fetchImplementation: () =>
        Promise.resolve(
          new Response(JSON.stringify(studyPayload()), {
            status: 200,
            headers: {
              "content-type": "application/json"
            }
          })
        ),
      maxResponseBytes: 32
    });
    const result = await connector.execute(task, context);

    expect(result.status).toBe("failed");

    if (result.status !== "failed") {
      throw new Error("Expected a response size failure");
    }

    expect(result.failure.stage).toBe("access");
    expect(result.failure.code).toBe("response-too-large");
    expect(result.failure.retryable).toBe(false);
  });
});
