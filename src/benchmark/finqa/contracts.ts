import { z } from "zod";

const nonEmptyStringSchema = z.string().trim().min(1);

export const finQaSplitNameSchema = z.enum(["train", "dev", "test"]);

const finQaAnswerSchema = z.union([
  z.number(),
  z.enum(["yes", "no"])
]);

const finQaQuestionSchema = z
  .object({
    question: nonEmptyStringSchema,
    answer: z.string(),
    program: nonEmptyStringSchema,
    gold_inds: z.record(nonEmptyStringSchema, nonEmptyStringSchema),
    exe_ans: finQaAnswerSchema,
    tfidftopn: z.record(nonEmptyStringSchema, nonEmptyStringSchema).optional(),
    model_input: z
      .array(z.tuple([nonEmptyStringSchema, nonEmptyStringSchema]))
      .optional()
  })
  .loose();

export const finQaCaseSchema = z
  .object({
    id: nonEmptyStringSchema,
    filename: nonEmptyStringSchema,
    pre_text: z.array(z.string()),
    post_text: z.array(z.string()),
    table: z.array(z.array(z.string()).min(1)).min(1),
    qa: finQaQuestionSchema
  })
  .loose();

export const finQaDatasetSchema = z.array(finQaCaseSchema);

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);

export const finQaManifestSchema = z
  .object({
    schemaVersion: z.literal("trace.public-dataset-manifest.v1"),
    dataset: z.literal("FinQA"),
    repositoryUrl: z.url(),
    paperUrl: z.url(),
    commit: z.string().regex(/^[a-f0-9]{40}$/u),
    license: z.literal("MIT"),
    expectedReportCount: z.number().int().positive(),
    splits: z
      .array(
        z
          .object({
            name: finQaSplitNameSchema,
            relativePath: z
              .string()
              .regex(/^dataset\/(?:train|dev|test)\.json$/u),
            sha256: sha256Schema,
            expectedCaseCount: z.number().int().positive()
          })
          .strict()
      )
      .length(3)
  })
  .strict()
  .superRefine((manifest, context) => {
    const splitNames = new Set(manifest.splits.map((split) => split.name));

    if (splitNames.size !== manifest.splits.length) {
      context.addIssue({
        code: "custom",
        path: ["splits"],
        message: "FinQA manifest split names must be unique"
      });
    }
  });

export type FinQaAnswer = z.infer<typeof finQaAnswerSchema>;
export type FinQaCase = z.infer<typeof finQaCaseSchema>;
export type FinQaManifest = z.infer<typeof finQaManifestSchema>;
export type FinQaSplitName = z.infer<typeof finQaSplitNameSchema>;

export interface FinQaLoadedCase {
  readonly split: FinQaSplitName;
  readonly item: FinQaCase;
}

export function parseFinQaDatasetJson(jsonText: string): FinQaCase[] {
  return finQaDatasetSchema.parse(JSON.parse(jsonText) as unknown);
}

export function parseFinQaManifestJson(jsonText: string): FinQaManifest {
  return finQaManifestSchema.parse(JSON.parse(jsonText) as unknown);
}
