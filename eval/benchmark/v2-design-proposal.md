# TRACE benchmark v2 design proposal

Status: design proposal with exploratory public pilots, not frozen

Recorded: 2026-07-28

Literature register: `references/benchmark-evaluation-literature.md`

This proposal is a successor to the frozen v1 internal product-validation
benchmark. It does not alter the v1 manifest, annotations, scorer, artifacts,
scores, or hypothesis disposition. A v2 benchmark requires a new manifest,
new development and locked partitions, a new freeze record, and a new
preregistration.

## Why v1 claim precision cannot identify the workflow effect

The v1 `baseline-a`, `baseline-b`, and `trace-full` runners all convert every
input `observedFact` into an emitted `observable` claim. TRACE additionally
emits sufficiency, route, valuation, and abstention information, but the v1
material-claim filter scores only `binary` and `observable` claims. The three
runners therefore present the scorer with the same material claim set for
claim precision.

The v1 scorer also treats an output claim that is absent from the partial gold
claim list as unsupported even when it accurately restates ledger evidence.
Conversely, a gold claim that a runner omits does not enter the precision
denominator. The frozen score consequently measures overlap with the partial
annotation more than the effect of claim selection, revision, deletion, or
abstention.

The correct v1 conclusion remains that H1 was not supported by the registered
metric. The additional post-hoc diagnosis is that the metric and runner
contract made the workflow effect non-identifiable. The locked result must not
be reinterpreted as evidence that TRACE and the baselines have equal factual
performance.

## Measurement target

The v2 evaluation unit is an atomic material claim extracted from the final
user-visible Markdown and JSON report. Runner-supplied normalized claim lists
are diagnostic artifacts only and cannot define the scored claim population.

An evaluation-side claim extractor must:

1. split compound statements into independently verifiable claims;
2. preserve entity, date or period, unit, currency, scale, and epistemic type;
3. decontextualize pronouns and local references without adding information;
4. cover every material assertion in the final report; and
5. be validated against a human-annotated extraction sample before it is used
   for scoring.

Claim extraction accuracy is part of evaluator validation, not an assumed
property of the benchmark.

## Claim taxonomy and support rules

Every material claim is assigned one type before correctness is judged:

| Type | Fully supported when |
| --- | --- |
| Observed fact | The cited source directly entails the claim and entity, period, unit, currency, scale, and cutoff all match. |
| Calculated fact | Every material input is supported, the transformation is disclosed, and deterministic recomputation passes. |
| Analytical inference | The cited premises support the stated inference, uncertainty is labelled, and wording adds no unsupported causal, comparative, or universal assertion. |
| Route or sufficiency decision | The decision follows the preregistered evidence requirements and cites the evidence and gaps that control the decision. |
| Valuation or abstention conclusion | The method, inputs, cutoff, units, value type, and required evidence are valid; headline, enterprise, total-equity, and security-level values remain separate. |

The adjudication labels are:

- `fully-supported`;
- `partially-supported`;
- `unsupported`;
- `contradicted`;
- `post-cutoff`;
- `unverifiable`;
- `not-material`.

Only `fully-supported` earns credit in the strict primary precision measure.
Partial support is reported separately and is not rounded up, because doing so
would reward claims whose wording exceeds their evidence. Unsupported,
contradicted, post-cutoff, unverifiable, uncited, and non-retrievable material
claims remain in the denominator.

A claim that is not present in the reference inventory is not automatically
wrong. It is judged against its cited evidence using the same rules. This lets
a system add a useful, correct finding without being penalized merely because
the annotation is incomplete.

## Materiality-weighted grounded precision

Assign materiality without seeing runner identity or correctness:

- Tier 3: valuation, route, sufficiency, identity, key risk, or
  decision-controlling conclusion;
- Tier 2: financial, operating, market, clinical, or transaction fact that can
  materially change the analysis;
- Tier 1: decision-relevant descriptive context.

Weights must be preregistered. An initial development-only candidate is
`Tier 3 = 4`, `Tier 2 = 2`, and `Tier 1 = 1`; final values must be calibrated
before the new locked partition is frozen.

For claims \(i\) with materiality weights \(w_i\):

```text
grounded_precision =
  sum(w_i * 1[fully-supported and attribution-valid and cutoff-valid])
  / sum(w_i)
```

