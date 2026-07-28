import type {
  FactPeriod
} from "../domain/schemas.js";
import type {
  PeerMarketMetric,
  PeerMarketMetricAssessment,
  PeerMarketObservation,
  PeerMarketPositionBasis,
  PeerMarketTargetObservation
} from "./peer-market-position.js";

export interface LocatedTargetObservation {
  readonly metric: PeerMarketMetric;
  readonly value: number;
  readonly unit?: string;
  readonly normalizedValue: number;
  readonly normalizedUnit?: string;
  readonly comparisonQualifier?: string;
  readonly evidenceId: string;
  readonly factId: string;
  readonly publishedDate: string;
  readonly referenceDate: string;
}

export interface NormalizedPeerMetric {
  readonly basis: PeerMarketPositionBasis;
  readonly normalizedValue: number;
  readonly normalizedUnit: string;
  readonly comparisonQualifier?: string;
}

export const peerMarketBases: readonly PeerMarketPositionBasis[] = [
  "operating-performance",
  "valuation-transaction",
  "market-multiple"
];

const operatingPerformanceMetrics = new Set<string>([
  "employee-count",
  "annual-recurring-revenue",
  "revenue",
  "revenue-growth",
  "ebitda",
  "book-equity",
  "tangible-book-value",
  "net-income",
  "gmv",
  "take-rate",
  "net-asset-value",
  "gross-assets",
  "unrisked-npv",
  "probability-of-success"
]);

const valuationTransactionMetrics = new Set<string>([
  "company-valuation",
  "transaction-value"
]);

const marketMultipleMetrics = new Set<string>([
  "ev-revenue-multiple",
  "ev-arr-multiple",
  "ev-ebitda-multiple",
  "price-book-multiple",
  "price-earnings-multiple"
]);

const moneyMetrics = new Set<PeerMarketMetric>([
  "company-valuation",
  "transaction-value",
  "annual-recurring-revenue",
  "revenue",
  "ebitda",
  "book-equity",
  "tangible-book-value",
  "net-income",
  "gmv",
  "net-asset-value",
  "gross-assets",
  "liabilities",
  "unrisked-npv"
]);

const positiveMetrics = new Set<PeerMarketMetric>([
  "company-valuation",
  "transaction-value",
  "employee-count",
  "annual-recurring-revenue",
  "revenue",
  "gmv",
  "net-asset-value",
  "gross-assets",
  "unrisked-npv"
]);

const definitionSensitiveMetrics = new Set<PeerMarketMetric>([
  "revenue-growth",
  "revenue",
  "ebitda",
  "net-income",
  "gmv",
  "company-valuation",
  "transaction-value",
  "unrisked-npv",
  "probability-of-success",
  "ev-revenue-multiple",
  "ev-arr-multiple",
  "ev-ebitda-multiple",
  "price-book-multiple",
  "price-earnings-multiple"
]);

export function isDefinitionSensitivePeerMetric(
  metric: PeerMarketMetric
): boolean {
  return definitionSensitiveMetrics.has(metric);
}

interface NormalizedNumber {
  readonly value: number;
  readonly unit?: string;
}

export function normalizeAdmissiblePeerMetric(
  metric: PeerMarketMetric,
  value: number,
  unit: string | undefined,
  statement: string,
  period: FactPeriod | undefined
): NormalizedPeerMetric | undefined {
  const basis = basisForMetric(metric);

  if (basis === undefined) {
    return undefined;
  }

  const normalized = normalizeNumber(value, unit);

  if (
    normalized.unit === undefined ||
    !metricValueIsAdmissible(
      metric,
      normalized.value,
      normalized.unit
    )
  ) {
    return undefined;
  }

  const comparisonQualifier = metricComparisonQualifier(
    metric,
    statement,
    period
  );

  return {
    basis,
    normalizedValue: normalized.value,
    normalizedUnit: normalized.unit,
    ...(comparisonQualifier === undefined
      ? {}
      : { comparisonQualifier })
  };
}

