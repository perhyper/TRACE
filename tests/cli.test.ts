import { describe, expect, it, vi } from "vitest";

import packageMetadata from "../package.json" with { type: "json" };
import { main } from "../src/cli.js";
import { CliUsageError, parseTraceArgs } from "../src/cli/args.js";

it.each(["--version", "-v"])("reports the package version with %s", async (flag) => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    expect(await main([flag])).toBe(0);
    expect(log).toHaveBeenCalledWith(packageMetadata.version);
  } finally {
    log.mockRestore();
  }
});

describe("parseTraceArgs", () => {
  it("parses the analyze command with required paths", () => {
    const command = parseTraceArgs([
      "analyze",
      "--input",
      "fixtures/evidence-bundle.json",
      "--out",
      "examples/output/revolut"
    ]);

    expect(command).toEqual({
      command: "analyze",
      input: "fixtures/evidence-bundle.json",
      out: "examples/output/revolut"
    });
  });

  it("parses the research command with evidence, plan, and output paths", () => {
    expect(
      parseTraceArgs([
        "research",
        "--input",
        "fixtures/evidence.json",
        "--plan",
        "fixtures/research/revolut-public-research-plan.json",
        "--out",
        "/tmp/trace-research-output"
      ])
    ).toEqual({
      command: "research",
      input: "fixtures/evidence.json",
      plan: "fixtures/research/revolut-public-research-plan.json",
      out: "/tmp/trace-research-output"
    });
  });

  it("parses the benchmark manifest validation command", () => {
    const command = parseTraceArgs([
      "validate-benchmark-manifest",
      "--manifest",
      "eval/benchmark-manifest.json"
    ]);

    expect(command).toEqual({
      command: "validate-benchmark-manifest",
      manifest: "eval/benchmark-manifest.json"
    });
  });

  it("parses the benchmark freeze validation command", () => {
    const command = parseTraceArgs([
      "validate-benchmark-freeze",
      "--freeze",
      "eval/benchmark/freeze.json",
      "--mode",
      "exploratory",
      "--manifest",
      "eval/benchmark-manifest.json"
    ]);

    expect(command).toEqual({
      command: "validate-benchmark-freeze",
      freeze: "eval/benchmark/freeze.json",
      mode: "exploratory",
      manifest: "eval/benchmark-manifest.json"
    });
  });

  it("parses the benchmark command with runner selection and case filters", () => {
    const command = parseTraceArgs([
      "benchmark",
      "--partition",
      "locked-test",
      "--runner",
      "all",
      "--out",
      "tmp/benchmark-runs",
      "--freeze",
      "eval/benchmark/freeze.json",
      "--exploratory",
      "--run-id",
      "local-run-001",
      "--case-id",
      "dev-fintech-chime-2025",
      "--case-id",
      "dev-fintech-monzo-2025"
    ]);

    expect(command).toEqual({
      command: "benchmark",
      partition: "locked-test",
      runner: "all",
      out: "tmp/benchmark-runs",
      freeze: "eval/benchmark/freeze.json",
      exploratory: true,
      runId: "local-run-001",
      caseIds: ["dev-fintech-chime-2025", "dev-fintech-monzo-2025"]
    });
  });

  it("rejects locked-test-only benchmark flags on the development partition", () => {
    expect(() =>
      parseTraceArgs([
        "benchmark",
        "--partition",
        "development",
        "--runner",
        "trace-full",
        "--out",
        "tmp/benchmark-runs",
        "--freeze",
        "eval/benchmark/freeze.json"
      ])
    ).toThrow("--freeze is valid only");
    expect(() =>
      parseTraceArgs([
        "benchmark",
        "--partition",
        "development",
        "--runner",
        "trace-full",
        "--out",
        "tmp/benchmark-runs",
        "--exploratory"
      ])
    ).toThrow("--exploratory is valid only");
  });

  it("parses the public FinQA mechanism benchmark command", () => {
    const command = parseTraceArgs([
      "benchmark-finqa",
      "--dataset",
      "tmp/public-data/finqa",
      "--manifest",
      "eval/public-datasets/finqa/manifest.json",
      "--out",
      "eval/public-datasets/finqa/property-pilot-v1.json"
    ]);

    expect(command).toEqual({
      command: "benchmark-finqa",
      dataset: "tmp/public-data/finqa",
      manifest: "eval/public-datasets/finqa/manifest.json",
      out: "eval/public-datasets/finqa/property-pilot-v1.json"
    });
  });

  it("parses the gold-hidden FinQA LLM pilot command", () => {
    const command = parseTraceArgs([
      "benchmark-finqa-llm",
      "--dataset",
      "tmp/public-data/finqa",
      "--manifest",
      "eval/public-datasets/finqa/manifest.json",
      "--out",
      "eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json",
      "--sample-size",
      "24",
      "--batch-size",
      "6"
    ]);

    expect(command).toEqual({
      command: "benchmark-finqa-llm",
      dataset: "tmp/public-data/finqa",
      manifest: "eval/public-datasets/finqa/manifest.json",
      out: "eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json",
      model: "gpt-5.5",
      sampleSize: 24,
      batchSize: 6,
      codexBinary: "codex"
    });
  });

  it("parses the stored-candidate FinQA rescore command", () => {
    const command = parseTraceArgs([
      "benchmark-finqa-llm-rescore",
      "--dataset",
      "tmp/public-data/finqa",
      "--manifest",
      "eval/public-datasets/finqa/manifest.json",
      "--input",
      "eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json",
      "--out",
      "tmp/finqa-rescore.json"
    ]);

    expect(command).toEqual({
      command: "benchmark-finqa-llm-rescore",
      dataset: "tmp/public-data/finqa",
      manifest: "eval/public-datasets/finqa/manifest.json",
      input:
        "eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json",
      out: "tmp/finqa-rescore.json"
    });
  });

  it("parses the preregistered official-internal FinQA command", () => {
    expect(
      parseTraceArgs([
        "benchmark-finqa-official",
        "--dataset",
        "/tmp/finqa",
        "--manifest",
        "eval/public-datasets/finqa/manifest.json",
        "--config",
        "eval/benchmark/official-v2/finqa-config-v2.json",
        "--out",
        "eval/benchmark/official-v2/finqa-result.json",
        "--codex-auth-file",
        "/tmp/codex-auth.json"
      ])
    ).toEqual({
      command: "benchmark-finqa-official",
      dataset: "/tmp/finqa",
      manifest: "eval/public-datasets/finqa/manifest.json",
      config: "eval/benchmark/official-v2/finqa-config-v2.json",
      out: "eval/benchmark/official-v2/finqa-result.json",
      codexBinary: "codex",
      codexAuthFile: "/tmp/codex-auth.json"
    });
  });

  it("requires an explicit auth file for the official FinQA command", () => {
    expect(() =>
      parseTraceArgs([
        "benchmark-finqa-official",
        "--dataset",
        "/tmp/finqa",
        "--manifest",
        "manifest.json",
        "--config",
        "config.json",
        "--out",
        "result.json"
      ])
    ).toThrow(CliUsageError);
  });

  it("rejects non-integer FinQA LLM pilot sizes", () => {
    expect(() =>
      parseTraceArgs([
        "benchmark-finqa-llm",
        "--dataset",
        "dataset",
        "--manifest",
        "manifest.json",
        "--out",
        "result.json",
        "--sample-size",
        "4x"
      ])
    ).toThrow(CliUsageError);
  });

  it("rejects unsupported commands", () => {
    expect(() => parseTraceArgs(["review"])).toThrow(CliUsageError);
  });

  it("rejects missing flag values", () => {
    expect(() => parseTraceArgs(["analyze", "--input", "--out", "out"])).toThrow(
      CliUsageError
    );
  });
});
