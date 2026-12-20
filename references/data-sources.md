# Data source catalogue

Last reviewed: 2026-07-30

Raw documents are not redistributed unless their terms clearly permit it.
TRACE stores URLs, retrieval timestamps, hashes, short supporting excerpts,
and normalized facts. Source terms must be reviewed again before a public
release.

## Sources used by the first vertical slice

### Revolut Group Holdings Ltd annual report 2025

- Provider: Revolut Group Holdings Ltd; independent auditor: BDO LLP
- URL: https://assets.revolut.com/pdf/annualreport2025.pdf
- Retrieved: 2026-07-26
- SHA-256:
  `969dd74a7213513ef92c02d64d6427fec03adaec6b1f5470602f9872725e5e24`
- Coverage: year ended 2025-12-31; registered number 12743269; consolidated
  income, financial position, cash flow, KPIs, governance, and audit opinion
- Useful pages: 7, 38, 94–101, 131, 198–200
- Source class: `audited-filing` for audited statements; narrative sections
  remain `company-primary`
- Access/redistribution: publicly downloadable; redistribution permission not
  established, so the PDF stays outside Git
- Risks: company narrative is not independent verification; banking balance
  sheet items are not directly comparable with non-bank fintech peers
- TRACE use: entity resolution, financial facts, transaction description,
  sufficiency, route selection, report evidence ledger

### Revolut 2025 share-sale announcement

- Provider: Revolut
- URL: https://www.revolut.com/news/revolut_completes_fundraising_process_establishing_75_billion_valuation/
- Published: 2025-11-24
- Retrieved: 2026-07-26
- Coverage: disclosed share sale, participating investor names, and a
  company-described implied valuation of USD 75 billion
- Source class: `company-primary`
- Access/redistribution: public web page; store only short excerpts and facts
- Risks: transaction terms, share rights, volume, discounts, and cap table are
  not disclosed; the headline value is not a security-level fair-value label
- TRACE use: historical transaction context and, only for measurement dates
  within 180 calendar days of the sale, recent-transaction calibration; never
  a current anchor after that window

### Federal Reserve H.10 historical GBP rate

- Provider: Board of Governors of the Federal Reserve System
- URL: https://www.federalreserve.gov/releases/h10/hist/dat00_uk.htm
- Retrieved: 2026-07-26
- Coverage: USD per GBP daily observations; 2026-03-24 observation is 1.3383
- Source class: `government`
- Access/redistribution: public government data; verify applicable site terms
  before redistributing a bulk snapshot
- Risks: the publication is a reference observation, not a tradeable quote
- TRACE use: deterministic unit normalization at the measurement date

### SoFi second-quarter 2025 results

- Provider: SoFi Technologies, Inc.
- URL:
  https://investors.sofi.com/news/news-details/2025/SoFi-Reports-Second-Quarter-2025-Accelerates-Net-Revenue-Growth-to-Record-855-Million-Record-Member-and-Product-Growth-and-Net-Income-of-97-Million/default.aspx
- Published: 2025-07-29
- Coverage: quarterly GAAP and adjusted net revenue, year-over-year growth,
  EBITDA, members, products, tangible book value, and operating commentary
- Source class: `company-primary`
- Risks: company-originated disclosure; adjusted measures require their stated
  reconciliations; one listed fintech is not a sufficient comparable set
- TRACE use: explicit `peer-market-position` attempt in the Revolut example
  research plan; it cannot supply Revolut target inputs, headline-cohort
  anchors, or an independent market multiple

## Implemented runtime providers

### SEC EDGAR data APIs

- Provider: U.S. Securities and Exchange Commission
- Documentation:
  https://www.sec.gov/search-filings/edgar-application-programming-interfaces
- Automated-access policy:
  https://www.sec.gov/about/developer-resources
- Access: JSON APIs on `data.sec.gov`; no API key; automated access must follow
  the SEC privacy/security and fair-access policy and identify the client
- Coverage: submissions and standardized XBRL company facts for public peers
- Risks: custom tags and fiscal calendars still require semantic and period
  checks; SEC data is primarily useful for public comparables, not most private
  targets
- Implemented modules: cutoff-aware company-facts provider and research-loop
  connector; annual-form/duration selection for flow facts; compatible
  current/noncurrent debt aggregation; SHA-256 provenance
- Current limit: facts do not produce a peer valuation multiple because market
  prices and comparable-set construction are not yet implemented

### ClinicalTrials.gov API and records

- Provider: U.S. National Library of Medicine
- API landing page: https://clinicaltrials.gov/data-api/about-api
- Data definitions: https://clinicaltrials.gov/policy/protocol-definitions
- Terms and conditions:
  https://clinicaltrials.gov/about-site/terms-conditions
