import { z } from "zod";

import {
  benchmarkRunnerNameSchema
} from "../benchmark/contracts.js";

export const usage = [
  "Usage:",
  "  trace --version",
  "  trace analyze --input <evidence-bundle.json> --out <output-dir>",
  "  trace research --input <evidence-bundle.json> --plan <research-plan.json> --out <output-dir>",
  "  trace validate-benchmark-manifest --manifest <benchmark-manifest.json>",
  "  trace validate-benchmark-freeze --freeze <freeze.json> [--mode <authoritative|exploratory>] [--manifest <benchmark-manifest.json>]",
  "  trace benchmark --partition <development|locked-test> --runner <baseline-a|baseline-b|trace-full|all> --out <artifact-root> [--manifest <benchmark-manifest.json>] [--case-id <case-id> (repeatable)] [--run-id <run-id>] [--freeze <freeze.json> (locked-test only)] [--exploratory (locked-test only)]",
  "  trace benchmark-finqa --dataset <finqa-repository> --manifest <finqa-manifest.json> --out <result.json>",
  "  trace benchmark-finqa-llm --dataset <finqa-repository> --manifest <finqa-manifest.json> --out <result.json> [--model <model>] [--sample-size <count>] [--batch-size <count>] [--codex-binary <path>]",
  "  trace benchmark-finqa-llm-rescore --dataset <finqa-repository> --manifest <finqa-manifest.json> --input <pilot.json> --out <result.json>",
  "  trace benchmark-finqa-official --dataset <finqa-repository> --manifest <finqa-manifest.json> --config <preregistration.json> --out <result.json> --codex-auth-file <auth.json> [--codex-binary <path>]"
].join("\n");

const analyzeCommandSchema = z
  .object({
    command: z.literal("analyze"),
    input: z.string().min(1),
    out: z.string().min(1)
  })
  .strict();

export type AnalyzeCommand = z.infer<typeof analyzeCommandSchema>;

const researchCommandSchema = z
  .object({
    command: z.literal("research"),
    input: z.string().min(1),
    plan: z.string().min(1),
    out: z.string().min(1)
  })
  .strict();

export type ResearchCommand = z.infer<typeof researchCommandSchema>;

const validateBenchmarkManifestCommandSchema = z
  .object({
    command: z.literal("validate-benchmark-manifest"),
    manifest: z.string().min(1)
  })
  .strict();

export type ValidateBenchmarkManifestCommand = z.infer<
  typeof validateBenchmarkManifestCommandSchema
>;

const validateBenchmarkFreezeCommandSchema = z
  .object({
    command: z.literal("validate-benchmark-freeze"),
    freeze: z.string().min(1),
    mode: z.enum(["authoritative", "exploratory"]).optional(),
    manifest: z.string().min(1).optional()
  })
  .strict();

export type ValidateBenchmarkFreezeCommand = z.infer<
  typeof validateBenchmarkFreezeCommandSchema
>;

const benchmarkPartitionArgSchema = z.enum(["development", "locked-test"]);
const benchmarkRunnerSelectionSchema = z.union([
  benchmarkRunnerNameSchema,
  z.literal("all")
]);
const benchmarkRunIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
const benchmarkCommandSchema = z
  .object({
    command: z.literal("benchmark"),
    partition: benchmarkPartitionArgSchema,
    runner: benchmarkRunnerSelectionSchema,
    out: z.string().min(1),
    manifest: z.string().min(1).optional(),
    freeze: z.string().min(1).optional(),
    exploratory: z.boolean().optional(),
    runId: benchmarkRunIdSchema.optional(),
    caseIds: z.array(z.string().min(1)).min(1).optional()
  })
  .strict()
  .superRefine((command, context) => {
    if (
      command.partition === "development" &&
      command.freeze !== undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["freeze"],
        message: "--freeze is valid only with --partition locked-test"
      });
    }

    if (
      command.partition === "development" &&
      command.exploratory === true
    ) {
      context.addIssue({
        code: "custom",
        path: ["exploratory"],
        message:
          "--exploratory is valid only with --partition locked-test"
      });
    }
  });

export type BenchmarkCommand = z.infer<typeof benchmarkCommandSchema>;

const benchmarkFinQaCommandSchema = z
  .object({
    command: z.literal("benchmark-finqa"),
    dataset: z.string().min(1),
    manifest: z.string().min(1),
    out: z.string().min(1)
  })
  .strict();

export type BenchmarkFinQaCommand = z.infer<typeof benchmarkFinQaCommandSchema>;

const benchmarkFinQaLlmCommandSchema = z
  .object({
    command: z.literal("benchmark-finqa-llm"),
    dataset: z.string().min(1),
    manifest: z.string().min(1),
    out: z.string().min(1),
    model: z.string().min(1),
    sampleSize: z.number().int().positive(),
    batchSize: z.number().int().positive(),
    codexBinary: z.string().min(1)
  })
  .strict();

