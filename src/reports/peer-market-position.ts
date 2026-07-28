import type {
  PeerMarketPosition
} from "../domain/schemas.js";

export function renderPeerMarketPositionMarkdown(
  assessment: PeerMarketPosition
): string[] {
  const coverage = [
    `- Status: ${assessment.status}`,
    `- Working route: ${assessment.route}`,
    `- Independent sources: ${String(assessment.sourceCount)} / 3`,
    `- Comparison bases: ${String(assessment.basisCount)} / 2 required`,
    `- Covered bases: ${assessment.coveredBases.length > 0 ? assessment.coveredBases.join(", ") : "None"}`,
    `- Rationale: ${assessment.rationale}`
  ];

  if (assessment.metricAssessments.length === 0) {
    return [
      ...coverage,
      "- Compatible metric ranges: None."
    ];
  }

  return [
    ...coverage,
    "",
    "| Basis | Metric | Definition / period | Peer observed range | Target | Position | Peer sources | Evidence |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...assessment.metricAssessments.map((metric) => {
      const unit = metric.normalizedUnit ?? "unit unresolved";
      const target =
        metric.target === undefined
          ? "n/a"
          : `${String(metric.target.normalizedValue)} ${metric.target.normalizedUnit ?? "unit unresolved"}`;

      return (
        `| ${metric.basis} | ${metric.metric} | ${metric.comparisonQualifier ?? "not resolved"} | ` +
        `${String(metric.observedRange.low)}–${String(metric.observedRange.high)} ${unit} | ` +
        `${target} | ${metric.position} | ${String(metric.sourceCount)} | ` +
        `${metric.evidenceIds.join(", ")} |`
      );
    })
  ];
}
