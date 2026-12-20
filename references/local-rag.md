# Local browser RAG workflow

Use this workflow when Codex can discover or open sources with Browser, Chrome,
or Computer Use but TRACE's direct HTTPS connector cannot reliably reacquire
the page. Typical cases are JavaScript-rendered pages, authenticated sessions,
and browser-managed downloads.

The TypeScript CLI does not invoke Codex UI tools itself. The boundary is
deliberate:

1. Codex classifies the target and builds a target-specific cohort.
2. `local-rag prepare` converts every current gap into a provider-neutral work
   order.
3. Codex uses an available browser surface to find and save original
   documents.
4. `local-rag add` copies each document into a local session and pins its
   original HTTPS URL, capture method, content type, byte length, and SHA-256.
   The script records `capturedAt` from its own UTC clock; the caller cannot
   supply or backdate that field.
5. `local-rag run` verifies the entire session, compiles `local-document`
   sources, and invokes the ordinary bounded TRACE research and final-analysis
   runtime.

No step automatically calls Brave.

## Prepare

Create a `trace.local-rag-spec.v1` after classification. The names below are
placeholders, not a built-in cohort:

```json
{
  "schemaVersion": "trace.local-rag-spec.v1",
  "cohort": {
    "rationale": "Explain why this cohort matches the target and date.",
    "selectionDimensions": {
      "businessModel": ["target-specific model"],
      "geography": ["relevant market"],
      "scale": ["comparable scale"],
      "maturity": ["comparable maturity"]
    },
    "namedPeers": [
      {
        "name": "Peer A",
        "rationale": "Target-specific inclusion reason."
      },
      {
        "name": "Peer B",
        "rationale": "Target-specific inclusion reason."
      },
      {
        "name": "Peer C",
        "rationale": "Target-specific inclusion reason."
      }
    ],
    "excludedPeers": []
  },
  "policy": {
    "maxRounds": 3,
    "maxTasks": 24,
    "maxTasksPerRound": 8
  }
}
```

Prepare a session under the Git-ignored `tmp/` directory:

```bash
npm run local-rag -- prepare \
  --input <evidence-bundle.json> \
  --spec <local-rag-spec.json> \
  --session tmp/local-rag/<target>
```

Inspect `work-order.json`. It contains all analyzer gaps. When cohort or
market-position coverage is still insufficient, it adds one mandatory cohort
task per declared peer and three mandatory market-position stages:

- public-company operating evidence and trading multiples;
- M&A precedents and private financings; and
- industry aggregates and benchmarks.

Each item fixes its subject role, research intent, allowed peer names, query,
and seed/spec hashes. A capture cannot escalate or replace that scope.

## Capture and add

Prefer a source's own download or saved HTML, JSON, or PDF. If a public
URL works with `document-url`, use that direct path instead of making a local
copy. Use local capture for browser-only acquisition.

For each work item, save the original full document and stage it:

```bash
npm run local-rag -- add \
  --session tmp/local-rag/<target> \
  --work-item <work-item-id> \
  --file <saved-document> \
  --source-url <canonical-https-origin-url> \
  --title "<source title>" \
  --source-class <company-primary|company-secondary|news|expert-analysis|peer-reviewed|commercial-data|other> \
  --capture-method <codex-browser|codex-computer-use|direct-download> \
  --content-type <text/html|application/xhtml+xml|application/json|application/pdf> \
  --published-date <YYYY-MM-DD>
```

Add `--cohort-peer "<exact declared name>"` for a `peer-cohort` work item.
Add `--effective-date` when the fact period needs it.
For a source captured after the analysis measurement date, the original
document must also contain machine-extractable publication metadata matching
`--published-date`; a caller declaration alone is not cutoff proof.

Do not stage plain-text copies, screenshots, OCR output, search snippets,
copied accessibility text, or agent-authored summaries. Those are discovery
aids, not original source documents. The validator cannot distinguish a
hand-authored HTML/JSON file from an authentic browser save, so the capture
operator is a trust boundary: never fabricate or rewrite source bytes, URL,
title, date, or source class. Use only material the user is authorized to
access and store, and do not commit captured third-party files.

## Verify and run

After capturing every declared peer work item and all three
market-position stages:

```bash
npm run local-rag -- run \
  --session tmp/local-rag/<target> \
  --out tmp/local-rag-output/<target>
```

The run fails closed if a seed/spec pin, relative path, regular-file check,
12 MiB size limit, SHA-256, content type, URL, date, work-item mapping, peer
mapping, or required coverage stage is invalid. Captures must retain a file
mtime close to the script-generated capture time and be no more than seven
days old when research runs. Session mutation and execution are lock-protected.
The compiled policy raises too-small task, per-round, document, evidence,
budget, and duration limits so the scheduler can place every staged source in
the first bounded round, with cohort work ahead of broader market context.
Cancellation, the total deadline, or another hard runtime boundary can still
stop a run; the research log exposes that explicitly. It never falls through
to Brave.

If the process is forcibly terminated during `prepare` or `add`, treat a
partial session, orphan capture, or stale `.local-rag.lock` as invalid. After
confirming that no local-RAG process is still active, discard that session and
run `prepare` again instead of editing its pins by hand.

The compiled plan retains the original HTTPS URL in evidence. The local
SHA-256 proves which captured bytes TRACE analyzed; it does not independently
prove that those bytes were served by that URL or that the declared source
class is authentic. Prefer direct acquisition and authoritative dedicated
connectors whenever they work. The enriched evidence
bundle also retains `localCapture.capturedAt` and
`localCapture.captureMethod`, so those fields survive independently of the
session manifest.
