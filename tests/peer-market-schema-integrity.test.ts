import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  activeAnswerSchema,
  peerMarketPositionSchema,
  reportSchema
} from "../src/domain/schemas.js";

const reportArtifactUrl = new URL(
  "../eval/revolut-first-slice/report.json",
  import.meta.url
);
const answerArtifactUrl = new URL(
  "../eval/revolut-first-slice/active-answer.json",
  import.meta.url
);

describe("peer market-position schema integrity", () => {
  it("rejects a resolved position whose target metric does not match", () => {
    const assessment = validAssessment();
    const metricAssessment = assessment.metricAssessments[0];

    if (metricAssessment === undefined) {
      throw new Error("Expected a metric assessment");
    }

    const result = peerMarketPositionSchema.safeParse({
      ...assessment,
      metricAssessments: [
        {
          ...metricAssessment,
          target: {
            ...metricAssessment.target,
            metric: "ev-arr-multiple"
          }
        }
      ]
    });

    expect(result.success).toBe(false);

    if (result.success) {
      throw new Error("Expected target metric mismatch to fail");
    }

    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: [
          "metricAssessments",
          0,
          "target",
          "metric"
        ],
        message:
          "Peer target metric must equal the metric assessment metric"
      })
    );
  });

  it("rejects a resolved definition-sensitive multiple without a qualifier", () => {
    const assessment = validAssessment();
    const observations = assessment.observations.map((observation) => {
      const {
        comparisonQualifier,
        ...observationWithoutQualifier
      } = observation;

      void comparisonQualifier;
      return observationWithoutQualifier;
    });
    const metricAssessment = assessment.metricAssessments[0];

    if (metricAssessment === undefined) {
      throw new Error("Expected a metric assessment");
    }

    const {
      comparisonQualifier: assessmentQualifier,
      target,
      ...assessmentWithoutQualifier
    } = metricAssessment;
    const {
      comparisonQualifier: targetQualifier,
      ...targetWithoutQualifier
    } = target;

    void assessmentQualifier;
    void targetQualifier;
    const result = peerMarketPositionSchema.safeParse({
      ...assessment,
      observations,
      metricAssessments: [
        {
          ...assessmentWithoutQualifier,
          target: targetWithoutQualifier
        }
      ]
    });

    expect(result.success).toBe(false);

    if (result.success) {
      throw new Error("Expected unqualified resolved multiple to fail");
    }

    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: ["metricAssessments", 0, "position"]
      })
    );
  });

  it("accepts a resolved multiple at the 366-day comparability boundary", () => {
    const assessment = validAssessment();

    expect(
      peerMarketPositionSchema.safeParse({
        ...assessment,
        observations: assessment.observations.map((observation) => ({
          ...observation,
          referenceDate: "2025-03-19"
        }))
      }).success
    ).toBe(true);
  });

  it("rejects a resolved multiple outside the 366-day comparability window", () => {
    const assessment = validAssessment();
    const result = peerMarketPositionSchema.safeParse({
      ...assessment,
      observations: assessment.observations.map((observation) => ({
        ...observation,
        referenceDate: "2025-03-18"
      }))
    });

    expect(result.success).toBe(false);

    if (result.success) {
      throw new Error("Expected stale peer comparison to fail");
    }

    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: ["metricAssessments", 0, "position"]
      })
    );
  });

  it("accepts a resolved same-metric, qualified, date-compatible position", () => {
    expect(
      peerMarketPositionSchema.parse(validAssessment())
    ).toMatchObject({
      metricAssessments: [
        {
          metric: "ev-revenue-multiple",
          comparisonQualifier: "forward-multiple",
          position: "above-observed-range"
        }
      ]
    });
  });

  it("rejects an observation relabelled to a noncanonical basis", () => {
    const assessment = validAssessment();
    const result = peerMarketPositionSchema.safeParse({
      ...assessment,
      observations: assessment.observations.map(
        (observation, index) =>
          index === 0
            ? {
                ...observation,
                basis: "operating-performance"
              }
            : observation
      )
    });

    expect(result.success).toBe(false);

    if (result.success) {
      throw new Error("Expected relabelled observation to fail");
    }

    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: ["observations", 0, "basis"],
        message:
          "Peer observation basis must match the metric's canonical comparison basis"
      })
    );
  });

  it("rejects a metric assessment relabelled to a noncanonical basis", () => {
    const assessment = validAssessment();
    const result = peerMarketPositionSchema.safeParse({
      ...assessment,
      metricAssessments: assessment.metricAssessments.map(
        (metricAssessment) => ({
          ...metricAssessment,
          basis: "operating-performance"
        })
      )
    });

    expect(result.success).toBe(false);

    if (result.success) {
      throw new Error("Expected relabelled assessment to fail");
    }

    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: ["metricAssessments", 0, "basis"],
        message:
          "Peer metric-assessment basis must match the metric's canonical comparison basis"
      })
    );
  });

  it("rejects a relabelled-basis report even when its peer warning and gaps are removed", () => {
    const report = loadReportArtifact();
    const findings = report.review.findings.map((finding) =>
      finding.id === "review-peer-market-position"
        ? {
            ...finding,
            severity: "pass" as const,
            missingInformation: []
          }
        : finding
    );
    const result = reportSchema.safeParse({
      ...report,
      peerMarketPosition: forgedSufficientAssessment(),
      review: {
        ...report.review,
        status: reviewStatusForFindings(findings),
        findings
      },
      sections: {
        ...report.sections,
        missingInformation:
          report.sections.missingInformation.filter(
            (missing) =>
              missing.id !== "missing-peer-market-position"
          )
      }
    });

    expect(result.success).toBe(false);

    if (result.success) {
      throw new Error("Expected relabelled report to fail");
    }

    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: [
          "peerMarketPosition",
          "observations",
          2,
          "basis"
        ]
      })
    );
  });

  it("rejects a relabelled-basis answer even when its peer warning and gap are removed", () => {
    const answer = loadAnswerArtifact();
    const result = activeAnswerSchema.safeParse({
      ...answer,
      peerMarketPosition: forgedSufficientAssessment(),
      unresolvedValidationWarnings:
        answer.unresolvedValidationWarnings.filter(
          (warning) =>
            warning.findingId !== "review-peer-market-position"
        ),
      missingInformation: answer.missingInformation.filter(
        (missing) =>
          missing.id !== "missing-peer-market-position"
      )
    });

    expect(result.success).toBe(false);

    if (result.success) {
      throw new Error("Expected relabelled answer to fail");
    }

    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: [
          "peerMarketPosition",
          "observations",
          2,
          "basis"
        ]
      })
    );
  });

  it("requires the peer warning and section gap in an unresolved report", () => {
    const report = loadReportArtifact();
    const withoutPeerFinding = {
      ...report,
      review: {
        ...report.review,
        findings: report.review.findings.filter(
          (finding) =>
            finding.id !== "review-peer-market-position"
        )
      }
    };
    const withoutSectionGap = {
      ...report,
      sections: {
        ...report.sections,
        missingInformation:
          report.sections.missingInformation.filter(
            (missing) =>
              missing.id !== "missing-peer-market-position"
          )
      }
    };

    expect(reportSchema.safeParse(withoutPeerFinding).success).toBe(
      false
    );
    expect(reportSchema.safeParse(withoutSectionGap).success).toBe(
      false
    );
  });

  it("rejects a report review status that hides warning findings", () => {
    const report = loadReportArtifact();
    const result = reportSchema.safeParse({
      ...report,
      review: {
        ...report.review,
        status: "passed"
      }
    });

    expect(result.success).toBe(false);

    if (result.success) {
      throw new Error("Expected inconsistent review status to fail");
    }

    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: ["review", "status"],
        message:
          "Report review status must be derived from finding severities"
      })
    );
  });

  it("requires both the peer warning and top-level gap in an unresolved answer", () => {
    const answer = loadAnswerArtifact();
    const withoutPeerWarning = {
      ...answer,
      unresolvedValidationWarnings:
        answer.unresolvedValidationWarnings.filter(
          (warning) =>
            warning.findingId !== "review-peer-market-position"
        )
    };
    const withoutTopLevelGap = {
      ...answer,
      missingInformation: answer.missingInformation.filter(
        (missing) =>
          missing.id !== "missing-peer-market-position"
      )
    };

    expect(
      activeAnswerSchema.safeParse(withoutPeerWarning).success
    ).toBe(false);
    expect(
      activeAnswerSchema.safeParse(withoutTopLevelGap).success
    ).toBe(false);
  });

  it("accepts generated report and answer artifacts with consistent peer gaps", () => {
    expect(loadReportArtifact().schemaVersion).toBe(
      "trace.report.v2"
    );
    expect(loadAnswerArtifact().schemaVersion).toBe(
      "trace.answer.v2"
    );
  });
});

