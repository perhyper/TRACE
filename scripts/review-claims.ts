import { readFile } from "node:fs/promises";
import { reportSchema } from "../src/domain/schemas.js";
import { indexEvidence, missingNumbers } from "../src/research/evidence-ranking.js";

const [path, claim] = process.argv.slice(2);
if (!path || !claim?.trim()) throw new Error("Supply report.json and one quoted claim");
const report = reportSchema.parse(JSON.parse(await readFile(path, "utf8")));
const facts = report.evidence
  .filter((record) => (!record.publishedDate || record.publishedDate <= report.measurementDate) &&
    (!record.effectiveDate || record.effectiveDate <= report.measurementDate))
  .flatMap((record) => record.observedFacts
  .filter((fact) => Object.values(fact.period ?? {}).every((date) => !date || date <= report.measurementDate))
  .map((fact) => ({
    evidenceId: record.id, factId: fact.id, url: record.sourceUrl,
    sourceClass: record.sourceClass, publishedDate: record.publishedDate,
    role: fact.subjectRole, status: fact.epistemicClass, period: fact.period, context: fact.statement
  })));
const candidates = indexEvidence(facts.map((fact, id) => ({ id, ...fact })))(claim).slice(0, 5);
process.stdout.write(JSON.stringify({
  claim, measurementDate: report.measurementDate, candidates,
  missingNumericTokens: missingNumbers(claim, candidates.map((candidate) => candidate.context)),
  review: "Candidate passages only. Inspect original sources for identity, period, units, calculations and contrary evidence."
}, null, 2) + "\n");
