import {
  moneyRangeSchema,
  valuationOutputSchema
} from "../../domain/schemas.js";
import type {
  AnalysisRoute,
  CurrencyCode,
  EpistemicClass,
  FactMetric,
  FactPeriod,
  FactSubjectRole,
  MissingInformation,
  MoneyAmount,
  MoneyRange,
  SourceClass,
  ValuationBasis,
  ValuationConclusion,
  ValuationField,
  ValuationOutput
} from "../../domain/schemas.js";
import type { EvidenceLedger } from "../../providers/evidence-bundle.js";
import { canSupplyTargetValuation } from "../fact-scope.js";
import { valueFromRecentSecondaryTransaction } from "../valuation.js";

export interface LocatedNumber {
  readonly value: number;
  readonly evidenceId: string;
  readonly factId: string;
  readonly statement: string;
  readonly unit?: string;
  readonly period?: FactPeriod;
  readonly referenceDate?: string;
  readonly sourceClass: SourceClass;
  readonly epistemicClass: EpistemicClass;
  readonly matchBasis: "typed-metric" | "text";
}

export interface LocatedMoney extends LocatedNumber {
  readonly money: MoneyAmount;
}

type DatedLocatedNumber = LocatedNumber & {
  readonly period: FactPeriod;
};

export function recentTransactionOverlay(
  ledger: EvidenceLedger,
  route: AnalysisRoute
): ValuationOutput {
  return valueFromRecentSecondaryTransaction(ledger, route);
}

export function findNumber(
  ledger: EvidenceLedger,
  patterns: readonly RegExp[],
  metrics: readonly FactMetric[] = []
): LocatedNumber | undefined {
  return selectLatestUnambiguous(
    matchingNumbers(ledger, patterns, metrics, ["target"]),
    numericSemanticKey
  );
}

function matchingNumbers(
  ledger: EvidenceLedger,
  patterns: readonly RegExp[],
  metrics: readonly FactMetric[],
  subjectRoles: readonly FactSubjectRole[]
): LocatedNumber[] {
  const matches: LocatedNumber[] = [];

  for (const record of [...ledger.evidence].sort(compareEvidenceRecords)) {
    for (const fact of [...record.observedFacts].sort(compareFacts)) {
      if (
        typeof fact.value !== "number" ||
        !Number.isFinite(fact.value) ||
        fact.epistemicClass === "assumed" ||
        fact.epistemicClass === "unknown" ||
        !canSupplyTargetValuation(fact.researchIntent) ||
        !factPeriodIsEligible(fact.period, ledger.measurementDate)
      ) {
        continue;
      }

      const text = [fact.id, fact.statement, fact.unit].filter(isDefined).join("\n");
      const metricMatches =
        fact.metric !== undefined && metrics.includes(fact.metric);
      const textMatches = patterns.some((pattern) => pattern.test(text));
      const typedMetricConflicts =
        fact.metric !== undefined &&
        metrics.length > 0 &&
        !metrics.includes(fact.metric);
      const subjectMatches =
        fact.subjectRole === undefined ||
        subjectRoles.includes(fact.subjectRole);

      if (
        typedMetricConflicts ||
        (!metricMatches && !textMatches) ||
        !subjectMatches
      ) {
        continue;
      }

      const referenceDate =
        factReferenceDate(fact.period) ??
        record.effectiveDate ??
        record.publishedDate;

      matches.push({
        value: fact.value,
        evidenceId: record.id,
        factId: fact.id,
        statement: fact.statement,
        ...(fact.unit !== undefined ? { unit: fact.unit } : {}),
        ...(fact.period !== undefined ? { period: fact.period } : {}),
        ...(referenceDate === undefined ? {} : { referenceDate }),
        sourceClass: record.sourceClass,
        epistemicClass: fact.epistemicClass,
        matchBasis: metricMatches ? "typed-metric" : "text"
      });
    }
  }

  return matches.sort(compareLocatedNumbers);
}

export function findMoney(
  ledger: EvidenceLedger,
  patterns: readonly RegExp[],
  metrics: readonly FactMetric[] = []
): LocatedMoney | undefined {
  const moneyCandidates = matchingNumbers(
    ledger,
    patterns,
    metrics,
    ["target"]
  ).flatMap((located): LocatedMoney[] => {
    const unit = parseMoneyUnit(`${located.unit ?? ""}\n${located.statement}`);

    return unit === undefined
      ? []
      : [
          {
            ...located,
            money: {
              amount: located.value,
              currency: unit.currency,
              scale: unit.scale
            }
          }
        ];
  });
  const located = selectLatestUnambiguous(
    moneyCandidates,
    moneySemanticKey
  );

  if (located === undefined || located.value < 0) {
    return undefined;
  }

  return located;
}

