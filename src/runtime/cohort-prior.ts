import {
  activeAnswerConclusionSchema,
  moneyRangeSchema
} from "../domain/schemas.js";
import type {
  ActiveAnswerConclusion,
  ActiveAnswerRoute,
  CurrencyCode,
  MoneyAmount,
  SourceClass
} from "../domain/schemas.js";
import type { EvidenceLedger } from "../providers/evidence-bundle.js";
import { canSupplyTargetAnalysis } from "./fact-scope.js";

type WorkingRoute = ActiveAnswerRoute["route"];
export type CohortFundingStage =
  | "pre-seed"
  | "seed"
  | "series-a"
  | "series-b"
  | "series-c"
  | "series-d-plus"
  | "unknown";

interface CohortSourceReference {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly publishedDate: string;
  readonly asOfDescription: string;
}

interface CohortMember {
  readonly label: string;
  readonly value: MoneyAmount;
  readonly evidenceId?: string;
  readonly factId?: string;
  readonly sourceReferenceId?: string;
  readonly sourceQuality: "high" | "medium" | "low";
  readonly similarityScore: number;
  readonly stage: CohortFundingStage;
  readonly route?: WorkingRoute;
}

interface StaticCohortAnchor {
  readonly id: string;
  readonly route?: WorkingRoute;
  readonly stage: Exclude<CohortFundingStage, "pre-seed" | "unknown">;
  readonly amountMillions: number;
  readonly source: CohortSourceReference;
  readonly label: string;
}

const cartaSoftware2026: CohortSourceReference = {
  id: "src-carta-software-2026-07",
  title: "VC Startup Fundraising Benchmarks From 1000 Rounds",
  url: "https://carta.com/data/linkedin-vc-fundraising-benchmarks-2026/",
  publishedDate: "2026-07-10",
  asOfDescription:
    "More than 1,000 U.S. software primary rounds from the preceding six months; bridge and extension rounds excluded."
};

const cartaSoftware2025: CohortSourceReference = {
  id: "src-carta-software-2025-04",
  title: "Startup Valuations From Seed to Series D Right Now",
  url: "https://carta.com/data/linkedin-startup-valuations-seed-to-series-d-2025/",
  publishedDate: "2025-04-28",
  asOfDescription:
    "1,084 U.S. software primary rounds from the preceding six months; pre-money medians with bridges and extensions excluded."
};

const cartaAllSector2026: CohortSourceReference = {
  id: "src-carta-all-sector-2026-03",
  title: "At early stages of VC, rising round sizes and record-breaking valuations",
  url: "https://carta.com/data/record-setting-valuations/",
  publishedDate: "2026-03-05",
  asOfDescription:
    "All-sector U.S. primary-round post-money medians for Q4 2025."
};

const cartaAllSector2023: CohortSourceReference = {
  id: "src-carta-all-sector-2023-03",
  title: "Seed valuations varied significantly by sector in 2022",
  url: "https://carta.com/data/seed-valuations-2022/",
  publishedDate: "2023-03-07",
  asOfDescription:
    "All-sector Carta seed financing median for Q4 2022; the article reports USD 14 million."
};

const cartaFintech2024: CohortSourceReference = {
  id: "src-carta-fintech-2024-12",
  title: "Industry spotlight: Fintech fundraising is trending up in 2024",
  url: "https://carta.com/data/industry-spotlight-fintech-2024/",
  publishedDate: "2024-12-19",
  asOfDescription:
    "Carta fintech round medians through Q3 2024; the Series A figure is reported as a narrow USD 49-50 million band."
};

const cartaBiotech2023: CohortSourceReference = {
  id: "src-carta-biotech-2023-12",
  title: "Five charts showing how VC funding has shifted by sector",
  url: "https://carta.com/data/vc-shifts-2023/",
  publishedDate: "2023-12-19",
  asOfDescription:
    "Carta sector medians through Q3 2023; exact biotech seed and Series B figures are reported."
};

