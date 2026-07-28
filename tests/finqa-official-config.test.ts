import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  finQaOfficialPreregistrationSchema,
  loadFinQaOfficialPreregistration
} from "../src/benchmark/finqa/official-config.js";

const repositoryRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  ".."
);
const frozenConfigPath = join(
  repositoryRoot,
  "eval/benchmark/official-v2/finqa-config-v2.json"
);

describe("FinQA official preregistration", () => {
  it("reports an exact case-ID count error at sampling.caseIds for an otherwise-valid config", () => {
    const validConfig = validPreregistration();

    expect(
      finQaOfficialPreregistrationSchema.safeParse(validConfig).success
    ).toBe(true);

    const result = finQaOfficialPreregistrationSchema.safeParse({
      ...validConfig,
      sampling: {
        ...validConfig.sampling,
        caseIds: ["case-one"]
      }
    });

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error("Expected the exact case-ID lock to be rejected");
    }

    expect(result.error.issues).toEqual([
      expect.objectContaining({
        code: "custom",
        path: ["sampling", "caseIds"],
        message:
          "Registered case ID count must equal requestedCaseCount"
      })
    ]);
  });

  it("loads the frozen v2 config with the registered label, binary, and inference locks", async () => {
    const loaded =
      await loadFinQaOfficialPreregistration(frozenConfigPath);
    const { config } = loaded;

    expect(config.sampling).toMatchObject({
      method:
        "label-integrity-filter-then-salted-report-and-case-order-excluding-prior-reports-v1",
      labelIntegrityVersion:
        "trace.finqa-official-label-integrity.v1",
      salt: "trace-finqa-official-v3-2026-07-28",
      requestedCaseCount: 120,
      expectedUniqueReportCount: 120,
      expectedCompanyClusterCount: 66,
      labelIntegrityAudit: {
        auditedCaseCount: 1147,
        eligibleCaseCount: 1004,
        excludedCaseCount: 143,
        reasonCounts: {
          consistent: 1004,
          blankHumanAnswer: 14,
          unsupportedHumanAnswerFormat: 5,
          answerTypeMismatch: 2,
          humanExecutionLabelMismatch: 122
        }
      }
    });
    expect(config.generation).toMatchObject({
      codexCliVersion: "codex-cli 0.142.5",
      codexBinarySha256:
        "0d9a9da26e49e62b2c36f11229920287fc05576e77140ec63621ef6fdb2ddcd1"
    });
    expect(config.technicalRerun).toEqual({
      priorInvalidBenchmarkId:
        "trace-internal-finqa-2026-07-28-v1",
      reason: "all-v1-calls-rejected-before-model-inference",
      designChangePolicy:
        "runtime-remediation-only-no-sample-prompt-score-hypothesis-or-threshold-change",
      schemaCompatibilityChange:
        "remove-provider-unsupported-uniqueItems-retain-zod-uniqueness-check",
      schemaSmokePreflight:
        "two-arm-exact-schema-before-journal-v1",
      codexHomeIsolation:
        "per-call-ephemeral-authentication-seed-v1",
      pluginsDisabled: true,
      alternateAuthenticationEnvironmentStripped: true,
      childEnvironmentPolicy:
        "minimal-noncredential-allowlist-v1",
      authenticationMutationPolicy:
        "abort-entire-run-before-itt-scoring",
      zeroInferencePublicationPolicy:
        "hard-stop-before-scoring"
    });
    expect(config.inference.bootstrapSeedSha256).toBe(
      "0b85cde3a64dbaf27d2b263f580fd5641318ed7d467624cdbe0db9925eddf37b"
    );
    expect(config.sampling.caseIds).toHaveLength(120);
    expect(new Set(config.sampling.caseIds).size).toBe(120);

    const configText = await readFile(frozenConfigPath, "utf8");

    expect(loaded.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(loaded.jsonText).toBe(configText);
  });
});

function validPreregistration() {
  return {
    schemaVersion: "trace.finqa-official-preregistration.v1",
    benchmarkId: "test",
    status: "preregistered-before-generation",
    authority: "internal-official-supporting-track",
    dataset: {
      name: "FinQA",
      repositoryCommit: "a".repeat(40),
      manifestPath: "manifest.json",
      manifestSha256: "b".repeat(64),
      testSha256: "c".repeat(64),
      sourceSplit: "test",
      publicLabelsAvailableUpstream: true,
      modelTrainingContaminationUnknown: true
    },
    sampling: {
      method:
        "label-integrity-filter-then-salted-report-and-case-order-excluding-prior-reports-v1",
      labelIntegrityVersion:
        "trace.finqa-official-label-integrity.v1",
      salt: "salt",
      requestedCaseCount: 2,
      expectedUniqueReportCount: 2,
      expectedCompanyClusterCount: 2,
      clusterKey: "first-filename-path-segment",
      labelIntegrityAudit: {
        auditedCaseCount: 7,
        eligibleCaseCount: 2,
        excludedCaseCount: 5,
        reasonCounts: {
          consistent: 2,
          blankHumanAnswer: 1,
          unsupportedHumanAnswerFormat: 1,
          answerTypeMismatch: 1,
          humanExecutionLabelMismatch: 2
        }
      },
      excludedPilotArtifactPath: "pilot.json",
      excludedPilotArtifactSha256: "d".repeat(64),
      excludeWholePriorReports: true,
      caseIds: ["case-one", "case-two"]
    },
    generation: {
      model: "test-model",
      modelSnapshotPinned: false,
      codexCliVersion: "codex-cli test",
      codexBinarySha256: "e".repeat(64),
      reasoningEffort: "medium",
      batchSize: 1,
      casePairConcurrency: 2,
      timeoutMsPerCall: 180000,
      retryPolicy: "none-intention-to-treat",
      armLaunchPolicy:
        "direct-and-structured-concurrently-per-case",
      toolPolicy:
        "prompt-prohibited-and-event-trace-fail-closed",
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      ignoreUserConfig: true,
      ignoreRepositoryRules: true
    },
    inference: {
      confidenceLevel: 0.95,
      bootstrapMethod: "paired-company-cluster-percentile",
      bootstrapResamples: 10000,
      bootstrapSeedSha256: "f".repeat(64),
      primaryProductContrast:
        "trace-validated-minus-direct-llm-answer-utility",
      primaryCausalContrast:
        "trace-validated-minus-structured-llm-accepted-answer-accuracy",
      higherIsBetter: ["answerUtility"],
      lowerIsBetter: ["brierScore"]
    }
  };
}