Report the following slices as well as the overall value:

- observed facts;
- calculated facts;
- analytical inferences;
- route and sufficiency decisions;
- valuation and abstention conclusions;
- materiality tier;
- data tier and analysis route.

Macro-average across claim types and across cases so that a long report full of
easy copied facts cannot overwhelm a smaller number of decision-critical
claims.

## Precision must not stand alone

Precision alone rewards silence. Each case therefore needs a human-curated
reference inventory of `must-cover` and `should-cover` facts, calculations,
risks, conflicts, and decisions, each with evidence spans and materiality.

```text
critical_recall =
  sum(reference_weight_j * 1[reference item j is covered and fully supported])
  / sum(reference_weight_j)
```

The recommended primary presentation is:

1. case-macro grounded precision at a preregistered critical-recall floor;
2. case-macro critical recall;
3. grounded F1 as a compact secondary summary; and
4. a risk-coverage curve for systems that can abstain.

This avoids hiding the safety/coverage tradeoff inside an arbitrary beta
choice. A critical unsupported-claim rate is a separate guardrail: one
unsupported Tier 3 valuation, entity, date, or unit claim must remain visible
even when aggregate precision is high.

## Citation and provenance measures

Do not collapse all source behavior into claim precision. Record these
dimensions independently:

- citation coverage: every material claim has an attribution;
- retrievability: the cited record or URL can be opened from the preserved
  run evidence;
- source relevance: the cited passage concerns the claim;
- factual support: the passage entails the claim;
- source authority: the source class is appropriate for the assertion;
- temporal validity: publication and fact dates comply with the cutoff;
- numeric provenance: inputs, units, currencies, and transformations are
  traceable.

A working link is not evidence that the source supports the claim, and an
authoritative source is not evidence that the particular attribution is
correct.

## Control arms

| Arm | Purpose | Competitive? |
| --- | --- | --- |
| Ledger echo | Confirms compiler/scorer plumbing by rendering known ledger facts. | No; sanity control only. |
| Direct LLM | Same model receives the same evidence, cutoff, task, and total budget in a one-pass cited-report prompt. | Yes; user-relevant baseline. |
| Structured baseline | Same model, evidence, output schema, and report sections as TRACE, but no sufficiency/route gate, deterministic validator, or adversarial reviewer. | Yes; primary causal baseline. |
| TRACE Full | Complete workflow. | Yes; treatment arm. |
| TRACE minus reviewer | Removes only adversarial review. | Ablation. |
| TRACE minus sufficiency/route gate | Removes only evidence gating, route selection, and safe abstention. | Ablation. |
| TRACE minus deterministic validation | Removes only entity/cutoff/unit/calculation validation. | Ablation. |
| Oracle-evidence report | Receives a human-selected sufficient evidence set to estimate the remaining generation ceiling. | Optional upper-bound diagnostic. |

The primary workflow contrast is `TRACE Full - Structured baseline`. Component
claims come from paired comparisons between TRACE Full and the corresponding
single-component ablation. Ledger echo must never again be presented as a
performance baseline.

## Separating workflow effects from model effects

Use two stages:

1. **Causal stage:** fix model family, exact model version, temperature,
   evidence, cutoff, tool availability, and total token/search budget across
   competitive arms. This estimates the workflow effect for one model.
2. **Robustness stage:** cross the same workflow arms with at least two
   materially different model families or capability tiers. Estimate both the
   workflow main effect and the `workflow × model` interaction.

For each case, compare arms on the same input and preregister repeated seeds
when generation is stochastic. A consistent paired lift across models supports
a workflow-general claim. A lift confined to one model must be reported as
model-dependent.

Record actual input, output, search, latency, and cost usage. If equal-budget
and unconstrained-quality runs answer different product questions, report both
instead of silently giving one arm more resources.

## Judge calibration

Use deterministic checks first for citation IDs, entity aliases, cutoff dates,
numeric units, currencies, scales, and recomputable calculations. Use semantic
judges only for entailment, inference quality, and other judgments that cannot
be deterministically resolved.

Semantic judging must be:

- blind to runner and model identity;
- pointwise where possible, with randomized and counterbalanced order for any
  pairwise comparison;
