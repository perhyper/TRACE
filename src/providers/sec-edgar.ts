import { createHash } from "node:crypto";

import { z } from "zod";

import { isoDateSchema } from "../domain/schemas.js";
import type { FactMetric } from "../domain/schemas.js";
import {
  evidenceBundleSourceRecordSchema
} from "./evidence-bundle.js";
import type {
  EvidenceBundleSourceRecord
} from "./evidence-bundle.js";

const secFactSchema = z
  .object({
    start: isoDateSchema.optional(),
    end: isoDateSchema,
    val: z.number(),
    accn: z.string().trim().min(1),
    fy: z.number().int().optional(),
    fp: z.string().trim().min(1).optional(),
    form: z.string().trim().min(1),
    filed: isoDateSchema,
    frame: z.string().trim().min(1).optional()
  })
  .loose();

const secConceptSchema = z
  .object({
    label: z.string().trim().min(1),
    description: z.string(),
    units: z.record(z.string(), z.array(secFactSchema))
  })
  .loose();

const secCompanyFactsSchema = z
  .object({
    cik: z.number().int().nonnegative(),
    entityName: z.string().trim().min(1),
    facts: z.record(z.string(), z.record(z.string(), secConceptSchema))
  })
  .loose();

type SecCompanyFacts = z.infer<typeof secCompanyFactsSchema>;
type SecFact = z.infer<typeof secFactSchema>;
type SecConcept = z.infer<typeof secConceptSchema>;

export interface SecEdgarOptions {
  readonly cik: string | number;
  readonly measurementDate: string;
  readonly retrievedDate: string;
  readonly userAgent: string;
  readonly fetchImplementation?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly signal?: AbortSignal;
}

export interface SecEdgarResult {
  readonly cik: string;
  readonly entityName: string;
  readonly sourceRecords: readonly EvidenceBundleSourceRecord[];
  readonly selectedConcepts: readonly string[];
  readonly missingConceptGroups: readonly string[];
}

interface ConceptGroup {
  readonly label: string;
  readonly concepts: readonly string[];
  readonly periodType: "annual-flow" | "instant";
}

interface SelectedFact {
  readonly label: string;
  readonly conceptNames: readonly string[];
  readonly unit: string;
  readonly fact: SecFact;
  readonly sourceFacts: readonly {
    readonly conceptName: string;
    readonly fact: SecFact;
  }[];
  readonly epistemicClass: "extracted" | "calculated";
  readonly conceptPriority: number;
}

const defaultTimeoutMs = 20_000;
const defaultMaxResponseBytes = 25 * 1024 * 1024;
const acceptedForms = new Set(["10-K", "10-K/A", "10-Q", "10-Q/A", "20-F", "20-F/A", "40-F", "40-F/A"]);
const annualForms = new Set(["10-K", "10-K/A", "20-F", "20-F/A", "40-F", "40-F/A"]);
const minimumAnnualDurationDays = 300;
const maximumAnnualDurationDays = 400;

const conceptGroups = [
  {
    label: "revenue",
    periodType: "annual-flow",
    concepts: [
      "RevenueFromContractWithCustomerExcludingAssessedTax",
      "Revenues",
      "SalesRevenueNet"
    ]
  },
  {
    label: "net income",
    periodType: "annual-flow",
    concepts: ["NetIncomeLoss", "ProfitLoss"]
  },
  {
    label: "cash",
    periodType: "instant",
    concepts: [
      "CashAndCashEquivalentsAtCarryingValue",
      "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"
    ]
  },
  {
    label: "assets",
    periodType: "instant",
    concepts: ["Assets"]
  },
  {
    label: "liabilities",
    periodType: "instant",
    concepts: ["Liabilities"]
  },
  {
    label: "stockholders' equity",
    periodType: "instant",
    concepts: [
      "StockholdersEquity",
      "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"
    ]
  }
] satisfies readonly ConceptGroup[];

