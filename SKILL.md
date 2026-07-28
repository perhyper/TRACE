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
4. For a complete evidence bundle, run:

   ```bash
   npm run trace -- analyze \
     --input <evidence-bundle.json> \
     --out <output-dir>
   ```

5. When decision-controlling gaps remain, read `references/data-sources.md`,
   create a `trace.research-plan.v1`, and run:

   ```bash
   npm run trace -- research \
     --input <evidence-bundle.json> \
     --plan <research-plan.json> \
     --out <output-dir>
   ```

   Explicit sources may be `document-url`, `sec-companyfacts`, or
   `clinical-trial-by-nct`. `autonomousWeb` enables bounded Brave discovery.
   The loop may rewrite a failed query and then expand its source or evidence
   type, but it never repeats an identical task and permits at most two
   lineage-tracked recoveries per gap.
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
  support.
- Mark quantitative inputs as observed, extracted, calculated, assumed,
  inferred, or unknown.
- Keep headline valuation, enterprise value, total equity value, and
  security-level fair value separate.
- Preserve the strict sufficiency, route, valuation, and reviewer results as
  the audit surface. The active answer is a separate user-facing projection.
- If strict sufficiency is insufficient, a cutoff-safe cohort headline takes
  precedence over a provisional headline. A cohort range is low-confidence,
  headline-only, and must expose its anchors, assumptions, and limitations.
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
