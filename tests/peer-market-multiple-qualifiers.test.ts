import { describe, expect, it } from "vitest";

import {
  buildMetricAssessments,
  normalizeAdmissiblePeerMetric
} from "../src/runtime/peer-metric-normalization.js";
import type {
  PeerMarketObservation
} from "../src/runtime/peer-market-position.js";
import type {
  LocatedTargetObservation
} from "../src/runtime/peer-metric-normalization.js";

const referenceDate = "2026-03-20";
const publishedDate = "2026-03-21";

describe("peer market-multiple comparison definitions", () => {
  it("assigns distinct comparison groups to forward and trailing multiples", () => {
    const forward = normalizeAdmissiblePeerMetric(
      "ev-revenue-multiple",
      8,
      "x",
      "The peer traded at an 8x NTM EV/revenue multiple.",
      { instantDate: referenceDate }
    );
    const trailing = normalizeAdmissiblePeerMetric(
      "ev-revenue-multiple",
      6,
      "x",
      "The peer traded at a 6x LTM EV/revenue multiple.",
      { instantDate: referenceDate }
    );

    expect(forward?.comparisonQualifier).toBe("forward-multiple");
    expect(trailing?.comparisonQualifier).toBe("trailing-multiple");
  });

  it("never resolves a position by pooling forward and trailing peer multiples", () => {
    const assessments = buildMetricAssessments(
      [
        peerObservation(
          "forward-peer",
          8,
          "The peer traded at an 8x forward EV/revenue multiple."
        ),
        peerObservation(
          "trailing-peer",
          6,
          "The peer traded at a 6x trailing EV/revenue multiple."
        )
      ],
      [
        targetObservation(
          10,
          "The target traded at a 10x NTM EV/revenue multiple."
        )
      ]
    );

    expect(assessments).toHaveLength(2);
    expect(
      assessments.map((assessment) => assessment.comparisonQualifier)
    ).toEqual(["forward-multiple", "trailing-multiple"]);
    expect(
      assessments.every(
        (assessment) => assessment.position === "position-unresolved"
      )
    ).toBe(true);
  });

  it("keeps definition-free multiples unresolved even with two independent sources", () => {
    const assessments = buildMetricAssessments(
      [
        peerObservation(
          "peer-a",
          6,
          "The peer traded at a 6x EV/revenue multiple."
        ),
        peerObservation(
          "peer-b",
          8,
          "The peer traded at an 8x EV/revenue multiple."
        )
      ],
      [
        targetObservation(
          10,
          "The target traded at a 10x EV/revenue multiple."
        )
      ]
    );

    expect(assessments).toHaveLength(1);
    expect(assessments[0]).toMatchObject({
      sourceCount: 2,
      position: "position-unresolved"
    });
    expect(assessments[0]?.comparisonQualifier).toBeUndefined();
  });

  it("still resolves a position within one explicit forward definition", () => {
    const assessments = buildMetricAssessments(
      [
        peerObservation(
          "peer-a",
          6,
          "The peer traded at a 6x forward EV/revenue multiple."
        ),
        peerObservation(
          "peer-b",
          8,
          "The peer traded at an 8x NTM EV/revenue multiple."
        )
      ],
      [
        targetObservation(
          10,
          "The target traded at a 10x next twelve months EV/revenue multiple."
        )
      ]
    );

    expect(assessments).toHaveLength(1);
    expect(assessments[0]).toMatchObject({
      comparisonQualifier: "forward-multiple",
      sourceCount: 2,
      position: "above-observed-range"
    });
  });
});

function peerObservation(
  id: string,
  value: number,
  statement: string
): PeerMarketObservation {
  const normalized = normalizeAdmissiblePeerMetric(
    "ev-revenue-multiple",
    value,
    "x",
    statement,
    { instantDate: referenceDate }
  );

  if (normalized === undefined) {
    throw new Error("Expected an admissible peer multiple");
  }

  return {
    basis: normalized.basis,
    metric: "ev-revenue-multiple",
    subjectRole: "peer",
    value,
    unit: "x",
    normalizedValue: normalized.normalizedValue,
    normalizedUnit: normalized.normalizedUnit,
    ...(normalized.comparisonQualifier === undefined
      ? {}
      : { comparisonQualifier: normalized.comparisonQualifier }),
    evidenceId: `evidence-${id}`,
    factId: `fact-${id}`,
    sourceKey: `source-${id}`,
    publishedDate,
    referenceDate
  };
}

function targetObservation(
  value: number,
  statement: string
): LocatedTargetObservation {
  const normalized = normalizeAdmissiblePeerMetric(
    "ev-revenue-multiple",
    value,
    "x",
    statement,
    { instantDate: referenceDate }
  );

  if (normalized === undefined) {
    throw new Error("Expected an admissible target multiple");
  }

  return {
    metric: "ev-revenue-multiple",
    value,
    unit: "x",
    normalizedValue: normalized.normalizedValue,
    normalizedUnit: normalized.normalizedUnit,
    ...(normalized.comparisonQualifier === undefined
      ? {}
      : { comparisonQualifier: normalized.comparisonQualifier }),
    evidenceId: "evidence-target",
    factId: "fact-target",
    publishedDate,
    referenceDate
  };
}
