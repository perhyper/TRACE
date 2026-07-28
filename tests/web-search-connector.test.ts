import { describe, expect, it } from "vitest";

import type {
  EvidenceBundle
} from "../src/providers/evidence-bundle.js";
import {
  evidenceBundleSchema,
  normalizeEvidenceBundle
} from "../src/providers/evidence-bundle.js";
import type {
  BraveWebSearchOptions,
  BraveWebSearchResponse
} from "../src/providers/brave-search.js";
import type {
  ResearchConnectorContext,
  ResearchTask
} from "../src/research/contracts.js";
import {
  BraveWebSearchConnector
} from "../src/research/connectors/web-search.js";
import {
  runTraceAnalyzer
} from "../src/runtime/analyzer.js";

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

const context = {
  target,
  measurementDate: "2026-03-24",
  decisionMode: "full-analysis",
  now: "2026-07-30T12:00:00Z",
  signal: undefined
} satisfies ResearchConnectorContext;

function task(
  overrides: Partial<ResearchTask["query"]> = {}
): ResearchTask {
  return {
    id: "web-initial-route-gap",
    missingInformationId: "missing-route-defining-business-model-evidence",
    connectorId: "brave-web-search",
    sourceType: "web",
    query: {
      kind: "autonomous-web-search",
      provider: "brave",
      query:
        "\"Example Cloud Ltd\" subscription software revenue official",
      stage: "initial",
      maxResults: 3,
      apiKeyEnv: "BRAVE_SEARCH_API_KEY",
      searchLanguage: "en",
      excludedUrls: [],
      snippetsAreEvidence: false,
      ...overrides
    },
    budgetCost: 4,
    priority: 95
  };
}

function discovery(
  results: BraveWebSearchResponse["results"]
): BraveWebSearchResponse {
  return {
    provider: "brave-web-search",
    kind: "discovery-metadata",
    endpoint: "https://api.search.brave.com/res/v1/web/search",
    query:
      "\"Example Cloud Ltd\" subscription software revenue official",
    safesearch: "strict",
    searchLanguage: "en",
    requestedCount: 3,
    retrievedAt: context.now,
    retrievalPolicy: "revalidate-with-pinned-document-provider",
    results
  };
}

