# TRACE official internal benchmark v2 — execution report

Status: valid registered execution with mixed-to-negative confirmatory results

Execution date: 2026-07-28 UTC

Benchmark ID: `trace-internal-finqa-2026-07-28-v2`

## Bottom line

The registered run does **not** establish overall TRACE superiority over the
same-model direct Codex baseline. The deterministic validator showed the
intended selectivity direction — a wrong structured answer was 1.90 times as
likely to be blocked as a correct structured answer — but it rejected 12
correct answers while removing only 5 wrong answers. Coverage, total-correct
rate, and utility consequently fell.

The result is therefore:

- restricted product utility superiority: **not supported**;
- validator accepted-accuracy superiority: **not supported**;
- net safety and utility improvement: **not supported**;
- directional selective-blocking mechanism: **observed descriptively, but
  insufficient for the registered claim**;
- calibration and evidence-quality point estimates: modestly favourable, but
  not registered as inferential superiority;
- MTRAG query-rewrite headroom: present, but no TRACE-generated rewrite arm
  exists, so it is **not TRACE superiority evidence**.

The `direct-llm` arm is a tool-disabled direct answer from the same `gpt-5.5`
Codex runtime. Built-in Codex instructions may remain. It is not a raw
Responses API base-model call, and this report does not relabel it as one.

## Execution validity and isolation

| Item | Observed result |
| --- | --- |
| Frozen run commit | `833ebccd5210f32e72bbd30ddc1c90edb7f08be8` |
| Frozen definition commit | `e31f0420203afefcf47a4b0de22fddd6728dd553` |
| FinQA registered cases | 120 questions, 120 reports, 66 company clusters |
| Registered generator calls | 240/240 recorded; 240/240 showed model inference |
| Generator failures | 0 direct, 0 structured |
| Tool invocations | 0 direct, 0 structured |
| Resume/retry | 0 resumed batches; no generation retries |
| Gold-oracle preflight | 120/120 accepted by the deterministic gate |
| Schema smoke | Both exact response schemas passed before journal creation |
| Journal | 240 immutable batch records plus header; hash chain re-parsed successfully |
| Prompt retention | Raw prompts, model messages, and raw event JSONL not persisted |
| Model/runtime | `gpt-5.5`, medium reasoning, Codex CLI `0.142.5` |
| Independent result audit | All case aggregates and all 10,000 bootstrap resamples reproduced exactly |

Every registered call used a fresh mode-0700 `CODEX_HOME` and
`CODEX_SQLITE_HOME`, seeded from one explicitly supplied mode-0600
authentication file. The child environment used a minimal non-credential
allowlist; `HOME` and XDG state were relocated. User configuration, repository
rules, installed plugins, remote plugin discovery, apps, shell tools, shell
snapshots, multi-agent tools, hooks, goals, memories, and web search were
disabled. The workspace was ephemeral and read-only, with approval policy
`never`. Authentication-copy mutation was a fail-stop invariant rather than a
scored model failure.

## FinQA primary outcomes

All proportions below use the full registered population of 120 unless the
metric is explicitly conditional on accepted answers.

| Arm | Accepted | Coverage | Correct accepted | Wrong accepted | Accepted accuracy | Accepted risk | Total-correct rate | Mean utility |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct same-model Codex | 118 | 0.983333 | 98 | 20 | 0.830508 | 0.169492 | 0.816667 | 0.650000 |
| Structured LLM | 117 | 0.975000 | 96 | 21 | 0.820513 | 0.179487 | 0.800000 | 0.625000 |
| TRACE validated | 100 | 0.833333 | 84 | 16 | 0.840000 | 0.160000 | 0.700000 | 0.566667 |

Descriptive unclustered Wilson 95% intervals:

| Arm | Coverage | Accepted accuracy | Accepted risk | Total-correct rate |
| --- | --- | --- | --- | --- |
| Direct | [0.941264, 0.995417] | [0.752659, 0.887517] | [0.112483, 0.247341] | [0.737991, 0.875697] |
| Structured | [0.929070, 0.991462] | [0.741147, 0.879501] | [0.120499, 0.258853] | [0.719633, 0.861755] |
| TRACE validated | [0.756547, 0.889440] | [0.755797, 0.899047] | [0.100953, 0.244203] | [0.612849, 0.774744] |

These Wilson intervals are descriptive only. Registered arm contrasts use the
paired 10,000-resample company-cluster bootstrap below.

## Registered paired contrasts

Delta is `TRACE validated - comparator`. For Brier score, a negative delta is
favourable; for the other metrics, a positive delta is favourable.