const staticAnchors: readonly StaticCohortAnchor[] = [
  ...[
    ["seed", 24.3],
    ["series-a", 80],
    ["series-b", 191],
    ["series-c", 391],
    ["series-d-plus", 789]
  ].map(
    ([stage, amountMillions]): StaticCohortAnchor => ({
      id: `anchor-software-2026-${String(stage)}`,
      route: "software-saas",
      stage: stage as StaticCohortAnchor["stage"],
      amountMillions: Number(amountMillions),
      source: cartaSoftware2026,
      label: `Carta 2026 software ${String(stage)} median`
    })
  ),
  ...[
    ["seed", 15.2],
    ["series-a", 48.9],
    ["series-b", 115],
    ["series-c", 254],
    ["series-d-plus", 545]
  ].map(
    ([stage, amountMillions]): StaticCohortAnchor => ({
      id: `anchor-software-2025-${String(stage)}`,
      route: "software-saas",
      stage: stage as StaticCohortAnchor["stage"],
      amountMillions: Number(amountMillions),
      source: cartaSoftware2025,
      label: `Carta 2025 software ${String(stage)} median`
    })
  ),
  {
    id: "anchor-all-sector-2026-seed",
    stage: "seed",
    amountMillions: 24,
    source: cartaAllSector2026,
    label: "Carta Q4 2025 all-sector seed median"
  },
  {
    id: "anchor-all-sector-2026-series-a",
    stage: "series-a",
    amountMillions: 78.7,
    source: cartaAllSector2026,
    label: "Carta Q4 2025 all-sector Series A median"
  },
  {
    id: "anchor-all-sector-2023-seed",
    stage: "seed",
    amountMillions: 14,
    source: cartaAllSector2023,
    label: "Carta Q4 2022 all-sector seed median"
  },
  {
    id: "anchor-fintech-2024-seed",
    route: "financial-services",
    stage: "seed",
    amountMillions: 11.5,
    source: cartaFintech2024,
    label: "Carta Q3 2024 fintech seed median"
  },
  {
    id: "anchor-fintech-2024-series-a",
    route: "financial-services",
    stage: "series-a",
    amountMillions: 49.5,
    source: cartaFintech2024,
    label: "Carta Q3 2024 fintech Series A band midpoint"
  },
  {
    id: "anchor-biotech-2023-seed",
    route: "biotech-rnpv",
    stage: "seed",
    amountMillions: 20.3,
    source: cartaBiotech2023,
    label: "Carta Q3 2023 biotech seed median"
  },
  {
    id: "anchor-biotech-2023-series-b",
    route: "biotech-rnpv",
    stage: "series-b",
    amountMillions: 157.5,
    source: cartaBiotech2023,
    label: "Carta Q3 2023 biotech Series B median"
  }
];

