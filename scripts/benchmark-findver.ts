import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { indexEvidence, missingNumbers } from "../src/research/evidence-ranking.js";

const commit = "e8bb237def4ce555a606a45edba22666e31df248";
const splitHash = "09ffb848fec6cc38c7df153500f63388fa5fb7d9bc78300690ddbb83fa4e403a";
const reportsHash = "319de6a91d25215a40e71a1698f6f8c5a04a61bd8ce0ba0a34ee2c1a91b974f6";
const subsets = ["ie", "numeric", "knowledge"] as const;
const labelSchema = z.object({
  example_id: z.string().min(1),
  split: z.literal("testmini"),
  subset: z.enum(subsets),
  statement: z.string().min(1),
  report: z.string().regex(/^[\w.-]+\.json$/u),
  entailment_label: z.boolean(),
  relevant_context: z.array(z.number().int()).min(1)
});
const reportSchema = z.object({
  context: z.array(z.object({ id: z.number().int(), context: z.string() })).min(1)
});
const predictionSchema = z.object({
  id: z.string(), verdict: z.enum(["supported", "contradicted", "insufficient"]),
  citations: z.array(z.number().int()), reason: z.string().min(1)
}).strict();

type Label = z.infer<typeof labelSchema>;
type Packet = { id: string; statement: string; passages: { id: number; context: string }[] };
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const ratio = (num: number, den: number) => den ? Number((num / den).toFixed(6)) : null;

export function retrieval(ids: number[], expected: number[]) {
  const gold = new Set(expected);
  const first = ids.findIndex((id) => gold.has(id));
  const hits = new Set(ids.filter((id) => gold.has(id))).size;
  return { recall: hits / gold.size, all: hits === gold.size, any: hits > 0, first: first === 0 };
}

function summarize(runs: ReturnType<typeof retrieval>[]) {
  return {
    hitRateAt1: ratio(runs.filter((run) => run.first).length, runs.length),
    macroRecallAt5: ratio(runs.reduce((sum, run) => sum + run.recall, 0), runs.length),
    anyAt5: runs.filter((run) => run.any).length,
    allAt5: runs.filter((run) => run.all).length
  };
}

export function scoreReviews(packets: Packet[], labels: Label[], raw: unknown) {
  const predictions = z.array(predictionSchema).parse(raw);
  const byId = new Map(predictions.map((p) => [p.id, p]));
  if (predictions.length !== packets.length || byId.size !== packets.length) {
    throw new Error("Require exactly one decision per packet");
  }
  let correct = 0, accepted = 0, falseSupport = 0, falseRejection = 0;
  let supported = 0, entailed = 0, citedAll = 0;
  const refs = new Map(labels.map((row) => [row.example_id, row]));
  for (const packet of packets) {
    const decision = byId.get(packet.id);
    const ref = refs.get(packet.id);
    if (!decision || !ref) throw new Error("Unknown or missing review ID");
    if (decision.citations.some((id) => !packet.passages.some((p) => p.id === id)) ||
      (decision.verdict !== "insufficient" && !decision.citations.length)) {
      throw new Error("Decisions require citations from the assigned passages");
    }
    if (ref.entailment_label) entailed++;
    if (decision.verdict === "insufficient") continue;
    accepted++;
    const positive = decision.verdict === "supported";
    if (positive) supported++;
    if (positive === ref.entailment_label) correct++;
    else if (positive) falseSupport++;
    else falseRejection++;
    if (retrieval(decision.citations, ref.relevant_context).all) citedAll++;
  }
  return {
    cases: packets.length, entailed, accepted, correct, falseSupport, falseRejection,
    abstentions: packets.length - accepted, citedAll,
    supportedPrecision: ratio(supported - falseSupport, supported),
    supportedRecall: ratio(supported - falseSupport, entailed),
    acceptedAccuracy: ratio(correct, accepted), totalCorrectRate: ratio(correct, packets.length)
  };
}

