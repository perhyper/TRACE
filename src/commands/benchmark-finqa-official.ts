import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  access,
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep
} from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";

import type {
  BenchmarkFinQaOfficialCommand
} from "../cli/args.js";
import {
  assertFileSha256,
  loadFinQaOfficialPreregistration
} from "../benchmark/finqa/official-config.js";
import {
  auditFinQaOfficialGoldOracle,
  auditFinQaOfficialLabelIntegrity,
  finQaOfficialDirectOutputJsonSchema,
  finQaOfficialSelectionSalt,
  finQaOfficialStructuredOutputJsonSchema,
  parseFinQaOfficialDirectBatch,
  parseFinQaOfficialStructuredBatch,
  renderFinQaOfficialDirectPrompt,
  renderFinQaOfficialStructuredPrompt,
  scoreFinQaOfficialBenchmark,
  selectFinQaOfficialCases,
  summarizeFinQaOfficialLabelIntegrity,
  validateFinQaOfficialGenerationBatch
} from "../benchmark/finqa/official.js";
import type {
  FinQaOfficialGenerationArm,
  FinQaOfficialGenerationBatch
} from "../benchmark/finqa/official.js";
import {
  loadVerifiedFinQaDataset
} from "../benchmark/finqa/dataset.js";
import {
  CodexIsolationInvariantError,
  getCodexCliVersion,
  IsolatedCodexJsonPromptError,
  runIsolatedCodexJsonPrompt
} from "../benchmark/finqa/llm-pilot-runner.js";
import type {
  IsolatedCodexJsonPromptDiagnostics,
  IsolatedCodexJsonPromptResult
} from "../benchmark/finqa/llm-pilot-runner.js";
import {
  parseStoredFinQaLlmPilot
} from "../benchmark/finqa/llm-pilot.js";
import {
  loadAndVerifyFinQaOfficialFreeze
} from "../benchmark/finqa/official-freeze.js";
import {
  FinQaOfficialJournal
} from "../benchmark/finqa/official-journal.js";
import type {
  FinQaLoadedCase
} from "../benchmark/finqa/contracts.js";

const execFileAsync = promisify(execFile);
const zeroUsage = {
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0
} as const;

export interface BenchmarkFinQaOfficialResult {
  readonly command: "benchmark-finqa-official";
  readonly status: "completed";
  readonly authority: "internal-official-supporting-track";
  readonly benchmarkId: string;
  readonly benchmarkDefinitionCommit: string;
  readonly benchmarkRunCommit: string;
  readonly freezeManifestSha256: string;
  readonly configSha256: string;
  readonly preregistrationSha256: string;
  readonly model: string;
  readonly caseCount: number;
  readonly companyClusterCount: number;
  readonly directFailureCount: number;
  readonly structuredFailureCount: number;
  readonly toolInvocationCount: number;
  readonly resumedBatchCount: number;
  readonly out: string;
  readonly resultSha256: string;
}