- Access: public HTTP API; confirm current API terms and version before a
  benchmark freeze
- Coverage: sponsor, intervention, phase, recruitment status, dates, outcomes,
  and study identifiers
- Risks: sponsors submit records; a registered status is evidence of the
  record, not independent proof of clinical success
- Implemented modules: exact-NCT API v2 research connector with response-size,
  timeout, identity, date, hash, and subject-role controls; sponsor-wide
  provider module for discovery and normalization
- Current limit: the CLI plan exposes exact-NCT acquisition only. Sponsor-wide
  discovery is not yet wired into `trace research`.

### Codex browser and local document acquisition

- Provider: the Codex Browser, Chrome, web, or Computer Use surface available
  to the agent; no separate search API is required
- Access: the agent performs discovery outside the TRACE Node process. A
  public, statically reacquirable URL should become `document-url`. A
  JavaScript-rendered, session-bound, or browser-managed document may instead
  enter the `local-rag` handoff described in `references/local-rag.md`.
- Coverage: every current analyzer gap; when the corresponding lineages remain
  insufficient, one work item per declared cohort member and three separate
  peer-market stages covering public operating/trading evidence, M&A or private
  financings, and industry aggregates
- Evidence rule: save the original full HTML, XHTML, JSON, or PDF.
  Preserve the canonical HTTPS origin, script-generated capture time/method,
  byte length, and
  SHA-256. Screenshots, OCR, search snippets, copied accessibility text, and
  agent summaries are never admitted. Post-cutoff captures require embedded
  publication metadata matching the declared date.
- Integrity: `local-document` requires a real plan-relative regular file,
  rejects symlinks and path escapes, checks size/hash/content type/date pins,
  derives role and research intent from the immutable work item, and then
  reuses the deterministic generic document extractor.
- Risk: the hash proves the exact local bytes analyzed but not that the origin
  URL served them or that declared URL/date/class metadata is truthful.
  Hand-authored source artifacts are prohibited but cannot be detected
  perfectly. Use only unmodified content the user may access and store; prefer
  direct acquisition or a dedicated authoritative connector when possible.
- Fallback: the local workflow never silently invokes Brave.

### Brave Search discovery fallback

- Provider: Brave Search API
- Documentation:
  https://api-dashboard.search.brave.com/api-reference/web/search/get
  and
  https://api-dashboard.search.brave.com/documentation/guides/authentication;
  current product and result-storage terms must be checked at
  https://brave.com/search/api/
- Access: opt-in fallback through an `autonomousWeb` plan block and a
  credential resolved from the environment variable named by `apiKeyEnv`;
  prefer the Codex browser/direct/local paths above when they are available
- Coverage: discovery of public HTTPS pages for a concrete
  missing-information gap. Peer market-position discovery omits the target
  name and changes evidence class across public comparables, M&A/private
  transactions, and industry aggregates. Cohort discovery uses the inferred
  route plus the plan's agent-selected business-model, geography, scale,
  maturity, and named-peer criteria; its three stages target distinct peers.
  Cohort construction waits until an operating route can be classified.
- Evidence rule: titles and snippets are never ledger evidence. A selected URL
  must be reacquired, hashed, cutoff-checked, identity-scoped, and
  clause-attributed by the generic document connector.
- Risks: provider availability, quota, ranking bias, account-specific storage
  terms, and current-page contamination of historical analysis. Credential,
  HTTP, network, timeout, and quota failures stop the provider rather than
  producing cosmetically different repeats.
- Implemented modules: bounded provider, three-stage planner, recovery lineage,
  public-HTTPS/domain filters, logging every URL actually submitted to document
  acquisition, using those URLs to populate bounded recovery exclusion lists,
  and pinned document reacquisition. Reacquired cohort pages are marked
  `subjectRole=market`.

### Generic HTTPS document acquisition

- Provider: source-specific; URLs explicitly selected by a research plan or
  selected by the bounded discovery connector are eligible
- Access: HTTPS HTML, JSON, plain text, and PDF; each source keeps its own
  terms, redistribution status, and automated-access requirements
- Coverage: official filings, company pages, government records, product and
  pricing pages, and public reports that are not exposed through a structured
  API
- Risks: HTML metadata can be incomplete, PDFs can be scanned or malformed,
  and a retrieved document is not automatically evidence for every statement
  it contains; search snippets remain discovery-only
- Implemented modules: public-IP validation with the validated DNS address
  pinned through connection, manual redirect validation, size/time limits,
  document hashing, text/table chunks, metric-bound quantitative facts, target
  identity checks, clause-local target/market attribution, historical-cutoff
  rejection when an exact publication date is unavailable, and
  failed-access/extraction records. The extractor recognizes explicit
  company-valuation, M&A transaction-value, and employee-count constructions;
  amount raised is neither a valuation nor a transaction value, ambiguous
  multi-money clauses are skipped, and explicit typed currency/scale units take
  precedence over unrelated words in a sentence.
