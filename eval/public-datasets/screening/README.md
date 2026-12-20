# What TRACE can measure today

The original pilot found a failure before valuation. Three real
financing titles state both the amount raised and the company valuation.
The earlier runtime entered the smaller financing amount as the company valuation in
all three cases. The active answer stayed qualitative. Checking only the
final answer would have missed the incorrect ledger entries. The revised
extractor now recovers all three. See the [recheck](#extraction-recheck).

These are exploratory development checks on the 2026-12-19 working tree.
The [original results](results.json) and [recheck](results-after.json)
record the input and code hashes. The external
data came from public sources. We chose the label mappings, examples and
comparison rules locally. The pilots were exploratory. The v1 lock and
registered FinQA results remain unchanged.

## Why the frozen score tied

The [two baselines](../../../src/benchmark/baselines.ts) and
[TRACE adapter](../../../src/benchmark/trace-full.ts) convert every visible
observed fact into an observable claim. The [scorer](../../../src/benchmark/scoring.ts)
counts only binary and observable claims. TRACE's additional route,
sufficiency and valuation statements cannot change that denominator.

The [read-only audit](../../../tests/benchmark-v1-audit.test.ts) compares each
company's scored statements, values, units, periods, evidence and fact IDs,
annotation matches and outcomes across all three runners. It also regenerates
the JSON, Markdown and CSV aggregates in memory from stored results.

| Per runner | Development | Locked test |
| --- | ---: | ---: |
| Companies | 6 | 6 |
| Emitted claims counted | 56 | 53 |
| Supported | 17 | 15 |
| Unmatched and scored unsupported | 37 | 33 |
| Matched but failed support checks | 2 | 5 |
| Binary references marked missing, outside denominator | 19 | 18 |
| Registered precision | 0.303571 | 0.283019 |

For example, the [Canva record](../../benchmark/runs/locked-test/run-locked-test-v1/trace-full/test-saas-canva-2021/per-claim-score.json)
has a binary reference about positive free cash flow. An observable statement
reports positive free cash flow, yet the matcher requires the same claim
kind. It marks the binary item missing and the observable statement
unsupported. Unmatched claims need adjudication. Dropping them or granting
automatic credit would both bias the result.

Both controls omit route and abstention decisions. The registered differences
still describe field coverage and rubric compliance. They cannot establish
better decision quality against a baseline that attempts the same task.
The route score also includes rationale and evidence credit, so 0.657407
does not mean 65.7% of companies had the right route. The historical error
score of zero had no comparable emitted valuation. Treat it as missing
evidence of accuracy.

## Startup descriptions

The [yc-oss directory](https://github.com/yc-oss/api) is an unofficial
snapshot of public YC profiles. Starting with 6,422 profiles in the
[pinned revision](https://github.com/yc-oss/api/tree/93d5a15a9bf3774734fc9c6db0ffd484a2d0d84b),
we excluded 2,037 outside Active status, 3,205 with no mapped label, 57 with
multiple mapped labels and four without text, in that order.

Each arm receives the same first 1,000 characters of the one-liner and
description. TRACE gets a single target record with unresolved legal
identity and no industry or tag fields. We score the working route from
`composeActiveAnswer(runTraceAnalyzer(ledger))`. Generic answers count as
unassigned and other specialized choices count as disagreements. The
keyword rule selects a sector only when exactly one of its four vocabularies
matches. The [script](../../../scripts/benchmark-screening.ts) defines the vocabularies.

| Proxy from profile metadata | Cases | TRACE matches / assigned | Keyword matches / assigned |
| --- | ---: | ---: | ---: |
| SaaS tag | 704 | 178 / 237 | 142 / 217 |
| Marketplace tag | 161 | 59 / 85 | 58 / 71 |
| Fintech subindustry of payments, credit and lending, or banking and exchange | 148 | 32 / 44 | 94 / 98 |
| Healthcare subindustry of therapeutics or drug discovery and delivery | 106 | 59 / 62 | 82 / 85 |
| **All profiles scored** | **1,119** | **328 / 428** | **376 / 471** |

TRACE agreed on 76.6% of assigned cases at 38.2% coverage, or 29.3% of
all cases. The keyword rule agreed on 79.8% at 42.1% coverage, or 33.6%
overall. Only TRACE matched on 47 profiles and only the rule matched on 95.
The sample is skewed toward SaaS. Always guessing SaaS would match 62.9%
overall and miss every other sector.

A directory label is weak evidence for a valuation method. A payments
software vendor might belong on a software route. TRACE's [financial
gate](../../../src/runtime/routing.ts) requires corroborating signals such
as operating facts alongside regulated activity. A short description can
lack them. Test sector discovery separately from approval to use a
financial valuation method. Keep the stronger evidence requirements for
that approval until there is independently reviewed decision data.

## Financing titles

The [12 titles and issuer links](financing-titles.json) form a hand-selected
stress test. The question is whether the title supplies an exact dollar
valuation for the named company. Six do, four give only funding amounts,
one reports relative change and one gives a lower bound. A null label
means no exact amount in the title, even if the article body supplies one.

The document connector receives the title as plain text with the company
name, URL and declared publication date. It receives no expected amount.
We normalize target `company-valuation` facts to USD millions and require a
single exact value. The comparison takes the largest dollar amount when
the word “valuation” appears. This heuristic can misread bounds and
unrelated numbers. All dual-amount positives here have the larger number
as valuation, a favorable pattern for that rule.

| Method | Correct / emitted | Correct / available | False exact amounts on six negatives |
| --- | ---: | ---: | ---: |
| TRACE ledger before repair | 3 / 8 | 3 / 6 | 2 |
| Largest amount with valuation keyword | 6 / 8 | 6 / 6 | 2 |

| Source | Exact valuation in title | TRACE ledger | Failure |
| --- | ---: | ---: | --- |
| [Mercor](https://www.prnewswire.com/news-releases/mercor-raises-30m-series-a-at-a-250m-valuation-to-create-jobs-with-ai-302252449.html) | $250M | $30M | Series A amount |
| [Databricks](https://www.databricks.com/company/newsroom/press-releases/databricks-raising-10b-series-j-investment-62b-valuation) | $62B | $10B | Series J amount |
| [Cyberhaven](https://www.prnewswire.com/news-releases/cyberhaven-raises-100-million-series-d-at-1-billion-valuation-302418497.html) | $1B | $100M | Series D amount |
| [Qwak](https://www.prnewswire.com/il/news-releases/qwak-mlops-platform-doubles-valuation-with-12m-bessemer-funding-301759450.html) | Unknown | $12M | Funding despite only a relative valuation change |
| [Oyster](https://www.prnewswire.com/news-releases/oyster-raises-150m-in-series-c-funding-at-a-1-billion-plus-valuation-301529113.html) | Lower bound only | $1B | Lost “plus” qualifier |

In the earlier connector the money
match consumed trailing space and the valuation match could start on that same
space. In the Databricks title the nearer match ends at offset 55 and the
anchor starts at 54. `lastMoneyBefore` skipped the overlapping $62B and
accepted $10B. A separate single-amount fallback misread a financing
as the valuation.

All 12 records entered on publication day and were excluded one day earlier.
This checks ledger filtering with a supplied date. It does not exercise
date discovery or live search. No title produced a numeric active-answer
range. There are no eligible secondary sale controls here, so that outcome
alone cannot distinguish safe refusal from always refusing.

## Extraction recheck

The [document connector](../../../src/research/connectors/document.ts) and
[transaction analyzer](../../../src/runtime/valuation.ts) now use a
[shared rule](../../../src/domain/valuation-amount.ts) to associate an
amount with valuation wording. The rule targets explicit scaled amounts
in USD, EUR or GBP. Simple ranges, lower bounds, approximate amounts,
valuation caps, enterprise valuations and ambiguous alternatives fail the
exact-price check. Unsupported phrasing can still cause errors. Inspect the
original source and reacquire previously extracted records before reuse.

| Sample | Method | Correct / emitted | Recovered / available | False positives / negatives |
| --- | --- | ---: | ---: | ---: |
| Original 12 | Revised TRACE | 6 / 6 | 6 / 6 | 0 / 6 |
| Additional 8 | Revised TRACE | 4 / 4 | 4 / 4 | 0 / 4 |
| Additional 8 | Largest amount with valuation keyword | 4 / 6 | 4 / 4 | 2 / 4 |

The [eight additional titles](follow-up-titles.json) were hand-selected
after the initial fix. They include four exact prices, two lower bounds
and two raises alone. All passed the paired cutoff check. Neither sample
is a representative holdout. Both now serve as offline regressions. Directory
routing results were unchanged.

## What to measure next

1. **Grounded claims.** Extend the [FinDVer retrieval and review pilot](../findver/README.md)
   with independent reviewers and an arm supplied with reference passages.
   Measure false support,
   false rejection and evidence recall. Use the [FinanceBench public
   sample](https://github.com/patronus-ai/financebench) for separate checks
   on finding the right page and extracting the right quantity. Both use
   financial reports and leave private-company decision quality open.
2. **Private issuer evidence.** Build issuer-disjoint cases from [SEC
   crowdfunding filings](https://www.sec.gov/data-research/sec-markets-data/crowdfunding-offerings-data-sets).
   Pair filings with amendments around the cutoff. Test amounts offered,
   security prices and financial periods against the as-filed fields.
   Add separately sourced, dated secondary sales as positive controls.
   Keep money raised, transaction headline and security fair value separate.
3. **Final reports.** Adapt the task and rubric format of the [Finance
   Agents Benchmark](https://github.com/SecondState-ai/finance-agents-benchmark)
   for document conflicts and missing evidence. Its single synthetic company
   cannot establish generalization. For real companies, give both a capable
   structured baseline and TRACE the same documents, cutoff, output
   requirements and budget. Blind reviewers to the arm. Score material
   claims extracted from the final strict report and active answer separately.
   Adjudicate extra claims and track critical omissions against an independent
   inventory. Report grounded precision, critical recall, incorrect answers,
   false refusals and coverage together.

Freeze those definitions and unseen companies before a new comparison.
Keep companies and related filings together when splitting and estimating
paired uncertainty. The existing [design proposal](../../benchmark/v2-design-proposal.md)
sets out the human calibration work. The [registered FinQA result](../../benchmark/official-v2/official-results-v2.md)
illustrates the cost of focusing on accepted answers alone.

## Reproduce

Run from the repository root after installing dependencies. The tests need
no external download. The full pilot requires the pinned directory file.

```bash
npx vitest run tests/benchmark-v1-audit.test.ts tests/benchmark-screening.test.ts
mkdir -p tmp
curl -fsSL https://raw.githubusercontent.com/yc-oss/api/93d5a15a9bf3774734fc9c6db0ffd484a2d0d84b/companies/all.json -o tmp/yc-93d5a15.json
node --import tsx scripts/benchmark-screening.ts tmp/yc-93d5a15.json > tmp/screening.json
diff -u eval/public-datasets/screening/results-after.json tmp/screening.json
```

The script rejects a different directory hash. It records both title file
hashes and a digest of the script, TypeScript sources under `src/` and
dependency lockfile. The original run used Node 26.5.0. Two local replays
matched byte-for-byte. The directory download stays under ignored `tmp/`.