export async function runBenchmarkFinQaOfficial(
  command: BenchmarkFinQaOfficialCommand
): Promise<BenchmarkFinQaOfficialResult> {
  const invocationStartedAtUtc = new Date().toISOString();
  const repositoryRoot = await realpath(process.cwd());
  const outputPath = resolve(command.out);
  const journalPath = `${outputPath}.journal.jsonl`;
  const lockPath = `${outputPath}.lock`;
  const stagingPath = `${outputPath}.publishing.tmp`;

  repositoryRelativePath(repositoryRoot, outputPath, "output");
  return withOfficialRunLock(lockPath, async () => {
    await assertOutputAbsent(outputPath);
    await rm(stagingPath, { force: true });
    await assertOfficialWorktreeReady(
      repositoryRoot,
      [journalPath, lockPath]
    );

  const loadedConfig = await loadFinQaOfficialPreregistration(
    command.config
  );
  const config = loadedConfig.config;

  if (config.technicalRerun === undefined) {
    throw new Error(
      "FinQA official runner requires the frozen technical-rerun isolation protocol"
    );
  }

  const freezePath = resolve(
    dirname(resolve(command.config)),
    "freeze.json"
  );
  const freeze = await loadAndVerifyFinQaOfficialFreeze({
    repositoryRoot,
    configPath: resolve(command.config),
    freezePath,
    benchmarkId: config.benchmarkId
  });
  const benchmarkDefinitionCommit =
    freeze.record.definitionCommit;
  const benchmarkRunCommit = freeze.currentHead;
  const preregistrationPath = resolve(
    repositoryRoot,
    freeze.record.preregistrationPath
  );
  const preregistrationSha256 =
    await fileSha256(preregistrationPath);

  if (
    repositoryRelativePath(
      repositoryRoot,
      resolve(command.manifest),
      "dataset manifest"
    ) !== config.dataset.manifestPath
  ) {
    throw new Error(
      "FinQA manifest path differs from the preregistered repository path"
    );
  }

  await assertFileSha256(
    command.manifest,
    config.dataset.manifestSha256,
    "FinQA manifest"
  );
  const priorArtifactPath = resolve(
    repositoryRoot,
    config.sampling.excludedPilotArtifactPath
  );

  await assertFileSha256(
    priorArtifactPath,
    config.sampling.excludedPilotArtifactSha256,
    "Prior FinQA pilot artifact"
  );

  const resolvedCodexBinary = await resolveExecutable(
    command.codexBinary
  );
  const codexAuthenticationSeed =
    await loadCodexAuthenticationSeed(command.codexAuthFile);
  const codexBinarySha256 = await fileSha256(
    resolvedCodexBinary
  );

  if (
    codexBinarySha256 !== config.generation.codexBinarySha256
  ) {
    throw new Error(
      `Codex CLI binary SHA-256 mismatch: expected ${config.generation.codexBinarySha256}, received ${codexBinarySha256}`
    );
  }

  const [verifiedDataset, priorArtifactText] =
    await Promise.all([
      loadVerifiedFinQaDataset({
        datasetDirectory: command.dataset,
        manifestPath: command.manifest
      }),
      readFile(priorArtifactPath, "utf8")
    ]);
  const codexCliVersion = await getCodexCliVersion(
    resolvedCodexBinary
  );
  const codexBinarySha256AfterVersion =
    await fileSha256(resolvedCodexBinary);

  if (
    codexBinarySha256AfterVersion !== codexBinarySha256
  ) {
    throw new Error(
      "Codex CLI binary changed while its version was being attested"
    );
  }

  if (
    verifiedDataset.manifest.commit !==
    config.dataset.repositoryCommit
  ) {
    throw new Error(
      `FinQA repository commit mismatch: expected ${config.dataset.repositoryCommit}, received ${verifiedDataset.manifest.commit}`
    );
  }

  const testSplit = verifiedDataset.splits.find(
    ({ name }) => name === "test"
  );

  if (
    testSplit === undefined ||
    testSplit.sha256 !== config.dataset.testSha256
  ) {
    throw new Error(
      "FinQA official benchmark test split does not match the preregistration"
    );
  }

  if (codexCliVersion !== config.generation.codexCliVersion) {
    throw new Error(
      `Codex CLI version mismatch: expected ${config.generation.codexCliVersion}, received ${codexCliVersion}`
    );
  }

  if (
    config.sampling.salt !== finQaOfficialSelectionSalt
  ) {
    throw new Error(
      "FinQA official selection implementation differs from the preregistration"
    );
  }

  const priorArtifact = parseStoredFinQaLlmPilot(priorArtifactText);
  const testCases = verifiedDataset.cases.filter(
    ({ split }) => split === "test"
  );
  const labelIntegrityAudit =
    summarizeFinQaOfficialLabelIntegrity(testCases);
  const labelIntegrityCounts = {
    auditedCaseCount: labelIntegrityAudit.auditedCaseCount,
    eligibleCaseCount: labelIntegrityAudit.eligibleCaseCount,
    excludedCaseCount: labelIntegrityAudit.excludedCaseCount,
    reasonCounts: labelIntegrityAudit.reasonCounts
  };

  if (
    JSON.stringify(labelIntegrityCounts) !==
      JSON.stringify(config.sampling.labelIntegrityAudit)
  ) {
    throw new Error(
      "FinQA official label-integrity audit differs from the preregistration"
    );
  }

  const selectedCases = selectFinQaOfficialCases(
    verifiedDataset.cases,
    priorArtifact.sampleCaseIds,
    config.sampling.requestedCaseCount
  );
  const selectedCaseIds = selectedCases.map(({ item }) => item.id);

  if (
    selectedCaseIds.length !== config.sampling.caseIds.length ||
    selectedCaseIds.some(
      (caseId, index) => caseId !== config.sampling.caseIds[index]
    )
  ) {
    throw new Error(
      "FinQA official selected case IDs differ from the frozen exact-order lock"
    );
  }
  if (
    selectedCases.some(
      ({ item }) =>
        !auditFinQaOfficialLabelIntegrity(item).eligible
    )
  ) {
    throw new Error(
      "FinQA official frozen sample contains a label-ineligible case"
    );
  }

  const uniqueReports = new Set(
    selectedCases.map(({ item }) => item.filename)
  ).size;
  const companyClusterCount = new Set(
    selectedCases.map(({ item }) => item.filename.split("/")[0])
  ).size;

  if (
    uniqueReports !== config.sampling.expectedUniqueReportCount ||
    companyClusterCount !==
      config.sampling.expectedCompanyClusterCount
  ) {
    throw new Error(
      "FinQA official report or company-cluster count differs from the preregistration"
    );
  }

  const goldOraclePreflight =
    auditFinQaOfficialGoldOracle(selectedCases);

  if (
    !goldOraclePreflight.passed ||
    goldOraclePreflight.caseCount !== selectedCases.length ||
    goldOraclePreflight.fullGateAcceptedCount !==
      selectedCases.length
  ) {
    throw new Error(
      "FinQA official gold-oracle preflight failed before generation"
    );
  }

  const sampleCaseIdsSha256 = createHash("sha256")
    .update(
      `trace.finqa-official.sample-case-ids.v1\n${selectedCaseIds.join("\n")}\n`
    )
    .digest("hex");
  const execution = await withOfficialWorkspace(
    async ({ directSchemaPath, structuredSchemaPath, directory }) => {
      const schemaSmokePreflight =
        await runOfficialSchemaSmokePreflight({
          model: config.generation.model,
          reasoningEffort: config.generation.reasoningEffort,
          codexBinary: resolvedCodexBinary,
          authenticationSeed: codexAuthenticationSeed,
          workingDirectory: directory,
          directSchemaPath,
          structuredSchemaPath
        });
      const journal = await FinQaOfficialJournal.open({
        path: journalPath,
        expectedIdentity: {
          schemaVersion:
            "trace.finqa-official-journal-header.v1",
          benchmarkId: config.benchmarkId,
          configSha256: loadedConfig.sha256,
          freezeManifestSha256:
            freeze.freezeManifestSha256,
          benchmarkRunCommit,
          sampleCaseIdsSha256,
          model: config.generation.model,
          codexCliVersion
        },
        expectedCaseIds: selectedCaseIds
      });
      validateResumedOfficialJournal(journal, selectedCases);
      const generationStartedAt = performance.now();
      const generated = await mapWithConcurrency(
        selectedCases,
        config.generation.casePairConcurrency,
        async (selectedCase, index) => {
          console.error(
            `Generating official FinQA case ${String(index + 1)}/${String(selectedCases.length)}`
          );
          const batchIndex = index + 1;
          const [direct, structured] =
            await settleStartedPromises([
            generateOrResumeOfficialArm({
              arm: "direct-llm",
              batchIndex,
              selectedCase,
              journal,
              model: config.generation.model,
              reasoningEffort: config.generation.reasoningEffort,
              codexBinary: resolvedCodexBinary,
              authenticationSeed: codexAuthenticationSeed,
              workingDirectory: directory,
              outputSchemaPath: directSchemaPath
            }),
            generateOrResumeOfficialArm({
              arm: "structured-llm",
              batchIndex,
              selectedCase,
              journal,
              model: config.generation.model,
              reasoningEffort: config.generation.reasoningEffort,
              codexBinary: resolvedCodexBinary,
              authenticationSeed: codexAuthenticationSeed,
              workingDirectory: directory,
              outputSchemaPath: structuredSchemaPath
            })
            ]);

          if (direct === undefined || structured === undefined) {
            throw new Error(
              "FinQA official arm pair settled without both results"
            );
          }

          return { direct, structured };
        }
      );
      const generationWallDurationMs = roundDuration(
        performance.now() - generationStartedAt
      );
      const journalSnapshot = await journal.snapshot();

      return {
        generated,
        schemaSmokePreflight,
        generationWallDurationMs,
        journalSnapshot
      };
    }
  );
  const {
    generated,
    schemaSmokePreflight,
    generationWallDurationMs,
    journalSnapshot
  } = execution;
  const directBatches = generated.map(({ direct }) => direct);
  const structuredBatches = generated.map(
    ({ structured }) => structured
  );
  if (
    journalSnapshot.batchCount !== selectedCases.length * 2
  ) {
    throw new Error(
      "FinQA official generation journal does not contain both registered arms for every case"
    );
  }
  const registeredBatches = [
    ...directBatches,
    ...structuredBatches
  ];
  const observedInferenceBatchCount = registeredBatches.filter(
    (batch) =>
      batch.candidates.length > 0 ||
      batch.usage.inputTokens > 0 ||
      batch.usage.cachedInputTokens > 0 ||
      batch.usage.outputTokens > 0 ||
      batch.usage.reasoningOutputTokens > 0
  ).length;

  if (observedInferenceBatchCount === 0) {
    throw new Error(
      "FinQA official run observed no registered model inference; refusing to publish non-informative zero-vs-zero scores"
    );
  }

  const scoringStartedAt = performance.now();
  const benchmark = scoreFinQaOfficialBenchmark({
    selectedCases,
    manifest: verifiedDataset.manifest,
    directBatches,
    structuredBatches,
    model: config.generation.model,
    codexCliVersion,
    priorCaseIds: priorArtifact.sampleCaseIds,
    bootstrapSeedSha256:
      config.inference.bootstrapSeedSha256
  });
  const scoringDurationMs = roundDuration(
    performance.now() - scoringStartedAt
  );
  const artifact = {
    ...benchmark,
    preregistration: {
      benchmarkId: config.benchmarkId,
      authority: config.authority,
      configSha256: loadedConfig.sha256,
      preregistrationPath:
        freeze.record.preregistrationPath,
      preregistrationSha256,
      benchmarkDefinitionCommit,
      benchmarkRunCommit,
      definitionTree: freeze.record.definitionTree,
      freezeManifestPath:
        freeze.record.freezeManifestPath,
      freezeManifestSha256:
        freeze.freezeManifestSha256,
      frozenPathSetSha256:
        freeze.frozenPathSetSha256,
      frozenFileCount: freeze.frozenFileCount,
      reasoningEffort: config.generation.reasoningEffort,
      casePairConcurrency: config.generation.casePairConcurrency,
      retryPolicy: config.generation.retryPolicy,
      labelIntegrityAudit,
      goldOraclePreflight,
      bootstrapSeedSha256:
        config.inference.bootstrapSeedSha256
    },
    generatorExecutable: {
      requestedPath: command.codexBinary,
      resolvedPath: resolvedCodexBinary,
      sha256: codexBinarySha256,
      version: codexCliVersion
    },
    runnerEnvironment: {
      nodeVersion: process.version,
      icuVersion: process.versions.icu ?? null,
      platform: process.platform,
      architecture: process.arch
    },
    generationIsolation: {
      policyVersion:
        "trace.codex-auth-only-plugin-disabled-per-call.v1",
      codexHome: "ephemeral-authentication-only-per-call",
      authenticationMaterialCopied: true,
      authenticationMaterialPersistedInArtifact: false,
      childEnvironmentPolicy:
        "minimal-noncredential-allowlist-v1",
      homeAndXdgStateRelocated: true,
      userConfigLoaded: false,
      repositoryRulesLoaded: false,
      installedPluginsEnabled: false,
      remotePluginCatalogEnabled: false,
      appsEnabled: false,
      shellToolEnabled: false,
      multiAgentEnabled: false,
      webSearchEnabled: false,
      sandbox: "read-only",
      approvalPolicy: "never",
      eventTraceToolPolicy: "fail-closed",
      interpretation:
        "Both arms use the same tool-disabled Codex agent runtime. Built-in runtime instructions and system skills may remain, so direct-llm is not a raw Responses API base-model call."
    },
    schemaSmokePreflight,
    executionValidity: {
      status: "registered-model-inference-observed",
      registeredBatchCount: registeredBatches.length,
      observedInferenceBatchCount,
      criterion:
        "candidate-present-or-positive-recorded-token-usage",
      zeroInferencePublicationPolicy: "hard-stop-before-scoring"
    },
    generationJournal: {
      path: repositoryRelativePath(
        repositoryRoot,
        journalSnapshot.path,
        "generation journal"
      ),
      sha256: journalSnapshot.sha256,
      schemaVersion: journalSnapshot.header.schemaVersion,
      runStartedAtUtc:
        journalSnapshot.header.runStartedAtUtc,
      resumedFromExistingJournal:
        journalSnapshot.resumedFromExistingJournal,
      resumedBatchCount:
        journalSnapshot.initialBatchCount,
      finalBatchCount: journalSnapshot.batchCount,
      rawPromptAndMessageContentPersisted: false
    },
    runTiming: {
      invocationStartedAtUtc,
      registeredGenerationStartedAtUtc:
        journalSnapshot.header.runStartedAtUtc,
      artifactCompletedAtUtc: new Date().toISOString(),
      currentInvocationGenerationWallDurationMs:
        generationWallDurationMs,
      scoringDurationMs
    }
  };
  const serialized = `${JSON.stringify(artifact, null, 2)}\n`;

  await atomicPublishNewFile(
    outputPath,
    stagingPath,
    serialized
  );

  return {
    command: "benchmark-finqa-official",
    status: "completed",
    authority: config.authority,
    benchmarkId: config.benchmarkId,
    benchmarkDefinitionCommit,
    benchmarkRunCommit,
    freezeManifestSha256:
      freeze.freezeManifestSha256,
    configSha256: loadedConfig.sha256,
    preregistrationSha256,
    model: config.generation.model,
    caseCount: selectedCases.length,
    companyClusterCount,
    directFailureCount: countFailureCases(directBatches),
    structuredFailureCount: countFailureCases(structuredBatches),
    toolInvocationCount: [
      ...directBatches,
      ...structuredBatches
    ].reduce(
      (total, batch) => total + batch.toolInvocationCount,
      0
    ),
    resumedBatchCount:
      journalSnapshot.initialBatchCount,
    out: outputPath,
    resultSha256: createHash("sha256")
      .update(serialized)
      .digest("hex")
  };
  });
}

