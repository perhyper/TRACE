---
name: trace
description: Investigate private or unlisted companies and thin markets using dated public evidence. Use for screening and diligence memos, sparse financials, milestone reviews, historical as-of analysis, valuation ranges, biotech rNPV, comparable companies, financing or secondary transactions, and claim-to-source audits.
---

# TRACE

Investigate what can be concluded about a business or security as of a given
date. Reconstruct what has changed since the last credible price, challenge the
leading explanation and seek the evidence most likely to change the decision.
Use the runtime for traceable calculations and controls. Take responsibility
for interpreting the evidence and writing the memo. Provide decision support
only. Leave appraisal and investment recommendations to qualified professionals.

## Workflow

1. Read `references/analyst-workflow.md`. Resolve the decision mode, legal
   entity, aliases, perimeter, measurement date and valuation object. State a
   working hypothesis, a competing one and what would distinguish them.
   Ask only when ambiguity can change the company analyzed.
2. Read `references/evidence-policy.md` before admitting evidence. Prefer
   regulator, audited, legal, and government sources. Retain provenance and
   label company-originated assertions. Separate proceeds from price and
   security rights. Tag sourced material plans and updates as dated milestone
   facts before analysis. Search for contrary outcomes and missing cash needs.
3. Read `references/sector-routing.md` before choosing a route. Route selection
   controls required facts, validators, calculations, and recovery targets. A
   recent transaction is a calibration overlay, not the operating route.
4. For `valuation-review` and `full-analysis`, run the deterministic analyzer
   as a route-and-gap diagnostic, even when the supplied evidence bundle
   appears complete:

   ```bash
   npm run trace -- analyze \
     --input <evidence-bundle.json> \
     --out <output-dir>
   ```

   Do not deliver this diagnostic as a completed valuation workflow. Use
   `analyze` alone only for `evidence-ledger`, `route-selection`, benchmark
   replay, or an explicit offline/no-network request.
5. Read `references/data-sources.md` and build a target-specific cohort after
   classifying the company. For the normal valuation workflow, create a
   `trace.research-plan.v1` and run:

   ```bash
   npm run trace -- research \
     --input <evidence-bundle.json> \
     --plan <research-plan.json> \
     --out <output-dir>
   ```

   The plan's `cohort` object must record the selection rationale; business
   model, geography, scale, and maturity dimensions; at least three named
   peers with individual inclusion rationales; and any material exclusions.
   Do not use a built-in company list or static industry/stage medians. Rebuild
   the cohort for the target and measurement date.

   Prefer Codex's available Browser, Chrome, web, or Computer Use surface for
   discovery before requesting a separate search credential. When TRACE can
   reacquire a public source itself, put its URL in a `document-url` source.
   When a source is JavaScript-rendered, session-bound, or otherwise
   browser-only, read `references/local-rag.md` and use the local
   `prepare -> add -> run` handoff. The handoff accepts only saved HTML,
   XHTML, JSON, or PDF source documents and never invokes Brave.

   Explicit sources may be `document-url`, `local-document`,
   `sec-companyfacts`, or `clinical-trial-by-nct`. Keep `autonomousWeb`
   (bounded Brave discovery) as an opt-in fallback only when a Codex
   browser/local path is unavailable and the credential is intentionally
   configured. Every path requires the agent-built `cohort` object. Without
   autonomous discovery, supply explicit `peer-cohort` sources for at least
   three distinct declared peers plus `peer-market-position` coverage. Each
   explicit cohort source must set `cohortPeerName` to the exact corresponding
   `cohort.namedPeers[].name`. A gap-pinned local work order may omit a lineage
   only when the seed analysis already satisfies that lineage; every work item
   the order does emit remains mandatory.
   Declare `researchIntent=peer-market-position` and `subjectRole=peer|market`
   for explicit broad-peer sources; this keeps them out of target valuation
   inputs. Use `researchIntent=peer-cohort` only for the named cohort's
   company-valuation observations. A cohort valuation clause is eligible only
   when it identifies exactly one allowed named peer; do not infer attribution
   from a broad multi-company page or search query alone.

   Custom cohort and peer market-position research are mandatory in
   `valuation-review` and `full-analysis` whenever either has fewer than three
   eligible independent sources, even when another valuation path already
   produced a number. Cover every declared cohort peer across the bounded
   cohort query stages. The local work order emits one task for every named
   peer and requires all three broader market-position stages: public-company
   operating growth and trading multiples, then M&A precedents or private
   financings, then industry aggregates. The loop reserves attempts for both
   peer lineages, never repeats an identical
   task, and permits at most two lineage-tracked recoveries after the initial
   attempt for each gap. The `research` command re-normalizes acquired evidence
   and performs the final analysis itself; do not add another `analyze` pass.
   After bounded attempts are exhausted, keep unresolved gaps as warnings and
   deliver the strongest supported or wide low-confidence conclusion.
   If fewer than three named peers can be defended, document the attempted
   comparisons and exclusions. Deliver a partial assessment with the
   diagnostic, without representing the research workflow as completed.