const debtGroupLabel = "long-term debt";
const debtTotalConcepts = [
  "LongTermDebtAndFinanceLeaseObligations",
  "LongTermDebtAndCapitalLeaseObligations",
  "LongTermDebt"
] as const;
const debtCurrentConcepts = [
  "LongTermDebtAndFinanceLeaseObligationsCurrent",
  "LongTermDebtAndCapitalLeaseObligationsCurrent",
  "LongTermDebtCurrent"
] as const;
const debtNoncurrentConcepts = [
  "LongTermDebtAndFinanceLeaseObligationsNoncurrent",
  "LongTermDebtAndCapitalLeaseObligationsNoncurrent",
  "LongTermDebtNoncurrent"
] as const;
const allConceptGroupLabels = [
  ...conceptGroups.map((group) => group.label),
  debtGroupLabel
] as const;

export async function fetchSecCompanyFacts(options: SecEdgarOptions): Promise<SecEdgarResult> {
  const measurementDate = isoDateSchema.parse(options.measurementDate);
  const retrievedDate = isoDateSchema.parse(options.retrievedDate);
  const cik = normalizeCik(options.cik);
  const userAgent = options.userAgent.trim();

  if (userAgent.length === 0) {
    throw new Error("SEC EDGAR requests require a descriptive User-Agent");
  }

  const sourceUrl = `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`;
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const response = await fetchImplementation(sourceUrl, {
    headers: {
      Accept: "application/json",
      "User-Agent": userAgent
    },
    signal:
      options.signal === undefined
        ? AbortSignal.timeout(options.timeoutMs ?? defaultTimeoutMs)
        : AbortSignal.any([
            options.signal,
            AbortSignal.timeout(options.timeoutMs ?? defaultTimeoutMs)
          ])
  });

  if (!response.ok) {
    throw new Error(`SEC EDGAR companyfacts request failed with HTTP ${String(response.status)}`);
  }

  const declaredLength = parseContentLength(response.headers.get("content-length"));
  const maxResponseBytes = options.maxResponseBytes ?? defaultMaxResponseBytes;

  if (declaredLength !== undefined && declaredLength > maxResponseBytes) {
    throw new Error(
      `SEC EDGAR response exceeds maxResponseBytes (${String(declaredLength)} > ${String(maxResponseBytes)})`
    );
  }

  const jsonText = await response.text();
  const byteLength = Buffer.byteLength(jsonText);

  if (byteLength > maxResponseBytes) {
    throw new Error(
      `SEC EDGAR response exceeds maxResponseBytes (${String(byteLength)} > ${String(maxResponseBytes)})`
    );
  }

  const parsedJson: unknown = JSON.parse(jsonText);
  const companyFacts = secCompanyFactsSchema.parse(parsedJson);
  const selections = selectLatestFacts(companyFacts, measurementDate);
  const selectedConcepts = uniqueSorted(
    selections.flatMap((selection) => selection.conceptNames)
  );
  const selectedLabels = new Set(selections.map((selection) => selection.label));
  const missingConceptGroups = allConceptGroupLabels.filter(
    (label) => !selectedLabels.has(label)
  );

  if (selections.length === 0) {
    return {
      cik,
      entityName: companyFacts.entityName,
      sourceRecords: [],
      selectedConcepts: [],
      missingConceptGroups
    };
  }

  const latestFiledDate = selections
    .map((selection) => selection.fact.filed)
    .sort(compareStrings)
    .at(-1);

  if (latestFiledDate === undefined) {
    throw new Error("SEC EDGAR selected facts do not contain a filing date");
  }

  const observedFacts = selections.map((selection) => {
    const fact = selection.fact;
    const period =
      fact.start === undefined
        ? {
            instantDate: fact.end
          }
        : {
            startDate: fact.start,
            endDate: fact.end
          };

    return {
      id: secFactId(selection),
      statement: selectedFactStatement(companyFacts.entityName, selection),
      epistemicClass: selection.epistemicClass,
      metric: secMetricForLabel(selection.label),
      value: fact.val,
      unit: selection.unit,
      period
    };
  });

  const sourceRecord = evidenceBundleSourceRecordSchema.parse({
    id: `sec-companyfacts-${cik}`,
    sourceUrl,
    sourceTitle: `SEC EDGAR XBRL company facts for ${companyFacts.entityName}`,
    retrievedDate,
    publishedDate: latestFiledDate,
    sourceClass: "regulatory-filing",
    epistemicClass: "extracted",
    locator: `CIK ${cik}; ${selectedConcepts.length.toString()} selected concepts`,
    shortExcerpt:
      `SEC EDGAR company facts supplied cutoff-eligible XBRL observations for ${companyFacts.entityName}: ` +
      `${uniqueSorted(selections.map((selection) => selection.label)).join(", ")}.`,
    observedFacts,
    documentHash: {
      algorithm: "sha256",
      value: createHash("sha256").update(jsonText).digest("hex"),
      contentType: "application/json",
      byteLength
    }
  });

  return {
    cik,
    entityName: companyFacts.entityName,
    sourceRecords: [sourceRecord],
    selectedConcepts,
    missingConceptGroups
  };
}