export interface OfficialSchemaSmokePreflightOptions {
  readonly model: string;
  readonly reasoningEffort: "low" | "medium" | "high" | "xhigh";
  readonly codexBinary: string;
  readonly authenticationSeed: Uint8Array;
  readonly workingDirectory: string;
  readonly directSchemaPath: string;
  readonly structuredSchemaPath: string;
}

interface OfficialSchemaSmokeCall {
  readonly arm: FinQaOfficialGenerationArm;
  readonly syntheticCaseId: string;
  readonly schemaSha256: string;
  readonly resultSha256: string;
  readonly usage: IsolatedCodexJsonPromptResult["usage"];
  readonly promptSha256: string;
  readonly durationMs: number;
  readonly toolInvocationCount: 0;
  readonly eventTraceValidated: true;
  readonly eventTraceManifest:
    IsolatedCodexJsonPromptResult["eventTraceManifest"];
  readonly eventTraceSha256: string;
  readonly eventCount: number;
}

export async function runOfficialSchemaSmokePreflight(
  options: OfficialSchemaSmokePreflightOptions
): Promise<{
  readonly policyVersion:
    "trace.finqa-official.two-arm-schema-smoke.v1";
  readonly completedBeforeRegisteredCaseGeneration: true;
  readonly calls: readonly [
    OfficialSchemaSmokeCall,
    OfficialSchemaSmokeCall
  ];
}> {
  const direct = await runOfficialSchemaSmokeCall(
    "direct-llm",
    "__trace_schema_smoke_direct__",
    options.directSchemaPath,
    options
  );
  const structured = await runOfficialSchemaSmokeCall(
    "structured-llm",
    "__trace_schema_smoke_structured__",
    options.structuredSchemaPath,
    options
  );

  return {
    policyVersion:
      "trace.finqa-official.two-arm-schema-smoke.v1",
    completedBeforeRegisteredCaseGeneration: true,
    calls: [direct, structured]
  };
}

