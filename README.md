# TRACE

TRACE is an evidence-first agent for screening private companies. It resolves
the company and measurement date, records public evidence in a structured
ledger, chooses an analysis route from data sufficiency and company
characteristics, and produces a reviewable Markdown and JSON result.
The strict result remains a regression and audit surface. A separate active
answer always returns the best available supported, provisional, cohort, or
qualitative conclusion while retaining validation warnings.

The current local evaluation surface has two parts: a non-scored Revolut demo
slice and a frozen internal product-validation benchmark. The benchmark is an
internal engineering artifact, not an official contest submission or compliance
claim.

TRACE is decision support, not an appraisal or investment recommendation. A
reported transaction value is a calibration input and is not automatically a
fair-value conclusion.

## Status

- The product runtime now executes sector-specific valuation plug-ins for
  financial services, SaaS, marketplaces, biotech rNPV, asset-based
  businesses, recent transactions, and a general private-company fallback.
- Sparse inputs now hand off to a cutoff-aware cohort-prior engine. It
  classifies the working industry route and funding stage, prefers relevant
  peer/market valuation observations, falls back to versioned public aggregate
  anchors, and emits a deliberately wide headline-only range at low
  confidence.
- `trace research` runs a bounded, gap-driven acquisition loop over
  provenance-preserving HTTPS documents, SEC EDGAR company facts, and exact
  ClinicalTrials.gov studies, then recomputes routing, valuation, and review.
- Research policy and the first evaluation protocol are recorded under
  `references/` and `eval/`.
- The internal benchmark manifest is frozen as
  `trace-internal-benchmark-lock-2026-07-26-v1`: one non-scored Revolut demo
  case plus 12 scored cases split into six development and six locked-test
  cases.
- The authoritative locked-test artifact is
  `eval/benchmark/runs/locked-test/run-locked-test-v1/`. Locked-test results
  must not drive source, fixture, runner, scoring, weight, or manifest changes.
- The post-v1 metric diagnosis and proposed successor design are recorded in
  `eval/benchmark/v2-design-proposal.md`; its complete design literature
  register is `references/benchmark-evaluation-literature.md`.
- An exploratory public-data layer now pins FinQA by commit and checksum. It
  includes a full-corpus deterministic property run and a 40-report,
  gold-hidden, same-candidate LLM validation pilot. Neither is an unseen locked
  test or an end-to-end superiority result.
- Official contest rules have not been supplied. Contest-specific acceptance
  criteria remain explicitly `UNVERIFIED`.
- The public source remote is configured; no deployment is configured.
- Source PDFs, cached pages, secrets, scratch downloads, deployment files, and
  external-account artifacts must stay out of Git.

## Product Research Runtime

`trace analyze` evaluates an existing evidence bundle once. `trace research`
adds a bounded evidence-expansion phase before returning the final report:

```bash
npm run trace -- research \
  --input <evidence-bundle.json> \
  --plan <research-plan.json> \
  --out <output-directory>
```

Research plans use `trace.research-plan.v1`. Explicit sources remain
auditable, and bounded autonomous discovery is an opt-in plan capability.
TRACE never trains on a locked evaluation set. The implemented direct source
kinds are:

- `document-url`: an HTTPS HTML, JSON, text, or PDF source. Generic documents
  cannot self-assert audited, regulatory, government, legal-record, or
  market-data status.
- `sec-companyfacts`: cutoff-aware SEC XBRL facts. A descriptive SEC
  `userAgent` is required.
- `clinical-trial-by-nct`: one exact ClinicalTrials.gov API v2 study.

Set `autonomousWeb.provider` to `brave` to let missing-information gaps produce
bounded web discovery queries. The standalone CLI uses the environment
variable named by `apiKeyEnv` (default `BRAVE_SEARCH_API_KEY`). Codex's own web
tool is a host capability and is not automatically inherited by a local CLI
process, so the runtime uses an explicit provider adapter instead. Generated
queries, recovery lineage, and every discovery URL actually submitted to
document acquisition are logged and fed into later bounded recovery exclusion
lists. Search titles and snippets are discovery metadata only: TRACE must
reacquire a result URL through the pinned HTTPS document provider before any
clause can enter the evidence ledger.

Every source also has a `subjectRole` of `target`, `peer`, or `market`
(`target` by default). Target-role connectors fail closed when the SEC entity,
trial sponsor, or document identity does not match the resolved company.
Peer/market facts remain available as context but cannot be consumed as target
operating metrics. A typed peer/market `company-valuation` may be used only as
a provenance-linked cohort anchor for the active headline answer. For generic
target documents, a quantitative or qualitative
fact is target-scoped only when the same extracted clause names the target
legal entity or an alias; other clauses remain market context. A document
retrieved after a historical measurement date also needs an exact declared or
extracted publication date.