- Authority rule: this generic connector cannot label a source as
  `audited-filing`, `regulatory-filing`, `government`, `legal-record`, or
  `market-data`.
  Dedicated providers or separately validated ingestion paths must establish
  those classes.

## Historical cohort research references (not runtime anchors)

Earlier TRACE prototypes embedded minimal Carta statistics as fallback
constants. The active runtime no longer contains those values or automatically
mixes them into a target range. They remain listed here only as historical
method research and may be reacquired as dated source evidence when an
agent-built cohort plan independently justifies them.

| Source | Published | Stored use |
| --- | --- | --- |
| [2026 software benchmarks](https://carta.com/data/linkedin-vc-fundraising-benchmarks-2026/) | 2026-07-10 | Software seed through Series D headline medians from 1,000+ recent U.S. primary rounds |
| [2025 software benchmarks](https://carta.com/data/linkedin-startup-valuations-seed-to-series-d-2025/) | 2025-04-28 | Pre-money software seed through Series D medians from 1,084 U.S. primary rounds |
| [Q4 2025 early-stage benchmarks](https://carta.com/data/record-setting-valuations/) | 2026-03-05 | All-sector post-money seed and Series A medians |
| [Q3 2024 fintech spotlight](https://carta.com/data/industry-spotlight-fintech-2024/) | 2024-12-19 | Fintech seed median and Series A band midpoint |
| [Q3 2023 sector shifts](https://carta.com/data/vc-shifts-2023/) | 2023-12-19 | Exact biotech seed and Series B medians |
| [2022 seed valuations](https://carta.com/data/seed-valuations-2022/) | 2023-03-07 | All-sector Q4 2022 seed median |

The [Carta round-benchmarking methodology](https://carta.com/data/explore/round-benchmarking/series-b/)
describes approximately 20,000 U.S. primary equity rounds since January 2021,
with stage, sector, region, and time filters. The catalog is not a complete
historical time series and is not a default target-specific cohort.

Risks include Carta-customer selection, completed-financing survivorship,
administrative lag, U.S. geography, market-cycle and AI concentration, and
mixed pre-money/post-money/unspecified headline bases. A current run must
retrieve the underlying page, satisfy the 366-day window, and explain why the
aggregate belongs in the target-specific cohort before it can become one
ledger-backed observation. It never supplies enterprise value, total equity
value, or security-level fair value.

## Planned provider candidates

### Companies House Public Data API

- Provider: UK Companies House
- Documentation:
  https://developer.company-information.service.gov.uk/get-started
- Access: API authentication required; default rate limit is 600 requests per
  five minutes
- Coverage: company identity, filings, officers, and people with significant
  control
- Risks: filed facts are supplied by companies; PDF/account extraction and
  filing-period alignment remain necessary
- Planned modules: UK entity resolution and filing discovery

### FDA openFDA drug APIs

- Provider: U.S. Food and Drug Administration
- Documentation:
  https://open.fda.gov/apis/drug/drugsfda/how-to-use-the-endpoint/
- Access: public JSON API; an API key is optional for light use and recommended
  for regular use
- Coverage: Drugs@FDA application records and related drug endpoints including
  labels, approvals, recalls, shortages, and adverse events
- Risks: an application record or label does not establish commercial success,
  company ownership of an asset at the measurement date, or a causal safety
  conclusion; application, sponsor, product, and target-company identities
  require explicit reconciliation
- Planned modules: biotech regulatory milestones and cross-checks against
  sponsor-submitted trial records

### USPTO PatentsView

- Provider: U.S. Patent and Trademark Office
- Documentation and downloads: https://patentsview.org/download/data-download-tables
- Access: public bulk tables; the documented PatentsView data release is
  licensed under CC BY 4.0
- Coverage: U.S. patent grants and applications, assignees, inventors,
  classifications, citations, and text fields
- Risks: assignee-name normalization is required; a patent record does not
  establish freedom to operate, enforceability, remaining exclusivity, or
  ownership by the target company at the measurement date
- Planned modules: technology and biotech asset evidence, assignee resolution,
  and patent-expiry diligence

## Candidate sources not yet adopted

- DART, KRX, KOSIS, KIPRIS, NTIS, and CRIS: relevant to Korean targets, but
  authentication, redistribution, and stable snapshot procedures must be
  checked before implementation.
- Commercial market and deal databases: excluded from the first slice because
  no license has been supplied.
- Search-result snippets: discovery only; never evidence.