export function buildCohortPriorConclusion(
  ledger: EvidenceLedger,
  route: WorkingRoute
): ActiveAnswerConclusion | undefined {
  const targetStage = inferTargetCohortFundingStage(ledger);
  const dynamicMembers = extractDynamicMembers(ledger, route, targetStage);
  const anchors = selectStaticAnchors(
    route,
    targetStage,
    ledger.measurementDate
  );
  const members = selectMembers(
    dynamicMembers,
    anchors,
    route,
    targetStage
  );

  if (members.length === 0) {
    return undefined;
  }

  const currency = dominantCurrency(members);
  const normalizedMembers = members
    .filter((member) => member.value.currency === currency)
    .map((member) => ({
      ...member,
      value: normalizeToMillions(member.value)
    }))
    .sort(compareMembers);

  if (normalizedMembers.length === 0) {
    return undefined;
  }

  const hasExactStageMember =
    targetStage !== "unknown" &&
    normalizedMembers.some((member) => member.stage === targetStage);
  const rangeResult = cohortRange(
    normalizedMembers,
    targetStage,
    hasExactStageMember
  );
  const evidenceIds = uniqueSorted(
    normalizedMembers.flatMap((member) =>
      member.evidenceId === undefined ? [] : [member.evidenceId]
    )
  );
  const sourceReferences = uniqueSourceReferences(
    normalizedMembers.flatMap((member) => {
      if (member.sourceReferenceId === undefined) {
        return [];
      }

      const anchor = anchors.find(
        (candidate) =>
          candidate.source.id === member.sourceReferenceId
      );

      return anchor === undefined ? [] : [anchor.source];
    })
  );
  const hasIndustryMatchedMember = normalizedMembers.some(
    (member) => member.route === route
  );
  const comparisonDimensions = uniqueComparisonDimensions([
    hasIndustryMatchedMember ? "industry" : "broad-market",
    ...(targetStage === "unknown" ? [] : ["funding-stage"])
  ]);
  const stageCoverageNote =
    targetStage !== "unknown" && !hasExactStageMember
      ? " No exact-stage anchor was available; the nearest available funding stage was used and the range remains deliberately broad."
      : "";
  const stageLabel =
    targetStage === "unknown"
      ? "an unresolved funding stage"
      : targetStage.replaceAll("-", " ");
  const conclusion = {
    support: "cohort-range",
    field: "headline-valuation",
    statement:
      `Best-effort cohort estimate: for a ${route.replaceAll("-", " ")} company at ${stageLabel}, ` +
      `the selected public cohort anchors imply ${formatRange(rangeResult.range)}. ` +
      "This is a broad company-level financing valuation prior, not enterprise value or security-level fair value.",
    range: rangeResult.range,
    method: "cohort-prior",
    evidenceIds,
    sourceReferences,
    cohort: {
      industryRoute: route,
      inferredStage: targetStage,
      anchorCount: normalizedMembers.length,
      comparisonDimensions,
      members: normalizedMembers.map((member) => ({
        label: member.label,
        value: member.value,
        ...(member.evidenceId === undefined
          ? {}
          : {
              evidenceId: member.evidenceId,
              factId: member.factId
            }),
        ...(member.sourceReferenceId === undefined
          ? {}
          : { sourceReferenceId: member.sourceReferenceId }),
        sourceQuality: member.sourceQuality,
        similarityScore: member.similarityScore
      })),
      rangePolicy: `${rangeResult.policy}${stageCoverageNote}`
    },
    assumptions: uniqueSorted([
      `The target is provisionally classified to the ${route} cohort.`,
      targetStage === "unknown"
        ? "Funding stage is unresolved, so TRACE combines available stage anchors and widens the outer range."
        : `Funding stage is inferred as ${targetStage} from cutoff-eligible target evidence.`,
      ...(targetStage !== "unknown" && !hasExactStageMember
        ? [
            "The selected cohort uses the nearest cutoff-eligible funding-stage anchor because an exact-stage anchor was unavailable."
          ]
        : []),
      "Published financing valuations are treated as company-level headline anchors only.",
      "Anchor count means selected valuation observations or aggregate statistics, not a count of distinct underlying companies.",
      "No cohort value is copied into enterprise value, total equity value, or a specific security."
    ]),
    limitations: uniqueSorted([
      "The target may differ materially from the cohort in product, geography, growth, profitability, capital needs, financing terms, and investor demand.",
      "Published private-market cohorts are selected samples of companies that completed financings and can carry survivorship and reporting bias.",
      "Aggregate stage medians and individual peer observations are heterogeneous anchors; their combined range is a TRACE engineering heuristic, not an empirical confidence interval.",
      ...(normalizedMembers.some(
        (member) => member.sourceQuality === "low"
      )
        ? [
            "At least one dynamic anchor comes from a low-authority source class; its weight is reduced and it should be replaced with primary or market-data evidence."
          ]
        : []),
      "Pre-money, post-money, and other headline financing values are not economically identical; the deliberately wide range does not erase those differences.",
      "This provisional range is decision support and must not be presented as an appraisal or a verified fair value."
    ])
  } as const;

  return activeAnswerConclusionSchema.parse(conclusion);
}

export function countLedgerCohortValuations(
  ledger: EvidenceLedger
): number {
  return extractRawDynamicMembers(ledger).length;
}

export function countEligibleLedgerCohortSources(
  ledger: EvidenceLedger,
  route: WorkingRoute
): number {
  const stage = inferTargetCohortFundingStage(ledger);

  return new Set(
    extractDynamicMembers(ledger, route, stage)
      .filter(
        (member) =>
          stage === "unknown" ||
          member.stage === "unknown" ||
          stageDistance(member.stage, stage) <= 1
      )
      .map((member) => member.evidenceId)
      .filter((id): id is string => id !== undefined)
  ).size;
}

export function inferTargetCohortFundingStage(
  ledger: EvidenceLedger
): CohortFundingStage {
  return inferFundingStage(targetEvidenceText(ledger));
}

function extractDynamicMembers(
  ledger: EvidenceLedger,
  route: WorkingRoute,
  targetStage: CohortFundingStage
): CohortMember[] {
  const routeEligible = extractRawDynamicMembers(ledger).filter(
    (member) =>
      route === "general-private-company" ||
      member.route === undefined ||
      member.route === route
  );
  const matchTier = bestDynamicMatchTier(
    routeEligible,
    route,
    targetStage
  );

  return matchTier
    .map((member) => {
      const industryScore =
        member.route === route
          ? 0.65
          : member.route === undefined ||
              route === "general-private-company"
            ? 0.35
            : 0;
      const stageScore =
        targetStage === "unknown"
          ? 0.15
          : member.stage === targetStage
            ? 0.3
            : member.stage === "unknown"
              ? 0.1
              : Math.max(
                  0.05,
                  0.25 -
                    stageDistance(member.stage, targetStage) * 0.05
                );
      const sourceScore =
        member.sourceQuality === "high"
          ? 0.05
          : member.sourceQuality === "medium"
            ? 0.025
            : 0;
      const similarityScore = roundScore(
        Math.min(1, industryScore + stageScore + sourceScore)
      );

      return { ...member, similarityScore };
    })
    .sort(compareMembers);
}

