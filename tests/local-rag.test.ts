import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  loadEvidenceBundleFromJsonFile,
  normalizeEvidenceBundle
} from "../src/providers/evidence-bundle.js";
import type {
  EvidenceBundle
} from "../src/providers/evidence-bundle.js";
import {
  compileLocalRagResearchPlan,
  localRagCaptureManifestSchema,
  localRagSpecSchema,
  localRagWorkOrderSchema,
  maximumLocalRagCaptureBytes,
  prepareLocalRagWorkOrder
} from "../src/research/local-rag.js";
import {
  collectTraceMissingInformation
} from "../src/research/trace-runtime.js";
import {
  traceResearchPlanSchema
} from "../src/research/request.js";
import {
  runTraceAnalyzer
} from "../src/runtime/analyzer.js";
import type {
  LocalRagCapture,
  LocalRagCaptureManifest,
  LocalRagSpec,
  LocalRagWorkItem,
  LocalRagWorkOrder
} from "../src/research/local-rag.js";

const revolutFixturePath = fileURLToPath(
  new URL(
    "../fixtures/evidence/revolut-2025-evidence-bundle.json",
    import.meta.url
  )
);
const digestA = "a".repeat(64);
const digestB = "b".repeat(64);
const digestC = "c".repeat(64);
const digestD = "d".repeat(64);

describe("local RAG work orders", () => {
  it("prepares deterministic, route-aware work for every gap and all named peers", async () => {
    const bundle = await currentRevolutBundle();
    const specification = localRagSpec();
    const first = prepareLocalRagWorkOrder(bundle, specification);
    const second = prepareLocalRagWorkOrder(bundle, specification);
    const currentGapIds = collectTraceMissingInformation(
      runTraceAnalyzer(
        normalizeEvidenceBundle({
          ...bundle,
          cohortScope: specification.cohort
        })
      )
    ).map((gap) => gap.id);
    const plannedGapIds = new Set(
      first.workItems.map((item) => item.gap.id)
    );

    expect(first).toEqual(second);
    expect(first.seedHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.specHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      currentGapIds.every((gapId) => plannedGapIds.has(gapId))
    ).toBe(true);

    const cohortItems = workItemsForIntent(first, "peer-cohort");
    const marketItems = workItemsForIntent(
      first,
      "peer-market-position"
    );

    expect(cohortItems).toHaveLength(3);
    expect(
      cohortItems.flatMap(
        (item) => item.allowedCohortPeerNames
      )
    ).toEqual(["Chime", "Monzo", "N26"]);
    expect(
      cohortItems.every(
        (item) =>
          item.subjectRole === "peer" &&
          item.seedHash === first.seedHash &&
          item.specHash === first.specHash &&
          item.query.includes("financial-services")
      )
    ).toBe(true);
    expect(
      cohortItems.map((item) => item.snippetsAreEvidence)
    ).toEqual([false, false, false]);
    expect(marketItems).toHaveLength(3);
    expect(marketItems.map((item) => item.stage)).toEqual([
      "initial",
      "recovery-1",
      "recovery-2"
    ]);
    expect(
      marketItems.every((item) => item.id.includes(item.stage))
    ).toBe(true);
    expect(
      marketItems.every(
        (item) =>
          item.subjectRole === "market" &&
          item.allowedCohortPeerNames.join(",") ===
            "Chime,Monzo,N26"
      )
    ).toBe(true);
    expect(
      marketItems.map((item) => item.snippetsAreEvidence)
    ).toEqual([false, false, false]);
    expect(
      new Set(first.workItems.map((item) => item.gap.id))
    ).toEqual(
      new Set([
        ...first.workItems
          .filter(
            (item) =>
              item.researchIntent === "target-gap"
          )
          .map((item) => item.gap.id),
        "missing-peer-cohort-prior",
        "missing-peer-market-position"
      ])
    );
  });

  it("binds hashes to the evidence seed and complete agent-built cohort spec", async () => {
    const bundle = await currentRevolutBundle();
    const base = prepareLocalRagWorkOrder(bundle, localRagSpec());
    const changedSpec = prepareLocalRagWorkOrder(bundle, {
      ...localRagSpec(),
      cohort: {
        ...localRagSpec().cohort,
        rationale:
          "A materially different, agent-authored comparator rationale."
      }
    });
    const changedSeed = prepareLocalRagWorkOrder(
      {
        ...bundle,
        measurementDate: "2026-07-29"
      },
      localRagSpec()
    );

    expect(changedSpec.specHash).not.toBe(base.specHash);
    expect(changedSpec.seedHash).toBe(base.seedHash);
    expect(changedSeed.seedHash).not.toBe(base.seedHash);
  });

  it("requires an agent-built scope of three to twelve peers", () => {
    const valid = localRagSpec();

    expect(
      localRagSpecSchema.safeParse({
        ...valid,
        cohort: {
          ...valid.cohort,
          namedPeers: valid.cohort.namedPeers.slice(0, 2)
        }
      }).success
    ).toBe(false);
    expect(
      localRagSpecSchema.safeParse({
        ...valid,
        cohort: {
          ...valid.cohort,
          namedPeers: Array.from({ length: 13 }, (_, index) => ({
            name: `Peer ${String(index + 1)}`,
            rationale: "A deliberately scoped comparable."
          }))
        }
      }).success
    ).toBe(false);
  });

  it("detects a cohort or policy change that does not update specHash", async () => {
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      localRagSpec()
    );

    expect(
      localRagWorkOrderSchema.safeParse({
        ...order,
        cohort: {
          ...order.cohort,
          rationale: "Tampered after work-order preparation."
        }
      }).success
    ).toBe(false);
  });

  it("does not validate a work order with a missing market stage", async () => {
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      localRagSpec()
    );

    expect(
      localRagWorkOrderSchema.safeParse({
        ...order,
        workItems: order.workItems.filter(
          (item) =>
            !(
              item.researchIntent === "peer-market-position" &&
              item.stage === "recovery-2"
            )
        )
      }).success
    ).toBe(false);
  });
});