export type BenchmarkFinQaLlmCommand = z.infer<
  typeof benchmarkFinQaLlmCommandSchema
>;

const benchmarkFinQaLlmRescoreCommandSchema = z
  .object({
    command: z.literal("benchmark-finqa-llm-rescore"),
    dataset: z.string().min(1),
    manifest: z.string().min(1),
    input: z.string().min(1),
    out: z.string().min(1)
  })
  .strict();

export type BenchmarkFinQaLlmRescoreCommand = z.infer<
  typeof benchmarkFinQaLlmRescoreCommandSchema
>;

const benchmarkFinQaOfficialCommandSchema = z
  .object({
    command: z.literal("benchmark-finqa-official"),
    dataset: z.string().min(1),
    manifest: z.string().min(1),
    config: z.string().min(1),
    out: z.string().min(1),
    codexBinary: z.string().min(1),
    codexAuthFile: z.string().min(1)
  })
  .strict();

export type BenchmarkFinQaOfficialCommand = z.infer<
  typeof benchmarkFinQaOfficialCommandSchema
>;

export type TraceCommand =
  | AnalyzeCommand
  | ResearchCommand
  | ValidateBenchmarkManifestCommand
  | ValidateBenchmarkFreezeCommand
  | BenchmarkCommand
  | BenchmarkFinQaCommand
  | BenchmarkFinQaLlmCommand
  | BenchmarkFinQaLlmRescoreCommand
  | BenchmarkFinQaOfficialCommand;

export class CliUsageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export function parseTraceArgs(argv: readonly string[]): TraceCommand {
  const command = argv[0];

  if (command === "analyze") {
    return parseAnalyzeArgs(argv);
  }

  if (command === "research") {
    return parseResearchArgs(argv);
  }

  if (command === "validate-benchmark-manifest") {
    return parseValidateBenchmarkManifestArgs(argv);
  }

  if (command === "validate-benchmark-freeze") {
    return parseValidateBenchmarkFreezeArgs(argv);
  }

  if (command === "benchmark") {
    return parseBenchmarkArgs(argv);
  }

  if (command === "benchmark-finqa") {
    return parseBenchmarkFinQaArgs(argv);
  }

  if (command === "benchmark-finqa-llm") {
    return parseBenchmarkFinQaLlmArgs(argv);
  }

  if (command === "benchmark-finqa-llm-rescore") {
    return parseBenchmarkFinQaLlmRescoreArgs(argv);
  }

  if (command === "benchmark-finqa-official") {
    return parseBenchmarkFinQaOfficialArgs(argv);
  }

  throw new CliUsageError(
    "Expected command: analyze, research, validate-benchmark-manifest, validate-benchmark-freeze, benchmark, benchmark-finqa, benchmark-finqa-llm, benchmark-finqa-llm-rescore, or benchmark-finqa-official"
  );
}

function parseAnalyzeArgs(argv: readonly string[]): AnalyzeCommand {
  const command = argv[0];
  const values: Partial<Record<"input" | "out", string>> = {};
  const rest = argv.slice(1);

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (token !== "--input" && token !== "--out") {
      throw new CliUsageError(`Unknown argument: ${token ?? "<empty>"}`);
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Missing value for ${token}`);
    }

    const key = token === "--input" ? "input" : "out";
    values[key] = value;
    index += 1;
  }

  const parsed = analyzeCommandSchema.safeParse({
    command,
    ...values
  });

  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new CliUsageError(`Invalid analyze arguments: ${details}`);
  }

  return parsed.data;
}

function parseResearchArgs(argv: readonly string[]): ResearchCommand {
  const command = argv[0];
  const values: Partial<Record<"input" | "plan" | "out", string>> = {};
  const rest = argv.slice(1);
  const allowedFlags = new Set(["--input", "--plan", "--out"]);

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (token === undefined || !allowedFlags.has(token)) {
      throw new CliUsageError(`Unknown argument: ${token ?? "<empty>"}`);
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Missing value for ${token}`);
    }

    if (token === "--input") {
      values.input = value;
    } else if (token === "--plan") {
      values.plan = value;
    } else {
      values.out = value;
    }

    index += 1;
  }

  const parsed = researchCommandSchema.safeParse({
    command,
    ...values
  });

  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new CliUsageError(`Invalid research arguments: ${details}`);
  }

  return parsed.data;
}

