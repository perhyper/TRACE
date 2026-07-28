---
name: trace
description: Analyze private or unlisted companies from public evidence for VC screening and diligence. Use for private-company or VC memos, peer and market-position comparisons, historical as-of analysis, valuation ranges, biotech rNPV, funding-round or secondary-transaction reviews, and claim-to-source audits.
---

# TRACE

Analyze a private company from cutoff-safe public evidence. Resolve the legal
entity and measurement date, preserve a structured evidence ledger, choose a
supported route, and produce matching audit and active-answer artifacts. Treat
every result as decision support, not an appraisal or investment
recommendation.

## Workflow

1. Resolve the decision mode, target legal entity, aliases, and measurement
   date. Ask only when ambiguity can change the company analyzed.
2. Read `references/evidence-policy.md` before admitting evidence. Prefer
   regulator, audited, legal, and government sources; retain provenance and
   label company-originated assertions.
3. Read `references/sector-routing.md` before choosing a route. Route selection
   controls required facts, validators, calculations, and recovery targets. A
   recent transaction is a calibration overlay, not the operating route.
4. Run the deterministic analyzer first, even when the supplied evidence bundle
   appears complete:

   ```bash
   npm run trace -- analyze \
     --input <evidence-bundle.json> \
     --out <output-dir>
   ```

   Treat this as the initial diagnostic. A complete workflow also requires the
   peer market-position check below.
5. When any research gap remains, including
   `missing-peer-market-position`, read `references/data-sources.md`, create a
   `trace.research-plan.v1`, and run:

   ```bash
   npm run trace -- research \
     --input <evidence-bundle.json> \
     --plan <research-plan.json> \
     --out <output-dir>
   ```

   Explicit sources may be `document-url`, `sec-companyfacts`, or
   `clinical-trial-by-nct`. `autonomousWeb` enables bounded Brave discovery.
   Declare `researchIntent=peer-market-position` and `subjectRole=peer|market`
   for explicit broad-peer sources; this keeps them out of target valuation
   inputs. Every complete research plan must include `autonomousWeb` or at
   least one such explicit peer source; a target-only source does not satisfy
   the mandatory peer attempt.
   Peer market-position research is mandatory even when TRACE already produced
   a target valuation: first seek public-company operating growth and trading
   multiples, then M&A precedents or private financings, then industry
   aggregates. The loop never repeats an identical task and permits at most two
   lineage-tracked recovery tasks after the initial attempt for each gap in one
   research run. The `research` command re-normalizes acquired evidence and
   performs the final analysis itself; do not add a redundant `analyze` pass.
   After the bounded attempts are exhausted, an unresolved peer gap remains a
   reported warning and does not require rerunning the same research command.
6. Read `references/valuation-policy.md` before calculating a range. Use
   deterministic code only for implemented calculations. Never invent a
   target metric, multiple, probability, cap-table term, forecast, or other
   financial input.
7. Read `references/report-schema.md` before delivery. An analysis writes the
   strict report and active answer in both JSON and Markdown, plus a JSON
   execution log. A research run also writes the enriched evidence bundle and
   research log.

## Non-negotiable controls

- Enforce the measurement-date cutoff. Reject later-acquired generic documents
  without an exact publication date.
- Treat search titles and snippets as discovery metadata only. Reacquire and
  hash a selected source before using its contents as evidence.
- Use stable evidence IDs and do not count syndicated copies as independent
  support. Count publisher/issuer independence, not page URLs.
- Keep operating performance, transaction or financing values, and market
  multiples as separate peer comparison bases. Compare the target only with the
  same typed metric, definition/period, compatible unit, route, and recent
  vintage; never pool those bases into one arithmetic range.
- Treat peer coverage as sufficient only with at least three independent,
  cutoff-eligible, unit-valid sources spanning at least two comparison bases.
  Keep the peer gap open when no target metric has a two-source compatible
  range.
- Mark quantitative inputs as observed, extracted, calculated, assumed,
  inferred, or unknown.
- Keep headline valuation, enterprise value, total equity value, and
  security-level fair value separate.
- Preserve the strict sufficiency, route, valuation, and reviewer results as
  the audit surface. The active answer is a separate user-facing projection.
- If strict sufficiency is insufficient, a cutoff-safe cohort headline takes
  precedence over a provisional headline. A cohort range is low-confidence,
  headline-only, and must expose its anchors, assumptions, and limitations.
- An unresolved peer market-position gap is a review warning, not a reason to
  suppress an otherwise valid target answer.
- Surface conflicts, failed retrievals, remaining gaps, validation warnings,
  and next diligence questions.

## Conditional references

- Contest or submission work:
  `references/contest-requirements.md`
- Provider selection, caching, and cohort anchors:
  `references/data-sources.md`
- Method, prior, or evaluation changes:
  `references/research-basis.md`
- Frozen private-company benchmark v1:
  `eval/evaluation-protocol.md` and `eval/benchmark/change-control.md`
- Registered internal benchmark v2:
  `eval/benchmark/official-v2/preregistration-v2.md` and
  `eval/benchmark/official-v2/official-results-v2.md`

Use fixtures under `fixtures/` for reproducible runs. Keep routing, recovery,
and valuation logic company-agnostic.
