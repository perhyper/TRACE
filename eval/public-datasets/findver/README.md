# FinDVer evidence search and claim review

TRACE uses the public [FinDVer release](https://github.com/yilunzhao/FinDVer/tree/e8bb237def4ce555a606a45edba22666e31df248)
as a development exercise. Can a reviewer find the supporting or conflicting
passages for a claim, then reach the right verdict from those passages? These
are separate tasks. Neither measures the fair value of a private company.
The 700 statements come from `testmini`. Reserve the separate `test` split for
a future frozen evaluation. We use local metrics and an abstention option.
No official leaderboard result is claimed.

## Evidence search

The [runner](../../../scripts/benchmark-findver.ts) knows which financial
report goes with each claim. It searches only that report. The 255 reports
contain 60,871 indexed passages. Both methods see the same statement and
passage text, with numeric context IDs for tie breaking. They receive no
gold IDs, labels or explanations. The control counts distinct query tokens
present. The [shared ranker](../../../src/research/evidence-ranking.ts) uses
BM25 with k1 = 1.2 and b = 0.75. Each returns up to five positive-scoring
passages. The [claim review script](../../../scripts/review-claims.ts) applies
that ranker to facts in a TRACE report. Financial report passages and a
normalized ledger are different search settings.

| Search | Claims | First result relevant | Mean recall in five | Any reference found | All references found |
| --- | ---: | ---: | ---: | ---: | ---: |
| Token overlap | 700 | 39.9% | 43.3% | 511 | 140 |
| BM25 | 700 | 63.3% | 61.8% | 638 | 235 |
| BM25 on ie | 250 | 71.2% | 66.3% | 240 | 90 |
| BM25 on numeric | 250 | 52.4% | 65.7% | 209 | 118 |
| BM25 on knowledge | 200 | 67.0% | 51.0% | 189 | 27 |

For each claim divide distinct retrieved reference IDs by distinct reference
IDs, then average across claims. Five records repeat a reference ID. Twelve
claims require more than five distinct passages, making complete recovery
impossible at this depth. They remain in the denominator. Other passages
could also be useful. Reference coverage alone cannot resolve entailment.

A missing numeric token alerted on 144 of 350 entailed and 214 of 350
non-entailed claims. Some numbers need calculation or unit conversion.
Treat a missing number as a prompt to inspect the source. Seeing the same
number can also be misleading when the issuer, period or financial role differs.

## Small review pilot

For each of the three subsets, sort IDs by SHA-256 of
`trace-findver-v1/<example_id>` and take four, skipping previously selected
reports across subsets. A Codex reviewer in the development session inspected
retrieved material from the resulting packets, using text and number searches
within them, and recorded [decisions and reasons](pilot-decisions.json).
The packets exclude reference annotations. This was an exploratory review
with access to the development environment, without an independent blind
reviewer or automated model-generation run. Rerunning the scorer reproduces
the score for those decisions. It does not regenerate them.

| Outcome | Count |
| --- | ---: |
| Claims, of which six were entailed | 12 |
| Decisions with a positive or negative verdict | 7 |
| Correct decisions across all claims | 6 / 12 |
| False support / false rejection | 0 / 1 |
| Insufficient evidence | 5 |
| Entailed claims correctly supported | 1 / 6 |
| Decisions citing all reference IDs | 3 / 7 |

The only positive verdict was correct. Precision of 1/1 would hide five
unrecovered positives. For `knowledge-val-89`, the reviewer rejected a claim
about financial events and listing compliance. The reference marked it
entailed. The citations included ID 118 and missed ID 117. Retain this error
when reporting the pilot. Check for a missing premise before interpreting a
lack of support as a contradiction. The scorer maps `contradicted` to the
dataset's negative class. It checks verdicts and citation IDs, without
grading the reasoning or proving the cited passages suffice.

## Replay

Use Python 3 and the project Node dependencies. The fetcher downloads the
pinned repository archive into ignored `tmp/` when missing and extracts
only the split and referenced reports. An existing archive path can be given
as the first argument. The runner verifies split and report content hashes.
The [recorded results](results.json) also identify the review packets and
prediction bytes by SHA-256.

```bash
python3 scripts/fetch-findver.py
node --import tsx scripts/benchmark-findver.ts --sample \
  --predictions eval/public-datasets/findver/pilot-decisions.json > tmp/findver-score.json
diff -u eval/public-datasets/findver/results.json tmp/findver-score.json
```

For a new review, generate packets at a fresh path. The runner refuses to
overwrite an existing packet file. Supply only the packet file to the reviewer.

```bash
node --import tsx scripts/benchmark-findver.ts --sample --packets tmp/new-review.jsonl
node --import tsx scripts/benchmark-findver.ts --sample --predictions tmp/new-decisions.json
```

Return a JSON array with exactly one object per packet. Each object requires
`id`, `verdict` (`supported`, `contradicted` or `insufficient`), `citations`
(an array of passage IDs from that packet), and a nonempty `reason`. Require
at least one citation for a substantive verdict. Check all clauses, entity,
financial definition, calculation, date and units. Use `insufficient` when a
premise is absent. Omit `--sample` from both commands for all 700 packets.
The retrieval comparison always runs on all 700 claims.
