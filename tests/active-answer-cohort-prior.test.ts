import { describe, expect, it } from "vitest";

import { composeActiveAnswer } from "../src/answers/answer.js";
import type {
  ActiveAnswerConclusion,
  ObservedFact
} from "../src/domain/schemas.js";
import {
  evidenceBundleSchema,
  normalizeEvidenceBundle
} from "../src/providers/evidence-bundle.js";
import type {
  EvidenceBundle,
  EvidenceBundleSourceRecord,
  EvidenceLedger
} from "../src/providers/evidence-bundle.js";
import {
  buildCohortPriorConclusion,
  countEligibleLedgerCohortSources,
  countLedgerCohortValuations
} from "../src/runtime/cohort-prior.js";
import { runTraceAnalyzer } from "../src/runtime/analyzer.js";

const target = {
  legalName: "Example Cloud Ltd",
  jurisdiction: "US",
  identifiers: [
    {
      scheme: "other",
      value: "example-cloud"
    }
  ],
  identityConfidence: "resolved"
} satisfies EvidenceBundle["target"];

type RangeConclusion = Exclude<
  ActiveAnswerConclusion,
  { support: "qualitative" }
>;
type CohortConclusion = RangeConclusion & {
  readonly support: "cohort-range";
  readonly cohort: NonNullable<RangeConclusion["cohort"]>;
};

function fact(
  id: string,
  statement: string,
  overrides: Partial<ObservedFact> = {}
): ObservedFact {
  return {
    id,
    statement,
    epistemicClass: "extracted",
    value: statement,
    period: {
      instantDate: "2025-03-31"
    },
    ...overrides
  };
}

function record(
  id: string,
  facts: EvidenceBundleSourceRecord["observedFacts"],
  overrides: Partial<EvidenceBundleSourceRecord> = {}
): EvidenceBundleSourceRecord {
  return {
    id,
    sourceUrl: `https://evidence.example/${id}`,
    sourceTitle: `Source ${id}`,
    retrievedDate: "2026-07-28",
    publishedDate: "2025-05-01",
    sourceClass: "company-primary",
    epistemicClass: "extracted",
    shortExcerpt: "Example Cloud is a seed-stage SaaS software startup.",
    observedFacts: facts,
    ...overrides
  };
}

function sparseSoftwareLedger(
  measurementDate = "2026-07-28",
  additionalRecords: readonly EvidenceBundleSourceRecord[] = []
): EvidenceLedger {
  return normalizeEvidenceBundle(
    evidenceBundleSchema.parse({
      schemaVersion: "trace.evidence-bundle.v1",
      target,
      measurementDate,
      decisionMode: "full-analysis",
      sourceRecords: [
        record("target-profile", [
          fact(
            "target-stage",
            "Example Cloud is a seed-stage SaaS software startup.",
            {
              subjectRole: "target"
            }
          )
        ]),
        ...additionalRecords
      ]
    })
  );
}

function expectCohortConclusion(
  conclusion: ActiveAnswerConclusion | undefined
): CohortConclusion {
  expect(conclusion?.support).toBe("cohort-range");

  if (
    conclusion?.support !== "cohort-range" ||
    conclusion.cohort === undefined
  ) {
    throw new Error("Expected a cohort-range conclusion");
  }

  return conclusion as CohortConclusion;
}

