import { createHash } from "node:crypto";
import {
  mkdtemp,
  rm,
  symlink,
  utimes,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  afterEach,
  describe,
  expect,
  it
} from "vitest";

import {
  LocalDocumentConnector
} from "../src/research/connectors/local-document.js";
import {
  evidenceBundleSchema
} from "../src/providers/evidence-bundle.js";
import {
  runBoundedResearchLoop
} from "../src/research/loop.js";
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
  measurementDate: "2026-07-30",
  decisionMode: "full-analysis",
  now: "2026-07-30T12:00:00.000Z",
  signal: undefined
};

const temporaryRoots: string[] = [];
const defaultCaptureTime = "2026-07-30T10:00:00.000Z";

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) =>
      rm(path, { recursive: true, force: true })
    )
  );
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "trace-local-document-"));
  temporaryRoots.push(root);
  return root;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writePinnedCapture(
  path: string,
  bytes: Uint8Array
): Promise<void> {
  await writeFile(path, bytes);
  const capturedAt = new Date(defaultCaptureTime);
  await utimes(path, capturedAt, capturedAt);
}

function taskFor(
  localPath: string,
  bytes: Uint8Array,
  overrides: Readonly<Record<string, unknown>> = {}
): ResearchTask {
  return {
    id: "local-document-task",
    missingInformationId: "missing-financial-and-operating-fact-coverage",
    connectorId: "research-local-document",
    sourceType: "document",
    query: {
      kind: "local-document",
      localPath,
      sourceUrl: "https://example.com/reports/metrics.html",
      capturedAt: defaultCaptureTime,
      captureMethod: "codex-browser",
      contentType: "text/html",
      expectedSha256: sha256(bytes),
      expectedByteLength: bytes.byteLength,
      sourceClass: "company-primary",
      subjectRole: "target",
      publishedDate: "2026-07-29",
      ...overrides
    },
    budgetCost: 1,
    priority: 80
  };
}