describe("local RAG capture compilation", () => {
  it("maps immutable work-item scope into local-document plan sources", async () => {
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      localRagSpec()
    );
    const manifest = completeManifest(order);
    const plan = compileLocalRagResearchPlan(order, manifest);
    const parsedPlan = traceResearchPlanSchema.parse(plan);
    const cohortSource = plan.sources.find(
      (source) => source.researchIntent === "peer-cohort"
    );
    const marketSource = plan.sources.find(
      (source) =>
        source.researchIntent === "peer-market-position"
    );

    expect(plan).toMatchObject({
      schemaVersion: "trace.research-plan.v1",
      cohort: order.cohort
    });
    expect(parsedPlan.sources).toHaveLength(plan.sources.length);
    expect(cohortSource).toMatchObject({
      kind: "local-document",
      subjectRole: "peer",
      researchIntent: "peer-cohort",
      captureMethod: "codex-browser",
      contentType: "text/html",
      expectedByteLength: 1_024,
      expectedSha256: digestA
    });
    expect(new Set(cohortSource?.cohortPeerNames)).toEqual(
      new Set(["Monzo", "N26", "Chime"])
    );
    expect(
      order.cohort.namedPeers.map((peer) => peer.name)
    ).toContain(cohortSource?.cohortPeerName);
    expect(marketSource).toMatchObject({
      subjectRole: "market",
      researchIntent: "peer-market-position"
    });
    expect(
      plan.sources.some(
        (source) =>
          "provider" in source ||
          "snippet" in source ||
          "screenshot" in source
      )
    ).toBe(false);
  });

  it("rejects unknown work items and manifest binding mismatches", async () => {
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      localRagSpec()
    );
    const manifest = completeManifest(order);
    const firstCapture = manifest.captures[0];

    expect(firstCapture).toBeDefined();

    expect(() =>
      compileLocalRagResearchPlan(order, {
        ...manifest,
        captures: [
          {
            ...required(firstCapture),
            workItemId: "unknown-work-item"
          },
          ...manifest.captures.slice(1)
        ]
      })
    ).toThrow(/unknown work item/u);
    expect(() =>
      compileLocalRagResearchPlan(order, {
        ...manifest,
        seedHash: digestB
      })
    ).toThrow(/seedHash/u);
  });

  it("requires a distinct capture for every open peer-market stage", async () => {
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      localRagSpec()
    );
    const manifest = completeManifest(order);
    const recoveryTwoItem = required(
      workItemsForIntent(
        order,
        "peer-market-position"
      ).find((item) => item.stage === "recovery-2")
    );

    expect(() =>
      compileLocalRagResearchPlan(order, {
        ...manifest,
        captures: manifest.captures.filter(
          (capture) =>
            capture.workItemId !== recoveryTwoItem.id
        )
      })
    ).toThrow(/stage recovery-2/u);
  });

  it("requires a capture for every declared cohort peer, not merely three", async () => {
    const specification = localRagSpec();
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      {
        ...specification,
        cohort: {
          ...specification.cohort,
          namedPeers: [
            ...specification.cohort.namedPeers,
            {
              name: "Nu Holdings",
              rationale:
                "Scaled regulated consumer-finance platform with public disclosures."
            }
          ]
        }
      }
    );
    const manifest = completeManifest(order);
    const nuWorkItem = required(
      workItemsForIntent(order, "peer-cohort").find(
        (item) =>
          item.allowedCohortPeerNames.includes("Nu Holdings")
      )
    );
    const capturesWithoutNu = manifest.captures.filter(
      (capture) => capture.workItemId !== nuWorkItem.id
    );

    expect(
      capturesWithoutNu.filter(
        (capture) => capture.cohortPeerName !== undefined
      )
    ).toHaveLength(3);
    expect(() =>
      compileLocalRagResearchPlan(order, {
        ...manifest,
        captures: capturesWithoutNu
      })
    ).toThrow(/capture every peer-cohort work item/u);
  });

  it("requires distinct URLs and document hashes across market stages", async () => {
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      localRagSpec()
    );
    const manifest = completeManifest(order);
    const marketCaptures = manifest.captures.filter(
      (capture) =>
        workItemsForIntent(
          order,
          "peer-market-position"
        ).some((item) => item.id === capture.workItemId)
    );
    const firstMarketCapture = required(marketCaptures[0]);
    const secondMarketCapture = required(marketCaptures[1]);

    expect(() =>
      compileLocalRagResearchPlan(order, {
        ...manifest,
        captures: manifest.captures.map((capture) =>
          capture.id === secondMarketCapture.id
            ? {
                ...capture,
                sourceUrl: firstMarketCapture.sourceUrl
              }
            : capture
        )
      })
    ).toThrow(/same canonical source URL/u);
    expect(() =>
      compileLocalRagResearchPlan(order, {
        ...manifest,
        captures: manifest.captures.map((capture) =>
          capture.id === secondMarketCapture.id
            ? {
                ...capture,
                sha256: firstMarketCapture.sha256
              }
            : capture
        )
      })
    ).toThrow(/same SHA-256/u);
  });

  it("does not let captures escalate role or research intent", async () => {
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      localRagSpec()
    );
    const manifest = completeManifest(order);
    const firstCapture = required(manifest.captures[0]);

    expect(
      localRagCaptureManifestSchema.safeParse({
        ...manifest,
        captures: [
          {
            ...firstCapture,
            subjectRole: "target",
            researchIntent: "target-gap"
          },
          ...manifest.captures.slice(1)
        ]
      }).success
    ).toBe(false);
  });

  it("rejects off-plan or wrongly mapped cohort peers", async () => {
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      localRagSpec()
    );
    const manifest = completeManifest(order);
    const cohortIndex = manifest.captures.findIndex(
      (capture) => capture.cohortPeerName !== undefined
    );
    const cohortCapture = required(manifest.captures[cohortIndex]);

    expect(() =>
      compileLocalRagResearchPlan(order, {
        ...manifest,
        captures: manifest.captures.map((capture, index) =>
          index === cohortIndex
            ? {
                ...cohortCapture,
                cohortPeerName: "Revolut"
              }
            : capture
        )
      })
    ).toThrow(/off-plan cohort peer/u);
  });

  it("rejects noncanonical time, plain text, unsafe content, hash, and size claims", async () => {
    const order = prepareLocalRagWorkOrder(
      await currentRevolutBundle(),
      localRagSpec()
    );
    const manifest = completeManifest(order);
    const firstCapture = required(manifest.captures[0]);
    expect(
      localRagCaptureManifestSchema.safeParse({
        ...manifest,
        captures: [
          {
            ...firstCapture,
            byteLength: maximumLocalRagCaptureBytes
          },
          ...manifest.captures.slice(1)
        ]
      }).success
    ).toBe(true);
    const invalidCaptures = [
      { ...firstCapture, snippet: "Search-result text" },
      { ...firstCapture, screenshotPath: "captures/result.png" },
      { ...firstCapture, relativePath: "../outside.pdf" },
      { ...firstCapture, sourceUrl: "http://evidence.example/result" },
      { ...firstCapture, sourceUrl: "https://evidence.example:443/result" },
      { ...firstCapture, contentType: "image/png" },
      { ...firstCapture, contentType: "text/plain" },
      { ...firstCapture, capturedAt: "2026-07-30T08:00:00Z" },
      {
        ...firstCapture,
        capturedAt: "2026-07-30T17:00:00.000+09:00"
      },
      { ...firstCapture, sha256: "not-a-digest" },
      { ...firstCapture, byteLength: 0 },
      {
        ...firstCapture,
        byteLength: maximumLocalRagCaptureBytes + 1
      }
    ];

    for (const invalidCapture of invalidCaptures) {
      expect(
        localRagCaptureManifestSchema.safeParse({
          ...manifest,
          captures: [
            invalidCapture,
            ...manifest.captures.slice(1)
          ]
        }).success
      ).toBe(false);
    }
  });
});

