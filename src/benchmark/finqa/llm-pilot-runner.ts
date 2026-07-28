import {
  createHash,
  randomUUID,
  timingSafeEqual
} from "node:crypto";
import { spawn } from "node:child_process";
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import type {
  FinQaLoadedCase
} from "./contracts.js";
import {
  finQaLlmBatchOutputJsonSchema,
  parseFinQaGeneratedBatch,
  renderFinQaLlmBatchPrompt
} from "./llm-pilot.js";
import type {
  FinQaLlmBatch
} from "./llm-pilot.js";

export interface FinQaCodexBatchOptions {
  readonly cases: readonly FinQaLoadedCase[];
  readonly batchIndex: number;
  readonly model: string;
  readonly codexBinary: string;
  readonly workingDirectory: string;
  readonly outputSchemaPath: string;
}

export interface IsolatedCodexJsonPromptOptions {
  readonly prompt: string;
  readonly model: string;
  readonly reasoningEffort?: "low" | "medium" | "high" | "xhigh";
  readonly codexBinary: string;
  readonly workingDirectory: string;
  readonly outputSchemaPath: string;
  readonly authenticationSeed?: Uint8Array;
  readonly runLabel?: string;
}

export interface IsolatedCodexJsonPromptUsage {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
}

export interface IsolatedCodexEventManifestEntry {
  readonly eventType: string;
  readonly itemType: string | null;
}

export interface IsolatedCodexJsonPromptDiagnostics {
  readonly usage: IsolatedCodexJsonPromptUsage;
  readonly toolInvocationCount: number;
  readonly eventTraceValidated: boolean;
  readonly eventTraceManifest: readonly IsolatedCodexEventManifestEntry[];
  readonly eventTraceSha256: string;
  readonly eventCount: number;
  readonly promptSha256: string;
  readonly durationMs: number;
}

export interface IsolatedCodexJsonPromptResult
  extends IsolatedCodexJsonPromptDiagnostics {
  readonly resultJsonText: string;
  readonly toolInvocationCount: 0;
  readonly eventTraceValidated: true;
}

export class IsolatedCodexJsonPromptError extends Error {
  readonly diagnostics: IsolatedCodexJsonPromptDiagnostics;

  constructor(
    message: string,
    diagnostics: IsolatedCodexJsonPromptDiagnostics,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "IsolatedCodexJsonPromptError";
    this.diagnostics = diagnostics;
  }
}

export class CodexIsolationInvariantError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "CodexIsolationInvariantError";
  }
}

interface CapturedProcess {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

class CapturedProcessError extends Error {
  readonly stdout: string;
  readonly stderr: string;

  constructor(
    message: string,
    stdout: string,
    stderr: string,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "CapturedProcessError";
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

interface SpawnCaptureLimits {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly environment?: NodeJS.ProcessEnv;
}

interface CodexUsage {
  readonly input_tokens?: unknown;
  readonly cached_input_tokens?: unknown;
  readonly output_tokens?: unknown;
  readonly reasoning_output_tokens?: unknown;
}

export async function getCodexCliVersion(
  codexBinary: string
): Promise<string> {
  const result = await spawnCaptured(
    codexBinary,
    ["--version"],
    undefined,
    {
      timeoutMs: 10_000,
      maxOutputBytes: 1_048_576
    }
  );

  if (result.exitCode !== 0) {
    throw new Error(
      `Unable to read Codex CLI version (exit ${String(result.exitCode)}): ${result.stderr.trim()}`
    );
  }

  const version = result.stdout.trim();

  if (version.length === 0) {
    throw new Error("Codex CLI returned an empty version string");
  }

  return version;
}

export async function withFinQaPilotWorkspace<T>(
  run: (workspace: {
    readonly directory: string;
    readonly outputSchemaPath: string;
  }) => Promise<T>
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "trace-finqa-llm-"));
  const outputSchemaPath = join(directory, "output-schema.json");