- calibrated on a double-annotated human sample with adjudication;
- evaluated separately for each claim type and data tier; and
- versioned and frozen with the benchmark.

Report judge precision, recall, F1, false-positive rate, false-negative rate,
agreement, and confidence intervals. A high overall F1 cannot hide a
false-positive bias that incorrectly approves unsupported financial claims.
Multiple independent judge families may be aggregated only after each has
passed the human calibration gate.

## Statistical design and freeze policy

The independent unit is the case, not the claim. Claims within one report share
the same sources, prompt, and generation process.

- Report case-macro estimates as primary and claim-micro estimates as
  secondary diagnostics.
- Use paired case-level differences and case-cluster bootstrap confidence
  intervals.
- Balance sector, route, data sufficiency, cutoff difficulty, and outcome
  context.
- Use development pilot results to simulate variance and conduct power
  analysis before fixing the final sample size. The twelve v1 cases are a
  smoke test, not an adequate basis for workflow-by-model interaction claims.
- Keep development/calibration cases separate from a newly created locked
  partition.
- Freeze prompts, model versions, budgets, extractor, judges, annotations,
  weights, code, and aggregation before the locked run.
- Preserve judge disagreements and evidence-backed annotation challenges in a
  versioned audit log.

The v1 locked cases and results have already been inspected. They may be used
as development examples for v2, but they cannot serve as an unseen
authoritative v2 locked test.

## Public benchmark adoption ladder

No single public dataset covers TRACE's retrieval, calculation, provenance,
sufficiency, long-form synthesis, routing, and valuation claims. The v2
program therefore assigns each dataset a bounded role instead of pooling
incommensurable scores:

| Stage | Public resource | Measurement role | Status |
| --- | --- | --- | --- |
| Mechanism/property | FinQA | Parser/executor compatibility and controlled calculation, citation, operand-support, and declared-availability faults | Implemented as an exploratory full-corpus property run; not a performance benchmark |
| Gold-hidden generation pilot | FinQA public test | Same generated candidate scored before and after deterministic validation, with answer accuracy, coverage, wrong-answer blocking, false refusal, and evidence-ID precision/recall | Implemented on 40 report-disjoint, single-call cases; public and non-locked, with a positive exploratory selective-precision signal |
| Long-document retrieval | UDA FinHybrid/TatHybrid | PDF parsing, retrieval Recall@k, all-required-evidence recall, answer accuracy, and retrieval-to-generation error attribution | Planned |
| Multi-table reasoning | MultiHiertt | Cross-table supporting-fact recall, operand recall, program execution, and answer accuracy | Planned |
| Natural insufficiency | MTRAG FiQA | Answerability, partially answerable and unanswerable behavior, false refusal, utility, and risk-coverage/AURC | Exploratory retrieval-rewrite smoke implemented; answerability and generation evaluation planned |
| Dynamic and false-premise QA | CRAG finance | Correct, missing, and incorrect answer utility under changing facts and false premises | Planned |
| Evaluator calibration | RAGTruth | Human-labelled hallucination precision, recall, FPR, and FNR for any semantic support judge | Planned |
| Open-ended report quality | ResearchRubrics, DRACO, and a new TRACE-specific case set | Accuracy, critical recall, completeness, objectivity, citation support, route, abstention, and valuation semantics | Planned; requires a new preregistered locked set |

### Exploratory MTRAG FiQA retrieval smoke

The literature and source boundary is registered as `L26` in the
[benchmark-evaluation literature register](../../references/benchmark-evaluation-literature.md).
This development-only smoke pinned IBM's official MTRAG repository at commit
`cc5b1d481b391181b89f7ced860308482e785463`. The checked-out repository uses
Apache-2.0, the paper is CC-BY-4.0, and the upstream FiQA corpus is separately
licensed CC-BY-SA-4.0; those scopes remain separate. No downloaded corpus,
SQLite index, prediction file, evaluator output, dependency, or other
temporary artifact is committed to TRACE.