function extractRawDynamicMembers(
  ledger: EvidenceLedger
): Omit<CohortMember, "similarityScore">[] {
  const members: Omit<CohortMember, "similarityScore">[] = [];
  const targetNames = [
    ledger.target.legalName,
    ...(ledger.target.aliases ?? [])
  ];

  for (const record of [...ledger.evidence].sort(compareEvidenceRecords)) {
    if (!recordIsCutoffEligible(record, ledger.measurementDate)) {
      continue;
    }

    const recordRoute = inferRouteFromText(
      `${record.sourceTitle}\n${record.shortExcerpt}`
    );

    for (const fact of [...record.observedFacts].sort(compareFacts)) {
      if (
        fact.metric !== "company-valuation" ||
        (fact.subjectRole !== "peer" && fact.subjectRole !== "market") ||
        (
          fact.researchIntent !== undefined &&
          fact.researchIntent !== "peer-cohort"
        ) ||
        !(
          fact.epistemicClass === "observed" ||
          fact.epistemicClass === "extracted" ||
          fact.epistemicClass === "calculated"
        ) ||
        typeof fact.value !== "number" ||
        !Number.isFinite(fact.value) ||
        fact.value <= 0 ||
        factPeriodAfterCutoff(fact.period, ledger.measurementDate) ||
        targetNames.some((name) =>
          containsNormalizedName(fact.statement, name)
        )
      ) {
        continue;
      }

      const money = parseMoney(
        fact.value,
        fact.unit,
        fact.statement
      );

      if (money === undefined) {
        continue;
      }

      const route =
        inferRouteFromText(fact.statement) ?? recordRoute;

      members.push({
        label: `${record.sourceTitle}: ${fact.id}`,
        value: money,
        evidenceId: record.id,
        factId: fact.id,
        sourceQuality: sourceQuality(record.sourceClass),
        stage: inferFundingStage(fact.statement),
        ...(route === undefined ? {} : { route })
      });
    }
  }

  return deduplicateDynamicMembers(members);
}

function bestDynamicMatchTier(
  members: readonly Omit<CohortMember, "similarityScore">[],
  route: WorkingRoute,
  targetStage: CohortFundingStage
): Omit<CohortMember, "similarityScore">[] {
  const ranked = members.map((member) => ({
    member,
    score:
      dynamicIndustryScore(member, route) -
      (
        targetStage === "unknown" ||
        member.stage === "unknown"
          ? 0
          : stageDistance(member.stage, targetStage)
      )
  }));
  const bestScore = Math.max(
    ...ranked.map((candidate) => candidate.score),
    Number.NEGATIVE_INFINITY
  );

  return ranked
    .filter((candidate) => candidate.score === bestScore)
    .map((candidate) => candidate.member);
}

function dynamicIndustryScore(
  member: Omit<CohortMember, "similarityScore">,
  route: WorkingRoute
): number {
  if (member.route === route) {
    return 3;
  }

  return member.route === undefined ? 1 : 0;
}

function recordIsCutoffEligible(
  record: EvidenceLedger["evidence"][number],
  measurementDate: string
): boolean {
  return (
    (
      record.publishedDate === undefined ||
      record.publishedDate <= measurementDate
    ) &&
    (
      record.effectiveDate === undefined ||
      record.effectiveDate <= measurementDate
    )
  );
}

function factPeriodAfterCutoff(
  period:
    | EvidenceLedger["evidence"][number]["observedFacts"][number]["period"]
    | undefined,
  measurementDate: string
): boolean {
  if (period === undefined) {
    return false;
  }

  return [
    period.startDate,
    period.endDate,
    period.instantDate
  ].some(
    (date): date is string =>
      date !== undefined && date > measurementDate
  );
}

function containsNormalizedName(
  statement: string,
  name: string
): boolean {
  const normalizedName = normalizeComparableText(name);

  return (
    normalizedName.length > 0 &&
    normalizeComparableText(statement).includes(normalizedName)
  );
}