function localRagSpec(): LocalRagSpec {
  return {
    schemaVersion: "trace.local-rag-spec.v1",
    cohort: {
      rationale:
        "Use scaled, regulated digital-finance platforms with comparable consumer breadth.",
      selectionDimensions: {
        businessModel: ["digital financial super-app"],
        geography: ["Europe", "United States"],
        scale: ["scaled platform"],
        maturity: ["late-stage or public"]
      },
      namedPeers: [
        {
          name: "Monzo",
          rationale:
            "UK digital banking platform with comparable customer economics."
        },
        {
          name: "N26",
          rationale:
            "European digital banking platform with comparable regulation."
        },
        {
          name: "Chime",
          rationale:
            "Scaled consumer fintech with a recent public-market reference."
        }
      ],
      excludedPeers: [
        {
          name: "Revolut",
          rationale: "The valuation target cannot be its own peer."
        }
      ]
    },
    policy: {
      maxRounds: 2,
      maxTasks: 12
    }
  };
}

async function currentRevolutBundle(): Promise<EvidenceBundle> {
  const bundle =
    await loadEvidenceBundleFromJsonFile(revolutFixturePath);

  return {
    ...bundle,
    measurementDate: "2026-07-30"
  };
}

function workItemsForIntent(
  order: LocalRagWorkOrder,
  intent: LocalRagWorkItem["researchIntent"]
): LocalRagWorkItem[] {
  return order.workItems.filter(
    (item) => item.researchIntent === intent
  );
}

