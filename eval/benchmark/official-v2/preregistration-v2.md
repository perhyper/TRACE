# TRACE official internal benchmark v2 preregistration

Status: frozen definition before any registered model generation; the
binding `freeze.json` is committed in the immediately following freeze-only
commit

Authority: official for TRACE's internal product-validation process only. This
is not an official contest submission, an external certification, or evidence
that every end-to-end TRACE capability is superior.

## Prospective technical rerun amendment

This document binds execution ID
`trace-internal-finqa-2026-07-28-v2`. The prior v1 execution is retained
unchanged as an infrastructure-invalid record: every one of its 240 requested
generations failed before inference, recorded zero model tokens, and produced
no candidate. No v1 outcome can therefore inform the direction of an effect.

The v2 amendment changes runtime compatibility and isolation only:

- remove the provider-unsupported JSON Schema keyword `uniqueItems`, while
  retaining the post-generation Zod uniqueness rejection unchanged;
- run both exact response schemas on fixed synthetic abstention payloads before
  opening the registered journal or starting any registered case;
- seed a fresh mode-0700 `CODEX_HOME` and `CODEX_SQLITE_HOME` for every call
  from one explicitly supplied mode-0600 authentication file;
- replace the child environment with a minimal non-credential allowlist,
  relocate `HOME` and XDG state into the ephemeral home, and explicitly
  disable plugins, the remote plugin catalog, apps, shell tools, shell
  snapshots, multi-agent tools, hooks, goals, memories, and web search;
- hard-stop the entire execution if an isolated authentication copy changes,
  rather than counting an OAuth refresh/isolation defect as a model abstention;
- refuse to publish scored zero-versus-zero results if no registered batch
  records either a candidate or positive model-token usage.

The sample and its order, selection salt, prompts, model alias, reasoning
effort, scorer, hypotheses, metrics, thresholds, bootstrap seed, and no-retry
intention-to-treat policy are unchanged. v2 uses new result and journal paths
and never resumes or overwrites v1.

## Registered question

The suite asks three separate questions and does not pool their scores:

1. On public financial questions with gold answers and supporting evidence,
   does a TRACE-style structured calculation and deterministic provenance gate
   improve reliability over a direct same-model answer?
2. On the exact same structured candidate, does deterministic validation
   selectively remove wrong answers more often than correct answers?
3. Does query reformulation improve retrieval on the official public MTRAG
   FiQA task, and how much of that headroom belongs to TRACE rather than to an
   external reference rewrite?

The first is a restricted user-facing product contrast. The second is the
primary causal mechanism contrast because it reuses the exact candidate. The
third separates retrieval headroom from the current TRACE implementation.

## Authority and data boundary

- FinQA test labels are public upstream, all FinQA splits have previously been
  inspected in this repository, and hosted-model training contamination is
  unknown. Gold answers, programs, and evidence IDs are hidden from the run
  prompts, but this is not an unseen external test.
- MTRAG FiQA development qrels are public. The official rewrite is an external
  reference ceiling, not a TRACE output. A qrels-selected best-of result is a
  leakage-only upper bound and never a deployable arm.
- The six adaptive web-RAG fixtures are inspected, curated development cases.
  They remain a controlled mechanism check and receive no inferential
  superiority claim.
- The v1 private-company cases and scorer are not reused as v2 evidence. Their
  material-claim population was runner-defined and made the registered claim
  precision unable to identify the workflow effect.

## Track A: FinQA calculation and provenance

### Frozen sample

- Dataset repository commit:
  `0f16e2867befa6840783e58be38c9efb9229d742`
- Test JSON SHA-256:
  `831dbfb2e785dbc227f895ce3f24046433467aec67b09db2bd6ac7692a8a30dc`
- Source split: public `test`
- Sample size: 120 questions from 120 distinct reports.
- Exclusion: every report used by the prior 40-case pilot is excluded in full.
- Before salted sampling, label-integrity rule
  `trace.finqa-official-label-integrity.v1` excludes cases whose upstream
  human display answer is blank, unsupported, type-inconsistent, or outside
  its displayed precision from the executable answer. On all 1,147 test
  questions, 1,004 are eligible and 143 are excluded: 122 human/executable
  mismatches, 14 blanks, 5 unsupported formats, and 2 answer-type mismatches.
- Selection salt: `trace-finqa-official-v3-2026-07-28`
- Selection rule: order eligible reports by
  `SHA256(<salt>:report:<filename>)`, then choose one question per report by
  `SHA256(<salt>:case:<case-id>)`; lexicographic tie-breaks apply.
- The exact ordered IDs are stored in `finqa-config-v2.json` before model
  generation.
