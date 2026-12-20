# Report schema policy

Last reviewed 2026-12-19

Use this policy before composing or reviewing TRACE Markdown and JSON reports.
It aligns with `src/domain/schemas.ts`, `SKILL.md`,
`references/contest-requirements.md`, and `eval/evaluation-protocol.md`.

## Required JSON contract

The machine-readable report must validate as `trace.report.v2` and include:

- company identity and measurement date;
- evidence ledger records with stable evidence IDs;
- browser-local evidence provenance with full `capturedAt` and
  `captureMethod` when applicable;
- sufficiency result, criteria, gaps, and rationale;
- route decision with selected, considered, and rejected candidates;
- separate valuation conclusions for headline valuation, enterprise value,
  total equity value, and security-level fair value;
- peer market-position coverage, basis-specific evidence, and any compatible
  target-versus-peer comparisons;
- reviewer status and findings;
- report sections for facts, inferences, conflicts, limitations,
  counterarguments, missing information, and next diligence questions;
- run metadata, including run ID, runtime version, command, measurement date,
  timestamps when available, input/output paths when available, and warnings.

This strict contract deliberately retains insufficiency, route abstention,
field-level abstention, and reviewer failures. It is the audit and regression
surface, not a user-facing refusal.

The v2 schema recomputes peer source/basis counts, canonical metric-to-basis
mapping, observation groups and ranges, compatible target positions, date
cutoffs, and review status. An unresolved peer assessment must retain the
`missing-peer-market-position` reviewer warning and report gap; relabelling a
metric, deleting the gap, or postdating an observation invalidates the
artifact.

## Active-answer contract

Every analyze or research run must also validate and write
`trace.answer.v2`. It includes:

- policy version, company identity, and measurement date;
- literal `status: answered`;
- `mode: supported | best-effort`;
- a working route with `verified`, `provisional`, or `fallback` basis;
- the same peer market-position assessment used by the strict report;
- exactly one conclusion for each of the four value fields, using
  `verified-range`, `provisional-range`, `cohort-range`, or `qualitative`;
- confidence rationale and the strict evidence-coverage score;
- explicit assumptions, unresolved deterministic validation warnings, and
  remaining missing information.

Policy `trace-active-answer-policy-2026-12-19-v4` adds a required
`analystReview` to the active answer. Earlier policy versions remain readable.
The review gives the approach, reasoning, a challenge specific to the route,
ordered next steps, dated financing references and milestone histories. Each
price and event points to a ledger record and fact. A reference may use the
publication date when the transaction date is unknown. Verify closing separately.
A plan's deadline can lie after the cutoff. A report of an outcome cannot.
Milestone exceptions require a low-confidence best-effort answer, with the
strict assessment preserved. The [analyst workflow](analyst-workflow.md)
describes how to annotate milestones and interpret missing updates.

A cohort range is schema-restricted to `headline-valuation`. New results report
`cohort.financingBasis` and, with at least two selected observations, the
lowest and highest leave-one-out bases in `cohort.omissionTest`. Each anchor has
exactly one provenance path: ledger `evidenceId` plus `factId`, or an external
`sourceReferenceId`. External publication dates may not postdate the answer's
measurement date. `anchorCount` equals the number of listed anchor
observations or aggregate statistics; it does not claim that many distinct
underlying companies.

The execution log records both active-answer output paths and a deterministic
hash of the validated active answer. Analyze command status is `completed`
when artifacts are written. Research status is `completed` or `partial`
according to remaining research gaps. Reviewer failure remains separately
visible as `reviewStatus` and active-answer warnings; it does not suppress the
answer. The answer schema also requires the same peer assessment and mandatory
warning/gap state as the strict report.

## Required Markdown sections

The Markdown report must represent the same validated result as JSON. Include,
at minimum:

- summary of company, measurement date, decision mode, sufficiency, route, and
  valuation/abstention state;
- evidence ledger or citation table keyed by evidence ID, with local capture
  method/time visibly marked when applicable;
- material facts and inferences with evidence IDs;
- valuation output with the four value fields kept separate;
- peer market-position coverage with transaction, operating, and multiple
  bases kept separate, including each metric's comparison definition/period;
- limitations, conflicts, counterarguments, and missing data;
- next diligence questions;
- reviewer findings and run metadata.

Markdown must not introduce material claims that are absent from, or
unsupported by, the JSON report.

## Citation and evidence rules

Every material claim must cite evidence IDs or explicit assumption IDs. Numeric
claims must preserve period, unit, currency, scale, and epistemic label. Do not
cite search snippets. Do not rely on duplicate records from the same
originating source as independent support.

## Authority-boundary wording

Reports must state that TRACE output is decision support, not an appraisal,
investment recommendation, benchmark-superiority claim, or contest-compliance
claim. Because official contest rules are not supplied, contest-specific
acceptance criteria must remain unverified unless later replaced by cited
official materials.

## Conflict and limitation handling

Conflicts, counterarguments, and missing data are first-class sections, not
appendix afterthoughts. If a gap blocks enterprise value, total equity value, or
security-level fair value, the strict report should abstain for that field and
name the missing evidence needed to proceed. The active answer maps that field
to a conditional qualitative conclusion while preserving the same gap and
review finding.
