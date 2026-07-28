# Zapier–Sacra exploratory comparison

Run date: 2026-07-28

This is one exploratory, runtime-held-out comparison. It is not a benchmark
score or evidence that TRACE is generally superior to a human analyst.

## Setup

- Target: Zapier, Inc.
- TRACE measurement cutoff: 2021-03-23
- TRACE input:
  `fixtures/evidence/case-study/zapier-2021-evidence-bundle.json`
- Input SHA-256:
  `824d626d3e8c60c67a5f728c037943e77120f573e582924f647a61d1486f8f0f`
- Held-out comparison: Jan-Erik Asplund, Sacra,
  “Zapier: The $7B Netflix of Productivity,” published 2021-03-24
- TRACE run ID: `run-178fffb8b051f126`
- Generated report SHA-256:
  `36f5057a9ebcd9d3125076c28b0324692ea7e813c83cb99ad0544f7e2e58e10c`

The Sacra report was excluded from the runtime evidence ledger because it was
published one day after the measurement cutoff. The runtime input was manually
normalized from pre-cutoff sources, so this tests TRACE's route, valuation,
provenance, and review harness rather than autonomous retrieval. The case was
selected and curated after the comparison source was known; therefore it is
runtime-held-out but not analyst-blind.

Reproduction command:

```bash
npm run trace -- analyze \
  --input fixtures/evidence/case-study/zapier-2021-evidence-bundle.json \
  --out tmp/experiments/zapier-sacra-2021/trace-output
```

## Sources

1. Alex Konrad, Forbes, “Zapier’s CEO Reveals How His Automation Startup
   Reached A $5 Billion Valuation Without Jumping On The VC ‘Hamster Wheel’,”
   2021-03-08:
   https://www.forbes.com/sites/alexkonrad/2021/03/08/zapier-bootstraps-to-5-billion-valuation/
2. Bessemer Venture Partners, “State of the Cloud 2021,” 2021-03-10:
   https://www.bvp.com/atlas/state-of-the-cloud-2021
3. Jan-Erik Asplund, Sacra, “Zapier: The $7B Netflix of Productivity,”
   2021-03-24:
   https://sacra.com/research/zapier-netflix-productivity/

Bessemer's market-wide multiple is not fully independent of the target:
Forbes, citing PitchBook, listed Bessemer among Zapier's original
shareholders. TRACE records that relationship, but the current reviewer does
not automatically turn it into a source-conflict warning.

## Results

TRACE selected `software-saas`, assigned evidence sufficiency 0.725, medium
active-answer confidence, and passed all deterministic review checks.

| Output | TRACE | Sacra |
| --- | --- | --- |
| Headline/company reference | USD 3.75B–6.25B; USD 5B base, calibrated to the reported secondary sale | USD 7B base |
| Enterprise-value method | USD 1.68B–2.52B; USD 2.1B base from USD 140M ARR × 15x | USD 7B valuation using a five-year revenue forecast and 15x EV/Sales |
| Total equity value | Qualitative only; cash and debt bridge unavailable | Public report text does not expose a complete cash/debt bridge |
| Security-level fair value | Qualitative only; cap table and share rights unavailable | Not established by the public report text |

Sacra's USD 7B is 40% above TRACE's USD 5B headline base and 12% above
TRACE's USD 6.25B headline high. Against TRACE's USD 2.1B enterprise-value
base, Sacra is 3.33x as high. These are not perfectly like-for-like: Sacra
labels the result as company valuation while invoking EV/Sales, and the public
text does not disclose every bridge assumption needed to reproduce the model.

## Common ground

- Both identify Zapier as a high-growth software/no-code integration business.
- Both use the reported USD 140M ARR and January 2021 USD 5B secondary
  transaction as important anchors.
- Both use a 15x cloud/SaaS multiple.
- Both recognize that growth materially affects the valuation question.

## Material differences

- TRACE applies 15x to current ARR. Growth only establishes method eligibility,
  so the independent enterprise-value base is USD 2.1B.
- Sacra uses a forward thesis: 30%–50% growth, more than USD 800M ARR by 2026,
  product penetration, low-code market growth, distribution/SEO, competition,
  and base/bear/bull cases. This produces the much higher USD 7B result.
- TRACE exposes fact classes, dates, source IDs, deterministic arithmetic,
  missing cash/debt, and missing security rights. Sacra provides a richer
  investment thesis, but its public page does not make the complete
  forecast-to-present-value bridge reproducible.
- TRACE's route was correct, but its generated route rationale referred to
  collaboration, issue tracking, and developer tools rather than Zapier's
  automation/integration model. The deterministic reviewer still passed it,
  showing that the reviewer currently checks structural route consistency but
  not semantic fidelity of the rationale template.

## Interpretation

The case supports a narrow claim: TRACE's harness successfully preserves the
cutoff, separates valuation constructs, exposes calculation provenance, and
continues with qualitative conclusions when equity/security inputs are
missing. It does not support numerical superiority. On this case the human
report is substantially richer and more forward-looking, while TRACE is more
conservative and auditable.

The largest product gap is not “more retries.” It is a supported forward SaaS
scenario layer that connects growth endurance, competitive position, and a
dated peer multiple to an explicit forecast and present-value bridge. The
reviewer also needs a semantic check for route-rationale fidelity and an
automatic warning for source relationships such as an investor-authored
market reference.