function normalizeComparableText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function sourceQuality(
  sourceClass: SourceClass
): CohortMember["sourceQuality"] {
  switch (sourceClass) {
    case "audited-filing":
    case "regulatory-filing":
    case "government":
    case "legal-record":
    case "market-data":
    case "peer-reviewed":
      return "high";
    case "company-primary":
    case "news":
    case "expert-analysis":
    case "commercial-data":
      return "medium";
    case "company-secondary":
    case "other":
      return "low";
  }
}

function selectStaticAnchors(
  route: WorkingRoute,
  targetStage: CohortFundingStage,
  measurementDate: string
): StaticCohortAnchor[] {
  const cutoffEligible = latestAnchorsByRouteAndStage(
    staticAnchors.filter(
      (anchor) => anchor.source.publishedDate <= measurementDate
    )
  );
  if (targetStage === "unknown") {
    const preferred = cutoffEligible.filter(
      (anchor) =>
        anchor.route === route || anchor.route === undefined
    );
    const stagePool =
      preferred.length > 0 ? preferred : cutoffEligible;

    return uniqueSortedStages(stagePool.map((anchor) => anchor.stage))
      .flatMap((stage) => {
        const candidates = stagePool
          .filter((anchor) => anchor.stage === stage)
          .sort((left, right) => {
            const routeSpecificity =
              staticIndustryScore(right, route) -
              staticIndustryScore(left, route);

            if (routeSpecificity !== 0) {
              return routeSpecificity;
            }

            const dateComparison = compareStrings(
              right.source.publishedDate,
              left.source.publishedDate
            );

            return dateComparison !== 0
              ? dateComparison
              : compareAnchors(left, right);
          });

        return candidates[0] === undefined ? [] : [candidates[0]];
      })
      .sort(compareAnchors);
  }

  const ranked = cutoffEligible
    .map((anchor) => ({
      anchor,
      score:
        staticIndustryScore(anchor, route) -
        stageDistance(anchor.stage, targetStage)
    }))
    .sort((left, right) => {
      if (left.score !== right.score) {
        return right.score - left.score;
      }

      return compareAnchors(left.anchor, right.anchor);
    });
  const bestScore = ranked[0]?.score;

  return bestScore === undefined
    ? []
    : ranked
        .filter((candidate) => candidate.score === bestScore)
        .map((candidate) => candidate.anchor)
        .sort(compareAnchors);
}

function staticIndustryScore(
  anchor: StaticCohortAnchor,
  route: WorkingRoute
): number {
  if (anchor.route === route) {
    return 3;
  }

  return anchor.route === undefined ? 1 : 0;
}

function latestAnchorsByRouteAndStage(
  anchors: readonly StaticCohortAnchor[]
): StaticCohortAnchor[] {
  const byRouteAndStage = new Map<string, StaticCohortAnchor>();

  for (const anchor of anchors) {
    const key = `${anchor.route ?? "all-sector"}\n${anchor.stage}`;
    const existing = byRouteAndStage.get(key);

    if (
      existing === undefined ||
      anchor.source.publishedDate > existing.source.publishedDate ||
      (
        anchor.source.publishedDate === existing.source.publishedDate &&
        anchor.id < existing.id
      )
    ) {
      byRouteAndStage.set(key, anchor);
    }
  }

  return [...byRouteAndStage.values()].sort(compareAnchors);
}

function selectMembers(
  dynamicMembers: readonly CohortMember[],
  anchors: readonly StaticCohortAnchor[],
  route: WorkingRoute,
  targetStage: CohortFundingStage
): CohortMember[] {
  const selectedDynamic = [...dynamicMembers].slice(0, 7);

  const anchorMembers = anchors.map(
    (anchor): CohortMember => ({
      label: anchor.label,
      value: {
        amount: anchor.amountMillions,
        currency: "USD",
        scale: "millions"
      },
      sourceReferenceId: anchor.source.id,
      sourceQuality: "medium",
      similarityScore: roundScore(
        (
          anchor.route === route
            ? 0.7
            : anchor.route === undefined
              ? 0.45
              : 0.25
        ) +
          (targetStage === "unknown"
            ? 0.05
            : anchor.stage === targetStage
              ? 0.25
              : Math.max(
                  0.05,
                  0.2 -
                    stageDistance(anchor.stage, targetStage) * 0.05
                ))
      ),
      stage: anchor.stage,
      ...(anchor.route === undefined ? {} : { route: anchor.route })
    })
  );

  const combined = deduplicateMembers([
    ...selectedDynamic,
    ...anchorMembers
  ]);
  const stageTier =
    targetStage === "unknown"
      ? combined
      : closestCohortMemberStageTier(combined, targetStage);

  return stageTier
    .sort(compareMembers)
    .slice(0, 7);
}

