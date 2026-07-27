# TRACE Internal Benchmark Change Control

## 2026-07-26 - Manifest lock

- Lock ID: `trace-internal-benchmark-lock-2026-07-26-v1`
- Manifest: `eval/benchmark-manifest.json`
- Status: frozen for internal product-validation benchmarking.
- Purpose: lock case membership, partitions, data tiers, outcome-context labels, valuation-error eligibility, and source-audit policy before benchmark scoring begins.
- Authority boundary: this is an internal benchmark lock only. Official contest rules and runtime constraints have not been supplied, so this record does not claim official contest compliance, contest readiness, benchmark superiority, investment advice, or appraisal status.
- Case set: one non-scored Revolut demo case plus exactly 12 scored cases split into six development and six locked-test cases.
- Coverage: four rich, four medium, and four sparse scored cases across financial services, software/SaaS, and biotech rNPV routes.
- Source policy: raw PDFs, cached source documents, secrets, and scratch downloads stay out of Git. Commit only URLs, retrieval metadata, hashes when available, and short excerpts unless redistribution rights are explicitly established.
- Score inspection statement: no benchmark scores, per-case benchmark outputs, aggregate benchmark results, or score-informed code changes had been generated or inspected before this lock event.

## 2026-07-26 - Pre-run Zopa source correction

- Trigger: manual source audit after locked-test fixture creation and before any benchmark runner or scorer existed.
- Case: `test-fintech-zopa-2025`.
- Change: replaced a Research Tree republication with Zopa's directly linked H1 2025 PDF, corrected the publication date from 2025-09-02 to 2025-09-01, and classified the company-issued unaudited update as `company-primary` rather than `regulatory-filing`.
- Expected effect: prevent source-quality overstatement while leaving the observed facts, measurement cutoff, case membership, partition, tier, route label, outcome label, and valuation-error eligibility unchanged.
- Score inspection statement: no benchmark scores or runner outputs existed or were inspected.

## 2026-07-26 - Development benchmark run

- Run ID: `run-5c191b9ced89d3c9`
- Partition: `development`
- Runner selection: `all` (`baseline-a`, `baseline-b`, `trace-full`)
- Command: `npm run trace -- benchmark --partition development --runner all --out eval/benchmark/runs`
- Manifest hash: `sha256:b2ef8a7504b7747286aa24daec1f571bef9d531920a797eb83ac2f8dff0943ca`
- Development evidence fixture tree hash: `sha256:ace8ce03fd082cb02864b4a31c89e230e48018e36ce4450087c1d78ea0ae9cfa`
- Development annotation tree hash: `sha256:73344856d3c6cd0b1001e6750506906accebe1b1c8e83e6530b17874c3d58371`
- Benchmark runner/scorer/config tree hash: `sha256:7747e732d45b48254c582fe61a287dc764318b9cf3b4d7db92579e6e0056a0e6`
- Development artifact tree hash: `sha256:f50991da63ef3f362c47f7760acbcae6711585815653898ddf521b3c6d2de651`
- Artifacts: 18 runner/case artifact directories, each with raw runner output, normalized scorer input, per-claim score, case score, failure record, and timing metadata, plus run-level aggregate JSON, CSV, and Markdown under `eval/benchmark/runs/development/run-5c191b9ced89d3c9/`.
- Failures: none. All 18 runner/case executions completed and all 18 failure-record files are empty arrays.
- Aggregate regeneration: regenerated development aggregate JSON, CSV, and Markdown from stored per-case scorer inputs and case scores; regenerated outputs matched the stored aggregate files.
- Development-result changes: no code, fixture, annotation, runner-config, scorer, scoring-weight, or aggregate-format changes were made because of development results.
- Locked-test boundary: the locked-test partition was not run and no locked-test run artifacts were created.

## 2026-07-26 - Development-informed generalization adjustment

