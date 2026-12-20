# Investigating a private company with thin evidence

Use this workflow when a company has little public reporting, an inactive
secondary market or a complex capital structure. The agent owns the investment
question, source interpretation and judgment. TRACE records observations, tests
eligibility and calculates the methods listed in [valuation policy](valuation-policy.md).
Its active answer is a starting point for the memo.

## 1. Set the question before looking for a price

Record the legal entity and consolidation perimeter, measurement date, purpose,
currency and object being priced. A financing headline, the business, all
equity and a particular instrument are four different questions. Identify the
share class, transfer restrictions and transaction setting if known. If the
mandate is unclear, state the narrowest supported scope.

Write a working explanation for how the business makes money and one credible
alternative. For each, name an observation that would change the method or
decision. For example, a lender and a fee-only software provider may market the
same product. Locate the lender of record, credit losses and funding arrangements
before applying a bank multiple. Look for evidence against the favored explanation
as deliberately as for evidence supporting it.

## 2. Reconstruct what was known, then what changed

Build a dated sequence from filings, notes, contracts, registries, customer
disclosures, trial records and issuer statements. Attribute each observation to
its issuer, subject, period and source location. Reconcile amendments and
syndication. Preserve the earlier claim when a subsequent source supersedes it.
Keep post-cutoff outcomes outside the case for later backtesting.

At the most recent credible transaction, reconstruct the conditions of the sale.
Check closing versus announcement date, independence, distress, primary cash,
secondary transfers, fully diluted shares, conversion terms, preference stack,
participation, restrictions and any strategic side agreement. Do not add the
whole round to a pre-money price unless the entire increment is verified new
equity cash on the same basis. A SAFE cap or fundraising target cannot establish
a closed transaction price.

Ask which assumptions made that price plausible then. Where contemporaneous
inputs permit, reconstruct the implied multiple or operating requirement. Bring
the inputs forward to the measurement date. Test changes in the business,
financing needs and comparable market prices separately. Explain why a price
still deserves weight or why it has lost relevance. A date passing the runtime
freshness test alone cannot settle that judgment.

### Record material milestones

Compare the plan disclosed at the time with later evidence of actual progress.
Use the same `key` and original `dueDate` for plan and outcome. For a revised
deadline, keep the delay on the old plan and open a new baseline. Tag only
events material to the decision. Use an observed or extracted target fact
with a source publication date and the known event date in `period.instantDate`.
Omit numeric metrics, value and unit on that fact. Store financial observations
as separate facts. The date of a plan is when it was made, even when the
deadline lies in the future. Never infer an exact date from an ambiguous window.

```json
{
  "id": "launch-plan",
  "statement": "Management expected the first paid deployment by August.",
  "subjectRole": "target",
  "epistemicClass": "extracted",
  "period": { "instantDate": "2026-06-01" },
  "milestone": {
    "key": "First paid deployment",
    "dueDate": "2026-08-31",
    "event": "planned"
  }
}
```

The agent annotates these facts in the evidence bundle. The connectors do not
infer them. Use `achieved`, `delayed` or `missed` only with explicit evidence.
Absence of an update after a deadline means unconfirmed. Preserve contradictory
accounts and seek the original confirmation. A completed milestone can still be
late. Revisit the cash, timing and dilution consequences of a delay without
applying an automatic discount. See the [synthetic example](../fixtures/evidence/milestone-example.json).

## 3. Choose the strongest available method and a challenge

| Evidence available | First analysis | Independent challenge or next recovery |
| --- | --- | --- |
| Sustainable operating results | Reconcile recurring versus one-off items, accounting policies, periods and margins. Select the route's compatible multiple. | Work backwards from the financing price to required performance. Test concentration, renewal and cash conversion. |
| A recent sale with incomplete accounts | Reconstruct the sale economics and update assumptions since closing. Document why the parties and instrument are comparable. | Check independent operating progress, changed market multiples and new terms. Request the closing statement and preference schedule. |
| No audited revenue, some operating evidence | Check contract acceptance, customer concentration, delivery capacity and realized pricing. State what is observable and what would have to hold for a range. | Seek confirmations from customers, procurement records or regulators. A booking, download, pipeline or headcount cannot be silently converted to revenue. |
| Pre-commercial or binary outcomes | Compare dated milestones with independent evidence. Separate on-time launch, delay with new funding and failure or wind-down. | For each path specify the next proof, cash required and residual claims. Use program rNPV only with supported unrisked value and compatible success probability. |
| Only peers or distant comparables | Explain every inclusion and exclusion. Keep operating, transaction and trading evidence separate. Examine differences in stage, rights, currency, size, geography and profitability. | Show how the base moves when each selected peer is removed. If no defensible comparison survives, describe the missing evidence and withhold a target estimate. |

