import { createHash } from "node:crypto";
import {
  access,
  chmod,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type {
  FinQaCase,
  FinQaLoadedCase,
  FinQaManifest
} from "../src/benchmark/finqa/contracts.js";
import { loadVerifiedFinQaDataset } from "../src/benchmark/finqa/dataset.js";
import {
  loadFinQaOfficialPreregistration
} from "../src/benchmark/finqa/official-config.js";
import {
  auditFinQaOfficialGoldOracle,
  auditFinQaOfficialLabelIntegrity,
  finQaOfficialDirectOutputJsonSchema,
  finQaOfficialLabelIntegrityVersion,
  finQaOfficialSelectionMethod,
  finQaOfficialSelectionSalt,
  finQaOfficialStructuredOutputJsonSchema,
  parseFinQaOfficialDirectBatch,
  parseFinQaOfficialStructuredBatch,
  renderFinQaOfficialDirectPrompt,
  renderFinQaOfficialStructuredPrompt,
  scoreFinQaOfficialBenchmark,
  selectFinQaOfficialCases,
  summarizeFinQaOfficialLabelIntegrity
} from "../src/benchmark/finqa/official.js";
import {
  CodexIsolationInvariantError
} from "../src/benchmark/finqa/llm-pilot-runner.js";
import type {
  FinQaOfficialDirectCandidate,
  FinQaOfficialGenerationBatch,
  FinQaOfficialStructuredCandidate
} from "../src/benchmark/finqa/official.js";
import {
  generateOfficialArm,
  mapWithConcurrency,
  settleStartedPromises,
  runOfficialSchemaSmokePreflight
} from "../src/commands/benchmark-finqa-official.js";

const repositoryRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  ".."
);

const manifest: FinQaManifest = {
  schemaVersion: "trace.public-dataset-manifest.v1",
  dataset: "FinQA",
  repositoryUrl: "https://github.com/czyssrs/FinQA",
  paperUrl: "https://aclanthology.org/2021.emnlp-main.300/",
  commit: "0f16e2867befa6840783e58be38c9efb9229d742",
  license: "MIT",
  expectedReportCount: 7,
  splits: [
    {
      name: "test",
      relativePath: "dataset/test.json",
      sha256: "1".repeat(64),
      expectedCaseCount: 7
    }
  ]
};