function closestCohortMemberStageTier(
  members: readonly CohortMember[],
  targetStage: CohortFundingStage
): CohortMember[] {
  const staged = members.filter(
    (member) => member.stage !== "unknown"
  );

  if (staged.length === 0) {
    return [...members];
  }

  const minimumDistance = Math.min(
    ...staged.map((member) =>
      stageDistance(member.stage, targetStage)
    )
  );

  return staged.filter(
    (member) =>
      stageDistance(member.stage, targetStage) === minimumDistance
  );
}

function cohortRange(
  members: readonly CohortMember[],
  targetStage: CohortFundingStage,
  hasExactStageMember: boolean
): {
  readonly range: ReturnType<typeof moneyRangeSchema.parse>;
  readonly policy: string;
} {
  const values = members
    .map((member) => ({
      value: member.value.amount,
      weight: Math.max(0.05, member.similarityScore)
    }))
    .sort((left, right) => left.value - right.value);
  let low: number;
  let base: number;
  let high: number;
  let policy: string;

  if (targetStage === "unknown") {
    low = values[0]?.value ?? 0;
    base = median(values.map((entry) => entry.value));
    high = values.at(-1)?.value ?? base;
    policy =
      "Unknown-stage anchor scenario: minimum, median, and maximum across available stage or peer anchors; no cohort-percentile claim.";
  } else if (values.length >= 5) {
    low = weightedQuantile(values, 0.25);
    base = weightedQuantile(values, 0.5);
    high = weightedQuantile(values, 0.75);
    policy =
      "At least five anchors: similarity-weighted P25/P50/P75 of normalized cohort values.";
  } else if (values.length >= 3) {
    low = values[0]?.value ?? 0;
    base = median(values.map((entry) => entry.value));
    high = values.at(-1)?.value ?? base;
    policy =
      "Three or four anchors: observed minimum, median, and maximum; no percentile claim.";
  } else if (values.length === 2) {
    low = (values[0]?.value ?? 0) * 0.5;
    base = median(values.map((entry) => entry.value));
    high = (values[1]?.value ?? base) * 2;
    policy =
      "Two anchors: half the lower anchor through twice the upper anchor, centered on their median.";
  } else {
    const anchor = values[0]?.value ?? 0;

    low = anchor * 0.25;
    base = anchor;
    high = anchor * 4;
    policy =
      "One anchor: quarter-to-four-times envelope; it is not represented as a cohort percentile.";
  }

  if (targetStage === "unknown") {
    low *= 0.5;
    high *= 2;
    policy +=
      " Funding stage is unresolved, so the outer range is widened by another 0.5x/2x.";
  } else if (!hasExactStageMember) {
    low *= 0.75;
    high *= 1.5;
    policy +=
      " The closest available stage is not exact, so the outer range is widened by another 0.75x/1.5x.";
  }

  const currency = members[0]?.value.currency ?? "USD";
  const range = moneyRangeSchema.parse({
    low: moneyAmount(low, currency),
    base: moneyAmount(base, currency),
    high: moneyAmount(high, currency)
  });

  return {
    range,
    policy
  };
}

function weightedQuantile(
  values: readonly { readonly value: number; readonly weight: number }[],
  quantile: number
): number {
  const totalWeight = values.reduce(
    (sum, entry) => sum + entry.weight,
    0
  );
  const threshold = totalWeight * quantile;
  let cumulativeWeight = 0;

  for (const entry of values) {
    cumulativeWeight += entry.weight;

    if (cumulativeWeight >= threshold) {
      return entry.value;
    }
  }

  return values.at(-1)?.value ?? 0;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const midpoint = Math.floor(sorted.length / 2);
  const upper = sorted[midpoint];

  if (upper === undefined) {
    return 0;
  }

  if (sorted.length % 2 === 1) {
    return upper;
  }

  return ((sorted[midpoint - 1] ?? upper) + upper) / 2;
}

function moneyAmount(
  amount: number,
  currency: CurrencyCode
): MoneyAmount {
  return {
    amount: roundAmount(Math.max(0, amount)),
    currency,
    scale: "millions"
  };
}

