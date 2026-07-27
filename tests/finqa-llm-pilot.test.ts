import { describe, expect, it } from "vitest";

import type {
  FinQaCase,
  FinQaLoadedCase,
  FinQaManifest
} from "../src/benchmark/finqa/contracts.js";
import {
  parseFinQaGeneratedBatch,
  parseStoredFinQaLlmPilot,
  renderFinQaLlmBatchPrompt,
  scoreFinQaLlmPilot,
  selectFinQaLlmPilotCases
} from "../src/benchmark/finqa/llm-pilot.js";
import type {
  FinQaLlmBatch
} from "../src/benchmark/finqa/llm-pilot.js";
import {
  inspectCodexJsonl
} from "../src/benchmark/finqa/llm-pilot-runner.js";
import {
  runBenchmarkFinQaLlmRescore
} from "../src/commands/benchmark-finqa-llm-rescore.js";

const manifest: FinQaManifest = {
  schemaVersion: "trace.public-dataset-manifest.v1",
  dataset: "FinQA",
  repositoryUrl: "https://github.com/czyssrs/FinQA",
  paperUrl: "https://aclanthology.org/2021.emnlp-main.300/",
  commit: "0f16e2867befa6840783e58be38c9efb9229d742",
  license: "MIT",
  expectedReportCount: 4,
  splits: [
    {
      name: "test",
      relativePath: "dataset/test.json",
      sha256: "1".repeat(64),
      expectedCaseCount: 5
    }
  ]
};