export function buildMetricAssessments(
  observations: readonly PeerMarketObservation[],
  targetObservations: readonly LocatedTargetObservation[]
): PeerMarketMetricAssessment[] {
  const groups = new Map<string, PeerMarketObservation[]>();

  for (const observation of observations) {
    const key = metricGroupKey(
      observation.basis,
      observation.metric,
      observation.normalizedUnit,
      observation.comparisonQualifier
    );
    const existing = groups.get(key);

    if (existing === undefined) {
      groups.set(key, [observation]);
    } else {
      existing.push(observation);
    }
  }

  return [...groups.values()]
    .map((group) =>
      assessMetricGroup(group, targetObservations)
    )
    .sort(compareMetricAssessments);
}

export function sortAndDeduplicatePeerObservations(
  observations: readonly PeerMarketObservation[]
): PeerMarketObservation[] {
  const byKey = new Map<string, PeerMarketObservation>();

  for (const observation of observations) {
    const key = [
      observation.sourceKey,
      observation.basis,
      observation.metric,
      observation.normalizedUnit ?? "",
      observation.comparisonQualifier ?? "",
      String(observation.normalizedValue),
      observation.referenceDate
    ].join("\n");
    const existing = byKey.get(key);

    if (
      existing === undefined ||
      compareObservations(observation, existing) < 0
    ) {
      byKey.set(key, observation);
    }
  }

  return [...byKey.values()].sort(compareObservations);
}

function assessMetricGroup(
  rawGroup: readonly PeerMarketObservation[],
  targetObservations: readonly LocatedTargetObservation[]
): PeerMarketMetricAssessment {
  const group = [...rawGroup].sort(compareObservations);
  const first = group[0];

  if (first === undefined) {
    throw new Error("Cannot assess an empty peer metric group");
  }

  const values = group
    .map((observation) => observation.normalizedValue)
    .sort((left, right) => left - right);
  const low = values[0];
  const high = values.at(-1);

  if (low === undefined || high === undefined) {
    throw new Error("Peer metric group lost its numeric observations");
  }

  const target = selectTargetObservation(
    targetObservations.filter(
      (candidate) =>
        candidate.metric === first.metric &&
        compatibleUnit(
          candidate.normalizedUnit,
          first.normalizedUnit
        ) &&
        candidate.comparisonQualifier ===
          first.comparisonQualifier
    )
  );
  const sourceCount = new Set(
    group.map((observation) => observation.sourceKey)
  ).size;
  const position =
    sourceCount < 2 ||
    first.normalizedUnit === undefined ||
    (
      isDefinitionSensitivePeerMetric(first.metric) &&
      first.comparisonQualifier === undefined
    ) ||
    target === undefined ||
    !targetAndPeerDatesAreComparable(target, group, first.basis)
      ? "position-unresolved"
      : target.normalizedValue < low
        ? "below-observed-range"
        : target.normalizedValue > high
          ? "above-observed-range"
          : "within-observed-range";

  return {
    basis: first.basis,
    metric: first.metric,
    ...(first.normalizedUnit === undefined
      ? {}
      : { normalizedUnit: first.normalizedUnit }),
    ...(first.comparisonQualifier === undefined
      ? {}
      : { comparisonQualifier: first.comparisonQualifier }),
    observedRange: {
      low,
      high
    },
    observationCount: group.length,
    sourceCount,
    evidenceIds: uniqueSorted(
      group.map((observation) => observation.evidenceId)
    ),
    factIds: uniqueSorted(
      group.map((observation) => observation.factId)
    ),
    ...(target === undefined ? {} : { target }),
    position
  };
}

function selectTargetObservation(
  candidates: readonly LocatedTargetObservation[]
): PeerMarketTargetObservation | undefined {
  const sorted = [...candidates].sort(compareTargetObservations);
  const first = sorted[0];

  if (first === undefined) {
    return undefined;
  }

  const latest = sorted.filter(
    (candidate) =>
      candidate.referenceDate === first.referenceDate &&
      candidate.publishedDate === first.publishedDate
  );
  const values = new Set(
    latest.map((candidate) => candidate.normalizedValue)
  );

  if (values.size !== 1) {
    return undefined;
  }

  return {
    metric: first.metric,
    value: first.value,
    ...(first.unit === undefined ? {} : { unit: first.unit }),
    normalizedValue: first.normalizedValue,
    ...(first.normalizedUnit === undefined
      ? {}
      : { normalizedUnit: first.normalizedUnit }),
    ...(first.comparisonQualifier === undefined
      ? {}
      : { comparisonQualifier: first.comparisonQualifier }),
    evidenceIds: uniqueSorted(
      latest.map((candidate) => candidate.evidenceId)
    ),
    factIds: uniqueSorted(
      latest.map((candidate) => candidate.factId)
    ),
    referenceDate: first.referenceDate
  };
}

