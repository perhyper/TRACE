# TRACE Active Answer

- Status: answered
- Company: Revolut Group Holdings Ltd
- Measurement date: 2026-03-24
- Policy version: trace-active-answer-policy-2026-07-29-v2
- Mode: supported
- Working route: financial-services (verified)
- Confidence: medium
- Evidence coverage score: 1

## Working Conclusions

### Headline Valuation
- Support: verified-range
- Answer: Headline Valuation working range: low USD 60 billions; base USD 75 billions; high USD 90 billions using recent-secondary-calibration.
- Range: low USD 60 billions; base USD 75 billions; high USD 90 billions
- Method: recent-secondary-calibration
- Ledger evidence: ev-6b6628513a49
- External source references:
  - None
- Assumptions:
  - Source class company-primary is treated as an observed transaction reference, not independent fair-value proof.
  - The base case equals the observed headline transaction value after deterministic currency normalization.
  - The disclosed USD headline valuation is retained in USD with no currency conversion.
  - The headline transaction reference is not copied into enterprise value, total equity value, or security-level fair value.
  - The selected transaction date is 2025-11-24.
  - Uncertainty is widened because share rights, preferences, dilution, or cap-table data are unavailable.
  - Uncertainty is widened because the transaction is secondary.
- Limitations:
  - Cap-table data is not disclosed.
  - Cap-table evidence is unavailable in the evidence ledger.
  - Dilution evidence is unavailable in the evidence ledger.
  - Dilution is not disclosed.
  - Share preferences are not disclosed.
  - Share preferences are unavailable in the evidence ledger.
  - Share rights are not disclosed.
  - Share rights are unavailable in the evidence ledger.
  - Transaction discounts are not disclosed.
  - Transaction terms are not disclosed.
  - Transaction volume is not disclosed.

### Enterprise Value
- Support: qualitative
- Answer: Working answer: apply book equity × P/B or attributable income × P/E (an enterprise-value multiple is not the primary method) only after the named target metric and a compatible market input are available. The unresolved inputs are: Financial-services enterprise-value method.
- Ledger evidence: None
- External source references:
  - None
- Assumptions:
  - The working method is stated without inserting an unsupported numeric input.
- Limitations:
  - TRACE does not use a generic enterprise-value multiple for a deposit-led financial-services route.
  - TRACE keeps enterprise value abstained.

### Total Equity Value
- Support: qualitative
- Answer: Working answer: bridge a route-appropriate enterprise or equity-method value with compatible target cash and debt; do not copy the headline financing value. The unresolved inputs are: Financial-services equity-multiple inputs.
- Ledger evidence: None
- External source references:
  - None
- Assumptions:
  - The working method is stated without inserting an unsupported numeric input.
- Limitations:
  - TRACE abstains from total equity value.
  - TRACE cannot apply a financial-services equity method without compatible book-value or earnings inputs and a cited peer multiple.

### Security-Level Fair Value
- Support: qualitative
- Answer: Working answer: allocate total equity value only after share rights, preferences, dilution, and the fully diluted cap table are represented; until then the directional conclusion is that security-level value may differ materially from the company headline. The unresolved inputs are: Cap table, Dilution, Share preferences, Share rights.
- Ledger evidence: ev-0f93378b5977, ev-6b6628513a49, ev-86e40ac15712
- External source references:
  - None
- Assumptions:
  - The working method is stated without inserting an unsupported numeric input.
- Limitations:
  - TRACE abstains from security-level fair value because share rights, preferences, dilution, and cap-table data are not sufficiently available.
  - TRACE cannot allocate value across securities or holders.
  - TRACE cannot assign the headline reference to a specific share class.
  - TRACE cannot convert company-level headline value into per-security fair value.
  - TRACE cannot determine whether the security participates equally in the headline value.


## Route Rationale

Evidence shows bank-like or deposit-led balance-sheet items. Evidence describes banking or financial-technology products such as partner-bank services, payments, lending, or electronic money. Audited or regulator-linked statements provide financial-asset, liability, or balance-sheet facts. Operating facts such as revenue, profit or loss, customers or active members, deposits, assets, and purchase or payment volume require financial-services interpretation. Transaction evidence is treated as a route context and not as an enterprise-value or security-level conclusion.
Evidence: ev-6b6628513a49, ev-86e40ac15712

## Peer Market Position

- Status: insufficient
- Working route: financial-services
- Independent sources: 0 / 3
- Comparison bases: 0 / 2 required
- Covered bases: None
- Rationale: Peer market-position evidence spans 0 basis(es) across 0 independent cutoff-eligible source(s); TRACE requires at least 2 bases and 3 sources.
- Compatible metric ranges: None.

## Confidence Rationale

- At least one numeric range passed the applicable structural checks.
- No cohort-prior penalty is applied.
- Strict evidence sufficiency score is 1; it is coverage, not a probability that the answer is correct.
- The active projection retains deterministic review warnings.

## Assumptions

- Source class company-primary is treated as an observed transaction reference, not independent fair-value proof.
- The base case equals the observed headline transaction value after deterministic currency normalization.
- The disclosed USD headline valuation is retained in USD with no currency conversion.
- The headline transaction reference is not copied into enterprise value, total equity value, or security-level fair value.
- The selected transaction date is 2025-11-24.
- The strict sufficiency gate selected the working route.
- The working method is stated without inserting an unsupported numeric input.
- Uncertainty is widened because share rights, preferences, dilution, or cap-table data are unavailable.
- Uncertainty is widened because the transaction is secondary.
- Validation failures are disclosed as confidence and usability limits rather than converted into a refusal.

## Unresolved Validation Warnings

| Stage | Finding | Severity | Category | Message |
| --- | --- | --- | --- | --- |
| strict-runtime | review-peer-market-position | warning | evidence | Peer market-position evidence spans 0 basis(es) across 0 independent cutoff-eligible source(s); TRACE requires at least 2 bases and 3 sources. The target answer remains available, but its market position is not independently triangulated. |

## Remaining Missing Information

| ID | Topic | Consequence |
| --- | --- | --- |
| missing-cap-table | Cap table | TRACE cannot allocate value across securities or holders. |
| missing-dilution | Dilution | TRACE cannot convert company-level headline value into per-security fair value. |
| missing-financial-services-enterprise-value-method | Financial-services enterprise-value method | TRACE keeps enterprise value abstained. |
| missing-financial-services-equity-multiple-inputs | Financial-services equity-multiple inputs | TRACE abstains from total equity value. |
| missing-peer-market-position | Peer and market-position context | TRACE can still issue the target valuation, but it cannot independently place compatible target metrics below, within, or above an adequately triangulated peer range. |
| missing-share-preferences | Share preferences | TRACE cannot determine whether the security participates equally in the headline value. |
| missing-share-rights | Share rights | TRACE cannot assign the headline reference to a specific share class. |

This answer is decision support, not an appraisal or investment recommendation. Validation failures lower confidence and remain visible; they do not suppress the answer.
