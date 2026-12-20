#!/usr/bin/env node
import { pathToFileURL } from "node:url";

import { CliUsageError, parseTraceArgs, usage } from "./cli/args.js";
import { runAnalyze } from "./commands/analyze.js";
import { runResearch } from "./commands/research.js";
import { runBenchmark } from "./commands/benchmark.js";
import { runBenchmarkFinQa } from "./commands/benchmark-finqa.js";
import { runBenchmarkFinQaLlm } from "./commands/benchmark-finqa-llm.js";
import { runBenchmarkFinQaLlmRescore } from "./commands/benchmark-finqa-llm-rescore.js";
import {
  runBenchmarkFinQaOfficial
} from "./commands/benchmark-finqa-official.js";
import { runValidateBenchmarkFreeze } from "./commands/validate-benchmark-freeze.js";
import { runValidateBenchmarkManifest } from "./commands/validate-benchmark-manifest.js";
import { defaultTraceRuntimeVersion } from "./runtime/analyzer.js";

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  if (argv[0] === "--version" || argv[0] === "-v") {
    console.log(defaultTraceRuntimeVersion);
    return 0;
  }

  if (argv[0] === "--help" || argv[0] === "-h") {
    console.log(usage);
    return 0;
  }

  try {
    const command = parseTraceArgs(argv);
    const result = await runTraceCommand(command);
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof CliUsageError) {
      console.error(`${error.message}\n\n${usage}`);
      return 1;
    }

    throw error;
  }
}

async function runTraceCommand(command: ReturnType<typeof parseTraceArgs>) {
  switch (command.command) {
    case "analyze":
      return runAnalyze(command);
    case "research":
      return runResearch(command);
    case "validate-benchmark-manifest":
      return runValidateBenchmarkManifest(command);
    case "validate-benchmark-freeze":
      return runValidateBenchmarkFreeze(command);
    case "benchmark":
      return runBenchmark(command);
    case "benchmark-finqa":
      return runBenchmarkFinQa(command);
    case "benchmark-finqa-llm":
      return runBenchmarkFinQaLlm(command);
    case "benchmark-finqa-llm-rescore":
      return runBenchmarkFinQaLlmRescore(command);
    case "benchmark-finqa-official":
      return runBenchmarkFinQaOfficial(command);
  }
}

const invokedPath = process.argv[1];

if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  void main()
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