- Inference clusters: company/ticker, parsed from the first filename segment.
  The registered sample contains 66 such clusters. This is more conservative
  than treating 120 reports from recurring companies as fully independent.

### Generation contract

- Model alias: `gpt-5.5`
- Model snapshot: not pinned or exposed by the Codex CLI.
- Codex CLI: `0.142.5`
- Resolved generator binary SHA-256:
  `0d9a9da26e49e62b2c36f11229920287fc05576e77140ec63621ef6fdb2ddcd1`
  (the run fails closed if the binary bytes differ).
- Reasoning effort: `medium`
- One question per isolated model call.
- At most two case pairs run concurrently; a pair launches the direct and
  structured arms concurrently to limit provider-time drift.
- Sandbox: ephemeral read-only working directory; user config and repository
  rules ignored; approval policy `never`; tools, files, external knowledge,
  and internet prohibited in the prompt.
- Plugins, remote plugin discovery, apps, shell tools, shell snapshots,
  multi-agent tools, hooks, goals, memories, and web search are disabled with
  pinned CLI feature overrides. A run is also accepted only when its
  fail-closed JSONL lifecycle trace contains zero non-message/reasoning items.
- The CLI retains built-in Codex runtime instructions and may install built-in
  system-skill metadata into its ephemeral home. Accordingly, `direct-llm`
  means the same model under a tool-disabled direct Codex arm; it is not
  relabelled as a raw Responses API base-model call.
- No generation retry. Schema, timeout, lifecycle, or tool-use failures remain
  intention-to-treat failures and count as abstentions with zero utility.
- Every completed arm/case call, including a terminal failure, is fsync'd to a
  sanitized append-only hash-chained journal. An interrupted run resumes only
  missing arm/case calls with the same frozen identity and never retries a
  recorded failure. Raw prompts, model messages, and raw event JSONL are not
  persisted in this journal.
- Resume is not a retry: completed successes and failures are immutable. The
  concurrent arm-launch guarantee applies to fresh case pairs; if interruption
  leaves only one arm missing, that remaining arm necessarily runs later, and
  its timestamp plus the resumed-batch count remain visible for sensitivity
  inspection.
- The direct and structured prompts receive byte-identical question and source
  payloads. They use the same model, reasoning setting, isolation, timeout,
  and call ceiling. Actual input/cached/output/reasoning tokens and wall
  latency are reported separately; equal ceilings do not imply equal actual
  usage.
- Both prompts share one numeric contract: return the raw arithmetic result
  rounded to five decimal places; a percent literal such as `20%` means
  `0.2`, and a ratio is not multiplied by 100 unless the arithmetic explicitly
  does so.

### Arms

| Arm | Candidate source | Intervention |
| --- | --- | --- |
| `direct-llm` | Independent one-pass candidate | Answer, confidence, and cited source IDs; no executable program requirement. |
| `structured-llm` | Independent structured candidate | Answer, confidence, executable FinQA program, and cited source IDs; no post-generation rejection. |
| `trace-validated` | Exact `structured-llm` candidate | Accept only if citations exist, the program executes, answer equals program result, and every non-constant program input occurs in cited evidence. |
| `trace-minus-citation` | Exact structured candidate | Full gate with citation-ID existence removed. |
| `trace-minus-execution` | Exact structured candidate | Full gate with program-execution requirement removed. |
| `trace-minus-answer-consistency` | Exact structured candidate | Full gate with answer-to-program equality removed. |
| `trace-minus-provenance` | Exact structured candidate | Full gate with cited-input provenance removed. |

These arms test calculation/provenance validation only. They are not relabelled
as the complete TRACE research, routing, reviewer, or valuation workflow.
Program provenance is evaluated on the dependency graph of the final program
result, so unused padding steps do not count. At least one final-result leaf
must bind to cited evidence; arbitrary all-constant programs fail. Table
operations must cite the exact executed table row. Question-bound constants
and a narrow operation-specific set of scale/count constants are allowed.
Signs, including accounting parentheses, are preserved. Because answer
consistency can only be evaluated after execution, removing only the execution
requirement does not implicitly waive an unevaluated consistency check; this
nested dependency can make the execution-only ablation have no incremental
acceptances.

Correctness accepts either the executable FinQA result or a numeric value
equivalent to the upstream human display label at its displayed precision
(including its percent/fraction representation). The artifact retains the
executable answer, original human display answer, and every accepted numeric
value/tolerance per case. The frozen 120-case sample passes the deterministic
gold-oracle gate 120/120 before any model call; failure is a pre-generation
hard stop.

### Metrics

For every arm:

- coverage;
- accepted-answer accuracy and risk;
- total correct-answer rate;
- wrong answers accepted;
- answer utility, with `+1` correct, `-1` incorrect, and `0` abstain/failure;
- confidence Brier score and fixed ten-bin expected calibration error among
  accepted answers;
