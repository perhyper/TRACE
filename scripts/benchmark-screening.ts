import { createHash } from "node:crypto";
import { glob, readFile } from "node:fs/promises";
import { z } from "zod";

import { composeActiveAnswer } from "../src/answers/answer.js";
import { normalizeEvidenceBundle } from "../src/providers/evidence-bundle.js";
import { extractResearchDocumentBytes } from "../src/providers/research-document.js";
import { ResearchDocumentConnector } from "../src/research/connectors/document.js";
import { runTraceAnalyzer } from "../src/runtime/analyzer.js";

const snapshotDate = "2026-12-19";
const snapshotHash = "f6cf45226abb8ea57bc7707934a789d19c9c7ead544bc6dcf609b97e2696e4d3";

async function sourceHash() {
  const paths = ["scripts/benchmark-screening.ts", "package-lock.json"];
  for await (const path of glob("src/**/*.ts")) paths.push(path);
  const hash = createHash("sha256");
  for (const path of paths.sort()) {
    hash.update(path).update("\0").update(await readFile(path)).update("\0");
  }
  return hash.digest("hex");
}

const profileSchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  url: z.url(),
  status: z.string(),
  one_liner: z.string(),
  long_description: z.string().nullable(),
  tags: z.array(z.string()),
  subindustry: z.string()
});
type Profile = z.infer<typeof profileSchema>;
const sectors = ["software-saas", "marketplace", "financial-services", "biotech-rnpv"] as const;
type Sector = typeof sectors[number];

function target(name: string, id: string) {
  return {
    legalName: name,
    jurisdiction: "unknown",
    identifiers: [{ scheme: "other" as const, value: id }],
    identityConfidence: "unresolved" as const
  };
}

function proxyLabels(profile: Profile): Sector[] {
  const labels: Sector[] = [];
  if (profile.tags.includes("SaaS")) labels.push("software-saas");
  if (profile.tags.includes("Marketplace")) labels.push("marketplace");
  if (["Fintech -> Payments", "Fintech -> Credit and Lending", "Fintech -> Banking and Exchange"]
    .includes(profile.subindustry)) labels.push("financial-services");
  if (["Healthcare -> Therapeutics", "Healthcare -> Drug Discovery and Delivery"]
    .includes(profile.subindustry)) labels.push("biotech-rnpv");
  return labels;
}

function keywordRoute(text: string) {
  const patterns: Record<Sector, RegExp> = {
    "software-saas": /\b(saas|software|cloud|subscription|developer tools?)\b/iu,
    marketplace: /\b(marketplace|buyers?|sellers?|gmv)\b/iu,
    "financial-services": /\b(fintech|banks?|banking|payments?|credit|lending|loans?)\b/iu,
    "biotech-rnpv": /\b(biotech|biotechnology|therapeutics?|drugs?|clinical|pharma)\b/iu
  };
  const hits = sectors.filter((sector) => patterns[sector].test(text));
  return hits.length === 1 ? hits[0] : undefined;
}

function activeRoute(company: Pick<Profile, "id" | "name" | "url">, text: string) {
  const ledger = normalizeEvidenceBundle({
    schemaVersion: "trace.evidence-bundle.v1",
    target: target(company.name, `yc-${String(company.id)}`),
    measurementDate: snapshotDate,
    decisionMode: "route-selection",
    sourceRecords: [{
      id: "profile",
      sourceUrl: company.url,
      sourceTitle: "Directory profile",
      retrievedDate: snapshotDate,
      sourceClass: "other",
      epistemicClass: "extracted",
      shortExcerpt: text,
      observedFacts: [{ id: "description", statement: text, subjectRole: "target", epistemicClass: "extracted" }]
    }]
  });
  const { route } = composeActiveAnswer(runTraceAnalyzer(ledger));
  return route.route === "general-private-company" ? undefined : route.route;
}

interface Prediction {
  expected: Sector;
  keyword: Sector | undefined;
  trace: string | undefined;
}

function summarize(rows: Prediction[], arm: "keyword" | "trace") {
  const matches = rows.filter((row) => row[arm] === row.expected).length;
  const selected = rows.filter((row) => row[arm] !== undefined).length;
  return { cases: rows.length, selected, matches, disagreements: selected - matches, unassigned: rows.length - selected };
}

export function evaluateProfiles(profiles: Profile[]) {
  const excluded = { inactiveOrExited: 0, unmapped: 0, multiple: 0, empty: 0 };
  const rows: Prediction[] = [];
  for (const profile of profiles) {
    if (profile.status !== "Active") {
      excluded.inactiveOrExited++;
      continue;
    }
    const labels = proxyLabels(profile);
    const expected = labels[0];
    if (expected === undefined || labels.length !== 1) {
      if (expected === undefined) excluded.unmapped++;
      else excluded.multiple++;
      continue;
    }
    const text = [profile.one_liner, profile.long_description].join("\n").trim().slice(0, 1000);
    if (!text) {
      excluded.empty++;
      continue;
    }
    const { id, name, url } = profile;
    rows.push({ expected, keyword: keywordRoute(text), trace: activeRoute({ id, name, url }, text) });
  }
  const compare = (cases: Prediction[]) => ({
    keyword: summarize(cases, "keyword"),
    trace: summarize(cases, "trace")
  });
  return {
    profiles: profiles.length,
    excluded,
    overall: compare(rows),
    bySector: sectors.map((sector) => ({
      sector, ...compare(rows.filter((row) => row.expected === sector))
    })),
    onlyTraceMatches: rows.filter((row) => row.trace === row.expected && row.keyword !== row.expected).length,
    onlyKeywordMatches: rows.filter((row) => row.keyword === row.expected && row.trace !== row.expected).length
  };
}

