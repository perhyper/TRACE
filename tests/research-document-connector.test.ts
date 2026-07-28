import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  normalizeEvidenceBundle
} from "../src/providers/evidence-bundle.js";
import type {
  ResearchFetch
} from "../src/providers/research-document.js";
import {
  ResearchDocumentConnector
} from "../src/research/connectors/document.js";
import {
  valueWithRoutePlugin
} from "../src/runtime/routes/registry.js";
import type {
  ResearchConnectorContext,
  ResearchTask
} from "../src/research/contracts.js";

const context: ResearchConnectorContext = {
  target: {
    legalName: "Example Labs Ltd",
    jurisdiction: "GB",
    identifiers: [
      {
        scheme: "company-number",
        value: "01234567",
        jurisdiction: "GB"
      }
    ],
    aliases: ["Example Labs"],
    identityConfidence: "resolved"
  },
  measurementDate: "2025-12-31",
  decisionMode: "full-analysis",
  now: "2026-07-28T06:15:00.000Z",
  signal: undefined
};

const resolvePublicHost = (): Promise<readonly string[]> =>
  Promise.resolve(["93.184.216.34"]);

function researchTask(
  query: ResearchTask["query"],
  missingInformationId = "missing-document-evidence"
): ResearchTask {
  return {
    id: "document-task-1",
    missingInformationId,
    connectorId: "research-document-url",
    sourceType: "document",
    query,
    budgetCost: 1,
    priority: 80
  };
}

function mockFetch(
  factory: () => Response
): {
  readonly implementation: ResearchFetch;
  readonly spy: ReturnType<typeof vi.fn<ResearchFetch>>;
} {
  const spy = vi.fn<ResearchFetch>(() => Promise.resolve(factory()));

  return {
    implementation: spy,
    spy
  };
}