async function runOfficialSchemaSmokeCall(
  arm: FinQaOfficialGenerationArm,
  syntheticCaseId: string,
  outputSchemaPath: string,
  options: OfficialSchemaSmokePreflightOptions
): Promise<OfficialSchemaSmokeCall> {
  const structured = arm === "structured-llm";
  const prompt = [
    "This is a response-schema transport preflight, not a benchmark case.",
    "Do not use tools or inspect files.",
    "Return exactly one results item with:",
    `caseId=${JSON.stringify(syntheticCaseId)},`,
    "abstain=true, answer=null, confidence=0, evidenceIds=[],",
    structured ? "and program=null." : "and no program property."
  ].join(" ");
  const generated = await runIsolatedCodexJsonPrompt({
    prompt,
    model: options.model,
    reasoningEffort: options.reasoningEffort,
    codexBinary: options.codexBinary,
    authenticationSeed: options.authenticationSeed,
    workingDirectory: options.workingDirectory,
    outputSchemaPath,
    runLabel: `Official FinQA ${arm} schema smoke preflight`
  });
  const candidates = structured
    ? parseFinQaOfficialStructuredBatch(
        generated.resultJsonText,
        [syntheticCaseId]
      )
    : parseFinQaOfficialDirectBatch(
        generated.resultJsonText,
        [syntheticCaseId]
      );
  const candidate = candidates[0];

  if (
    candidate === undefined ||
    !candidate.abstain ||
    candidate.answer !== null ||
    candidate.confidence !== 0 ||
    candidate.evidenceIds.length !== 0 ||
    (structured &&
      (!("program" in candidate) || candidate.program !== null))
  ) {
    throw new Error(
      `Official FinQA ${arm} schema smoke returned a semantically unexpected result`
    );
  }

  return {
    arm,
    syntheticCaseId,
    schemaSha256: await fileSha256(outputSchemaPath),
    resultSha256: createHash("sha256")
      .update(generated.resultJsonText)
      .digest("hex"),
    usage: generated.usage,
    promptSha256: generated.promptSha256,
    durationMs: generated.durationMs,
    toolInvocationCount: 0,
    eventTraceValidated: true,
    eventTraceManifest: generated.eventTraceManifest,
    eventTraceSha256: generated.eventTraceSha256,
    eventCount: generated.eventCount
  };
}

