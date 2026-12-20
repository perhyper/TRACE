import {
  activeAnswerConclusionSchema,
  moneyRangeSchema,
  peerMarketComparisonWindowDays
} from "../domain/schemas.js";
import type {
  ActiveAnswerConclusion,
  ActiveAnswerRoute,
  CurrencyCode,
  MoneyAmount,
  SourceClass
} from "../domain/schemas.js";
import type { EvidenceLedger } from "../providers/evidence-bundle.js";
import { exactValuationAmount, financingBasis, sameMoney } from "../domain/valuation-amount.js";
import { canSupplyTargetAnalysis } from "./fact-scope.js";
import { sourceKeysByEvidenceId } from "./peer-evidence-scope.js";

type WorkingRoute = ActiveAnswerRoute["route"];
export type CohortFundingStage =
  | "pre-seed"
  | "seed"
  | "series-a"
  | "series-b"
  | "series-c"
  | "series-d-plus"
  | "unknown";

export const cohortValuationWindowDays = peerMarketComparisonWindowDays;

interface CohortMember {
  readonly basis: Exclude<ReturnType<typeof financingBasis>, "mixed">;
  readonly label: string;
  readonly peerName?: string;
  readonly value: MoneyAmount;
  readonly evidenceId: string;
  readonly factId: string;
  readonly sourceQuality: "high" | "medium" | "low";
  readonly similarityScore: number;
  readonly stage: CohortFundingStage;
  readonly route?: WorkingRoute;
}

interface TargetIdentityMarker {
  readonly value: string;
  readonly kind: "name" | "identifier";
  readonly scheme?: EvidenceLedger["target"]["identifiers"][number]["scheme"];
}

