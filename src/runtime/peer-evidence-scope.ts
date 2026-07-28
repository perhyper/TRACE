import type {
  AnalysisRoute,
  EpistemicClass,
  FactPeriod
} from "../domain/schemas.js";
import type {
  EvidenceLedger
} from "../providers/evidence-bundle.js";
import {
  canSupplyPeerMarketPosition,
  canSupplyTargetAnalysis
} from "./fact-scope.js";
import {
  isDefinitionSensitivePeerMetric,
  normalizeAdmissiblePeerMetric,
  sortAndDeduplicatePeerObservations
} from "./peer-metric-normalization.js";
import type {
  LocatedTargetObservation
} from "./peer-metric-normalization.js";
import type {
  PeerMarketMetric,
  PeerMarketObservation,
  PeerMarketPositionBasis,
  PeerMarketPositionRoute
} from "./peer-market-position.js";
import {
  inferResearchRouteHint
} from "./routing.js";
import type {
  ResearchRouteHint
} from "./routing.js";

const eligibleEpistemicClasses = new Set<EpistemicClass>([
  "observed",
  "extracted",
  "calculated"
]);

interface TargetIdentityMarker {
  readonly value: string;
  readonly kind: "name" | "identifier";
  readonly scheme?: EvidenceLedger["target"]["identifiers"][number]["scheme"];
}

export function peerRouteForAssessment(
  ledger: EvidenceLedger,
  selectedRoute: AnalysisRoute | undefined
): PeerMarketPositionRoute {
  /*
   * inferResearchRouteHint intentionally returns only operating-sector routes.
   * A recent transaction therefore remains an overlay and peer selection uses
   * the underlying business route without importing the analyzer or route
   * plug-in registry.
   */
  if (
    selectedRoute !== undefined &&
    selectedRoute !== "recent-transaction" &&
    selectedRoute !== "insufficient-evidence"
  ) {
    return selectedRoute;
  }

  return inferResearchRouteHint(ledger) ?? "general-private-company";
}

export function collectPeerObservations(
  ledger: EvidenceLedger,
  route: PeerMarketPositionRoute
): PeerMarketObservation[] {
  const sourceKeys = sourceKeysByEvidenceId(ledger);
  const targetIdentityMarkers = targetIdentityMarkersForLedger(ledger);
  const observations: PeerMarketObservation[] = [];

  for (const record of [...ledger.evidence].sort(compareEvidenceRecords)) {
    if (
      !recordIsCutoffEligible(record, ledger.measurementDate) ||
      recordHasTargetContamination(record, targetIdentityMarkers)
    ) {
      continue;
    }

    const sourceKey =
      sourceKeys.get(record.id) ?? `url:${canonicalUrl(record.sourceUrl)}`;

    for (const fact of [...record.observedFacts].sort(compareFacts)) {
      const metric = fact.metric;

      if (
        metric === undefined ||
        (fact.subjectRole !== "peer" && fact.subjectRole !== "market") ||
        !canSupplyPeerMarketPosition(fact.researchIntent) ||
        !eligibleEpistemicClasses.has(fact.epistemicClass) ||
        typeof fact.value !== "number" ||
        !Number.isFinite(fact.value) ||
        factPeriodAfterCutoff(fact.period, ledger.measurementDate)
      ) {
        continue;
      }

      const normalized = normalizeAdmissiblePeerMetric(
        metric,
        fact.value,
        fact.unit,
        fact.statement,
        fact.period
      );

      if (
        normalized === undefined ||
        !routeEvidenceIsCompatible(
          `${record.sourceTitle}\n${record.shortExcerpt}\n${fact.statement}`,
          metric,
          route
        )
      ) {
        continue;
      }

      const explicitReferenceDate =
        factReferenceDate(fact.period) ?? record.effectiveDate;
      const referenceDate =
        explicitReferenceDate ?? record.publishedDate;
      const comparisonQualifier =
        isDefinitionSensitivePeerMetric(metric) &&
        explicitReferenceDate === undefined
          ? undefined
          : normalized.comparisonQualifier;

      if (
        !referenceDateIsCurrentEnough(
          referenceDate,
          ledger.measurementDate,
          normalized.basis
        )
      ) {
        continue;
      }

      observations.push({
        basis: normalized.basis,
        metric,
        subjectRole: fact.subjectRole,
        value: fact.value,
        ...(fact.unit === undefined ? {} : { unit: fact.unit }),
        normalizedValue: normalized.normalizedValue,
        normalizedUnit: normalized.normalizedUnit,
        ...(comparisonQualifier === undefined
          ? {}
          : {
              comparisonQualifier
            }),
        evidenceId: record.id,
        factId: fact.id,
        sourceKey,
        publishedDate: record.publishedDate,
        referenceDate
      });
    }
  }

  return sortAndDeduplicatePeerObservations(observations);
}

