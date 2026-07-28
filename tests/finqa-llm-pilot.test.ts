import { createHash } from "node:crypto";
import {
  access,
  chmod,
  mkdtemp,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  CodexIsolationInvariantError,
  inspectCodexJsonl,
  IsolatedCodexJsonPromptError,
  runIsolatedCodexJsonPrompt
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

  it("runs schema-bound JSON prompts with explicit isolation and rejects tool items", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "trace-isolated-codex-test-")
    );
    const fakeCodexPath = join(directory, "fake-codex.cjs");
    const outputSchemaPath = join(directory, "output-schema.json");
    const fakeCodexSource = String.raw`#!${process.execPath}
const {
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  prompt += chunk;
});
process.stdin.on("end", () => {
  const outputIndex = args.indexOf("-o");
  if (outputIndex < 0 || args[outputIndex + 1] === undefined) {
    process.stderr.write("missing output path");
    process.exitCode = 2;
    return;
  }
  writeFileSync(
    args[outputIndex + 1],
    JSON.stringify({
      ok: true,
      prompt,
      args,
      isolation: process.env.CODEX_HOME === undefined
        ? null
        : {
            codexHome: process.env.CODEX_HOME,
            sqliteHome: process.env.CODEX_SQLITE_HOME,
            home: process.env.HOME,
            xdgConfigHome: process.env.XDG_CONFIG_HOME,
            entries: readdirSync(process.env.CODEX_HOME).sort(),
            homeMode: statSync(process.env.CODEX_HOME).mode & 0o777,
            authMode:
              statSync(join(process.env.CODEX_HOME, "auth.json")).mode &
              0o777,
            authBytes:
              readFileSync(join(process.env.CODEX_HOME, "auth.json")).length,
            alternateAuthEnvironmentPresent: [
              "CODEX_API_KEY",
              "CODEX_ACCESS_TOKEN",
              "OPENAI_API_KEY"
            ].some((name) => process.env[name] !== undefined),
            nonAllowlistedEnvironmentPresent:
              process.env.TRACE_ISOLATION_SECRET !== undefined
          }
    }),
    "utf8"
  );
  if (prompt.includes("MUTATE_AUTH")) {
    writeFileSync(
      join(process.env.CODEX_HOME, "auth.json"),
      JSON.stringify({ mutated: true }),
      "utf8"
    );
  }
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
        input_tokens: 11,
        cached_input_tokens: 2,
        output_tokens: 3,
        reasoning_output_tokens: 1
      }
    }
  ];
  if (prompt.includes("INCOMPLETE")) {
    events.splice(
      0,
      events.length,
      { type: "thread.started" },
      { type: "turn.started" },
      {
        type: "item.completed",
        item: { type: "command_execution" }
      }
    );
  } else if (prompt.includes("USE_TOOL")) {
    events.splice(2, 0, {
      type: "item.completed",
      item: { type: "command_execution" }
    });
  }
  process.stdout.write(events.map(JSON.stringify).join("\n") + "\n");
  if (prompt.includes("NONZERO")) {
    process.stderr.write("intentional nonzero");
    process.exitCode = 7;
  }
});
`;

    try {
      await writeFile(fakeCodexPath, fakeCodexSource, "utf8");
      await chmod(fakeCodexPath, 0o755);
      await writeFile(
        outputSchemaPath,
        JSON.stringify({
          type: "object",
          additionalProperties: true
        }),
        "utf8"
      );

      const prompt = "Return one JSON object.";
      const result = await runIsolatedCodexJsonPrompt({
        prompt,
        model: "test-model",
        reasoningEffort: "medium",
        codexBinary: fakeCodexPath,
        workingDirectory: directory,
        outputSchemaPath
      });
      const parsed = JSON.parse(result.resultJsonText) as {
        readonly ok: boolean;
        readonly prompt: string;
        readonly args: readonly string[];
      };

      expect(parsed).toMatchObject({
        ok: true,
        prompt
      });
      expect(parsed.args).toEqual(expect.arrayContaining([
        "exec",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--strict-config",
        "--disable",
        "--skip-git-repo-check",
        "--json",
        "-"
      ]));
      for (const feature of [
        "plugins",
        "remote_plugin",
        "apps",
        "shell_tool",
        "shell_snapshot",
        "multi_agent",
        "hooks",
        "goals",
        "memories"
      ]) {
        expect(parsed.args).toEqual(
          expect.arrayContaining(["--disable", feature])
        );
      }
      expect(flagValue(parsed.args, "--ask-for-approval")).toBe("never");
      expect(flagValue(parsed.args, "--config")).toBe(
        'model_reasoning_effort="medium"'
      );
      expect(flagValue(parsed.args, "-s")).toBe("read-only");
      expect(flagValue(parsed.args, "-C")).toBe(directory);
      expect(flagValue(parsed.args, "-m")).toBe("test-model");
      expect(flagValue(parsed.args, "--output-schema")).toBe(
        outputSchemaPath
      );
      expect(result).toMatchObject({
        usage: {
          inputTokens: 11,
          cachedInputTokens: 2,
          outputTokens: 3,
          reasoningOutputTokens: 1
        },
        toolInvocationCount: 0,
        eventTraceValidated: true,
        eventCount: 4,
        promptSha256: createHash("sha256").update(prompt).digest("hex")
      });
      expect(result.eventTraceSha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(result.eventTraceManifest).toHaveLength(result.eventCount);
      expect(result.eventTraceManifest).toContainEqual({
        eventType: "item.completed",
        itemType: "agent_message"
      });

      const authenticationSeed = Buffer.from(
        JSON.stringify({ fixture: "authentication-seed" }),
        "utf8"
      );
      process.env.TRACE_ISOLATION_SECRET = "must-not-be-inherited";
      let isolated: Awaited<
        ReturnType<typeof runIsolatedCodexJsonPrompt>
      >;

      try {
        isolated = await runIsolatedCodexJsonPrompt({
          prompt: "Return isolated JSON.",
          model: "test-model",
          reasoningEffort: "medium",
          codexBinary: fakeCodexPath,
          authenticationSeed,
          workingDirectory: directory,
          outputSchemaPath
        });
      } finally {
        delete process.env.TRACE_ISOLATION_SECRET;
      }
      const isolatedResult = JSON.parse(
        isolated.resultJsonText
      ) as {
        readonly isolation: {
          readonly codexHome: string;
          readonly sqliteHome: string;
          readonly home: string;
          readonly xdgConfigHome: string;
          readonly entries: readonly string[];
          readonly homeMode: number;
          readonly authMode: number;
          readonly authBytes: number;
          readonly alternateAuthEnvironmentPresent: boolean;
          readonly nonAllowlistedEnvironmentPresent: boolean;
        };
      };

      expect(isolatedResult.isolation).toMatchObject({
        sqliteHome: isolatedResult.isolation.codexHome,
        home: isolatedResult.isolation.codexHome,
        xdgConfigHome: join(
          isolatedResult.isolation.codexHome,
          "xdg-config"
        ),
        entries: ["auth.json"],
        homeMode: 0o700,
        authMode: 0o600,
        authBytes: authenticationSeed.byteLength,
        alternateAuthEnvironmentPresent: false,
        nonAllowlistedEnvironmentPresent: false
      });
      await expect(
        access(isolatedResult.isolation.codexHome)
      ).rejects.toMatchObject({ code: "ENOENT" });

      await expect(
        runIsolatedCodexJsonPrompt({
          prompt: "MUTATE_AUTH",
          model: "test-model",
          codexBinary: fakeCodexPath,
          authenticationSeed,
          workingDirectory: directory,
          outputSchemaPath
        })
      ).rejects.toBeInstanceOf(CodexIsolationInvariantError);
      expect(result.durationMs).toBeGreaterThanOrEqual(0);

      const toolFailure = await captureIsolatedPromptError(
        runIsolatedCodexJsonPrompt({
          prompt: "USE_TOOL",
          model: "test-model",
          codexBinary: fakeCodexPath,
          workingDirectory: directory,
          outputSchemaPath,
          runLabel: "Tooling test"
        })
      );
      expect(toolFailure.message).toBe(
        "Tooling test used 1 disallowed tool item(s)"
      );
      expect(toolFailure.diagnostics).toMatchObject({
        usage: {
          inputTokens: 11,
          cachedInputTokens: 2,
          outputTokens: 3,
          reasoningOutputTokens: 1
        },
        toolInvocationCount: 1,
        eventTraceValidated: true,
        eventCount: 5,
        promptSha256: createHash("sha256")
          .update("USE_TOOL")
          .digest("hex")
      });
      expect(toolFailure.diagnostics.eventTraceSha256).toMatch(
        /^[a-f0-9]{64}$/u
      );
      expect(toolFailure.diagnostics.eventTraceManifest).toContainEqual({
        eventType: "item.completed",
        itemType: "command_execution"
      });
      expect(toolFailure.diagnostics.durationMs).toBeGreaterThanOrEqual(
        0
      );

      const nonzeroFailure = await captureIsolatedPromptError(
        runIsolatedCodexJsonPrompt({
          prompt: "NONZERO",
          model: "test-model",
          codexBinary: fakeCodexPath,
          workingDirectory: directory,
          outputSchemaPath,
          runLabel: "Nonzero test"
        })
      );
      expect(nonzeroFailure.message).toContain(
        "Nonzero test failed with exit 7"
      );
      expect(nonzeroFailure.diagnostics).toMatchObject({
        usage: {
          inputTokens: 11,
          cachedInputTokens: 2,
          outputTokens: 3,
          reasoningOutputTokens: 1
        },
        toolInvocationCount: 0,
        eventTraceValidated: false,
        eventCount: 4
      });
      expect(nonzeroFailure.diagnostics.eventTraceManifest).toHaveLength(
        nonzeroFailure.diagnostics.eventCount
      );

      const incompleteFailure = await captureIsolatedPromptError(
        runIsolatedCodexJsonPrompt({
          prompt: "INCOMPLETE",
          model: "test-model",
          codexBinary: fakeCodexPath,
          workingDirectory: directory,
          outputSchemaPath,
          runLabel: "Incomplete test"
        })
      );
      expect(incompleteFailure.message).toContain(
        "trace is incomplete"
      );
      expect(incompleteFailure.diagnostics).toMatchObject({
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
      expect(
        incompleteFailure.diagnostics.eventTraceManifest
      ).toHaveLength(incompleteFailure.diagnostics.eventCount);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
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
          type: "item.started",
          item: { id: "tool-1", type: "web_search" }
        }),
        JSON.stringify({
          type: "item.completed",
          item: { id: "tool-1", type: "web_search" }
        }),
        JSON.stringify({
          type: "turn.completed",
          usage: {
            input_tokens: 30,
            cached_input_tokens: 5,
            output_tokens: 10,
            reasoning_output_tokens: 0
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
      eventCount: 6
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
            usage: {
              input_tokens: 1,
              cached_input_tokens: 0,
              output_tokens: 1,
              reasoning_output_tokens: 0
            }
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
            usage: {
              input_tokens: 1,
              cached_input_tokens: 0,
              output_tokens: 1,
              reasoning_output_tokens: 0
            }
          }),
          JSON.stringify({ type: "turn.started" })
        ].join("\n")
      )
    ).toThrow(/after turn completion/u);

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
            usage: {
              input_tokens: 1,
              cached_input_tokens: 0,
              output_tokens: 1
            }
          })
        ].join("\n")
      )
    ).toThrow(/reasoning_output_tokens/u);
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

function flagValue(
  args: readonly string[],
  flag: string
): string | undefined {
  const index = args.indexOf(flag);

  return index < 0 ? undefined : args[index + 1];
}

async function captureIsolatedPromptError(
  promise: Promise<unknown>
): Promise<IsolatedCodexJsonPromptError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IsolatedCodexJsonPromptError) {
      return error;
    }

    throw error;
  }

  throw new Error("Expected the isolated Codex prompt to fail");
}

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