function completeManifest(
  order: LocalRagWorkOrder
): LocalRagCaptureManifest {
  const cohortItems = workItemsForIntent(order, "peer-cohort");
  const marketItems = workItemsForIntent(
    order,
    "peer-market-position"
  );
  const cohortCaptures = cohortItems.map((item, index) =>
    captureForWorkItem(
      item,
      `cohort-${String(index + 1)}`,
      required(item.allowedCohortPeerNames[0]),
      digestA
    )
  );
  const marketDigests = [digestB, digestC, digestD];

  return localRagCaptureManifestSchema.parse({
    schemaVersion: "trace.local-rag-capture-manifest.v1",
    seedHash: order.seedHash,
    specHash: order.specHash,
    captures: [
      ...cohortCaptures,
      ...marketItems.map((item, index) =>
        captureForWorkItem(
          item,
          `market-position-${item.stage}`,
          undefined,
          required(marketDigests[index])
        )
      )
    ]
  });
}

function captureForWorkItem(
  item: LocalRagWorkItem,
  id: string,
  cohortPeerName: string | undefined,
  sha256: string
): LocalRagCapture {
  return {
    id,
    workItemId: item.id,
    relativePath: `captures/${id}.html`,
    sourceUrl: `https://evidence.example/${id}`,
    sourceTitle: `Captured source ${id}`,
    capturedAt: "2026-07-30T08:00:00.000Z",
    captureMethod: "codex-browser",
    contentType: "text/html",
    byteLength: 1_024,
    sha256,
    sourceClass: "news",
    publishedDate: "2026-07-29",
    ...(cohortPeerName === undefined
      ? {}
      : { cohortPeerName })
  };
}

function required<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error("Expected a test fixture value");
  }

  return value;
}