describe("Brave autonomous web search connector", () => {
  it("uses discovery only to reacquire natural-language source evidence", async () => {
    let searchOptions: BraveWebSearchOptions | undefined;
    const connector = new BraveWebSearchConnector({
      resolveApiKey: (name) =>
        name === "BRAVE_SEARCH_API_KEY" ? "test-secret" : undefined,
      search: (options) => {
        searchOptions = options;

        return Promise.resolve(discovery([
          {
            rank: 1,
            title: "Example Cloud company profile",
            url: "https://blocked.example/profile",
            discoverySnippet:
              "SNIPPET_ONLY_SENTINEL must never enter the evidence ledger."
          },
          {
            rank: 2,
            title: "Unusable Example Cloud report",
            url: "https://research.example/unusable",
            discoverySnippet:
              "SNIPPET_ONLY_SENTINEL must never enter the evidence ledger."
          },
          {
            rank: 3,
            title: "Example Cloud product report",
            url: "https://research.example/example-cloud",
            discoverySnippet:
              "SNIPPET_ONLY_SENTINEL must never enter the evidence ledger."
          }
        ]));
      },
      document: {
        acquire: (inputUrl) => {
          if (String(inputUrl).endsWith("/unusable")) {
            return Promise.reject(
              new Error("simulated unusable discovery candidate")
            );
          }

          return Promise.resolve({
            sourceUrl: String(inputUrl),
            finalUrl: String(inputUrl),
            retrievedAt: context.now,
            kind: "text",
            contentType: "text/plain",
            documentHash: {
              algorithm: "sha256",
              value:
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              contentType: "text/plain",
              byteLength: 180
            },
            titleCandidates: [
              {
                value: "Example Cloud product report",
                source: "document"
              }
            ],
            publishedDateCandidates: [
              {
                value: "2026-03-01",
                source: "document"
              }
            ],
            normalizedText:
              "Example Cloud Ltd provides subscription SaaS collaboration software. " +
              "Example Cloud Ltd serves product teams through paid cloud plans and reports recurring revenue.",
            pageCount: 1,
            tableTextCandidates: []
          });
        }
      }
    });
    const result = await connector.execute(
      task({
        allowedDomains: ["research.example"],
        excludedUrls: ["https://blocked.example/profile"]
      }),
      context
    );

    expect(result.status).toBe("acquired");
    expect(searchOptions).toMatchObject({
      apiKey: "test-secret",
      count: 3,
      safesearch: "strict",
      searchLanguage: "en"
    });

    if (result.status !== "acquired") {
      throw new Error("Expected reacquired web evidence");
    }

    expect(result.source).toMatchObject({
      connectorId: "brave-web-search",
      sourceType: "web",
      sourceUrl: "https://research.example/example-cloud"
    });
    expect(result.attemptedSourceUrls).toEqual([
      "https://research.example/unusable",
      "https://research.example/example-cloud"
    ]);
    expect(JSON.stringify(result)).not.toContain("SNIPPET_ONLY_SENTINEL");
    expect(JSON.stringify(result)).not.toContain("test-secret");
    expect(
      result.sourceRecords.flatMap((record) =>
        record.observedFacts.filter(
          (fact) => fact.subjectRole === "target"
        )
      )
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          statement:
            "Example Cloud Ltd provides subscription SaaS collaboration software."
        })
      ])
    );

    const ledger = normalizeEvidenceBundle(
      evidenceBundleSchema.parse({
        schemaVersion: "trace.evidence-bundle.v1",
        target,
        measurementDate: context.measurementDate,
        decisionMode: context.decisionMode,
        sourceRecords: [
          {
            id: "existing-audited-identity",
            sourceUrl: "https://registry.example/example-cloud",
            sourceTitle: "Example Cloud audited identity record",
            retrievedDate: "2026-03-24",
            publishedDate: "2026-03-01",
            sourceClass: "audited-filing",
            epistemicClass: "extracted",
            shortExcerpt:
              "Example Cloud Ltd reported annual revenue in its accounts.",
            observedFacts: [
              {
                id: "existing-target-identity",
                statement:
                  "Example Cloud Ltd is the resolved reporting entity.",
                epistemicClass: "observed",
                subjectRole: "target",
                value: "Example Cloud Ltd"
              },
              {
                id: "existing-target-revenue",
                statement: "Example Cloud Ltd reported annual revenue.",
                epistemicClass: "extracted",
                subjectRole: "target",
                value: "reported revenue"
              }
            ]
          },
          ...result.sourceRecords
        ],
        failedNotes: []
      })
    );
    const analysis = runTraceAnalyzer(ledger);

    expect(analysis.route).toMatchObject({
      status: "selected",
      selectedRoute: "software-saas"
    });
  });

  it("does not call the provider when the configured credential is absent", async () => {
    let searchCalls = 0;
    const connector = new BraveWebSearchConnector({
      search: () => {
        searchCalls += 1;

        return Promise.resolve(discovery([]));
      }
    });
    const result = await connector.execute(task(), context);

    expect(searchCalls).toBe(0);
    expect(result).toMatchObject({
      status: "failed",
      failure: {
        code: "brave-search-api-key-missing",
        retryable: false
      }
    });
  });

  it("turns exhausted candidate documents into a query-expansion signal", async () => {
    const connector = new BraveWebSearchConnector({
      resolveApiKey: () => "test-secret",
      search: () =>
        Promise.resolve(discovery([
          {
            rank: 1,
            title: "Blocked result",
            url: "https://research.example/blocked",
            discoverySnippet: "Discovery only."
          }
        ])),
      document: {
        acquire: () =>
          Promise.reject(new Error("simulated document access failure"))
      }
    });
    const result = await connector.execute(task(), context);

    expect(result).toMatchObject({
      status: "failed",
      attemptedSourceUrls: ["https://research.example/blocked"],
      failure: {
        code: "brave-search-all-candidates-failed",
        retryable: true,
        sourceUrl: "https://research.example/blocked"
      }
    });
  });
});