function parseMoney(
  amount: number,
  unit: string | undefined,
  statement: string
): MoneyAmount | undefined {
  const currency =
    (unit === undefined ? undefined : parseCurrency(unit)) ??
    parseCurrency(statement);

  if (currency === undefined) {
    return undefined;
  }

  return {
    amount,
    currency,
    scale:
      (unit === undefined ? undefined : parseScaleHint(unit)) ??
      parseScaleHint(statement) ??
      "units"
  };
}

function parseCurrency(value: string): CurrencyCode | undefined {
  if (/\bUSD\b|US\$|\$/u.test(value)) {
    return "USD";
  }

  if (/\bGBP\b|£/u.test(value)) {
    return "GBP";
  }

  if (/\bEUR\b|€/u.test(value)) {
    return "EUR";
  }

  return undefined;
}

function parseScaleHint(
  value: string
): MoneyAmount["scale"] | undefined {
  if (/\bbillions?\b|\bbn\b/iu.test(value)) {
    return "billions";
  }

  if (/\bmillions?\b|\bmm\b/iu.test(value)) {
    return "millions";
  }

  if (/\bthousands?\b|\b000s\b/iu.test(value)) {
    return "thousands";
  }

  if (/\bunits?\b/iu.test(value)) {
    return "units";
  }

  return undefined;
}

function normalizeToMillions(value: MoneyAmount): MoneyAmount {
  return {
    amount: roundAmount(
      (value.amount * scaleFactor(value.scale)) / 1_000_000
    ),
    currency: value.currency,
    scale: "millions"
  };
}

function scaleFactor(scale: MoneyAmount["scale"]): number {
  switch (scale) {
    case "units":
      return 1;
    case "thousands":
      return 1_000;
    case "millions":
      return 1_000_000;
    case "billions":
      return 1_000_000_000;
  }
}

function dominantCurrency(
  members: readonly CohortMember[]
): CurrencyCode {
  const counts = new Map<CurrencyCode, number>();

  for (const member of members) {
    counts.set(
      member.value.currency,
      (counts.get(member.value.currency) ?? 0) + 1
    );
  }

  return [...counts.entries()]
    .sort(([leftCurrency, leftCount], [rightCurrency, rightCount]) => {
      if (leftCount !== rightCount) {
        return rightCount - leftCount;
      }

      if (leftCurrency === "USD") {
        return -1;
      }

      if (rightCurrency === "USD") {
        return 1;
      }

      return compareStrings(leftCurrency, rightCurrency);
    })[0]?.[0] ?? "USD";
}

function targetEvidenceText(ledger: EvidenceLedger): string {
  return ledger.evidence
    .flatMap((record) =>
      record.observedFacts
        .filter(canSupplyTargetAnalysis)
        .map((fact) => fact.statement)
    )
    .join("\n");
}

function inferFundingStage(text: string): CohortFundingStage {
  const normalized = text.toLowerCase();

  if (/\b(?:series\s+[e-z]|series\s+d|late[- ]stage|growth[- ]stage|pre[- ]ipo)\b/u.test(normalized)) {
    return "series-d-plus";
  }

  if (/\bseries\s+c\b/u.test(normalized)) {
    return "series-c";
  }

  if (/\bseries\s+b\b/u.test(normalized)) {
    return "series-b";
  }

  if (/\bseries\s+a\b/u.test(normalized)) {
    return "series-a";
  }

  if (/\bpre[- ]seed\b/u.test(normalized)) {
    return "pre-seed";
  }

  if (/\bseed(?:[- ]stage| round| funding)?\b/u.test(normalized)) {
    return "seed";
  }

  return "unknown";
}

function inferRouteFromText(text: string): WorkingRoute | undefined {
  if (/\b(?:bank|banking|fintech|payments?|lending|deposit|e-money)\b/iu.test(text)) {
    return "financial-services";
  }

  if (/\b(?:saas|software|subscription|cloud|arr|developer tools?)\b/iu.test(text)) {
    return "software-saas";
  }

  if (/\b(?:marketplace|gmv|take rate|buyers?|sellers?)\b/iu.test(text)) {
    return "marketplace";
  }

  if (/\b(?:biotech|therapeutics?|diagnostics?|clinical trial|drug|crispr)\b/iu.test(text)) {
    return "biotech-rnpv";
  }

  if (/\b(?:real estate|property|mineral|net asset value|portfolio assets?)\b/iu.test(text)) {
    return "asset-based";
  }

  return undefined;
}