function secMetricForLabel(label: string): FactMetric {
  switch (label) {
    case "revenue":
      return "revenue";
    case "net income":
      return "net-income";
    case "cash":
      return "cash";
    case "assets":
      return "gross-assets";
    case "liabilities":
      return "liabilities";
    case "stockholders' equity":
      return "book-equity";
    case "long-term debt":
      return "debt";
    default:
      throw new Error(`Unsupported SEC metric label: ${label}`);
  }
}

function selectLatestFacts(
  companyFacts: SecCompanyFacts,
  measurementDate: string
): SelectedFact[] {
  const usGaap = companyFacts.facts["us-gaap"] ?? {};
  const selected: SelectedFact[] = [];

  for (const group of conceptGroups) {
    const selection = selectConceptGroup(group, usGaap, measurementDate);

    if (selection !== undefined) {
      selected.push(selection);
    }
  }

  const debtSelection = selectDebtFact(usGaap, measurementDate);

  if (debtSelection !== undefined) {
    selected.push(debtSelection);
  }

  return selected.sort((left, right) => {
    const labelComparison = compareStrings(left.label, right.label);

    return labelComparison !== 0
      ? labelComparison
      : compareStrings(
          left.conceptNames.join("\u0000"),
          right.conceptNames.join("\u0000")
        );
  });
}

function selectConceptGroup(
  group: ConceptGroup,
  concepts: Readonly<Record<string, SecConcept>>,
  measurementDate: string
): SelectedFact | undefined {
  const candidates: SelectedFact[] = [];

  group.concepts.forEach((conceptName, conceptPriority) => {
    const concept = concepts[conceptName];

    if (concept === undefined) {
      return;
    }

    for (const [unit, facts] of Object.entries(concept.units)) {
      for (const fact of facts) {
        if (isEligibleGroupFact(fact, group.periodType, measurementDate)) {
          candidates.push({
            label: group.label,
            conceptNames: [conceptName],
            unit,
            fact,
            sourceFacts: [{ conceptName, fact }],
            epistemicClass: "extracted",
            conceptPriority
          });
        }
      }
    }
  });

  return candidates.sort(compareSelectedFacts)[0];
}

function selectDebtFact(
  concepts: Readonly<Record<string, SecConcept>>,
  measurementDate: string
): SelectedFact | undefined {
  const totalCandidates = collectInstantCandidates(
    debtTotalConcepts,
    concepts,
    measurementDate
  );
  const currentCandidates = collectInstantCandidates(
    debtCurrentConcepts,
    concepts,
    measurementDate
  );
  const noncurrentCandidates = collectInstantCandidates(
    debtNoncurrentConcepts,
    concepts,
    measurementDate
  );
  const selectedTotal = totalCandidates.sort(compareSelectedFacts)[0];
  const aggregateCandidates: SelectedFact[] = [];

  for (const current of currentCandidates) {
    for (const noncurrent of noncurrentCandidates) {
      if (!areCompatibleDebtComponents(current, noncurrent)) {
        continue;
      }

      aggregateCandidates.push(
        aggregateDebtComponents(current, noncurrent)
      );
    }
  }

  const selectedAggregate = aggregateCandidates.sort(compareSelectedFacts)[0];

  if (selectedTotal === undefined) {
    return selectedAggregate;
  }

  if (selectedAggregate === undefined) {
    return selectedTotal;
  }

  const periodComparison = compareStrings(
    selectedAggregate.fact.end,
    selectedTotal.fact.end
  );

  if (periodComparison > 0) {
    return selectedAggregate;
  }

  // A reported total is preferred to a component sum for the same or a newer
  // balance-sheet date, which prevents counting the same debt twice.
  return selectedTotal;
}