export function loadProfiles(bytes: Buffer) {
  if (createHash("sha256").update(bytes).digest("hex") !== snapshotHash) {
    throw new Error("Directory SHA-256 mismatch. Use the pinned yc-oss snapshot.");
  }
  return z.array(profileSchema).parse(JSON.parse(bytes.toString("utf8")));
}

const titleSchema = z.object({
  company: z.string().min(1),
  url: z.url(),
  title: z.string().min(1),
  publishedDate: z.iso.date(),
  expectedUsdMillions: z.number().positive().nullable()
});
type Title = z.infer<typeof titleSchema>;

function largestAmount(title: string): number[] {
  if (!/\bvaluation\b/iu.test(title)) return [];
  const amounts = [...title.matchAll(/\$([\d.]+)\s*(million|billion|m|b)\b/giu)]
    .map((match) => Number(match[1]) * (/^b/iu.test(match[2] ?? "") ? 1000 : 1));
  return amounts.length ? [Math.max(...amounts)] : [];
}

async function extractTitle({ company, url, title, publishedDate }: Omit<Title, "expectedUsdMillions">) {
  const now = `${snapshotDate}T00:00:00Z`;
  const identity = target(company, "issuer");
  const connector = new ResearchDocumentConnector({
    acquire: (sourceUrl) => extractResearchDocumentBytes({
      sourceUrl, bytes: Buffer.from(title), contentType: "text/plain", retrievedAt: now
    })
  });
  const result = await connector.execute({
    id: "title", missingInformationId: "headline", connectorId: connector.id,
    sourceType: "document", priority: 1, budgetCost: 1,
    query: { kind: "document-url", url, publishedDate, sourceClass: "company-primary" }
  }, {
    target: identity, measurementDate: publishedDate, decisionMode: "full-analysis", now, signal: undefined
  });
  if (result.status !== "acquired") throw new Error(`Title acquisition failed for ${company}`);
  const bundle = {
    schemaVersion: "trace.evidence-bundle.v1",
    target: identity, decisionMode: "full-analysis", sourceRecords: result.sourceRecords
  };
  const ledger = normalizeEvidenceBundle({ ...bundle, measurementDate: publishedDate });
  const previousDate = new Date(Date.parse(publishedDate) - 86_400_000).toISOString().slice(0, 10);
  const earlier = normalizeEvidenceBundle({ ...bundle, measurementDate: previousDate });
  const trace = ledger.evidence.flatMap((record) => record.observedFacts)
    .filter((fact) => fact.subjectRole === "target" && fact.metric === "company-valuation")
    .map((fact) => {
      if (typeof fact.value !== "number") throw new Error("Non-numeric valuation");
      if (fact.unit === "USD millions") return fact.value;
      if (fact.unit === "USD billions") return fact.value * 1000;
      throw new Error(`Unexpected unit in ${company}`);
    });
  return {
    trace,
    admittedOnDate: ledger.evidence.length > 0,
    excludedDayBefore: earlier.evidence.length === 0 && earlier.excludedRecords.length > 0,
    numericAnswerFields: composeActiveAnswer(runTraceAnalyzer(ledger)).conclusions
      .filter((item) => item.support !== "qualitative").map((item) => item.field)
  };
}

export async function evaluateTitles(input: unknown) {
  const titles = z.array(titleSchema).min(1).parse(input);
  const cases = await Promise.all(titles.map(async ({ expectedUsdMillions, ...source }) => ({
    company: source.company, expectedUsdMillions, keyword: largestAmount(source.title),
    ...await extractTitle(source)
  })));
  const summarizeAmounts = (arm: "trace" | "keyword") => {
    const positives = cases.filter((row) => row.expectedUsdMillions !== null);
    const exact = positives.filter((row) =>
      row[arm].length === 1 && row[arm][0] === row.expectedUsdMillions).length;
    const emitted = cases.filter((row) => row[arm].length > 0).length;
    const falsePositives = cases.filter((row) =>
      row.expectedUsdMillions === null && row[arm].length > 0).length;
    return { positives: positives.length, exact, emitted, falsePositives };
  };
  return { keyword: summarizeAmounts("keyword"), trace: summarizeAmounts("trace"), cases };
}

if (import.meta.main) {
  const path = process.argv[2];
  if (!path) throw new Error("Supply the path to the pinned YC companies/all.json");
  const titles = await readFile("eval/public-datasets/screening/financing-titles.json");
  const followUp = await readFile("eval/public-datasets/screening/follow-up-titles.json");
  const results = {
    status: "exploratory-development-only",
    sourceSha256: await sourceHash(),
    directory: {
      snapshotDate, commit: "93d5a15a9bf3774734fc9c6db0ffd484a2d0d84b",
      sha256: snapshotHash, ...evaluateProfiles(loadProfiles(await readFile(path)))
    },
    financing: {
      sha256: createHash("sha256").update(titles).digest("hex"),
      ...await evaluateTitles(JSON.parse(titles.toString("utf8")))
    },
    followUp: {
      sha256: createHash("sha256").update(followUp).digest("hex"),
      ...await evaluateTitles(JSON.parse(followUp.toString("utf8")))
    }
  };
  process.stdout.write(JSON.stringify(results, null, 2) + "\n");
}