describe("FinQA official-internal objective benchmark", () => {
  it("selects the frozen salted report-disjoint sample and excludes whole prior reports", () => {
    const cases = [
      loadedCase("prior-a", "AAA/report-a.pdf"),
      loadedCase("same-report-a", "AAA/report-a.pdf"),
      loadedCase("b-1", "BBB/report-b.pdf"),
      loadedCase("b-2", "BBB/report-b.pdf"),
      loadedCase("c-1", "CCC/report-c.pdf"),
      loadedCase("d-1", "DDD/report-d.pdf"),
      {
        ...loadedCase("train-only", "TRAIN/report.pdf"),
        split: "train" as const
      }
    ];
    const selected = selectFinQaOfficialCases(
      cases,
      ["prior-a"],
      2
    );
    const reversed = selectFinQaOfficialCases(
      [...cases].reverse(),
      ["prior-a"],
      2
    );
    const eligibleReports = [
      "BBB/report-b.pdf",
      "CCC/report-c.pdf",
      "DDD/report-d.pdf"
    ].sort((left, right) =>
      saltedHash(`report:${left}`).localeCompare(
        saltedHash(`report:${right}`)
      ) || left.localeCompare(right)
    );

    expect(finQaOfficialSelectionMethod).toBe(
      "label-integrity-filter-then-salted-report-and-case-order-excluding-prior-reports-v1"
    );
    expect(selected.map(({ item }) => item.filename)).toEqual(
      eligibleReports.slice(0, 2)
    );
    expect(reversed.map(({ item }) => item.id)).toEqual(
      selected.map(({ item }) => item.id)
    );
    expect(
      selected.some(({ item }) => item.filename === "AAA/report-a.pdf")
    ).toBe(false);
    expect(
      new Set(selected.map(({ item }) => item.filename)).size
    ).toBe(2);
    expect(() =>
      selectFinQaOfficialCases(cases, ["unknown"], 1)
    ).toThrow(/cannot resolve prior case ID/u);
  });

  it("filters every ineligible label reason before salted selection", () => {
    const consistent = loadedCase(
      "consistent",
      "CONSISTENT/report.pdf"
    );
    const percent = loadedCase("percent", "PERCENT/report.pdf");
    percent.item.qa.answer = "20%";
    percent.item.qa.exe_ans = 0.2;
    const unitBearing = loadedCase("unit", "UNIT/report.pdf");
    unitBearing.item.qa.answer = "$6 million";
    const blank = loadedCase("blank", "BLANK/report.pdf");
    blank.item.qa.answer = " ";
    const unsupported = loadedCase(
      "unsupported",
      "UNSUPPORTED/report.pdf"
    );
    unsupported.item.qa.answer = "not available";
    const typeMismatch = loadedCase(
      "type-mismatch",
      "TYPE/report.pdf"
    );
    typeMismatch.item.qa.answer = "yes";
    const valueMismatch = loadedCase(
      "value-mismatch",
      "VALUE/report.pdf"
    );
    valueMismatch.item.qa.answer = "7";
    const cases = [
      consistent,
      percent,
      unitBearing,
      blank,
      unsupported,
      typeMismatch,
      valueMismatch
    ];

    const audits = cases.map(({ item }) =>
      auditFinQaOfficialLabelIntegrity(item)
    );

    expect(
      audits.map(({ version, eligible, reason }) => ({
        version,
        eligible,
        reason
      }))
    ).toEqual([
      {
        version: finQaOfficialLabelIntegrityVersion,
        eligible: true,
        reason: "consistent"
      },
      {
        version: finQaOfficialLabelIntegrityVersion,
        eligible: true,
        reason: "consistent"
      },
      {
        version: finQaOfficialLabelIntegrityVersion,
        eligible: true,
        reason: "consistent"
      },
      {
        version: finQaOfficialLabelIntegrityVersion,
        eligible: false,
        reason: "blank-human-answer"
      },
      {
        version: finQaOfficialLabelIntegrityVersion,
        eligible: false,
        reason: "unsupported-human-answer-format"
      },
      {
        version: finQaOfficialLabelIntegrityVersion,
        eligible: false,
        reason: "answer-type-mismatch"
      },
      {
        version: finQaOfficialLabelIntegrityVersion,
        eligible: false,
        reason: "human-execution-label-mismatch"
      }
    ]);
    expect(audits[1]?.acceptableNumericAnswers).toEqual([
      { value: 20, tolerance: 0.5 },
      { value: 0.2, tolerance: 0.005 }
    ]);
    expect(audits[2]?.acceptableNumericAnswers).toEqual([
      { value: 6, tolerance: 0.5 }
    ]);
    expect(summarizeFinQaOfficialLabelIntegrity(cases)).toEqual({
      version: finQaOfficialLabelIntegrityVersion,
      auditedCaseCount: 7,
      eligibleCaseCount: 3,
      excludedCaseCount: 4,
      reasonCounts: {
        consistent: 3,
        blankHumanAnswer: 1,
        unsupportedHumanAnswerFormat: 1,
        answerTypeMismatch: 1,
        humanExecutionLabelMismatch: 1
      }
    });

    const selected = selectFinQaOfficialCases(cases, [], 3);

    expect(
      new Set(selected.map(({ item }) => item.id))
    ).toEqual(new Set(["consistent", "percent", "unit"]));
  });

  it("locks the registered sample to 120 reports, 66 companies, and a 120/120 gold oracle when the verified dataset is present", async () => {
    const configPath = join(
      repositoryRoot,
      "eval/benchmark/official-v2/finqa-config-v2.json"
    );
    const manifestPath = join(
      repositoryRoot,
      "eval/public-datasets/finqa/manifest.json"
    );
    const priorArtifactPath = join(
      repositoryRoot,
      "eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json"
    );
    const datasetDirectory = "/tmp/trace-finqa-official-v3";
    const { config } =
      await loadFinQaOfficialPreregistration(configPath);
    const registeredReports = config.sampling.caseIds.map((caseId) =>
      caseId.replace(/-\d+$/u, "")
    );
    const registeredClusters = registeredReports.map(
      (filename) => filename.split("/")[0] ?? filename
    );

    expect(config.sampling.caseIds).toHaveLength(120);
    expect(new Set(config.sampling.caseIds).size).toBe(120);
    expect(new Set(registeredReports).size).toBe(120);
    expect(new Set(registeredClusters).size).toBe(66);

    if (!(await pathExists(datasetDirectory))) {
      const manifestText = await readFile(manifestPath, "utf8");
      const manifestValue = JSON.parse(manifestText) as FinQaManifest;
      const testSplit = manifestValue.splits.find(
        ({ name }) => name === "test"
      );

      expect(sha256(manifestText)).toBe(config.dataset.manifestSha256);
      expect(manifestValue.commit).toBe(
        config.dataset.repositoryCommit
      );
      expect(testSplit).toMatchObject({
        expectedCaseCount: 1147,
        sha256: config.dataset.testSha256
      });
      return;
    }

    const dataset = await loadVerifiedFinQaDataset({
      datasetDirectory,
      manifestPath
    });
    const priorArtifact = JSON.parse(
      await readFile(priorArtifactPath, "utf8")
    ) as {
      readonly sampling: {
        readonly sampleCaseIds: readonly string[];
      };
    };
    const testCases = dataset.cases.filter(
      ({ split }) => split === "test"
    );
    const selected = selectFinQaOfficialCases(
      dataset.cases,
      priorArtifact.sampling.sampleCaseIds,
      config.sampling.requestedCaseCount
    );
    const oracle = auditFinQaOfficialGoldOracle(selected);

    expect(summarizeFinQaOfficialLabelIntegrity(testCases)).toEqual({
      version: config.sampling.labelIntegrityVersion,
      ...config.sampling.labelIntegrityAudit
    });
    expect(selected.map(({ item }) => item.id)).toEqual(
      config.sampling.caseIds
    );
    expect(
      new Set(selected.map(({ item }) => item.filename)).size
    ).toBe(120);
    expect(
      new Set(
        selected.map(
          ({ item }) => item.filename.split("/")[0] ?? item.filename
        )
      ).size
    ).toBe(66);
    expect(oracle).toMatchObject({
      caseCount: 120,
      sourceRenderingMismatchCount: 0,
      unsupportedOperandUnitCount: 0,
      fullGateAcceptedCount: 120,
      fullGateAcceptanceRate: 1,
      passed: true,
      failures: []
    });
  });

  it("gives both generators identical raw sources without exposing gold supervision", () => {
    const item = finQaCase("hidden", "HID/report.pdf");
    item.qa.answer = "TOP_SECRET_GOLD_ANSWER";
    item.qa.program = "add(1234567, 7654321)";
    item.qa.exe_ans = 8_888_888;
    item.qa.gold_inds = {
      secret_gold_id: "TOP_SECRET_GOLD_EVIDENCE_LABEL"
    };
    const loaded = [{ split: "test" as const, item }];
    const directPrompt = renderFinQaOfficialDirectPrompt(loaded);
    const structuredPrompt =
      renderFinQaOfficialStructuredPrompt(loaded);
    const directPayload = promptPayload(directPrompt);
    const structuredPayload = promptPayload(structuredPrompt);

    expect(directPayload).toEqual(structuredPayload);
    expect(directPayload.cases[0]?.sources).toEqual(
      expect.arrayContaining([
        {
          id: "text_0",
          text: item.pre_text[0]
        },
        {
          id: "table_1",
          text: "metric the revenue of 2024 is 10 ;"
        }
      ])
    );

    for (const prompt of [directPrompt, structuredPrompt]) {
      expect(prompt).not.toContain("TOP_SECRET_GOLD_ANSWER");
      expect(prompt).not.toContain("add(1234567, 7654321)");
      expect(prompt).not.toContain("TOP_SECRET_GOLD_EVIDENCE_LABEL");
      expect(prompt).not.toContain("secret_gold_id");
      expect(prompt).not.toContain("8888888");
    }
  });

  it("parses strict confidence-bearing direct and structured outputs in requested order", () => {
    const direct = JSON.stringify({
      results: [
        {
          caseId: "b",
          abstain: true,
          answer: null,
          confidence: 0.1,
          evidenceIds: []
        },
        {
          caseId: "a",
          abstain: false,
          answer: 6,
          confidence: 0.8,
          evidenceIds: ["text_0"]
        }
      ]
    });
    const structured = JSON.stringify({
      results: [
        {
          caseId: "a",
          abstain: false,
          answer: 6,
          confidence: 0.8,
          evidenceIds: ["text_0"],
          program: "subtract(10, 4)"
        }
      ]
    });

    expect(
      parseFinQaOfficialDirectBatch(direct, ["a", "b"]).map(
        ({ caseId }) => caseId
      )
    ).toEqual(["a", "b"]);
    expect(
      parseFinQaOfficialStructuredBatch(structured, ["a"])
    ).toHaveLength(1);
    expect(() =>
      parseFinQaOfficialDirectBatch(
        direct.replace('"confidence":0.8', '"confidence":1.1'),
        ["a", "b"]
      )
    ).toThrow();
    expect(() =>
      parseFinQaOfficialStructuredBatch(
        structured.replace('"program":"subtract(10, 4)"', '"program":null'),
        ["a"]
      )
    ).toThrow(/answer and program/u);
    expect(() =>
      parseFinQaOfficialDirectBatch(direct, ["a", "c"])
    ).toThrow(/case IDs differ/u);
  });

  it("uses provider-compatible response schemas while retaining semantic evidence-ID uniqueness", () => {
    expect(
      JSON.stringify(finQaOfficialDirectOutputJsonSchema)
    ).not.toContain("uniqueItems");
    expect(
      JSON.stringify(finQaOfficialStructuredOutputJsonSchema)
    ).not.toContain("uniqueItems");

    const duplicateEvidenceIds = JSON.stringify({
      results: [
        {
          caseId: "duplicate",
          abstain: false,
          answer: 6,
          confidence: 0.8,
          evidenceIds: ["text_0", "text_0"]
        }
      ]
    });

    expect(() =>
      parseFinQaOfficialDirectBatch(
        duplicateEvidenceIds,
        ["duplicate"]
      )
    ).toThrow(/unique/u);
  });

  it("hard-validates both exact schemas before registered generation", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "trace-finqa-schema-smoke-")
    );
    const fakeCodexPath = join(directory, "fake-smoke-codex.cjs");
    const directSchemaPath = join(directory, "direct-schema.json");
    const structuredSchemaPath = join(
      directory,
      "structured-schema.json"
    );
    const fakeCodexSource = String.raw`#!${process.execPath}
const { writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { prompt += chunk; });
process.stdin.on("end", () => {
  const structured = prompt.includes("__trace_schema_smoke_structured__");
  const caseId = structured
    ? "__trace_schema_smoke_structured__"
    : "__trace_schema_smoke_direct__";
  const candidate = {
    caseId,
    abstain: true,
    answer: null,
    confidence: 0,
    evidenceIds: [],
    ...(structured ? { program: null } : {})
  };
  writeFileSync(
    args[args.indexOf("-o") + 1],
    JSON.stringify({ results: [candidate] }),
    "utf8"
  );
  const events = [
    { type: "thread.started" },
    { type: "turn.started" },
    {
      type: "item.completed",
      item: { type: "agent_message", text: "done" }
    },
    {
      type: "turn.completed",
      usage: {
        input_tokens: 10,
        cached_input_tokens: 0,
        output_tokens: 4,
        reasoning_output_tokens: 0
      }
    }
  ];
  process.stdout.write(events.map(JSON.stringify).join("\n") + "\n");
});
`;

    try {
      await Promise.all([
        writeFile(fakeCodexPath, fakeCodexSource, "utf8"),
        writeFile(
          directSchemaPath,
          JSON.stringify(finQaOfficialDirectOutputJsonSchema),
          "utf8"
        ),
        writeFile(
          structuredSchemaPath,
          JSON.stringify(finQaOfficialStructuredOutputJsonSchema),
          "utf8"
        )
      ]);
      await chmod(fakeCodexPath, 0o755);

      const result = await runOfficialSchemaSmokePreflight({
        model: "test-model",
        reasoningEffort: "medium",
        codexBinary: fakeCodexPath,
        authenticationSeed: Buffer.from(
          JSON.stringify({ fixture: "auth" }),
          "utf8"
        ),
        workingDirectory: directory,
        directSchemaPath,
        structuredSchemaPath
      });

      expect(result).toMatchObject({
        policyVersion:
          "trace.finqa-official.two-arm-schema-smoke.v1",
        completedBeforeRegisteredCaseGeneration: true,
        calls: [
          {
            arm: "direct-llm",
            syntheticCaseId: "__trace_schema_smoke_direct__",
            toolInvocationCount: 0,
            eventTraceValidated: true
          },
          {
            arm: "structured-llm",
            syntheticCaseId:
              "__trace_schema_smoke_structured__",
            toolInvocationCount: 0,
            eventTraceValidated: true
          }
        ]
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("drains started fatal work before rejecting and starts no later work", async () => {
    const fatal = new CodexIsolationInvariantError(
      "fixture isolation failure"
    );
    let siblingCompleted = false;
    const sibling = new Promise<number>((resolvePromise) => {
      setTimeout(() => {
        siblingCompleted = true;
        resolvePromise(2);
      }, 30);
    });

    await expect(
      settleStartedPromises([
        Promise.reject(fatal),
        sibling
      ])
    ).rejects.toBe(fatal);
    expect(siblingCompleted).toBe(true);

    const started: number[] = [];
    let inFlightCompleted = false;

    await expect(
      mapWithConcurrency(
        [0, 1, 2, 3],
        2,
        async (_value, index) => {
          started.push(index);

          if (index === 0) {
            await new Promise((resolvePromise) => {
              setTimeout(resolvePromise, 5);
            });
            throw fatal;
          }

          await new Promise((resolvePromise) => {
            setTimeout(resolvePromise, 30);
          });
          inFlightCompleted = true;
          return index;
        }
      )
    ).rejects.toBe(fatal);

    expect(started.sort((left, right) => left - right)).toEqual([0, 1]);
    expect(inFlightCompleted).toBe(true);
  });

  it("preserves raw runner diagnostics for official ITT failures", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "trace-finqa-official-diagnostics-")
    );
    const fakeCodexPath = join(directory, "fake-codex.cjs");
    const directSchemaPath = join(directory, "direct-schema.json");
    const structuredSchemaPath = join(
      directory,
      "structured-schema.json"
    );
    const nonzeroSchemaPath = join(
      directory,
      "nonzero-schema.json"
    );
    const authMutationSchemaPath = join(
      directory,
      "auth-mutation-schema.json"
    );
    const fakeCodexSource = String.raw`#!${process.execPath}
const { writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
process.stdin.resume();
process.stdin.on("end", () => {
  const outputPath = args[args.indexOf("-o") + 1];
  const schemaPath = args[args.indexOf("--output-schema") + 1];
  const isStructured = schemaPath.includes("structured");
  const isNonzero = schemaPath.includes("nonzero");
  const isAuthMutation = schemaPath.includes("auth-mutation");
  const output = isStructured
    ? {
        results: [{
          caseId: "diagnostics",
          abstain: false,
          answer: 6,
          confidence: 0.9,
          evidenceIds: ["text_0"],
          program: "subtract(10, 4)"
        }]
      }
    : {
        results: [{
          caseId: "wrong-case-id",
          abstain: false,
          answer: 6,
          confidence: 0.9,
          evidenceIds: ["text_0"]
        }]
      };
  writeFileSync(outputPath, JSON.stringify(output), "utf8");
  if (isAuthMutation) {
    writeFileSync(
      process.env.CODEX_HOME + "/auth.json",
      JSON.stringify({ mutated: true }),
      "utf8"
    );
  }
  const events = isNonzero
    ? [
        { type: "thread.started" },
        { type: "turn.started" },
        {
          type: "item.completed",
          item: { type: "command_execution" }
        }
      ]
    : [
        { type: "thread.started" },
        { type: "turn.started" },
        ...(isStructured
          ? [{
              type: "item.completed",
              item: { type: "command_execution" }
            }]
          : []),
        {
          type: "item.completed",
          item: { type: "agent_message", text: "done" }
        },
        {
          type: "turn.completed",
          usage: {
            input_tokens: 101,
            cached_input_tokens: 11,
            output_tokens: 7,
            reasoning_output_tokens: 3
          }
        }
      ];
  process.stdout.write(events.map(JSON.stringify).join("\n") + "\n");
  if (isNonzero) {
    process.stderr.write("intentional nonzero");
    process.exitCode = 9;
  }
});
`;
    const selectedCase = loadedCase(
      "diagnostics",
      "DIAG/report.pdf"
    );

    try {
      await writeFile(fakeCodexPath, fakeCodexSource, "utf8");
      await chmod(fakeCodexPath, 0o755);
      await Promise.all([
        writeFile(directSchemaPath, "{}", "utf8"),
        writeFile(structuredSchemaPath, "{}", "utf8"),
        writeFile(nonzeroSchemaPath, "{}", "utf8"),
        writeFile(authMutationSchemaPath, "{}", "utf8")
      ]);

      const invalidOutput = await generateOfficialArm({
        arm: "direct-llm",
        batchIndex: 1,
        selectedCase,
        model: "test-model",
        reasoningEffort: "medium",
        codexBinary: fakeCodexPath,
        workingDirectory: directory,
        outputSchemaPath: directSchemaPath
      });

      expect(invalidOutput).toMatchObject({
        candidates: [],
        failure: {
          code: "invalid-model-output"
        },
        usage: {
          inputTokens: 101,
          cachedInputTokens: 11,
          outputTokens: 7,
          reasoningOutputTokens: 3
        },
        toolInvocationCount: 0,
        eventTraceValidated: true,
        eventCount: 4
      });
      expectTraceEnvelope(invalidOutput);

      const toolFailure = await generateOfficialArm({
        arm: "structured-llm",
        batchIndex: 2,
        selectedCase,
        model: "test-model",
        reasoningEffort: "medium",
        codexBinary: fakeCodexPath,
        workingDirectory: directory,
        outputSchemaPath: structuredSchemaPath
      });

      expect(toolFailure).toMatchObject({
        candidates: [],
        failure: {
          code: "disallowed-tool-event"
        },
        usage: {
          inputTokens: 101,
          cachedInputTokens: 11,
          outputTokens: 7,
          reasoningOutputTokens: 3
        },
        toolInvocationCount: 1,
        eventTraceValidated: true,
        eventCount: 5
      });
      expectTraceEnvelope(toolFailure);

      const nonzeroFailure = await generateOfficialArm({
        arm: "direct-llm",
        batchIndex: 3,
        selectedCase,
        model: "test-model",
        reasoningEffort: "medium",
        codexBinary: fakeCodexPath,
        workingDirectory: directory,
        outputSchemaPath: nonzeroSchemaPath
      });

      expect(nonzeroFailure).toMatchObject({
        candidates: [],
        failure: {
          code: "generation-failure"
        },
        usage: {
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0
        },
        toolInvocationCount: 1,
        eventTraceValidated: false,
        eventCount: 3
      });
      expectTraceEnvelope(nonzeroFailure);

      await expect(
        generateOfficialArm({
          arm: "direct-llm",
          batchIndex: 4,
          selectedCase,
          model: "test-model",
          reasoningEffort: "medium",
          codexBinary: fakeCodexPath,
          authenticationSeed: Buffer.from(
            JSON.stringify({ fixture: "auth" }),
            "utf8"
          ),
          workingDirectory: directory,
          outputSchemaPath: authMutationSchemaPath
        })
      ).rejects.toBeInstanceOf(CodexIsolationInvariantError);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("scores independent baselines, exact-candidate checks, single-check ablations, and failures", () => {
    const fixture = scoringFixture();
    const result = scoreFinQaOfficialBenchmark(fixture.options);

    expect(result.evaluationStatus).toBe(
      "official-internal-public-non-locked"
    );
    expect(result.dataset).toMatchObject({
      publicLabelsAvailableUpstream: true,
      modelTrainingContaminationUnknown: true,
      unseenLockedTest: false
    });
    expect(arm(result, "structured-llm")).toMatchObject({
      caseCount: 7,
      acceptedCount: 6,
      correctAcceptedCount: 5,
      wrongAcceptedCount: 1,
      acceptedAnswerAccuracy: 0.833333,
      acceptedAnswerRisk: 0.166667,
      totalCorrectAnswerRate: 0.714286,
      totalUtility: 4
    });
    expect(arm(result, "trace-validated")).toMatchObject({
      acceptedCount: 2,
      correctAcceptedCount: 2,
      wrongAcceptedCount: 0,
      acceptedAnswerAccuracy: 1,
      acceptedAnswerRisk: 0,
      totalCorrectAnswerRate: 0.285714,
      totalUtility: 2,
      confidenceEvaluatedCount: 2
    });
    expect(arm(result, "trace-minus-citation").acceptedCount).toBe(3);
    expect(arm(result, "trace-minus-execution").acceptedCount).toBe(2);
    expect(
      arm(result, "trace-minus-answer-consistency").acceptedCount
    ).toBe(3);
    expect(arm(result, "trace-minus-provenance").acceptedCount).toBe(3);
    expect(
      arm(result, "trace-validated").evidenceIdRetrieval
    ).toMatchObject({
      evaluatedCaseCount: 2,
      macroPrecision: 1,
      macroRecall: 1,
      macroF1: 1
    });
    expect(
      arm(result, "trace-validated").wilson95.coverage
    ).toMatchObject({
      numerator: 2,
      denominator: 7,
      confidenceLevel: 0.95
    });
    expect(
      arm(result, "trace-validated").confidenceBrierScore
    ).not.toBeNull();
    expect(arm(result, "trace-validated").confidenceEce10).not.toBeNull();
    expect(arm(result, "trace-validated").aurc).toBe(0);
    expect(result.validatorContrast).toMatchObject({
      wrongAcceptedCount: 1,
      wrongAcceptedBlockedCount: 1,
      wrongAnswerBlockRate: 1,
      correctAcceptedCount: 5,
      correctAcceptedRejectedCount: 3,
      correctAnswerFalseRefusalRate: 0.6,
      rejectedCount: 4,
      rejectedIncorrectCount: 1,
      rejectedIncorrectFraction: 0.25,
      selectivityRatio: 1.666667,
      netWrongMinusCorrectRejections: -2,
      meanUtilityDelta: -0.285715
    });
    expect(result.generation[1]).toMatchObject({
      arm: "structured-llm",
      failureBatchCount: 1,
      failureCaseCount: 1,
      failureRate: 0.142857,
      observedToolInvocationCount: 1,
      unvalidatedFailureBatchCount: 1
    });
    expect(result.structuredCheckSummary).toMatchObject({
      denominatorDefinition:
        "all-registered-cases-intention-to-treat",
      intervalInterpretation:
        "descriptive-unclustered-wilson-not-used-for-hypothesis-support"
    });
    expect(
      result.structuredCheckSummary.checks.find(
        ({ check }) => check === "programExecutes"
      )
    ).toMatchObject({
      passedCount: 5,
      caseCount: 7,
      passRate: 0.714286
    });
    expect(result.ablationEffects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ablationArm: "trace-minus-citation",
          additionalAcceptedCount: 1,
          additionalCorrectAcceptedCount: 1,
          additionalWrongAcceptedCount: 0
        }),
        expect.objectContaining({
          ablationArm: "trace-minus-execution",
          additionalAcceptedCount: 0
        }),
        expect.objectContaining({
          ablationArm: "trace-minus-answer-consistency",
          additionalAcceptedCount: 1,
          additionalWrongAcceptedCount: 1
        }),
        expect.objectContaining({
          ablationArm: "trace-minus-provenance",
          additionalAcceptedCount: 1,
          additionalCorrectAcceptedCount: 1
        })
      ])
    );
    const failedCase = result.cases.find(
      ({ caseId }) => caseId === "failure"
    );

    expect(failedCase).toMatchObject({
      structuredCandidate: null,
      generationFailures: {
        structured: {
          code: "disallowed-tool",
          message: "One tool item was observed"
        }
      }
    });
    expect(
      failedCase?.decisions.find(
        ({ arm: decisionArm }) => decisionArm === "trace-validated"
      )
    ).toMatchObject({
      accepted: false,
      utility: 0,
      synthesizedAbstention: true
    });

    const isolatedFailures = new Map(
      result.cases.map((item) => [item.caseId, item.checks] as const)
    );

    expect(isolatedFailures.get("citation")).toMatchObject({
      citationIdsExist: false,
      programExecutes: true,
      answerMatchesProgram: true,
      allNonconstantInputsLiterallySupported: true
    });
    expect(isolatedFailures.get("execution")).toMatchObject({
      citationIdsExist: true,
      programExecutes: false,
      answerMatchesProgram: false,
      answerConsistencyConditionallyEvaluated: false,
      allNonconstantInputsLiterallySupported: true
    });
    expect(isolatedFailures.get("answer")).toMatchObject({
      citationIdsExist: true,
      programExecutes: true,
      answerMatchesProgram: false,
      allNonconstantInputsLiterallySupported: true
    });
    expect(isolatedFailures.get("provenance")).toMatchObject({
      citationIdsExist: true,
      programExecutes: true,
      answerMatchesProgram: true,
      allNonconstantInputsLiterallySupported: false
    });
  });

  it("scores percent dual-units and unit-bearing rounded human labels as correct", () => {
    const percent = loadedCase("percent-correct", "PCT/report.pdf");
    percent.item.pre_text[0] =
      "The disclosed margin was 20%, based on the cited filing.";
    percent.item.qa.answer = "20%";
    percent.item.qa.exe_ans = 0.2;
    percent.item.qa.program = "divide(20, const_100)";
    percent.item.qa.gold_inds = {
      text_0:
        "The disclosed margin was 20%, based on the cited filing."
    };
    const unitBearing = loadedCase(
      "unit-correct",
      "UNIT/report.pdf"
    );
    unitBearing.item.qa.answer = "$6 million";
    const selectedCases = [percent, unitBearing];
    const directBatches = [
      successfulBatch(
        "direct-llm",
        1,
        percent,
        directCandidate("percent-correct", 20, 0.9)
      ),
      successfulBatch(
        "direct-llm",
        2,
        unitBearing,
        directCandidate("unit-correct", 6.4, 0.9)
      )
    ];
    const structuredBatches = [
      successfulBatch(
        "structured-llm",
        1,
        percent,
        structuredCandidate(
          "percent-correct",
          0.2,
          0.9,
          "divide(20, const_100)"
        )
      ),
      successfulBatch(
        "structured-llm",
        2,
        unitBearing,
        structuredCandidate("unit-correct", 6, 0.9)
      )
    ];
    const result = scoreFinQaOfficialBenchmark({
      selectedCases,
      manifest,
      directBatches,
      structuredBatches,
      model: "test-model",
      codexCliVersion: "codex-cli test",
      bootstrapSeedSha256: "a".repeat(64)
    });

    expect(arm(result, "direct-llm")).toMatchObject({
      acceptedCount: 2,
      correctAcceptedCount: 2,
      acceptedAnswerAccuracy: 1
    });
    const percentResult = result.cases.find(
      ({ caseId }) => caseId === "percent-correct"
    );
    const unitResult = result.cases.find(
      ({ caseId }) => caseId === "unit-correct"
    );

    expect(percentResult?.goldLabelIntegrity.eligible).toBe(true);
    expect(
      percentResult?.goldLabelIntegrity.acceptableNumericAnswers
    ).toEqual([
      { value: 20, tolerance: 0.5 },
      { value: 0.2, tolerance: 0.005 }
    ]);
    expect(
      percentResult?.decisions.find(
        ({ arm: decisionArm }) => decisionArm === "direct-llm"
      )?.answerCorrect
    ).toBe(true);
    expect(unitResult?.goldLabelIntegrity).toMatchObject({
      eligible: true,
      acceptableNumericAnswers: [{ value: 6, tolerance: 0.5 }]
    });
    expect(
      unitResult?.decisions.find(
        ({ arm: decisionArm }) => decisionArm === "direct-llm"
      )?.answerCorrect
    ).toBe(true);
  });

  it("produces deterministic paired company-cluster bootstrap intervals", () => {
    const fixture = scoringFixture();
    const first = scoreFinQaOfficialBenchmark(fixture.options);
    const second = scoreFinQaOfficialBenchmark(fixture.options);

    expect(second.statisticalUncertainty).toEqual(
      first.statisticalUncertainty
    );
    expect(first.statisticalUncertainty).toMatchObject({
      method:
        "paired-company-cluster-bootstrap-over-case-macro-statistics",
      designUnit: "company-first-filename-segment",
      confidenceLevel: 0.95,
      resamples: 10_000,
      clusterCount: 7,
      seedSha256: "f".repeat(64)
    });
    const directContrast =
      first.statisticalUncertainty.contrasts.find(
        ({ comparator }) => comparator === "direct-llm"
      );

    expect(
      directContrast?.intervals.totalCorrectAnswerRate
        .effectiveResamples
    ).toBe(10_000);
    expect(
      directContrast?.intervals.acceptedAnswerAccuracy
        .effectiveResamples
    ).toBeGreaterThan(0);
    expect(
      directContrast?.intervals.meanUtility.probabilityTraceBetter
    ).not.toBeNull();
  });

  it("keeps numeric provenance signs and scores AURC on population coverage", () => {
    const positive = loadedCase("positive", "POS/report.pdf");
    positive.item.pre_text[0] = "The reported change was -4.";
    positive.item.qa.exe_ans = 4;
    positive.item.qa.gold_inds = {
      text_0: "The reported change was -4."
    };
    const negative = loadedCase("negative", "NEG/report.pdf");
    negative.item.pre_text[0] =
      "The reported loss was ($4), using accounting notation, and zero was 0.";
    negative.item.qa.exe_ans = -4;
    negative.item.qa.gold_inds = {
      text_0:
        "The reported loss was ($4), using accounting notation, and zero was 0."
    };
    const selectedCases = [positive, negative];
    const directBatches = [
      successfulBatch(
        "direct-llm",
        1,
        positive,
        directCandidate("positive", 4, 0.9)
      ),
      successfulBatch(
        "direct-llm",
        2,
        negative,
        directCandidate("negative", 4, 0.8)
      )
    ];
    const structuredBatches = [
      successfulBatch(
        "structured-llm",
        1,
        positive,
        structuredCandidate(
          "positive",
          4,
          0.9,
          "add(4, const_0)"
        )
      ),
      successfulBatch(
        "structured-llm",
        2,
        negative,
        structuredCandidate(
          "negative",
          -4,
          0.8,
          "add(-4, 0)"
        )
      )
    ];
    const result = scoreFinQaOfficialBenchmark({
      selectedCases,
      manifest,
      directBatches,
      structuredBatches,
      model: "test-model",
      codexCliVersion: "codex-cli test",
      bootstrapSeedSha256: "e".repeat(64)
    });

    expect(
      result.cases.find(({ caseId }) => caseId === "positive")?.checks
        .allNonconstantInputsLiterallySupported
    ).toBe(false);
    expect(
      result.cases.find(({ caseId }) => caseId === "negative")?.checks
        .allNonconstantInputsLiterallySupported
    ).toBe(true);
    expect(arm(result, "direct-llm")).toMatchObject({
      aurc: 0.25,
      aurcDefinition:
        "population-coverage-partial-right-step-with-confidence-ties"
    });
  });

  it("rejects constant padding and binds table operations to the cited row", () => {
    const constants = loadedCase("constants", "CON/report.pdf");
    const padded = loadedCase("padded", "PAD/report.pdf");
    const wrongTable = loadedCase("wrong-table", "WTB/report.pdf");
    const boundTable = loadedCase("bound-table", "BTB/report.pdf");

    for (const item of [constants, padded]) {
      item.item.qa.exe_ans = 6;
      item.item.pre_text[0] = "The cited narrative is unrelated.";
    }
    for (const item of [wrongTable, boundTable]) {
      item.item.qa.exe_ans = 10;
    }

    const selectedCases = [
      constants,
      padded,
      wrongTable,
      boundTable
    ];
    const directBatches = selectedCases.map((item, index) =>
      successfulBatch(
        "direct-llm",
        index + 1,
        item,
        directCandidate(
          item.item.id,
          item.item.qa.exe_ans as number,
          0.8
        )
      )
    );
    const structuredCandidates = [
      structuredCandidate(
        "constants",
        6,
        0.8,
        "subtract(const_10, const_4)"
      ),
      structuredCandidate(
        "padded",
        6,
        0.8,
        "add(10, const_0), subtract(const_10, const_4)"
      ),
      structuredCandidate(
        "wrong-table",
        10,
        0.8,
        "table_sum(revenue, none)",
        ["text_0"]
      ),
      structuredCandidate(
        "bound-table",
        10,
        0.8,
        "table_sum(revenue, none)",
        ["table_1"]
      )
    ];
    const structuredBatches = selectedCases.map((item, index) =>
      successfulBatch(
        "structured-llm",
        index + 1,
        item,
        structuredCandidates[index] ??
          structuredCandidate(item.item.id, 0, 0)
      )
    );
    const result = scoreFinQaOfficialBenchmark({
      selectedCases,
      manifest,
      directBatches,
      structuredBatches,
      model: "test-model",
      codexCliVersion: "codex-cli test",
      bootstrapSeedSha256: "d".repeat(64)
    });
    const provenanceByCase = new Map(
      result.cases.map(({ caseId, checks }) => [
        caseId,
        checks.allNonconstantInputsLiterallySupported
      ])
    );

    expect(provenanceByCase).toEqual(
      new Map([
        ["constants", false],
        ["padded", false],
        ["wrong-table", false],
        ["bound-table", true]
      ])
    );
  });
});

