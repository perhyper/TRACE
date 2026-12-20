# Evidence policy

Last reviewed: 2026-07-30

Use this policy before accepting, normalizing, or reviewing TRACE evidence.
It operationalizes the evidence requirements in `SKILL.md`,
`references/data-sources.md`, and `eval/evaluation-protocol.md`.

## Source classes

Use the schema source classes exactly as written:

- `audited-filing`: audited financial statements or audit-backed filing
  sections.
- `regulatory-filing`: regulator-filed company disclosures not separately
  treated as audited.
- `government`: government or central-bank records and datasets.
- `legal-record`: court, registry, contract, or other legal records.
- `company-primary`: direct company releases, websites, reports, and investor
  communications.
- `company-secondary`: company-supplied facts repeated by a host platform or
  intermediary.
- `market-data`: exchange, rate, index, or other market observation data.
- `news`: editorial reporting.
- `expert-analysis`: analyst, industry, or professional commentary.
- `peer-reviewed`: peer-reviewed literature.
- `commercial-data`: licensed or vendor data.
- `other`: only when no listed class fits; explain why.

Prefer regulator, audited, legal, and government evidence for material claims.
Company-originated assertions remain usable, but the report must label them as
company-originated and avoid treating them as independent confirmation.

## Epistemic labels

Use the schema epistemic classes exactly as written:

- `observed`: the source directly states the fact.
- `extracted`: TRACE extracted the fact from a table, filing, or document.
- `calculated`: TRACE calculated the fact from cited inputs.
- `assumed`: TRACE introduced an explicit scenario or modelling assumption.
- `inferred`: TRACE derived a qualitative conclusion from cited evidence.
- `unknown`: the evidence does not establish the fact.

Every quantitative input must carry one of these labels. Unknown or unavailable
inputs should create missing-information records, not silent defaults.

For active cohort anchors, accept only `observed`, `extracted`, or
`calculated` peer/market `company-valuation` facts. Do not admit `assumed`,
`inferred`, or `unknown` values into cohort arithmetic. Dynamic anchors must be
explicitly tagged with `peer-cohort` research intent; unscoped legacy facts and
broad `peer-market-position` facts cannot alter the headline prior.
For research runs, the enriched evidence bundle also carries the agent-declared
cohort scope. Each eligible cohort valuation fact must preserve a
`cohortPeerName` that matches that scope, and the fact clause must identify
exactly one declared peer without naming an explicitly excluded peer. Off-plan,
unattributed, excluded-peer-contaminated, and multi-peer clauses remain in the
audit ledger but do not enter cohort arithmetic.

The peer market-position diagnostic applies the same epistemic restriction to
typed numeric peer/market facts. It treats `company-valuation` and
`transaction-value` as transaction evidence, operating metrics as operating
evidence, and each multiple type as a separate market-multiple series. These
bases provide context and are never arithmetically pooled. Unitless,
metric-invalid, stale, route-unknown, or target-contaminated values do not
satisfy peer coverage. Only legacy facts or facts explicitly tagged
`peer-market-position` may satisfy this diagnostic; `target-gap` and
`peer-cohort` facts remain isolated to their respective engines.

## Required evidence fields

Every evidence record must include a source URL, source title, retrieval date,
source class, epistemic class, short excerpt, and at least one observed fact.
Add publication and effective dates when available. For audited PDFs or other
cached documents, store hash metadata when available and keep raw documents out
of Git unless redistribution rights are established.

A browser-local capture additionally requires its canonical original HTTPS
URL, exact `capturedAt`, declared capture method and content type, byte length,
and SHA-256. It must be an original saved HTML, XHTML, JSON, or PDF document;
plain-text transcriptions are not admissible. `capturedAt` comes from the local
workflow clock rather than caller input. A post-cutoff capture also needs an
embedded publication date matching the declared date. The hash establishes
the exact bytes analyzed, not independent proof that the stated origin served
them or that URL/date/source-class assertions are true. Keep browser captures
under a local Git-ignored session and respect access, storage, and
redistribution rights.
Preserve `capturedAt` and `captureMethod` in the enriched evidence record, not
only in a temporary manifest.

Short excerpts should be enough to audit the linked fact without copying large
third-party text. Use page, section, table, or row locators when they materially
improve retrievability.

## Deduplication

Do not count syndicated copies, reposts, or repeated citations of one
originating source as independent evidence. When multiple non-local records
point to the same originating source, merge them deterministically, preserve
the best locator/hash metadata, and emit an auditable duplicate warning. Local
records are bound to canonical origin URL plus document hash; different byte
versions never share one evidence record, and conflicting provenance within
one hash group is rejected.
For peer coverage, page URLs on one registrable publisher domain count once.
SEC filings use issuer CIK rather than `sec.gov` as the source identity; exact
URL and document-hash matches still deduplicate. This is a conservative local
publisher/issuer heuristic, not proof that differently hosted reporting is
independent. A scoped cohort also retains at most one arithmetic member per
named peer and per publisher/issuer source key.

## Measurement-date cutoff

Evidence with a publication date after the measurement date is excluded from
analysis and recorded as a cutoff warning. If the only available date is an
effective date, use it for fact period alignment, not as proof that the source
was available before the cutoff. Failed access and extraction attempts should
remain in the ledger when supplied.

The cohort and peer-position engines recheck record publication and fact
periods because an evidence ledger may also be constructed programmatically.
Peer-position evidence requires an explicit publication date at or before the
measurement date; an effective date alone is not proof of cutoff availability.
Both engines reject a market/peer record whose URL, title, locator, excerpt, or
facts identify the target legal entity, alias, identifier, or legal-name base.
Token boundaries prevent short names such as Box or Ramp from matching inside
unrelated words. Peer facts use fact period, then effective date, before
publication date as their reference date and must satisfy the configured
vintage window. Target transaction arithmetic uses a 180-day inclusive window;
peer and cohort arithmetic uses a 366-day inclusive window. Older evidence is
historical context only. For definition-sensitive metrics, publication date
alone may support coverage discovery but cannot resolve a target-versus-peer
position; an explicit fact period or effective date is required.

## Search snippets

Search-result snippets, screenshots, OCR output, copied accessibility text,
and agent-authored summaries are discovery aids only. They are never evidence,
never source excerpts, and never support material claims in Markdown or JSON
reports.