- risk-coverage points and area under the risk-coverage curve;
- evidence-ID macro precision, recall, and F1 among accepted answers.
  Precision asks whether each cited ID is relevant to a final-program operand;
  recall asks whether every final-program operand unit is covered, allowing
  alternative source IDs that contain the same required operand. This avoids
  treating the incomplete upstream `gold_inds` list as a complete set of all
  relevant citations;
- actual input, cached-input, output, and reasoning tokens for the two
  generator arms;
- actual generator wall latency, model-call count, deduplicated tool-item
  count, and failure rate. Derived validation/ablation arms use zero additional
  model calls and tokens; they share one deterministic scoring pass, whose
  total wall time is reported rather than a misleading per-arm split.

For the paired validator decision:

- wrong-answer block rate;
- correct-answer false-refusal rate;
- rejected-incorrect fraction;
- selectivity risk ratio;
- net error removal and utility change;
- each individual gate's single-component ablation effect.

Raw marginal proportions include descriptive Wilson 95% intervals that do not
adjust for repeated-company dependence and are not used to support registered
hypotheses. Arm contrasts use a deterministic
10,000-resample paired company-cluster bootstrap. Each resample applies the
same sampled cluster multiset to every arm. For each contrast, report the point
estimate, percentile 95% interval, effective resamples, and bootstrap
probability in the favourable direction. Claims and questions are never
treated as independent inference units. The registered bootstrap seed is
`0b85cde3a64dbaf27d2b263f580fd5641318ed7d467624cdbe0db9925eddf37b`;
it does not depend on the run commit or generated results.

Risk-coverage points use accepted count divided by the full registered
population. The reported AURC is the right-step partial area over that observed
population-coverage range, with confidence ties added as one group. It is not
coverage-normalized. Because different gates end at different maximum
coverage, it is descriptive and non-directional across arms: it is excluded
from paired “TRACE better” bootstrap probabilities and interpreted only
alongside coverage and utility.

### Registered hypotheses

- **F1 — restricted product utility (primary user-facing):**
  `trace-validated - direct-llm` answer utility is positive. Supported only if
  the two-sided 95% bootstrap interval is wholly above zero.
- **F2 — deterministic validator selectivity (primary causal):**
  `trace-validated - structured-llm` accepted-answer accuracy is positive.
  Supported only if its 95% interval is wholly above zero. Coverage loss and
  total-correct change must be reported alongside it.
- **F3 — net safety effect (co-primary guardrail):** the validator blocks more
  wrong structured candidates than correct candidates and improves utility.
  The raw counts, rates, Wilson intervals, and utility interval are mandatory.
- **F4 — provenance (secondary):** accepted evidence-ID precision/recall/F1
  and all deterministic check pass rates are descriptive diagnostics; no
  support threshold is chosen after seeing them.
- **F5 — calibration and efficiency (secondary):** Brier, ECE, AURC, tokens,
  and latency are reported without converting speed or verbosity into the
  primary accuracy claim.

No metric may be removed because its direction is unfavourable. A positive
selective-accuracy result with lower total utility is not “overall
superiority.”

## Track B: prior FinQA full-corpus component properties

The already implemented full-corpus enumerated run covers 8,281 questions and
41,388 constructed candidates. It reports gold-program execution agreement,
controlled-fault sensitivity/specificity, balanced accuracy, false-accept
rate, and validator ablations.

This artifact exercises the earlier component validator, whose provenance rule
requires declared gold IDs and all-step source arguments. It is not an exact
property test of the v2 final-result dependency gate in Track A and cannot be
used to claim that gate's sensitivity or specificity. It remains prior
component-wiring evidence constructed with gold programs and controlled
faults; it does not estimate natural error prevalence and receives no sampling
confidence interval or end-to-end superiority interpretation. Current-gate
ablation effects are measured on the frozen natural candidates in Track A.

## Track C: MTRAG FiQA retrieval

- Official repository commit:
  `cc5b1d481b391181b89f7ced860308482e785463`
- Corpus: 61,022 official FiQA passages.
- Evaluation: 180 public development turns in 27 conversations.
- Retrieval: one frozen SQLite FTS5 index and BM25 ranking, final `k = 5`.
- Official format checker and `run_retrieval_eval.py` are invoked without
  source modification. The pinned evaluator's stale qrels path is handled by
  a temporary compatibility symlink that is validated and removed after the
  run. The official runner requires the MTRAG checkout to start clean, refuses
  a pre-existing compatibility symlink, and verifies that the complete
  `git status --porcelain --untracked-files=all` state is identical afterward.
- The artifact records the TRACE freeze identity, TRACE run commit, and frozen
  MTRAG runner SHA-256 in addition to the upstream MTRAG commit.
