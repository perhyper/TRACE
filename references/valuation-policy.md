# Valuation policy

Last reviewed: 2026-07-28

Use this policy before calculating or reviewing a TRACE value range. It draws
on the high-level principles recorded in `references/research-basis.md` without
reproducing IFRS or IPEV text. TRACE is decision support, not an appraisal,
investment recommendation, or compliance opinion.

## Guardrails

Use a fixed measurement date and document the market-participant, transaction,
unit, currency, and scale assumptions behind each conclusion. Never invent a
target-specific input. Preserve strict abstentions as diagnostics, but do not
turn them into a user-facing refusal: the active answer must continue with a
validated provisional range, a source-backed cohort range, or a conditional
qualitative answer. Keep professional review responsibility visible.

Recent transactions may calibrate a method only after checking:

- transaction date and proximity to the measurement date;
- transaction type, including primary/secondary and ordinary/orderly context;
- source class and independence;
- disclosed rights, preferences, discounts, dilution, and cap-table visibility;
- whether later evidence breaches the measurement-date cutoff.

A company-reported transaction headline is an observed reference point, not an
automatic enterprise value, total equity value, or security-level fair value.

## Uncertainty widening

Widen ranges when evidence quality is weaker, the transaction is secondary,
terms are opaque, rights differ across share classes, financial statements are
stale, or the route depends on qualitative inference. Record the reason for
each widening factor in assumptions or limitations, and keep deterministic
arithmetic in code.

## Active-answer escalation and cohort prior

`trace.report.v1` remains the strict regression oracle. `trace.answer.v1`
projects the same run into an always-answered surface in this order:

1. verified route-plugin range;
2. structurally valid provisional route-plugin range;
3. cohort-prior headline range;
4. conditional qualitative conclusion when no cutoff-safe numeric anchor
   exists.

When strict sufficiency is insufficient, an available cohort prior takes
precedence over a provisional target-route number. The strict result is never
overwritten.

The cohort engine may use only:

- typed `company-valuation` facts with `peer` or `market` subject role and
  observed, extracted, or calculated epistemic class;
- records, fact periods, and external references dated on or before the
  measurement date;
- statements that do not name the target legal entity or an alias;
- route- and funding-stage-relevant observations, with the closest available
  stage selected when an exact stage is absent; and
- versioned public aggregate anchors recorded in
  `references/data-sources.md`.

Facts from low-authority source classes receive less similarity weight.
Target metrics, amount raised, search snippets, future information, unsupported
currencies, and route-mismatched peer facts are not cohort valuation anchors.
Only the dominant single currency is retained; TRACE does not silently convert
currencies.

The deterministic range policy uses at most seven selected anchors:

- five or more known-stage anchors: similarity-weighted P25/P50/P75;
- three or four: minimum/median/maximum;
- two: half the lower through twice the upper, centered on their median;
- one: one-quarter through four times the anchor;
- unknown stage: stage-scenario minimum/median/maximum, followed by an
  additional 0.5x/2x outer widening, with no percentile claim;
- nearest but non-exact stage: an additional 0.75x/1.5x outer widening.

`anchorCount` means selected valuation observations or aggregate statistics,
not distinct underlying companies. Mixing an aggregate stage median with
individual peer observations is a transparent engineering heuristic, not a
statistically calibrated confidence interval. The source, anchor list,
selection dimensions, range policy, assumptions, and limitations must remain
visible.

## Executable route methods

The current plug-ins support these deterministic bases:

- financial services: target tangible/book equity times P/TBV or P/B, or
  attributable net income times P/E;
- SaaS: target ARR or revenue times EV/ARR or EV/revenue after a growth-input
  eligibility check;
- marketplace: reconciled target net revenue times EV/net-revenue;
- biotech: program unrisked NPV times cited PTRS;
- asset-based: target NAV, or gross asset value less associated liabilities;
- general private company: positive target EBITDA times EV/EBITDA, otherwise
  target revenue times EV/revenue.

For enterprise-value methods, total equity value is concluded only when
compatible target cash and debt are present. No plug-in allocates value to a
specific security class without instrument rights and cap-table evidence.

Facts now carry typed metrics and optional `target`, `peer`, or `market`
subject roles. A peer's revenue, cash, debt, or clinical program cannot be
used as the target's operating input. Comparison multiples may be peer or
market facts.

Within a metric, the executable plug-ins choose the latest cutoff-eligible
fact-level period rather than the first record or fact identifier. Equally
preferred conflicting facts for that latest period leave the metric
unresolved. When calculation inputs carry explicit periods, their period ends
or instant dates must be compatible; an explicit mismatch blocks the affected
valuation or equity bridge. A dated comparison multiple may be observed after
the accounting period through the measurement date, but not before the
selected operating metric. Undated inputs are not described as period-verified
and add a report limitation.

## Provisional engineering sensitivities

The current scenario bands are TRACE engineering policies for transparent
stress testing, not estimates derived from an empirical calibration study and
not confidence intervals:

- financial P/B: ±15%; financial P/E: ±20%;
- SaaS: ±20%;
- marketplace and general-company methods: ±25%;
- biotech rNPV: ±30%;
- direct NAV: ±10%; gross-assets-less-liabilities bridge: ±15%.

The 100x maximum accepted comparison multiple, the SaaS growth validity gate,
and the marketplace reconciliation tolerance (the greater of 2 percentage
points or 25% of stated take rate) are also provisional fail-closed
engineering controls. They must be revisited only with separately recorded
development evidence; they are not implied by IFRS 13 or IPEV.

DCF, phase-only biotech PTRS, and asset-income capitalization are not
implemented. A strict route report may use such an input only when it is
explicitly supplied and supported as an observed, extracted, calculated, or
clearly disclosed assumed fact under a future reviewed method. The cohort
prior is a separate headline-only active-answer fallback, not a substitute for
these operating valuation methods.

## Required value separation

TRACE reports four valuation fields separately:

- `headline-valuation`: a disclosed or calibrated company-level headline
  reference.
- `enterprise-value`: operating business value before equity bridge items,
  concluded only when the route and inputs support it.
- `total-equity-value`: aggregate equity value after relevant bridges,
  concluded only when bridge evidence is available.
- `security-level-fair-value`: value of a specific instrument or share class,
  concluded only when rights, preferences, dilution, and cap-table evidence are
  sufficient.

Do not copy one field into another to fill gaps. The strict report abstains for
unsupported fields with missing-information records. The active answer maps
those fields to explicit conditional qualitative conclusions while preserving
the same gaps and warnings. A cohort prior is schema-restricted to
`headline-valuation`.

## First-slice application

For the Revolut first slice described in `references/data-sources.md`, the USD
75 billion company-reported secondary transaction is treated as a recent
headline calibration input. It does not establish enterprise value, total
equity value, or security-level fair value without additional evidence about
share rights, preferences, dilution, and the cap table.