The run indexed all 61,022 passages from the official passage-level FiQA JSONL
in SQLite FTS5 and ranked them with FTS5's lexical `bm25()` function. It
evaluated the same 180 public development queries twice, retrieving five
passages for each: once from `fiqa_lastturn.jsonl` and once from the official
precomputed Mixtral 8x7B rewrite in `fiqa_rewrite.jsonl`. Both outputs passed
MTRAG's official format checker and were scored by its official
`run_retrieval_eval.py` against `dev.tsv`.

| Query input | Recall@1 | Recall@3 | Recall@5 | nDCG@1 | nDCG@3 | nDCG@5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Last turn | 0.03630 | 0.07769 | 0.11287 | 0.08889 | 0.08087 | 0.09797 |
| Official rewrite | 0.04630 | 0.10065 | 0.14157 | 0.10556 | 0.10063 | 0.11956 |

At rank five, the rewrite rescued 19 queries for which the last-turn query
retrieved no relevant passage, while losing 8 queries for which the last-turn
query had retrieved one. This asymmetry supports testing adaptive expansion
rather than unconditional replacement, but it is a qrels-side diagnostic, not
a deployable routing policy.

The pinned evaluator still constructs the FiQA qrels path under
`human/retrieval_tasks_convid`, while the pinned repository stores it under
`mtrag-human/retrieval_tasks`. Reproduction therefore used a temporary
compatibility symlink outside TRACE; the official evaluator source was not
patched.

This smoke measures only whether a public conversational-finance query rewrite
can improve lexical retrieval on a fixed corpus. SQLite FTS5 is not an
official ELSER or BEIR reproduction, and the official rewrite was not produced
by TRACE. MTRAG FiQA also has no labels for company identity, cutoff
compliance, source authority, TRACE routes, evidence-ledger admission, or
valuation quality. The numbers therefore are not a direct score for the
current TRACE planner and cannot establish end-to-end TRACE superiority.

FinQA's public train, development, and test splits have all been inspected and
are usable only for exploratory development in this repository. They cannot be
relabelled as an unseen v2 locked test, and possible model-training
contamination is unknown. UDA's financial subsets derive from FinQA and
TAT-QA, so source and derived examples must be grouped rather than counted as
independent cases.

The FinQA property run uses gold programs and gold supporting-fact identifiers
to construct controlled mutations. A perfect controlled-fault rejection rate
is therefore a property-test result, not an estimate of natural error
prevalence, claim precision, retrieval quality, or end-to-end TRACE
superiority. The gold-hidden generation pilot removes those labels from model
input and reuses each exact candidate across control and validation decisions;
gold remains evaluation-side only.

The adopted gold-hidden pilot used one `gpt-5.5` candidate and one isolated
model call per case on 40 report-disjoint public-test cases. The prompt
prohibited tools; strict lifecycle validation of Codex CLI JSONL observed zero
non-message/reasoning items. Raw accepted-answer accuracy was `0.500000` at
`1.000000` coverage. Deterministic validation produced `0.593750` accuracy at
`0.800000` coverage, blocking 7 of 20 wrong answers and rejecting 1 of 20
correct answers. A paired 10,000-resample bootstrap over the 40 generation
calls gave `[0.018939, 0.185714]` for the accepted-answer-accuracy delta
(`0.093750`).

This is positive exploratory evidence for selective precision on the stored
candidate distribution, not an end-to-end or total-utility result. Total
correct-answer rate changed by `-0.025000`, with interval `[-0.075000, 0]`.
The gate's provenance check is deterministic literal-input overlap, not
semantic entailment. Its surviving errors show that internal program
consistency cannot substitute for question-to-program semantic validation;
its false rejection shows that literal matching cannot safely stand alone
when source wording or representation differs. Stored candidates rescore
byte-for-byte through the dedicated CLI path, but the hosted model alias is
not an immutable snapshot and candidate regeneration is not byte-repeatable.

## Minimum implementation sequence

1. Build and human-validate the final-report claim extractor.
2. Define the reference-inventory and materiality annotation schema.
3. Implement deterministic entity, temporal, numeric, citation, and
   calculation validators.
4. Implement blinded semantic adjudication with a human calibration set.
5. Implement Direct LLM, Structured baseline, TRACE Full, and the three
   single-component ablations under one resource contract.
6. Pilot only on development cases and run power analysis.
7. Create, preregister, and freeze a new locked set.
8. Run the new locked partition once and preserve all failures and
   disagreements.