export interface GenerateOfficialArmOptions {
  readonly arm: FinQaOfficialGenerationArm;
  readonly batchIndex: number;
  readonly selectedCase: FinQaLoadedCase;
  readonly model: string;
  readonly reasoningEffort: "low" | "medium" | "high" | "xhigh";
  readonly codexBinary: string;
  readonly authenticationSeed?: Uint8Array;
  readonly workingDirectory: string;
  readonly outputSchemaPath: string;
}

interface GenerateOrResumeOfficialArmOptions
  extends GenerateOfficialArmOptions {
  readonly journal: FinQaOfficialJournal;
}

async function generateOrResumeOfficialArm(
  options: GenerateOrResumeOfficialArmOptions
): Promise<FinQaOfficialGenerationBatch> {
  const existing = options.journal.get(
    options.arm,
    options.batchIndex
  );

  if (existing !== undefined) {
    return existing;
  }

  const generated = await generateOfficialArm(options);

  await options.journal.append(generated);
  return generated;
}

function validateResumedOfficialJournal(
  journal: FinQaOfficialJournal,
  selectedCases: readonly FinQaLoadedCase[]
): void {
  for (const [index, selectedCase] of selectedCases.entries()) {
    const batchIndex = index + 1;

    for (const arm of [
      "direct-llm",
      "structured-llm"
    ] as const) {
      const batch = journal.get(arm, batchIndex);

      if (batch === undefined) {
        continue;
      }

      validateFinQaOfficialGenerationBatch(batch, arm);
      const prompt =
        arm === "direct-llm"
          ? renderFinQaOfficialDirectPrompt([selectedCase])
          : renderFinQaOfficialStructuredPrompt([selectedCase]);
      const expectedPromptSha256 = createHash("sha256")
        .update(prompt)
        .digest("hex");

      if (batch.promptSha256 !== expectedPromptSha256) {
        throw new Error(
          `FinQA official resumed ${arm} batch ${String(batchIndex)} prompt differs from the frozen implementation`
        );
      }

      if (batch.failure === null) {
        const resultJsonText = JSON.stringify({
          results: batch.candidates
        });

        if (arm === "direct-llm") {
          parseFinQaOfficialDirectBatch(
            resultJsonText,
            batch.caseIds
          );
        } else {
          parseFinQaOfficialStructuredBatch(
            resultJsonText,
            batch.caseIds
          );
        }
      } else if (batch.candidates.length !== 0) {
        throw new Error(
          `FinQA official resumed failed ${arm} batch ${String(batchIndex)} contains candidates`
        );
      }
    }
  }
}

