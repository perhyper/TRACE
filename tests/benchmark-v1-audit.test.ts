import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  aggregateBenchmarkScores,
  renderBenchmarkAggregateCsv,
  renderBenchmarkAggregateMarkdown,
  type BenchmarkAggregateCaseResult
} from "../src/benchmark/aggregation.js";
import { compileBenchmarkCases } from "../src/benchmark/compiler.js";
import {
  benchmarkCaseScoreOutputSchema,
  benchmarkPerClaimScoreOutputSchema,
  benchmarkScorerInputSchema,
  type BenchmarkClaimScore
} from "../src/benchmark/contracts.js";

function scoredClaims(claims: BenchmarkClaimScore[]) {
  return claims.filter((claim) => claim.denominatorIncluded).map((claim) => JSON.stringify({
    kind: claim.kind,
    statement: claim.emittedStatement,
    value: claim.emittedValue,
    unit: claim.emittedUnit,
    period: claim.emittedPeriod,
    citations: claim.citationScores.map(({ evidenceId, factId }) => [evidenceId, factId]),
    expected: claim.expectedClaimId,
    status: claim.supportStatus
  })).sort();
}

describe("read-only audit of stored v1 results", () => {
  it.each([
    { partition: "locked-test", runId: "run-locked-test-v1", supported: 15, unmatched: 33, failedMatch: 5, omitted: 18 },
    { partition: "development", runId: "run-dev-generalization-v1", supported: 17, unmatched: 37, failedMatch: 2, omitted: 19 }
  ] as const)("checks the identical denominators and aggregates in $partition", async (run) => {
    const { partition, runId } = run;
    const root = `eval/benchmark/runs/${partition}/${runId}`;
    const cases = await compileBenchmarkCases({ partitions: [partition] });
    expect(cases).toHaveLength(6);
    const caseResults: BenchmarkAggregateCaseResult[] = [];
    const traceClaims: BenchmarkClaimScore[] = [];
    for (const compiledCase of cases) {
      let reference: string[] | undefined;
      for (const runner of ["trace-full", "baseline-a", "baseline-b"]) {
        const base = `${root}/${runner}/${compiledCase.caseId}`;
        const read = async (file: string): Promise<unknown> =>
          JSON.parse(await readFile(`${base}/${file}.json`, "utf8"));
        const { claims } = benchmarkPerClaimScoreOutputSchema.parse(await read("per-claim-score"));
        const { runnerOutput } = benchmarkScorerInputSchema.parse(await read("normalized-scorer-input"));
        const caseScore = benchmarkCaseScoreOutputSchema.parse(await read("case-score"));
        caseResults.push({ compiledCase, runnerOutput, caseScore });
        if (runner === "trace-full") {
          traceClaims.push(...claims);
          reference = scoredClaims(claims);
        } else {
          expect(scoredClaims(claims)).toEqual(reference);
          expect(runnerOutput.normalized.route.status).toBe("omitted");
          expect(runnerOutput.normalized.abstentions).toEqual([]);
        }
      }
    }
    const included = traceClaims.filter((claim) => claim.denominatorIncluded);
    expect(included).toHaveLength(run.supported + run.unmatched + run.failedMatch);
    expect(included.filter((claim) => claim.supportStatus === "supported")).toHaveLength(run.supported);
    const unsupported = included.filter((claim) => claim.supportStatus === "unsupported");
    expect(unsupported.filter((claim) => !claim.expectedClaimId)).toHaveLength(run.unmatched);
    expect(unsupported.filter((claim) => claim.expectedClaimId)).toHaveLength(run.failedMatch);
    expect(traceClaims.filter((claim) =>
      claim.kind === "binary" && claim.supportStatus === "not-emitted")).toHaveLength(run.omitted);
    const aggregate = aggregateBenchmarkScores({ partition, runId, caseResults });
    const stored = (extension: string) => readFile(`${root}/aggregate-score.${extension}`, "utf8");
    expect(JSON.stringify(aggregate, null, 2) + "\n").toBe(await stored("json"));
    expect(renderBenchmarkAggregateCsv(aggregate)).toBe(await stored("csv"));
    expect(renderBenchmarkAggregateMarkdown(aggregate)).toBe(await stored("md"));
  });
});
