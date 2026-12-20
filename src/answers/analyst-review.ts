import type {
  ActiveAnswerConclusion, ActiveAnswerRoute, AnalystReview, PeerMarketPosition
} from "../domain/schemas.js";
import { exactValuationAmount, financingBasis } from "../domain/valuation-amount.js";
import { milestoneStatus, requiresReassessment } from "../domain/milestones.js";
import type { EvidenceLedger } from "../providers/evidence-bundle.js";
import { canSupplyTargetAnalysis } from "../runtime/fact-scope.js";

type Milestone = AnalystReview["milestones"][number];
type Route = ActiveAnswerRoute["route"];

const diligence: Record<Route, [string, string]> = {
  "software-saas": [
    "Reconcile recurring contracts, churn and expansion to dated ARR. Obtain EV/ARR peers on that definition or use a separate revenue comparison.",
    "If pilots, services or nonrenewals explain growth, rebuild recurring revenue before applying a software multiple."
  ],
  marketplace: [
    "Reconcile settled volume less cancellations and refunds to net take rate and recognized platform revenue.",
    "If the platform acts as principal or subsidizes volume, reassess gross versus net recognition before comparing prices."
  ],
  "financial-services": [
    "Verify who holds credit and deposit risk, then reconcile tangible equity, required capital and sustainable earnings.",
    "If partner banks retain the risk, test fee economics before relying on a balance-sheet multiple."
  ],
  "biotech-rnpv": [
    "Match trial milestones to indication, territory, economic rights and the cost of funding the next readout.",
    "If enrollment slips or rights are narrower than assumed, revise timing and remaining costs before revisiting success probabilities."
  ],
  "asset-based": [
    "Check title, ownership percentages, current asset marks and the debt secured against each asset.",
    "If a mark assumes an orderly sale that financing deadlines preclude, test a separate realization scenario."
  ],
  "general-private-company": [
    "Reconcile reported earnings to sustainable EBITDA and cash conversion. Where earnings are unstable, test revenue against margins.",
    "If one-off income or customer concentration drives earnings, rebuild the maintainable base before applying peer multiples."
  ],
  "recent-transaction": [
    "Verify closing, new cash, shares sold, investor rights and whether participation was voluntary.",
    "If the trade was forced or preferred terms changed, withdraw its use as a direct reference and rebuild from operations."
  ]
};

function collectEvidence(ledger: EvidenceLedger) {
  const milestones = new Map<string, Milestone>();
  const financingReferences: AnalystReview["financingReferences"] = [];
  for (const record of ledger.evidence) {
    if (!record.publishedDate || record.publishedDate > ledger.measurementDate) continue;
    for (const fact of record.observedFacts) {
      const date = fact.period?.instantDate ?? fact.period?.endDate ?? record.effectiveDate ?? record.publishedDate;
      if (date > ledger.measurementDate || Object.values(fact.period ?? {}).some((d) =>
        d !== undefined && d > ledger.measurementDate)) continue;
      const ref = { evidenceId: record.id, factId: fact.id };
      if (fact.milestone) {
        const { key, dueDate, event } = fact.milestone;
        const id = JSON.stringify([key, dueDate]);
        const item: Milestone = milestones.get(id) ?? { key, dueDate, status: "open", events: [] };
        item.events.push({ ...ref, event, date, statement: fact.statement });
        milestones.set(id, item);
      } else if (fact.metric === "company-valuation" && fact.subjectRole === "target" &&
        canSupplyTargetAnalysis(fact) && ["observed", "extracted"].includes(fact.epistemicClass)) {
        const amount = exactValuationAmount(fact.statement);
        if (!amount || amount.amount !== fact.value || fact.unit !== `${amount.currency} ${amount.scale}`) continue;
        financingReferences.push({ ...ref, referenceDate: date, amount, basis: financingBasis(fact.statement) });
      }
    }
  }
  for (const item of milestones.values()) {
    item.events.sort((a, b) => a.date.localeCompare(b.date));
    item.status = milestoneStatus(item, ledger.measurementDate);
  }
  return {
    milestones: [...milestones.values()].sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    financingReferences: financingReferences.sort((a, b) => b.referenceDate.localeCompare(a.referenceDate))
  };
}

export function buildAnalystReview(
  ledger: EvidenceLedger,
  route: Route,
  conclusions: readonly ActiveAnswerConclusion[],
  peers: PeerMarketPosition
): AnalystReview {
  const { milestones, financingReferences } = collectEvidence(ledger);
  const [operatingCheck, challenge] = diligence[route];
  const headline = conclusions[0];
  const operating = conclusions.find((item) =>
    item.field !== "headline-valuation" && item.support !== "qualitative");
  const cohort = headline?.support === "cohort-range" ? headline.cohort : undefined;
  const nextSteps: string[] = [];
  if (ledger.target.identityConfidence !== "resolved") {
    nextSteps.push("Resolve the legal entity and parent or subsidiary perimeter before relying on company-specific amounts.");
  }
  const changed = milestones.filter(requiresReassessment);
  for (const item of changed) {
    nextSteps.push(`Reconcile “${item.key}” against the original ${item.dueDate} deadline (${item.status}). Check cash needed to reach the next milestone before carrying a historical price forward.`);
  }
  const review: AnalystReview = {
    milestones, financingReferences, nextSteps, challenge,
    approach: "evidence-recovery",
    reasoning: "No usable target range or peer prior emerged. Build a dated operating case and identify the observation that would change it."
  };
  if (operating && operating.support !== "qualitative") {
    review.approach = "operating-method";
    review.reasoning = `Start with the ${operating.support} ${operating.method} result for ${operating.field}. Reconcile differences in the instrument, date and rights before comparing a financing price.`;
  } else if (cohort) {
    review.approach = "peer-context";
    review.reasoning = `Only a peer starting point is shown for the headline. The ${String(cohort.anchorCount)} selected observations cannot establish target economics.`;
    if (cohort.anchorCount === 1) {
      nextSteps.push("Removing the sole anchor leaves no comparison. Find an independent financing on the same basis before narrowing the range.");
    }
  } else if (headline && headline.support !== "qualitative") {
    review.approach = "transaction-calibration";
    review.reasoning = "Use the transaction as a dated headline reference. Check changes in performance and market conditions since closing before relying on the price.";
  } else if (milestones.length) {
    review.approach = "milestones";
    review.reasoning = "Compare dated expectations with outcomes. Revisit time to commercialization and financing needs without assigning unsupported probabilities or valuation premiums.";
  }
  if (financingReferences.length || review.approach === "transaction-calibration") {
    nextSteps.push("Check the round documents for primary proceeds, secondary sales, preferences and dilution. Keep reported amounts separate from the value of common shares.");
  }
  if (changed.length) {
    review.reasoning += " Reopen the assumptions behind any range until the milestone exceptions are reconciled.";
  }
  nextSteps.push(operatingCheck);
  if (peers.status === "insufficient" || !peers.metricAssessments.some((m) => m.position !== "position-unresolved")) {
    nextSteps.push("Seek independent operating and pricing evidence with matching periods and definitions before inferring relative market position.");
  }
  return review;
}
