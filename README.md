# TRACE

[Download the latest release](https://github.com/perhyper/TRACE/releases/latest) · [Release notes](CHANGELOG.md) · [Example analyst memo](references/example-memo.md)

TRACE helps an agent investigate a private company when trading is thin,
accounts are incomplete or the last financing price is hard to interpret.
The [skill](SKILL.md) guides the agent through a dated investment question,
competing explanations, evidence gathering, method choice and a cited memo.
The [analyst workflow](references/analyst-workflow.md) connects those steps
to private-capital guidance, unquoted-equity examples and academic research.

The runtime provides two views of the same evidence.

- A strict audit report preserves insufficiency, route abstentions and
  reviewer failures.
- An active answer gives a working conclusion, dated pricing context, a
  challenge to the method and prioritized diligence questions. Where evidence
  runs out, a conditional qualitative conclusion is a valid result.

TRACE is decision support. Its output is not an appraisal, investment
recommendation, or substitute for professional review.

## How it works

```text
entity + measurement date + evidence bundle
                    │
                    ▼
 normalized evidence ledger ──► sufficiency and conflict checks
                    │
                    ▼
 sector route ──► supported calculations ──► regression review
                    │                         ▲
                    │                         │
                    └─ peer market position ──┘
                       ├─ public operating growth and trading multiples
                       ├─ M&A precedents and private financings
                       └─ industry aggregates
                              │
                              ├──► strict report + execution log
                              └──► active answer
                                    ├─ financing terms and milestone history
                                    ├─ peer sensitivity when applicable
                                    └─ challenges and diligence priorities
```

The research command adds a bounded retrieval loop before the final analysis.
Autonomous discovery requires an agent-built cohort specification: business
model, geography, scale, maturity, at least three named peers with inclusion
rationales, and explicit exclusions. An offline/direct-source plan instead
needs `peer-cohort` sources mapped with `cohortPeerName` to at least three
distinct declared peers, plus a `peer-market-position` source.
The runtime reserves attempts for both peer lineages—even when the target
valuation is already available—and never relabels a target-only source as the
attempt. Cohort recovery covers every declared named peer across its bounded
query stages. Broader peer recovery
moves from public comparables to transactions and then industry aggregates.
Identical tasks are not repeated, and each gap allows at most two
lineage-tracked recoveries.

If three credible comparables cannot be defended, the agent records the
attempts and exclusions and delivers a partial assessment. The research
command still requires three named peers. Analyst interpretation and the
final memo belong to the agent. The CLI produces the audit and working answer.

## What a run returns

Every valid `analyze` or `research` run writes:

| Artifact | Purpose |
| --- | --- |
| `report.json` | Validated strict `trace.report.v2` audit surface |
| `report.md` | Human-readable strict report |
| `execution-log.json` | Run metadata, paths, warnings, and artifact hashes |
| `active-answer.json` | Validated `trace.answer.v2` supported/best-effort answer |
| `active-answer.md` | Human-readable active answer |

A research run also writes `enriched-evidence-bundle.json` and
`research-log.json`.

The active answer's `analystReview` compares explicitly annotated target
milestones with later evidence. A silent deadline remains unconfirmed.
An exception lowers confidence and reopens the assumptions behind a price.
No automatic discount is applied. The agent must verify the event dates,
financial implications and proposed next steps against the original sources.

The active answer keeps headline valuation, enterprise value, total equity
value, and security-level fair value separate. When strict sufficiency is
insufficient, a recent dynamically researched cohort may replace only the
headline conclusion. It remains low-confidence and exposes its ledger-backed
anchors, assumptions, limitations, and unresolved validation warnings. TRACE
does not ship a static peer list or embedded industry valuation medians.
Each comparison uses one currency and financing basis. With two or more
selected observations, the answer also reports how the base changes when
each peer observation is removed in turn. Widening rules and date windows
are engineering choices without empirical calibration.

Peer market-position coverage is a separate diagnostic. TRACE requires at
least three cutoff-eligible independent sources spanning at least two
comparison bases. Operating metrics, transaction or financing values, and
market multiples remain separate; only the same typed metric, definition,
period, compatible unit, route, and recent vintage can support a
target-versus-peer range position. Three pages from one publisher or issuer
remain one source. Broad-peer facts retain a research intent and cannot replace
target valuation inputs or cohort-prior anchors. Insufficient coverage—or broad
coverage with no compatible target range—remains a review/research gap but does
not erase a valid target valuation.

## Quick start

Use Node.js 22.18 or later and npm. Download the release ZIP, extract it
and open a terminal in the `trace` directory containing `SKILL.md` and
`package.json`. Keep the skill and runtime together. From a Git checkout,
run the same commands at the repository root.

```bash
npm ci
npm run --silent trace -- --version
```

### A thin-evidence example

The [synthetic case](fixtures/evidence/milestone-example.json) raised $12M
at a $72M post-money valuation in June. Management expected a first paid
deployment by August. September brought a delay. Run the diagnostic and
look up the evidence for a deliberately incorrect claim.

```bash
npm run trace -- analyze --input fixtures/evidence/milestone-example.json --out tmp/milestone-demo
node --import tsx scripts/review-claims.ts tmp/milestone-demo/report.json 'Illustrative Cloud raised $72M in the Series A'
```

TRACE preserves the reported $72M as historical context. It flags the delay
and asks whether the company can fund the next milestone. The claim lookup
finds the right passage, which **contradicts** the proposed amount raised.
The reviewer must read it to make that judgment. No current company or
share price follows from these observations alone.
The [worked analyst memo](references/example-memo.md) shows how to
distinguish a customer-specific delay from a broader implementation problem.

### Company and research examples

Run the local Revolut fixture.

```bash
npm run trace -- analyze \
  --input fixtures/evidence/revolut-2025-evidence-bundle.json \
  --out tmp/trace-run
```

Run the target-specific research example:

```bash
npm run trace -- research \
  --input fixtures/evidence/revolut-2025-evidence-bundle.json \
  --plan fixtures/research/revolut-public-research-plan.json \
  --out tmp/trace-research
```

The second command may access the network. The autonomous-web example is in
[`fixtures/research/autonomous-web-example-plan.json`](fixtures/research/autonomous-web-example-plan.json);
it is an opt-in fallback that resolves `BRAVE_SEARCH_API_KEY` from the
environment and never writes the key to an artifact.

When Codex Browser, Chrome, or Computer Use can acquire a page that the direct
connector cannot, use the provider-neutral local handoff:

```bash
npm run local-rag -- prepare \
  --input <evidence-bundle.json> \
  --spec <local-rag-spec.json> \
  --session tmp/local-rag/<target>

# Use the generated work-order.json to acquire and add each original document.
npm run local-rag -- add --session tmp/local-rag/<target> <capture flags>

npm run local-rag -- run \
  --session tmp/local-rag/<target> \
  --out tmp/local-rag-output/<target>
```

See [`references/local-rag.md`](references/local-rag.md) for the capture
contract and full command syntax.

## CLI

Run `npm run trace -- --help` for the canonical usage text.

| Command | Purpose |
| --- | --- |
| `analyze` | Diagnose an evidence bundle, including peer-position coverage |
| `research` | Retrieve target and mandatory peer evidence under a bounded plan, then analyze |
| `validate-benchmark-manifest` | Validate the frozen v1 benchmark manifest |
| `validate-benchmark-freeze` | Check authoritative or exploratory freeze integrity |
| `benchmark` | Run frozen private-company benchmark arms |
| `benchmark-finqa` | Run deterministic FinQA component evaluation |
| `benchmark-finqa-llm` | Generate an exploratory FinQA LLM pilot |
| `benchmark-finqa-llm-rescore` | Rescore a stored pilot without new model calls |
| `benchmark-finqa-official` | Run the preregistered isolated FinQA protocol |

`local-rag` is a separate npm workflow script, not a `trace` subcommand. It
bridges Codex browser acquisition into the existing `research` command and
retains capture time/method in the enriched evidence bundle. The script
records capture time itself, rejects plain-text copies, locks session writes,
and never invokes Brave.

## Research runtime

A `trace.research-plan.v1` may combine these direct sources:

| Source kind | Use |
| --- | --- |
| `document-url` | Fetch and normalize an identified HTML, text, JSON, or PDF document |
| `local-document` | Verify and normalize a browser-acquired, hash-pinned local document while preserving its original HTTPS URL |
| `sec-companyfacts` | Acquire cutoff-safe SEC EDGAR company facts for a named CIK |
| `clinical-trial-by-nct` | Acquire one exact ClinicalTrials.gov study by NCT ID |

Discovery priority is Codex Browser/Chrome/web tools, direct URL
reacquisition, and then the local capture handoff for browser-only pages.
`autonomousWeb` remains a bounded Brave fallback with domain controls, query
lineage, budgets, and deterministic stopping. It requires the `cohort` object
described above, and its three search stages partition and cover the declared
named peers. Search titles, snippets, screenshots, and agent-authored summaries
are discovery metadata only. TRACE must reacquire a selected URL, preserve its
hash and retrieval metadata, and admit only cutoff-safe document content to
the ledger. Each source is scoped as
`target`, `peer`, or `market` so a peer's operating facts cannot become
target-company inputs. Explicit sources also accept `researchIntent`: use
`peer-market-position` for broad comparables, `peer-cohort` only for headline
cohort anchors, and `target-gap` for decision-controlling target or calibration
inputs. Peer intents require a `peer` or `market` subject role. Each explicit
`peer-cohort` source must declare `cohortPeerName`, and the name must match
`cohort.namedPeers`. Research runs persist that scope in the enriched bundle;
a valuation fact enters cohort arithmetic only when its clause identifies
exactly one allowed peer.

For browser-only local captures, the SHA-256 proves the exact bytes analyzed,
not that the declared URL or source class served those bytes. Use unmodified
original HTML, JSON, or PDF artifacts; prefer direct URL or dedicated
authoritative connectors whenever they work.

See [`references/data-sources.md`](references/data-sources.md) for provider and
caching rules, [`references/local-rag.md`](references/local-rag.md) for the
browser-local handoff, and
[`fixtures/research/revolut-public-research-plan.json`](fixtures/research/revolut-public-research-plan.json)
for a full plan.

## Routes and valuation

Routing is executable behavior, not a report label. Current deterministic
methods include:

- financial services: P/TBV, P/B, or P/E;
- SaaS: EV/ARR or EV/revenue with growth-input validation;
- marketplace: reconciled EV/net-revenue;
- biotech: program unrisked NPV multiplied by cited PTRS;
- asset based: NAV or gross assets less associated liabilities; and
- general private company: EV/EBITDA or EV/revenue.

The target headline calibration accepts eligible secondary or mixed
transactions. Primary-only rounds can supply context. The operating route
remains separate. A target transaction is eligible for 180
calendar days; peer and cohort arithmetic uses a 366-day window. Older
observations remain historical context and cannot anchor a current range. DCF,
cash-flow forecasting, phase-only PTRS, and asset-income capitalization are
not implemented.

The normative rules live in
[`references/sector-routing.md`](references/sector-routing.md) and
[`references/valuation-policy.md`](references/valuation-policy.md).

## Evaluation

**The frozen claim-precision score cannot distinguish the workflows.** On
six locked companies, all three runners copied the same 53 observations into
the scorer. Each received `15/53 = 0.283019`. The scorer counted 33 claims
without matching annotations as unsupported and rejected five other matches.
It excluded 18 unreported binary items and TRACE's route and valuation
conclusions. The score cannot tell us how many claims in the final report
were true. Both baselines omitted routes and abstentions, so their zeros
measure missing outputs. The other six companies were used for development.
See the [v1 audit and worked example](eval/public-datasets/screening/README.md#why-the-frozen-score-tied).

### External screening checks

These exploratory checks compare the current runtime with simple rules
on the same startup descriptions and financing announcements.

| Test | TRACE | Comparison |
| --- | --- | --- |
| Working sector agrees with a directory label across 1,119 active startup profiles | 328 matches, 100 disagreements, 691 generic answers | Keyword rule had 376 matches, 95 disagreements, 648 unassigned |
| Original 12 financing titles, before repair | 3 of 6 prices recovered, 2 false positives on 6 negatives | Largest amount with a valuation keyword recovered 6 of 6 with 2 false positives |
| Same 12 titles, after repair | 6 of 6 prices recovered, 0 false positives on 6 negatives | Regression cases used to diagnose the problem |
| Eight additional titles | 4 of 4 prices recovered, 0 false positives on 4 negatives | Largest amount with a valuation keyword recovered 4 of 4 with 2 false positives |
| Publication cutoff | All 20 admitted on publication day and excluded the day before | Supplied dates only |

The earlier extractor recorded proceeds as price in three dual-amount
titles. The revised rule binds amounts to valuation wording and withholds
exact values for bounds. These titles were hand-selected. The directory
labels are proxies for sector fit. Neither exercise measures fair value or
overall report accuracy. See [methods and replay](eval/public-datasets/screening/README.md),
[before](eval/public-datasets/screening/results.json) and
[after](eval/public-datasets/screening/results-after.json).

### FinDVer claim verification

On 700 public [FinDVer](https://github.com/yilunzhao/FinDVer) `testmini`
claims across 255 financial reports, the reviewer was given the correct
report for each claim. Both search methods returned up to five passages.

| Search | Mean evidence recall | At least one reference found | All references found |
| --- | ---: | ---: | ---: |
| Distinct token overlap | 43.3% | 511 / 700 | 140 / 700 |
| TRACE claim lookup using BM25 | 61.8% | 638 / 700 | 235 / 700 |

**Can an agent verify the claim from those passages?** In a separate
12-claim development pilot, a Codex reviewer made six correct decisions,
one false rejection and five abstentions. Only one of six entailed claims
was correctly supported. No verdicts were scored on the other 688 claims.
These exercises test retrieval and financial reading. A claim about
private-company judgment would require independent reviewers comparing
dated decisions under the same evidence and research budget.
See the [protocol and replay](eval/public-datasets/findver/README.md),
[decisions](eval/public-datasets/findver/pilot-decisions.json) and
[results](eval/public-datasets/findver/results.json).

### Earlier component tests

| Test | Outcome |
| --- | --- |
| Exploratory FinQA, 40 reports | Accepted-answer accuracy rose by 0.09375 while coverage fell by 0.20 and total-correct rate fell by 0.025. |
| Registered internal v2, 120 FinQA reports | The validator rejected 12 correct structured answers and blocked five wrong ones. Coverage and total-correct rate were reliably worse than the direct arm. |
| Adaptive recovery, six curated cases | Adaptive recovery produced 6/6 correct routes versus 4/6 for static no-recovery under matched ceilings. Generalization remains untested. |

In registered v2, TRACE accepted-answer accuracy was `0.8400` versus `0.8305`
for the direct arm, but the paired interval crossed zero. Coverage was
`0.8333` versus `0.9833`, and total-correct rate was `0.7000` versus `0.8167`.
The public MTRAG reference rewrite showed retrieval headroom, but no
TRACE-generated rewrite arm was run.

### Primary records

- [Frozen v1 protocol](eval/evaluation-protocol.md)
- [Frozen v1 aggregate](eval/benchmark/runs/locked-test/run-locked-test-v1/aggregate-score.md)
- [Exploratory FinQA pilot](eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json)
- [Registered v2 preregistration](eval/benchmark/official-v2/preregistration-v2.md)
- [Registered v2 execution report](eval/benchmark/official-v2/official-results-v2.md)
- [Adaptive recovery comparison](eval/benchmark/adaptive-web-rag-comparison-v1.json)

Benchmark definitions and locked results must follow
[`eval/benchmark/change-control.md`](eval/benchmark/change-control.md).

## Repository map

```text
agents/       Codex skill interface metadata
eval/         protocols, manifests, annotations, and stored results
fixtures/     reproducible evidence bundles and research plans
references/   evidence, routing, valuation, data-source, and report policies
scripts/      local research plus dataset and benchmark preparation utilities
src/
  answers/    active-answer projection
  benchmark/  benchmark runners and scorers
  commands/   CLI command orchestration
  domain/     schemas and shared contracts
  providers/  source acquisition and normalization
  reports/    report, execution-log, and artifact rendering
  research/   connectors, planner, recovery loop, and research runtime
  runtime/    sufficiency, routing, valuation, peer position, cohort prior, and review
tests/        unit, integration, fixture, and benchmark tests
```

[`SKILL.md`](SKILL.md) is the compact agent workflow. Detailed behavior belongs
in the referenced policy documents rather than being duplicated there.

## Evidence and safety boundaries

- Resolve the target legal entity and aliases before collecting facts.
- Enforce the measurement-date cutoff at source, record, and fact level.
- Preserve source URL, retrieval time, content hash, source class, subject
  role, and epistemic status.
- Do not treat syndicated copies as independent evidence.
- Do not infer undisclosed cap-table rights or silently copy one valuation
  field into another.
- Keep credentials in environment variables and out of plans, logs, and
  committed artifacts.
- Treat internal benchmarks as product evidence, not contest compliance.
  Official contest materials have not been supplied; see
  [`references/contest-requirements.md`](references/contest-requirements.md).

## Development

```bash
npm run typecheck
npm run lint
npm test
npm run check
```

Tests are deterministic unless a command explicitly invokes a live provider or
hosted model. Keep new routing and valuation logic company-agnostic, add
fixture-backed regression coverage, and do not modify frozen benchmark
definitions outside the recorded change-control process.