export async function generateOfficialArm(
  options: GenerateOfficialArmOptions
): Promise<FinQaOfficialGenerationBatch> {
  const cases = [options.selectedCase];
  const caseIds = cases.map(({ item }) => item.id);
  const prompt =
    options.arm === "direct-llm"
      ? renderFinQaOfficialDirectPrompt(cases)
      : renderFinQaOfficialStructuredPrompt(cases);
  const promptSha256 = createHash("sha256")
    .update(prompt)
    .digest("hex");
  const startedAtUtc = new Date().toISOString();
  const startedAt = performance.now();
  let generated: IsolatedCodexJsonPromptResult | undefined;

  try {
    generated = await runIsolatedCodexJsonPrompt({
      prompt,
      model: options.model,
      reasoningEffort: options.reasoningEffort,
      codexBinary: options.codexBinary,
      ...(options.authenticationSeed === undefined
        ? {}
        : {
            authenticationSeed: options.authenticationSeed
          }),
      workingDirectory: options.workingDirectory,
      outputSchemaPath: options.outputSchemaPath,
      runLabel:
        `Official FinQA ${options.arm} batch ` +
        String(options.batchIndex)
    });
    const candidates =
      options.arm === "direct-llm"
        ? parseFinQaOfficialDirectBatch(
            generated.resultJsonText,
            caseIds
          )
        : parseFinQaOfficialStructuredBatch(
            generated.resultJsonText,
            caseIds
          );

    return {
      arm: options.arm,
      batchIndex: options.batchIndex,
      caseIds,
      promptSha256: generated.promptSha256,
      candidates,
      failure: null,
      usage: generated.usage,
      startedAtUtc,
      completedAtUtc: new Date().toISOString(),
      durationMs: generated.durationMs,
      toolInvocationCount: 0,
      eventTraceValidated: true,
      eventTraceManifest: generated.eventTraceManifest,
      eventTraceSha256: generated.eventTraceSha256,
      eventCount: generated.eventCount
    };
  } catch (error) {
    if (error instanceof CodexIsolationInvariantError) {
      throw error;
    }

    const message =
      error instanceof Error ? error.message : String(error);
    const diagnostics = failureDiagnostics(
      error,
      generated,
      promptSha256,
      startedAt
    );

    return {
      arm: options.arm,
      batchIndex: options.batchIndex,
      caseIds,
      promptSha256,
      candidates: [],
      failure: {
        code: failureCode(message),
        message
      },
      usage: diagnostics.usage,
      startedAtUtc,
      completedAtUtc: new Date().toISOString(),
      durationMs: diagnostics.durationMs,
      toolInvocationCount: diagnostics.toolInvocationCount,
      eventTraceValidated: diagnostics.eventTraceValidated,
      eventTraceManifest: diagnostics.eventTraceManifest,
      eventTraceSha256: diagnostics.eventTraceSha256,
      eventCount: diagnostics.eventCount
    };
  }
}