function basisForMetric(
  metric: PeerMarketMetric
): PeerMarketPositionBasis | undefined {
  if (operatingPerformanceMetrics.has(metric)) {
    return "operating-performance";
  }

  if (valuationTransactionMetrics.has(metric)) {
    return "valuation-transaction";
  }

  if (marketMultipleMetrics.has(metric)) {
    return "market-multiple";
  }

  return undefined;
}

function metricValueIsAdmissible(
  metric: PeerMarketMetric,
  value: number,
  normalizedUnit: string
): boolean {
  if (marketMultipleMetrics.has(metric)) {
    return normalizedUnit === "x" && value > 0 && value <= 100;
  }

  if (metric === "employee-count") {
    return normalizedUnit === "employees" && value > 0;
  }

  if (
    metric === "revenue-growth" ||
    metric === "take-rate" ||
    metric === "probability-of-success"
  ) {
    const compatiblePercentageUnit =
      normalizedUnit === "percent" ||
      (
        metric === "revenue-growth" &&
        normalizedUnit === "percentage-points"
      );

    if (!compatiblePercentageUnit) {
      return false;
    }

    if (metric === "take-rate" || metric === "probability-of-success") {
      return value >= 0 && value <= 100;
    }

    return value >= -100;
  }

  if (
    moneyMetrics.has(metric) &&
    !/^[A-Z]{3} millions$/u.test(normalizedUnit)
  ) {
    return false;
  }

  return !positiveMetrics.has(metric) || value > 0;
}

function metricComparisonQualifier(
  metric: PeerMarketMetric,
  statement: string,
  period: FactPeriod | undefined
): string | undefined {
  const normalized = statement
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ");

  switch (metric) {
    case "revenue-growth": {
      const isArr =
        /\b(?:arr|annual recurring revenue)\b/u.test(normalized);
      const cagrHorizon =
        (
          /\b(?<years>\d+)[ -]year\b[^.]{0,40}\bcagr\b/u.exec(
            normalized
          ) ??
          /\bcagr\b[^.]{0,40}\b(?<years>\d+)[ -]year\b/u.exec(
            normalized
          )
        )?.groups?.["years"];

      if (cagrHorizon !== undefined) {
        return `${isArr ? "arr" : "revenue"}-cagr-${cagrHorizon}-year`;
      }

      const isYearOverYear =
        /\b(?:gaap revenue|year[- ]over[- ]year|year on year|yoy)\b/u.test(
          normalized
        ) || periodIsApproximatelyOneYear(period);
      const explicitlyNotYearOverYear =
        /\b(?:not|isn't|is not)[^.]{0,30}\b(?:full[- ]year|year[- ]over[- ]year|yoy)\b/u.test(
          normalized
        );

      if (isYearOverYear && !explicitlyNotYearOverYear) {
        return isArr ? "arr-yoy-growth" : "revenue-yoy-growth";
      }

      if (
        /\b(?:quarter|quarterly|q[1-4])\b/u.test(normalized)
      ) {
        return isArr
          ? "arr-quarterly-growth"
          : "revenue-quarterly-growth";
      }

      return undefined;
    }
    case "revenue":
    case "ebitda":
    case "net-income":
    case "gmv":
      return periodDurationQualifier(period);
    case "company-valuation":
      if (/\bpost[- ]money\b/u.test(normalized)) {
        return "post-money-company-valuation";
      }

      if (/\bpre[- ]money\b/u.test(normalized)) {
        return "pre-money-company-valuation";
      }

      return /\b(?:secondary|tender offer|share sale)\b/u.test(
        normalized
      )
        ? "secondary-company-valuation"
        : undefined;
    case "transaction-value":
      if (
        /\b(?:minority|majority|stake|shares?|equity interest)\b/u.test(
          normalized
        )
      ) {
        return "stake-transaction";
      }

      if (
        /\b(?:asset|assets|portfolio|property|properties|license|licensing)\b/u.test(
          normalized
        )
      ) {
        return "asset-or-license-transaction";
      }

      return /\b(?:acquired|acquisition|takeover|merger)\b/u.test(
        normalized
      )
        ? "whole-company-transaction"
        : undefined;
    case "unrisked-npv":
      return "unrisked-program-npv";
    case "probability-of-success": {
      const stage =
        /\b(?<stage>preclinical|phase\s*(?:1|2|3|i{1,3}))\b/u.exec(
          normalized
        )?.groups?.["stage"];

      return stage === undefined
        ? undefined
        : `probability-of-success-${stage.replace(/\s+/gu, "-")}`;
    }
    case "ev-revenue-multiple":
    case "ev-arr-multiple":
    case "ev-ebitda-multiple":
    case "price-book-multiple":
    case "price-earnings-multiple":
      return marketMultiplePeriodQualifier(normalized);
    default:
      return undefined;
  }
}