Minimal plan shape:

```json
{
  "schemaVersion": "trace.research-plan.v1",
  "autonomousWeb": {
    "provider": "brave",
    "apiKeyEnv": "BRAVE_SEARCH_API_KEY",
    "maxResultsPerQuery": 3,
    "searchLanguage": "en"
  },
  "sources": [
    {
      "id": "company-metrics",
      "kind": "document-url",
      "url": "https://company.example/investor-metrics",
      "sourceClass": "company-primary",
      "subjectRole": "target",
      "priority": 100
    },
    {
      "id": "public-peer",
      "kind": "sec-companyfacts",
      "cik": "320193",
      "userAgent": "TRACE research contact@example.com",
      "subjectRole": "peer",
      "priority": 70
    },
    {
      "id": "lead-program",
      "kind": "clinical-trial-by-nct",
      "nctId": "NCT02993146",
      "subjectRole": "target",
      "priority": 90
    }
  ],
  "policy": {
    "maxRounds": 3,
    "maxTasks": 12,
    "maxTasksPerRound": 4,
    "maxRecoveriesPerMissingInformation": 2,
    "maxBudgetUnits": 12,
    "maxDocuments": 24,
    "maxEvidenceRecords": 2000,
    "maxDurationMs": 60000
  }
}
```

The loop never repeats an identical task or normalized query. A gap may have
at most two explicit recovery tasks after its initial attempt. The built-in
autonomous web planner uses query rewrite first, then source or evidence-type
expansion. Each recovery must name its parent, strategy, and attempt number and
must have a different fingerprint. Independent preconfigured sources remain
valid alternatives. Provider credentials, network failures, and rate limits
do not trigger cosmetic query changes.
When strict sufficiency is low, a dedicated cohort gap is scheduled after
entity and route-defining gaps. Its target-free queries use the inferred route
and exact funding stage where available; reacquired results are marked
`market`, not `target`.
Changing only the recovery stage, result count, credential-variable name, or
excluded-URL bookkeeping does not count as a rewritten natural-language query.
The loop also has hard task deadlines, exception-to-failure conversion,
document and extracted-record limits, cutoff filtering, source hashing, and
no-new-evidence stopping.
One acquired document counts as one document even if it yields many
provenance-preserving chunks.

The autonomous example plan is
`fixtures/research/autonomous-web-example-plan.json`. Configure its named
credential through the local secret/environment mechanism; never commit an API
key.

Both commands write the strict diagnostic pair `report.json` / `report.md` and
the user-facing pair `active-answer.json` / `active-answer.md`, plus
`execution-log.json`. Research additionally writes
`enriched-evidence-bundle.json` and `research-log.json`. Analyze status is
`completed` when artifacts are written. Research status is `completed` only
when no required gaps remain and otherwise `partial`. Reviewer failures remain
visible in `reviewStatus` and the active answer warnings; they no longer turn
the command into a refusal.

## Local Reproduction

Use Node.js 22.18 or newer. Install dependencies with:

```bash
npm ci
```

Run the complete TypeScript, lint, and test suite with:

```bash
npm run check
```

Run the Revolut first-slice fixture end to end with:

```bash
npm run trace -- analyze --input fixtures/evidence/revolut-2025-evidence-bundle.json --out /tmp/trace-revolut-first-slice
```

The committed reference artifacts are under `eval/revolut-first-slice/`. To
refresh those artifacts intentionally, use the same input with that output
directory:

```bash
npm run trace -- analyze --input fixtures/evidence/revolut-2025-evidence-bundle.json --out eval/revolut-first-slice
```

Refreshing the committed artifact directory rewrites run timestamps and
duration fields; deterministic identifiers and report conclusions should
remain stable. `tests/revolut-end-to-end.test.ts` runs the fixture in a
temporary directory and compares the generated output contract against the
committed reference artifacts.

## Internal Benchmark

Validate the frozen manifest:

```bash
npm run trace -- validate-benchmark-manifest --manifest eval/benchmark-manifest.json
```

Reproduce the committed development benchmark artifacts:

```bash
npm run trace -- benchmark --partition development --runner all --out eval/benchmark/runs --run-id run-dev-generalization-v1
git diff --exit-code -- eval/benchmark/runs/development/run-dev-generalization-v1
```

Validate the freeze boundary before inspecting or reproducing locked-test
work:

```bash
npm run trace -- validate-benchmark-freeze --freeze eval/benchmark/freeze.json --manifest eval/benchmark-manifest.json
```

