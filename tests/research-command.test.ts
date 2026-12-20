import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  runResearch
} from "../src/commands/research.js";
import {
  activeAnswerSchema
} from "../src/domain/schemas.js";
import {
  evidenceBundleSchema
} from "../src/providers/evidence-bundle.js";
import type {
  EvidenceBundle
} from "../src/providers/evidence-bundle.js";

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

describe("research command", () => {
  it("acquires a document, retries analysis, and writes research artifacts", async () => {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "trace-research-command-")
    );
    const inputPath = join(temporaryDirectory, "input.json");
    const planPath = join(temporaryDirectory, "plan.json");
    const outputDirectory = join(temporaryDirectory, "output");
    const bundle = evidenceBundleSchema.parse({
      schemaVersion: "trace.evidence-bundle.v1",
      target,
      measurementDate: "2026-03-24",
      decisionMode: "full-analysis",
      sourceRecords: [
        sourceRecord(
          "identity",
          "Example Cloud Ltd provides subscription SaaS software."
        ),
        sourceRecord(
          "product",
          "Example Cloud Ltd sells cloud software subscriptions."
        )
      ]
    });
    const plan = {
      schemaVersion: "trace.research-plan.v1",
      sources: [
        {
          id: "saas-metrics",
          kind: "document-url",
          url: "https://market.example/saas-metrics",
          sourceClass: "company-primary",
          subjectRole: "target",
          researchIntent: "target-gap",
          publishedDate: "2026-03-01",
          priority: 100
        },
        {
          id: "saas-peer-metrics",
          kind: "document-url",
          url: "https://peer.example/saas-peer-metrics",
          sourceClass: "company-primary",
          subjectRole: "peer",
          researchIntent: "peer-market-position",
          publishedDate: "2026-03-01",
          priority: 90
        },
        ...["alpha", "beta", "gamma"].map((peer, index) => ({
          id: `saas-cohort-${peer}`,
          kind: "document-url" as const,
          url: `https://peer.example/saas-cohort-${peer}`,
          sourceClass: "company-primary" as const,
          subjectRole: "peer" as const,
          researchIntent: "peer-cohort" as const,
          cohortPeerName:
            ["Peer Alpha", "Peer Beta", "Peer Gamma"][index] ??
            peer,
          publishedDate: "2026-03-01",
          priority: 80 - index
        }))
      ],
      cohort: {
        rationale:
          "Use growth-stage subscription software peers with comparable recurring-revenue economics.",
        selectionDimensions: {
          businessModel: ["subscription SaaS"],
          geography: ["global"],
          scale: ["growth-stage"],
          maturity: ["recurring revenue"]
        },
        namedPeers: [
          {
            name: "Peer Alpha",
            rationale: "Comparable subscription software company."
          },
          {
            name: "Peer Beta",
            rationale: "Comparable workflow software company."
          },
          {
            name: "Peer Gamma",
            rationale: "Comparable cloud software company."
          }
        ],
        excludedPeers: []
      },
      policy: {
        maxRounds: 3,
        maxTasks: 3,
        maxTasksPerRound: 1,
        maxBudgetUnits: 3,
        maxDocuments: 4,
        maxDurationMs: 10_000
      }
    };

    await Promise.all([
      writeFile(inputPath, `${JSON.stringify(bundle, null, 2)}\n`, "utf8"),
      writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8")
    ]);

    const result = await runResearch(
      {
        command: "research",
        input: inputPath,
        plan: planPath,
        out: outputDirectory
      },
      {
        now: () => new Date("2026-07-28T12:00:00Z"),
        connectorOptions: {
          document: {
            acquire: (inputUrl) => {
              const url = String(inputUrl);
              const isPeerSource =
                url === "https://peer.example/saas-peer-metrics";
              const isCohortSource = url.includes(
                "/saas-cohort-"
              );

              return Promise.resolve({
                sourceUrl: String(inputUrl),
                finalUrl: String(inputUrl),
                retrievedAt: "2026-07-28T12:00:00Z",
                kind: "html",
                contentType: "text/html",
                documentHash: {
                  algorithm: "sha256",
                  value:
                    isPeerSource
                      ? "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
                      : "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  contentType: "text/html",
                  byteLength: 256
                },
                titleCandidates: [
                  {
                    value: isPeerSource
                      ? "Peer SaaS operating metrics"
                      : "SaaS market metrics",
                    source: "html:title"
                  }
                ],
                publishedDateCandidates: [],
                  normalizedText:
                  isCohortSource
                    ? "Peer Alpha is a Series C SaaS software company with a company valuation of USD 500 million."
                    : isPeerSource
                    ? "Peer Cloud plc annual recurring revenue ARR was USD 120 million. " +
                      "Peer Cloud plc ARR year-over-year growth rate was 30 percent. " +
                      "Peer Cloud plc EV/revenue multiple was 9x."
                    : "Example Cloud Ltd annual recurring revenue ARR was USD 100 million. " +
                      "Example Cloud Ltd ARR year-over-year growth rate was 25 percent. " +
                      "Peer EV/revenue multiple was 8x.",
                pageCount: 1,
                tableTextCandidates: []
              });
            }
          }
        }
      }
    );

    expect(result.status).toBe("partial");
    expect(result.tasksExecuted).toBe(3);
    expect(result.researchStopReason).toBe("max-rounds");

    const report = JSON.parse(
      await readFile(result.outputs.jsonReport, "utf8")
    ) as {
      valuation: {
        enterpriseValue: {
          status: string;
          range?: {
            base: {
              amount: number;
            };
          };
        };
      };
    };
    const researchLog = JSON.parse(
      await readFile(result.outputs.researchLog, "utf8")
    ) as {
      tasksExecuted: number;
      initial: {
        concludedValuationFields: string[];
      };
      final: {
        concludedValuationFields: string[];
      };
      rounds: Array<{
        executions: Array<{
          task: {
            id: string;
            missingInformationId: string;
            query: {
              subjectRole?: string;
              researchIntent?: string;
            };
          };
        }>;
      }>;
    };
    const enrichedBundle = JSON.parse(
      await readFile(result.outputs.enrichedEvidenceBundle, "utf8")
    ) as {
      cohortScope?: {
        namedPeers: Array<{ name: string }>;
      };
      sourceRecords: Array<{
        observedFacts?: Array<{
          metric?: string;
          researchIntent?: string;
          cohortPeerName?: string;
        }>;
      }>;
    };
    const activeAnswer = activeAnswerSchema.parse(
      JSON.parse(
        await readFile(result.outputs.activeAnswerJson, "utf8")
      )
    );
    const activeAnswerMarkdown = await readFile(
      result.outputs.activeAnswerMarkdown,
      "utf8"
    );

    expect(report.valuation.enterpriseValue).toMatchObject({
      status: "concluded",
      range: {
        base: {
          amount: 800
        }
      }
    });
    expect(researchLog.tasksExecuted).toBe(3);
    const peerTask = researchLog.rounds
      .flatMap((round) => round.executions)
      .map((execution) => execution.task)
      .find((task) => task.id === "source-saas-peer-metrics");

    expect(peerTask).toMatchObject({
      id: "source-saas-peer-metrics",
      missingInformationId: "missing-peer-market-position",
      query: {
        subjectRole: "peer",
        researchIntent: "peer-market-position"
      }
    });
    expect(researchLog.initial.concludedValuationFields).not.toContain(
      "enterprise-value"
    );
    expect(researchLog.final.concludedValuationFields).toContain(
      "enterprise-value"
    );
    expect(enrichedBundle.sourceRecords.length).toBeGreaterThan(2);
    expect(
      enrichedBundle.cohortScope?.namedPeers.map((peer) => peer.name)
    ).toEqual(["Peer Alpha", "Peer Beta", "Peer Gamma"]);
    expect(
      enrichedBundle.sourceRecords
        .flatMap((record) => record.observedFacts ?? [])
        .find(
          (fact) =>
            fact.metric === "company-valuation" &&
            fact.researchIntent === "peer-cohort"
        )
    ).toMatchObject({
      cohortPeerName: "Peer Alpha"
    });
    expect(activeAnswer.status).toBe("answered");
    expect(activeAnswerMarkdown).toContain("# TRACE Active Answer");
  });
});

function sourceRecord(id: string, statement: string) {
  return {
    id,
    sourceUrl: `https://company.example/${id}`,
    sourceTitle: `Example Cloud ${id}`,
    retrievedDate: "2026-07-28",
    publishedDate: "2026-03-01",
    sourceClass: "company-primary" as const,
    epistemicClass: "extracted" as const,
    shortExcerpt: statement,
    observedFacts: [
      {
        id: `${id}-fact`,
        statement,
        epistemicClass: "extracted" as const,
        value: statement,
        period: {
          endDate: "2025-12-31"
        }
      }
    ]
  };
}