describe("FinQA gold-hidden LLM pilot", () => {
  it("selects a stable report-disjoint test sample", () => {
    const cases = [
      loadedCase("train-1", "train.pdf", "train"),
      loadedCase("test-a-1", "a.pdf", "test"),
      loadedCase("test-a-2", "a.pdf", "test"),
      loadedCase("test-b-1", "b.pdf", "test"),
      loadedCase("test-c-1", "c.pdf", "test")
    ];
    const first = selectFinQaLlmPilotCases(cases, 3);
    const second = selectFinQaLlmPilotCases([...cases].reverse(), 3);

    expect(second.map(({ item }) => item.id)).toEqual(
      first.map(({ item }) => item.id)
    );
    expect(new Set(first.map(({ item }) => item.filename)).size).toBe(3);
    expect(first.every(({ split }) => split === "test")).toBe(true);
  });

  it("does not expose FinQA gold supervision in the prompt", () => {
    const item = finQaCase("test-a", "a.pdf");
    const prompt = renderFinQaLlmBatchPrompt([{ split: "test", item }]);

    expect(prompt).toContain(item.qa.question);
    expect(prompt).toContain("table_1");
    expect(prompt).not.toContain(item.qa.program);
    expect(prompt).not.toContain('"gold_inds"');
    expect(prompt).not.toContain('"exe_ans"');
    expect(prompt).not.toContain('"answer":"6"');
  });

  it("requires exactly the requested case IDs", () => {
    const valid = JSON.stringify({
      results: [
        {
          caseId: "case-a",
          abstain: false,
          answer: 6,
          program: "subtract(10, 4)",
          evidenceIds: ["text_0"]
        }
      ]
    });

    expect(parseFinQaGeneratedBatch(valid, ["case-a"])).toHaveLength(1);
    expect(() => parseFinQaGeneratedBatch(valid, ["case-b"])).toThrow(
      /case IDs differ/u
    );
  });

  it("reuses one candidate set and exposes the validator trade-off", () => {
    const selectedCases = [
      loadedCase("correct", "correct.pdf", "test"),
      loadedCase("wrong", "wrong.pdf", "test")
    ];
    const batch: FinQaLlmBatch = {
      batchIndex: 1,
      caseIds: ["correct", "wrong"],
      promptSha256: "a".repeat(64),
      candidates: [
        {
          caseId: "correct",
          abstain: false,
          answer: 6,
          program: "subtract(10, 4)",
          evidenceIds: ["text_0"]
        },
        {
          caseId: "wrong",
          abstain: false,
          answer: 7,
          program: "subtract(10, 4)",
          evidenceIds: ["text_0"]
        }
      ],
      usage: {
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 20,
        reasoningOutputTokens: 10
      },
      toolInvocationCount: 0,
      eventTraceValidated: true,
      eventTraceSha256: "c".repeat(64),
      eventCount: 5
    };
    const result = scoreFinQaLlmPilot({
      selectedCases,
      manifest,
      verifiedSplits: [],
      model: "test-model",
      codexCliVersion: "codex-cli test",
      batchSize: 2,
      batches: [batch]
    });

    expect(result.arms).toEqual([
      {
        arm: "raw-generator",
        caseCount: 2,
        acceptedCount: 2,
        coverage: 1,
        correctAcceptedCount: 1,
        incorrectAcceptedCount: 1,
        acceptedAnswerAccuracy: 0.5,
        totalCorrectAnswerRate: 0.5
      },
      {
        arm: "validated-generator",
        caseCount: 2,
        acceptedCount: 1,
        coverage: 0.5,
        correctAcceptedCount: 1,
        incorrectAcceptedCount: 0,
        acceptedAnswerAccuracy: 1,
        totalCorrectAnswerRate: 0.5
      }
    ]);
    expect(result.validatorContrast).toMatchObject({
      pairedCandidateReuse: true,
      wrongRawAnswerCount: 1,
      wrongRawAnswerBlockedCount: 1,
      wrongAnswerBlockRate: 1,
      correctRawAnswerRejectedCount: 0,
      correctAnswerFalseRefusalRate: 0,
      acceptedAnswerAccuracyDelta: 0.5,
      coverageDelta: -0.5
    });

    const serialized = `${JSON.stringify(result, null, 2)}\n`;
    const stored = parseStoredFinQaLlmPilot(serialized);
    const rescored = scoreFinQaLlmPilot({
      selectedCases,
      manifest,
      verifiedSplits: [],
      model: stored.model,
      codexCliVersion: stored.codexCliVersion,
      batchSize: stored.batchSize,
      batches: stored.batches
    });

    expect(`${JSON.stringify(rescored, null, 2)}\n`).toBe(serialized);
  });

  it("counts non-message Codex items as disallowed tools", () => {
    const summary = inspectCodexJsonl(
      [
        JSON.stringify({ type: "thread.started" }),
        JSON.stringify({ type: "turn.started" }),
        JSON.stringify({
          type: "item.completed",
          item: { type: "agent_message" }
        }),
        JSON.stringify({
          type: "item.completed",
          item: { type: "web_search" }
        }),
        JSON.stringify({
          type: "turn.completed",
          usage: {
            input_tokens: 30,
            cached_input_tokens: 5,
            output_tokens: 10
          }
        })
      ].join("\n")
    );

    expect(summary).toMatchObject({
      usage: {
        inputTokens: 30,
        cachedInputTokens: 5,
        outputTokens: 10,
        reasoningOutputTokens: 0
      },
      toolInvocationCount: 1,
      eventCount: 5
    });
    expect(summary.eventTraceSha256).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("fails closed for unknown or incomplete Codex event traces", () => {
    expect(() =>
      inspectCodexJsonl(
        [
          JSON.stringify({ type: "thread.started" }),
          JSON.stringify({ type: "turn.started" }),
          JSON.stringify({ type: "future.event" })
        ].join("\n")
      )
    ).toThrow(/unknown event type/u);

    expect(() =>
      inspectCodexJsonl(
        [
          JSON.stringify({ type: "thread.started" }),
          JSON.stringify({ type: "turn.started" })
        ].join("\n")
      )
    ).toThrow(/trace is incomplete/u);

    expect(() =>
      inspectCodexJsonl(
        [
          JSON.stringify({
            type: "turn.completed",
            usage: {}
          }),
          JSON.stringify({
            type: "item.completed",
            item: { type: "agent_message" }
          }),
          JSON.stringify({ type: "turn.started" }),
          JSON.stringify({ type: "thread.started" })
        ].join("\n")
      )
    ).toThrow(/out-of-order completion/u);

    expect(() =>
      inspectCodexJsonl(
        [
          JSON.stringify({ type: "thread.started" }),
          JSON.stringify({ type: "turn.started" }),
          JSON.stringify({
            type: "item.completed",
            item: { type: "agent_message" }
          }),
          JSON.stringify({
            type: "turn.completed",
            usage: {}
          }),
          JSON.stringify({ type: "turn.started" })
        ].join("\n")
      )
    ).toThrow(/after turn completion/u);
  });

  it("rejects citations that do not contain any program input", () => {
    const item = finQaCase("citation-mismatch", "mismatch.pdf");
    item.qa.question =
      "What was revenue less cost when revenue was 10 and cost was 4?";
    item.post_text[0] = "An unrelated contract lasted 10 years.";
    const result = scoreFinQaLlmPilot({
      selectedCases: [{ split: "test", item }],
      manifest,
      verifiedSplits: [],
      model: "test-model",
      codexCliVersion: "codex-cli test",
      batchSize: 1,
      batches: [
        {
          batchIndex: 1,
          caseIds: [item.id],
          promptSha256: "b".repeat(64),
          candidates: [
            {
              caseId: item.id,
              abstain: false,
              answer: 6,
              program: "subtract(10,4)",
              evidenceIds: ["text_1"]
            }
          ],
          usage: {
            inputTokens: 10,
            cachedInputTokens: 0,
            outputTokens: 5,
            reasoningOutputTokens: 0
          },
          toolInvocationCount: 0,
          eventTraceValidated: true,
          eventTraceSha256: "d".repeat(64),
          eventCount: 5
        }
      ]
    });

    expect(result.cases[0]?.checks).toMatchObject({
      citedInputSupport: true,
      allProgramInputsCited: false
    });
    expect(result.cases[0]?.validatedGeneratorAccepted).toBe(false);
  });

  it("rejects stored pilot artifacts whose candidate hash was altered", () => {
    const stored = minimalStoredArtifact();
    const candidate = stored.batches[0]?.candidates[0];

    if (candidate === undefined) {
      throw new Error("Test fixture is missing its candidate");
    }
    candidate.answer = 7;

    expect(() =>
      parseStoredFinQaLlmPilot(JSON.stringify(stored))
    ).toThrow(/candidate set SHA-256 mismatch/u);
  });

  it("refuses to overwrite the artifact being rescored", async () => {
    await expect(
      runBenchmarkFinQaLlmRescore({
        command: "benchmark-finqa-llm-rescore",
        dataset: "/not/read",
        manifest: "/not/read",
        input: "/tmp/trace-same-artifact.json",
        out: "/tmp/trace-same-artifact.json"
      })
    ).rejects.toThrow(/input and output paths must be different/u);
  });
});

function minimalStoredArtifact() {
  return {
    schemaVersion: "trace.finqa-llm-pilot.v2",
    dataset: {
      commit: "0f16e2867befa6840783e58be38c9efb9229d742"
    },
    sampling: {
      method: "sha256-report-order-then-case-order",
      actualCaseCount: 1,
      sampleCaseIds: ["case-a"]
    },
    generation: {
      model: "test-model",
      codexCliVersion: "codex-cli test",
      scorerVersion: "trace.finqa-llm-scorer.v2",
      batchSize: 1,
      candidateSetSha256:
        "07c8478d0d1b61d40e1bcd6090d75d968e8fa46a41632c2498f320f0e3e67094"
    },
    batches: [
      {
        batchIndex: 1,
        caseIds: ["case-a"],
        promptSha256: "a".repeat(64),
        candidates: [
          {
            caseId: "case-a",
            abstain: false,
            answer: 6,
            program: "subtract(10,4)",
            evidenceIds: ["text_0"]
          }
        ],
        usage: {
          inputTokens: 1,
          cachedInputTokens: 0,
          outputTokens: 1,
          reasoningOutputTokens: 0
        },
        toolInvocationCount: 0,
        eventTraceValidated: true,
        eventTraceSha256: "e".repeat(64),
        eventCount: 5
      }
    ]
  };
}

function loadedCase(
  id: string,
  filename: string,
  split: FinQaLoadedCase["split"]
): FinQaLoadedCase {
  return {
    split,
    item: finQaCase(id, filename)
  };
}

function finQaCase(id: string, filename: string): FinQaCase {
  return {
    id,
    filename,
    pre_text: ["Revenue was 10 million and cost was 4 million."],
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
        text_0: "Revenue was 10 million and cost was 4 million."
      },
      exe_ans: 6
    }
  };
}