function collectInstantCandidates(
  conceptNames: readonly string[],
  concepts: Readonly<Record<string, SecConcept>>,
  measurementDate: string
): SelectedFact[] {
  const candidates: SelectedFact[] = [];

  conceptNames.forEach((conceptName, conceptPriority) => {
    const concept = concepts[conceptName];

    if (concept === undefined) {
      return;
    }

    for (const [unit, facts] of Object.entries(concept.units)) {
      for (const fact of facts) {
        if (isEligibleGroupFact(fact, "instant", measurementDate)) {
          candidates.push({
            label: debtGroupLabel,
            conceptNames: [conceptName],
            unit,
            fact,
            sourceFacts: [{ conceptName, fact }],
            epistemicClass: "extracted",
            conceptPriority
          });
        }
      }
    }
  });

  return candidates;
}

function areCompatibleDebtComponents(
  current: SelectedFact,
  noncurrent: SelectedFact
): boolean {
  const currentFamily = debtComponentFamily(current.conceptNames[0]);
  const noncurrentFamily = debtComponentFamily(noncurrent.conceptNames[0]);

  return (
    currentFamily !== undefined &&
    currentFamily === noncurrentFamily &&
    current.unit === noncurrent.unit &&
    current.fact.end === noncurrent.fact.end &&
    current.fact.accn === noncurrent.fact.accn
  );
}

function debtComponentFamily(
  conceptName: string | undefined
): "finance-lease" | "capital-lease" | "long-term-debt" | undefined {
  if (conceptName?.includes("AndFinanceLeaseObligations") === true) {
    return "finance-lease";
  }

  if (conceptName?.includes("AndCapitalLeaseObligations") === true) {
    return "capital-lease";
  }

  if (conceptName === "LongTermDebtCurrent" || conceptName === "LongTermDebtNoncurrent") {
    return "long-term-debt";
  }

  return undefined;
}

function aggregateDebtComponents(
  current: SelectedFact,
  noncurrent: SelectedFact
): SelectedFact {
  const filed =
    current.fact.filed >= noncurrent.fact.filed
      ? current.fact.filed
      : noncurrent.fact.filed;
  const representative =
    compareSelectedFacts(current, noncurrent) <= 0 ? current : noncurrent;
  const sourceFacts = [...current.sourceFacts, ...noncurrent.sourceFacts].sort(
    (left, right) => compareStrings(left.conceptName, right.conceptName)
  );
  const fact: SecFact = {
    end: current.fact.end,
    val: current.fact.val + noncurrent.fact.val,
    accn: current.fact.accn,
    form: representative.fact.form,
    filed,
    ...(representative.fact.fy === undefined
      ? {}
      : { fy: representative.fact.fy }),
    ...(representative.fact.fp === undefined
      ? {}
      : { fp: representative.fact.fp })
  };

  return {
    label: debtGroupLabel,
    conceptNames: sourceFacts.map((sourceFact) => sourceFact.conceptName),
    unit: current.unit,
    fact,
    sourceFacts,
    epistemicClass: "calculated",
    conceptPriority: Math.min(
      current.conceptPriority,
      noncurrent.conceptPriority
    )
  };
}

function isEligibleGroupFact(
  fact: SecFact,
  periodType: ConceptGroup["periodType"],
  measurementDate: string
): boolean {
  if (
    fact.filed > measurementDate ||
    fact.end > measurementDate ||
    !acceptedForms.has(fact.form)
  ) {
    return false;
  }

  if (periodType === "instant") {
    return fact.start === undefined;
  }

  if (fact.start === undefined || !annualForms.has(fact.form)) {
    return false;
  }

  const durationDays = daysBetweenInclusive(fact.start, fact.end);

  return (
    durationDays >= minimumAnnualDurationDays &&
    durationDays <= maximumAnnualDurationDays
  );
}