- Trigger: review of development run `run-5c191b9ced89d3c9` showed that TRACE Full selected the correct route for only one of six development cases. The failures were caused by general routing gaps: plural clinical and therapeutics terms were not matched, collaboration and developer-tool software language was too narrow, and partner-bank financial technology without deposit-balance evidence could not pass the financial-services gate.
- Scope: expanded company-agnostic financial-services, software/SaaS, and biotech routing vocabulary; allowed one specific sector record to select a specialized route when the overall sufficiency gate passes; prioritized a supported sector route over an equally scored transaction-context route; and allowed regulated financial activity plus operating metrics to satisfy the financial-services critical-evidence gate.
- Valuation abstention scope: separated headline, enterprise-value, total-equity-value, and security-level abstention reasons. Added route-specific enterprise-value reasons, explicit post-cutoff pricing/transaction reasons, and a single stable `missing-security-rights-and-cap-table` reason with eligible evidence citations.
- Tests: added neutral synthetic routing and valuation cases. No company names or locked-test expected outputs were encoded in runtime rules.
- Reference artifact: regenerated the non-scored Revolut first-slice artifacts because the stable security-level abstention reason changed. Its financial-services route, USD 75 billion headline calibration, and enterprise/security valuation separation remain intact.
- Development-only verification: a scratch TRACE Full run outside the repository (`dev-routing-check-v1`) completed all six development cases with no failures. Aggregate route accuracy changed from `0.444444` to `0.925926`, abstention behavior from `0.5` to `1`, completeness from `0.854167` to `0.895833`, and evidence-supported claim precision remained `0.303571`.
- Scoring integrity: the manifest, development fixtures, annotations, baseline runners, scorer, scoring weights, and aggregate format were not changed. The unchanged primary metric is recorded rather than optimized away.
- Locked-test boundary: the locked-test partition was not run, no locked-test output or score was inspected, and no locked-test run artifacts were created.

## 2026-07-26 - Post-adjustment development benchmark run

- Run ID: `run-dev-generalization-v1`
- Implementation commit: `e2b464e` (`Generalize routing from development benchmark`)
- Partition: `development`
- Runner selection: `all` (`baseline-a`, `baseline-b`, `trace-full`)
- Command: `npm run trace -- benchmark --partition development --runner all --out eval/benchmark/runs --run-id run-dev-generalization-v1`
- Manifest hash: `sha256:b2ef8a7504b7747286aa24daec1f571bef9d531920a797eb83ac2f8dff0943ca`
- Development evidence fixture tree hash: `sha256:ace8ce03fd082cb02864b4a31c89e230e48018e36ce4450087c1d78ea0ae9cfa`
- Development annotation tree hash: `sha256:73344856d3c6cd0b1001e6750506906accebe1b1c8e83e6530b17874c3d58371`
- Development artifact tree hash: `sha256:fdbae566a74a9c19fececc7ff4e7ab769d7c3257b2713b54d00eaaa7ce7a4200`
- Artifacts: 18 runner/case artifact directories and aggregate JSON, CSV, and Markdown under `eval/benchmark/runs/development/run-dev-generalization-v1/`.
- Failures: none. All 18 runner/case executions completed and all 18 failure-record files are empty arrays.
- TRACE Full result: evidence-supported claim precision `0.303571`, route accuracy `0.925926`, abstention behavior `1`, completeness `0.895833`, valuation separation `1`, and completion status `1`.
- Baseline comparison: both baselines retained evidence-supported claim precision `0.303571`; both scored `0` for route accuracy and abstention behavior. Baseline A completeness was `0.75`; Baseline B completeness was `0.708333`.
- Interpretation: the development-informed change fixed the observed routing and abstention defects without changing the locked manifest, fixtures, annotations, scorer, weights, or primary claim-precision result. It does not establish benchmark superiority because the frozen primary metric remains tied.
- Locked-test boundary: the locked-test partition was not run, no locked-test output or score was inspected, and no locked-test run artifacts were created.

## 2026-07-26 - Code/config/fixture freeze

- Freeze ID: `trace-internal-benchmark-freeze-2026-07-26-v1`
- Freeze record: `eval/benchmark/freeze.json`
- Manifest lock ID: `trace-internal-benchmark-lock-2026-07-26-v1`
- Development run ID: `run-dev-generalization-v1`
- Basis commit before this unit: `58aeb43` (`Record post-adjustment development benchmark`)
- Manifest hash: `sha256:b2ef8a7504b7747286aa24daec1f571bef9d531920a797eb83ac2f8dff0943ca`
- Benchmark source/config hash: `sha256:429d7ea8a7d07777674144366dccfe1f8f91017f8057148730afcadac342e84a`
- Development evidence fixture hash: `sha256:bd47e49b2ca43e30a4e6072231b2fe3318fd3db9b80ac15b61980c65383f9332`
- Locked-test evidence fixture hash: `sha256:8da7eb38bcc0d1be30a3dc1c36ec7c9f479410de8d80ce5349700c1d559a9250`
- Development annotation hash: `sha256:f343e40f1451bffde02edffe9dbc4c44e8929b07a83fb362d38a18b9c15c93cc`
- Locked-test annotation hash: `sha256:30d0faec65caefe5ef4df514ae3ea382a07e0c8c2dd63fdfad75e9de9da0edbf`
- Development artifact hash: `sha256:e4f6ff794c43314293f783ea9c2002f1d7fdc1937298858db8585e1ca884494b`
- Command template: `npm run trace -- benchmark --partition locked-test --runner all --out eval/benchmark/runs --run-id <locked-test-run-id> --freeze eval/benchmark/freeze.json`
- Validation helper: `npm run trace -- validate-benchmark-freeze --freeze eval/benchmark/freeze.json`
- No-tuning boundary: after this freeze, locked-test results may not drive source, fixture, scoring, config, or weight changes. Any run made with mismatched frozen hashes must be explicitly exploratory and marked non-authoritative.
- Locked-test boundary: the locked-test partition was not run, no locked-test output or score was inspected, and no locked-test run artifacts were created.