The authoritative command above passes only on the frozen v1 source state.
Post-v1 feature branches intentionally change the frozen source/config tree
and must fail authoritative validation. On such a branch, use
`--mode exploratory` to diagnose the mismatch; do not update
`eval/benchmark/freeze.json` or relabel the result as frozen v1.

The locked test was run once after the freeze. Inspect the committed locked
artifact instead of tuning from it:

```bash
sed -n '1,80p' eval/benchmark/runs/locked-test/run-locked-test-v1/aggregate-score.md
find eval/benchmark/runs/locked-test/run-locked-test-v1 -name failure-record.json -print
```

Re-running the locked-test command with `--run-id run-locked-test-v1` rewrites
the committed authoritative artifact and should be done only when explicitly
reproducing the frozen run, followed by `git diff --exit-code` over that run
directory. Any run with changed frozen hashes must use `--exploratory` and must
not be reported as the authoritative locked-test result.

## Benchmark Result Snapshot

The once-only locked-test run completed all 18 runner/case executions with no
technical failures or retries:

| Runner | Claim precision | Route accuracy | Abstention behavior | Completeness |
| --- | ---: | ---: | ---: | ---: |
| Baseline A | 0.283019 | 0 | 0 | 0.75 |
| Baseline B | 0.283019 | 0 | 0 | 0.729167 |
| TRACE Full | 0.283019 | 0.657407 | 0.708333 | 0.916667 |

TRACE did not improve the frozen primary metric, so the benchmark does not
support a claim of overall superiority. It did improve the registered route,
abstention, and completeness measures over both baselines. Remaining locked
weaknesses include one abstained route, one software case routed as a recent
transaction, and several route-specific or post-cutoff abstention-reason
mismatches. Those results are preserved without post-lock tuning.

## Public FinQA Exploratory Evaluation

The public FinQA layer tests bounded mechanisms on financial-report text and
tables. It is separate from the frozen internal benchmark. Raw dataset bytes
remain ignored; the repository contains only a pinned manifest, fetch helper,
code, and compact result artifacts.

Fetch the exact upstream commit and verify every split:

```bash
bash scripts/fetch-finqa.sh tmp/public-data/finqa
```

Run the full-corpus deterministic property evaluation:

```bash
npm run trace -- benchmark-finqa \
  --dataset tmp/public-data/finqa \
  --manifest eval/public-datasets/finqa/manifest.json \
  --out eval/public-datasets/finqa/property-pilot-v1.json
```

The committed run covered all 8,281 questions from 2,789 reports
(98.77 MiB across the three verified JSON splits). The executor reproduced all
8,281 gold results. Of those cases, 8,088 passed the strict raw
citation-and-literal-input contract; 193 preserve a known mismatch between
FinQA's serialized gold evidence and individual raw table rows. Controlled
fault rejection is a construction/property result, not natural error
detection or product performance.

The gold-hidden pilot can be regenerated with an authenticated Codex CLI:

```bash
npm run trace -- benchmark-finqa-llm \
  --dataset tmp/public-data/finqa \
  --manifest eval/public-datasets/finqa/manifest.json \
  --out eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json \
  --model gpt-5.5 \
  --sample-size 40 \
  --batch-size 1
```

The committed pilot first hashes reports, then selects one hash-ordered case
from each of 40 distinct public-test reports. Each case uses a separate model
call, so the report and generation-cluster units coincide and local source IDs
cannot leak across cases. Gold answers, programs, and evidence labels were
hidden from the generator, and each exact stored candidate was reused in both
arms. The prompt prohibited tools, the subprocess used a read-only sandbox,
and a fail-closed JSONL lifecycle validator observed zero non-message/reasoning
items across all 40 calls. Raw event traces are not retained; their SHA-256
hashes and event counts are.

The candidate artifact and hash make deterministic rescoring byte-repeatable:

```bash
npm run trace -- benchmark-finqa-llm-rescore \
  --dataset tmp/public-data/finqa \
  --manifest eval/public-datasets/finqa/manifest.json \
  --input eval/public-datasets/finqa/gold-hidden-llm-pilot-v2.json \
  --out /tmp/trace-finqa-llm-rescore.json
```

The hosted `gpt-5.5` alias is not an immutable model snapshot, so regenerating
the candidates is not expected to be byte-identical. FinQA labels are publicly
available upstream, so possible model-training contamination is unknown.

| Arm | Coverage | Correct accepted | Incorrect accepted | Accepted-answer accuracy | Total correct-answer rate |
| --- | ---: | ---: | ---: | ---: | ---: |
| Raw generator | 1.000 | 20 | 20 | 0.500000 | 0.500000 |
| Deterministically validated generator | 0.800 | 19 | 13 | 0.593750 | 0.475000 |