For operating cases, reconcile enterprise value to equity with same-date cash,
debt and other senior or non-operating claims. For direct equity methods avoid
a second bridge. For security valuation trace the actual distribution waterfall
across the relevant outcomes. Withhold a class price without sufficient terms.

When forecasts are unavailable, name the driver that would reverse the
conclusion and the threshold if it can be derived from cited inputs. For a
delay, compare verified unrestricted cash and expected net outflows to the
next financing or operational proof. Check covenants and committed facilities.
Separate survival risk from the value conditional on survival. Avoid charging
the same risk through probabilities, cash flows, multiples and discounts.
Explain differences between methods before weighting any of them. Resist
averaging inconsistent figures or applying a standard illiquidity haircut.

Keep unsupported scenarios qualitative. The engine does not build forecasts,
infer probabilities, run option pricing or solve a preference waterfall.
Do not present a manual thought experiment as an implemented TRACE calculation.

## 4. Close the most consequential gaps

Rank open questions by whether the answer would change the method, reverse the
decision or materially move the range. For each priority write the source to
obtain, the finding sought and the consequence of either outcome. Try independent
public corroboration before requesting private materials. Follow the bounded
research plan and record unsuccessful attempts. Three named peers are a CLI
requirement for a research plan. If fewer are defensible, document the rejected
comparables and return a partial assessment with the diagnostic and available
evidence. Never manufacture peers to clear the gate.

Check the material claims in the memo individually. Find candidate facts with

```bash
node --import tsx scripts/review-claims.ts tmp/milestone-demo/report.json \
  'Illustrative Cloud raised $72M in the Series A'
```

Open the original source, verify entity, period, units, denominator, sign,
conditions and every step of any calculation. Look for contradictory passages.
Require evidence for every part of a compound claim. Mark it supported,
contradicted or insufficient and cite the decisive source location and fact
IDs. Missing search terms alone cannot decide the verdict. In the example,
$72M is the post-money price and only $12M was raised. Seeing $72M in a
matching passage would have been a poor reason to accept the claim.

## 5. Deliver the decision memo

Lead with what the evidence permits today, the most plausible competing
explanation and what would reverse the view. Give a dated bridge from the last
transaction to current conditions, the primary method, an independent check
and reasons for excluding alternatives. Show ranges only on their stated
basis. Separate observations, calculations, assumptions and unresolved
conflicts. Cite the key observations and finish with prioritized diligence
requests. Preserve the strict report and active answer unchanged alongside
the agent's interpretation. When later outcomes become available, open a new
dated case and compare the old expectations with actual results.

## Professional basis and limits

- [IPEV 2025 Guidelines](https://www.privateequityvaluation.com/Portals/0/Documents/Guidelines/2025%20IPEV%20Valuation%20Guidelines.pdf),
  especially calibration, milestone analysis and sections 5.12 and 5.18,
  inform the change review, scenarios and response to limited information.
- [IFRS Foundation educational examples on unquoted equity](https://www.ifrs.org/content/dam/ifrs/supporting-implementation/ifrs-13/education-ifrs-13-eng.pdf),
  particularly examples 10–11 and 23–24, illustrate method choice and the
  consequences of limited information for multiples and cash flows.
- [Damodaran, Valuing Young, Start-up and Growth Companies](https://pages.stern.nyu.edu/~adamodar/pdfiles/papers/younggrowth.pdf)
  informs the use of operating analogues and separate treatment of survival.
- [Gornall and Strebulaev, Squaring Venture Capital Valuations with Reality](https://www.nber.org/papers/w23895)
  motivates the check on preferred terms before attributing a financing price
  to common shares.

These sources motivate the questions. The date windows, grouping and confidence
rules belong to TRACE. This workflow makes no claim of standards compliance
or professional certification.
