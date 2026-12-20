import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { composeActiveAnswer } from "../src/answers/answer.js";
import {
  loadEvidenceBundleFromJsonFile,
  normalizeEvidenceBundle
} from "../src/providers/evidence-bundle.js";
import {
  collectTraceMissingInformation
} from "../src/research/trace-runtime.js";
import { runTraceAnalyzer } from "../src/runtime/analyzer.js";

const revolutFixturePath = fileURLToPath(
  new URL(
    "../fixtures/evidence/revolut-2025-evidence-bundle.json",
    import.meta.url
  )
);

describe("current-date Revolut transaction policy", () => {
  it("keeps the 2025-11-24 headline out of a 2026-07-30 valuation and opens cohort research", async () => {
    const historicalBundle =
      await loadEvidenceBundleFromJsonFile(revolutFixturePath);
    const analysis = runTraceAnalyzer(
      normalizeEvidenceBundle({
        ...historicalBundle,
        measurementDate: "2026-07-30"
      })
    );
    const answer = composeActiveAnswer(analysis);

    expect(analysis.route).toMatchObject({
      status: "selected",
      selectedRoute: "financial-services"
    });
    expect(analysis.valuation.headlineValuation).toMatchObject({
      status: "abstained",
      abstention: {
        reasonCode: "stale-secondary-transaction-not-input"
      }
    });
    expect(
      collectTraceMissingInformation(analysis).map(
        (missing) => missing.id
      )
    ).toContain("missing-peer-cohort-prior");
    expect(answer.conclusions[0]).toMatchObject({
      support: "qualitative",
      field: "headline-valuation"
    });
  });
});