function stageDistance(
  left: CohortFundingStage,
  right: CohortFundingStage
): number {
  const order: readonly CohortFundingStage[] = [
    "pre-seed",
    "seed",
    "series-a",
    "series-b",
    "series-c",
    "series-d-plus"
  ];
  const leftIndex = order.indexOf(left);
  const rightIndex = order.indexOf(right);

  return leftIndex >= 0 && rightIndex >= 0
    ? Math.abs(leftIndex - rightIndex)
    : Number.POSITIVE_INFINITY;
}

function deduplicateDynamicMembers(
  members: readonly Omit<CohortMember, "similarityScore">[]
): Omit<CohortMember, "similarityScore">[] {
  const byKey = new Map<string, Omit<CohortMember, "similarityScore">>();

  for (const member of members) {
    const key = [
      member.evidenceId,
      member.factId,
      member.value.currency,
      member.value.scale,
      String(member.value.amount)
    ].join("\n");

    if (!byKey.has(key)) {
      byKey.set(key, member);
    }
  }

  return [...byKey.values()].sort((left, right) =>
    compareStrings(left.label, right.label)
  );
}

function deduplicateMembers(
  members: readonly CohortMember[]
): CohortMember[] {
  const byLabel = new Map<string, CohortMember>();

  for (const member of members) {
    const key = member.label
      .normalize("NFKC")
      .toLowerCase()
      .replace(/\s+/gu, " ")
      .trim();
    const existing = byLabel.get(key);

    if (
      existing === undefined ||
      member.similarityScore > existing.similarityScore
    ) {
      byLabel.set(key, member);
    }
  }

  return [...byLabel.values()];
}

function uniqueSourceReferences(
  sources: readonly CohortSourceReference[]
): CohortSourceReference[] {
  return [
    ...new Map(sources.map((source) => [source.id, source])).values()
  ].sort((left, right) => compareStrings(left.id, right.id));
}

function uniqueComparisonDimensions(
  dimensions: readonly string[]
): (
  | "industry"
  | "funding-stage"
  | "scale"
  | "geography"
  | "broad-market"
)[] {
  return [...new Set(dimensions)]
    .filter(
      (
        dimension
      ): dimension is
        | "industry"
        | "funding-stage"
        | "scale"
        | "geography"
        | "broad-market" =>
        dimension === "industry" ||
        dimension === "funding-stage" ||
        dimension === "scale" ||
        dimension === "geography" ||
        dimension === "broad-market"
    )
    .sort(compareStrings);
}

function uniqueSortedStages(
  stages: readonly StaticCohortAnchor["stage"][]
): StaticCohortAnchor["stage"][] {
  return [...new Set(stages)].sort(
    (left, right) => stageRank(left) - stageRank(right)
  );
}

function stageRank(stage: CohortFundingStage): number {
  return [
    "pre-seed",
    "seed",
    "series-a",
    "series-b",
    "series-c",
    "series-d-plus",
    "unknown"
  ].indexOf(stage);
}

function formatRange(
  range: ReturnType<typeof moneyRangeSchema.parse>
): string {
  return [
    `${range.low.currency} ${String(range.low.amount)} ${range.low.scale}`,
    `${range.base.currency} ${String(range.base.amount)} ${range.base.scale}`,
    `${range.high.currency} ${String(range.high.amount)} ${range.high.scale}`
  ].join(" / ");
}

function roundAmount(value: number): number {
  return Number(value.toFixed(4));
}

function roundScore(value: number): number {
  return Number(value.toFixed(4));
}

function compareMembers(left: CohortMember, right: CohortMember): number {
  if (left.similarityScore !== right.similarityScore) {
    return right.similarityScore - left.similarityScore;
  }

  return compareStrings(left.label, right.label);
}

function compareAnchors(
  left: StaticCohortAnchor,
  right: StaticCohortAnchor
): number {
  const stageComparison = stageRank(left.stage) - stageRank(right.stage);

  return stageComparison !== 0
    ? stageComparison
    : compareStrings(left.id, right.id);
}

function compareEvidenceRecords(
  left: EvidenceLedger["evidence"][number],
  right: EvidenceLedger["evidence"][number]
): number {
  return compareStrings(left.id, right.id);
}

function compareFacts(
  left: EvidenceLedger["evidence"][number]["observedFacts"][number],
  right: EvidenceLedger["evidence"][number]["observedFacts"][number]
): number {
  return compareStrings(left.id, right.id);
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}
