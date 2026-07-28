import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { z } from "zod";

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const commitSchema = z.string().regex(/^[a-f0-9]{40}$/u);
const nonEmptyStringSchema = z.string().trim().min(1);

export const finQaOfficialPreregistrationSchema = z
  .object({
    schemaVersion: z.literal(
      "trace.finqa-official-preregistration.v1"
    ),
    benchmarkId: nonEmptyStringSchema,
    status: z.literal("preregistered-before-generation"),
    authority: z.literal("internal-official-supporting-track"),
    dataset: z
      .object({
        name: z.literal("FinQA"),
        repositoryCommit: commitSchema,
        manifestPath: nonEmptyStringSchema,
        manifestSha256: sha256Schema,
        testSha256: sha256Schema,
        sourceSplit: z.literal("test"),
        publicLabelsAvailableUpstream: z.literal(true),
        modelTrainingContaminationUnknown: z.literal(true)
      })
      .strict(),
    sampling: z
      .object({
        method: z.literal(
          "label-integrity-filter-then-salted-report-and-case-order-excluding-prior-reports-v1"
        ),
        labelIntegrityVersion: z.literal(
          "trace.finqa-official-label-integrity.v1"
        ),
        salt: nonEmptyStringSchema,
        requestedCaseCount: z.number().int().positive(),
        expectedUniqueReportCount: z.number().int().positive(),
        expectedCompanyClusterCount: z.number().int().positive(),
        clusterKey: z.literal("first-filename-path-segment"),
        labelIntegrityAudit: z
          .object({
            auditedCaseCount: z.number().int().positive(),
            eligibleCaseCount: z.number().int().positive(),
            excludedCaseCount: z.number().int().nonnegative(),
            reasonCounts: z
              .object({
                consistent: z.number().int().nonnegative(),
                blankHumanAnswer: z.number().int().nonnegative(),
                unsupportedHumanAnswerFormat: z
                  .number()
                  .int()
                  .nonnegative(),
                answerTypeMismatch: z.number().int().nonnegative(),
                humanExecutionLabelMismatch: z
                  .number()
                  .int()
                  .nonnegative()
              })
              .strict()
          })
          .strict(),
        excludedPilotArtifactPath: nonEmptyStringSchema,
        excludedPilotArtifactSha256: sha256Schema,
        excludeWholePriorReports: z.literal(true),
        caseIds: z.array(nonEmptyStringSchema).min(1)
      })
      .strict(),
    generation: z
      .object({
        model: nonEmptyStringSchema,
        modelSnapshotPinned: z.literal(false),
        codexCliVersion: nonEmptyStringSchema,
        codexBinarySha256: sha256Schema,
        reasoningEffort: z.enum(["low", "medium", "high", "xhigh"]),
        batchSize: z.literal(1),
        casePairConcurrency: z.number().int().positive().max(4),
        timeoutMsPerCall: z.literal(180_000),
        retryPolicy: z.literal("none-intention-to-treat"),
        armLaunchPolicy: z.literal(
          "direct-and-structured-concurrently-per-case"
        ),
        toolPolicy: z.literal(
          "prompt-prohibited-and-event-trace-fail-closed"
        ),
        sandbox: z.literal("read-only"),
        approvalPolicy: z.literal("never"),
        ephemeral: z.literal(true),
        ignoreUserConfig: z.literal(true),
        ignoreRepositoryRules: z.literal(true)
      })
      .strict(),
    technicalRerun: z
      .object({
        priorInvalidBenchmarkId: z.literal(
          "trace-internal-finqa-2026-07-28-v1"
        ),
        reason: z.literal(
          "all-v1-calls-rejected-before-model-inference"
        ),
        designChangePolicy: z.literal(
          "runtime-remediation-only-no-sample-prompt-score-hypothesis-or-threshold-change"
        ),
        schemaCompatibilityChange: z.literal(
          "remove-provider-unsupported-uniqueItems-retain-zod-uniqueness-check"
        ),
        schemaSmokePreflight: z.literal(
          "two-arm-exact-schema-before-journal-v1"
        ),
        codexHomeIsolation: z.literal(
          "per-call-ephemeral-authentication-seed-v1"
        ),
        pluginsDisabled: z.literal(true),
        alternateAuthenticationEnvironmentStripped: z.literal(true),
        childEnvironmentPolicy: z.literal(
          "minimal-noncredential-allowlist-v1"
        ),
        authenticationMutationPolicy: z.literal(
          "abort-entire-run-before-itt-scoring"
        ),
        zeroInferencePublicationPolicy: z.literal(
          "hard-stop-before-scoring"
        )
      })
      .strict()
      .optional(),
    inference: z
      .object({
        confidenceLevel: z.literal(0.95),
        bootstrapMethod: z.literal(
          "paired-company-cluster-percentile"
        ),
        bootstrapResamples: z.literal(10_000),
        bootstrapSeedSha256: sha256Schema,
        primaryProductContrast: z.literal(
          "trace-validated-minus-direct-llm-answer-utility"
        ),
        primaryCausalContrast: z.literal(
          "trace-validated-minus-structured-llm-accepted-answer-accuracy"
        ),
        higherIsBetter: z.array(nonEmptyStringSchema).min(1),
        lowerIsBetter: z.array(nonEmptyStringSchema).min(1)
      })
      .strict()
  })
  .strict()
  .superRefine((config, context) => {
    if (
      config.sampling.caseIds.length !==
      config.sampling.requestedCaseCount
    ) {
      context.addIssue({
        code: "custom",
        path: ["sampling", "caseIds"],
        message: "Registered case ID count must equal requestedCaseCount"
      });
    }

    if (
      new Set(config.sampling.caseIds).size !==
      config.sampling.caseIds.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["sampling", "caseIds"],
        message: "Registered case IDs must be unique"
      });
    }

    const audit = config.sampling.labelIntegrityAudit;
    const reasonTotal = Object.values(audit.reasonCounts).reduce(
      (total, count) => total + count,
      0
    );

    if (
      reasonTotal !== audit.auditedCaseCount ||
      audit.reasonCounts.consistent !== audit.eligibleCaseCount ||
      audit.excludedCaseCount !==
        audit.auditedCaseCount - audit.eligibleCaseCount
    ) {
      context.addIssue({
        code: "custom",
        path: ["sampling", "labelIntegrityAudit"],
        message:
          "Registered label-integrity audit counts must be internally consistent"
      });
    }
  });

export type FinQaOfficialPreregistration = z.infer<
  typeof finQaOfficialPreregistrationSchema
>;

export interface LoadedFinQaOfficialPreregistration {
  readonly config: FinQaOfficialPreregistration;
  readonly jsonText: string;
  readonly sha256: string;
}

export async function loadFinQaOfficialPreregistration(
  path: string
): Promise<LoadedFinQaOfficialPreregistration> {
  const jsonText = await readFile(path, "utf8");
  let value: unknown;

  try {
    value = JSON.parse(jsonText) as unknown;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown JSON parse error";

    throw new Error(
      `Invalid FinQA official preregistration JSON: ${message}`
    );
  }

  return {
    config: finQaOfficialPreregistrationSchema.parse(value),
    jsonText,
    sha256: createHash("sha256").update(jsonText).digest("hex")
  };
}

export async function assertFileSha256(
  path: string,
  expectedSha256: string,
  label: string
): Promise<void> {
  const bytes = await readFile(path);
  const actualSha256 = createHash("sha256").update(bytes).digest("hex");

  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `${label} SHA-256 mismatch: expected ${expectedSha256}, received ${actualSha256}`
    );
  }
}
