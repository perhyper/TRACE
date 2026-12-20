# Sector routing policy

Last reviewed: 2026-07-30

Use this policy when selecting an analysis route. It complements
`references/evidence-policy.md`, `references/research-basis.md`, and
`eval/evaluation-protocol.md`.

## Sufficiency first in the strict diagnostic

Score sufficiency before valuation. The router must decide whether the evidence
can support entity resolution, route selection, and the requested decision mode
without using a desired valuation conclusion as an input. Sparse or conflicting
evidence should select `insufficient-evidence` or abstain rather than force a
route in `trace.report.v2`. That strict result remains the regression oracle.
The active-answer layer may derive a provisional working route for research
and cohort selection, but it must label the basis and may not overwrite the
strict route decision.

A route decision must record:

- selected, considered, and rejected routes;
- evidence IDs supporting each route reason;
- missing information and consequences for partial or missing criteria;
- conflicts that could change the selected route.

## Precedence and transaction overlay

`financial-services` has priority when bank-like balance-sheet and regulated
activity evidence make generic enterprise-value treatment unsafe. Otherwise a
supported operating-sector route (`software-saas`, `marketplace`,
`biotech-rnpv`, or `asset-based`) outranks `recent-transaction`. A recent
transaction remains a calibration overlay. It becomes the primary route only
when transaction evidence is sufficient, no more than 180 calendar days old,
and no operating-sector route is supported. Older transaction evidence remains
historical context and cannot create a `recent-transaction` route signal.
`general-private-company` is the operating fallback.

Typed facts carry a `subjectRole` and optional `researchIntent`. Only unscoped
legacy facts or `target-gap` facts scoped to the target may establish its
business model or operating metrics. `peer` and `market` facts may supply
compatible comparison context but must not be substituted for target facts.
Only recent, explicit `peer-cohort` company valuations from a target-specific
agent-built cohort may supply the active headline cohort prior;
`peer-market-position` facts remain diagnostic.

Every working route also receives a peer market-position diagnostic. It may use
public-company growth or scale, M&A transaction values, private financing
valuations, route-compatible trading multiples, and industry aggregates. A
recent-transaction route inherits the supported underlying operating route for
this purpose, or the general-private-company route when none is supportable.
This broad evidence is grouped by comparison basis and typed metric; it does
not become a target operating input or a pooled valuation method. Specialized
routes admit only evidence with a positive text- or metric-implied sector
match; sector-unknown evidence is allowed only for the general route.

## Period selection and alignment

For a typed metric, TRACE selects the latest fact-level period that is on or
before the measurement date. A fact with an explicit post-cutoff period is
ineligible. When equally preferred facts for the same latest period conflict,
TRACE treats the metric as unresolved instead of choosing by record or fact
identifier.

Explicitly dated inputs that participate in the same calculation must share a
compatible period end or instant date. This applies to SaaS metric/growth,
marketplace revenue/GMV/take rate, biotech NPV/PTRS, asset/liability bridges,
and operating-metric/cash/debt equity bridges. An explicit mismatch causes
abstention for the affected value field. A dated market comparison multiple
may be later than its accounting metric through the measurement date, but it
may not predate that metric. An otherwise usable undated input is not
represented as period-verified: the report retains a limitation that alignment
could only be enforced among dated inputs.

## Financial-services route

Select `financial-services` when the evidence shows bank-like or deposit-led
fintech characteristics that make a generic enterprise-value multiple route
unsafe. The first vertical slice uses this route when evidence supports several
of the following:

- customer deposits, safeguarded balances, treasury assets, or similar
  balance-sheet items that are central to the business model;
- lending, payments, electronic-money, banking, or regulated financial
  services activity;
- audited or regulator-linked financial statements with material financial
  assets or liabilities;
- revenue, income, customer, deposit, or asset facts that need
  financial-services interpretation;
- disclosed transaction evidence that is better treated as a calibration
  reference than as a direct EV or security-level fair value.

Do not select this route merely because a company calls itself fintech. Cite
entity, business-model, and balance-sheet evidence. If share rights, regulatory
permissions, or balance-sheet detail are unavailable, record the gap and limit
valuation conclusions accordingly.

The executable equity methods are:

- tangible book value or total book equity times a compatible P/TBV or P/B
  multiple; or
- attributable net income times a compatible P/E multiple.

Generic enterprise value remains abstained for a deposit-led institution.

## Software/SaaS route

Select `software-saas` when target evidence supports subscription software,
SaaS, ARR, cloud, developer-tool, per-seat, or similar recurring-revenue
economics. Its executable path requires:

- period-aligned target ARR or revenue with currency and scale;
- a target ARR/revenue growth rate used as an eligibility check; and
- an evidence-backed EV/ARR or EV/revenue comparison multiple.

The current plug-in is a market-multiple path. It does not yet forecast cash
flows or execute DCF.

## Marketplace route

Select `marketplace` when target evidence supports a marketplace or platform
with buyer/seller, GMV/GTV, and take-rate economics. Its executable path
requires net marketplace revenue, GMV/GTV, take rate, and an EV/net-revenue
multiple. Revenue divided by GMV must reconcile with the stated take rate
within the provisional TRACE tolerance before valuation. GMV is never
relabeled as accounting revenue.

## Biotech rNPV route

Select `biotech-rnpv` when target evidence supports therapeutics,
diagnostics, a clinical pipeline, registered trials, or program-level
development assets. Trial phase/status evidence helps define the route but is
not itself proof of success. The current executable method requires an
indication- and rights-specific unrisked program NPV plus a cited probability
of technical and regulatory success. TRACE multiplies those two inputs; it
does not infer PTRS from phase alone.

## Asset-based route

Select `asset-based` for real estate, mineral, portfolio-asset, or other
asset-heavy companies when asset ownership drives value. The current methods
are a dated attributable NAV, or compatible gross asset value less associated
liabilities. Ownership, appraisal date, and encumbrance coverage remain
required review items. Income capitalization and asset DCF are future paths.

## General private-company route

Select `general-private-company` only when eligible target evidence exists but
no stronger specialized route is supported. The executable method prefers
positive EBITDA with EV/EBITDA and falls back to revenue with EV/revenue.
Compatible cash and debt facts are required to bridge enterprise value to
total equity value.

## Insufficient evidence

When identity, eligible evidence, route-defining facts, or operating coverage
fails the sufficiency gate, return an abstained route with explicit gaps.
`trace research` may then try distinct configured sources within its round,
task, cost, document, record, and time limits. It first establishes a route,
then reserves bounded attempts for both the custom cohort and target-free
market-position lineages alongside valuation-input gaps. Market-position
recovery changes evidence class from public
comparables, to M&A/private transactions, to industry aggregates instead of
repeating the same search.

After research stops, the strict route remains abstained. The active-answer
layer hands off to a provisional route plug-in and then to the cohort-prior
engine. If a cutoff-safe anchor exists, it returns a wide, low-confidence
headline range; otherwise it returns a conditional qualitative answer. It
never fabricates a target operating input, and it never copies a cohort
headline into enterprise value, total equity value, or security-level fair
value.

## Rejected-route hygiene

For rejected routes, state the reason in terms of evidence fit. For example, a
software route may be rejected when deposits or financial liabilities make
standard ARR/EV treatment misleading. Avoid route explanations that depend on
the output value range.
