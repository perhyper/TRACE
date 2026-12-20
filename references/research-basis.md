# Research and professional basis

Last reviewed 2026-12-19

This file records why a rule exists and where it should appear in code or
tests. It is not an execution-specific evidence ledger.

## Valuation basis

The [analyst workflow](analyst-workflow.md) translates the literature into
actions and separates analyst judgment from executable methods. The
[IFRS unquoted-equity examples](https://www.ifrs.org/content/dam/ifrs/supporting-implementation/ifrs-13/education-ifrs-13-eng.pdf)
inform selection of a technique given the data available.
[Damodaran's work on young companies](https://pages.stern.nyu.edu/~adamodar/pdfiles/papers/younggrowth.pdf)
informs the distinction between survival and conditional operating economics.
[Gornall and Strebulaev](https://www.nber.org/papers/w23895) motivate checking
class rights before assigning a financing price to other securities. TRACE
imports no sample averages or discounts from these papers. See
`src/answers/analyst-review.ts`, `src/runtime/cohort-prior.ts` and
`tests/analyst-review.test.ts` for the dated milestone, financing basis and
peer sensitivity controls.

### IFRS Foundation, IFRS 13 Fair Value Measurement

- Source: https://www.ifrs.org/issued-standards/list-of-standards/ifrs-13-fair-value-measurement/
- Authority: international accounting standard setter; primary normative
  source
- Adopted principle: fair value is an exit price in an orderly transaction
  between market participants at the measurement date
- Implementation consequence: require `measurementDate`; distinguish a
  company-reported headline value from a fair-value conclusion; record market
  and transaction assumptions
- Implemented locations: valuation policy, schemas, recent-transaction method,
  report disclaimer
- Limitation: TRACE is not an IFRS-compliant appraisal and cannot establish
  compliance without a qualified valuer and full instrument data

### IPEV Board, International Private Equity and Venture Capital Valuation Guidelines, December 2025

- Source:
  https://www.privateequityvaluation.com/Portals/0/Documents/Guidelines/2025%20IPEV%20Valuation%20Guidelines.pdf
- Authority: specialist industry guidance aligned to IFRS 13 and ASC 820
- Version note: published 2025-12-11; effective for quarterly reporting
  periods beginning on or after 2026-04-01, with early adoption encouraged
- Adopted principles: apply consistent methods at each measurement date;
  document inputs and significant judgements; calibrate models to a recent
  investment only when appropriate; do not automatically treat that price as
  fair value; consider different share-class rights; backtest realized events;
  retain professional judgement and accountability when AI is used. Section
  2.1 requires an estimate using one or more valuation techniques when no
  active market exists. Section 2.5 warns against excessive caution despite
  uncertainty. Section 5.18 says limited information does not remove the
  valuation obligation and describes compensating information risk through a
  higher required return and lower value. Sections 1.6 and 3.4 emphasize
  consistent treatment and comparability by development stage, industry,
  geography, size, risk, and growth. Section 3.5 says industry benchmarks are
  generally more useful as a sanity check than as the main fair-value method.
- Implementation consequence: transaction-age and quality checks, explicit
  share-right visibility, method limitations, reviewer output, backtest
  records, a low-confidence active-answer fallback that widens for missing
  information without relabeling a cohort headline as verified fair value, and
  a separate peer market-position sanity check that can consider operating
  growth, public trading multiples, M&A precedents, private financings, and
  industry aggregates without pooling unlike value concepts
- Implemented locations: `references/valuation-policy.md`, valuation modules,
  review module, evaluation protocol
- Limitation: the guidelines' legal terms restrict some reuse and translation;
  TRACE cites and operationalizes high-level principles without reproducing
  the document

TRACE's requirement for three independent sources spanning two comparison
bases, and its below/within/above observed-range labels, are local engineering
controls rather than IPEV requirements or empirically calibrated confidence
thresholds. The diagnostic is therefore reported separately from the executable
valuation method and remains unresolved unless the target and peers share a
typed metric and compatible unit.

The additional comparison-definition gates (ARR versus GAAP revenue growth,
period duration, forward/NTM versus trailing/LTM multiple horizons,
financing/transaction subtype, and clinical phase), the publisher/issuer
deduplication heuristic, the 180-day target-transaction window, and the 366-day
peer/cohort window are also local fail-closed engineering controls.
They operationalize IPEV's high-level comparability and recent-transaction
principles; the cited guidance does not prescribe these exact labels, source
counts, or time windows. TRACE therefore exposes them in the report and tests
rather than presenting them as calibrated confidence levels.

`researchIntent` is a TRACE provenance control rather than a literature-derived
valuation method. It separates decision-controlling target research,
headline-cohort anchors, and broad market-position research so retrieval
expansion cannot silently change the route valuation or cohort prior.

### Historical Carta cohort research

- Methodology:
  https://carta.com/data/explore/round-benchmarking/series-b/
- Provider description: the interactive benchmark covers approximately
  20,000 primary equity fundraising rounds completed by U.S. Carta cap-table
  customers from January 2021 onward and supports stage, sector, region, and
  time filters. Carta states that published customer studies are aggregated
  and anonymized.
- Adopted principle: industry and funding stage materially improve comparison
  relevance, but they are not enough by themselves; business model, geography,
  scale, maturity, and current market conditions also matter.
- Implementation consequence: these sources informed an earlier prototype,
  but their numeric values are not embedded in the active runtime. A current
  run must build a target-specific cohort, reacquire each justified source,
  preserve its ledger provenance, and pass the 366-day window.

Historical facts reviewed during prototype development:

- Carta, “VC Startup Fundraising Benchmarks From 1000 Rounds,” published
  2026-07-10:
  https://carta.com/data/linkedin-vc-fundraising-benchmarks-2026/
  More than 1,000 U.S. software primary rounds from the preceding six months,
  excluding bridges and extensions; reported medians are USD 24.3M seed,
  80M Series A, 191M Series B, 391M Series C, and 789M Series D.
- Carta, “Startup Valuations From Seed to Series D Right Now,” published
  2025-04-28:
  https://carta.com/data/linkedin-startup-valuations-seed-to-series-d-2025/
  1,084 U.S. software primary rounds from roughly the preceding six months,
  excluding bridges and extensions; explicit pre-money medians are USD 15.2M,
  48.9M, 115M, 254M, and 545M from seed through Series D.
- Carta, “At early stages of VC, rising round sizes and record-breaking
  valuations,” published 2026-03-05:
  https://carta.com/data/record-setting-valuations/
  Q4 2025 all-sector U.S. primary-round post-money medians are USD 24M seed
  and 78.7M Series A.
- Carta, “Industry spotlight: Fintech fundraising is trending up in 2024,”
  published 2024-12-19:
  https://carta.com/data/industry-spotlight-fintech-2024/
  Q3 2024 fintech figures include USD 11.5M seed and a USD 49–50M Series A
  band; TRACE records 49.5M only as the disclosed band midpoint.
- Carta, “Five charts showing how VC funding has shifted by sector,” published
  2023-12-19:
  https://carta.com/data/vc-shifts-2023/
  Q3 2023 exact biotech figures include USD 20.3M seed and 157.5M Series B.
- Carta, “Seed valuations varied significantly by sector in 2022,” published
  2023-03-07:
  https://carta.com/data/seed-valuations-2022/
  The article reports an all-sector Q4 2022 seed median of USD 14M.

Reviewed but not encoded:

- Carta, *Private Market Report Q1 2021*:
  https://carta.com/wp-content/uploads/2021/05/Private-Market-Report-Q1-2021.pdf
  The report documents an aggregated and anonymized sample of more than 19,000
  companies and charts seed/Series A post-money valuation history. TRACE does
  not hardcode approximate values read from the chart because exact
  machine-readable point values are not supplied in the report text.

Limitations: Carta is a proprietary, selected sample of U.S. companies using
its cap-table product and completing financings. It is subject to selection,
survivorship, reporting, administrative-lag, geography, and market-cycle bias.
Some referenced headline figures are explicitly pre-money or post-money while
others are described only as valuation. They therefore cannot substitute for
agent-selected current comparables and are not enterprise value,
security-level fair value, independent company observations, or an empirical
confidence interval. IPEV does not make an aggregate benchmark a compliant
fair-value method.

## Evidence and AI evaluation basis

### NIST, Artificial Intelligence Risk Management Framework 1.0

- Citation: Tabassi, E. (2023), NIST AI 100-1,
  https://doi.org/10.6028/NIST.AI.100-1
- Authority: U.S. national standards institute; voluntary cross-sector
  framework
- Adopted principles: evaluate validity and reliability, transparency,
  explainability, and accountability in the context of use; use documented,
  repeatable test/evaluation/verification/validation processes
- Implementation consequence: preserve structured routes, evidence IDs,
  deterministic calculations, run metadata, failures, and a preregistered
  primary metric
- Planned locations: run manifest, evaluation scorer, result schema
- Limitation: NIST AI RMF is not a finance-specific performance standard

### Jiang et al., “Active Retrieval Augmented Generation”

- Citation: Zhengbao Jiang et al., *Proceedings of EMNLP 2023*, 7969–7992,
  https://aclanthology.org/2023.emnlp-main.495/
- Evidence type: peer-reviewed retrieval and long-form generation study
- Adopted principle: a one-shot retrieve-then-generate pipeline can miss facts
  that become identifiable only during analysis; retrieval may be triggered
  again from a concrete low-confidence or missing-information state
- Implementation consequence: TRACE treats insufficiency as a research task
  before treating it as a terminal abstention, subject to deterministic round,
  request, per-gap recovery, document, extracted-record, time, and
  no-new-evidence limits. Identical tasks and normalized queries are never
  replayed; at most two lineage-tracked recoveries must materially change the
  query, source, or evidence type. The built-in autonomous web planner uses a
  query rewrite followed by source/evidence-type expansion. For valuation
  workflows it also requires an agent-built cohort specification and reserves
  bounded attempts for both the cohort and broad market-position lineages,
  even when another valuation method has concluded. Natural-language
  query identity ignores recovery-stage, result-count, credential-variable,
  and excluded-URL bookkeeping so cosmetic parameter changes cannot qualify
  as recovery.
- Implemented locations: `src/research/loop.ts`, `src/research/trace-runtime.ts`,
  research log output, and research-loop tests
- Limitation: FLARE's sentence-level confidence trigger and general
  knowledge-intensive tasks do not validate private-company valuation or
  TRACE's source-quality policy

### Trivedi et al., “Interleaving Retrieval with Chain-of-Thought Reasoning for Knowledge-Intensive Multi-Step Questions”

- Citation: Harsh Trivedi et al., *Proceedings of ACL 2023*, 10014–10037,
  https://aclanthology.org/2023.acl-long.557/
- Evidence type: peer-reviewed multi-step retrieval and reasoning study
- Adopted principle: what must be retrieved can depend on facts established in
  an earlier reasoning step, so research planning and evidence assessment
  should alternate rather than run as one fixed query batch
- Implementation consequence: route-specific fact gaps generate the next
  connector tasks; acquired facts are normalized and the route and valuation
  are recomputed before another round
- Implemented locations: route plug-in requirements, research planner, and
  no-progress stopping rule
- Limitation: reported gains are on multi-hop QA benchmarks, not financial
  report generation; TRACE still needs product-level verification

### Yan et al., “Corrective Retrieval Augmented Generation”

- Citation: Shi-Qi Yan et al., arXiv:2401.15884,
  https://arxiv.org/abs/2401.15884
- Evidence type: research preprint with an open implementation
- Adopted principle: low-quality retrieval should trigger a corrective action,
  including a different source or broader search, instead of being passed
  unchanged into generation
- Implementation consequence: connector results are assessed for novelty,
  cutoff eligibility, target identity, and route relevance. A failure or
  no-progress result can trigger a distinct query rewrite and then a bounded
  source/evidence-type expansion; identical query fingerprints remain blocked.
- Implemented locations: acquisition loop, autonomous web planner, source
  plan, connector result policy, and failure log
- Limitation: the paper's retrieval evaluator and web-search setting are not
  adopted as authoritative evidence-quality labels. TRACE's current query
  transformations are deterministic route/gap heuristics, not an LLM-trained
  retrieval policy.

### Browser-local acquisition boundary

- Evidence type: local engineering and provenance control
- Adopted principle: when Codex already has a browser-capable discovery
  surface, TRACE does not need a second search provider merely to discover
  URLs. Directly reacquirable public URLs remain preferred; browser-only
  documents cross into TRACE through a bounded local manifest.
- Implementation consequence: the provider-neutral work order covers every
  open gap and, when comparison lineages are insufficient, every named cohort
  peer plus three peer-market stages. Captures
  retain canonical origin URL, workflow-clock capture time/method, MIME type,
  byte length, and SHA-256; `local-document` rejects path escapes, symlinks,
  screenshots, plain-text copies, type mismatches, old captures, unverified
  historical publication dates, and modified files before reusing the existing
  deterministic extractor.
- Implemented locations: `scripts/local-rag.ts`,
  `src/research/local-rag.ts`,
  `src/research/connectors/local-document.ts`, and
  `references/local-rag.md`
- Limitation: Browser and Computer Use execute in the Codex agent environment,
  not inside the standalone TRACE CLI. A local hash proves artifact
  immutability after capture, not origin URL, publication date, or source-class
  authenticity. The capture operator must supply unmodified original bytes.

### Brave Search API discovery fallback boundary

- Documentation: Brave Search API
  [Web Search reference](https://api-dashboard.search.brave.com/api-reference/web/search/get),
  [authentication guide](https://api-dashboard.search.brave.com/documentation/guides/authentication),
  and [rate-limit guide](https://api-dashboard.search.brave.com/documentation/guides/rate-limiting)
- Evidence type: official provider documentation
- Adopted principle: retain the fixed Web Search endpoint as an opt-in
  fallback with an `X-Subscription-Token`, bounded query/result parameters,
  strict safe search, explicit language, and structured handling of HTTP 429
  and provider errors
- Implementation consequence: TRACE accepts the API output only as discovery
  metadata, persists neither the credential nor search snippets as evidence,
  and reacquires selected public HTTPS URLs through its independently
  validated and DNS-pinned document path. Every URL submitted to that path is
  logged and contributes to later bounded recovery exclusion lists.
- Implemented locations: `src/providers/brave-search.ts`,
  `src/research/web-planner.ts`, and
  `src/research/connectors/web-search.ts`
- Limitation: standalone fallback use requires a separately provisioned provider
  credential and compliance with the account's current usage and storage
  terms. The Codex host web tool is not automatically available inside the
  TRACE CLI process.

### Lewis et al., “Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks”

- Citation: Patrick Lewis et al., *NeurIPS 2020*,
  https://papers.neurips.cc/paper_files/paper/2020/hash/6b493230205f780e1bc26945df7481e5-Abstract.html
- Evidence type: peer-reviewed retrieval-augmented generation study
- Adopted principle: external non-parametric evidence can be updated and cited
  without encoding every current fact in model parameters
- Implementation consequence: TRACE first improves typed retrieval,
  provenance, deterministic calculation, and review. Open datasets are used
  for development/evaluation and calibration; they are not used to fine-tune
  the valuation agent until an adjudicated error taxonomy and company- and
  time-disjoint split exist.
- Implemented locations: research connectors, evidence ledger, and current
  train-versus-retrieval policy
- Limitation: RAG results do not establish that retrieval alone solves
  private-company valuation or entity-resolution errors

## Biotech basis

### ClinicalTrials.gov protocol registration data definitions

- Source: https://clinicaltrials.gov/policy/protocol-definitions
- Authority: U.S. National Library of Medicine registry definitions, adapted
  substantially from 42 CFR Part 11
- Adopted principle: preserve registry-native identifiers and distinguish
  sponsor-submitted study phase, status, enrollment, and outcome fields
- Implementation consequence: classify registry facts as observed registry
  entries, not proof that a program succeeded
- Implemented locations: ClinicalTrials.gov exact-study connector,
  sponsor-wide provider, identity/cutoff controls, and connector tests
- Limitation: completeness and timeliness depend on the responsible party

### Wong, Siah, and Lo, “Estimation of clinical trial success rates and related parameters”

- Citation: *Biostatistics* 20(2), 2019, 273–286,
  https://doi.org/10.1093/biostatistics/kxx069
- Evidence type: peer-reviewed empirical study using 406,038 trial entries and
  more than 21,000 compounds from 2000–2015
- Adopted principle: phase-transition probabilities can be empirical priors,
  not company-specific probabilities; indication and observed program evidence
  must be preserved when adjusting a prior
- Planned locations: biotech rNPV assumptions and prior provenance
- Limitations: historical sample, data linkage choices, selection bias, and
  changing development practice limit external validity

## Initial design decision

The first development case uses a financial-services route rather than a
generic SaaS multiple. Revolut's 2025 audited statement contains customer
deposits, treasury investments, and a bank-like balance sheet. Treating those
liabilities as ordinary operating debt or applying a generic EV/revenue bridge
would create a category error. At the historical 2026-03-24 measurement date,
the 2025-11-24 USD 75 billion secondary transaction remains within 180 days and
can be shown as a transaction calibration. At a current 2026-07-30 measurement
date it is 248 days old, must be excluded from arithmetic, and must not suppress
financial-route input research or a newly constructed digital-banking cohort.

## Provisional TRACE engineering policy

The route sensitivities, maximum accepted multiple, SaaS growth gate, and
marketplace reconciliation tolerance in `references/valuation-policy.md` are
locally chosen fail-closed engineering controls. No cited source above
empirically calibrates those exact numbers. They must not be described as IFRS,
IPEV, or research-paper requirements, and any future calibration must be
recorded here with development-only evidence before code changes.
