---
name: trace
description: Analyze private companies from public evidence for VC screening, market positioning, valuation ranges, fair-value review, biotech rNPV, or diligence. Use when a user asks to analyze a private or unlisted company, compare peers, trace claims to sources, estimate a supportable value range, review a recent funding valuation, or return a warning-bearing best-effort estimate from sparse evidence.
---

# TRACE

Resolve a legal entity and measurement date, build a structured evidence
ledger, select a data-appropriate analysis route, and produce matching
Markdown and JSON reports. Preserve the strict report as a diagnostic and
regression surface, and present the separate active answer as the user-facing
best effort. Treat TRACE as decision support; never present its output as an
appraisal or investment recommendation.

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

   The implemented direct source kinds are `document-url`,
   `sec-companyfacts`, and `clinical-trial-by-nct`. A plan may also opt into
   bounded Brave discovery with `autonomousWeb`; resolve the API key from the
   environment variable named in the plan and never persist it. Mark every
   direct source `target`, `peer`, or `market`; never treat a peer's operating
   facts as target-company inputs. The loop will:

   - turn each decision-controlling gap into a prioritized research task;
   - never replay an identical task or normalized query;
   - allow at most two explicit, lineage-tracked recoveries per gap; the
     built-in autonomous web planner first rewrites the query, then expands the
     source or evidence type;
   - try the next distinct configured source, structured API, or document
     representation when a recovery is not appropriate;
   - normalize and deduplicate new evidence, then recompute sufficiency, route,
     scenarios, and review;
   - stop after the configured request/round budget, when no eligible novel
     evidence is added and no distinct recovery or alternative remains, or
     when entity ambiguity makes further collection unsafe.
   When strict coverage remains low, `missing-peer-cohort-prior` schedules a
   target-free search after identity and route-defining gaps. Its bounded
   stages use the inferred industry route and exact funding stage when known,
   then rewrite the query and finally expand to aggregate market sources.
   Generic target documents require clause-local target naming before TRACE
   promotes a fact to target scope. For a historical measurement date, reject
   a later-acquired generic document when no exact declared or extracted
   publication date is available.
   Treat search titles and snippets as discovery metadata only. Reacquire each
   selected URL through the pinned document provider; only its fetched,
   hashed, cutoff-eligible target clauses may support qualitative routing,
   operating claims, or quantitative inputs.
7. If exact valuation inputs remain unavailable, keep the strict sufficiency,
   route, valuation, and reviewer result unchanged, then escalate the active
   answer in this order:

   - a verified route-plugin range;
   - a structurally valid provisional route-plugin range;
   - a cutoff-eligible industry/funding-stage cohort range built from typed
     peer/market `company-valuation` observations and versioned external
     aggregate anchors;
   - a conditional qualitative answer when no cutoff-safe numeric anchor
     exists.

   A cohort range is always low confidence and headline-only. It must expose
   anchor provenance, source quality, assumptions, range policy, and unresolved
   validation warnings. Never invent a target operating metric, price,
   multiple, probability, cap-table term, forecast, or financial input merely
   to make a route plug-in conclude.
8. Read `references/report-schema.md` before presenting results. Deliver the
   strict `report.json` / `report.md` and active
   `active-answer.json` / `active-answer.md` together, including conflicts,
   counterarguments, attempted recovery steps, remaining missing information,
   next diligence questions, run metadata, validation warnings, and, for
   research runs, the enriched evidence bundle and research log.

## Evidence rules

- Reference structured evidence IDs rather than repeatedly summarizing source
  documents.
- Do not count syndicated copies of one originating release as independent
  evidence.
- Do not use information published after the measurement-date cutoff.
- Mark every quantitative input as observed, extracted, calculated, assumed,
  inferred, or unknown.
- Record connector failures and every document URL actually attempted; nested
  discovery-candidate failure codes may be aggregated when only one
  representative failure carries full detail. Never cite search snippets as
  evidence.
- Keep raw HTML, JSON, text, and PDF acquisition inside the provenance
  boundary. Hash retrieved bytes, preserve content type and retrieval time,
  and retain page/field locators when available.
- Let missing evidence drive the next query. Never repeat an identical failed
  query. A recovery must materially rewrite the query, change the source
  boundary, or expand the evidence type, and must stop after two recoveries or
  when the remaining path cannot reduce the gap. Do not count a changed stage,
  result limit, credential-variable name, or excluded-URL list as a query
  rewrite.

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
- Use cohort anchors only for `headline-valuation`. Never copy them into
  enterprise value, total equity value, or security-level fair value.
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