function parseBenchmarkArgs(argv: readonly string[]): BenchmarkCommand {
  const command = argv[0];
  const values: Partial<{
    partition: string;
    runner: string;
    out: string;
    manifest: string;
    freeze: string;
    exploratory: boolean;
    runId: string;
    caseIds: string[];
  }> = {
    caseIds: [],
    exploratory: false
  };
  const rest = argv.slice(1);
  const valueFlags = new Set([
    "--partition",
    "--runner",
    "--out",
    "--manifest",
    "--freeze",
    "--run-id",
    "--case-id"
  ]);
  const booleanFlags = new Set(["--exploratory"]);

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (token === undefined || (!valueFlags.has(token) && !booleanFlags.has(token))) {
      throw new CliUsageError(`Unknown argument: ${token ?? "<empty>"}`);
    }

    if (booleanFlags.has(token)) {
      values.exploratory = true;
      continue;
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Missing value for ${token}`);
    }

    switch (token) {
      case "--partition":
        values.partition = value;
        break;
      case "--runner":
        values.runner = value;
        break;
      case "--out":
        values.out = value;
        break;
      case "--manifest":
        values.manifest = value;
        break;
      case "--freeze":
        values.freeze = value;
        break;
      case "--run-id":
        values.runId = value;
        break;
      case "--case-id":
        values.caseIds?.push(value);
        break;
    }

    index += 1;
  }

  const parsed = benchmarkCommandSchema.safeParse({
    command,
    partition: values.partition,
    runner: values.runner,
    out: values.out,
    ...(values.manifest !== undefined ? { manifest: values.manifest } : {}),
    ...(values.freeze !== undefined ? { freeze: values.freeze } : {}),
    ...(values.exploratory === true ? { exploratory: true } : {}),
    ...(values.runId !== undefined ? { runId: values.runId } : {}),
    ...(values.caseIds !== undefined && values.caseIds.length > 0 ? { caseIds: values.caseIds } : {})
  });

  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new CliUsageError(`Invalid benchmark arguments: ${details}`);
  }

  return parsed.data;
}

function parseBenchmarkFinQaArgs(argv: readonly string[]): BenchmarkFinQaCommand {
  const command = argv[0];
  const values: Partial<Record<"dataset" | "manifest" | "out", string>> = {};
  const rest = argv.slice(1);
  const valueFlags = new Set(["--dataset", "--manifest", "--out"]);

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (token === undefined || !valueFlags.has(token)) {
      throw new CliUsageError(`Unknown argument: ${token ?? "<empty>"}`);
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Missing value for ${token}`);
    }

    switch (token) {
      case "--dataset":
        values.dataset = value;
        break;
      case "--manifest":
        values.manifest = value;
        break;
      case "--out":
        values.out = value;
        break;
    }

    index += 1;
  }

  const parsed = benchmarkFinQaCommandSchema.safeParse({
    command,
    dataset: values.dataset,
    manifest: values.manifest,
    out: values.out
  });

  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new CliUsageError(`Invalid benchmark-finqa arguments: ${details}`);
  }

  return parsed.data;
}

function parseBenchmarkFinQaLlmArgs(
  argv: readonly string[]
): BenchmarkFinQaLlmCommand {
  const command = argv[0];
  const values: Partial<
    Record<
      | "dataset"
      | "manifest"
      | "out"
      | "model"
      | "sampleSize"
      | "batchSize"
      | "codexBinary",
      string
    >
  > = {};
  const rest = argv.slice(1);
  const valueFlags = new Set([
    "--dataset",
    "--manifest",
    "--out",
    "--model",
    "--sample-size",
    "--batch-size",
    "--codex-binary"
  ]);

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (token === undefined || !valueFlags.has(token)) {
      throw new CliUsageError(`Unknown argument: ${token ?? "<empty>"}`);
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Missing value for ${token}`);
    }

    switch (token) {
      case "--dataset":
        values.dataset = value;
        break;
      case "--manifest":
        values.manifest = value;
        break;
      case "--out":
        values.out = value;
        break;
      case "--model":
        values.model = value;
        break;
      case "--sample-size":
        values.sampleSize = value;
        break;
      case "--batch-size":
        values.batchSize = value;
        break;
      case "--codex-binary":
        values.codexBinary = value;
        break;
    }

    index += 1;
  }

  const parsed = benchmarkFinQaLlmCommandSchema.safeParse({
    command,
    dataset: values.dataset,
    manifest: values.manifest,
    out: values.out,
    model: values.model ?? "gpt-5.5",
    sampleSize: parsePositiveIntegerFlag(
      values.sampleSize ?? "40",
      "--sample-size"
    ),
    batchSize: parsePositiveIntegerFlag(
      values.batchSize ?? "1",
      "--batch-size"
    ),
    codexBinary: values.codexBinary ?? "codex"
  });

  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new CliUsageError(
      `Invalid benchmark-finqa-llm arguments: ${details}`
    );
  }

  return parsed.data;
}

function parseBenchmarkFinQaLlmRescoreArgs(
  argv: readonly string[]
): BenchmarkFinQaLlmRescoreCommand {
  const command = argv[0];
  const values: Partial<
    Record<"dataset" | "manifest" | "input" | "out", string>
  > = {};
  const rest = argv.slice(1);
  const valueFlags = new Set([
    "--dataset",
    "--manifest",
    "--input",
    "--out"
  ]);

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (token === undefined || !valueFlags.has(token)) {
      throw new CliUsageError(`Unknown argument: ${token ?? "<empty>"}`);
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Missing value for ${token}`);
    }

    switch (token) {
      case "--dataset":
        values.dataset = value;
        break;
      case "--manifest":
        values.manifest = value;
        break;
      case "--input":
        values.input = value;
        break;
      case "--out":
        values.out = value;
        break;
    }

    index += 1;
  }

  const parsed = benchmarkFinQaLlmRescoreCommandSchema.safeParse({
    command,
    dataset: values.dataset,
    manifest: values.manifest,
    input: values.input,
    out: values.out
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => issue.message)
      .join("; ");
    throw new CliUsageError(
      `Invalid benchmark-finqa-llm-rescore arguments: ${details}`
    );
  }

  return parsed.data;
}