export function buildCohortPriorConclusion(
  ledger: EvidenceLedger,
  route: WorkingRoute
): ActiveAnswerConclusion | undefined {
  const targetStage = inferTargetCohortFundingStage(ledger);
  const available = extractDynamicMembers(ledger, route, targetStage);
  const members = comparableGroup(available).slice(0, 7);
  const first = members[0];
  if (!first) return undefined;

  const normalizedMembers = members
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
  const omittedBases = normalizedMembers.length < 2 ? [] : normalizedMembers.map((_, index) => {
    const remaining = normalizedMembers.filter((_, i) => i !== index);
    return cohortRange(remaining, targetStage, remaining.some((member) => member.stage === targetStage))
      .range.base.amount;
  });
  const evidenceIds = uniqueSorted(
    normalizedMembers.map((member) => member.evidenceId)
  );
  const sourceReferences: [] = [];
  const hasIndustryMatchedMember = normalizedMembers.some(
    (member) => member.route === route
  );
  const comparisonDimensions = uniqueComparisonDimensions([
    hasIndustryMatchedMember ? "industry" : "broad-market",
    ...(targetStage === "unknown" ? [] : ["funding-stage"]),
    ...(ledger.cohortScope?.selectionDimensions.scale === undefined
      ? []
      : ["scale"]),
    ...(ledger.cohortScope?.selectionDimensions.geography === undefined
      ? []
      : ["geography"])
  ]);
  const stageCoverageNote =
    targetStage !== "unknown" && !hasExactStageMember
      ? " No exact-stage peer observation was available; the nearest available funding stage was used and the range remains deliberately broad."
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
      `the selected fresh researched peer observations imply ${formatRange(rangeResult.range)}. ` +
      "This is a broad company-level financing valuation prior, not enterprise value or security-level fair value.",
    range: rangeResult.range,
    method: "cohort-prior",
    evidenceIds,
    sourceReferences,
    cohort: {
      industryRoute: route,
      inferredStage: targetStage,
      anchorCount: normalizedMembers.length,
      financingBasis: first.basis,
      ...(omittedBases.length === 0 ? {} : {
        omissionTest: {
          lowBase: moneyAmount(Math.min(...omittedBases), first.value.currency),
          highBase: moneyAmount(Math.max(...omittedBases), first.value.currency)
        }
      }),
      comparisonDimensions,
      members: normalizedMembers.map((member) => ({
        label: member.label,
        ...(member.peerName === undefined
          ? {}
          : { peerName: member.peerName }),
        value: member.value,
        evidenceId: member.evidenceId,
        factId: member.factId,
        sourceQuality: member.sourceQuality,
        similarityScore: member.similarityScore
      })),
      rangePolicy: `${rangeResult.policy}${stageCoverageNote}`
    },
    assumptions: uniqueSorted([
      `The target is provisionally classified to the ${route} cohort.`,
      targetStage === "unknown"
        ? "Funding stage is unresolved, so TRACE combines eligible researched peer observations and widens the outer range."
        : `Funding stage is inferred as ${targetStage} from cutoff-eligible target evidence.`,
      ...(targetStage !== "unknown" && !hasExactStageMember
        ? [
            "The selected cohort uses the nearest fresh researched peer funding stage because an exact-stage observation was unavailable."
          ]
        : []),
      `Only researched peer valuation observations dated within ${String(cohortValuationWindowDays)} days of the measurement date are eligible.`,
      "Published financing valuations are treated as company-level headline observations only.",
      ledger.cohortScope === undefined
        ? "Anchor count means selected peer valuation observations, not necessarily a count of distinct underlying companies."
        : "With a declared cohort scope, anchor count means distinct named cohort peers after peer and source deduplication.",
      "No cohort value is copied into enterprise value, total equity value, or a specific security."
    ]),
    limitations: uniqueSorted([
      "The target may differ materially from the cohort in product, geography, growth, profitability, capital needs, financing terms, and investor demand.",
      "Published private-market cohorts are selected samples of companies that completed financings and can carry survivorship and reporting bias.",
      `Selected ${String(members.length)} of ${String(available.length)} eligible observations in a single currency and financing category (${first.basis}). Terms and investor rights may still differ.`,
      first.basis === "unspecified"
        ? "The financing basis is unspecified. Verify the treatment of new cash before relying on this comparison."
        : "Confirm share-class economics and any embedded preferences before transferring the comparison.",
      "The cohort range is a policy sensitivity, not a confidence interval.",
      ...(normalizedMembers.some(
        (member) => member.sourceQuality === "low"
      )
        ? [
            "At least one dynamic anchor comes from a low-authority source class; its weight is reduced and it should be replaced with primary or market-data evidence."
          ]
        : []),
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
  const sourceKeys = sourceKeysByEvidenceId(ledger);
  const eligibleMembers = comparableGroup(extractDynamicMembers(ledger, route, stage));
  const distinctSourceKeys = new Set(
    eligibleMembers.map(
      (member) =>
        sourceKeys.get(member.evidenceId) ??
        `evidence:${member.evidenceId}`
    )
  );

  if (ledger.cohortScope === undefined) {
    return distinctSourceKeys.size;
  }

  const distinctPeerNames = new Set(
    eligibleMembers
      .map((member) => member.peerName)
      .filter((peerName): peerName is string => peerName !== undefined)
      .map(normalizeComparableText)
  );
  const distinctPeerSourcePairs = new Set(
    eligibleMembers
      .flatMap((member) =>
        member.peerName === undefined
          ? []
          : [
              normalizeComparableText(member.peerName) +
                "\n" +
                (
                  sourceKeys.get(member.evidenceId) ??
                  "evidence:" + member.evidenceId
                )
            ]
      )
  );

  return Math.min(
    distinctPeerNames.size,
    distinctSourceKeys.size,
    distinctPeerSourcePairs.size
  );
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
      (
        route === "general-private-company" ||
        member.route === undefined ||
        member.route === route
      ) &&
      (
        targetStage === "unknown" ||
        member.stage === "unknown" ||
        stageDistance(member.stage, targetStage) <= 1
      )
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
  const targetIdentityMarkers =
    targetIdentityMarkersForLedger(ledger);
  const declaredPeerNamesByNormalizedName = new Map(
    (ledger.cohortScope?.namedPeers ?? []).map((peer) => [
      normalizeComparableText(peer.name),
      peer.name
    ])
  );
  const excludedPeerNames =
    ledger.cohortScope?.excludedPeers.map((peer) => peer.name) ?? [];
  const sourceKeys = sourceKeysByEvidenceId(ledger);

  for (const record of [...ledger.evidence].sort(compareEvidenceRecords)) {
    if (
      !recordIsCutoffEligible(record, ledger.measurementDate) ||
      recordHasTargetIdentity(record, targetIdentityMarkers)
    ) {
      continue;
    }

    const recordRoute = inferRouteFromText(
      `${record.sourceTitle}\n${record.shortExcerpt}`
    );

    for (const fact of [...record.observedFacts].sort(compareFacts)) {
      if (
        fact.metric !== "company-valuation" ||
        (fact.subjectRole !== "peer" && fact.subjectRole !== "market") ||
        fact.researchIntent !== "peer-cohort" ||
        !(
          fact.epistemicClass === "observed" ||
          fact.epistemicClass === "extracted" ||
          fact.epistemicClass === "calculated"
        ) ||
        typeof fact.value !== "number" ||
        !Number.isFinite(fact.value) ||
        fact.value <= 0 ||
        factPeriodAfterCutoff(fact.period, ledger.measurementDate) ||
        !isFreshCohortValuationObservation(
          record,
          fact,
          ledger.measurementDate
        )
      ) {
        continue;
      }

      const money = parseMoney(
        fact.value,
        fact.unit,
        fact.statement
      );
      const peerName =
        ledger.cohortScope === undefined
          ? undefined
          : scopedPeerNameForFact(
              fact,
              declaredPeerNamesByNormalizedName,
              excludedPeerNames
            );

      if (
        money === undefined ||
        (
          ledger.cohortScope !== undefined &&
          peerName === undefined
        )
      ) {
        continue;
      }

      const literal = exactValuationAmount(fact.statement);
      if (literal && !sameMoney(literal, money)) continue;
      const route =
        inferRouteFromText(fact.statement) ?? recordRoute;

      const basis = financingBasis(fact.statement);
      if (basis === "mixed") continue;
      members.push({
        basis,
        label:
          peerName === undefined
            ? `${record.sourceTitle}: ${fact.id}`
            : `${peerName}: ${record.sourceTitle}`,
        ...(peerName === undefined ? {} : { peerName }),
        value: money,
        evidenceId: record.id,
        factId: fact.id,
        sourceQuality: sourceQuality(record.sourceClass),
        stage: inferFundingStage(fact.statement),
        ...(route === undefined ? {} : { route })
      });
    }
  }

  return deduplicateDynamicMembers(
    members,
    ledger.cohortScope === undefined,
    sourceKeys
  );
}

function scopedPeerNameForFact(
  fact: EvidenceLedger["evidence"][number]["observedFacts"][number],
  declaredPeerNamesByNormalizedName: ReadonlyMap<string, string>,
  excludedPeerNames: readonly string[]
): string | undefined {
  if (fact.cohortPeerName === undefined) {
    return undefined;
  }

  const declaredName = declaredPeerNamesByNormalizedName.get(
    normalizeComparableText(fact.cohortPeerName)
  );
  const mentionedDeclaredNames = [
    ...declaredPeerNamesByNormalizedName.values()
  ].filter((peerName) =>
    textMentionsDeclaredPeer(fact.statement, peerName)
  );

  if (
    declaredName === undefined ||
    mentionedDeclaredNames.length !== 1 ||
    excludedPeerNames.some((peerName) =>
      textMentionsDeclaredPeer(fact.statement, peerName)
    ) ||
    normalizeComparableText(
      mentionedDeclaredNames[0] ?? ""
    ) !== normalizeComparableText(declaredName)
  ) {
    return undefined;
  }

  return declaredName;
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

function isFreshCohortValuationObservation(
  record: EvidenceLedger["evidence"][number],
  fact: EvidenceLedger["evidence"][number]["observedFacts"][number],
  measurementDate: string
): boolean {
  const observationDate =
    fact.period?.instantDate ??
    fact.period?.endDate ??
    fact.period?.startDate ??
    record.effectiveDate ??
    record.publishedDate;

  if (observationDate === undefined) {
    return false;
  }

  const ageDays = daysBetween(observationDate, measurementDate);

  return ageDays >= 0 && ageDays <= cohortValuationWindowDays;
}

function targetIdentityMarkersForLedger(
  ledger: EvidenceLedger
): TargetIdentityMarker[] {
  const names = [
    ledger.target.legalName,
    ...(ledger.target.aliases ?? [])
  ];
  const markers: TargetIdentityMarker[] = [
    ...names.flatMap((name) => {
      const baseName = stripCorporateSuffixes(name);

      return [
        {
          value: name,
          kind: "name" as const
        },
        ...(baseName === name
          ? []
          : [
              {
                value: baseName,
                kind: "name" as const
              }
            ])
      ];
    }),
    ...ledger.target.identifiers.map((identifier) => ({
      value: identifier.value,
      kind: "identifier" as const,
      scheme: identifier.scheme
    }))
  ];
  const byKey = new Map<string, TargetIdentityMarker>();

  for (const marker of markers) {
    const normalized = normalizeComparableText(marker.value);

    if (normalized.length < 3) {
      continue;
    }

    byKey.set(
      `${marker.kind}\n${marker.scheme ?? ""}\n${normalized}`,
      marker
    );
  }

  return [...byKey.values()].sort((left, right) =>
    compareStrings(
      `${left.kind}\n${left.scheme ?? ""}\n${left.value}`,
      `${right.kind}\n${right.scheme ?? ""}\n${right.value}`
    )
  );
}

function stripCorporateSuffixes(value: string): string {
  const suffixes = new Set([
    "ag",
    "corp",
    "corporation",
    "gmbh",
    "inc",
    "incorporated",
    "llc",
    "limited",
    "ltd",
    "nv",
    "plc",
    "pte",
    "sa"
  ]);
  const tokens = value
    .normalize("NFKC")
    .replace(/[.,]/gu, " ")
    .split(/\s+/gu)
    .filter(Boolean);

  while (
    tokens.length > 1 &&
    suffixes.has((tokens.at(-1) ?? "").toLowerCase())
  ) {
    tokens.pop();
  }

  return tokens.join(" ");
}

function recordHasTargetIdentity(
  record: EvidenceLedger["evidence"][number],
  targetIdentityMarkers: readonly TargetIdentityMarker[]
): boolean {
  if (
    record.observedFacts.some((fact) => fact.subjectRole === "target")
  ) {
    return true;
  }

  const recordText = [
    record.id,
    decodeUrlForIdentityMatching(record.sourceUrl),
    record.sourceTitle,
    record.locator,
    record.shortExcerpt,
    ...record.observedFacts.flatMap((fact) => [
      fact.statement,
      ...textualFactValues(fact.value)
    ])
  ].filter((value): value is string => value !== undefined);

  return recordText.some((text) =>
    textMentionsTargetIdentity(text, targetIdentityMarkers)
  );
}

function textualFactValues(
  value:
    | EvidenceLedger["evidence"][number]["observedFacts"][number]["value"]
    | undefined
): string[] {
  if (typeof value === "string") {
    return [value];
  }

  if (Array.isArray(value)) {
    return value.filter(
      (entry): entry is string => typeof entry === "string"
    );
  }

  return [];
}

function textMentionsTargetIdentity(
  text: string,
  targetIdentityMarkers: readonly TargetIdentityMarker[]
): boolean {
  const normalizedTokens = normalizeComparableText(text)
    .split(" ")
    .filter(Boolean);

  return targetIdentityMarkers.some((marker) => {
    const normalizedMarker = normalizeComparableText(marker.value);
    const markerTokens = normalizedMarker.split(" ").filter(Boolean);
    const compactMarker = markerTokens.join("");

    if (
      marker.kind === "identifier" &&
      marker.scheme === "ticker"
    ) {
      return hasCaseSensitiveToken(text, marker.value);
    }

    if (markerTokens.length === 1) {
      return normalizedTokens.includes(compactMarker);
    }

    return (
      containsTokenSequence(normalizedTokens, markerTokens) ||
      (
        compactMarker.length >= 6 &&
        normalizedTokens.includes(compactMarker)
      )
    );
  });
}

function containsTokenSequence(
  textTokens: readonly string[],
  markerTokens: readonly string[]
): boolean {
  return textTokens.some((_, startIndex) =>
    markerTokens.every(
      (token, offset) => textTokens[startIndex + offset] === token
    )
  );
}

function hasCaseSensitiveToken(
  text: string,
  marker: string
): boolean {
  const normalizedMarker = marker.normalize("NFKC").trim();

  if (normalizedMarker.length === 0) {
    return false;
  }

  const escaped = normalizedMarker.replace(
    /[.*+?^${}()|[\]\\]/gu,
    "\\$&"
  );

  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`,
    "u"
  ).test(text.normalize("NFKC"));
}

function decodeUrlForIdentityMatching(sourceUrl: string): string {
  try {
    return decodeURIComponent(sourceUrl);
  } catch {
    return sourceUrl;
  }
}

function normalizeComparableText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function textMentionsDeclaredPeer(
  text: string,
  peerName: string
): boolean {
  const textTokens = normalizeComparableText(text)
    .split(" ")
    .filter(Boolean);
  const peerTokens = normalizeComparableText(
    stripCorporateSuffixes(peerName)
  )
    .split(" ")
    .filter(Boolean);

  if (peerTokens.length === 0) {
    return false;
  }

  if (peerTokens.length === 1) {
    return textTokens.includes(peerTokens[0] ?? "");
  }

  return containsTokenSequence(textTokens, peerTokens);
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

function comparableGroup(members: readonly CohortMember[]): CohortMember[] {
  const groups = new Map<string, CohortMember[]>();
  for (const member of members) {
    const key = `${member.value.currency}/${member.basis}`;
    const group = groups.get(key) ?? [];
    group.push(member);
    groups.set(key, group);
  }
  return [...groups.values()].sort((left, right) =>
    right.length - left.length ||
    Number(left[0]?.basis === "unspecified") - Number(right[0]?.basis === "unspecified") ||
    Number(right[0]?.value.currency === "USD") - Number(left[0]?.value.currency === "USD")
  )[0] ?? [];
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
  members: readonly Omit<CohortMember, "similarityScore">[],
  preserveUnscopedObservations: boolean,
  sourceKeysByEvidenceId: ReadonlyMap<string, string>
): Omit<CohortMember, "similarityScore">[] {
  const byKey = new Map<string, Omit<CohortMember, "similarityScore">>();
  const admittedPeerNames = new Set<string>();
  const admittedSourceKeys = new Set<string>();

  for (const member of members) {
    const observationKey = [
      member.evidenceId,
      member.factId,
      member.value.currency,
      member.value.scale,
      String(member.value.amount)
    ].join("\n");

    if (preserveUnscopedObservations || member.peerName === undefined) {
      if (!byKey.has(observationKey)) {
        byKey.set(observationKey, member);
      }
      continue;
    }

    const peerKey = normalizeComparableText(member.peerName);
    const sourceKey =
      sourceKeysByEvidenceId.get(member.evidenceId) ??
      `evidence:${member.evidenceId}`;

    if (
      admittedPeerNames.has(peerKey) ||
      admittedSourceKeys.has(sourceKey)
    ) {
      continue;
    }

    admittedPeerNames.add(peerKey);
    admittedSourceKeys.add(sourceKey);
    byKey.set(`${peerKey}\n${sourceKey}`, member);
  }

  return [...byKey.values()].sort((left, right) =>
    compareStrings(left.label, right.label)
  );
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

function daysBetween(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);

  return Math.floor((end - start) / 86_400_000);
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