6. Read `references/valuation-policy.md` before calculating a range. Use
   deterministic code only for implemented calculations. Never invent a
   target metric, multiple, probability, cap-table term, forecast, or other
   financial input. Compare original assumptions to current evidence. Inspect
   `analystReview` and any cohort omission test. Reconcile disagreements with
   at least one alternative explanation or record why it cannot be tested.
7. Read `references/report-schema.md` before delivery. An analysis writes the
   strict report and active answer in both JSON and Markdown, plus a JSON
   execution log. A research run also writes the enriched evidence bundle and
   research log.
8. Write a concise decision memo alongside the generated artifacts. Check
   material claims against original sources using the procedure in
   `references/analyst-workflow.md`. Distinguish missing proof from contrary
   evidence. State what would overturn the conclusion and rank the next
   diligence requests by decision impact. Keep the result qualitative where
   there is no defensible numeric basis.

## Non-negotiable controls

- Enforce the measurement-date cutoff. Reject later-acquired generic documents
  without an exact publication date.
- A target-company transaction headline may enter current valuation arithmetic
  only through 180 calendar days after its transaction date. Older transactions
  are historical context and must not anchor or suppress current research.
- Peer operating facts, multiples, valuation transactions, and cohort
  valuation anchors may enter comparison arithmetic only through 366 calendar
  days after their reference date. Older material may explain history but may
  not resolve a current peer or cohort gap.
- Treat search titles and snippets as discovery metadata only. Reacquire and
  hash a selected source before using its contents as evidence.
- For browser-local acquisition, retain the canonical original HTTPS URL,
  script-generated UTC capture time, capture method, content type, exact byte
  length, and SHA-256. Never promote a plain-text copy, screenshot, OCR result,
  copied accessibility text, or agent-authored summary to source evidence.
  Never rewrite original HTML/JSON into a source artifact. A local hash proves
  the analyzed bytes, not URL, date, or source-class authenticity.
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
- If strict sufficiency is insufficient, a recent, dynamically researched
  cohort headline takes precedence over a provisional headline. A cohort range
  is low-confidence, headline-only, and must expose its ledger-backed anchors,
  assumptions, and limitations. Never synthesize a range from static embedded
  benchmark constants.
- An unresolved peer market-position gap is a review warning, not a reason to
  suppress an otherwise valid target answer.
- Surface conflicts, failed retrievals, remaining gaps, validation warnings,
  and next diligence questions.

## Conditional references

- Contest or submission work:
  `references/contest-requirements.md`
- Provider selection, caching, and cohort anchors:
  `references/data-sources.md`
- Browser-local research handoff:
  `references/local-rag.md`
- Method, prior, or evaluation changes:
  `references/research-basis.md`
- Frozen private-company benchmark v1:
  `eval/evaluation-protocol.md` and `eval/benchmark/change-control.md`
- Registered internal benchmark v2:
  `eval/benchmark/official-v2/preregistration-v2.md` and
  `eval/benchmark/official-v2/official-results-v2.md`
- Financial claim retrieval and review exercises
  `eval/public-datasets/findver/README.md`

Use fixtures under `fixtures/` for reproducible runs. Keep routing, recovery,
and valuation logic company-agnostic.