export function findRatio(
  ledger: EvidenceLedger,
  patterns: readonly RegExp[],
  metrics: readonly FactMetric[] = []
): LocatedNumber | undefined {
  const normalized = matchingNumbers(
    ledger,
    patterns,
    metrics,
    ["target"]
  ).map((located) => {
    const text = `${located.unit ?? ""}\n${located.statement}`;
    const value = /%|\bpercent(?:age)?\b/iu.test(text)
      ? located.value / 100
      : located.value;

    return {
      ...located,
      value
    };
  }).filter((located) => Number.isFinite(located.value));

  return selectLatestUnambiguous(normalized, numericSemanticKey);
}

export function findMultiple(
  ledger: EvidenceLedger,
  patterns: readonly RegExp[],
  metrics: readonly FactMetric[] = []
): LocatedNumber | undefined {
  const located = selectLatestUnambiguous(
    matchingNumbers(
      ledger,
      patterns,
      metrics,
      ["target", "peer", "market"]
    ),
    numericSemanticKey
  );

  if (located === undefined || located.value <= 0 || located.value > 100) {
    return undefined;
  }

  return located;
}

export function multiplyMoney(money: MoneyAmount, factor: number): MoneyAmount {
  return {
    amount: roundAmount(money.amount * factor),
    currency: money.currency,
    scale: money.scale
  };
}

export function scenarioRange(
  base: MoneyAmount,
  downsideFraction: number,
  upsideFraction: number = downsideFraction
): MoneyRange {
  return moneyRangeSchema.parse({
    low: multiplyMoney(base, Math.max(0, 1 - downsideFraction)),
    base: {
      ...base,
      amount: roundAmount(base.amount)
    },
    high: multiplyMoney(base, 1 + upsideFraction)
  });
}

export function bridgeEnterpriseToEquity(
  enterpriseRange: MoneyRange,
  cash: LocatedMoney,
  debt: LocatedMoney,
  operatingReference?: LocatedNumber
): MoneyRange | undefined {
  if (
    !periodsAreCompatible([
      ...(operatingReference === undefined ? [] : [operatingReference]),
      cash,
      debt
    ])
  ) {
    return undefined;
  }

  const cashInBaseScale = convertMoney(cash.money, enterpriseRange.base);
  const debtInBaseScale = convertMoney(debt.money, enterpriseRange.base);

  if (cashInBaseScale === undefined || debtInBaseScale === undefined) {
    return undefined;
  }

  const low = enterpriseRange.low.amount + cashInBaseScale - debtInBaseScale;
  const base = enterpriseRange.base.amount + cashInBaseScale - debtInBaseScale;
  const high = enterpriseRange.high.amount + cashInBaseScale - debtInBaseScale;

  if (low < 0 || base < 0 || high < 0) {
    return undefined;
  }

  return moneyRangeSchema.parse({
    low: {
      ...enterpriseRange.low,
      amount: roundAmount(low)
    },
    base: {
      ...enterpriseRange.base,
      amount: roundAmount(base)
    },
    high: {
      ...enterpriseRange.high,
      amount: roundAmount(high)
    }
  });
}

export function periodsAreCompatible(
  values: readonly (LocatedNumber | LocatedMoney | undefined)[]
): boolean {
  const located = values.filter(
    (value): value is LocatedNumber | LocatedMoney => value !== undefined
  );
  const dated = located.filter(
    (value): value is DatedLocatedNumber =>
      value.period !== undefined
  );

  if (dated.length <= 1) {
    return true;
  }

  const referenceDates = new Set(
    dated
      .map((value) => factReferenceDate(value.period))
      .filter((date): date is string => date !== undefined)
  );

  if (referenceDates.size > 1) {
    return false;
  }

  const flowStarts = new Set(
    dated
      .map((value) => value.period.startDate)
      .filter((date): date is string => date !== undefined)
  );

  return flowStarts.size <= 1;
}