function parseBenchmarkFinQaOfficialArgs(
  argv: readonly string[]
): BenchmarkFinQaOfficialCommand {
  const command = argv[0];
  const values: Partial<
    Record<
      | "dataset"
      | "manifest"
      | "config"
      | "out"
      | "codexBinary"
      | "codexAuthFile",
      string
    >
  > = {};
  const rest = argv.slice(1);
  const valueFlags = new Set([
    "--dataset",
    "--manifest",
    "--config",
    "--out",
    "--codex-binary",
    "--codex-auth-file"
  ]);

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (token === undefined || !valueFlags.has(token)) {
      throw new CliUsageError(`Unknown argument: ${token ?? "<empty>"}`);
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Missing value for ${token}`);
    }

    switch (token) {
      case "--dataset":
        values.dataset = value;
        break;
      case "--manifest":
        values.manifest = value;
        break;
      case "--config":
        values.config = value;
        break;
      case "--out":
        values.out = value;
        break;
      case "--codex-binary":
        values.codexBinary = value;
        break;
      case "--codex-auth-file":
        values.codexAuthFile = value;
        break;
    }

    index += 1;
  }

  const parsed = benchmarkFinQaOfficialCommandSchema.safeParse({
    command,
    dataset: values.dataset,
    manifest: values.manifest,
    config: values.config,
    out: values.out,
    codexBinary: values.codexBinary ?? "codex",
    codexAuthFile: values.codexAuthFile
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => issue.message)
      .join("; ");
    throw new CliUsageError(
      `Invalid benchmark-finqa-official arguments: ${details}`
    );
  }

  return parsed.data;
}

function parsePositiveIntegerFlag(value: string, flag: string): number {
  if (!/^[1-9]\d*$/u.test(value)) {
    throw new CliUsageError(`${flag} must be a positive integer`);
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed)) {
    throw new CliUsageError(`${flag} exceeds the safe integer range`);
  }

  return parsed;
}

function parseValidateBenchmarkFreezeArgs(
  argv: readonly string[]
): ValidateBenchmarkFreezeCommand {
  const command = argv[0];
  const values: Partial<Record<"freeze" | "mode" | "manifest", string>> = {};
  const rest = argv.slice(1);
  const valueFlags = new Set(["--freeze", "--mode", "--manifest"]);

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (token === undefined || !valueFlags.has(token)) {
      throw new CliUsageError(`Unknown argument: ${token ?? "<empty>"}`);
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Missing value for ${token}`);
    }

    switch (token) {
      case "--freeze":
        values.freeze = value;
        break;
      case "--mode":
        values.mode = value;
        break;
      case "--manifest":
        values.manifest = value;
        break;
    }

    index += 1;
  }

  const parsed = validateBenchmarkFreezeCommandSchema.safeParse({
    command,
    freeze: values.freeze,
    ...(values.mode !== undefined ? { mode: values.mode } : {}),
    ...(values.manifest !== undefined ? { manifest: values.manifest } : {})
  });

  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new CliUsageError(`Invalid validate-benchmark-freeze arguments: ${details}`);
  }

  return parsed.data;
}

function parseValidateBenchmarkManifestArgs(
  argv: readonly string[]
): ValidateBenchmarkManifestCommand {
  const command = argv[0];
  const values: Partial<Record<"manifest", string>> = {};
  const rest = argv.slice(1);

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (token !== "--manifest") {
      throw new CliUsageError(`Unknown argument: ${token ?? "<empty>"}`);
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Missing value for ${token}`);
    }

    values.manifest = value;
    index += 1;
  }

  const parsed = validateBenchmarkManifestCommandSchema.safeParse({
    command,
    ...values
  });

  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new CliUsageError(`Invalid validate-benchmark-manifest arguments: ${details}`);
  }

  return parsed.data;
}