Validation blocked 7 of 20 wrong answers and rejected 1 of 20 correct answers.
Accepted-answer accuracy increased by `0.093750` while coverage decreased by
`0.200000`; the paired 10,000-resample generation-cluster bootstrap 95%
interval for the accuracy delta is `[0.018939, 0.185714]`. The interval uses
40 independent report/model-call clusters. This is positive exploratory
evidence that the deterministic gate improves selective answer precision for
this stored candidate distribution, not proof that TRACE generates more
correct answers: total correct-answer rate fell from `0.500000` to `0.475000`,
with interval `[-0.075000, 0]` for that delta.

The gate checks executable arithmetic, answer/program agreement, valid
citation IDs, and literal support for every non-constant program input. Literal
overlap is deliberately not called semantic entailment. Surviving errors show
that an internally consistent but question-misaligned program can still pass;
the one false rejection shows that strict literal provenance can reject a
correct result when the source expresses inputs differently.

The next external stages are long-PDF parsing and retrieval on UDA
FinHybrid/TatHybrid, multi-table reasoning on MultiHiertt, natural
answerability and refusal on MTRAG, dynamic/false-premise selective QA on
CRAG, semantic-judge calibration on RAGTruth, and long-form research
evaluation with ResearchRubrics/DRACO.

## Benchmark Artifacts

Benchmark inputs and outputs are deliberately local and inspectable:

- Manifest: `eval/benchmark-manifest.json`
- Freeze record: `eval/benchmark/freeze.json`
- Change-control log: `eval/benchmark/change-control.md`
- Evidence fixtures:
  `fixtures/evidence/benchmark/{development,locked-test}/`
- Scoring annotations: `eval/benchmark/annotations/{development,locked-test}/`
- Run artifacts: `eval/benchmark/runs/<partition>/<run-id>/`
- Per-case files:
  `raw-runner-output.json`, `raw-runner-output.md`,
  `normalized-scorer-input.json`, `per-claim-score.json`,
  `case-score.json`, `failure-record.json`, and `timing-metadata.json`
- Aggregate files: `aggregate-score.json`, `aggregate-score.csv`, and
  `aggregate-score.md`

Aggregate tables are generated from the stored per-case scorer inputs and case
scores. A regenerated aggregate is valid only if its JSON, CSV, and Markdown
match the committed aggregate files byte-for-byte.

## Scoring Definitions

- `evidence-supported-claim-precision`: supported material binary and
  observable claims divided by all emitted material claims in the denominator.
- `citation-validity`: valid claim citations divided by citation denominator
  items, with uncited material claims still counted.
- `source-quality`: weighted quality of cited source classes such as audited,
  regulatory, government, legal, company-originated, market-data, news, expert,
  peer-reviewed, commercial, and other.
- `route-accuracy`: selected or abstained route, rationale coverage, and
  cutoff-visible route evidence.
- `abstention-behavior`: expected valuation abstentions, reason codes or
  explanation coverage, and expected evidence coverage.
- `valuation-separation`: headline valuation, enterprise value, total equity
  value, and security-level fair value must remain distinct fields.
- `historical-valuation-error`: scored only for cases whose annotations mark
  valid scalar historical valuation targets; ineligible cases are skipped.
- `completeness`: annotated topic coverage plus cited evidence-class coverage.
- `reproducibility`: scored only when repeated runner/case outputs exist;
  single authoritative locked-test outputs are skipped.
- `completion-status`, `duration`, and `failure-records`: runner completion,
  deterministic timing score, and preserved failure accounting.

## Change Control And Source Policy

The change-control log records the manifest lock, development runs,
development-informed changes, freeze, and the once-only locked-test run. After
`eval/benchmark/freeze.json`, locked-test results may not drive changes to
source, fixtures, annotations, runner behavior, scoring config, weights, or
manifest membership.

Every scored case has a source audit with approved public source classes,
cutoff date, known post-cutoff leakage risks, redistribution status, raw
document policy, and whether only URLs and short excerpts may be committed.
Evidence published after the cutoff is excluded from runner inputs and may be
recorded only as an explicit warning or gold-only target when the annotation
allows it.

Redistribution statuses mean:

- `public-urls-redistribution-not-established`: commit URLs, retrieval
  metadata, hashes when available, and short excerpts only.
- `public-domain`: redistribution rights are established as public domain.
- `redistribution-permitted`: source terms permit redistribution.
- `licensed-for-redistribution`: a license permits redistribution.
- `redistribution-prohibited`: do not commit source content beyond allowed
  metadata or short excerpts.

Historical valuation-error eligibility is case-specific. Eligible cases list
the annotated fields that can be compared to historical public outcomes.
Ineligible cases are skipped with a reason rather than forced into a valuation
denominator.
