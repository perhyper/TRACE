---
name: trace
description: Analyze private companies from public evidence for VC screening, market positioning, valuation ranges, fair-value review, biotech rNPV, or diligence. Use when a user asks to analyze a private or unlisted company, compare peers, trace claims to sources, estimate a supportable value range, review a recent funding valuation, or abstain safely when evidence is insufficient.
---

# TRACE

Resolve a legal entity and measurement date, build a structured evidence
ledger, select a data-appropriate analysis route, and produce matching
Markdown and JSON reports. Treat TRACE as decision support; never present its
output as an appraisal or investment recommendation.

## Workflow

1. Fix the user's decision mode, target legal entity, and measurement date.
   Ask only when an unresolved identity could change the company analyzed.
2. Read `references/evidence-policy.md` before collecting or accepting
   evidence. Prefer regulator, audited, legal, and government sources. Label
   company-originated assertions and retain retrieval time and source URL.
3. Read `references/sector-routing.md` when choosing a route. Treat the route
   as an executable research-and-valuation plug-in, not a report label. Use
   route-specific required facts, validators, valuation methods, and fallback
   scenarios. A recent transaction is a calibration overlay and must not
   displace the company's operating route.
4. Read `references/valuation-policy.md` before calculating a range. Use code
   for normalization, multiples, DCF, rNPV, and scenario arithmetic. Keep
   headline valuation, enterprise value, total equity value, and
   security-level value distinct.
5. For a supplied, already complete evidence bundle, run the single-pass
   analyzer:

   ```bash
   npm run trace -- analyze --input <evidence-bundle.json> --out <output-dir>
   ```

6. When route-specific fact gaps remain, create a
   `trace.research-plan.v1` with explicit sources and run the product research
   loop:

   ```bash
   npm run trace -- research \
     --input <evidence-bundle.json> \
     --plan <research-plan.json> \
     --out <output-dir>
   ```

   The implemented source kinds are `document-url`, `sec-companyfacts`, and
   `clinical-trial-by-nct`. Mark every source `target`, `peer`, or `market`;
   never treat a peer's operating facts as target-company inputs. The loop
   will:
   - turn each decision-controlling gap into a prioritized research task;
   - retry explicitly retryable connector failures within the configured
     per-task attempt cap, then try the next distinct configured source,
     structured API, or document representation;
   - normalize and deduplicate new evidence, then recompute sufficiency, route,
     scenarios, and review;
   - stop after the configured request/round budget, when no eligible novel
     evidence is added, or when entity ambiguity makes further collection
     unsafe.
   Generic target documents require clause-local target naming before TRACE
   promotes a fact to target scope. For a historical measurement date, reject
   a later-acquired generic document when no exact declared or extracted
   publication date is available.
7. If exact valuation inputs remain unavailable, use a route-appropriate
   proxy, peer multiple, or low/base/high sensitivity only when that input is
   present in the evidence ledger with explicit provenance. TRACE does not yet
   generate empirical priors, a DCF forecast, or an asset-income forecast on
   its own. Prefer a partial result over abandoning the entire analysis, but
   never invent a prior, peer, price, multiple, probability, cap-table term,
   forecast, or financial input merely to avoid abstention.
8. Read `references/report-schema.md` before presenting results. Deliver the
   generated Markdown and JSON together, including conflicts,
   counterarguments, attempted recovery steps, remaining missing information,
   next diligence questions, run metadata, and, for research runs, the
   enriched evidence bundle and research log.

## Evidence rules

- Reference structured evidence IDs rather than repeatedly summarizing source
  documents.
- Do not count syndicated copies of one originating release as independent
  evidence.
- Do not use information published after the measurement-date cutoff.
- Mark every quantitative input as observed, extracted, calculated, assumed,
  inferred, or unknown.
- Record failed access and extraction attempts; never cite search snippets as
  evidence.
- Keep raw HTML, JSON, text, and PDF acquisition inside the provenance
  boundary. Hash retrieved bytes, preserve content type and retrieval time,
  and retain page/field locators when available.
- Let missing evidence drive the next query. Repeat an identical failed query
  only when the connector marks it retryable and the bounded attempt cap has
  not been reached; do not keep looping after recovery paths add no new
  cutoff-eligible evidence.

## Valuation guardrails

- Use a recent transaction only as a calibration input after checking timing,
  orderliness, transaction type, and disclosed rights.
- Do not apply one price to every share class when preferences, dilution, or
  cap-table terms are unknown.
- Prefer low/base/high scenarios and show the assumptions that move the range.
- Select the latest cutoff-eligible fact period for each typed metric. Do not
  combine explicitly mismatched operating, growth, asset/liability, cash, or
  debt periods. A dated comparison multiple must not predate its selected
  operating metric. Disclose when an otherwise usable input has no fact-level
  period date.
- Use the implemented sector engines: P/B or P/E for financial services,
  ARR/revenue multiples for SaaS, reconciled net-revenue/GMV/take-rate
  economics for marketplaces, precomputed unrisked NPV times cited PTRS for
  biotech, and NAV or gross-assets-less-liabilities for asset-heavy companies.
  DCF, cash-flow forecasting, and asset-income capitalization are future
  routes, not current capabilities.
- Keep market position, company quality, valuation, investment thesis, and
  information confidence as separate outputs.
- Preserve professional review responsibility and disclose that AI augments
  rather than replaces expert judgement.

## Resource map

- Read `references/contest-requirements.md` before contest or submission work.
- Read `references/data-sources.md` when selecting providers or caching data.
- Read `references/research-basis.md` when changing a method, prior, or
  evaluation rule.
- Read `eval/evaluation-protocol.md` before running or changing a benchmark.
- Use fixtures under `fixtures/` for a reproducible first run; never hardcode
  a target company into routing or valuation logic.
