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
          publishedDate: "2026-03-01",
          priority: 100
        }
      ],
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
            acquire: (inputUrl) =>
              Promise.resolve({
                sourceUrl: String(inputUrl),
                finalUrl: String(inputUrl),
                retrievedAt: "2026-07-28T12:00:00Z",
                kind: "html",
                contentType: "text/html",
                documentHash: {
                  algorithm: "sha256",
                  value:
                    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  contentType: "text/html",
                  byteLength: 256
                },
                titleCandidates: [
                  {
                    value: "SaaS market metrics",
                    source: "html:title"
                  }
                ],
                publishedDateCandidates: [],
                normalizedText:
                  "Example Cloud Ltd annual recurring revenue ARR was USD 100 million. " +
                  "Example Cloud Ltd ARR year-over-year growth rate was 25 percent. " +
                  "Peer EV/revenue multiple was 8x.",
                pageCount: 1,
                tableTextCandidates: []
              })
          }
        }
      }
    );

    expect(result.status).toBe("partial");
    expect(result.tasksExecuted).toBe(1);
    expect(result.researchStopReason).toBe("no-tasks");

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
    };
    const enrichedBundle = JSON.parse(
      await readFile(result.outputs.enrichedEvidenceBundle, "utf8")
    ) as {
      sourceRecords: unknown[];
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
    expect(researchLog.tasksExecuted).toBe(1);
    expect(researchLog.initial.concludedValuationFields).not.toContain(
      "enterprise-value"
    );
    expect(researchLog.final.concludedValuationFields).toContain(
      "enterprise-value"
    );
    expect(enrichedBundle.sourceRecords.length).toBeGreaterThan(2);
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