function failureDiagnostics(
  error: unknown,
  generated: IsolatedCodexJsonPromptResult | undefined,
  promptSha256: string,
  startedAt: number
): IsolatedCodexJsonPromptDiagnostics {
  const outerDurationMs = Math.max(
    0,
    performance.now() - startedAt
  );

  if (generated !== undefined) {
    return {
      usage: generated.usage,
      toolInvocationCount: generated.toolInvocationCount,
      eventTraceValidated: generated.eventTraceValidated,
      eventTraceManifest: generated.eventTraceManifest,
      eventTraceSha256: generated.eventTraceSha256,
      eventCount: generated.eventCount,
      promptSha256: generated.promptSha256,
      durationMs: Math.max(generated.durationMs, outerDurationMs)
    };
  }

  if (error instanceof IsolatedCodexJsonPromptError) {
    return {
      ...error.diagnostics,
      durationMs: Math.max(
        error.diagnostics.durationMs,
        outerDurationMs
      )
    };
  }

  return {
    usage: zeroUsage,
    toolInvocationCount: 0,
    eventTraceValidated: false,
    eventTraceManifest: [],
    eventTraceSha256: createHash("sha256").update("").digest("hex"),
    eventCount: 0,
    promptSha256,
    durationMs: outerDurationMs
  };
}

async function withOfficialWorkspace<T>(
  run: (workspace: {
    readonly directory: string;
    readonly directSchemaPath: string;
    readonly structuredSchemaPath: string;
  }) => Promise<T>
): Promise<T> {
  const directory = await mkdtemp(
    join(tmpdir(), "trace-finqa-official-")
  );
  const directSchemaPath = join(directory, "direct-schema.json");
  const structuredSchemaPath = join(
    directory,
    "structured-schema.json"
  );

  try {
    await Promise.all([
      writeFile(
        directSchemaPath,
        `${JSON.stringify(finQaOfficialDirectOutputJsonSchema, null, 2)}\n`,
        "utf8"
      ),
      writeFile(
        structuredSchemaPath,
        `${JSON.stringify(finQaOfficialStructuredOutputJsonSchema, null, 2)}\n`,
        "utf8"
      )
    ]);

    return await run({
      directory,
      directSchemaPath,
      structuredSchemaPath
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function settleStartedPromises<T>(
  promises: readonly Promise<T>[]
): Promise<T[]> {
  const settled = await Promise.allSettled(promises);
  const rejection = settled.find(
    (
      result
    ): result is PromiseRejectedResult =>
      result.status === "rejected"
  );

  if (rejection !== undefined) {
    throw rejection.reason instanceof Error
      ? rejection.reason
      : new Error(
          "Started FinQA operation rejected with a non-Error value"
        );
  }

  return settled.map((result) => {
    if (result.status !== "fulfilled") {
      throw new Error(
        "Settled promise result changed after rejection audit"
      );
    }

    return result.value;
  });
}

export async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  run: (value: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  const terminalErrors: { readonly reason: unknown }[] = [];
  const workerCount = Math.min(concurrency, values.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (
        cursor < values.length &&
        terminalErrors.length === 0
      ) {
        const index = cursor;
        cursor += 1;
        const value = values[index];

        if (value === undefined) {
          throw new Error(
            "FinQA official concurrency cursor is out of range"
          );
        }

        try {
          results[index] = await run(value, index);
        } catch (error) {
          terminalErrors.push({ reason: error });
        }
      }
    })
  );

  const terminalError = terminalErrors[0];

  if (terminalError !== undefined) {
    throw terminalError.reason instanceof Error
      ? terminalError.reason
      : new Error(
          "Concurrent FinQA operation rejected with a non-Error value"
        );
  }

  return results;
}

async function assertOutputAbsent(path: string): Promise<void> {
  try {
    await access(path);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return;
    }
    throw error;
  }

  throw new Error(
    `FinQA official result already exists; refusing to generate or overwrite ${path}`
  );
}

async function assertOfficialWorktreeReady(
  repositoryRoot: string,
  allowedUntrackedPaths: readonly string[]
): Promise<void> {
  const { stdout } = await execFileAsync(
    "git",
    [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all"
    ],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      maxBuffer: 8_388_608
    }
  );
  const allowedRecords = new Set(
    allowedUntrackedPaths.map(
      (path) =>
        `?? ${repositoryRelativePath(
          repositoryRoot,
          path,
          "run-control file"
        )}`
    )
  );
  const records = stdout
    .split("\0")
    .filter((record) => record.length > 0);

  if (
    records.every((record) => allowedRecords.has(record))
  ) {
    return;
  }

  throw new Error(
    "FinQA official benchmark requires the exact clean freeze commit; only its untracked append-only generation journal may exist during resume"
  );
}

interface OfficialRunLock {
  readonly path: string;
  readonly token: string;
  release(): Promise<void>;
}

async function withOfficialRunLock<T>(
  path: string,
  run: () => Promise<T>
): Promise<T> {
  const lock = await acquireOfficialRunLock(path);

  try {
    return await run();
  } finally {
    await lock.release();
  }
}