export function comparisonMultipleIsCompatible(
  operatingMetric: LocatedNumber | LocatedMoney,
  comparisonMultiple: LocatedNumber
): boolean {
  const operatingDate = factReferenceDate(operatingMetric.period);
  const multipleDate = factReferenceDate(comparisonMultiple.period);

  return (
    operatingDate === undefined ||
    multipleDate === undefined ||
    multipleDate >= operatingDate
  );
}

export function periodAlignmentLimitations(
  description: string,
  values: readonly (LocatedNumber | LocatedMoney | undefined)[]
): string[] {
  const located = values.filter(
    (value): value is LocatedNumber | LocatedMoney => value !== undefined
  );

  return located.some((value) => value.period === undefined)
    ? [
        `${description} includes an input without a fact-level period date; TRACE enforced alignment among dated inputs but could not independently verify the undated input's period.`
      ]
    : [];
}

export function concludedValuation(
  field: ValuationField,
  range: MoneyRange,
  method: ValuationBasis["method"],
  description: string,
  evidenceIds: readonly string[],
  assumptions: readonly string[],
  limitations: readonly string[]
): Extract<ValuationConclusion, { status: "concluded" }> {
  return {
    status: "concluded",
    field,
    range,
    basis: {
      method,
      description,
      evidenceIds: uniqueSorted(evidenceIds),
      assumptions: [...assumptions],
      limitations: [...limitations]
    }
  };
}

export function abstainedValuation(
  field: ValuationField,
  reasonCode: string,
  explanation: string,
  missing: {
    readonly id: string;
    readonly topic: string;
    readonly description: string;
    readonly consequence: string;
  },
  evidenceIds: readonly string[]
): Extract<ValuationConclusion, { status: "abstained" }> {
  const missingInformation: MissingInformation = {
    ...missing,
    requiredFor: [field]
  };

  return {
    status: "abstained",
    field,
    abstention: {
      reasonCode,
      explanation,
      missingInformation: [missingInformation],
      evidenceIds: uniqueSorted(evidenceIds)
    }
  };
}

export function composeRouteValuation(
  overlay: ValuationOutput,
  overrides: {
    readonly enterpriseValue?: ValuationConclusion;
    readonly totalEquityValue?: ValuationConclusion;
    readonly securityLevelFairValue?: ValuationConclusion;
  }
): ValuationOutput {
  return valuationOutputSchema.parse({
    headlineValuation: overlay.headlineValuation,
    enterpriseValue: overrides.enterpriseValue ?? overlay.enterpriseValue,
    totalEquityValue: overrides.totalEquityValue ?? overlay.totalEquityValue,
    securityLevelFairValue:
      overrides.securityLevelFairValue ?? overlay.securityLevelFairValue
  });
}

export function ledgerEvidenceIds(ledger: EvidenceLedger): string[] {
  return ledger.evidence.map((record) => record.id).sort(compareStrings);
}

export function locatedEvidenceIds(
  values: readonly (LocatedNumber | LocatedMoney | undefined)[]
): string[] {
  return uniqueSorted(
    values
      .filter((value): value is LocatedNumber | LocatedMoney => value !== undefined)
      .map((value) => value.evidenceId)
  );
}

function parseMoneyUnit(
  value: string
): Pick<MoneyAmount, "currency" | "scale"> | undefined {
  const currency = parseCurrency(value);

  if (currency === undefined) {
    return undefined;
  }

  return {
    currency,
    scale: parseScale(value)
  };
}

function factPeriodIsEligible(
  period: FactPeriod | undefined,
  measurementDate: string
): boolean {
  if (period === undefined) {
    return true;
  }

  if (
    period.instantDate !== undefined &&
    (period.startDate !== undefined || period.endDate !== undefined)
  ) {
    return false;
  }

  if (
    period.startDate !== undefined &&
    period.endDate !== undefined &&
    period.startDate > period.endDate
  ) {
    return false;
  }

  return [
    period.startDate,
    period.endDate,
    period.instantDate
  ]
    .filter((date): date is string => date !== undefined)
    .every((date) => date <= measurementDate);
}

function factReferenceDate(period: FactPeriod | undefined): string | undefined {
  return period?.instantDate ?? period?.endDate ?? period?.startDate;
}