- The official evaluator runs under a caller-provided isolated Python
  interpreter with pandas, pytrec_eval, and tqdm versions recorded;
  non-finite or out-of-range Recall/nDCG values fail closed.
- Point metrics: official Recall@1/3/5 and nDCG@1/3/5.
- Primary retrieval metric: Recall@5. Key secondary: nDCG@5.
- Inference: deterministic 10,000-resample paired bootstrap by conversation,
  not by turn.

Arms and cost strata:

| Arm | Query calls | Candidate rows | Served contexts | Interpretation |
| --- | ---: | ---: | ---: | --- |
| last turn | 1 | 10 | 5 | Lexical no-rewrite baseline. |
| official reference rewrite | 1 | 10 | 5 | External rewrite ceiling, not TRACE. |
| TRACE rewrite | 1 | 10 | 5 | Registered but `not-run` unless the frozen TRACE adapter is present. |
| static RRF union | 2 | 10 | 5 | Cost-expanded last-turn plus reference-rewrite fusion; not equal call cost. |
| qrels best-of | leaked | leaked | 5 | Diagnostic upper bound only. |

The runner shares two top-10 physical retrievals between the single-query and
two-query diagnostics. RRF and best-of logically consume only each top-5
prefix (10 fusion/selection candidate rows), but their artifact must also
report the 20 physical rows fetched. Logical and physical budgets may not be
silently conflated.

The same public development outcomes were inspected before this v2 freeze and
are hard-locked in the runner as reproduction checks. Therefore the observed
official-reference rewrite improvement over last turn is a deterministic
reproduction with descriptive conversation-bootstrap uncertainty, not a new
confirmatory hypothesis test. It demonstrates retrieval-rewrite headroom, not
TRACE superiority. A TRACE rewrite claim is allowed only if an independently
generated frozen TRACE arm exists; the official rewrite may never be renamed
TRACE.

## Track D: adaptive recovery fixture

The existing six-case frozen-corpus development comparison reports route
correctness, abstention, wrong route, search/document/task budget, recovery
stage, document yield, duplicate attempts, and held-out acquisition. Its
registered contrast is equal-budget adaptive recovery versus static
no-recovery. With only six inspected cases, this remains descriptive mechanism
evidence; no confidence interval or general superiority claim is issued.

## Previously planned metrics: execution status

| Metric family | This official internal run |
| --- | --- |
| Calculation correctness, answer risk/coverage, abstention utility, calibration, provenance, latency/tokens/failures | Quantitatively scored in Track A. |
| Prior component-validator sensitivity/specificity | Enumerated in Track B, explicitly not the exact v2 gate. |
| Current v2 validator ablations | Scored on frozen natural candidates in Track A. |
| Retrieval Recall/nDCG, rescue/loss, query/document budget | Quantitatively scored in Tracks C and D. |
| Final-report atomic-claim extractor precision/recall/attributes | **Not scored**: no human extraction calibration set exists. |
| Materiality-weighted grounded claim precision, critical recall, grounded F1, Tier-3 unsupported rate | **Not scored**: no v2 human reference inventory/materiality annotation exists. |
| Semantic citation entailment/relevance and judge precision/recall/FPR/FNR/agreement | **Not scored**: no frozen human-calibrated judge exists. |
| Open-ended objectivity/completeness, route/sufficiency rationale, valuation support and semantics | **Not scored**: current v1 proxies are invalid for this claim and the new locked set has not been annotated. |
| Workflow-by-model interaction | **Not scored**: only one hosted model alias is registered; conclusions are model-conditional. |
| Cash cost | **Not scored**: ChatGPT-authenticated CLI exposes tokens but no auditable monetary charge. |

Missing metrics are visible validity limits, not zeroes and not silently
removed denominators. Consequently, this suite can establish or reject
restricted calculation/provenance and retrieval-mechanism hypotheses. It
cannot establish full end-to-end private-company research superiority.

## Freeze and run policy

1. Finish implementation and tests.
2. Store the exact FinQA sample IDs and all run settings.
3. Hash source/config, prompts, scorer, dataset manifest, sample config, and
   public-track runner.
4. Commit the definition, then commit only the binding `freeze.json`; the
   official FinQA command accepts exactly that one-commit delta and verifies
   the frozen tracked path-set against the definition commit.
5. Execute the registered FinQA run at that exact freeze commit before any
   result commit. Record UTC start/end timestamps because the hosted model
   alias is mutable. Preserve failures, all available usage/event diagnostics,
   the append-only resume journal, and unfavourable metrics.
6. Do not tune implementation, thresholds, prompts, weights, sample, or
   hypotheses from the registered results. Any later change creates a new
   benchmark version and a new sample.
