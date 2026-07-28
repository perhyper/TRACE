# TRACE

TRACE is an evidence-first runtime and Codex skill for private-company
screening, diligence, and valuation-range analysis. It turns cutoff-safe public
evidence into two views of the same run:

- a strict audit report that preserves insufficiency, route abstentions, and
  reviewer failures; and
- an active answer that returns a cited supported or best-effort conclusion
  without hiding those warnings.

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
 sector route ──► deterministic valuation ──► regression review
                    │                         ▲
                    │                         │
                    └─ peer market position ──┘
                       ├─ public operating growth and trading multiples
                       ├─ M&A precedents and private financings
                       └─ industry aggregates
                              │
                              ├──► strict report + execution log
                              └──► active answer
                                    └─ sparse evidence: cutoff-safe cohort headline
```

The research command adds a bounded retrieval loop before the final analysis.
A complete plan must provide `autonomousWeb` or an explicit
`peer-market-position` source. The runtime reserves a peer attempt when that
capability is present—even when the target valuation is already available—and
never relabels a target-only source as the attempt. Peer recovery moves from
public comparables to transactions and then industry aggregates; other failed
attempts must likewise change direction or expand the evidence type. Identical
tasks are not repeated, and each gap allows at most two lineage-tracked
recoveries.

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

The active answer keeps headline valuation, enterprise value, total equity
value, and security-level fair value separate. When strict sufficiency is
insufficient, a cutoff-safe industry/stage cohort may replace only the
headline conclusion. It remains low-confidence and exposes its source anchors,
assumptions, limitations, and unresolved validation warnings.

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

Requirements: Node.js 22.18 or later and npm.

```bash
npm install
npm run check
```

Run the local Revolut fixture:

```bash
npm run trace -- analyze \
  --input fixtures/evidence/revolut-2025-evidence-bundle.json \
  --out tmp/trace-run
```

Run the explicit-source research example:

```bash
npm run trace -- research \
  --input fixtures/evidence/revolut-2025-evidence-bundle.json \
  --plan fixtures/research/revolut-public-research-plan.json \
  --out tmp/trace-research
```

The second command may access the network. The autonomous-web example is in
[`fixtures/research/autonomous-web-example-plan.json`](fixtures/research/autonomous-web-example-plan.json);
it resolves `BRAVE_SEARCH_API_KEY` from the environment and never writes the
key to an artifact.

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

## Research runtime

A `trace.research-plan.v1` may combine these direct sources:

| Source kind | Use |
| --- | --- |
| `document-url` | Fetch and normalize an identified HTML, text, JSON, or PDF document |
| `sec-companyfacts` | Acquire cutoff-safe SEC EDGAR company facts for a named CIK |
| `clinical-trial-by-nct` | Acquire one exact ClinicalTrials.gov study by NCT ID |

`autonomousWeb` adds bounded Brave discovery with domain controls, query
lineage, budgets, and deterministic stopping. Search titles and snippets are
discovery metadata only. TRACE must reacquire a selected URL, preserve its
hash and retrieval metadata, and admit only cutoff-safe document content to the
ledger. Each source is scoped as `target`, `peer`, or `market` so a peer's
operating facts cannot become target-company inputs. Explicit sources also
accept `researchIntent`: use `peer-market-position` for broad comparables,
`peer-cohort` only for headline cohort anchors, and `target-gap` for
decision-controlling target or calibration inputs. Peer intents require a
`peer` or `market` subject role.

See [`references/data-sources.md`](references/data-sources.md) for provider and
caching rules and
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

A recent primary or secondary transaction is a calibration overlay, not a
replacement for the operating route. DCF, cash-flow forecasting, phase-only
PTRS, and asset-income capitalization are not implemented.

The normative rules live in
[`references/sector-routing.md`](references/sector-routing.md) and
[`references/valuation-policy.md`](references/valuation-policy.md).

## Evaluation status

The stored results are intentionally reported without an across-the-board
superiority claim.

| Surface | Scope | Honest status |
| --- | --- | --- |
| Frozen v1 | 12 scored private-company cases | Primary claim precision tied across arms; route accuracy, abstention behavior, and completeness were higher for TRACE. Historical locked artifact. |
| Exploratory FinQA | Full-corpus properties plus a 40-report pilot | Component evidence only. Accepted-answer accuracy rose by 0.09375 while coverage fell by 0.20 and total-correct rate fell by 0.025. |
| Registered internal v2 | 120 FinQA reports plus MTRAG FiQA retrieval | Overall and validator superiority were not supported; versus the same-model direct arm, coverage and total-correct rate were reliably worse. |
| Adaptive recovery fixture | 6 curated cases | Adaptive recovery produced 6/6 correct routes versus 4/6 for static no-recovery under matched ceilings; mechanism evidence, not generalization. |

In registered v2, TRACE accepted-answer accuracy was `0.8400` versus `0.8305`
for the direct arm, but the paired interval crossed zero. Coverage was
`0.8333` versus `0.9833`, and total-correct rate was `0.7000` versus `0.8167`.
The public MTRAG reference rewrite showed retrieval headroom, but no
TRACE-generated rewrite arm was run.

Primary records:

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
scripts/      dataset and benchmark preparation utilities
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