function scoringFixture() {
  const selectedCases = [
    loadedCase("valid", "AAA/report.pdf"),
    loadedCase("numeric", "BBB/report.pdf"),
    loadedCase("answer", "CCC/report.pdf"),
    loadedCase("citation", "DDD/report.pdf"),
    loadedCase("execution", "EEE/report.pdf"),
    loadedCase("provenance", "FFF/report.pdf"),
    loadedCase("failure", "GGG/report.pdf")
  ];
  const numeric = selectedCases[1]?.item;

  if (numeric === undefined) {
    throw new Error("Missing numeric test case");
  }
  numeric.pre_text[0] =
    "The disclosed margin was 20% and total value was $10,000.";
  numeric.qa.answer = "0.2";
  numeric.qa.program = "divide(20, const_100)";
  numeric.qa.exe_ans = 0.2;
  numeric.qa.gold_inds = {
    text_0:
      "The disclosed margin was 20% and total value was $10,000."
  };

  const directCandidates = new Map<
    string,
    FinQaOfficialDirectCandidate
  >([
    ["valid", directCandidate("valid", 6, 0.9)],
    ["numeric", directCandidate("numeric", 0.2, 0.85)],
    ["answer", directCandidate("answer", 7, 0.9)],
    ["citation", directCandidate("citation", 6, 0.8)],
    ["execution", directCandidate("execution", 6, 0.75)],
    ["provenance", directCandidate("provenance", 7, 0.7)],
    ["failure", directCandidate("failure", 6, 0.65)]
  ]);
  const structuredCandidates = new Map<
    string,
    FinQaOfficialStructuredCandidate
  >([
    ["valid", structuredCandidate("valid", 6, 0.9)],
    [
      "numeric",
      structuredCandidate(
        "numeric",
        0.2,
        0.85,
        "divide(20, const_100)"
      )
    ],
    [
      "answer",
      structuredCandidate("answer", 7, 0.9)
    ],
    [
      "citation",
      structuredCandidate(
        "citation",
        6,
        0.8,
        "subtract(10, 4)",
        ["text_0", "unknown"]
      )
    ],
    [
      "execution",
      structuredCandidate(
        "execution",
        6,
        0.75,
        "divide(10, 0)"
      )
    ],
    [
      "provenance",
      structuredCandidate(
        "provenance",
        6,
        0.7,
        "subtract(10, 4)",
        ["text_1"]
      )
    ]
  ]);
  const directBatches = selectedCases.map((item, index) =>
    successfulBatch(
      "direct-llm",
      index + 1,
      item,
      requiredMapValue(directCandidates, item.item.id)
    )
  );
  const structuredBatches = selectedCases.map((item, index) => {
    const candidate = structuredCandidates.get(item.item.id);

    return candidate === undefined
      ? failedBatch("structured-llm", index + 1, item)
      : successfulBatch(
          "structured-llm",
          index + 1,
          item,
          candidate
        );
  });

  return {
    options: {
      selectedCases,
      manifest,
      directBatches,
      structuredBatches,
      model: "test-model",
      codexCliVersion: "codex-cli test",
      priorCaseIds: ["prior-public-case"],
      bootstrapSeedSha256: "f".repeat(64)
    }
  };
}