export function collectTargetObservations(
  ledger: EvidenceLedger
): LocatedTargetObservation[] {
  const observations: LocatedTargetObservation[] = [];

  for (const record of [...ledger.evidence].sort(compareEvidenceRecords)) {
    if (!recordIsCutoffEligible(record, ledger.measurementDate)) {
      continue;
    }

    for (const fact of [...record.observedFacts].sort(compareFacts)) {
      const metric = fact.metric;

      if (
        metric === undefined ||
        !canSupplyTargetAnalysis(fact) ||
        !eligibleEpistemicClasses.has(fact.epistemicClass) ||
        typeof fact.value !== "number" ||
        !Number.isFinite(fact.value) ||
        factPeriodAfterCutoff(fact.period, ledger.measurementDate)
      ) {
        continue;
      }

      const normalized = normalizeAdmissiblePeerMetric(
        metric,
        fact.value,
        fact.unit,
        fact.statement,
        fact.period
      );

      if (normalized === undefined) {
        continue;
      }

      const explicitReferenceDate =
        factReferenceDate(fact.period) ?? record.effectiveDate;
      const referenceDate =
        explicitReferenceDate ?? record.publishedDate;
      const comparisonQualifier =
        isDefinitionSensitivePeerMetric(metric) &&
        explicitReferenceDate === undefined
          ? undefined
          : normalized.comparisonQualifier;

      if (
        !referenceDateIsCurrentEnough(
          referenceDate,
          ledger.measurementDate,
          normalized.basis
        )
      ) {
        continue;
      }

      observations.push({
        metric,
        value: fact.value,
        ...(fact.unit === undefined ? {} : { unit: fact.unit }),
        normalizedValue: normalized.normalizedValue,
        normalizedUnit: normalized.normalizedUnit,
        ...(comparisonQualifier === undefined
          ? {}
          : {
              comparisonQualifier
            }),
        evidenceId: record.id,
        factId: fact.id,
        publishedDate: record.publishedDate,
        referenceDate
      });
    }
  }

  return observations;
}

function recordIsCutoffEligible(
  record: EvidenceLedger["evidence"][number],
  measurementDate: string
): record is EvidenceLedger["evidence"][number] & {
  readonly publishedDate: string;
} {
  return (
    record.publishedDate !== undefined &&
    record.publishedDate <= measurementDate &&
    (
      record.effectiveDate === undefined ||
      record.effectiveDate <= measurementDate
    )
  );
}