function selectLatestUnambiguous<T extends LocatedNumber>(
  values: readonly T[],
  semanticKey: (value: T) => string
): T | undefined {
  const sorted = [...values].sort(compareLocatedNumbers);
  const selected = sorted[0];

  if (selected === undefined) {
    return undefined;
  }

  const equallyPreferred = sorted.filter(
    (candidate) => compareLocatedPriority(candidate, selected) === 0
  );
  const semanticValues = new Set(equallyPreferred.map(semanticKey));

  return semanticValues.size === 1 ? selected : undefined;
}

function numericSemanticKey(value: LocatedNumber): string {
  return `${String(value.value)}\n${normalizeUnitForComparison(value.unit)}`;
}

function moneySemanticKey(value: LocatedMoney): string {
  return [
    String(value.money.amount),
    value.money.currency,
    value.money.scale
  ].join("\n");
}

function normalizeUnitForComparison(value: string | undefined): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, " ");
}

function compareLocatedNumbers(
  left: LocatedNumber,
  right: LocatedNumber
): number {
  const priority = compareLocatedPriority(left, right);

  if (priority !== 0) {
    return priority;
  }

  const evidenceComparison = compareStrings(left.evidenceId, right.evidenceId);

  return evidenceComparison !== 0
    ? evidenceComparison
    : compareStrings(left.factId, right.factId);
}

function compareLocatedPriority(
  left: LocatedNumber,
  right: LocatedNumber
): number {
  const dateComparison = compareOptionalDatesDescending(
    left.referenceDate,
    right.referenceDate
  );

  if (dateComparison !== 0) {
    return dateComparison;
  }

  const periodComparison =
    Number(right.period !== undefined) - Number(left.period !== undefined);

  if (periodComparison !== 0) {
    return periodComparison;
  }

  const matchComparison =
    matchBasisRank(left.matchBasis) - matchBasisRank(right.matchBasis);

  if (matchComparison !== 0) {
    return matchComparison;
  }

  const sourceComparison =
    sourceClassRank(left.sourceClass) - sourceClassRank(right.sourceClass);

  if (sourceComparison !== 0) {
    return sourceComparison;
  }

  return (
    epistemicClassRank(left.epistemicClass) -
    epistemicClassRank(right.epistemicClass)
  );
}

function compareOptionalDatesDescending(
  left: string | undefined,
  right: string | undefined
): number {
  if (left === right) {
    return 0;
  }

  if (left === undefined) {
    return 1;
  }

  if (right === undefined) {
    return -1;
  }

  return compareStrings(right, left);
}

function matchBasisRank(value: LocatedNumber["matchBasis"]): number {
  return value === "typed-metric" ? 0 : 1;
}

function sourceClassRank(value: SourceClass): number {
  switch (value) {
    case "audited-filing":
      return 0;
    case "regulatory-filing":
    case "government":
    case "legal-record":
      return 1;
    case "market-data":
      return 2;
    case "company-primary":
      return 3;
    case "peer-reviewed":
    case "expert-analysis":
      return 4;
    case "commercial-data":
      return 5;
    case "company-secondary":
    case "news":
      return 6;
    case "other":
      return 7;
  }
}

function epistemicClassRank(value: EpistemicClass): number {
  switch (value) {
    case "observed":
      return 0;
    case "extracted":
      return 1;
    case "calculated":
      return 2;
    case "inferred":
      return 3;
    case "assumed":
      return 4;
    case "unknown":
      return 5;
  }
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

  const match =
    /\b(?<currency>AUD|CAD|CHF|CNY|HKD|JPY|KRW|SGD)\b/u.exec(value);

  return match?.groups?.["currency"];
}

function parseScale(value: string): MoneyAmount["scale"] {
  if (/\bbillions?\b|\bbn\b/iu.test(value)) {
    return "billions";
  }

  if (/\bmillions?\b|\bmm\b/iu.test(value)) {
    return "millions";
  }

  if (/\bthousands?\b|\b000s\b/iu.test(value)) {
    return "thousands";
  }

  return "units";
}

function convertMoney(source: MoneyAmount, target: MoneyAmount): number | undefined {
  if (source.currency !== target.currency) {
    return undefined;
  }

  return roundAmount(
    (source.amount * scaleFactor(source.scale)) / scaleFactor(target.scale)
  );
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

function roundAmount(value: number): number {
  return Number(value.toFixed(4));
}

function uniqueSorted(values: readonly string[]): string[] {
  return Array.from(new Set(values)).sort(compareStrings);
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

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

function isDefined(value: string | undefined): value is string {
  return value !== undefined;
}
