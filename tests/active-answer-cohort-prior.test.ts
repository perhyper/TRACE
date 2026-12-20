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
      instantDate: "2026-05-01"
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
    publishedDate: "2026-05-15",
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
  it("keeps a sparse answer qualitative when no researched cohort exists", () => {
    const analysis = runTraceAnalyzer(sparseSoftwareLedger());
    const answer = composeActiveAnswer(analysis);
    const headline = answer.conclusions[0];

    expect(analysis.sufficiency.status).toBe("insufficient");
    expect(analysis.route.status).toBe("abstained");
    expect(analysis.valuation.headlineValuation.status).toBe("abstained");
    expect(answer).toMatchObject({
      schemaVersion: "trace.answer.v2",
      policyVersion: "trace-active-answer-policy-2026-12-19-v4",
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
    expect(headline?.support).toBe("qualitative");
    expect(
      answer.unresolvedValidationWarnings.map(
        (warning) => warning.findingId
      )
    ).not.toContain("active-answer-cohort-prior");
  });

  it("is deterministic for the same sparse ledger", () => {
    const analysis = runTraceAnalyzer(sparseSoftwareLedger());

    expect(composeActiveAnswer(analysis)).toEqual(
      composeActiveAnswer(analysis)
    );
  });

  it("does not synthesize a cohort from hardcoded market anchors", () => {
    expect(
      buildCohortPriorConclusion(
        sparseSoftwareLedger(),
        "software-saas"
      )
    ).toBeUndefined();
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
              researchIntent: "peer-cohort",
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
    expect(cohort.sourceReferences).toEqual([]);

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

  it("requires explicit peer-cohort research intent", () => {
    const unscopedPeer = record(
      "unscoped-peer",
      [
        fact(
          "unscoped-peer-valuation",
          "Unscoped Peer is a seed-stage SaaS company valued at USD 40 million.",
          {
            metric: "company-valuation",
            subjectRole: "peer",
            value: 40,
            unit: "USD millions"
          }
        )
      ],
      {
        sourceClass: "market-data"
      }
    );
    const ledger = sparseSoftwareLedger("2026-07-28", [
      unscopedPeer
    ]);

    expect(countLedgerCohortValuations(ledger)).toBe(0);
    expect(
      buildCohortPriorConclusion(ledger, "software-saas")
    ).toBeUndefined();
  });

  it("counts same-publisher pages as one eligible cohort source", () => {
    const samePublisherPeers = [
      "https://reports.publisher.example/peer-alpha",
      "https://data.publisher.example/peer-beta",
      "https://publisher.example/peer-gamma"
    ].map((sourceUrl, index) =>
      record(
        `same-publisher-peer-${String(index + 1)}`,
        [
          fact(
            `same-publisher-valuation-${String(index + 1)}`,
            `Peer ${String(index + 1)} is a seed-stage SaaS company valued at USD ${String(20 + index * 10)} million.`,
            {
              metric: "company-valuation",
              subjectRole: "peer",
              researchIntent: "peer-cohort",
              value: 20 + index * 10,
              unit: "USD millions"
            }
          )
        ],
        {
          sourceUrl,
          sourceClass: "market-data",
          shortExcerpt:
            "A seed-stage SaaS peer completed a priced financing."
        }
      )
    );
    const ledger = sparseSoftwareLedger(
      "2026-07-28",
      samePublisherPeers
    );

    expect(countLedgerCohortValuations(ledger)).toBe(3);
    expect(
      countEligibleLedgerCohortSources(
        ledger,
        "software-saas"
      )
    ).toBe(1);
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

    expect(countLedgerCohortValuations(ledger)).toBe(0);
    expect(
      buildCohortPriorConclusion(ledger, "software-saas")
    ).toBeUndefined();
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

    expect(countLedgerCohortValuations(ledger)).toBe(0);
    expect(
      buildCohortPriorConclusion(ledger, "software-saas")
    ).toBeUndefined();
  });

  it("keeps the answer qualitative when every supplied record is excluded", () => {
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
    const headline = answer.conclusions[0];

    expect(ledger.evidence).toEqual([]);
    expect(answer.status).toBe("answered");
    expect(answer.route.basis).toBe("fallback");
    expect(headline?.support).toBe("qualitative");
    expect(
      buildCohortPriorConclusion(
        ledger,
        "general-private-company"
      )
    ).toBeUndefined();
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
            researchIntent: "peer-cohort",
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
            researchIntent: "peer-cohort",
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
                researchIntent: "peer-cohort",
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
                researchIntent: "peer-cohort",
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
    expect(
      countEligibleLedgerCohortSources(
        directLedger,
        "software-saas"
      )
    ).toBe(0);
    expect(
      buildCohortPriorConclusion(
        directLedger,
        "software-saas"
      )
    ).toBeUndefined();
  });

  it("rejects target identity anywhere in a peer-cohort source record", () => {
    const peerValuation = (id: string) =>
      fact(
        `${id}-valuation`,
        "Peer Alpha is a seed-stage SaaS company valued at USD 80 million.",
        {
          metric: "company-valuation",
          subjectRole: "peer",
          researchIntent: "peer-cohort",
          value: 80,
          unit: "USD millions"
        }
      );
    const cleanPeer = record(
      "clean-peer",
      [peerValuation("clean-peer")],
      {
        sourceClass: "market-data",
        shortExcerpt:
          "Peer Alpha completed a seed-stage SaaS financing."
      }
    );
    const targetInUrl = record(
      "target-in-url",
      [peerValuation("target-in-url")],
      {
        sourceUrl:
          "https://evidence.example/Example%20Cloud/peer-valuation",
        sourceClass: "market-data",
        shortExcerpt:
          "Peer Alpha completed a seed-stage SaaS financing."
      }
    );
    const targetInTitle = record(
      "target-in-title",
      [peerValuation("target-in-title")],
      {
        sourceTitle: "Example Cloud Ltd market snapshot",
        sourceClass: "market-data",
        shortExcerpt:
          "Peer Alpha completed a seed-stage SaaS financing."
      }
    );
    const targetInExcerpt = record(
      "target-in-excerpt",
      [peerValuation("target-in-excerpt")],
      {
        sourceClass: "market-data",
        shortExcerpt:
          "Example Cloud Ltd appears alongside a seed-stage SaaS financing."
      }
    );
    const targetInSiblingFact = record(
      "target-in-sibling-fact",
      [
        peerValuation("target-in-sibling-fact"),
        fact(
          "target-in-sibling-fact-identity",
          "Example Cloud Ltd is the company discussed in this source.",
          {
            subjectRole: "market"
          }
        )
      ],
      {
        sourceClass: "market-data",
        shortExcerpt:
          "Peer Alpha completed a seed-stage SaaS financing."
      }
    );
    const ledger = sparseSoftwareLedger("2026-07-28", [
      cleanPeer,
      targetInUrl,
      targetInTitle,
      targetInExcerpt,
      targetInSiblingFact
    ]);
    const cohort = expectCohortConclusion(
      buildCohortPriorConclusion(ledger, "software-saas")
    );
    const cleanEvidenceId = ledger.evidence.find(
      (candidate) =>
        candidate.sourceUrl ===
        "https://evidence.example/clean-peer"
    )?.id;

    expect(countLedgerCohortValuations(ledger)).toBe(1);
    expect(
      countEligibleLedgerCohortSources(
        ledger,
        "software-saas"
      )
    ).toBe(1);
    expect(cleanEvidenceId).toBeDefined();
    expect(cohort.evidenceIds).toEqual([cleanEvidenceId]);
    expect(cohort.cohort.members).toHaveLength(1);
    expect(cohort.cohort.members[0]?.evidenceId).toBe(
      cleanEvidenceId
    );
  });

  it("excludes peer valuation observations older than 366 days", () => {
    const boundaryPeer = record(
      "boundary-peer",
      [
        fact(
          "boundary-peer-valuation",
          "Boundary Peer is a seed-stage SaaS company valued at USD 25 million.",
          {
            metric: "company-valuation",
            subjectRole: "peer",
            researchIntent: "peer-cohort",
            value: 25,
            unit: "USD millions",
            period: {
              instantDate: "2025-07-27"
            }
          }
        )
      ],
      {
        publishedDate: "2026-07-01",
        sourceClass: "market-data",
        shortExcerpt:
          "A seed-stage SaaS peer completed a priced financing."
      }
    );
    const stalePeer = record(
      "stale-peer",
      [
        fact(
          "stale-peer-valuation",
          "Stale Peer is a seed-stage SaaS company valued at USD 200 million.",
          {
            metric: "company-valuation",
            subjectRole: "peer",
            researchIntent: "peer-cohort",
            value: 200,
            unit: "USD millions",
            period: {
              instantDate: "2025-07-26"
            }
          }
        )
      ],
      {
        publishedDate: "2026-07-01",
        sourceClass: "market-data"
      }
    );
    const ledger = sparseSoftwareLedger("2026-07-28", [
      boundaryPeer,
      stalePeer
    ]);
    const cohort = expectCohortConclusion(
      buildCohortPriorConclusion(ledger, "software-saas")
    );

    expect(countLedgerCohortValuations(ledger)).toBe(1);
    expect(cohort.cohort.members).toHaveLength(1);
    expect(cohort.cohort.members[0]?.label).toContain(
      "Source boundary-peer"
    );
    expect(cohort.range).toEqual({
      low: {
        amount: 6.25,
        currency: "USD",
        scale: "millions"
      },
      base: {
        amount: 25,
        currency: "USD",
        scale: "millions"
      },
      high: {
        amount: 100,
        currency: "USD",
        scale: "millions"
      }
    });
  });

  it("uses only declared, uniquely attributed peers and requires distinct peer-source coverage", () => {
    const declaredPeers = [
      ["Peer Alpha", 100, "https://alpha-finance.com/round"],
      ["Peer Beta", 200, "https://beta-finance.com/round"],
      ["Peer Gamma", 300, "https://gamma-finance.com/round"]
    ] as const;
    const peerRecords = declaredPeers.map(
      ([peerName, value, sourceUrl], index) =>
        record(
          `scoped-peer-${String(index + 1)}`,
          [
            fact(
              `scoped-peer-valuation-${String(index + 1)}`,
              `${peerName} is a seed-stage SaaS company valued at USD ${String(value)} million.`,
              {
                metric: "company-valuation",
                subjectRole: "peer",
                researchIntent: "peer-cohort",
                cohortPeerName: peerName,
                value,
                unit: "USD millions"
              }
            )
          ],
          {
            sourceUrl,
            sourceClass: "market-data",
            shortExcerpt:
              `${peerName} completed a seed-stage SaaS financing.`
          }
        )
    );
    const duplicateAlpha = record(
      "duplicate-alpha",
      [
        fact(
          "duplicate-alpha-valuation",
          "Peer Alpha is a seed-stage SaaS company valued at USD 110 million.",
          {
            metric: "company-valuation",
            subjectRole: "peer",
            researchIntent: "peer-cohort",
            cohortPeerName: "Peer Alpha",
            value: 110,
            unit: "USD millions"
          }
        )
      ],
      {
        sourceUrl: "https://other-alpha-source.com/round",
        sourceClass: "market-data",
        shortExcerpt:
          "Peer Alpha completed a seed-stage SaaS financing."
      }
    );
    const undeclaredPeer = record(
      "undeclared-peer",
      [
        fact(
          "undeclared-peer-valuation",
          "Peer Delta is a seed-stage SaaS company valued at USD 900 million.",
          {
            metric: "company-valuation",
            subjectRole: "peer",
            researchIntent: "peer-cohort",
            cohortPeerName: "Peer Delta",
            value: 900,
            unit: "USD millions"
          }
        )
      ],
      {
        sourceUrl: "https://delta-finance.com/round",
        sourceClass: "market-data",
        shortExcerpt:
          "Peer Delta completed a seed-stage SaaS financing."
      }
    );
    const excludedPeerContaminatedAlpha = record(
      "excluded-peer-contaminated-alpha",
      [
        fact(
          "excluded-peer-contaminated-alpha-valuation",
          "Peer Alpha and excluded Peer Delta were compared at a USD 950 million valuation.",
          {
            metric: "company-valuation",
            subjectRole: "peer",
            researchIntent: "peer-cohort",
            cohortPeerName: "Peer Alpha",
            value: 950,
            unit: "USD millions"
          }
        )
      ],
      {
        sourceUrl: "https://contaminated-alpha-source.com/round",
        sourceClass: "market-data",
        shortExcerpt:
          "Peer Alpha and excluded Peer Delta appear in the same valuation clause."
      }
    );
    const scopedLedger = normalizeEvidenceBundle({
      schemaVersion: "trace.evidence-bundle.v1",
      target,
      measurementDate: "2026-07-28",
      decisionMode: "full-analysis",
      cohortScope: {
        rationale: "Use named seed-stage subscription-software peers.",
        selectionDimensions: {
          businessModel: ["subscription SaaS"],
          geography: ["global"],
          scale: ["seed stage"],
          maturity: ["early recurring revenue"]
        },
        namedPeers: declaredPeers.map(([name]) => ({
          name,
          rationale: `${name} is a declared comparator.`
        })),
        excludedPeers: [
          {
            name: "Peer Delta",
            rationale: "Explicitly outside the selected cohort."
          }
        ]
      },
      sourceRecords: [
        record("target-profile", [
          fact(
            "target-stage",
            "Example Cloud is a seed-stage SaaS software startup.",
            { subjectRole: "target" }
          )
        ]),
        ...peerRecords,
        duplicateAlpha,
        undeclaredPeer,
        excludedPeerContaminatedAlpha
      ]
    });
    const cohort = expectCohortConclusion(
      buildCohortPriorConclusion(
        scopedLedger,
        "software-saas"
      )
    );

    expect(countLedgerCohortValuations(scopedLedger)).toBe(3);
    expect(
      countEligibleLedgerCohortSources(
        scopedLedger,
        "software-saas"
      )
    ).toBe(3);
    expect(
      cohort.cohort.members.map((member) => member.peerName).sort()
    ).toEqual(["Peer Alpha", "Peer Beta", "Peer Gamma"]);
    expect(cohort.evidenceIds).not.toContain(
      "excluded-peer-contaminated-alpha"
    );
  });

  it("counts one arithmetic member when three declared peers come from one publisher", () => {
    const namedPeers = ["Peer Alpha", "Peer Beta", "Peer Gamma"];
    const samePublisherRecords = namedPeers.map((peerName, index) =>
      record(
        `same-publisher-${String(index + 1)}`,
        [
          fact(
            `same-publisher-valuation-${String(index + 1)}`,
            `${peerName} is a seed-stage SaaS company valued at USD ${String((index + 1) * 100)} million.`,
            {
              metric: "company-valuation",
              subjectRole: "peer",
              researchIntent: "peer-cohort",
              cohortPeerName: peerName,
              value: (index + 1) * 100,
              unit: "USD millions"
            }
          )
        ],
        {
          sourceUrl:
            `https://${["news", "data", "research"][index] ?? "www"}.publisher.example/round`,
          sourceClass: "market-data",
          shortExcerpt:
            `${peerName} completed a seed-stage SaaS financing.`
        }
      )
    );
    const ledger = normalizeEvidenceBundle({
      schemaVersion: "trace.evidence-bundle.v1",
      target,
      measurementDate: "2026-07-28",
      decisionMode: "full-analysis",
      cohortScope: {
        rationale: "Use named seed-stage subscription-software peers.",
        selectionDimensions: {
          businessModel: ["subscription SaaS"],
          geography: ["global"],
          scale: ["seed stage"],
          maturity: ["early recurring revenue"]
        },
        namedPeers: namedPeers.map((name) => ({
          name,
          rationale: `${name} is a declared comparator.`
        })),
        excludedPeers: []
      },
      sourceRecords: [
        record("target-profile", [
          fact(
            "target-stage",
            "Example Cloud is a seed-stage SaaS software startup.",
            { subjectRole: "target" }
          )
        ]),
        ...samePublisherRecords
      ]
    });
    const cohort = expectCohortConclusion(
      buildCohortPriorConclusion(ledger, "software-saas")
    );

    expect(countLedgerCohortValuations(ledger)).toBe(1);
    expect(
      countEligibleLedgerCohortSources(ledger, "software-saas")
    ).toBe(1);
    expect(cohort.cohort.anchorCount).toBe(1);
    expect(cohort.cohort.members).toHaveLength(1);
    expect(cohort.evidenceIds).toHaveLength(1);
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
            researchIntent: "peer-cohort",
            value: 10,
            unit: "USD millions"
          }
        )
      ],
      {
        sourceClass: "market-data",
        shortExcerpt:
          "A seed-stage SaaS peer completed a priced financing."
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
