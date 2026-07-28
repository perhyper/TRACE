# Benchmark evaluation literature register

Last reviewed: 2026-07-28

This register records the literature that materially informed
`eval/benchmark/v2-design-proposal.md`. It is a design traceability record, not
a claim that TRACE reproduces or is endorsed by any cited benchmark.

The general professional and domain basis for TRACE, including IFRS 13, the
2025 IPEV Guidelines, NIST AI RMF, ClinicalTrials.gov definitions, and
biotechnology transition-rate research, remains recorded in
`references/research-basis.md`. Search results that were inspected but did not
affect a design decision are not represented as adopted design evidence.

## Adjacent research systems and product references

These sources informed the comparison between TRACE and general deep-research
systems. Product documentation describes current product behavior rather than
an independent quality evaluation.

| ID | Source | Relevance to TRACE | Boundary or caution |
| --- | --- | --- | --- |
| S01 | OpenAI, [Deep research in ChatGPT](https://help.openai.com/en/articles/10500283-deep-research) | Establishes the adjacent product pattern of editable research planning, web/file/app search, progress visibility, citations, and report export. | Product documentation does not establish citation correctness or financial-analysis validity. |
| S02 | Google, [Use Deep Research in Gemini Apps](https://support.google.com/gemini/answer/15719111?hl=en) | Establishes an adjacent plan-search-report workflow with selectable Search, file, Gmail, Drive, and NotebookLM sources. | The cited product documentation does not establish an evidence ledger, deterministic financial checks, citation correctness, or controlled benchmark performance. |
| S03 | Shao et al. (2024), [Assisting in Writing Wikipedia-like Articles From Scratch with Large Language Models](https://aclanthology.org/2024.naacl-long.347/) | STORM motivates breadth through multi-perspective question asking, grounded dialogue, and outline construction before synthesis. | Wikipedia-style topic coverage is different from cutoff-sensitive, decision-oriented company analysis. |
| S04 | Jin et al. (2026), [FinSight: Towards Real-World Financial Deep Research](https://aclanthology.org/2026.acl-long.265/) | Closest public financial deep-research comparison: a multi-agent company- and industry-level framework covering code-based analysis, two-stage citation-aware writing, factual coverage, and visualization. | Its 20-target public-market benchmark and mostly judge-based report-quality measures do not establish private-company valuation or capital-structure correctness. |
| S05 | Perplexity, [DRACO technical report](https://arxiv.org/abs/2602.11685), [release article](https://research.perplexity.ai/articles/evaluating-deep-research-performance-in-the-wild-with-the-draco-benchmark), and [public dataset](https://huggingface.co/datasets/perplexity-ai/draco) | Motivates production-grounded, open-ended tasks with separate factual-accuracy, breadth/depth, presentation, and citation criteria. | This is an organization-authored benchmark release, so its product comparisons and LLM-judge behavior require independent replication. |

## Claim extraction, precision, and recall

| ID | Literature | Design contribution | Boundary or caution |
| --- | --- | --- | --- |
| L01 | Min et al. (2023), [FActScore: Fine-grained Atomic Evaluation of Factual Precision in Long Form Text Generation](https://aclanthology.org/2023.emnlp-main.741/) | Motivates decomposing final prose into atomic facts and measuring the fraction supported by a reliable source. | Atomic precision alone can reward short or silent answers and depends on extraction quality. |
| L02 | Metropolitansky and Larson (2025), [Towards Effective Extraction and Evaluation of Factual Claims](https://aclanthology.org/2025.acl-long.348/) | Motivates validating claim extraction for coverage and decontextualization instead of treating atomization as error-free. | There is no uniquely correct terminal level of atomicity; the extractor needs task-specific human calibration. |
| L03 | Wei et al. (2024), [Long-form factuality in large language models](https://arxiv.org/abs/2403.18802) | Motivates final-output fact extraction, evidence verification, and a combined measure that prevents factual precision from being optimized by emitting too little. | SAFE uses search and automated judges; TRACE requires cutoff-aware, source-preserving adjudication rather than open-web truth alone. |
| L04 | Jafari, Allan, and Iyyer (2026), [Beyond Precision: Importance-Aware Recall for Factuality Evaluation in Long-Form LLM Generation](https://arxiv.org/abs/2604.03141) | Direct basis for a reference-fact inventory, critical recall, and importance-weighted coverage alongside output precision. | Importance weights and reference inventories can encode annotator preferences and must be preregistered and audited. |

## Retrieval, grounding, citations, and provenance

| ID | Literature | Design contribution | Boundary or caution |
| --- | --- | --- | --- |
| L05 | Gao et al. (2023), [Enabling Large Language Models to Generate Text with Citations](https://aclanthology.org/2023.emnlp-main.398/) | Supports evaluating answer correctness and citation quality as distinct dimensions, including citation completeness and entailment. | Citation quality metrics do not by themselves test source authority, cutoff compliance, or financial calculation provenance. |
| L06 | Es et al. (2024), [RAGAS: Automated Evaluation of Retrieval Augmented Generation](https://aclanthology.org/2024.eacl-demo.16/) | Motivates separating retrieval quality, faithful use of context, answer relevance, and generated-answer quality. | Reference-free automated metrics are useful diagnostics but cannot replace a human-calibrated locked evaluation in this domain. |
| L07 | Ru et al. (2024), [RAGChecker: A Fine-grained Framework for Diagnosing Retrieval-Augmented Generation](https://proceedings.neurips.cc/paper_files/paper/2024/hash/27245589131d17368cccdfa990cbf16e-Abstract-Datasets_and_Benchmarks_Track.html) and [official repository](https://github.com/amazon-science/RAGChecker) | Supports claim-level precision/recall/F1 and separate retriever and generator diagnostics. | TRACE currently uses curated evidence bundles; retrieval and generation effects must not be collapsed when live retrieval is later introduced. |
| L08 | Sorodoc et al. (2025), [GaRAGe: A Benchmark with Grounding Annotations for RAG Evaluation](https://arxiv.org/abs/2506.07671) | Supports human-curated grounding passages, relevance-aware factuality, and explicit deflection when grounding is insufficient. | Its broad RAG tasks do not supply TRACE-specific entity, valuation, cutoff, or numeric rules. |
| L09 | Onweller et al. (2026), [Cited but Not Verified: Parsing and Evaluating Source Attribution in LLM Deep Research Agents](https://arxiv.org/abs/2605.06635) | Direct basis for parsing citations from the actual final Markdown and separating link accessibility, relevant content, and factual support. | A working URL and topically relevant passage can still fail to support the attributed claim. |
| L10 | Leung et al. (2026), [Do You Need a Frontier Model as a Citation Verifier? Benchmarking Rubric LLMs for Deep-Research Source Attribution](https://arxiv.org/abs/2607.08700) | Supports separate source-relevance and factual-support rubrics and reporting judge FPR/FNR rather than only scalar F1. | This is a recent arXiv preprint; its quantitative conclusions should not be generalized without replication. |

## Automated judge reliability and benchmark governance

| ID | Literature | Design contribution | Boundary or caution |
| --- | --- | --- | --- |
| L11 | Liu et al. (2023), [G-Eval: NLG Evaluation using GPT-4 with Better Human Alignment](https://arxiv.org/abs/2303.16634) | Supports structured, rubric-based semantic evaluation and validation against human judgments. | The paper identifies possible bias toward LLM-generated text; a judge cannot be assumed neutral. |
| L12 | Shi et al. (2024), [Judging the Judges: A Systematic Study of Position Bias in LLM-as-a-Judge](https://arxiv.org/abs/2406.07791) | Motivates pointwise judging where possible and randomized, counterbalanced order in pairwise comparisons. | Counterbalancing addresses position bias, not all model, style, verbosity, or self-preference biases. |
| L13 | Bavaresco et al. (2025), [LLMs instead of Human Judges? A Large Scale Empirical Study across 20 NLP Evaluation Tasks](https://aclanthology.org/2025.acl-short.20/) | Direct basis for validating every proposed judge on TRACE's task and domain before trusting it. | Judge reliability varies by evaluated property, dataset, expertise level, and text origin. |
| L14 | Xu et al. (2025), [Does Context Matter? ContextualJudgeBench for Evaluating LLM-based Judges in Contextual Settings](https://aclanthology.org/2025.acl-long.470/) | Reinforces that grounding-aware and conditional rubrics are materially harder than generic instruction-following judgments. | Strong general-purpose judges can still perform poorly in contextual evaluation; per-class calibration is required. |
| L15 | Jacovi et al. (2025), [The FACTS Grounding Leaderboard: Benchmarking LLMs' Ability to Ground Responses to Long-Form Input](https://arxiv.org/abs/2501.03200) | Motivates a task-fulfilment eligibility gate before grounding scores, multiple calibrated judge models, and public/private split protection. | Aggregate judge voting reduces some bias but does not remove the need for human validation or TRACE-specific deterministic checks. |
| L16 | Cheng et al. (2025), [The FACTS Leaderboard: A Comprehensive Benchmark for Large Language Model Factuality](https://arxiv.org/abs/2512.10791) | Supports treating grounding as one factuality setting and maintaining protected private splits for benchmark integrity. | A suite-wide aggregate is not a substitute for diagnosing the exact workflow component that changes a TRACE claim. |
| L17 | Huang et al. (2026), [DeepFact: Co-Evolving Benchmarks and Agents for Deep Research Factuality](https://aclanthology.org/2026.acl-long.1586/) | Motivates preserving evidence-backed disagreements, expert adjudication, versioned labels, and an audit-then-score process before freezing a release. | Evolving annotations are appropriate during development; the authoritative locked run still needs an immutable versioned snapshot. |

## Financial and professional-report evaluation

| ID | Literature | Design contribution | Boundary or caution |
| --- | --- | --- | --- |
| L18 | Jin et al. (2026), [FinSight: Towards Real-World Financial Deep Research](https://aclanthology.org/2026.acl-long.265/) | Direct financial-report precedent for separately measuring golden-fact recall, citation faithfulness, source authority, information coverage, and analytical quality; also supports multiple judge families, human review, repeated runs, and confidence intervals. | Its public-company professional-report setting and presentation metrics do not establish private-company valuation correctness. |
| L19 | Long et al. (2025), [FinLFQA: Evaluating Attributed Text Generation of LLMs in Financial Long-Form Question Answering](https://aclanthology.org/2025.findings-emnlp.908/) | Supports treating financial attribution as more than passage retrieval by preserving supporting evidence, intermediate numeric reasoning, and domain knowledge. | Long-form financial QA is narrower than end-to-end company screening and route/abstention decisions. |

## Public datasets and benchmark frameworks

| ID | Literature or official resource | Design contribution | Boundary or caution |
| --- | --- | --- | --- |
| L20 | Chen et al. (2021), [FinQA: A Dataset of Numerical Reasoning over Financial Data](https://aclanthology.org/2021.emnlp-main.300/) and [official repository](https://github.com/czyssrs/FinQA) | Supplies public financial-report text/table evidence, expert QA, executable gold programs, and answers for deterministic calculation and provenance mechanism tests. The pinned TRACE copy covers 8,281 questions, 2,789 reports, and 98.77 MiB across train/development/test. | All questions are answerable, all public splits have been inspected, and the public data exposes gold programs. TRACE's property and gold-hidden pilots therefore cannot serve as an unseen locked test or establish live retrieval, natural insufficiency, long-form reporting, or end-to-end superiority. |
| L21 | Zhu et al. (2021), [TAT-QA: A Question Answering Benchmark on a Hybrid of Tabular and Textual Content in Finance](https://aclanthology.org/2021.acl-long.254/) and [official repository](https://github.com/NExTplusplus/TAT-QA) | Adds answer type, scale, derivation, and text/table modality checks over real financial reports. | It is answerable-only and has weaker cell/span provenance than a dedicated retrieval benchmark. Dataset and code license statements must be kept distinct. |
| L22 | Zhao et al. (2022), [MultiHiertt: Numerical Reasoning over Multi Hierarchical Tabular and Textual Data](https://aclanthology.org/2022.acl-long.454/) | Provides multi-table, multi-step financial reasoning with supporting-fact and program annotations, suitable for testing all-required-evidence retrieval and execution. | It remains structured QA rather than open-ended private-company research. |
| L23 | Hui et al. (2024), [UDA: A Benchmark Suite for Retrieval Augmented Generation in Real-World Document Analysis](https://openreview.net/forum?id=MS4oxVfBHn) and [official repository](https://github.com/qinchuanhui/UDA-Benchmark) | Extends financial QA to downloadable original long-form PDFs and separates parsing, indexing, retrieval, generation, and numerical evaluation. The complete CC-BY-SA-4.0 suite reports 2,965 documents and 29,590 QA pairs; its FinHybrid and TatHybrid finance slices total 958 PDFs, 22,893 QA pairs, and 3.19 GB. | Its financial subsets derive from FinQA and TAT-QA, so results must not be pooled as independent samples with the source datasets. |
| L24 | Niu et al. (2024), [RAGTruth: A Hallucination Corpus for Developing Trustworthy Retrieval-Augmented Language Models](https://aclanthology.org/2024.acl-long.585/) and [official repository](https://github.com/ParticleMedia/RAGTruth) | Supplies human span-level hallucination labels for calibrating TRACE's semantic support judge. | It is not finance-specific and does not provide answerability/refusal labels; it should validate the evaluator rather than serve as direct TRACE product-performance evidence. |
| L25 | Yang et al. (2024), [CRAG: Comprehensive RAG Benchmark](https://proceedings.neurips.cc/paper_files/paper/2024/hash/1435d2d0fca85a84d83ddcb754f58c29-Abstract-Datasets_and_Benchmarks_Track.html) and [official repository](https://github.com/facebookresearch/CRAG) | Provides dynamic and false-premise questions with rewards that distinguish correct answers, missing answers, and incorrect answers. | It does not provide a context-sufficiency gold label or fine-grained gold passages for every query, and its license is non-commercial. |
| L26 | Katsis et al. (2025), [MTRAG: A Multi-Turn Conversational Benchmark for Evaluating Retrieval-Augmented Generation Systems](https://aclanthology.org/2025.tacl-1.36/) and [official repository](https://github.com/IBM/mt-rag-benchmark) | Provides answerable, partially answerable, and unanswerable tasks plus reference passages, including a finance corpus, for sufficiency and risk-coverage evaluation. | The finance task slice is useful for regression but too small to carry an overall product claim alone. |
| L27 | Scale AI (2026), [ResearchRubrics: A Benchmark of Prompts and Rubrics for Evaluating Deep Research Agents](https://openreview.net/forum?id=ErnvfmSX0P) and [official repository](https://github.com/scaleapi/researchrubrics) | Supplies realistic open-ended research prompts and fine-grained weighted rubrics for long-form report evaluation. | Rubric compliance depends on LLM judging and does not by itself validate source support, cutoff integrity, or financial calculations. |
| L28 | Perplexity (2026), [DRACO technical report](https://arxiv.org/abs/2602.11685) and [public dataset](https://huggingface.co/datasets/perplexity-ai/draco) | Adds production-grounded research tasks and explicit factual-accuracy, breadth/depth, presentation, and citation dimensions as an external long-form evaluation candidate. | Organization-authored benchmark claims and LLM-judge behavior require independent audit before adoption as a locked TRACE measure. |

## Adaptive retrieval and selective prediction

| ID | Literature or official resource | Design contribution | Boundary or caution |
| --- | --- | --- | --- |
| L29 | Geifman and El-Yaniv (2019), [SelectiveNet: A Deep Neural Network with an Integrated Reject Option](https://proceedings.mlr.press/v97/geifman19a.html) | Establishes selective prediction as a risk-versus-coverage problem rather than a standalone abstention-rate target. TRACE should report selected-case route or valuation risk, coverage, false abstention, and unsafe selection together when comparing one-shot and adaptive-recovery arms. | SelectiveNet trains a neural reject option on classification and regression tasks; it does not validate TRACE's deterministic sufficiency score as calibrated confidence or define the asymmetric loss for private-company decisions. |
| L30 | Traub et al. (2024), [Overcoming Common Flaws in the Evaluation of Selective Classification Systems](https://proceedings.nips.cc/paper_files/paper/2024/hash/047c84ec50bd8ea29349b996fc64af4b-Abstract-Conference.html) | Motivates a multi-threshold summary of undetected failure risk, using AUGRC as a candidate complement to fixed-point false-abstention and unsafe-selection rates after TRACE has calibrated and frozen an ordinal selection score. | AUGRC requires an appropriate loss and meaningful ordering score; TRACE must not manufacture a curve from recovery-count settings or treat an uncalibrated sufficiency score as confidence. |
| L31 | Wei et al. (2025), [BrowseComp: A Simple Yet Challenging Benchmark for Browsing Agents](https://arxiv.org/abs/2504.12516), [official release](https://openai.com/index/browsecomp/), and [reference implementation](https://github.com/openai/simple-evals) | Supplies a difficult, budget-sensitive smoke test for persistent and strategically changing web-search paths. It motivates TRACE fixtures in which a bounded query rewrite or source expansion, rather than an identical retry, is needed to find a hidden supporting source. | BrowseComp uses stable, short, single-answer questions and its authors state that transfer to open-ended user tasks is unclear; the public set is contamination-prone, and reported BrowseComp gains cannot establish financial grounding, route correctness, or adaptive-workflow causality in TRACE. |

## Execution-environment references

| ID | Official resource | Implementation contribution | Boundary or caution |
| --- | --- | --- | --- |
| R01 | OpenAI, [Codex environment variables](https://learn.chatgpt.com/docs/config-file/environment-variables) | Defines `CODEX_HOME` as the root for authentication, configuration, skills, and state, and `CODEX_SQLITE_HOME` as the separate SQLite-state location. This informed explicit per-call state isolation. | Environment separation is not a model-quality result and does not make the Codex agent runtime equivalent to a raw Responses API call. |
| R02 | OpenAI, [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode) and [CLI command reference](https://learn.chatgpt.com/docs/developer-commands?surface=cli) | Documents `codex exec`, JSONL output, ephemeral execution, user-config/rule bypasses, schema-bound output, and feature overrides used by the fail-closed generator harness. | The CLI can retain built-in runtime instructions and system-skill metadata even when plugins and tools are disabled; the benchmark therefore names its direct arm precisely. |
| R03 | OpenAI Codex issue tracker, [CODEX_HOME should support shared auth with isolated config/skills](https://github.com/openai/codex/issues/15410) | Records the operational risk that copied ChatGPT OAuth credentials can diverge when a single-use refresh token rotates. This motivated an explicit authentication seed, per-call copy, and whole-run abort on any copied-auth mutation. | This is a user-filed issue closed as not planned, not normative product documentation or independent research. The mitigation is a fail-fast local safeguard, not a guarantee against every authentication race. |

## Public financial-data resources for the follow-on harness benchmark

These official resources were inspected after the official-v2 component run
exposed the difference between validating TRACE's harness and validating a
latent private-company market value. They are candidates for evidence,
calculation, temporal-cutoff, and insufficiency tasks; none is treated as a
complete private-company valuation ground truth.

| ID | Official resource | Candidate use | Boundary or caution |
| --- | --- | --- | --- |
| D01 | U.S. SEC, [EDGAR APIs](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) | Authentication-free submissions and XBRL company-facts APIs, plus nightly bulk archives, can generate exact as-filed fact, period, unit, amendment, and cross-filing consistency tasks. | These are primarily public-company filings. The SEC warns that structured facts are filer-supplied, and automated access must follow its access policy. |
| D02 | U.S. SEC, [Financial Statement Data Sets](https://www.sec.gov/data-research/sec-markets-data/financial-statement-data-sets) | Quarterly flattened XBRL data from 2009 onward can provide a large deterministic control set for extraction, arithmetic, unit, taxonomy, and restatement tests. | This is a harness-mechanism control, not private-company valuation data; the data is presented as filed and is not guaranteed error-free. |
| D03 | U.S. SEC, [Crowdfunding Offerings Data Sets](https://www.sec.gov/data-research/sec-markets-data/crowdfunding-offerings-data-sets) and [field documentation](https://www.sec.gov/dera/data/crowdfund.pdf) | Actual private/crowdfunding issuer filings expose filing dates, security type, securities offered, price per share, target/maximum offering amount, employees, assets, debt, revenue, and net income. This supports evidence-linked offering arithmetic and financial-condition tasks. | The flattened set omits attachments and can contain amendments or inconsistent as-filed values. Price and offered share count do not generally disclose the issuer's complete fully diluted capitalization, so they cannot be promoted to a company-valuation label. |
| D04 | U.S. SEC, [Form D Data Sets](https://www.sec.gov/data-research/sec-markets-data/form-d-data-sets) | Private exempt-offering filings can supply entity, industry, filing-date, amount-offered/sold, and amendment evidence for cutoff and source-reconciliation cases. | Form D does not generally disclose price, complete capitalization, or enterprise value; amount raised is not company valuation. Some eligible issuers may not file, and values are self-reported. |
| D05 | UK Companies House, [company and accounts data products](https://www.gov.uk/guidance/companies-house-data-products) and [current bulk-accounts page](https://download.companieshouse.gov.uk/en_accountsdata.html) | Free company snapshots and daily/monthly iXBRL accounts provide real private-company documents for source retrieval, period/unit extraction, financial-ratio calculation, amendment selection, and evidence-sufficiency tasks. | Only electronically filed accounts are in the accounts product (the current bulk page reports about 75% of 2.2 million accounts expected annually), and many small-company accounts contain abbreviated disclosures. Reuse must respect applicable copyright, data-protection, and register-use rules. |
| D06 | U.S. Bureau of Labor Statistics, [Public Data API](https://www.bls.gov/developers/home.htm) and [terms](https://www.bls.gov/developers/termsOfService.htm) | Public industry and labour series can provide authoritative macro-context facts and deterministic retrieval/calculation checks; limited v1 access requires no registration. | Retrieval date and attribution must be recorded. BLS does not vouch for analyses after retrieval, and these series do not supply private-company valuation labels. |
| D07 | Federal Reserve Bank of St. Louis, [ALFRED real-time periods](https://fred.stlouisfed.org/docs/api/fred/realtime_period.html) and [current API terms](https://fred.stlouisfed.org/docs/api/terms_of_use.html) | Vintage metadata is technically well suited to testing whether an answer uses only information known at a historical cutoff. | The current terms restrict FRED API use in connection with AI-system development/training and restrict storing or caching API content; third-party series can add separate rights. Do not adopt it for the benchmark without permission and a fresh legal/terms review. |

## Supporting official resource

- Google DeepMind, [FACTS Grounding: A new benchmark for evaluating the
  factuality of large language
  models](https://deepmind.google/blog/facts-grounding-a-new-benchmark-for-evaluating-the-factuality-of-large-language-models/)
  (2025). This is the official companion overview for L15, not an additional
  independent empirical study.

## Design-to-literature traceability

| v2 design decision | Supporting literature |
| --- | --- |
| Extract claims from final user-visible output | L01, L02, L03, L09 |
| Validate extraction coverage and decontextualization | L02 |
| Grounded precision plus importance-aware critical recall | L01, L03, L04, L07, L18 |
| Separate citation coverage, retrievability, relevance, support, and authority | L05, L09, L10, L18, L19 |
| Score deflection and risk across coverage levels | L03, L08, L15, L29, L30 |
| Separate deterministic checks from semantic judging | L10, L13, L14, L19 |
| Human-calibrate judges and report directional errors | L10, L11, L12, L13, L14, L15 |
| Preserve audit disputes during development and freeze a versioned release | L15, L16, L17 |
| Use financial-domain fact inventory and numeric provenance | L18, L19 |
| Validate deterministic calculation and literal provenance on public financial data | L20, L21, L22 |
| Separate long-document retrieval from downstream reasoning | L07, L22, L23 |
| Calibrate semantic judges on human hallucination labels | L10, L13, L14, L24 |
| Measure insufficiency, false refusal, and risk-coverage | L08, L26, L29, L30 |
| Evaluate dynamic facts and false-premise selective QA | L25 |
| Evaluate open-ended report completeness without replacing grounding checks | L18, L27, L28 |
| Evaluate bounded adaptive search paths separately from repeated identical queries | L07, L25, L31 |
