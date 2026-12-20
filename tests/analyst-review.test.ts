import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { composeActiveAnswer, renderActiveAnswerMarkdown } from "../src/answers/answer.js";
import { activeAnswerSchema } from "../src/domain/schemas.js";
import { normalizeEvidenceBundle, parseEvidenceBundleJson } from "../src/providers/evidence-bundle.js";
import { runTraceAnalyzer } from "../src/runtime/analyzer.js";
import { countEligibleLedgerCohortSources } from "../src/runtime/cohort-prior.js";

const example = parseEvidenceBundleJson(readFileSync("fixtures/evidence/milestone-example.json", "utf8"));
const round = example.sourceRecords[0];
const update = example.sourceRecords[1];
if (!round || !update) throw new Error("Missing fixture");

function run(bundle: unknown) {
  return composeActiveAnswer(runTraceAnalyzer(normalizeEvidenceBundle(bundle)));
}

describe("evidence-driven reassessment", () => {
  it("keeps the supported calculation while a hypothetical overdue plan lowers confidence", () => {
    const baseline = parseEvidenceBundleJson(readFileSync("fixtures/evidence/revolut-2025-evidence-bundle.json", "utf8"));
    const control = run(baseline);
    const changed = run({ ...baseline, sourceRecords: [...baseline.sourceRecords, {
      id: "test-only", sourceUrl: "https://example.org/illustration", sourceClass: "company-primary",
      sourceTitle: "Synthetic plan", publishedDate: "2026-01-01", retrievedDate: "2026-03-24",
      shortExcerpt: "Hypothetical timeline for a feature test.", epistemicClass: "extracted",
      observedFacts: [{
        id: "test", statement: "Synthetic scenario plan.", subjectRole: "target", epistemicClass: "observed",
        period: { instantDate: "2026-01-01" }, milestone: { key: "Demo", event: "planned", dueDate: "2026-02-01" }
      }]
    }] });
    expect(control.mode).toBe("supported");
    expect(control.conclusions[0]?.support).toBe("verified-range");
    expect(changed.conclusions[0]).toEqual(control.conclusions[0]);
    expect(changed).toMatchObject({ mode: "best-effort", confidence: { level: "low" },
      analystReview: { milestones: [{ status: "unconfirmed" }] } });
    expect(activeAnswerSchema.safeParse({ ...changed, mode: "supported" }).success).toBe(false);
    expect(activeAnswerSchema.safeParse({ ...changed, unresolvedValidationWarnings: control.unresolvedValidationWarnings }).success).toBe(false);
  });

  it("keeps a disclosed primary price separate and surfaces the later exception", () => {
    const answer = run(example);
    expect(answer.analystReview).toMatchObject({
      approach: "milestones",
      milestones: [{ status: "delayed" }],
      financingReferences: [{ basis: "post-money", amount: { amount: 72, currency: "USD" } }]
    });
    expect(answer.unresolvedValidationWarnings.some((w) => w.findingId === "milestone-reassessment")).toBe(true);
    expect(answer.mode).toBe("best-effort");
    const review = answer.analystReview;
    if (!review) throw new Error("Missing review");
    expect(activeAnswerSchema.safeParse({ ...answer, analystReview: {
      ...review, milestones: review.milestones.map((item) => ({ ...item, status: "achieved" }))
    } }).success).toBe(false);
    expect(answer.conclusions.every((item) => item.support === "qualitative")).toBe(true);
    expect(renderActiveAnswerMarkdown(answer)).toContain("The customer postponed acceptance");
    expect(run({ ...example, sourceRecords: [update, round] })).toEqual(answer);
  });

  it("treats a silent deadline as unconfirmed and excludes future records and events", () => {
    const early = run({ ...example, measurementDate: "2026-08-01" });
    expect(early.analystReview?.milestones[0]?.status).toBe("open");
    const later = run({ ...example, measurementDate: "2026-09-01" });
    expect(later.analystReview?.milestones[0]?.status).toBe("unconfirmed");
    expect(renderActiveAnswerMarkdown(later)).not.toContain("postponed acceptance");
    expect(run({ ...example, sourceRecords: [round, { ...update, publishedDate: "2026-09-01",
      observedFacts: update.observedFacts.map((fact) => ({ ...fact, period: { instantDate: "2026-10-31" } }))
    }] }).analystReview?.milestones[0]?.status).toBe("unconfirmed");
    expect(activeAnswerSchema.safeParse({ ...later, analystReview: run(example).analystReview }).success).toBe(false);
  });

  it("keeps conflicting outcomes visible and rejects peer milestones", () => {
    const event = update.observedFacts[0];
    if (!event?.milestone) throw new Error("Missing milestone");
    const achieved = { ...event, id: "achieved", milestone: { ...event.milestone, event: "achieved" } };
    expect(run({ ...example, sourceRecords: [round, { ...update, observedFacts: [event, achieved] }] })
      .analystReview?.milestones[0]?.status).toBe("conflicting");
    expect(run({ ...example, sourceRecords: [round, { ...update, observedFacts: [achieved] }] })
      .analystReview?.milestones[0]?.status).toBe("achieved-late");
    expect(() => run({ ...example, sourceRecords: [
      { ...update, observedFacts: [{ ...event, subjectRole: "peer" }] }
    ] })).toThrow(/dated, observed/u);
  });

  it("does not reuse an old peer fact that bound the raise to the company valuation", () => {
    const stale = {
      ...round, sourceUrl: "https://fir.example/price", sourceTitle: "Fir cloud software Series A",
      shortExcerpt: "SaaS financing",
      observedFacts: [{
        id: "price", statement: "Fir SaaS raised $25M at a $1B valuation",
        metric: "company-valuation", value: 25, unit: "USD millions", epistemicClass: "extracted",
        researchIntent: "peer-cohort", subjectRole: "peer"
      }]
    };
    const count = () => countEligibleLedgerCohortSources(
      normalizeEvidenceBundle({ ...example, sourceRecords: [stale] }), "software-saas"
    );
    expect(count()).toBe(0);
    for (const fact of stale.observedFacts) fact.value = 1000;
    expect(count()).toBe(1);
  });

  it("separates pre-money from post-money anchors and recomputes without each member", () => {
    const peers = [40, 100, 900].map((value, index) => ({
      ...round, id: `peer-${String(index)}`, sourceUrl: `https://cloud${String(index)}.com/price`,
      sourceTitle: "Cloud financing", shortExcerpt: "Series A financing for a SaaS platform",
      observedFacts: [{
        id: "price", statement: `Cloud software Series A at a $${String(value)}M ${index === 2 ? "pre" : "post"}-money valuation`,
        metric: "company-valuation", value, unit: "USD millions", epistemicClass: "observed",
        researchIntent: "peer-cohort", subjectRole: "peer"
      }]
    }));
    const ledger = normalizeEvidenceBundle({ ...example, sourceRecords: [round, ...peers] });
    expect(countEligibleLedgerCohortSources(ledger, "software-saas")).toBe(2);
    const answer = composeActiveAnswer(runTraceAnalyzer(ledger));
    expect(answer.conclusions[0]).toMatchObject({
      support: "cohort-range", range: { base: { amount: 70 } },
      cohort: {
        anchorCount: 2, financingBasis: "post-money",
        omissionTest: { lowBase: { amount: 40 }, highBase: { amount: 100 } }
      }
    });
  });
});
