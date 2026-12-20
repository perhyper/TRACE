import { describe, expect, it } from "vitest";

import {
  evidenceBundleSchema
} from "../src/providers/evidence-bundle.js";
import type {
  EvidenceBundle
} from "../src/providers/evidence-bundle.js";
import type {
  BraveWebSearchResponse
} from "../src/providers/brave-search.js";
import {
  buildPlannedResearchRuntime
} from "../src/research/request.js";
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
  aliases: ["Example Cloud"],
  identityConfidence: "resolved"
} satisfies EvidenceBundle["target"];

function initialBundle(): EvidenceBundle {
  return evidenceBundleSchema.parse({
    schemaVersion: "trace.evidence-bundle.v1",
    target,
    measurementDate: "2026-03-24",
    decisionMode: "full-analysis",
    sourceRecords: [
      {
        id: "audited-identity-and-revenue",
        sourceUrl: "https://registry.example/example-cloud",
        sourceTitle: "Example Cloud audited accounts",
        retrievedDate: "2026-03-24",
        publishedDate: "2026-03-01",
        sourceClass: "audited-filing",
        epistemicClass: "extracted",
        shortExcerpt:
          "Example Cloud Ltd is the reporting entity and reported annual revenue.",
        observedFacts: [
          {
            id: "resolved-entity",
            statement: "Example Cloud Ltd is the reporting entity.",
            epistemicClass: "observed",
            subjectRole: "target",
            value: "Example Cloud Ltd"
          },
          {
            id: "reported-revenue",
            statement: "Example Cloud Ltd reported annual revenue.",
            epistemicClass: "extracted",
            subjectRole: "target",
            value: "reported annual revenue"
          }
        ]
      }
    ],
    failedNotes: []
  });
}

describe("autonomous natural-language web research", () => {
  it("uses a missing route gap to retrieve a fetched target clause and rerun routing", async () => {
    let searchCalls = 0;
    const discovery: BraveWebSearchResponse = {
      provider: "brave-web-search",
      kind: "discovery-metadata",
      endpoint: "https://api.search.brave.com/res/v1/web/search",
      query: "Example Cloud",
      safesearch: "strict",
      searchLanguage: "en",
      requestedCount: 3,
      retrievedAt: "2026-07-30T12:00:00Z",
      retrievalPolicy: "revalidate-with-pinned-document-provider",
      results: [
        {
          rank: 1,
          title: "Example Cloud product overview",
          url: "https://research.example/example-cloud-product",
          discoverySnippet:
            "DISCOVERY_SNIPPET_ONLY describes software but is not evidence."
        }
      ]
    };
    const runtime = buildPlannedResearchRuntime(
      {
        schemaVersion: "trace.research-plan.v1",
        sources: [],
        autonomousWeb: {
          provider: "brave",
          maxResultsPerQuery: 3,
          searchLanguage: "en"
        },
        cohort: {
          rationale:
            "Use scaled subscription software peers after route classification.",
          selectionDimensions: {
            businessModel: ["subscription software"],
            geography: ["global"],
            scale: ["growth-stage"],
            maturity: ["recurring revenue"]
          },
          namedPeers: [
            {
              name: "UiPath",
              rationale: "Workflow software comparator."
            },
            {
              name: "monday.com",
              rationale: "Workflow platform comparator."
            },
            {
              name: "Asana",
              rationale: "Work-management comparator."
            }
          ],
          excludedPeers: []
        },
        policy: {
          maxRounds: 1,
          maxTasks: 2,
          maxTasksPerRound: 2,
          maxBudgetUnits: 8,
          maxDocuments: 2,
          maxEvidenceRecords: 100
        }
      },
      {
        environment: {
          BRAVE_SEARCH_API_KEY: "test-secret"
        },
        autonomousWebOptions: {
          search: (options) => {
            searchCalls += 1;
            const isTargetQuery =
              options.query.includes("Example Cloud");

            return Promise.resolve({
              ...discovery,
              query: options.query,
              results: [
                {
                  rank: 1,
                  title: isTargetQuery
                    ? "Example Cloud product overview"
                    : "Public SaaS peer operating results",
                  url: isTargetQuery
                    ? "https://research.example/example-cloud-product"
                    : "https://research.example/public-saas-peer",
                  discoverySnippet:
                    "DISCOVERY_SNIPPET_ONLY is never admitted as evidence."
                }
              ]
            });
          },
          document: {
            acquire: (inputUrl) => {
              const isPeerSource =
                String(inputUrl) ===
                "https://research.example/public-saas-peer";

              return Promise.resolve({
                sourceUrl: String(inputUrl),
                finalUrl: String(inputUrl),
                retrievedAt: "2026-07-30T12:00:00Z",
                kind: "text",
                contentType: "text/plain",
                documentHash: {
                  algorithm: "sha256",
                  value:
                    isPeerSource
                      ? "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
                      : "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                  contentType: "text/plain",
                  byteLength: 170
                },
                titleCandidates: [
                  {
                    value: isPeerSource
                      ? "Public SaaS peer operating results"
                      : "Example Cloud product overview",
                    source: "document"
                  }
                ],
                publishedDateCandidates: [
                  {
                    value: "2026-03-10",
                    source: "document"
                  }
                ],
                normalizedText:
                  isPeerSource
                    ? "Public SaaS Peer plc reported year-over-year revenue growth of 30 percent."
                    : "Example Cloud Ltd operates subscription SaaS collaboration software. " +
                      "Example Cloud Ltd sells paid cloud plans to product teams.",
                pageCount: 1,
                tableTextCandidates: []
              });
            }
          }
        }
      }
    );
    const result = await runAdaptiveTraceResearch({
      bundle: initialBundle(),
      planner: runtime.planner,
      connectors: runtime.connectors,
      policy: {
        maxRounds: 1,
        maxTasks: 2,
        maxTasksPerRound: 2,
        maxBudgetUnits: 8,
        maxDocuments: 2,
        maxEvidenceRecords: 100
      },
      now: () => "2026-07-30T12:00:00Z"
    });

    expect(searchCalls).toBe(2);
    expect(result.initialAnalysis.route.status).toBe("abstained");
    expect(result.finalAnalysis.route).toMatchObject({
      status: "selected",
      selectedRoute: "software-saas"
    });
    expect(result.research.tasksExecuted).toBe(2);
    const targetExecution = result.research.rounds[0]?.executions.find(
      (execution) =>
        execution.task.query.kind === "autonomous-web-search" &&
        execution.task.query.intent === "target-gap"
    );

    expect(targetExecution?.task).toMatchObject({
      connectorId: "brave-web-search",
      sourceType: "web",
      query: {
        kind: "autonomous-web-search",
        intent: "target-gap",
        stage: "initial",
        snippetsAreEvidence: false
      }
    });
    expect(targetExecution?.result).toMatchObject({
      status: "acquired",
      attemptedSourceUrls: [
        "https://research.example/example-cloud-product"
      ]
    });
    expect(JSON.stringify(result.research.bundle)).not.toContain(
      "DISCOVERY_SNIPPET_ONLY"
    );
    expect(JSON.stringify(result.research.bundle)).not.toContain(
      "test-secret"
    );
  });
});