describe("LocalDocumentConnector", () => {
  it("extracts a hash-pinned capture and preserves its original provenance", async () => {
    const root = await temporaryRoot();
    const html = `<!doctype html>
      <html>
        <head>
          <title>Example Labs metrics</title>
          <meta property="article:published_time" content="2026-07-29T08:00:00Z">
        </head>
        <body>
          <p>Example Labs Ltd annual revenue was USD 125 million.</p>
        </body>
      </html>`;
    const bytes = new TextEncoder().encode(html);
    await writePinnedCapture(join(root, "metrics.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const result = await connector.execute(
      taskFor("metrics.html", bytes),
      context
    );

    expect(result.status).toBe("acquired");

    if (result.status !== "acquired") {
      throw new Error("Expected local document acquisition");
    }

    expect(result.source).toMatchObject({
      connectorId: "research-local-document",
      sourceType: "document",
      sourceUrl: "https://example.com/reports/metrics.html",
      sourceTitle: "Example Labs metrics",
      retrievedAt: "2026-07-30T10:00:00.000Z",
      publishedDate: "2026-07-29",
      contentType: "text/html",
      byteLength: bytes.byteLength,
      documentHash: {
        algorithm: "sha256",
        value: sha256(bytes)
      }
    });
    expect(
      result.sourceRecords.every(
        (record) =>
          record.sourceUrl === result.source.sourceUrl &&
          record.retrievedDate === "2026-07-30" &&
          record.localCapture?.capturedAt ===
            "2026-07-30T10:00:00.000Z" &&
          record.localCapture.captureMethod === "codex-browser" &&
          record.documentHash?.value === sha256(bytes)
      )
    ).toBe(true);
    expect(
      result.sourceRecords.flatMap((record) => record.observedFacts)
    ).toContainEqual(
      expect.objectContaining({
        metric: "revenue",
        subjectRole: "target",
        value: 125,
        unit: "USD millions"
      })
    );
  });

  it("fails closed on traversal and symlink paths", async () => {
    const root = await temporaryRoot();
    const outsideRoot = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><body>Example Labs Ltd revenue was USD 1 million.</body></html>"
    );
    await writeFile(join(outsideRoot, "outside.html"), bytes);
    await symlink(
      join(outsideRoot, "outside.html"),
      join(root, "linked.html")
    );
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const traversal = await connector.execute(
      taskFor("../outside.html", bytes),
      context
    );
    const symlinked = await connector.execute(
      taskFor("linked.html", bytes),
      context
    );

    expect(traversal).toMatchObject({
      status: "failed",
      failure: {
        code: "local-path-outside-root",
        retryable: false
      }
    });
    expect(symlinked).toMatchObject({
      status: "failed",
      failure: {
        code: "local-path-symlink",
        retryable: false
      }
    });
  });

  it.each([
    {
      label: "byte length",
      overrides: { expectedByteLength: 1 },
      code: "local-document-size-mismatch"
    },
    {
      label: "SHA-256",
      overrides: { expectedSha256: "a".repeat(64) },
      code: "local-document-hash-mismatch"
    }
  ])("rejects a mismatched $label pin", async ({ overrides, code }) => {
    const root = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><body>Example Labs Ltd revenue was USD 1 million.</body></html>"
    );
    await writePinnedCapture(join(root, "capture.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const result = await connector.execute(
      taskFor("capture.html", bytes, overrides),
      context
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        code,
        retryable: false
      }
    });
  });

  it("rejects screenshots and falsely declared HTML", async () => {
    const root = await temporaryRoot();
    const pngBytes = Uint8Array.from([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a
    ]);
    await writePinnedCapture(join(root, "capture.html"), pngBytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const result = await connector.execute(
      taskFor("capture.html", pngBytes),
      context
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        stage: "extraction",
        code: "local-document-content-type-mismatch",
        retryable: false
      }
    });
  });

  it("rejects future captures and dates later than capture time", async () => {
    const root = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><body>Example Labs Ltd revenue was USD 1 million.</body></html>"
    );
    await writePinnedCapture(join(root, "capture.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const futureCapture = await connector.execute(
      taskFor("capture.html", bytes, {
        capturedAt: "2026-07-30T12:00:00.001Z"
      }),
      context
    );
    const futurePublication = await connector.execute(
      taskFor("capture.html", bytes, {
        capturedAt: "2026-07-29T10:00:00.000Z",
        publishedDate: "2026-07-30"
      }),
      context
    );

    expect(futureCapture).toMatchObject({
      status: "failed",
      failure: {
        code: "local-document-capture-in-future"
      }
    });
    expect(futurePublication).toMatchObject({
      status: "failed",
      failure: {
        code: "local-document-date-after-capture"
      }
    });
  });

  it("rejects caller-backdated, offset, and plain-text captures", async () => {
    const root = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><body>Example Labs Ltd revenue was USD 1 million.</body></html>"
    );
    await writePinnedCapture(join(root, "capture.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const backdated = await connector.execute(
      taskFor("capture.html", bytes, {
        capturedAt: "2020-01-01T10:00:00.000Z",
        publishedDate: "2020-01-01"
      }),
      context
    );
    const offsetTimestamp = await connector.execute(
      taskFor("capture.html", bytes, {
        capturedAt: "2026-07-30T22:00:00.000+12:00"
      }),
      context
    );
    const mismatchedMtime = await connector.execute(
      taskFor("capture.html", bytes, {
        capturedAt: "2026-07-24T10:00:00.000Z",
        publishedDate: "2026-07-24"
      }),
      context
    );
    const plainText = await connector.execute(
      taskFor("capture.html", bytes, {
        contentType: "text/plain"
      }),
      context
    );

    expect(backdated).toMatchObject({
      status: "failed",
      failure: {
        code: "local-document-capture-too-old"
      }
    });
    expect(offsetTimestamp).toMatchObject({
      status: "failed",
      failure: {
        code: "invalid-local-document-query"
      }
    });
    expect(mismatchedMtime).toMatchObject({
      status: "failed",
      failure: {
        code: "local-document-capture-time-mismatch"
      }
    });
    expect(plainText).toMatchObject({
      status: "failed",
      failure: {
        code: "invalid-local-document-query"
      }
    });
  });

  it("rejects an extracted fact dated after the measurement cutoff", async () => {
    const root = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><head><meta property=\"article:published_time\" content=\"2019-12-20T08:00:00Z\"></head><body>Example Labs Ltd annual revenue was USD 999 million in 2026.</body></html>"
    );
    await writePinnedCapture(join(root, "future-fact.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const result = await connector.execute(
      taskFor("future-fact.html", bytes, {
        publishedDate: "2019-12-20"
      }),
      {
        ...context,
        measurementDate: "2020-01-01"
      }
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        code: "local-document-fact-after-cutoff"
      }
    });
  });

  it("does not turn a current-year fiscal label into a year-end fact date", async () => {
    const root = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><head><meta property=\"article:published_time\" content=\"2026-01-15T08:00:00Z\"></head><body>Example Labs Ltd reported FY2026 revenue of USD 125 million on 15 January 2026.</body></html>"
    );
    await writePinnedCapture(join(root, "current-year.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const result = await connector.execute(
      taskFor("current-year.html", bytes, {
        publishedDate: "2026-01-15"
      }),
      context
    );

    expect(result.status).toBe("acquired");
  });

  it("still rejects an exact future ISO date in the current year", async () => {
    const root = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><head><meta property=\"article:published_time\" content=\"2026-07-29T08:00:00Z\"></head><body>Example Labs Ltd expects revenue of USD 125 million on 2026-08-15.</body></html>"
    );
    await writePinnedCapture(join(root, "future-natural-date.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const result = await connector.execute(
      taskFor("future-natural-date.html", bytes),
      context
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        code: "local-document-fact-after-cutoff"
      }
    });
  });

  it("rejects a future fiscal-year label without inventing a year-end date", async () => {
    const root = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><head><meta property=\"article:published_time\" content=\"2026-07-29T08:00:00Z\"></head><body>Example Labs Ltd expects FY2027 revenue of USD 125 million.</body></html>"
    );
    await writePinnedCapture(join(root, "future-fiscal-year.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const result = await connector.execute(
      taskFor("future-fiscal-year.html", bytes),
      context
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        code: "local-document-fact-after-cutoff"
      }
    });
  });

  it("does not treat a caller-declared date as post-cutoff publication proof", async () => {
    const root = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><body>Example Labs Ltd annual revenue was USD 10 million in 2019.</body></html>"
    );
    await writePinnedCapture(join(root, "declared-only.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const result = await connector.execute(
      taskFor("declared-only.html", bytes, {
        publishedDate: "2019-12-20"
      }),
      {
        ...context,
        measurementDate: "2020-01-01"
      }
    );

    expect(result).toMatchObject({
      status: "failed",
      failure: {
        code: "local-document-publication-date-unverified"
      }
    });
  });

  it("enters the bounded loop and receives central cohort scoping", async () => {
    const root = await temporaryRoot();
    const bytes = new TextEncoder().encode(
      "<html><body>UiPath enterprise valuation was USD 19 billion. UiPath post-money valuation was USD 15 billion.</body></html>"
    );
    await writePinnedCapture(join(root, "uipath.html"), bytes);
    const connector = new LocalDocumentConnector({
      localArtifactRoot: root
    });
    const peerTask = {
      ...taskFor("uipath.html", bytes, {
        sourceUrl: "https://peer.example/uipath-valuation.html",
        subjectRole: "peer",
        researchIntent: "peer-cohort",
        cohortPeerName: "UiPath"
      }),
      missingInformationId: "missing-peer-cohort-prior"
    };
    const bundle = evidenceBundleSchema.parse({
      schemaVersion: "trace.evidence-bundle.v1",
      target: context.target,
      measurementDate: context.measurementDate,
      decisionMode: context.decisionMode,
      cohortScope: {
        rationale: "Compare scaled workflow-software companies.",
        selectionDimensions: {
          businessModel: ["workflow software"],
          geography: ["global"],
          scale: ["scaled"],
          maturity: ["public or late-stage"]
        },
        namedPeers: [
          {
            name: "UiPath",
            rationale: "Workflow automation peer."
          },
          {
            name: "monday.com",
            rationale: "Workflow platform peer."
          },
          {
            name: "Asana",
            rationale: "Work-management peer."
          }
        ],
        excludedPeers: []
      },
      sourceRecords: [
        {
          id: "initial-identity",
          sourceUrl: "https://registry.example/example-labs",
          sourceTitle: "Example Labs registry entry",
          retrievedDate: "2026-07-30",
          publishedDate: "2026-07-29",
          sourceClass: "legal-record",
          epistemicClass: "extracted",
          shortExcerpt: "Example Labs Ltd is an active company.",
          observedFacts: [
            {
              id: "initial-legal-name",
              statement: "Example Labs Ltd is an active company.",
              epistemicClass: "extracted",
              subjectRole: "target",
              value: "Example Labs Ltd"
            }
          ]
        }
      ]
    });
    const result = await runBoundedResearchLoop({
      bundle,
      missingInformation: [
        {
          id: "missing-peer-cohort-prior",
          topic: "Custom peer valuation cohort",
          description: "Peer valuation evidence is missing.",
          consequence: "The cohort prior is unsupported.",
          requiredFor: ["headline-valuation", "review"]
        }
      ],
      planner: {
        plan: () => [peerTask]
      },
      assessor: {
        assess: () => []
      },
      connectors: new Map([[connector.id, connector]]),
      policy: {
        maxRounds: 1,
        maxTasks: 1,
        maxTasksPerRound: 1,
        maxBudgetUnits: 1,
        maxDocuments: 1
      },
      now: () => context.now,
      monotonicNow: () => 0
    });
    const valuations = result.ledger.evidence
      .flatMap((record) => record.observedFacts)
      .filter((fact) => fact.metric === "company-valuation");
    expect(valuations).toHaveLength(1);
    const [valuationFact] = valuations;

    expect(result.stopReason).toBe("complete");
    expect(valuationFact).toMatchObject({
      subjectRole: "peer",
      researchIntent: "peer-cohort",
      cohortPeerName: "UiPath",
      value: 15,
      unit: "USD billions"
    });
  });
});