function factPeriodAfterCutoff(
  period: FactPeriod | undefined,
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

function factReferenceDate(
  period: FactPeriod | undefined
): string | undefined {
  if (period === undefined) {
    return undefined;
  }

  return [
    period.instantDate,
    period.endDate,
    period.startDate
  ]
    .filter((date): date is string => date !== undefined)
    .sort(compareStrings)
    .at(-1);
}

function referenceDateIsCurrentEnough(
  referenceDate: string,
  measurementDate: string,
  basis: PeerMarketPositionBasis
): boolean {
  const reference = Date.parse(`${referenceDate}T00:00:00Z`);
  const measurement = Date.parse(`${measurementDate}T00:00:00Z`);

  if (!Number.isFinite(reference) || !Number.isFinite(measurement)) {
    return false;
  }

  const ageInDays = (measurement - reference) / 86_400_000;
  const maximumAgeInDays =
    basis === "valuation-transaction" ? 5 * 366 : 2 * 366;

  return ageInDays >= 0 && ageInDays <= maximumAgeInDays;
}

function targetIdentityMarkersForLedger(
  ledger: EvidenceLedger
): TargetIdentityMarker[] {
  const legalNameBase = stripCorporateSuffixes(
    ledger.target.legalName
  );
  const markers: TargetIdentityMarker[] = [
    {
      value: ledger.target.legalName,
      kind: "name"
    },
    ...(legalNameBase === ledger.target.legalName
      ? []
      : [
          {
            value: legalNameBase,
            kind: "name" as const
          }
        ]),
    ...(ledger.target.aliases ?? []).map((value) => ({
      value,
      kind: "name" as const
    })),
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
    compareTuple(
      [left.kind, left.scheme ?? "", left.value],
      [right.kind, right.scheme ?? "", right.value]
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

function recordHasTargetContamination(
  record: EvidenceLedger["evidence"][number],
  targetIdentityMarkers: readonly TargetIdentityMarker[]
): boolean {
  /*
   * Peer/market classification belongs to the source record as well as the
   * individual fact. A connector can mislabel a target fact whose statement
   * is generic while the surrounding document metadata still identifies the
   * target. Reject the complete record in that case so another fact from the
   * same target document cannot cross back into the peer comparison set.
   */
  if (
    record.observedFacts.some((fact) => fact.subjectRole === "target")
  ) {
    return true;
  }

  const recordText = [
    {
      text: record.id,
      allowCaseInsensitiveSingleName: true
    },
    {
      text: decodeUrlForIdentityMatching(record.sourceUrl),
      allowCaseInsensitiveSingleName: true
    },
    {
      text: record.sourceTitle,
      allowCaseInsensitiveSingleName: false
    },
    {
      text: record.locator,
      allowCaseInsensitiveSingleName: false
    },
    {
      text: record.shortExcerpt,
      allowCaseInsensitiveSingleName: false
    },
    ...record.observedFacts.map((fact) => ({
      text: fact.statement,
      allowCaseInsensitiveSingleName: false
    }))
  ].filter(
    (
      candidate
    ): candidate is {
      readonly text: string;
      readonly allowCaseInsensitiveSingleName: boolean;
    } => candidate.text !== undefined
  );

  return recordText.some((candidate) =>
    textMentionsTarget(
      candidate.text,
      targetIdentityMarkers,
      candidate.allowCaseInsensitiveSingleName
    )
  );
}

function textMentionsTarget(
  text: string,
  targetIdentityMarkers: readonly TargetIdentityMarker[],
  allowCaseInsensitiveSingleName: boolean
): boolean {
  const normalizedText = normalizeComparableText(text);
  const normalizedTokens = normalizedText.split(" ").filter(Boolean);

  return targetIdentityMarkers.some((marker) => {
    const normalizedMarker = normalizeComparableText(marker.value);
    const markerTokens = normalizedMarker.split(" ").filter(Boolean);
    const compactMarker = normalizedMarker.replace(/\s+/gu, "");

    if (
      marker.kind === "identifier" &&
      marker.scheme === "ticker"
    ) {
      return hasCaseSensitiveToken(text, marker.value);
    }

    if (markerTokens.length === 1) {
      if (
        marker.kind === "name" &&
        !allowCaseInsensitiveSingleName
      ) {
        return hasCaseSensitiveToken(text, marker.value);
      }

      return (
        compactMarker.length >= 4 &&
        normalizedTokens.includes(compactMarker)
      );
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

function routeEvidenceIsCompatible(
  text: string,
  metric: PeerMarketMetric,
  targetRoute: PeerMarketPositionRoute
): boolean {
  if (targetRoute === "general-private-company") {
    return true;
  }

  const routes = new Set(inferExplicitRoutes(text));
  const metricRoute = metricImpliedRoute(metric);

  if (metricRoute !== undefined) {
    routes.add(metricRoute);
  }

  return routes.has(targetRoute);
}

function metricImpliedRoute(
  metric: PeerMarketMetric
): ResearchRouteHint | undefined {
  switch (metric) {
    case "annual-recurring-revenue":
    case "ev-arr-multiple":
      return "software-saas";
    case "gmv":
    case "take-rate":
      return "marketplace";
    case "unrisked-npv":
    case "probability-of-success":
      return "biotech-rnpv";
    case "price-book-multiple":
      return "financial-services";
    default:
      return undefined;
  }
}

function inferExplicitRoutes(
  text: string
): ReadonlySet<ResearchRouteHint> {
  const routes = new Set<ResearchRouteHint>();

  addRouteWhen(
    routes,
    "financial-services",
    /\b(?:bank|banking|fintech|payments?|lending|deposit|e-money|insurance|insurer|brokerage|wealth management|asset management|remittance|credit union)\b/iu,
    text
  );
  addRouteWhen(
    routes,
    "software-saas",
    /\b(?:saas|software|subscription|cloud(?: computing)?|arr|developer tools?|enterprise applications?)\b/iu,
    text
  );
  addRouteWhen(
    routes,
    "marketplace",
    /\b(?:marketplace|gmv|take rate|buyers?|sellers?)\b/iu,
    text
  );
  addRouteWhen(
    routes,
    "biotech-rnpv",
    /\b(?:biotech|therapeutics?|diagnostics?|clinical trials?|drug|crispr|pharma(?:ceuticals?)?|life sciences?|oncology|gene therap(?:y|ies)|medtech|medical devices?|biologics?|genomics?)\b/iu,
    text
  );
  addRouteWhen(
    routes,
    "asset-based",
    /\b(?:real estate|property|properties|mineral|natural resources?|mining|oil and gas|commodit(?:y|ies)|net asset value|portfolio assets?)\b/iu,
    text
  );

  return routes;
}

function addRouteWhen(
  routes: Set<ResearchRouteHint>,
  route: ResearchRouteHint,
  pattern: RegExp,
  text: string
): void {
  if (pattern.test(text)) {
    routes.add(route);
  }
}

function sourceKeysByEvidenceId(
  ledger: EvidenceLedger
): ReadonlyMap<string, string> {
  const records = [...ledger.evidence].sort(compareEvidenceRecords);
  const parent = records.map((_, index) => index);
  const aliasesByIndex = records.map((record) =>
    uniqueSorted([
      `url:${canonicalUrl(record.sourceUrl)}`,
      sourcePublisherAlias(record),
      ...(record.documentHash === undefined
        ? []
        : [
            `hash:${record.documentHash.algorithm}:${record.documentHash.value}`
          ])
    ])
  );
  const firstIndexByAlias = new Map<string, number>();

  for (const [index, aliases] of aliasesByIndex.entries()) {
    for (const alias of aliases) {
      const existing = firstIndexByAlias.get(alias);

      if (existing === undefined) {
        firstIndexByAlias.set(alias, index);
      } else {
        union(parent, index, existing);
      }
    }
  }

  const aliasesByRoot = new Map<number, string[]>();

  for (const [index, aliases] of aliasesByIndex.entries()) {
    const root = findRoot(parent, index);
    const existing = aliasesByRoot.get(root);

    if (existing === undefined) {
      aliasesByRoot.set(root, [...aliases]);
    } else {
      existing.push(...aliases);
    }
  }

  return new Map(
    records.map((record, index) => {
      const root = findRoot(parent, index);
      const aliases = uniqueSorted(aliasesByRoot.get(root) ?? []);
      const representative = aliases[0] ?? `evidence:${record.id}`;

      return [record.id, `source:${representative}`] as const;
    })
  );
}

function sourcePublisherAlias(
  record: EvidenceLedger["evidence"][number]
): string {
  const url = new URL(record.sourceUrl);
  const hostname = url.hostname.toLowerCase();

  if (
    record.sourceClass === "regulatory-filing" &&
    /(?:^|\.)sec\.gov$/u.test(hostname)
  ) {
    const cik =
      /(?:\bCIK|\/)(?<cik>\d{6,10})(?:\b|\/)/iu.exec(
        decodeURIComponent(url.pathname)
      )?.groups?.["cik"];

    if (cik !== undefined) {
      return `issuer:sec-cik-${cik.padStart(10, "0")}`;
    }
  }

  return `publisher:${publisherDomain(record.sourceUrl)}`;
}

function publisherDomain(value: string): string {
  const hostname = new URL(value).hostname
    .toLowerCase()
    .replace(/^www\./u, "");
  const labels = hostname.split(".").filter(Boolean);

  if (
    labels.length <= 2 ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(hostname) ||
    hostname.includes(":")
  ) {
    return hostname;
  }

  const finalLabel = labels.at(-1) ?? "";
  const secondLast = labels.at(-2) ?? "";
  const commonCountrySecondLevels = new Set([
    "ac",
    "co",
    "com",
    "edu",
    "gov",
    "net",
    "org"
  ]);
  const registrableLabelCount =
    finalLabel.length === 2 &&
    commonCountrySecondLevels.has(secondLast)
      ? 3
      : 2;

  return labels.slice(-registrableLabelCount).join(".");
}

function union(
  parent: number[],
  left: number,
  right: number
): void {
  const leftRoot = findRoot(parent, left);
  const rightRoot = findRoot(parent, right);

  if (leftRoot === rightRoot) {
    return;
  }

  const lower = Math.min(leftRoot, rightRoot);
  const higher = Math.max(leftRoot, rightRoot);

  parent[higher] = lower;
}

function findRoot(
  parent: number[],
  index: number
): number {
  const candidate = parent[index];

  if (candidate === undefined) {
    throw new Error("Peer source deduplication lost a record index");
  }

  if (candidate === index) {
    return index;
  }

  const root = findRoot(parent, candidate);

  parent[index] = root;

  return root;
}

function canonicalUrl(value: string): string {
  const url = new URL(value);

  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();
  url.hash = "";

  if (url.pathname.length > 1) {
    url.pathname = url.pathname.replace(/\/+$/u, "");
  }

  const parameters = [...url.searchParams.entries()].sort(
    ([leftKey, leftValue], [rightKey, rightValue]) =>
      compareStrings(
        `${leftKey}\u0000${leftValue}`,
        `${rightKey}\u0000${rightValue}`
      )
  );

  url.search = "";

  for (const [key, parameterValue] of parameters) {
    url.searchParams.append(key, parameterValue);
  }

  return url.toString();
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

function compareTuple(
  left: readonly string[],
  right: readonly string[]
): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const comparison = compareStrings(
      left[index] ?? "",
      right[index] ?? ""
    );

    if (comparison !== 0) {
      return comparison;
    }
  }

  return 0;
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