export function sampleIds(labels: Label[]) {
  const seen = new Set<string>();
  const selected = new Set<string>();
  for (const subset of subsets) {
    const ordered = labels.filter((row) => row.subset === subset)
      .map((row) => ({ row, rank: digest("trace-findver-v1/" + row.example_id) }))
      .sort((a, b) => a.rank.localeCompare(b.rank));
    let count = 0;
    for (const { row } of ordered) {
      if (seen.has(row.report)) continue;
      seen.add(row.report);
      selected.add(row.example_id);
      if (++count === 4) break;
    }
  }
  return selected;
}

async function run() {
  const { values } = parseArgs({ options: {
    dataset: { type: "string", default: "tmp/findver" },
    packets: { type: "string" }, predictions: { type: "string" },
    sample: { type: "boolean", default: false }
  } });
  const split = await readFile(join(values.dataset, "data/testmini.json"));
  if (digest(split) !== splitHash) throw new Error("FinDVer testmini hash mismatch");
  const labels = z.array(labelSchema).parse(JSON.parse(split.toString("utf8")));
  const selected = values.sample ? sampleIds(labels) : undefined;
  const reports = [...new Set(labels.map((row) => row.report))].sort();
  const hash = createHash("sha256");
  const packets: Packet[] = [];
  const runs: {
    subset: Label["subset"]; bm25: ReturnType<typeof retrieval>; overlap: ReturnType<typeof retrieval>;
    needsReview: boolean; entailed: boolean
  }[] = [];
  let passages = 0;
  for (const report of reports) {
    const raw = await readFile(join(values.dataset, "financial_reports", report));
    hash.update(report).update("\0").update(raw).update("\0");
    const { context } = reportSchema.parse(JSON.parse(raw.toString("utf8")));
    const ids = new Set(context.map((p) => p.id));
    if (ids.size !== context.length) throw new Error("Duplicate passage ID");
    passages += context.length;
    const rank = indexEvidence(context);
    for (const row of labels.filter((item) => item.report === report)) {
      if (row.relevant_context.some((id) => !ids.has(id))) throw new Error("Missing reference passage");
      const top = rank(row.statement).slice(0, 5);
      const control = rank(row.statement, "overlap").slice(0, 5);
      if (!selected || selected.has(row.example_id)) {
        packets.push({ id: row.example_id, statement: row.statement, passages: top });
      }
      runs.push({
        subset: row.subset,
        bm25: retrieval(top.map((p) => p.id), row.relevant_context),
        overlap: retrieval(control.map((p) => p.id), row.relevant_context),
        needsReview: missingNumbers(row.statement, top.map((p) => p.context)).length > 0,
        entailed: row.entailment_label
      });
    }
  }
  if (hash.digest("hex") !== reportsHash) throw new Error("FinDVer reports hash mismatch");
  const packetBytes = packets.map((packet) => JSON.stringify(packet)).join("\n") + "\n";
  if (values.packets) await writeFile(values.packets, packetBytes, { flag: "wx" });
  const predictions = values.predictions ? await readFile(values.predictions) : undefined;
  const results = {
    status: "exploratory-development-only", commit, split: "testmini", splitHash, reportsHash,
    reports: reports.length, passages, cases: runs.length,
    retrieval: ["all", ...subsets].map((subset) => {
      const cases = runs.filter((row) => subset === "all" || subset === row.subset);
      return {
        subset, cases: cases.length,
        overlap: summarize(cases.map((row) => row.overlap)),
        bm25: summarize(cases.map((row) => row.bm25)),
        numericTokenAlerts: {
          onEntailed: cases.filter((row) => row.entailed && row.needsReview).length,
          onNonEntailed: cases.filter((row) => !row.entailed && row.needsReview).length,
          entailed: cases.filter((row) => row.entailed).length
        }
      };
    }),
    packetScope: values.sample ? "four-per-subset" : "all", packetHash: digest(packetBytes),
    review: predictions ? {
      predictionsHash: digest(predictions),
      ...scoreReviews(packets, labels, JSON.parse(predictions.toString("utf8")))
    } : null
  };
  process.stdout.write(JSON.stringify(results, null, 2) + "\n");
}

if (import.meta.main) await run();
