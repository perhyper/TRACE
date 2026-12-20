# TRACE release notes

## 0.2.0 · 20 December 2026

TRACE now compares a private company's earlier plans with dated outcomes
and explains which assumptions deserve another look before relying on a
financing price.

### Analyst workflow

- Review financing terms, changes since the last transaction, a competing
  explanation and the next diligence questions in the [skill](SKILL.md).
- Add dated milestone facts to the evidence bundle. The active answer flags
  delays and unconfirmed deadlines while preserving the original calculation.
  See the [worked example](references/example-memo.md).
- Compare peer prices within a single currency and financing basis. Check
  how the base estimate moves when each observation is removed.
- Use the [local document workflow](references/local-rag.md) for sources
  that require browser access.

### Extraction and evaluation

- Fixed cases where the amount raised became the reported company valuation.
  Exact-price extraction now rejects common bounds, ranges and valuation caps.
- Added [FinDVer retrieval and claim review](eval/public-datasets/findver/README.md)
  with separate measures for finding evidence, deciding claims and abstaining.
- Explained the identical frozen claim-precision scores and published
  [before and after screening results](eval/public-datasets/screening/README.md).
  The frozen results remain unchanged.

### Upgrading

Run `npm ci` in the new release directory. Confirm the installed runtime with
`npm run --silent trace -- --version`. Re-extract older financing documents
before reusing saved amounts. Existing bundles can omit milestone annotations.
New active answers use policy v4 with an `analystReview` section. Readers
that strictly validate active answers should use the updated schema.

For research runs, check the [example plan](fixtures/research/revolut-public-research-plan.json).
Explicit cohort sources must identify the declared peer with `cohortPeerName`.
Keep broad market comparisons separate from cohort valuations.