## 2026-07-26 - Locked-test benchmark run

- Run ID: `run-locked-test-v1`
- Freeze ID: `trace-internal-benchmark-freeze-2026-07-26-v1`
- Basis commit before this unit: `da7752b` (`Record benchmark freeze unit completion`)
- Partition: `locked-test`
- Runner selection: `all` (`baseline-a`, `baseline-b`, `trace-full`)
- Command: `npm run trace -- benchmark --partition locked-test --runner all --out eval/benchmark/runs --run-id run-locked-test-v1 --freeze eval/benchmark/freeze.json`
- Freeze validation: authoritative validation passed before runner execution and inside the locked-test command. Manifest, benchmark source/config, development fixtures, locked-test fixtures, development annotations, locked-test annotations, and frozen development artifacts matched `eval/benchmark/freeze.json`.
- Frozen manifest hash: `sha256:b2ef8a7504b7747286aa24daec1f571bef9d531920a797eb83ac2f8dff0943ca`
- Frozen benchmark source/config hash: `sha256:429d7ea8a7d07777674144366dccfe1f8f91017f8057148730afcadac342e84a`
- Frozen locked-test evidence fixture hash: `sha256:8da7eb38bcc0d1be30a3dc1c36ec7c9f479410de8d80ce5349700c1d559a9250`
- Frozen locked-test annotation hash: `sha256:30d0faec65caefe5ef4df514ae3ea382a07e0c8c2dd63fdfad75e9de9da0edbf`
- Locked-test artifact tree hash: `sha256:fe6aa885a991ae69877c9d3e2368b72827ee1f27cdc8974933e5ff1e0e9d30b6`
- Artifacts: 18 runner/case artifact directories and aggregate JSON, CSV, and Markdown under `eval/benchmark/runs/locked-test/run-locked-test-v1/`.
- Persisted fields: every runner/case directory contains raw runner output JSON and Markdown, normalized scorer input, per-claim score, case score, failure record, and timing metadata.
- Failures and retries: none. All 18 runner/case executions completed, all 18 failure-record files are empty arrays, and no retry was performed.
- Aggregate regeneration: regenerated locked-test aggregate JSON, CSV, and Markdown from stored locked-test normalized scorer inputs and case scores; regenerated outputs matched the stored aggregate files.
- Overall locked-test result: evidence-supported claim precision `0.283019`, citation validity `0.283019`, source quality `0.816981`, route accuracy `0.219136`, abstention behavior `0.236111`, valuation separation `1`, historical valuation error `0`, completeness `0.798611`, completion status `1`, duration `1`, and failure-record score `1`. Reproducibility is skipped because no repeated locked-test runner/case outputs are allowed for this once-only run.
- TRACE Full runner result: evidence-supported claim precision `0.283019`, route accuracy `0.657407`, abstention behavior `0.708333`, completeness `0.916667`, valuation separation `1`, and completion status `1`.
- No-tuning statement: this locked-test partition was run once after the freeze. No source, fixture, annotation, runner behavior, scoring config, scoring weight, manifest membership, or aggregate format was changed after inspecting locked-test results.

## 2026-07-28 - v2 public-data exploratory development

- Branch: `codex/benchmark-v2-public-data`, based on commit `d15124e`.
- Scope: new public-data tooling under `src/benchmark/finqa/` and
  `eval/public-datasets/finqa/`; the frozen v1 manifest, fixtures,
  annotations, scoring code, weights, freeze record, and authoritative
  artifacts were not rewritten.
- Freeze boundary: current source development intentionally differs from the
  v1 `benchmarkSourceAndConfig` hash. Authoritative v1 freeze validation must
  reject this tree; exploratory validation reports only that source/config
  mismatch. The authoritative v1 state remains reproducible from its recorded
  release history, not by relabelling this branch as frozen v1.
- Dataset: public FinQA repository commit
  `0f16e2867befa6840783e58be38c9efb9229d742`; train, development, and test
  files are pinned by SHA-256. Raw dataset bytes remain under ignored `tmp/`
  and are not committed.