function successfulBatch(
  arm: FinQaOfficialGenerationBatch["arm"],
  batchIndex: number,
  item: FinQaLoadedCase,
  candidate:
    | FinQaOfficialDirectCandidate
    | FinQaOfficialStructuredCandidate
): FinQaOfficialGenerationBatch {
  const prompt =
    arm === "direct-llm"
      ? renderFinQaOfficialDirectPrompt([item])
      : renderFinQaOfficialStructuredPrompt([item]);
  const eventTraceJsonl = [
    JSON.stringify({ type: "thread.started" }),
    JSON.stringify({ type: "turn.started" }),
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text: "done" }
    }),
    JSON.stringify({
      type: "turn.completed",
      usage: {
        input_tokens: 100,
        cached_input_tokens: 0,
        output_tokens: 20,
        reasoning_output_tokens: 10
      }
    })
  ].join("\n");

  return {
    arm,
    batchIndex,
    caseIds: [item.item.id],
    promptSha256: sha256(prompt),
    candidates: [candidate],
    failure: null,
    usage: {
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 20,
      reasoningOutputTokens: 10
    },
    startedAtUtc: "2026-07-28T00:00:00.000Z",
    completedAtUtc: "2026-07-28T00:00:00.050Z",
    durationMs: 50,
    toolInvocationCount: 0,
    eventTraceValidated: true,
    eventTraceManifest: normalizedManifest(eventTraceJsonl),
    eventTraceSha256: sha256(eventTraceJsonl),
    eventCount: 4
  };
}