function marketMultiplePeriodQualifier(
  normalizedStatement: string
): "forward-multiple" | "trailing-multiple" | undefined {
  const isForward =
    /\b(?:forward|ntm|next[- ]twelve[- ]months?|next[- ]12[- ]months?)\b/u.test(
      normalizedStatement
    );
  const isTrailing =
    /\b(?:trailing|ltm|ttm|last[- ]twelve[- ]months?|last[- ]12[- ]months?)\b/u.test(
      normalizedStatement
    );

  if (isForward === isTrailing) {
    return undefined;
  }

  return isForward ? "forward-multiple" : "trailing-multiple";
}

function periodIsApproximatelyOneYear(
  period: FactPeriod | undefined
): boolean {
  if (
    period?.startDate === undefined ||
    period.endDate === undefined
  ) {
    return false;
  }

  const start = Date.parse(`${period.startDate}T00:00:00Z`);
  const end = Date.parse(`${period.endDate}T00:00:00Z`);

  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return false;
  }

  const days = (end - start) / 86_400_000;

  return days >= 330 && days <= 400;
}

function periodDurationQualifier(
  period: FactPeriod | undefined
): string | undefined {
  if (
    period?.startDate === undefined ||
    period.endDate === undefined
  ) {
    return undefined;
  }

  const start = Date.parse(`${period.startDate}T00:00:00Z`);
  const end = Date.parse(`${period.endDate}T00:00:00Z`);

  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return undefined;
  }

  const days = (end - start) / 86_400_000;

  if (days >= 70 && days <= 110) {
    return "quarterly-period";
  }

  if (days >= 150 && days <= 215) {
    return "half-year-period";
  }

  if (days >= 330 && days <= 400) {
    return "annual-period";
  }

  return undefined;
}

function normalizeNumber(
  value: number,
  unit: string | undefined
): NormalizedNumber {
  if (unit === undefined || unit.trim().length === 0) {
    return { value };
  }

  const normalizedUnit = unit
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
  const currency = parseCurrency(unit);

  if (currency !== undefined) {
    return {
      value: roundNumber(
        value * moneyScaleToMillions(unit)
      ),
      unit: `${currency} millions`
    };
  }

  if (/\bpercentage points?\b|\bpercent points?\b/u.test(normalizedUnit)) {
    return {
      value,
      unit: "percentage-points"
    };
  }

  if (
    normalizedUnit === "%" ||
    /\bpercent(?:age)?\b/u.test(normalizedUnit)
  ) {
    return {
      value,
      unit: "percent"
    };
  }

  if (
    normalizedUnit === "x" ||
    normalizedUnit === "×" ||
    normalizedUnit === "times"
  ) {
    return {
      value,
      unit: "x"
    };
  }

  if (/\b(?:employees?|headcount|people)\b/u.test(normalizedUnit)) {
    return {
      value,
      unit: "employees"
    };
  }

  return {
    value,
    unit: normalizedUnit
  };
}