- Dataset use: all public FinQA splits have been inspected and are development
  data. No FinQA result on this branch is an unseen locked-test estimate, and
  possible hosted-model training contamination is unknown.
- Full-corpus property run: 8,281 questions from 2,789 reports; 8,281 gold
  programs reproduced their gold execution result. Controlled mutations are
  construction invariants and measure validator wiring only, not natural
  error prevalence, claim precision, or end-to-end TRACE superiority. A repeat
  run matched byte-for-byte at
  `sha256:b939cdc204f70a406286d6ca48c7f5542737a25cd48e0184b1d3ab3846c6d9d2`.
- Raw-evidence finding: without `gold_inds`, `tfidftopn`, or `model_input`
  augmentation, 8,088 of 8,281 gold cases (`0.976694`) passed the strict raw
  citation-plus-literal-support contract. The 193 rejections are preserved;
  FinQA gold table evidence can serialize combined or transformed facts that
  do not map one-to-one to raw table rows.
- Pre-adoption audit: earlier uncommitted pilot attempts were discarded after
  independent review found question-first sampling, a citation check that
  could pass on question-only operands plus one coincidental cited number, and
  four generation clusters for 40 cases. Those attempts are not reported as
  results. The adopted v2 artifact uses report-first sampling, requires every
  non-constant program input to occur literally in cited evidence, validates
  event order fail-closed, and isolates every case in its own generation call.
- Gold-hidden generation command:
  `npm run trace -- benchmark-finqa-llm --dataset /tmp/trace-finqa --manifest eval/public-datasets/finqa/manifest.json --out eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json --model gpt-5.5 --sample-size 40 --batch-size 1 --codex-binary /opt/homebrew/bin/codex`.
- Generator boundary: Codex CLI `0.142.5`, model `gpt-5.5`, 40 isolated
  prompt-only calls, and 40 public-test questions from 40 distinct reports.
  Reports are selected by stable hash before one stable-hash case is selected
  within each report. Gold answers, programs, and evidence labels were not
  included in model input. The prompt prohibited tools and the subprocess used
  read-only sandboxing; a strict event lifecycle parser rejected unknown,
  incomplete, out-of-order, error, and non-message/reasoning item traces.
  All 40 calls passed with zero prohibited items. Raw event traces are not
  retained; per-call trace hashes and event counts are.
- Generation reproducibility boundary: the prompt version and generated
  candidates are preserved, but `gpt-5.5` is a hosted alias rather than an
  immutable model snapshot. Candidate regeneration is not byte-repeatable;
  the dedicated rescore command reproduced the stored artifact byte-for-byte
  with result
  `sha256:93bc19d01eb018fa50dcae7e3f17c46147e9ef6af650adc37e0ede539130401d`.
- Paired candidate policy: the exact candidate set
  `sha256:b83d0ba89eeebf6d1147ad6def4bf7b053dbec3222ca721c881db1cbc4b09e24`
  was reused for both raw and validated decisions. This isolates the
  deterministic validation decision on those candidates from a second LLM
  sample.
- Natural generation result: the raw generator accepted all 40 candidates,
  with 20 correct and 20 incorrect (`0.500000` accepted-answer accuracy).
  Validation accepted 32, with 19 correct and 13 incorrect (`0.593750`
  accuracy, `0.800000` coverage). It blocked 7/20 wrong answers (`0.350000`)
  and rejected 1/20 correct answers (`0.050000`), for an accuracy delta of
  `0.093750`, coverage delta of `-0.200000`, and
  total-correct-answer-rate delta of `-0.025000`.
- Uncertainty: a deterministic paired generation-call cluster bootstrap with
  10,000 resamples and 40 clusters gave a 95% interval of
  `[0.018939, 0.185714]` for accepted-answer-accuracy delta,
  `[-0.325000, -0.075000]` for coverage delta, and `[-0.075000, 0]` for
  total-correct-answer-rate delta. Numeric intervals are suppressed in code
  when fewer than 20 generation clusters are available.
- Evidence-ID diagnostic: macro precision `0.893750`, recall `0.918750`, and
  F1 `0.894583`. FinQA's combined/transformed gold evidence serialization
  limits literal ID comparability, so this remains secondary.
- Interpretation: this is positive exploratory evidence that the deterministic
  gate improves selective answer precision for this stored candidate
  distribution. It is not evidence of higher total correct-answer utility,
  live retrieval quality, semantic citation entailment, long-form report
  quality, routing, valuation, or end-to-end TRACE superiority. Surviving
  errors show that internally consistent programs can still misunderstand a
  question; the one false refusal shows that literal provenance can fail when
  a source expresses an input differently. This public sample cannot become a
  new locked test.