async function acquireOfficialRunLock(
  path: string
): Promise<OfficialRunLock> {
  await mkdir(dirname(path), { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = randomUUID();

    try {
      const handle = await open(path, "wx", 0o600);
      const record = {
        schemaVersion: "trace.finqa-official-lock.v1",
        token,
        pid: process.pid,
        hostname: hostname(),
        acquiredAtUtc: new Date().toISOString()
      };

      try {
        await handle.writeFile(
          `${JSON.stringify(record)}\n`,
          "utf8"
        );
        await handle.sync();
      } finally {
        await handle.close();
      }

      return {
        path,
        token,
        async release(): Promise<void> {
          let existing: unknown;

          try {
            existing = JSON.parse(
              await readFile(path, "utf8")
            ) as unknown;
          } catch {
            return;
          }

          if (
            isRecord(existing) &&
            existing.token === token
          ) {
            await unlink(path);
          }
        }
      };
    } catch (error) {
      if (!hasErrorCode(error, "EEXIST")) {
        throw error;
      }

      if (!(await removeStaleOfficialRunLock(path))) {
        throw new Error(
          `FinQA official benchmark is already active under lock ${path}`
        );
      }
    }
  }

  throw new Error(
    `Unable to acquire FinQA official run lock ${path}`
  );
}

async function removeStaleOfficialRunLock(
  path: string
): Promise<boolean> {
  let record: unknown;

  try {
    record = JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return false;
  }

  if (
    !isRecord(record) ||
    typeof record.pid !== "number" ||
    !Number.isSafeInteger(record.pid) ||
    record.pid <= 0 ||
    record.hostname !== hostname()
  ) {
    return false;
  }

  try {
    process.kill(record.pid, 0);
    return false;
  } catch (error) {
    if (!hasErrorCode(error, "ESRCH")) {
      return false;
    }
  }

  try {
    await unlink(path);
    return true;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return true;
    }
    throw error;
  }
}

async function atomicPublishNewFile(
  outputPath: string,
  stagingPath: string,
  contents: string
): Promise<void> {
  await mkdir(dirname(outputPath), { recursive: true });
  const handle = await open(stagingPath, "wx", 0o600);

  try {
    await handle.writeFile(contents, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }

  try {
    await link(stagingPath, outputPath);
  } finally {
    await rm(stagingPath, { force: true });
  }
}

function repositoryRelativePath(
  repositoryRoot: string,
  path: string,
  label: string
): string {
  const relativePath = relative(
    repositoryRoot,
    resolve(path)
  );

  if (
    relativePath.length === 0 ||
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error(
      `FinQA official ${label} must be a file inside the repository`
    );
  }

  return relativePath.split(sep).join("/");
}

async function loadCodexAuthenticationSeed(
  path: string
): Promise<Uint8Array> {
  const handle = await open(
    resolve(path),
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW
  );
  let bytes: Buffer;

  try {
    const metadata = await handle.stat();

    if (
      !metadata.isFile() ||
      metadata.size <= 0 ||
      metadata.size > 1_048_576
    ) {
      throw new Error(
        "Codex authentication input must be a non-empty regular file no larger than 1 MiB"
      );
    }

    if ((metadata.mode & 0o077) !== 0) {
      throw new Error(
        "Codex authentication input must not be group- or world-accessible"
      );
    }

    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  let parsed: unknown;

  try {
    parsed = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch (error) {
    throw new Error(
      "Codex authentication input is not valid JSON",
      { cause: error }
    );
  }

  if (!isRecord(parsed)) {
    throw new Error(
      "Codex authentication input must contain a JSON object"
    );
  }

  return Uint8Array.from(bytes);
}

async function fileSha256(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

async function resolveExecutable(command: string): Promise<string> {
  const candidate =
    command.includes("/") || isAbsolute(command)
      ? resolve(command)
      : (
          await execFileAsync("/usr/bin/which", [command], {
            encoding: "utf8"
          })
        ).stdout.trim().split(/\r?\n/u)[0];

  if (candidate === undefined || candidate.length === 0) {
    throw new Error(
      `Unable to resolve Codex CLI executable ${command}`
    );
  }

  return realpath(candidate);
}

function hasErrorCode(
  error: unknown,
  code: string
): error is Error & { readonly code: string } {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === code
  );
}

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function failureCode(message: string): string {
  if (/disallowed tool item/u.test(message)) {
    return "disallowed-tool-event";
  }

  if (/timeout|timed out|exceeded the \d+ ms/u.test(message)) {
    return "timeout";
  }

  if (/invalid JSON|Zod|case IDs differ|parse/u.test(message)) {
    return "invalid-model-output";
  }

  return "generation-failure";
}

function countFailureCases(
  batches: readonly FinQaOfficialGenerationBatch[]
): number {
  return batches.reduce(
    (count, batch) =>
      count + (batch.failure === null ? 0 : batch.caseIds.length),
    0
  );
}

function roundDuration(value: number): number {
  return Math.round(Math.max(0, value) * 1_000) / 1_000;
}