function parseCurrency(value: string): string | undefined {
  if (/\bUSD\b|US\$|\$/iu.test(value)) {
    return "USD";
  }

  if (/\bGBP\b|£/iu.test(value)) {
    return "GBP";
  }

  if (/\bEUR\b|€/iu.test(value)) {
    return "EUR";
  }

  if (
    !/\b(?:billions?|bn|millions?|mm|thousands?|000s|units?)\b/iu.test(
      value
    )
  ) {
    return undefined;
  }

  const isoCode = value.match(/\b[A-Z]{3}\b/u)?.[0];

  return isoCode;
}

function moneyScaleToMillions(value: string): number {
  if (/\bbillions?\b|\bbn\b/iu.test(value)) {
    return 1_000;
  }

  if (/\bmillions?\b|\bmm\b/iu.test(value)) {
    return 1;
  }

  if (/\bthousands?\b|\b000s\b|\bk\b/iu.test(value)) {
    return 0.001;
  }

  return 0.000001;
}

function compatibleUnit(
  left: string | undefined,
  right: string | undefined
): boolean {
  return left !== undefined && right !== undefined && left === right;
}

function targetAndPeerDatesAreComparable(
  target: PeerMarketTargetObservation,
  peers: readonly PeerMarketObservation[],
  basis: PeerMarketPositionBasis
): boolean {
  const targetDate = Date.parse(`${target.referenceDate}T00:00:00Z`);
  const maximumGapInDays =
    basis === "valuation-transaction" ? 5 * 366 : 2 * 366;

  return (
    Number.isFinite(targetDate) &&
    peers.every((peer) => {
      const peerDate = Date.parse(`${peer.referenceDate}T00:00:00Z`);

      return (
        Number.isFinite(peerDate) &&
        Math.abs(peerDate - targetDate) / 86_400_000 <=
          maximumGapInDays
      );
    })
  );
}

function metricGroupKey(
  basis: PeerMarketPositionBasis,
  metric: PeerMarketMetric,
  normalizedUnit: string | undefined,
  comparisonQualifier: string | undefined
): string {
  return [
    basis,
    metric,
    normalizedUnit ?? "<unit-unresolved>",
    comparisonQualifier ?? "<definition-unresolved>"
  ].join("\n");
}

function compareObservations(
  left: PeerMarketObservation,
  right: PeerMarketObservation
): number {
  return compareTuple(
    [
      left.basis,
      left.metric,
      left.normalizedUnit ?? "",
      left.comparisonQualifier ?? "",
      left.sourceKey,
      left.referenceDate,
      left.evidenceId,
      left.factId
    ],
    [
      right.basis,
      right.metric,
      right.normalizedUnit ?? "",
      right.comparisonQualifier ?? "",
      right.sourceKey,
      right.referenceDate,
      right.evidenceId,
      right.factId
    ]
  );
}

function compareTargetObservations(
  left: LocatedTargetObservation,
  right: LocatedTargetObservation
): number {
  const referenceDate = compareStrings(
    right.referenceDate,
    left.referenceDate
  );

  if (referenceDate !== 0) {
    return referenceDate;
  }

  const publishedDate = compareStrings(
    right.publishedDate,
    left.publishedDate
  );

  if (publishedDate !== 0) {
    return publishedDate;
  }

  return compareTuple(
    [
      left.metric,
      left.normalizedUnit ?? "",
      left.comparisonQualifier ?? "",
      left.evidenceId,
      left.factId
    ],
    [
      right.metric,
      right.normalizedUnit ?? "",
      right.comparisonQualifier ?? "",
      right.evidenceId,
      right.factId
    ]
  );
}

function compareMetricAssessments(
  left: PeerMarketMetricAssessment,
  right: PeerMarketMetricAssessment
): number {
  return compareTuple(
    [
      left.basis,
      left.metric,
      left.normalizedUnit ?? "",
      left.comparisonQualifier ?? ""
    ],
    [
      right.basis,
      right.metric,
      right.normalizedUnit ?? "",
      right.comparisonQualifier ?? ""
    ]
  );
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

function roundNumber(value: number): number {
  return Number(value.toFixed(12));
}