describe("ResearchDocumentConnector", () => {
  it("converts normalized document and table text into provenance-preserving fact chunks", async () => {
    const longParagraph = Array.from(
      { length: 240 },
      (_, index) => `Evidence sentence ${String(index + 1)}.`
    ).join(" ");
    const html = `<!doctype html>
      <html>
        <head>
          <title>Example Evidence Report</title>
          <meta property="article:published_time" content="2025-10-04T08:30:00Z">
        </head>
        <body>
          <p>Example Labs Ltd research evidence.</p>
          <p>${longParagraph}</p>
          <table>
            <tr><th>Company</th><th>Metric</th><th>Value</th></tr>
            <tr><td>Example Labs Ltd</td><td>ARR</td><td>USD 25 million</td></tr>
          </table>
        </body>
      </html>`;
    const bodyBytes = new TextEncoder().encode(html);
    const fetchMock = mockFetch(
      () =>
        new Response(html, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8"
          }
        })
    );
    const connector = new ResearchDocumentConnector({
      documentOptions: {
        fetch: fetchMock.implementation,
        resolveHostname: resolvePublicHost,
        maxBytes: 100_000
      }
    });
    const result = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/reports/evidence.html",
        sourceClass: "company-primary"
      }),
      context
    );

    expect(result.status).toBe("acquired");

    if (result.status !== "acquired") {
      throw new Error("Expected acquired document evidence");
    }

    expect(
      result.sourceRecords.flatMap((record) => record.observedFacts)
    ).toContainEqual(
      expect.objectContaining({
        metric: "annual-recurring-revenue",
        subjectRole: "target",
        value: 25,
        unit: "USD millions"
      })
    );

    const expectedHash = createHash("sha256")
      .update(bodyBytes)
      .digest("hex");

    expect(fetchMock.spy).toHaveBeenCalledOnce();
    expect(result.source).toMatchObject({
      connectorId: "research-document-url",
      sourceType: "document",
      sourceUrl: "https://example.com/reports/evidence.html",
      sourceTitle: "Example Evidence Report",
      retrievedAt: context.now,
      publishedDate: "2025-10-04",
      contentType: "text/html",
      byteLength: bodyBytes.byteLength,
      documentHash: {
        algorithm: "sha256",
        value: expectedHash
      }
    });
    expect(result.sourceRecords.length).toBeGreaterThan(2);
    expect(
      result.sourceRecords.every(
        (record) =>
          record.shortExcerpt.length <= 1_000 &&
          record.observedFacts.every((fact) => fact.statement.length <= 1_000)
      )
    ).toBe(true);
    expect(
      result.sourceRecords.every(
        (record) =>
          record.sourceUrl === result.source.sourceUrl &&
          record.sourceClass === "company-primary" &&
          record.retrievedDate === "2026-07-28" &&
          record.documentHash?.value === expectedHash &&
          record.documentHash.contentType === "text/html" &&
          record.documentHash.byteLength === bodyBytes.byteLength
      )
    ).toBe(true);
    expect(
      result.sourceRecords.some((record) =>
        record.locator?.startsWith("table candidate 1 chunk")
      )
    ).toBe(true);
    expect(
      result.sourceRecords.some(
        (record) =>
          record.shortExcerpt ===
          "Company | Metric | Value\nExample Labs Ltd | ARR | USD 25 million"
      )
    ).toBe(true);
  });

  it("binds each valuation number to its own metric clause", async () => {
    const connector = new ResearchDocumentConnector({
      acquire: (inputUrl) =>
        Promise.resolve({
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
            byteLength: 240
          },
          titleCandidates: [
            {
              value: "Example Labs metrics",
              source: "url:path"
            }
          ],
          publishedDateCandidates: [
            {
              value: "2025-12-01",
              source: "test"
            }
          ],
          normalizedText:
            "Example Labs Ltd annual revenue was USD 100 million. " +
            "Example Labs Ltd cash balance was USD 10 million. " +
            "Example Labs Ltd total debt was USD 20 million. " +
            "Example Labs Ltd revenue year-over-year growth was 25 percent. " +
            "Peer EV/revenue multiple was 8x.",
          pageCount: 1,
          tableTextCandidates: []
        })
    });
    const result = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/metrics.txt",
        sourceClass: "company-primary"
      }),
      context
    );

    expect(result.status).toBe("acquired");

    if (result.status !== "acquired") {
      throw new Error("Expected bound metric evidence");
    }

    const typedFacts = result.sourceRecords.flatMap((record) =>
      record.observedFacts.filter((fact) => fact.metric !== undefined)
    );
    expect(
      typedFacts.map((fact) => [fact.metric, fact.value])
    ).toEqual(
      expect.arrayContaining([
        ["revenue", 100],
        ["cash", 10],
        ["debt", 20],
        ["revenue-growth", 25],
        ["ev-revenue-multiple", 8]
      ])
    );
    expect(
      typedFacts
        .filter((fact) => fact.metric === "ev-revenue-multiple")
        .map((fact) => fact.subjectRole)
    ).toEqual(["market"]);
    expect(
      typedFacts
        .filter((fact) => fact.metric !== "ev-revenue-multiple")
        .every((fact) => fact.subjectRole === "target")
    ).toBe(true);

    const ledger = normalizeEvidenceBundle({
      schemaVersion: "trace.evidence-bundle.v1",
      target: context.target,
      measurementDate: context.measurementDate,
      decisionMode: context.decisionMode,
      sourceRecords: result.sourceRecords,
      failedNotes: []
    });
    const valuation = valueWithRoutePlugin(ledger, "software-saas");

    expect(valuation.enterpriseValue).toMatchObject({
      status: "concluded",
      range: {
        base: {
          amount: 800
        }
      }
    });
    expect(valuation.totalEquityValue).toMatchObject({
      status: "concluded",
      range: {
        base: {
          amount: 790
        }
      }
    });
  });

  it("extracts a peer valuation separately from amount raised and scale context", async () => {
    const connector = new ResearchDocumentConnector({
      acquire: (inputUrl) =>
        Promise.resolve({
          sourceUrl: String(inputUrl),
          finalUrl: String(inputUrl),
          retrievedAt: context.now,
          kind: "text",
          contentType: "text/plain",
          documentHash: {
            algorithm: "sha256",
            value:
              "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            contentType: "text/plain",
            byteLength: 160
          },
          titleCandidates: [
            {
              value: "Peer Alpha financing",
              source: "url:path"
            }
          ],
          publishedDateCandidates: [
            {
              value: "2025-11-15",
              source: "test"
            }
          ],
          normalizedText:
            "Peer Alpha is a seed-stage SaaS company that raised USD 100 million at a USD 1 billion post-money valuation and has 120 employees. " +
            "The team raised USD 20 million previously. Headcount grew 20 percent to 100. " +
            "Peer Beta valuation rose from USD 1 billion to USD 2 billion.",
          pageCount: 1,
          tableTextCandidates: []
        })
    });
    const result = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/peer-alpha.txt",
        sourceClass: "news",
        subjectRole: "market"
      }),
      context
    );

    expect(result.status).toBe("acquired");

    if (result.status !== "acquired") {
      throw new Error("Expected acquired peer financing evidence");
    }

    const typedFacts = result.sourceRecords.flatMap((record) =>
      record.observedFacts.filter((fact) => fact.metric !== undefined)
    );

    expect(typedFacts).toContainEqual(
      expect.objectContaining({
        metric: "company-valuation",
        subjectRole: "market",
        value: 1,
        unit: "USD billions"
      })
    );
    expect(typedFacts).toContainEqual(
      expect.objectContaining({
        metric: "employee-count",
        subjectRole: "market",
        value: 120,
        unit: "employees"
      })
    );
    expect(
      typedFacts.some(
        (fact) =>
          fact.metric === "company-valuation" &&
          fact.value === 100
      )
    ).toBe(false);
    expect(
      typedFacts
        .filter((fact) => fact.metric === "employee-count")
        .map((fact) => fact.value)
    ).toEqual([120]);
    expect(typedFacts).toContainEqual(
      expect.objectContaining({
        statement:
          "Peer Beta valuation rose from USD 1 billion to USD 2 billion.",
        metric: "company-valuation",
        value: 2,
        unit: "USD billions"
      })
    );
    expect(
      typedFacts.some(
        (fact) =>
          fact.statement.startsWith("Peer Beta valuation") &&
          fact.value === 1
      )
    ).toBe(false);
  });

  it("extracts M&A transaction values without relabeling fundraising or company valuations", async () => {
    const connector = new ResearchDocumentConnector({
      acquire: (inputUrl) =>
        Promise.resolve({
          sourceUrl: String(inputUrl),
          finalUrl: String(inputUrl),
          retrievedAt: context.now,
          kind: "text",
          contentType: "text/plain",
          documentHash: {
            algorithm: "sha256",
            value:
              "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
            contentType: "text/plain",
            byteLength: 420
          },
          titleCandidates: [
            {
              value: "Comparable M&A transactions",
              source: "url:path"
            }
          ],
          publishedDateCandidates: [
            {
              value: "2025-11-20",
              source: "test"
            }
          ],
          normalizedText:
            "Peer Alpha was acquired for USD 600 million. " +
            "The transaction value was EUR 750 million. " +
            "Peer Beta announced a deal value of GBP 400 million. " +
            "The purchase price was USD 300 million. " +
            "Total consideration amounted to EUR 250 million. " +
            "Peer Gamma was acquired for USD 900 million after raising USD 90 million. " +
            "Buyer agreed to acquire Peer Zeta for USD 1.2 billion. " +
            "The acquisition of Peer Eta for EUR 450 million was announced. " +
            "Peer Alpha acquired customer leads for USD 50 million. " +
            "Peer Delta raised USD 100 million in funding. " +
            "Peer Epsilon completed a financing at a USD 2 billion post-money valuation.",
          pageCount: 1,
          tableTextCandidates: []
        })
    });
    const result = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/comparable-transactions.txt",
        sourceClass: "news",
        subjectRole: "market"
      }),
      context
    );

    expect(result.status).toBe("acquired");

    if (result.status !== "acquired") {
      throw new Error("Expected acquired M&A transaction evidence");
    }

    const typedFacts = result.sourceRecords.flatMap((record) =>
      record.observedFacts.filter((fact) => fact.metric !== undefined)
    );
    const transactionFacts = typedFacts.filter(
      (fact) => fact.metric === "transaction-value"
    );

    expect(
      transactionFacts.map((fact) => [
        fact.value,
        fact.unit,
        fact.subjectRole
      ])
    ).toEqual(
      expect.arrayContaining([
        [600, "USD millions", "market"],
        [750, "EUR millions", "market"],
        [400, "GBP millions", "market"],
        [300, "USD millions", "market"],
        [250, "EUR millions", "market"],
        [900, "USD millions", "market"],
        [1.2, "USD billions", "market"],
        [450, "EUR millions", "market"]
      ])
    );
    expect(transactionFacts).toHaveLength(8);
    expect(
      transactionFacts.some(
        (fact) =>
          fact.value === 50 ||
          fact.value === 90 ||
          fact.value === 100
      )
    ).toBe(false);
    expect(typedFacts).toContainEqual(
      expect.objectContaining({
        metric: "company-valuation",
        value: 2,
        unit: "USD billions",
        subjectRole: "market"
      })
    );
    expect(
      typedFacts.some(
        (fact) =>
          fact.metric === "transaction-value" &&
          fact.value === 2
      )
    ).toBe(false);
  });

  it.each([
    ["missing-document-evidence", "target-gap"],
    ["missing-peer-cohort-prior", "peer-cohort"],
    ["missing-peer-market-position", "peer-market-position"]
  ] as const)(
    "persists %s as the %s fact research intent",
    async (missingInformationId, expectedIntent) => {
      const connector = new ResearchDocumentConnector({
        acquire: (inputUrl) =>
          Promise.resolve({
            sourceUrl: String(inputUrl),
            finalUrl: String(inputUrl),
            retrievedAt: context.now,
            kind: "text",
            contentType: "text/plain",
            documentHash: {
              algorithm: "sha256",
              value:
                "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
              contentType: "text/plain",
              byteLength: 120
            },
            titleCandidates: [
              {
                value: "SaaS comparison multiples",
                source: "document"
              }
            ],
            publishedDateCandidates: [
              {
                value: "2025-11-20",
                source: "test"
              }
            ],
            normalizedText:
              "Public SaaS peers traded at a 20x EV/revenue multiple.",
            pageCount: 1,
            tableTextCandidates: []
          })
      });
      const result = await connector.execute(
        researchTask(
          {
            kind: "document-url",
            url: "https://example.com/saas-comparison-multiples.txt",
            sourceClass: "news",
            subjectRole: "market"
          },
          missingInformationId
        ),
        context
      );

      expect(result.status).toBe("acquired");

      if (result.status !== "acquired") {
        throw new Error("Expected acquired comparison evidence");
      }

      expect(
        result.sourceRecords.flatMap((record) => record.observedFacts)
          .every((fact) => fact.researchIntent === expectedIntent)
      ).toBe(true);
      expect(
        result.sourceRecords.flatMap((record) => record.observedFacts)
          .find((fact) => fact.metric === "ev-revenue-multiple")
      ).toMatchObject({
        subjectRole: "market",
        researchIntent: expectedIntent,
        value: 20
      });
    }
  );

  it("uses explicit task metadata and preserves post-cutoff dates for loop normalization", async () => {
    const fetchMock = mockFetch(
      () =>
        new Response("Example Labs Ltd publicly stated a milestone.", {
          headers: {
            "content-type": "text/plain"
          }
        })
    );
    const connector = new ResearchDocumentConnector({
      documentOptions: {
        fetch: fetchMock.implementation,
        resolveHostname: resolvePublicHost
      }
    });
    const result = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/milestone.txt",
        sourceClass: "news",
        title: "Explicit milestone title",
        publishedDate: "2026-01-15",
        effectiveDate: "2026-01-10"
      }),
      context
    );

    expect(result.status).toBe("acquired");

    if (result.status !== "acquired") {
      throw new Error("Expected acquired document evidence");
    }

    expect(result.source.sourceTitle).toBe("Explicit milestone title");
    expect(result.source.publishedDate).toBe("2026-01-15");
    expect(result.source.effectiveDate).toBe("2026-01-10");
    expect(result.sourceRecords[0]).toMatchObject({
      publishedDate: "2026-01-15",
      effectiveDate: "2026-01-10"
    });

    const normalized = normalizeEvidenceBundle({
      schemaVersion: "trace.evidence-bundle.v1",
      target: context.target,
      measurementDate: context.measurementDate,
      decisionMode: context.decisionMode,
      sourceRecords: result.sourceRecords,
      failedNotes: []
    });

    expect(normalized.evidence).toHaveLength(0);
    expect(normalized.excludedRecords).toHaveLength(
      result.sourceRecords.length
    );
    expect(
      normalized.excludedRecords.map((record) => record.reasonCode)
    ).toEqual(
      Array.from(
        { length: result.sourceRecords.length },
        () => "published-after-measurement-date"
      )
    );
  });

  it("does not promote unrelated clauses merely because the document mentions the target elsewhere", async () => {
    const connector = new ResearchDocumentConnector({
      acquire: (inputUrl) =>
        Promise.resolve({
          sourceUrl: String(inputUrl),
          finalUrl: String(inputUrl),
          retrievedAt: context.now,
          kind: "text",
          contentType: "text/plain",
          documentHash: {
            algorithm: "sha256",
            value:
              "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            contentType: "text/plain",
            byteLength: 240
          },
          titleCandidates: [],
          publishedDateCandidates: [
            {
              value: "2025-12-01",
              source: "test"
            }
          ],
          normalizedText:
            "Example Labs Ltd announced a new product. " +
            "Annual revenue was USD 999 million. " +
            "Another Company annual revenue was USD 200 million. " +
            "Example Labs Ltd annual revenue was USD 100 million.",
          pageCount: 1,
          tableTextCandidates: []
        })
    });
    const result = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/mixed-company-metrics.txt",
        sourceClass: "news"
      }),
      context
    );

    expect(result.status).toBe("acquired");

    if (result.status !== "acquired") {
      throw new Error("Expected conservatively attributed target evidence");
    }

    const targetRevenueFacts = result.sourceRecords.flatMap((record) =>
      record.observedFacts.filter(
        (fact) =>
          fact.metric === "revenue" &&
          fact.subjectRole === "target"
      )
    );

    expect(targetRevenueFacts.map((fact) => fact.value)).toEqual([100]);
    expect(
      targetRevenueFacts.every((fact) =>
        fact.statement.includes("Example Labs Ltd")
      )
    ).toBe(true);

    const contextualFacts = result.sourceRecords.flatMap((record) =>
      record.observedFacts.filter((fact) => fact.metric === undefined)
    );
    expect(
      contextualFacts.find((fact) =>
        fact.statement.startsWith("Annual revenue")
      )?.subjectRole
    ).toBe("market");
    expect(
      contextualFacts.find((fact) =>
        fact.statement.startsWith("Another Company")
      )?.subjectRole
    ).toBe("market");
    expect(
      contextualFacts
        .filter((fact) => fact.subjectRole === "target")
        .every((fact) => fact.statement.includes("Example Labs Ltd"))
    ).toBe(true);
  });

  it("rejects target-role identity mismatches and ambiguous dates for historical cutoffs", async () => {
    const acquire = () =>
      Promise.resolve({
        sourceUrl: "https://example.com/unknown.txt",
        finalUrl: "https://example.com/unknown.txt",
        retrievedAt: context.now,
        kind: "text" as const,
        contentType: "text/plain",
        documentHash: {
          algorithm: "sha256" as const,
          value:
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          contentType: "text/plain",
          byteLength: 80
        },
        titleCandidates: [],
        publishedDateCandidates: [
          {
            value: "March 25, 2026",
            source: "html:meta"
          }
        ],
        normalizedText: "Another Company reported annual revenue USD 20 million.",
        pageCount: 1,
        tableTextCandidates: []
      });
    const connector = new ResearchDocumentConnector({ acquire });
    const mismatch = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/unknown.txt",
        sourceClass: "news"
      }),
      context
    );

    expect(mismatch).toMatchObject({
      status: "failed",
      failure: {
        code: "document-target-identity-mismatch",
        retryable: false
      }
    });

    const market = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/unknown.txt",
        sourceClass: "news",
        subjectRole: "market"
      }),
      context
    );

    expect(market).toMatchObject({
      status: "failed",
      failure: {
        code: "document-date-unavailable-for-cutoff",
        retryable: false
      }
    });

    const peer = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/unknown.txt",
        sourceClass: "news",
        subjectRole: "peer",
        publishedDate: "2025-12-01"
      }),
      context
    );

    expect(peer.status).toBe("acquired");

    if (peer.status !== "acquired") {
      throw new Error("Expected explicitly dated peer-role evidence");
    }

    expect(peer.source.publishedDate).toBe("2025-12-01");
    expect(
      peer.sourceRecords.flatMap((record) => record.observedFacts)
        .every((fact) => fact.subjectRole === "peer")
    ).toBe(true);
  });

  it("rejects non-strict task queries before network access", async () => {
    const fetchMock = mockFetch(
      () =>
        new Response("unused", {
          headers: { "content-type": "text/plain" }
        })
    );
    const connector = new ResearchDocumentConnector({
      documentOptions: {
        fetch: fetchMock.implementation,
        resolveHostname: resolvePublicHost
      }
    });
    const result = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/report.txt",
        sourceClass: "news",
        unexpected: "not allowed"
      }),
      context
    );

    expect(result).toEqual({
      status: "failed",
      failure: {
        stage: "extraction",
        code: "invalid-document-url-query",
        note:
          "Document tasks require kind=document-url, an HTTPS URL, a non-authoritative sourceClass, and optional subjectRole, title, publishedDate, or effectiveDate fields.",
        retryable: false,
        attemptedAt: context.now
      }
    });
    expect(fetchMock.spy).not.toHaveBeenCalled();
  });

  it("maps retryable HTTP failures to access ConnectorFailure", async () => {
    const fetchMock = mockFetch(
      () =>
        new Response("temporarily unavailable", {
          status: 503,
          headers: { "content-type": "text/plain" }
        })
    );
    const connector = new ResearchDocumentConnector({
      documentOptions: {
        fetch: fetchMock.implementation,
        resolveHostname: resolvePublicHost
      }
    });
    const result = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/report.txt",
        sourceClass: "news",
        title: "Expected report"
      }),
      context
    );

    expect(result).toEqual({
      status: "failed",
      failure: {
        stage: "access",
        code: "http-status",
        note: "Research document returned HTTP 503.",
        retryable: true,
        attemptedAt: context.now,
        sourceUrl: "https://example.com/report.txt",
        sourceTitle: "Expected report"
      }
    });
  });

  it("maps unsupported and empty acquired content to extraction failures", async () => {
    const unsupportedFetch = mockFetch(
      () =>
        new Response("image", {
          headers: { "content-type": "image/png" }
        })
    );
    const unsupportedConnector = new ResearchDocumentConnector({
      documentOptions: {
        fetch: unsupportedFetch.implementation,
        resolveHostname: resolvePublicHost
      }
    });
    const task = researchTask({
      kind: "document-url",
      url: "https://example.com/image.png",
      sourceClass: "other"
    });
    const unsupported = await unsupportedConnector.execute(task, context);

    expect(unsupported).toMatchObject({
      status: "failed",
      failure: {
        stage: "extraction",
        code: "unsupported-content-type",
        retryable: false
      }
    });

    const emptyFetch = mockFetch(
      () =>
        new Response("<script>nothing()</script>", {
          headers: { "content-type": "text/html" }
        })
    );
    const emptyConnector = new ResearchDocumentConnector({
      documentOptions: {
        fetch: emptyFetch.implementation,
        resolveHostname: resolvePublicHost
      }
    });
    const empty = await emptyConnector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/empty.html",
        sourceClass: "other"
      }),
      context
    );

    expect(empty).toMatchObject({
      status: "failed",
      failure: {
        stage: "extraction",
        code: "empty-extraction",
        retryable: false
      }
    });
  });

  it("returns a non-retryable access failure when the research loop is cancelled", async () => {
    const abortController = new AbortController();
    abortController.abort();
    const fetchMock = mockFetch(
      () =>
        new Response("unused", {
          headers: { "content-type": "text/plain" }
        })
    );
    const connector = new ResearchDocumentConnector({
      documentOptions: {
        fetch: fetchMock.implementation,
        resolveHostname: resolvePublicHost
      }
    });
    const result = await connector.execute(
      researchTask({
        kind: "document-url",
        url: "https://example.com/report.txt",
        sourceClass: "news"
      }),
      {
        ...context,
        signal: abortController.signal
      }
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        stage: "access",
        code: "request-aborted",
        retryable: false
      }
    });
    expect(fetchMock.spy).not.toHaveBeenCalled();
  });
});