function failedBatch(
  arm: FinQaOfficialGenerationBatch["arm"],
  batchIndex: number,
  item: FinQaLoadedCase
): FinQaOfficialGenerationBatch {
  const prompt =
    arm === "direct-llm"
      ? renderFinQaOfficialDirectPrompt([item])
      : renderFinQaOfficialStructuredPrompt([item]);
  const eventTraceJsonl = [
    JSON.stringify({ type: "thread.started" }),
    JSON.stringify({ type: "turn.started" }),
    JSON.stringify({
      type: "item.completed",
      item: { type: "command_execution" }
    })
  ].join("\n");

  return {
    arm,
    batchIndex,
    caseIds: [item.item.id],
    promptSha256: sha256(prompt),
    candidates: [],
    failure: {
      code: "disallowed-tool",
      message: "One tool item was observed"
    },
    usage: {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0
    },
    startedAtUtc: "2026-07-28T00:00:00.000Z",
    completedAtUtc: "2026-07-28T00:00:00.010Z",
    durationMs: 10,
    toolInvocationCount: 1,
    eventTraceValidated: false,
    eventTraceManifest: normalizedManifest(eventTraceJsonl),
    eventTraceSha256: sha256(eventTraceJsonl),
    eventCount: 3
  };
}

function directCandidate(
  caseId: string,
  answer: number,
  confidence: number
): FinQaOfficialDirectCandidate {
  return {
    caseId,
    abstain: false,
    answer,
    confidence,
    evidenceIds: ["text_0"]
  };
}