  try {
    await writeFile(
      outputSchemaPath,
      `${JSON.stringify(finQaLlmBatchOutputJsonSchema, null, 2)}\n`,
      "utf8"
    );

    return await run({
      directory,
      outputSchemaPath
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function generateFinQaCodexBatch(
  options: FinQaCodexBatchOptions
): Promise<FinQaLlmBatch> {
  const prompt = renderFinQaLlmBatchPrompt(options.cases);
  const isolatedRun = await runIsolatedCodexJsonPrompt({
    prompt,
    model: options.model,
    codexBinary: options.codexBinary,
    workingDirectory: options.workingDirectory,
    outputSchemaPath: options.outputSchemaPath,
    runLabel: `Codex FinQA batch ${String(options.batchIndex)}`
  });
  const caseIds = options.cases.map(({ item }) => item.id);
  const candidates = parseFinQaGeneratedBatch(
    isolatedRun.resultJsonText,
    caseIds
  );

  return {
    batchIndex: options.batchIndex,
    caseIds,
    promptSha256: isolatedRun.promptSha256,
    candidates,
    usage: isolatedRun.usage,
    toolInvocationCount: 0,
    eventTraceValidated: true,
    eventTraceSha256: isolatedRun.eventTraceSha256,
    eventCount: isolatedRun.eventCount
  };
}

export async function runIsolatedCodexJsonPrompt(
  options: IsolatedCodexJsonPromptOptions
): Promise<IsolatedCodexJsonPromptResult> {
  const runLabel = options.runLabel ?? "Isolated Codex JSON prompt";
  const promptSha256 = createHash("sha256")
    .update(options.prompt)
    .digest("hex");
  const resultPath = join(
    options.workingDirectory,
    `codex-result-${randomUUID()}.json`
  );
  const args = [
    "--ask-for-approval",
    "never",
    ...(options.reasoningEffort === undefined
      ? []
      : [
          "--config",
          `model_reasoning_effort="${options.reasoningEffort}"`
        ]),
    "exec",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--strict-config",
    "--disable",
    "plugins",
    "--disable",
    "remote_plugin",
    "--disable",
    "apps",
    "--disable",
    "shell_tool",
    "--disable",
    "shell_snapshot",
    "--disable",
    "multi_agent",
    "--disable",
    "hooks",
    "--disable",
    "goals",
    "--disable",
    "memories",
    "--config",
    'web_search="disabled"',
    "--skip-git-repo-check",
    "-s",
    "read-only",
    "-C",
    options.workingDirectory,
    "-m",
    options.model,
    "--output-schema",
    options.outputSchemaPath,
    "-o",
    resultPath,
    "--json",
    "-"
  ];
  const startedAt = performance.now();
  const isolatedCodexHome =
    options.authenticationSeed === undefined
      ? undefined
      : await createAuthenticationOnlyCodexHome(
          options.authenticationSeed
        );
  let completedResult: IsolatedCodexJsonPromptResult | undefined;
  let executionError: unknown;

  try {
    let processResult: CapturedProcess;

    try {
      processResult = await spawnCaptured(
        options.codexBinary,
        args,
        options.prompt,
        {
          timeoutMs: 180_000,
          maxOutputBytes: 8_388_608,
          ...(isolatedCodexHome === undefined
            ? {}
            : {
                environment:
                  isolatedCodexEnvironment(isolatedCodexHome)
              })
        }
      );
    } catch (error) {
      const rawTrace =
        error instanceof CapturedProcessError ? error.stdout : "";

      throw new IsolatedCodexJsonPromptError(
        error instanceof Error ? error.message : String(error),
        bestEffortDiagnostics(rawTrace, promptSha256, startedAt),
        error
      );
    }

    if (processResult.exitCode !== 0) {
      throw new IsolatedCodexJsonPromptError(
        [
          `${runLabel} failed with exit ${String(processResult.exitCode)}.`,
          processResult.stderr.trim()
        ]
          .filter((message) => message.length > 0)
          .join("\n"),
        bestEffortDiagnostics(
          processResult.stdout,
          promptSha256,
          startedAt
        )
      );
    }

    let eventSummary: ReturnType<typeof inspectCodexJsonl>;

    try {
      eventSummary = inspectCodexJsonl(processResult.stdout);
    } catch (error) {
      throw new IsolatedCodexJsonPromptError(
        error instanceof Error ? error.message : String(error),
        bestEffortDiagnostics(
          processResult.stdout,
          promptSha256,
          startedAt
        ),
        error
      );
    }

    const validatedDiagnostics: IsolatedCodexJsonPromptDiagnostics = {
      ...eventSummary,
      eventTraceValidated: true,
      promptSha256,
      durationMs: elapsedDuration(startedAt)
    };

    if (eventSummary.toolInvocationCount > 0) {
      throw new IsolatedCodexJsonPromptError(
        `${runLabel} used ${String(eventSummary.toolInvocationCount)} disallowed tool item(s)`,
        validatedDiagnostics
      );
    }

    let resultJsonText: string;

    try {
      resultJsonText = await readFile(resultPath, "utf8");
    } catch (error) {
      throw new IsolatedCodexJsonPromptError(
        `${runLabel} did not produce a readable JSON result`,
        {
          ...validatedDiagnostics,
          durationMs: elapsedDuration(startedAt)
        },
        error
      );
    }

    try {
      JSON.parse(resultJsonText);
    } catch (error) {
      throw new IsolatedCodexJsonPromptError(
        `${runLabel} returned invalid JSON`,
        {
          ...validatedDiagnostics,
          durationMs: elapsedDuration(startedAt)
        },
        error
      );
    }

    completedResult = {
      resultJsonText,
      ...validatedDiagnostics,
      toolInvocationCount: 0,
      eventTraceValidated: true,
      durationMs: elapsedDuration(startedAt)
    };

    if (isolatedCodexHome !== undefined) {
      await assertAuthenticationSeedUnchanged(
        isolatedCodexHome,
        options.authenticationSeed
      );
    }
  } catch (error) {
    executionError = error;

    if (isolatedCodexHome !== undefined) {
      try {
        await assertAuthenticationSeedUnchanged(
          isolatedCodexHome,
          options.authenticationSeed
        );
      } catch (invariantError) {
        executionError =
          invariantError instanceof CodexIsolationInvariantError
          ? invariantError
          : new CodexIsolationInvariantError(
              "Codex authentication isolation invariant could not be verified",
              invariantError
            );
      }
    }
  }

  const cleanupResults = await Promise.allSettled([
    rm(resultPath, { force: true }),
    ...(isolatedCodexHome === undefined
      ? []
      : [
          rm(isolatedCodexHome, {
            recursive: true,
            force: true
          })
        ])
  ]);
  const cleanupErrors = cleanupResults
    .filter(
      (
        result
      ): result is PromiseRejectedResult =>
        result.status === "rejected"
    )
    .map(({ reason }) => reason as unknown);

  if (cleanupErrors.length > 0) {
    throw new CodexIsolationInvariantError(
      "Codex isolated runtime cleanup failed",
      new AggregateError(cleanupErrors)
    );
  }

  if (executionError !== undefined) {
    throw executionError instanceof Error
      ? executionError
      : new Error(
          "Codex isolated runtime failed with a non-Error rejection"
        );
  }

  if (completedResult === undefined) {
    throw new CodexIsolationInvariantError(
      "Codex isolated runtime completed without a result or error"
    );
  }

  return completedResult;
}

async function removeAuthenticationHomeAfterSetupFailure(
  directory: string,
  setupError: unknown
): Promise<never> {
  try {
    await rm(directory, { recursive: true, force: true });
  } catch (cleanupError) {
    throw new CodexIsolationInvariantError(
      "Codex authentication-only home setup and cleanup failed",
      new AggregateError([setupError, cleanupError])
    );
  }

  throw new CodexIsolationInvariantError(
    "Codex authentication-only home setup failed",
    setupError
  );
}

async function createAuthenticationOnlyCodexHome(
  authenticationSeed: Uint8Array
): Promise<string> {
  let directory: string;

  try {
    directory = await mkdtemp(
      join(tmpdir(), "trace-codex-auth-only-")
    );
  } catch (error) {
    throw new CodexIsolationInvariantError(
      "Codex authentication-only home could not be created",
      error
    );
  }

  try {
    await chmod(directory, 0o700);
    const destination = join(directory, "auth.json");

    await writeFile(destination, authenticationSeed, {
      flag: "wx",
      mode: 0o600
    });
    await chmod(destination, 0o600);
    return directory;
  } catch (error) {
    return removeAuthenticationHomeAfterSetupFailure(
      directory,
      error
    );
  }
}

function isolatedCodexEnvironment(
  isolatedCodexHome: string
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};

  for (const name of [
    "PATH",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    "TERM",
    "COLORTERM",
    "USER",
    "LOGNAME",
    "SHELL",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "CURL_CA_BUNDLE",
    "REQUESTS_CA_BUNDLE"
  ]) {
    const value = process.env[name];

    if (value !== undefined) {
      environment[name] = value;
    }
  }

  environment.HOME = isolatedCodexHome;
  environment.CODEX_HOME = isolatedCodexHome;
  environment.CODEX_SQLITE_HOME = isolatedCodexHome;
  environment.XDG_CONFIG_HOME = join(isolatedCodexHome, "xdg-config");
  environment.XDG_CACHE_HOME = join(isolatedCodexHome, "xdg-cache");
  environment.XDG_DATA_HOME = join(isolatedCodexHome, "xdg-data");
  environment.XDG_STATE_HOME = join(isolatedCodexHome, "xdg-state");
  environment.NO_COLOR = "1";
  return environment;
}

async function assertAuthenticationSeedUnchanged(
  isolatedCodexHome: string,
  authenticationSeed: Uint8Array | undefined
): Promise<void> {
  if (authenticationSeed === undefined) {
    throw new CodexIsolationInvariantError(
      "Codex authentication isolation seed is unavailable"
    );
  }

  let observed: Buffer;

  try {
    observed = await readFile(join(isolatedCodexHome, "auth.json"));
  } catch (error) {
    throw new CodexIsolationInvariantError(
      "Codex mutated or removed the isolated authentication file",
      error
    );
  }

  const expected = Buffer.from(authenticationSeed);

  if (
    observed.byteLength !== expected.byteLength ||
    !timingSafeEqual(observed, expected)
  ) {
    throw new CodexIsolationInvariantError(
      "Codex mutated the isolated authentication file; aborting the benchmark to avoid OAuth refresh-token divergence"
    );
  }
}

export function inspectCodexJsonl(jsonl: string): {
  readonly usage: IsolatedCodexJsonPromptUsage;
  readonly toolInvocationCount: number;
  readonly eventTraceManifest: readonly IsolatedCodexEventManifestEntry[];
  readonly eventTraceSha256: string;
  readonly eventCount: number;
} {
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let reasoningOutputTokens = 0;
  const toolItems = new ToolItemCounter();
  let lifecycleState:
    | "expect-thread"
    | "expect-turn"
    | "in-turn"
    | "completed" = "expect-thread";
  let sawAgentMessage = false;
  let eventCount = 0;
  const eventTraceManifest: IsolatedCodexEventManifestEntry[] = [];
  const allowedEventTypes = new Set([
    "thread.started",
    "turn.started",
    "item.started",
    "item.completed",
    "turn.completed"
  ]);

  for (const [index, line] of jsonl.split(/\r?\n/u).entries()) {
    if (line.trim().length === 0) {
      continue;
    }
    eventCount += 1;

    let event: unknown;

    try {
      event = JSON.parse(line) as unknown;
    } catch {
      throw new Error(
        `Codex CLI emitted invalid JSONL at line ${String(index + 1)}`
      );
    }

    if (!isRecord(event)) {
      throw new Error(
        `Codex CLI emitted a non-object JSONL event at line ${String(index + 1)}`
      );
    }

    if (typeof event.type !== "string") {
      throw new Error(
        `Codex CLI emitted an event without a string type at JSONL line ${String(index + 1)}`
      );
    }

    eventTraceManifest.push({
      eventType: event.type,
      itemType:
        (event.type === "item.started" ||
          event.type === "item.completed") &&
        isRecord(event.item) &&
        typeof event.item.type === "string"
          ? event.item.type
          : null
    });

    if (event.type === "error" || event.type === "turn.failed") {
      throw new Error(
        `Codex CLI reported an error event at JSONL line ${String(index + 1)}`
      );
    }

    if (!allowedEventTypes.has(event.type)) {
      throw new Error(
        `Codex CLI emitted unknown event type "${event.type}" at JSONL line ${String(index + 1)}`
      );
    }

    if (lifecycleState === "completed") {
      throw new Error(
        `Codex CLI emitted an event after turn completion at JSONL line ${String(index + 1)}`
      );
    }

    if (event.type === "thread.started") {
      if (lifecycleState !== "expect-thread") {
        throw new Error(
          `Codex CLI emitted an out-of-order thread start at JSONL line ${String(index + 1)}`
        );
      }
      lifecycleState = "expect-turn";
      continue;
    }

    if (event.type === "turn.started") {
      if (lifecycleState !== "expect-turn") {
        throw new Error(
          `Codex CLI emitted an out-of-order turn start at JSONL line ${String(index + 1)}`
        );
      }
      lifecycleState = "in-turn";
      continue;
    }

    if (event.type === "item.started" || event.type === "item.completed") {
      if (lifecycleState !== "in-turn") {
        throw new Error(
          `Codex CLI emitted an item outside the active turn at JSONL line ${String(index + 1)}`
        );
      }
      if (!isRecord(event.item) || typeof event.item.type !== "string") {
        throw new Error(
          `Codex CLI emitted an item event without a typed item at JSONL line ${String(index + 1)}`
        );
      }

      const itemType = event.item.type;

      if (itemType === "error") {
        throw new Error(
          `Codex CLI emitted an error item at JSONL line ${String(index + 1)}`
        );
      }

      if (itemType !== "agent_message" && itemType !== "reasoning") {
        toolItems.observe(event.type, event.item);
      }

      sawAgentMessage ||=
        event.type === "item.completed" && itemType === "agent_message";
    }

    if (event.type === "turn.completed") {
      if (
        lifecycleState !== "in-turn" ||
        !sawAgentMessage ||
        !isRecord(event.usage)
      ) {
        throw new Error(
          `Codex CLI emitted an invalid or out-of-order completion event at JSONL line ${String(index + 1)}`
        );
      }

      lifecycleState = "completed";
      const eventUsage = event.usage as CodexUsage;

      inputTokens += nonNegativeInteger(
        eventUsage.input_tokens,
        "input_tokens"
      );
      cachedInputTokens += nonNegativeInteger(
        eventUsage.cached_input_tokens,
        "cached_input_tokens"
      );
      outputTokens += nonNegativeInteger(
        eventUsage.output_tokens,
        "output_tokens"
      );
      reasoningOutputTokens += nonNegativeInteger(
        eventUsage.reasoning_output_tokens,
        "reasoning_output_tokens"
      );
    }
  }

  if (
    lifecycleState !== "completed" ||
    !sawAgentMessage
  ) {
    throw new Error(
      "Codex CLI JSONL trace is incomplete; thread, turn, completion, and final message events are required"
    );
  }

  return {
    usage: {
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens
    },
    toolInvocationCount: toolItems.count(),
    eventTraceManifest,
    eventTraceSha256: createHash("sha256").update(jsonl).digest("hex"),
    eventCount
  };
}

function bestEffortDiagnostics(
  jsonl: string,
  promptSha256: string,
  startedAt: number
): IsolatedCodexJsonPromptDiagnostics {
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let reasoningOutputTokens = 0;
  const toolItems = new ToolItemCounter();
  let eventCount = 0;
  const eventTraceManifest: IsolatedCodexEventManifestEntry[] = [];

  for (const line of jsonl.split(/\r?\n/u)) {
    if (line.trim().length === 0) {
      continue;
    }
    eventCount += 1;

    let event: unknown;

    try {
      event = JSON.parse(line) as unknown;
    } catch {
      eventTraceManifest.push({
        eventType: "invalid-json",
        itemType: null
      });
      continue;
    }

    if (!isRecord(event) || typeof event.type !== "string") {
      eventTraceManifest.push({
        eventType: "invalid-event",
        itemType: null
      });
      continue;
    }

    eventTraceManifest.push({
      eventType: event.type,
      itemType:
        (event.type === "item.started" ||
          event.type === "item.completed") &&
        isRecord(event.item) &&
        typeof event.item.type === "string"
          ? event.item.type
          : null
    });

    if (
      (event.type === "item.started" ||
        event.type === "item.completed") &&
      isRecord(event.item) &&
      typeof event.item.type === "string" &&
      event.item.type !== "agent_message" &&
      event.item.type !== "reasoning" &&
      event.item.type !== "error"
    ) {
      toolItems.observe(event.type, event.item);
    }

    if (
      event.type === "turn.completed" &&
      isRecord(event.usage)
    ) {
      inputTokens += bestEffortUsageInteger(
        event.usage.input_tokens
      );
      cachedInputTokens += bestEffortUsageInteger(
        event.usage.cached_input_tokens
      );
      outputTokens += bestEffortUsageInteger(
        event.usage.output_tokens
      );
      reasoningOutputTokens += bestEffortUsageInteger(
        event.usage.reasoning_output_tokens
      );
    }
  }

  return {
    usage: {
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens
    },
    toolInvocationCount: toolItems.count(),
    eventTraceValidated: false,
    eventTraceManifest,
    eventTraceSha256: createHash("sha256")
      .update(jsonl)
      .digest("hex"),
    eventCount,
    promptSha256,
    durationMs: elapsedDuration(startedAt)
  };
}

function spawnCaptured(
  command: string,
  args: readonly string[],
  stdin: string | undefined,
  limits: SpawnCaptureLimits
): Promise<CapturedProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: limits.environment
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    let terminalError: Error | undefined;
    let forceKillTimer: NodeJS.Timeout | undefined;
    const timeout = setTimeout(() => {
      abort(
        new Error(
          `${command} exceeded the ${String(limits.timeoutMs)} ms process timeout`
        )
      );
    }, limits.timeoutMs);

    function abort(error: Error): void {
      if (terminalError !== undefined) {
        return;
      }

      terminalError = error;
      child.kill("SIGTERM");
      forceKillTimer = setTimeout(() => {
        child.kill("SIGKILL");
      }, 2_000);
      forceKillTimer.unref();
    }

    function captureChunk(target: Buffer[], chunk: Buffer): void {
      outputBytes += chunk.byteLength;

      if (outputBytes > limits.maxOutputBytes) {
        abort(
          new Error(
            `${command} exceeded the ${String(limits.maxOutputBytes)} byte output limit`
          )
        );
        return;
      }

      target.push(chunk);
    }

    child.stdout.on("data", (chunk: Buffer) => {
      captureChunk(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      captureChunk(stderr, chunk);
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      if (forceKillTimer !== undefined) {
        clearTimeout(forceKillTimer);
      }
      reject(
        new CapturedProcessError(
          error.message,
          Buffer.concat(stdout).toString("utf8"),
          Buffer.concat(stderr).toString("utf8"),
          error
        )
      );
    });
    child.once("close", (exitCode) => {
      clearTimeout(timeout);
      if (forceKillTimer !== undefined) {
        clearTimeout(forceKillTimer);
      }

      if (terminalError !== undefined) {
        reject(
          new CapturedProcessError(
            terminalError.message,
            Buffer.concat(stdout).toString("utf8"),
            Buffer.concat(stderr).toString("utf8"),
            terminalError
          )
        );
        return;
      }

      resolve({
        exitCode: exitCode ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8")
      });
    });

    if (stdin === undefined) {
      child.stdin.end();
    } else {
      child.stdin.end(stdin);
    }
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

class ToolItemCounter {
  private readonly identified = new Set<string>();
  private readonly anonymous = new Map<
    string,
    { started: number; completed: number }
  >();

  observe(
    eventType: "item.started" | "item.completed",
    item: Record<string, unknown>
  ): void {
    const itemType =
      typeof item.type === "string" ? item.type : "unknown";

    if (typeof item.id === "string" && item.id.length > 0) {
      this.identified.add(`${itemType}:${item.id}`);
      return;
    }

    const counts = this.anonymous.get(itemType) ?? {
      started: 0,
      completed: 0
    };

    if (eventType === "item.started") {
      counts.started += 1;
    } else {
      counts.completed += 1;
    }
    this.anonymous.set(itemType, counts);
  }

  count(): number {
    return (
      this.identified.size +
      [...this.anonymous.values()].reduce(
        (total, { started, completed }) =>
          total + Math.max(started, completed),
        0
      )
    );
  }
}

function nonNegativeInteger(value: unknown, name: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new Error(`Codex CLI usage field ${name} is not a non-negative integer`);
  }

  return value;
}

function bestEffortUsageInteger(value: unknown): number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : 0;
}

function elapsedDuration(startedAt: number): number {
  return Math.max(0, performance.now() - startedAt);
}