function loadReportArtifact() {
  return reportSchema.parse(
    JSON.parse(readFileSync(reportArtifactUrl, "utf8"))
  );
}

function loadAnswerArtifact() {
  return activeAnswerSchema.parse(
    JSON.parse(readFileSync(answerArtifactUrl, "utf8"))
  );
}

function validAssessment() {
  return {
    status: "insufficient" as const,
    route: "software-saas" as const,
    sourceCount: 2,
    basisCount: 1,
    coveredBases: ["market-multiple" as const],
    missingBases: [
      "operating-performance" as const,
      "valuation-transaction" as const
    ],
    evidenceIds: ["peer-a", "peer-b"],
    observations: [
      {
        basis: "market-multiple" as const,
        metric: "ev-revenue-multiple" as const,
        subjectRole: "peer" as const,
        value: 6,
        unit: "x",
        normalizedValue: 6,
        normalizedUnit: "x",
        comparisonQualifier: "forward-multiple",
        evidenceId: "peer-a",
        factId: "peer-a-multiple",
        sourceKey: "source-a",
        publishedDate: "2025-03-21",
        referenceDate: "2025-03-20"
      },
      {
        basis: "market-multiple" as const,
        metric: "ev-revenue-multiple" as const,
        subjectRole: "peer" as const,
        value: 8,
        unit: "x",
        normalizedValue: 8,
        normalizedUnit: "x",
        comparisonQualifier: "forward-multiple",
        evidenceId: "peer-b",
        factId: "peer-b-multiple",
        sourceKey: "source-b",
        publishedDate: "2025-03-22",
        referenceDate: "2025-03-20"
      }
    ],
    metricAssessments: [
      {
        basis: "market-multiple" as const,
        metric: "ev-revenue-multiple" as const,
        normalizedUnit: "x",
        comparisonQualifier: "forward-multiple",
        observedRange: {
          low: 6,
          high: 8
        },
        observationCount: 2,
        sourceCount: 2,
        evidenceIds: ["peer-a", "peer-b"],
        factIds: ["peer-a-multiple", "peer-b-multiple"],
        target: {
          metric: "ev-revenue-multiple" as const,
          value: 10,
          unit: "x",
          normalizedValue: 10,
          normalizedUnit: "x",
          comparisonQualifier: "forward-multiple",
          evidenceIds: ["target"],
          factIds: ["target-multiple"],
          referenceDate: "2026-03-20"
        },
        position: "above-observed-range" as const
      }
    ],
    rationale:
      "Two same-definition peer sources support the comparison."
  };
}

