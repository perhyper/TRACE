import { describe, expect, it } from "vitest";
import { retrieval, scoreReviews, sampleIds } from "../scripts/benchmark-findver.js";
import { indexEvidence, missingNumbers } from "../src/research/evidence-ranking.js";

const passages = [
  { id: 1, context: "Cash used in operations amounted to $4,500." },
  { id: 0, context: "There was no new borrowing." },
  { id: 2, context: "The proceeds totaled $8,500." }
];
const packets = [{ id: "c", statement: "Cash used in operations was 4500", passages }];
const labels = [{
  example_id: "c", statement: "Cash used in operations was 4500", subset: "ie" as const,
  split: "testmini" as const, report: "issuer.json", entailment_label: true, relevant_context: [1]
}];
const decision = { id: "c", verdict: "supported", reason: "Direct cash flow disclosure", citations: [1] };

describe("FinDVer review and evidence search", () => {
  it("ranks only text with matching tokens and normalizes thousands", () => {
    const rank = indexEvidence(passages);
    expect(rank("operating cash 4500")[0]?.id).toBe(1);
    expect(rank("earnings")).toEqual([]);
    expect(missingNumbers("4,500 at 26%", ["4500"])).toEqual(["26"]);
    expect(rank("cash", "overlap")).toHaveLength(1);
  });

  it("scores distinct context ids and distinguishes partial recovery", () => {
    expect(retrieval([2, 1], [1, 1, 3])).toEqual({ any: true, first: false, recall: 0.5, all: false });
    expect(retrieval([2, 1], [1, 2]).all).toBe(true);
  });

  it("keeps abstentions and errors in total-correct scores", () => {
    expect(scoreReviews(packets, labels, [decision])).toMatchObject({ correct: 1, citedAll: 1 });
    expect(scoreReviews(packets, labels, [{ ...decision, verdict: "insufficient" }]))
      .toMatchObject({ correct: 0, acceptedAccuracy: null, totalCorrectRate: 0, supportedRecall: 0 });
    const negative = labels.map((row) => ({ ...row, entailment_label: false }));
    expect(scoreReviews(packets, negative, [decision])).toMatchObject({ falseSupport: 1, supportedPrecision: 0 });
    expect(sampleIds(labels)).toEqual(sampleIds(negative));
  });

  it("rejects duplicate, missing and uncited predictions", () => {
    for (const invalid of [[], [decision, decision], [{ ...decision, id: "bogus" }],
      [{ ...decision, citations: [42] }], [{ ...decision, citations: [] }]]) {
      expect(() => scoreReviews(packets, labels, invalid)).toThrow();
    }
  });
});