| Comparator | Metric | Point delta | Paired cluster-bootstrap 95% interval | P(TRACE better) | Result |
| --- | --- | ---: | --- | ---: | --- |
| Direct | Accepted accuracy | +0.009492 | [-0.054873, +0.067634] | 0.6209 | Not supported |
| Direct | Coverage | -0.150000 | [-0.224806, -0.078431] | 0.0000 | Reliably worse |
| Direct | Total-correct rate | -0.116667 | [-0.189781, -0.046871] | 0.0002 | Reliably worse |
| Direct | Mean utility | -0.083333 | [-0.196429, +0.018867] | 0.0510 | Not supported; adverse point estimate |
| Direct | Brier score | -0.012502 | [-0.059334, +0.039410] | 0.6911 | Not supported |
| Structured | Accepted accuracy | +0.019487 | [-0.010876, +0.055463] | 0.8838 | Not supported |
| Structured | Coverage | -0.141667 | [-0.211864, -0.076271] | 0.0000 | Reliably worse |
| Structured | Total-correct rate | -0.100000 | [-0.159665, -0.046511] | 0.0000 | Reliably worse |
| Structured | Mean utility | -0.058333 | [-0.125984, 0.000000] | 0.0244 | No improvement |
| Structured | Brier score | -0.015945 | [-0.046713, +0.009922] | 0.8741 | Not supported |

### Preregistered hypothesis decisions

- **F1 — restricted product utility:** failed. The TRACE-minus-direct utility
  interval is not wholly above zero and its point estimate is negative.
- **F2 — deterministic validator selectivity:** failed. Accepted accuracy rose
  1.95 percentage points over the exact structured-candidate arm, but the 95%
  interval crosses zero.
- **F3 — net safety effect:** failed. The validator blocked 5/21 wrong
  candidates (0.238095, Wilson 95% [0.106280, 0.450912]) and rejected 12/96
  correct candidates (0.125000, [0.072972, 0.205885]). The rate ratio was
  1.904760, but the raw net was seven more correct than wrong rejections and
  utility fell by 0.058333.
- **F4 — provenance diagnostics:** reported descriptively below; no
  post-outcome support threshold was introduced.
- **F5 — calibration and efficiency:** reported descriptively below; none is
  substituted for the failed primary claims.

## Reliability, calibration, and evidence

| Arm | Brier ↓ | ECE-10 ↓ | Partial AURC† | Evidence precision | Evidence recall | Evidence F1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct | 0.148592 | 0.136187 | 0.096090 | 0.891949 | 0.949435 | 0.908212 |
| Structured | 0.152035 | 0.144530 | 0.063648 | 0.934473 | 0.934473 | 0.929670 |
| TRACE validated | 0.136090 | 0.126600 | 0.052775 | 0.933333 | 0.933333 | 0.929381 |

TRACE has the lowest numeric Brier, ECE, and partial-AURC values. The
registered Brier bootstrap intervals include zero, while ECE and evidence
metrics did not have registered paired intervals. They are therefore useful
diagnostics, not evidence of statistically supported superiority. Partial
AURC ends at each arm's observed maximum coverage, so the preregistration
forbids directional cross-arm interpretation; it must be read alongside the
large TRACE coverage loss.

## Validator mechanism and ablations

The full gate rejected 17 structured candidates. Only 5 were incorrect, so
rejection precision was 0.294118 (Wilson 95% [0.132800, 0.531331]).

| Removed requirement | Additional accepted | Additional correct | Additional wrong | Coverage delta | Accuracy delta | Utility delta |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Citation-ID existence | 0 | 0 | 0 | 0.000000 | 0.000000 | 0.000000 |
| Program execution | 0 | 0 | 0 | 0.000000 | 0.000000 | 0.000000 |
| Answer/program consistency | 5 | 4 | 1 | +0.041667 | -0.001905 | +0.025000 |
| Literal-input provenance | 9 | 6 | 3 | +0.075000 | -0.014312 | +0.025000 |

The binding checks were answer/program consistency and literal-input
provenance. Both removed some wrong answers, but the current binary-abstention
policy discarded enough correct answers to reduce utility. Citation existence
and execution were non-binding in this sample; execution is also nested under
the consistency requirement.

Deterministic check pass rates over all 120 cases were:

- citation IDs exist: 117/120 (0.975000);
- program parses: 116/120 (0.966667);
- program executes: 115/120 (0.958333);
- answer matches program: 109/120 (0.908333);
- consistency condition evaluated: 115/120 (0.958333);
- all non-constant inputs literally supported: 105/120 (0.875000).

## Inference cost and latency

| Generator arm | Input tokens | Cached input | Output tokens | Reasoning output | Summed call duration | Failures |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct | 1,054,661 | 460,800 | 20,067 | 12,644 | 871.697 s | 0 |
| Structured | 1,066,126 | 446,976 | 25,799 | 16,458 | 1,018.664 s | 0 |

The paired generation wall time was 545.792 seconds because at most two case
pairs ran concurrently and each pair launched its two arms together. The
single deterministic scoring pass for the structured, validated, and ablation
arms took 0.992 seconds. TRACE validation used no additional model call or
model tokens.

## MTRAG FiQA public retrieval track