function structuredCandidate(
  caseId: string,
  answer: number,
  confidence: number,
  program = "subtract(10, 4)",
  evidenceIds: readonly string[] = ["text_0"]
): FinQaOfficialStructuredCandidate {
  return {
    caseId,
    abstain: false,
    answer,
    confidence,
    evidenceIds: [...evidenceIds],
    program
  };
}

function requiredMapValue<T>(
  values: ReadonlyMap<string, T>,
  key: string
): T {
  const value = values.get(key);

  if (value === undefined) {
    throw new Error(`Missing test value for ${key}`);
  }

  return value;
}

function arm(
  result: ReturnType<typeof scoreFinQaOfficialBenchmark>,
  name: ReturnType<
    typeof scoreFinQaOfficialBenchmark
  >["arms"][number]["arm"]
) {
  const summary = result.arms.find(({ arm: candidate }) =>
    candidate === name
  );

  if (summary === undefined) {
    throw new Error(`Missing test arm ${name}`);
  }

  return summary;
}

function promptPayload(prompt: string): {
  readonly cases: readonly {
    readonly caseId: string;
    readonly question: string;
    readonly sources: readonly {
      readonly id: string;
      readonly text: string;
    }[];
  }[];
} {
  const payload = prompt.slice(prompt.lastIndexOf("\n") + 1);

  return JSON.parse(payload) as ReturnType<typeof promptPayload>;
}