describe("active-answer cohort fallback", () => {
  it("keeps strict abstention as a diagnostic while returning an active answer", () => {
    const analysis = runTraceAnalyzer(sparseSoftwareLedger());
    const answer = composeActiveAnswer(analysis);
    const headline = expectCohortConclusion(answer.conclusions[0]);

    expect(analysis.sufficiency.status).toBe("insufficient");
    expect(analysis.route.status).toBe("abstained");
    expect(analysis.valuation.headlineValuation.status).toBe("abstained");
    expect(answer).toMatchObject({
      schemaVersion: "trace.answer.v2",
      policyVersion: "trace-active-answer-policy-2026-07-29-v2",
      company: target,
      measurementDate: "2026-07-28",
      status: "answered",
      mode: "best-effort",
      route: {
        route: "software-saas",
        basis: "provisional"
      },
      confidence: {
        level: "low"
      }
    });
    expect(headline.range).toEqual({
      low: {
        amount: 6.075,
        currency: "USD",
        scale: "millions"
      },
      base: {
        amount: 24.3,
        currency: "USD",
        scale: "millions"
      },
      high: {
        amount: 97.2,
        currency: "USD",
        scale: "millions"
      }
    });
    expect(
      answer.unresolvedValidationWarnings.map(
        (warning) => warning.findingId
      )
    ).toContain("active-answer-cohort-prior");
    expect(headline.cohort.anchorCount).toBe(
      headline.cohort.members.length
    );
  });

  it("is deterministic for the same sparse ledger", () => {
    const analysis = runTraceAnalyzer(sparseSoftwareLedger());

    expect(composeActiveAnswer(analysis)).toEqual(
      composeActiveAnswer(analysis)
    );
  });

  it("excludes static anchors published after the measurement date", () => {
    const historical = expectCohortConclusion(
      buildCohortPriorConclusion(
        sparseSoftwareLedger("2025-06-01"),
        "software-saas"
      )
    );
    const current = expectCohortConclusion(
      buildCohortPriorConclusion(
        sparseSoftwareLedger(),
        "software-saas"
      )
    );

    expect(historical.range.base.amount).toBe(15.2);
    expect(
      historical.sourceReferences.map((source) => source.id)
    ).toEqual(["src-carta-software-2025-04"]);
    expect(
      historical.sourceReferences.map((source) => source.id)
    ).not.toContain("src-carta-software-2026-07");
    expect(current.range.base.amount).toBe(24.3);
    expect(
      current.sourceReferences.map((source) => source.id)
    ).toEqual(["src-carta-software-2026-07"]);
  });

  it("uses typed peer valuations with resolvable ledger provenance", () => {
    const peerRecords = [10, 20, 30].map((value, index) =>
      record(
        `peer-${String(index + 1)}`,
        [
          fact(
            `peer-valuation-${String(index + 1)}`,
            `Peer ${String(index + 1)} is a seed-stage SaaS software company with a USD ${String(value)} million valuation.`,
            {
              metric: "company-valuation",
              subjectRole: "peer",
              value,
              unit: "USD millions"
            }
          )
        ],
        {
          sourceClass: "market-data",
          shortExcerpt:
            "A seed-stage SaaS software peer completed a priced financing."
        }
      )
    );
    const ledger = sparseSoftwareLedger("2026-07-28", peerRecords);
    const cohort = expectCohortConclusion(
      buildCohortPriorConclusion(ledger, "software-saas")
    );
    const dynamicMembers = cohort.cohort.members.filter(
      (member) => member.evidenceId !== undefined
    );

    expect(countLedgerCohortValuations(ledger)).toBe(3);
    expect(dynamicMembers).toHaveLength(3);
    expect(cohort.evidenceIds).toHaveLength(3);

    for (const member of dynamicMembers) {
      const sourceRecord = ledger.evidence.find(
        (candidate) => candidate.id === member.evidenceId
      );

      expect(sourceRecord).toBeDefined();
      expect(
        sourceRecord?.observedFacts.some(
          (candidate) =>
            candidate.id === member.factId &&
            candidate.metric === "company-valuation" &&
            candidate.subjectRole === "peer"
        )
      ).toBe(true);
      expect(member.sourceReferenceId).toBeUndefined();
    }
  });

  it("keeps peer market-position valuations out of the cohort headline prior", () => {
    const broadPeerRecords = [100, 200, 300].map((value, index) =>
      record(
        `broad-peer-${String(index + 1)}`,
        [
          fact(
            `broad-peer-valuation-${String(index + 1)}`,
            `Broad SaaS software peer ${String(index + 1)} had a USD ${String(value)} million valuation.`,
            {
              metric: "company-valuation",
              subjectRole: "peer",
              researchIntent: "peer-market-position",
              value,
              unit: "USD millions"
            }
          )
        ],
        {
          sourceClass: "market-data"
        }
      )
    );
    const ledger = sparseSoftwareLedger(
      "2026-07-28",
      broadPeerRecords
    );
    const cohort = expectCohortConclusion(
      buildCohortPriorConclusion(ledger, "software-saas")
    );

    expect(countLedgerCohortValuations(ledger)).toBe(0);
    expect(
      cohort.cohort.members.some(
        (member) => member.evidenceId !== undefined
      )
    ).toBe(false);
    expect(cohort.range.base.amount).toBe(24.3);
  });

  it("does not mistake an amount raised for a company valuation", () => {
    const raisedOnly = record(
      "peer-raised-only",
      [
        fact(
          "peer-amount-raised",
          "A seed-stage SaaS software peer raised USD 100 million.",
          {
            subjectRole: "peer",
            value: 100,
            unit: "USD millions"
          }
        )
      ],
      {
        sourceClass: "market-data"
      }
    );
    const ledger = sparseSoftwareLedger("2026-07-28", [
      raisedOnly
    ]);
    const cohort = expectCohortConclusion(
      buildCohortPriorConclusion(ledger, "software-saas")
    );

    expect(countLedgerCohortValuations(ledger)).toBe(0);
    expect(cohort.evidenceIds).toEqual([]);
    expect(cohort.range.base.amount).toBe(24.3);
    expect(
      cohort.cohort.members.some(
        (member) => member.value.amount === 100
      )
    ).toBe(false);
  });

  it("answers from a broad cutoff-safe prior when every supplied record is excluded", () => {
    const ledger = normalizeEvidenceBundle(
      evidenceBundleSchema.parse({
        schemaVersion: "trace.evidence-bundle.v1",
        target,
        measurementDate: "2026-07-28",
        decisionMode: "full-analysis",
        sourceRecords: [
          record(
            "future-only",
            [
              fact(
                "future-target",
                "Example Cloud Ltd is a software company.",
                {
                  subjectRole: "target"
                }
              )
            ],
            {
              publishedDate: "2026-08-01"
            }
          )
        ]
      })
    );
    const analysis = runTraceAnalyzer(ledger);
    const answer = composeActiveAnswer(analysis);
    const headline = expectCohortConclusion(
      answer.conclusions[0]
    );

    expect(ledger.evidence).toEqual([]);
    expect(answer.status).toBe("answered");
    expect(answer.route.basis).toBe("fallback");
    expect(headline.evidenceIds).toEqual([]);
    expect(headline.cohort.comparisonDimensions).toContain(
      "broad-market"
    );
    expect(headline.range.low.amount).toBeGreaterThan(0);
  });

  it("rejects future, target-contaminated, and far-stage dynamic anchors", () => {
    const futurePeer = record(
      "future-peer",
      [
        fact(
          "future-peer-valuation",
          "Peer Future is a seed-stage SaaS company valued at USD 900 million.",
          {
            metric: "company-valuation",
            subjectRole: "peer",
            value: 900,
            unit: "USD millions"
          }
        )
      ],
      {
        publishedDate: "2026-08-01",
        sourceClass: "market-data"
      }
    );
    const contaminatedTarget = record(
      "target-as-market",
      [
        fact(
          "target-as-market-valuation",
          "Example Cloud Ltd is a seed-stage SaaS company valued at USD 700 million.",
          {
            metric: "company-valuation",
            subjectRole: "market",
            value: 700,
            unit: "USD millions"
          }
        )
      ],
      {
        sourceClass: "market-data"
      }
    );
    const farStagePeers = Array.from(
      { length: 7 },
      (_, index) =>
        record(
          `far-peer-${String(index + 1)}`,
          [
            fact(
              `far-peer-valuation-${String(index + 1)}`,
              `Peer ${String(index + 1)} is a Series D SaaS company valued at USD ${String(1_000 + index * 100)} million.`,
              {
                metric: "company-valuation",
                subjectRole: "peer",
                value: 1_000 + index * 100,
                unit: "USD millions"
              }
            )
          ],
          {
            sourceClass: "market-data"
          }
        )
    );
    const routeMismatchedPeers = [40, 50, 60].map(
      (value, index) =>
        record(
          `fintech-peer-${String(index + 1)}`,
          [
            fact(
              `fintech-peer-valuation-${String(index + 1)}`,
              `Fintech Peer ${String(index + 1)} is a seed-stage payments company valued at USD ${String(value)} million.`,
              {
                metric: "company-valuation",
                subjectRole: "peer",
                value,
                unit: "USD millions"
              }
            )
          ],
          {
            sourceClass: "market-data"
          }
        )
    );
    const baseLedger = sparseSoftwareLedger();
    const directLedger = {
      ...baseLedger,
      evidence: [
        ...baseLedger.evidence,
        futurePeer,
        contaminatedTarget,
        ...farStagePeers,
        ...routeMismatchedPeers
      ]
    } satisfies EvidenceLedger;
    const cohort = expectCohortConclusion(
      buildCohortPriorConclusion(
        directLedger,
        "software-saas"
      )
    );

    expect(
      countEligibleLedgerCohortSources(
        directLedger,
        "software-saas"
      )
    ).toBe(0);
    expect(cohort.evidenceIds).toEqual([]);
    expect(cohort.range.base.amount).toBe(24.3);
  });

  it("uses the typed unit before unrelated scale words in a peer statement", () => {
    const peer = record(
      "unit-priority-peer",
      [
        fact(
          "unit-priority-valuation",
          "Peer Gamma is a seed-stage SaaS company with a normalized valuation observation; the same article describes a USD 1 billion fund.",
          {
            metric: "company-valuation",
            subjectRole: "peer",
            value: 10,
            unit: "USD millions"
          }
        )
      ],
      {
        sourceClass: "market-data"
      }
    );
    const cohort = expectCohortConclusion(
      buildCohortPriorConclusion(
        sparseSoftwareLedger("2026-07-28", [peer]),
        "software-saas"
      )
    );
    const dynamic = cohort.cohort.members.find(
      (member) => member.evidenceId !== undefined
    );

    expect(dynamic?.value).toEqual({
      amount: 10,
      currency: "USD",
      scale: "millions"
    });
  });
});