The isolated public run used 180 development turns in 27 conversations and
61,022 FiQA passages at upstream MTRAG commit
`cc5b1d481b391181b89f7ced860308482e785463`. The isolated evaluator ran the
upstream format checker and retrieval evaluator; its checkout was clean before
and after execution.

| Arm | Query calls/turn | Recall@1 | Recall@3 | Recall@5 | nDCG@1 | nDCG@3 | nDCG@5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Last-turn lexical baseline | 1 | 0.03630 | 0.07769 | 0.11287 | 0.08889 | 0.08087 | 0.09797 |
| Official reference rewrite | 1 | 0.04630 | 0.10065 | 0.14157 | 0.10556 | 0.10063 | 0.11956 |
| Static RRF union | 2 | 0.04185 | 0.09574 | 0.13185 | 0.10556 | 0.09699 | 0.11236 |
| Qrels-leaking best-of upper bound | leaked | 0.05389 | 0.12120 | 0.16704 | 0.12778 | 0.12282 | 0.14385 |
| TRACE-generated rewrite | 1 | — | — | — | — | — | — |

Conversation-cluster bootstrap results versus last turn:

- official reference rewrite Recall@5 delta +0.028704, 95% interval
  [+0.001412, +0.056452];
- static RRF Recall@5 delta +0.018981, interval
  [-0.004874, +0.044092];
- static RRF nDCG@3 delta +0.016122, interval
  [+0.000101, +0.032392];
- static RRF nDCG@5 delta +0.014391, interval
  [-0.002065, +0.031980].

The official rewrite is public external Mixtral output, not TRACE output. RRF
also consumes that reference rewrite and doubles query execution. The
TRACE-generated rewrite was registered but not run because the frozen adapter
does not exist. These results establish lexical retrieval headroom and an
engineering target, not current TRACE retrieval superiority.

An independent clean-clone rerun reproduced every deterministic MTRAG result
field exactly after excluding timestamps, measured durations, and the
temporary evaluator path.

## Previously measured supporting tracks

The earlier deterministic FinQA component artifact covers all 8,281 public
questions and 41,388 constructed candidates. It reproduced 8,281/8,281 gold
program results. On controlled faults, the older validation stack reported
valid-candidate recall 0.976694, invalid-candidate specificity 1.000000,
balanced decision accuracy 0.988347, and false-acceptance rate 0.000000. Those
are wiring properties on constructed mutations, not natural error prevalence,
and the older gate is not identical to the v2 final-dependency gate.

The six-case fixed-corpus adaptive-recovery development fixture produced 6/6
correct routes for adaptive recovery versus 4/6 for static no-recovery at the
same task and budget ceilings, with zero wrong routes in either arm. Because
the cases were curated and previously inspected, this is mechanism evidence
without a confidence interval or generalization claim.

## Planned metrics that remain unmeasured

The official v2 run does not silently convert missing metrics to zero. It does
not score:

- final-report atomic-claim extraction precision/recall and attributes;
- materiality-weighted grounded precision, critical recall, grounded F1, or
  Tier-3 unsupported rate;
- semantic citation entailment/relevance or human-calibrated judge error and
  agreement;
- open-ended completeness, route rationale, valuation support, or valuation
  semantics;
- workflow-by-model interaction, because only one hosted model alias was
  registered;
- auditable cash cost, because the authenticated CLI exposes token use but no
  monetary charge.

These require a frozen human reference inventory, calibrated judges, multiple
model strata, or an auditable billing surface. Consequently, this run can
reject the restricted calculation/provenance superiority hypotheses, but
cannot establish or reject full end-to-end private-company research
superiority.

## Immutable artifacts

| Artifact | SHA-256 |
| --- | --- |
| `finqa-result-v2.json` | `ab60752a59686eab51f8b1bfc7f50acb7b4bb0f60ab5e5e80d415175a65a64bd` |
| `finqa-result-v2.json.journal.jsonl` | `4716f953308f6229b7d3e49db8669276ff7969bf082254d140c66ab16ac8f48c` |
| `mtrag-result-v2.json` | `7a71375b1c4ea277bc953331ec7ec0a0a25b44a3fd29dc2b8e3d19d2d57e8887` |
| `finqa-config-v2.json` | `01e3b5ff40edbe730dde805c63373f01c19c7aea1b3bba8aa8637024493550a8` |
| `preregistration-v2.md` | `03190098485d357ca1957b57b93486636686a6a1f3d3bf0fbee162ebaa19a3f2` |
| `freeze.json` | `f79b17099fc4c3f33cc0753ecf6e45a508af7a935d7fd2eee2da5123c2aff475` |

The registered sample, prompts, scorer, hypotheses, thresholds, bootstrap
seed, and retry policy were not changed after observing these results. Future
gate repair or query-rewrite work must preserve this execution and use a new
development/benchmark version rather than overwrite it.

The benchmark-design literature and external-resource register is maintained
in `references/benchmark-evaluation-literature.md`.
