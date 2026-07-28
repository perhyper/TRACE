import type {
  FactResearchIntent,
  ObservedFact
} from "../domain/schemas.js";

export function canSupplyTargetAnalysis(
  fact: Pick<ObservedFact, "subjectRole" | "researchIntent">
): boolean {
  return (
    (fact.subjectRole === undefined || fact.subjectRole === "target") &&
    canSupplyTargetValuation(fact.researchIntent)
  );
}

export function canSupplyTargetValuation(
  researchIntent: FactResearchIntent | undefined
): boolean {
  return researchIntent === undefined || researchIntent === "target-gap";
}

export function canSupplyPeerMarketPosition(
  researchIntent: FactResearchIntent | undefined
): boolean {
  return (
    researchIntent === undefined ||
    researchIntent === "peer-market-position"
  );
}