function compareSelectedFacts(left: SelectedFact, right: SelectedFact): number {
  const periodComparison = compareStrings(right.fact.end, left.fact.end);

  if (periodComparison !== 0) {
    return periodComparison;
  }

  const filedComparison = compareStrings(right.fact.filed, left.fact.filed);

  if (filedComparison !== 0) {
    return filedComparison;
  }

  const formComparison = formRank(left.fact.form) - formRank(right.fact.form);

  if (formComparison !== 0) {
    return formComparison;
  }

  const priorityComparison = left.conceptPriority - right.conceptPriority;

  if (priorityComparison !== 0) {
    return priorityComparison;
  }

  return compareStrings(
    left.conceptNames.join("\u0000"),
    right.conceptNames.join("\u0000")
  );
}

function formRank(form: string): number {
  if (annualForms.has(form)) {
    return 0;
  }

  if (form === "10-Q" || form === "10-Q/A") {
    return 1;
  }

  return 2;
}

function secFactId(selection: SelectedFact): string {
  const digest = createHash("sha256")
    .update(
      [
        selection.label,
        ...selection.conceptNames,
        selection.unit,
        ...selection.sourceFacts.flatMap((sourceFact) => [
          sourceFact.conceptName,
          sourceFact.fact.accn,
          sourceFact.fact.start ?? "",
          sourceFact.fact.end,
          String(sourceFact.fact.val)
        ]),
        String(selection.fact.val)
      ].join("\n")
    )
    .digest("hex")
    .slice(0, 12);

  return `sec-${slugify(selection.label).slice(0, 70)}-${digest}`;
}

function selectedFactStatement(
  entityName: string,
  selection: SelectedFact
): string {
  const fact = selection.fact;

  if (selection.epistemicClass === "calculated") {
    const componentDescription = selection.sourceFacts
      .map(
        (sourceFact) =>
          `${sourceFact.conceptName} ${formatNumber(sourceFact.fact.val)} ${selection.unit}`
      )
      .join(" plus ");

    return [
      `${entityName} calculated ${selection.label} of`,
      `${formatNumber(fact.val)} ${selection.unit} as of ${fact.end}`,
      `by summing compatible SEC XBRL components ${componentDescription}.`,
      `The components share accession ${fact.accn}, unit ${selection.unit}, and period end ${fact.end}`,
      `and were reported in ${fact.form} filed ${fact.filed}.`
    ].join(" ");
  }

  if (fact.start !== undefined) {
    const durationDays = daysBetweenInclusive(fact.start, fact.end);

    return [
      `${entityName} reported annual ${selection.label} of`,
      `${formatNumber(fact.val)} ${selection.unit}`,
      `for the ${String(durationDays)}-day period ${fact.start} through ${fact.end}`,
      `in ${fact.form} filed ${fact.filed}`,
      `(accession ${fact.accn}).`
    ].join(" ");
  }

  return [
    `${entityName} reported ${selection.label} of`,
    `${formatNumber(fact.val)} ${selection.unit}`,
    `as of ${fact.end} in ${fact.form} filed ${fact.filed}`,
    `(accession ${fact.accn}).`
  ].join(" ");
}

function daysBetweenInclusive(startDate: string, endDate: string): number {
  const millisecondsPerDay = 24 * 60 * 60 * 1_000;
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);

  return Math.floor((end - start) / millisecondsPerDay) + 1;
}

function normalizeCik(value: string | number): string {
  const digits = String(value).trim().replace(/^CIK/iu, "");

  if (!/^\d{1,10}$/u.test(digits)) {
    throw new Error("SEC CIK must contain between 1 and 10 digits");
  }

  return digits.padStart(10, "0");
}

function parseContentLength(value: string | null): number | undefined {
  if (value === null) {
    return undefined;
  }

  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 6,
    useGrouping: false
  }).format(value);
}

function slugify(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/gu, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function uniqueSorted(values: readonly string[]): string[] {
  return Array.from(new Set(values)).sort(compareStrings);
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