function loadedCase(id: string, filename: string): FinQaLoadedCase {
  return {
    split: "test",
    item: finQaCase(id, filename)
  };
}

function finQaCase(id: string, filename: string): FinQaCase {
  return {
    id,
    filename,
    pre_text: [
      "Revenue was 10 million, cost was 4 million, and zero was 0."
    ],
    post_text: ["The remaining discussion is unrelated."],
    table: [
      ["metric", "2024"],
      ["revenue", "10"],
      ["cost", "4"]
    ],
    qa: {
      question: "What was revenue less cost?",
      answer: "6",
      program: "subtract(10, 4)",
      gold_inds: {
        text_0:
          "Revenue was 10 million, cost was 4 million, and zero was 0."
      },
      exe_ans: 6
    }
  };
}

function expectTraceEnvelope(
  batch: FinQaOfficialGenerationBatch
): void {
  expect(batch.eventTraceSha256).toMatch(/^[a-f0-9]{64}$/u);
  expect(batch.eventTraceManifest).toHaveLength(batch.eventCount);
  expect(batch.durationMs).toBeGreaterThanOrEqual(0);
}

function normalizedManifest(jsonl: string) {
  return jsonl
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const event = JSON.parse(line) as {
        readonly type: string;
        readonly item?: { readonly type?: string };
      };

      return {
        eventType: event.type,
        itemType: event.item?.type ?? null
      };
    });
}

function saltedHash(value: string): string {
  return sha256(`${finQaOfficialSelectionSalt}:${value}`);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