function forgedSufficientAssessment() {
  const assessment = validAssessment();
  const relabelledObservation = {
    ...assessment.observations[0],
    basis: "operating-performance" as const,
    value: 7,
    normalizedValue: 7,
    evidenceId: "peer-c",
    factId: "peer-c-multiple",
    sourceKey: "source-c"
  };

  return {
    ...assessment,
    status: "sufficient" as const,
    sourceCount: 3,
    basisCount: 2,
    coveredBases: [
      "operating-performance" as const,
      "market-multiple" as const
    ],
    missingBases: ["valuation-transaction" as const],
    evidenceIds: ["peer-a", "peer-b", "peer-c"],
    observations: [
      ...assessment.observations,
      relabelledObservation
    ],
    metricAssessments: [
      ...assessment.metricAssessments,
      {
        basis: "operating-performance" as const,
        metric: "ev-revenue-multiple" as const,
        normalizedUnit: "x",
        comparisonQualifier: "forward-multiple",
        observedRange: {
          low: 7,
          high: 7
        },
        observationCount: 1,
        sourceCount: 1,
        evidenceIds: ["peer-c"],
        factIds: ["peer-c-multiple"],
        position: "position-unresolved" as const
      }
    ],
    rationale:
      "A relabelled multiple falsely claims two comparison bases."
  };
}

function reviewStatusForFindings(
  findings: readonly {
    severity: "pass" | "warning" | "fail";
  }[]
): "passed" | "warnings" | "failed" {
  return findings.some((finding) => finding.severity === "fail")
    ? "failed"
    : findings.some((finding) => finding.severity === "warning")
      ? "warnings"
      : "passed";
}
