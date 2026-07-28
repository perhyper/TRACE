import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  unlink,
  writeFile
} from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const pinnedCommit = "cc5b1d481b391181b89f7ced860308482e785463";
const pythonExecutable = process.env["PYTHON"] ?? "python3";
const realGitExecutable = findExecutable("git");
const runnerPath = join(
  process.cwd(),
  "scripts",
  "benchmark_mtrag_fiqa.py"
);

const officialMetricsSchema = z
  .object({
    "Recall@1": z.number(),
    "Recall@3": z.number(),
    "Recall@5": z.number(),
    "nDCG@1": z.number(),
    "nDCG@3": z.number(),
    "nDCG@5": z.number()
  })
  .strict();

const resultSchema = z.object({
  schemaVersion: z.literal("trace.mtrag-fiqa-retrieval-benchmark.v1"),
  status: z.literal("exploratory-development-only"),
  traceFreeze: z.object({
    schemaVersion: z.literal("trace.official-benchmark-freeze.v1"),
    benchmarkId: z.literal("trace-mtrag-fixture-benchmark"),
    status: z.literal("frozen-before-registered-generation"),
    manifestPath: z.literal("eval/benchmark/official-v2/freeze.json"),
    manifestSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    definitionCommit: z.string().regex(/^[a-f0-9]{40}$/u),
    definitionTree: z.string().regex(/^[a-f0-9]{40}$/u),
    runCommit: z.string().regex(/^[a-f0-9]{40}$/u),
    frozenPathSetAlgorithm: z.literal("trace.freeze-tree-hash.v1"),
    frozenPathSetSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    frozenFileCount: z.literal(3),
    runnerPath: z.literal("scripts/benchmark_mtrag_fiqa.py"),
    frozenRunnerSha256: z.string().regex(/^[a-f0-9]{64}$/u)
  }),
  mtragCheckoutIntegrity: z.object({
    statusCommand: z.literal(
      "git status --porcelain --untracked-files=all"
    ),
    initialClean: z.literal(true),
    finalClean: z.literal(true),
    snapshotsIdentical: z.literal(true),
    initialStatus: z.literal(""),
    finalStatus: z.literal(""),
    initialStatusSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    finalStatusSha256: z.string().regex(/^[a-f0-9]{64}$/u)
  }),
  runTimingUtc: z.object({
    startedAt: z.iso.datetime({ offset: true }),
    endedAt: z.iso.datetime({ offset: true }),
    wallDurationMs: z.number().nonnegative()
  }),
  benchmark: z.object({
    commit: z.literal(pinnedCommit),
    passageCount: z.literal(61_022),
    queryCount: z.literal(180),
    conversationCount: z.literal(27),
    positiveQrelQueryCount: z.literal(180)
  }),
  arms: z.object({
    "last-turn": z.object({
      status: z.literal("completed"),
      officialMetrics: officialMetricsSchema,
      predictionSha256: z.string().regex(/^[a-f0-9]{64}$/u),
      budget: z.object({
        queryExecutionsPerTask: z.literal(1),
        candidateRowsBudgetPerTask: z.literal(10),
        servedContextsPerTask: z.literal(5)
      })
    }),
    "official-reference-rewrite": z.object({
      status: z.literal("completed"),
      officialMetrics: officialMetricsSchema
    }),
    "deterministic-rrf-union": z.object({
      status: z.literal("completed"),
      officialMetrics: officialMetricsSchema,
      budget: z.object({
        queryExecutionsPerTask: z.literal(2),
        candidateRowsBudgetPerTask: z.literal(10),
        servedContextsPerTask: z.literal(5)
      }),
      fusion: z.object({
        method: z.literal("reciprocal-rank-fusion"),
        k: z.literal(60),
        sourceDepthEach: z.literal(5)
      })
    }),
    "qrels-best-of-diagnostic": z.object({
      status: z.literal("completed"),
      officialMetrics: officialMetricsSchema,
      usesQrelsForSelection: z.literal(true),
      selectionCounts: z.object({
        "last-turn": z.number().int(),
        "official-reference-rewrite": z.number().int()
      })
    }),
    "trace-generated-rewrite": z.object({
      status: z.literal("not-run"),
      reason: z.literal("trace-rewrite-adapter-not-implemented"),
      officialMetrics: z.null()
    })
  }),
  bootstrap: z.object({
    clusterUnit: z.literal("conversation_id"),
    clusterCount: z.literal(27),
    replicates: z.literal(10_000),
    seed: z.literal(20_260_728),
    deltasVsLastTurn: z.record(
      z.string(),
      z.record(
        z.string(),
        z.object({
          pointDelta: z.number(),
          lower95: z.number(),
          upper95: z.number()
        })
      )
    )
  }),
  retrievalDiagnostics: z.object({
    hitAt5: z.record(z.string(), z.number().int()),
    vsLastTurn: z.record(
      z.string(),
      z.object({
        rescued: z.number().int(),
        lost: z.number().int()
      })
    )
  }),
  hashes: z.object({
    algorithm: z.literal("sha256"),
    inputs: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/u)),
    corpusJsonlMember: z.string().regex(/^[a-f0-9]{64}$/u),
    sqliteIndex: z.string().regex(/^[a-f0-9]{64}$/u),
    predictions: z.record(
      z.string(),
      z.string().regex(/^[a-f0-9]{64}$/u)
    )
  }),
  method: z.object({
    officialTools: z.object({
      pythonExecutable: z.string(),
      pythonIsolatedFlag: z.literal("-I"),
      pythonBytecodePolicy: z.literal(
        "disabled-with--B-and-sys.dont_write_bytecode"
      ),
      pythonScriptLauncher: z.literal(
        "isolated-runpy-with-pinned-script-parent-only"
      ),
      pythonScriptLauncherSha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/u)
    })
  }),
  environment: z.object({
    evaluatorPython: z.object({
      requestedPath: z.string(),
      reportedExecutable: z.string(),
      executableSha256: z.string().regex(/^[a-f0-9]{64}$/u),
      pythonVersion: z.literal("3.9.19"),
      implementation: z.literal("CPython"),
      prefix: z.string(),
      basePrefix: z.string(),
      isolatedFlag: z.literal("-I"),
      dependencies: z.object({
        pandas: z.literal("2.2.3-fixture"),
        pytrec_eval: z.literal("0.5-fixture"),
        tqdm: z.literal("4.67.1-fixture")
      })
    })
  }),
  licenses: z.object({
    pinnedRepository: z.object({ license: z.literal("Apache-2.0") }),
    paper: z.object({ license: z.literal("CC-BY-4.0") }),
    upstreamFiqaCorpus: z.object({
      license: z.literal("CC-BY-SA-4.0")
    })
  }),
  interpretationBoundaries: z.array(z.string()).min(6)
});

describe("pinned MTRAG FiQA retrieval benchmark runner", () => {
  it(
    "runs all public reference diagnostics and keeps TRACE rewrite explicitly missing",
    async () => {
      const fixture = await createMtragFixture();
      const outputPath = join(fixture.root, "result.json");
      const processResult = runFixture(fixture, outputPath, pinnedCommit);

      expect(processResult.status).toBe(0);
      expect(processResult.stderr).toBe("");
      const result = resultSchema.parse(
        JSON.parse(await readFile(outputPath, "utf8"))
      );

      expect(result.arms["last-turn"].officialMetrics["Recall@5"]).toBe(0);
      for (const armId of [
        "official-reference-rewrite",
        "deterministic-rrf-union",
        "qrels-best-of-diagnostic"
      ] as const) {
        expect(result.arms[armId].officialMetrics["Recall@5"]).toBe(1);
      }
      expect(
        result.arms["official-reference-rewrite"].officialMetrics["nDCG@5"]
      ).toBe(1);
      expect(
        result.arms["qrels-best-of-diagnostic"].officialMetrics["nDCG@5"]
      ).toBe(1);
      expect(
        result.arms["deterministic-rrf-union"].officialMetrics["nDCG@5"]
      ).toBeCloseTo(1 / Math.log2(6), 12);
      expect(
        result.arms["qrels-best-of-diagnostic"].selectionCounts
      ).toEqual({
        "last-turn": 0,
        "official-reference-rewrite": 180
      });
      expect(
        result.bootstrap.deltasVsLastTurn[
          "official-reference-rewrite"
        ]?.["Recall@5"]
      ).toEqual({
        pointDelta: 1,
        lower95: 1,
        upper95: 1
      });
      expect(result.retrievalDiagnostics).toEqual({
        hitAt5: {
          "last-turn": 0,
          "official-reference-rewrite": 180,
          "deterministic-rrf-union": 180
        },
        vsLastTurn: {
          "official-reference-rewrite": {
            rescued: 180,
            lost: 0
          },
          "deterministic-rrf-union": {
            rescued: 180,
            lost: 0
          }
        }
      });
      expect(result.traceFreeze.runCommit).toBe(fixture.traceRunCommit);
      expect(result.traceFreeze.frozenRunnerSha256).toBe(
        createHash("sha256")
          .update(await readFile(runnerPath))
          .digest("hex")
      );
      expect(
        result.environment.evaluatorPython.requestedPath
      ).toBe(fixture.evaluatorPython);
      expect(
        result.method.officialTools.pythonExecutable
      ).toBe(fixture.evaluatorPython);
      expect(existsSync(join(fixture.mtragDirectory, "human"))).toBe(false);
    },
    30_000
  );

  it("rejects a checkout that is not at the exact pinned commit", async () => {
    const fixture = await createMtragFixture();
    const outputPath = join(fixture.root, "wrong-commit-result.json");
    const processResult = runFixture(
      fixture,
      outputPath,
      "0000000000000000000000000000000000000000"
    );

    expect(processResult.status).toBe(1);
    expect(processResult.stderr).toContain("MTRAG commit mismatch");
    expect(existsSync(outputPath)).toBe(false);
  });

  it("never overwrites an output created during atomic publication", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "trace-mtrag-publish-race-")
    );
    const outputPath = join(root, "result.json");
    const probe = `
import importlib.util
import pathlib
import sys

spec = importlib.util.spec_from_file_location("trace_mtrag_runner", sys.argv[1])
if spec is None or spec.loader is None:
    raise RuntimeError("Unable to load MTRAG runner")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
output = pathlib.Path(sys.argv[2])
original_link = module.os.link

def racing_link(source, destination):
    output.write_text("competitor-owned-output\\n", encoding="utf-8")
    return original_link(source, destination)

module.os.link = racing_link
try:
    module.atomic_write_new_json(output, {"owner": "runner"})
except module.BenchmarkError as error:
    if "created during publication" not in str(error):
        raise
else:
    raise RuntimeError("Publication race unexpectedly overwrote output")

if output.read_text(encoding="utf-8") != "competitor-owned-output\\n":
    raise RuntimeError("Concurrent output bytes were changed")
if list(output.parent.glob(f".{output.name}.*.tmp")):
    raise RuntimeError("Atomic publication left a temporary file")
print("race-preserved")
`;
    const result = spawnSync(
      pythonExecutable,
      ["-c", probe, runnerPath, outputPath],
      {
        encoding: "utf8",
        timeout: 30_000
      }
    );

    if (result.error !== undefined) {
      throw result.error;
    }
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout.trim()).toBe("race-preserved");
    expect(await readFile(outputPath, "utf8")).toBe(
      "competitor-owned-output\n"
    );
  });

  it("uses Python 3.9-compatible distribution metadata APIs", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "trace-mtrag-python39-preflight-")
    );
    const evaluatorPython = await writeEvaluatorPython(root);
    const probe = `
import importlib.util
import json
import pathlib
import sys

spec = importlib.util.spec_from_file_location("trace_mtrag_runner", sys.argv[1])
if spec is None or spec.loader is None:
    raise RuntimeError("Unable to load MTRAG runner")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
result = module.preflight_evaluator_python(pathlib.Path(sys.argv[2]))
print(json.dumps(result, sort_keys=True))
`;
    const result = spawnSync(
      pythonExecutable,
      ["-c", probe, runnerPath, evaluatorPython],
      {
        encoding: "utf8",
        timeout: 30_000
      }
    );

    if (result.error !== undefined) {
      throw result.error;
    }
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const preflightResult = z
      .object({
        pythonVersion: z.string(),
        dependencies: z.object({
          pandas: z.string(),
          pytrec_eval: z.string(),
          tqdm: z.string()
        })
      })
      .parse(JSON.parse(result.stdout) as unknown);
    expect(preflightResult).toMatchObject({
      pythonVersion: "3.9.19",
      dependencies: {
        pandas: "2.2.3-fixture",
        pytrec_eval: "0.5-fixture",
        tqdm: "4.67.1-fixture"
      }
    });
  });

  it("keeps isolated evaluator sibling imports available through the pinned launcher", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "trace-mtrag-isolated-launcher-")
    );
    const evaluatorPython = await writeEvaluatorPython(root);
    const scriptDirectory = join(root, "pinned-evaluator");
    const scriptPath = join(scriptDirectory, "main.py");
    const outputPath = join(root, "sibling-result.txt");
    await mkdir(scriptDirectory, { recursive: true });
    await Promise.all([
      writeFile(
        join(scriptDirectory, "sibling_fixture.py"),
        'MARKER = "sibling-imported-under-isolation"\n',
        "utf8"
      ),
      writeFile(
        scriptPath,
        [
          "import pathlib",
          "import sys",
          "from sibling_fixture import MARKER",
          "pathlib.Path(sys.argv[1]).write_text(MARKER, encoding='utf-8')",
          ""
        ].join("\n"),
        "utf8"
      )
    ]);
    const probe = `
import importlib.util
import subprocess
import sys

spec = importlib.util.spec_from_file_location("trace_mtrag_runner", sys.argv[1])
if spec is None or spec.loader is None:
    raise RuntimeError("Unable to load MTRAG runner")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
subprocess.run([
    sys.argv[2],
    "-I",
    "-B",
    "-c",
    module.EVALUATOR_SCRIPT_LAUNCHER,
    sys.argv[3],
    sys.argv[4],
], check=True)
`;
    const result = spawnSync(
      pythonExecutable,
      [
        "-c",
        probe,
        runnerPath,
        evaluatorPython,
        scriptPath,
        outputPath
      ],
      {
        encoding: "utf8",
        timeout: 30_000
      }
    );

    if (result.error !== undefined) {
      throw result.error;
    }
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(await readFile(outputPath, "utf8")).toBe(
      "sibling-imported-under-isolation"
    );
    expect(
      existsSync(join(scriptDirectory, "__pycache__"))
    ).toBe(false);
  });

  it.each([
    ["non-finite", "1e999"],
    ["above-one", "1.0001"],
    ["below-zero", "-0.0001"]
  ])(
    "rejects %s official aggregate metrics",
    async (_label, invalidValue) => {
      await expectMetricParserRejection(
        "aggregate",
        [
          "collection,count,Recall,nDCG",
          `all,180,"[0.0, 0.5, ${invalidValue}]","[0.0, 0.5, 1.0]"`,
          ""
        ].join("\n")
      );
    }
  );

  it.each([
    ["NaN", "NaN"],
    ["positive infinity", "Infinity"],
    ["negative infinity", "-Infinity"],
    ["above-one", "1.0001"],
    ["below-zero", "-0.0001"]
  ])(
    "rejects %s official per-query metrics",
    async (_label, invalidValue) => {
      await expectMetricParserRejection(
        "per-query",
        [
          '{"task_id":"fixture<::>1","retriever_scores":{',
          `"recall_1":${invalidValue},`,
          '"recall_3":0.5,"recall_5":1.0,',
          '"ndcg_cut_1":0.0,"ndcg_cut_3":0.5,',
          '"ndcg_cut_5":1.0}}\n'
        ].join("")
      );
    }
  );

  it("rejects a dirty MTRAG checkout before doing benchmark work", async () => {
    const fixture = await createMtragFixture();
    const outputPath = join(fixture.root, "dirty-result.json");
    const processResult = runFixture(
      fixture,
      outputPath,
      pinnedCommit,
      { initialMtragStatus: "?? unexpected.txt\n" }
    );

    expect(processResult.status).toBe(1);
    expect(processResult.stderr).toContain(
      "Pinned MTRAG checkout must be clean at benchmark start"
    );
    expect(existsSync(outputPath)).toBe(false);
  });

  it("refuses a pre-existing evaluator compatibility path", async () => {
    const fixture = await createMtragFixture();
    const compatibilityPath = join(
      fixture.mtragDirectory,
      "human",
      "retrieval_tasks_convid",
      "fiqa"
    );
    await mkdir(compatibilityPath, { recursive: true });
    const outputPath = join(fixture.root, "compatibility-result.json");
    const processResult = runFixture(
      fixture,
      outputPath,
      pinnedCommit
    );

    expect(processResult.status).toBe(1);
    expect(processResult.stderr).toContain(
      "Refusing any pre-existing official-evaluator compatibility path"
    );
    expect(existsSync(outputPath)).toBe(false);
  });

  it(
    "fails closed when the complete final checkout snapshot changes",
    async () => {
      const fixture = await createMtragFixture();
      const outputPath = join(fixture.root, "changed-result.json");
      const processResult = runFixture(
        fixture,
        outputPath,
        pinnedCommit,
        { finalMtragStatus: "?? post-run-change.txt\n" }
      );

      expect(processResult.status).toBe(1);
      expect(processResult.stderr).toContain(
        "Pinned MTRAG checkout integrity changed during the run"
      );
      expect(existsSync(outputPath)).toBe(false);
    },
    30_000
  );

  it("fails before evaluation when the isolated interpreter lacks dependencies", async () => {
    const fixture = await createMtragFixture();
    const badEvaluatorPython = join(fixture.root, "bad-evaluator-python");
    await writeFile(
      badEvaluatorPython,
      "#!/bin/sh\nprintf 'missing pytrec_eval\\n' >&2\nexit 1\n",
      "utf8"
    );
    await chmod(badEvaluatorPython, 0o755);
    const outputPath = join(fixture.root, "missing-dependency-result.json");
    const processResult = runFixture(
      fixture,
      outputPath,
      pinnedCommit,
      { evaluatorPython: badEvaluatorPython }
    );

    expect(processResult.status).toBe(1);
    expect(processResult.stderr).toContain(
      "Evaluator Python preflight failed"
    );
    expect(processResult.stderr).toContain("runner never installs them");
    expect(existsSync(outputPath)).toBe(false);
  });
});

interface MtragFixture {
  readonly root: string;
  readonly mtragDirectory: string;
  readonly binDirectory: string;
  readonly traceFreezePath: string;
  readonly traceRunCommit: string;
  readonly evaluatorPython: string;
}

async function expectMetricParserRejection(
  parser: "aggregate" | "per-query",
  contents: string
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "trace-mtrag-metric-parser-"));
  const inputPath = join(root, `${parser}.txt`);
  await writeFile(inputPath, contents, "utf8");
  const probe = `
import importlib.util
import pathlib
import sys

spec = importlib.util.spec_from_file_location("trace_mtrag_runner", sys.argv[1])
if spec is None or spec.loader is None:
    raise RuntimeError("Unable to load MTRAG runner")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
try:
    if sys.argv[2] == "aggregate":
        module.parse_aggregate_csv(pathlib.Path(sys.argv[3]))
    else:
        module.load_per_query_scores(pathlib.Path(sys.argv[3]))
except module.BenchmarkError as error:
    print(str(error))
    raise SystemExit(0)
raise SystemExit("Expected invalid metric to be rejected")
`;
  const result = spawnSync(
    pythonExecutable,
    ["-c", probe, runnerPath, parser, inputPath],
    {
      encoding: "utf8",
      timeout: 30_000
    }
  );
  if (result.error !== undefined) {
    throw result.error;
  }
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain(
    "must be finite and within [0, 1]"
  );
}

interface RunFixtureOptions {
  readonly initialMtragStatus?: string;
  readonly finalMtragStatus?: string;
  readonly evaluatorPython?: string;
}

function runFixture(
  fixture: MtragFixture,
  outputPath: string,
  commit: string,
  options: RunFixtureOptions = {}
): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
} {
  const result = spawnSync(
    pythonExecutable,
    [
      runnerPath,
      "--mtrag-dir",
      fixture.mtragDirectory,
      "--out",
      outputPath,
      "--trace-freeze",
      fixture.traceFreezePath,
      "--evaluator-python",
      options.evaluatorPython ?? fixture.evaluatorPython
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${fixture.binDirectory}:${process.env["PATH"] ?? ""}`,
        FAKE_GIT_COMMIT: commit,
        FAKE_MTRAG_DIRECTORY: realpathSync(fixture.mtragDirectory),
        FAKE_MTRAG_INITIAL_STATUS:
          options.initialMtragStatus ?? "",
        FAKE_MTRAG_FINAL_STATUS: options.finalMtragStatus ?? "",
        FAKE_MTRAG_STATUS_COUNTER: join(
          fixture.root,
          "mtrag-status-counter"
        ),
        TRACE_MTRAG_ALLOW_SYNTHETIC_FIXTURE: "1"
      },
      timeout: 30_000
    }
  );

  if (result.error !== undefined) {
    throw result.error;
  }
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr
  };
}

async function createMtragFixture(): Promise<MtragFixture> {
  const root = await mkdtemp(join(tmpdir(), "trace-mtrag-fiqa-runner-"));
  const mtragDirectory = join(root, "mtrag");
  const binDirectory = join(root, "bin");
  const corpusDirectory = join(
    mtragDirectory,
    "corpora",
    "passage_level"
  );
  const retrievalDirectory = join(
    mtragDirectory,
    "mtrag-human",
    "retrieval_tasks",
    "fiqa"
  );
  const qrelsDirectory = join(retrievalDirectory, "qrels");
  const evaluatorDirectory = join(
    mtragDirectory,
    "scripts",
    "evaluation"
  );

  await Promise.all([
    mkdir(binDirectory, { recursive: true }),
    mkdir(corpusDirectory, { recursive: true }),
    mkdir(qrelsDirectory, { recursive: true }),
    mkdir(evaluatorDirectory, { recursive: true })
  ]);

  await writeFile(
    join(mtragDirectory, "LICENSE"),
    "Apache License\nVersion 2.0, January 2004\n",
    "utf8"
  );
  await writeFakeGit(binDirectory);

  const queryIds: string[] = [];
  const turns = Array.from({ length: 27 }, () => 0);
  const lastQueries: string[] = [];
  const rewriteQueries: string[] = [];
  const qrels = ["query-id\tcorpus-id\tscore"];

  for (let index = 0; index < 180; index += 1) {
    const conversationIndex = index % 27;
    const turn = (turns[conversationIndex] ?? 0) + 1;
    const indexText = String(index);
    turns[conversationIndex] = turn;
    const taskId =
      `conversation-${conversationIndex.toString().padStart(2, "0")}` +
      `<::>${String(turn)}`;
    queryIds.push(taskId);
    lastQueries.push(
      JSON.stringify({
        _id: taskId,
        text: `|user|: ambiguous${indexText}`
      })
    );
    rewriteQueries.push(
      JSON.stringify({
        _id: taskId,
        text: `|user|: rewrite${indexText}`
      })
    );
    qrels.push(`${taskId}\tdoc-${indexText}\t1`);
  }

  await Promise.all([
    writeFile(
      join(retrievalDirectory, "fiqa_lastturn.jsonl"),
      `${lastQueries.join("\n")}\n`,
      "utf8"
    ),
    writeFile(
      join(retrievalDirectory, "fiqa_rewrite.jsonl"),
      `${rewriteQueries.join("\n")}\n`,
      "utf8"
    ),
    writeFile(
      join(qrelsDirectory, "dev.tsv"),
      `${qrels.join("\n")}\n`,
      "utf8"
    )
  ]);

  await writeCorpusZip(corpusDirectory);
  await Promise.all([
    writeFile(
      join(evaluatorDirectory, "format_checker.py"),
      fakeFormatChecker,
      "utf8"
    ),
    writeFile(
      join(evaluatorDirectory, "run_retrieval_eval.py"),
      fakeOfficialEvaluator,
      "utf8"
    ),
    writeFile(
      join(evaluatorDirectory, "judge_utils.py"),
      [
        "SIBLING_IMPORT_MARKER = ",
        '"pinned-judge-utils-loaded"\n'
      ].join(""),
      "utf8"
    ),
    writeFile(
      join(evaluatorDirectory, "requirements.txt"),
      "# synthetic official-evaluator fixture\n",
      "utf8"
    ),
    writeFile(
      join(evaluatorDirectory, "constraints.txt"),
      "# synthetic official-evaluator fixture\n",
      "utf8"
    )
  ]);

  const traceFixture = await createTraceFreezeFixture(root);
  const evaluatorPython = await writeEvaluatorPython(root);

  expect(queryIds).toHaveLength(180);
  expect(new Set(queryIds.map((id) => id.split("<::>")[0])).size).toBe(27);
  return {
    root,
    mtragDirectory,
    binDirectory,
    traceFreezePath: traceFixture.freezePath,
    traceRunCommit: traceFixture.runCommit,
    evaluatorPython
  };
}

async function writeFakeGit(binDirectory: string): Promise<void> {
  const path = join(binDirectory, "git");
  await writeFile(
    path,
    [
      "#!/bin/sh",
      'if [ "$1" = "-C" ] && [ "$2" = "$FAKE_MTRAG_DIRECTORY" ]; then',
      '  if [ "$3" = "rev-parse" ] && [ "$4" = "HEAD" ]; then',
      `    printf '%s\\n' "\${FAKE_GIT_COMMIT:-${pinnedCommit}}"`,
      "    exit 0",
      "  fi",
      '  if [ "$3" = "diff" ]; then',
      "    exit 0",
      "  fi",
      '  if [ "$3" = "status" ]; then',
      "    count=0",
      '    if [ -f "$FAKE_MTRAG_STATUS_COUNTER" ]; then',
      '      count=$(tr -d "\\n" < "$FAKE_MTRAG_STATUS_COUNTER")',
      "    fi",
      "    next=$((count + 1))",
      '    printf "%s\\n" "$next" > "$FAKE_MTRAG_STATUS_COUNTER"',
      '    if [ "$count" -eq 0 ]; then',
      '      printf "%s" "$FAKE_MTRAG_INITIAL_STATUS"',
      "    else",
      '      printf "%s" "$FAKE_MTRAG_FINAL_STATUS"',
      "    fi",
      "    exit 0",
      "  fi",
      '  printf "unexpected fake MTRAG git command: %s\\n" "$*" >&2',
      "  exit 2",
      "fi",
      `exec "${realGitExecutable}" "$@"`,
      ""
    ].join("\n"),
    "utf8"
  );
  await chmod(path, 0o755);
}

async function createTraceFreezeFixture(
  root: string
): Promise<{
  readonly freezePath: string;
  readonly runCommit: string;
}> {
  const traceDirectory = join(root, "trace");
  const configRelativePath =
    "eval/benchmark/official-v2/finqa-config.json";
  const preregistrationRelativePath =
    "eval/benchmark/official-v2/preregistration.md";
  const freezeRelativePath =
    "eval/benchmark/official-v2/freeze.json";
  const runnerRelativePath = "scripts/benchmark_mtrag_fiqa.py";
  const frozenPaths = [
    configRelativePath,
    preregistrationRelativePath,
    runnerRelativePath
  ].sort();

  await Promise.all([
    mkdir(join(traceDirectory, "eval", "benchmark", "official-v2"), {
      recursive: true
    }),
    mkdir(join(traceDirectory, "scripts"), { recursive: true })
  ]);
  await Promise.all([
    writeFile(
      join(traceDirectory, configRelativePath),
      `${JSON.stringify(
        {
          schemaVersion: "trace.finqa-official-preregistration.v1",
          benchmarkId: "trace-mtrag-fixture-benchmark"
        },
        null,
        2
      )}\n`,
      "utf8"
    ),
    writeFile(
      join(traceDirectory, preregistrationRelativePath),
      "# Frozen synthetic preregistration\n",
      "utf8"
    ),
    copyFile(runnerPath, join(traceDirectory, runnerRelativePath))
  ]);

  runGit(traceDirectory, ["init", "--object-format=sha1"]);
  runGit(traceDirectory, ["config", "user.name", "TRACE Test"]);
  runGit(traceDirectory, [
    "config",
    "user.email",
    "trace-test@example.invalid"
  ]);
  runGit(traceDirectory, ["add", "."]);
  runGit(traceDirectory, ["commit", "-m", "freeze benchmark definition"]);
  const definitionCommit = runGit(traceDirectory, [
    "rev-parse",
    "HEAD"
  ]).trim();
  const definitionTree = runGit(traceDirectory, [
    "rev-parse",
    `${definitionCommit}^{tree}`
  ]).trim();
  const pathSet = await hashFrozenPathSet(traceDirectory, frozenPaths);
  const freezePath = join(traceDirectory, freezeRelativePath);
  await writeFile(
    freezePath,
    `${JSON.stringify(
      {
        schemaVersion: "trace.official-benchmark-freeze.v1",
        benchmarkId: "trace-mtrag-fixture-benchmark",
        status: "frozen-before-registered-generation",
        definitionCommit,
        definitionTree,
        freezeManifestPath: freezeRelativePath,
        finQaConfigPath: configRelativePath,
        preregistrationPath: preregistrationRelativePath,
        frozenPathSetAlgorithm: "trace.freeze-tree-hash.v1",
        frozenPaths,
        frozenFileCount: frozenPaths.length,
        frozenPathSetSha256: pathSet,
        allowedHeadDelta: [freezeRelativePath],
        mtragRepositoryCommit: pinnedCommit
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  runGit(traceDirectory, ["add", freezeRelativePath]);
  runGit(traceDirectory, ["commit", "-m", "bind benchmark freeze"]);
  const runCommit = runGit(traceDirectory, ["rev-parse", "HEAD"]).trim();

  return { freezePath, runCommit };
}

async function hashFrozenPathSet(
  repository: string,
  paths: readonly string[]
): Promise<string> {
  const hash = createHash("sha256");
  hash.update("trace.freeze-tree-hash.v1\n");
  for (const path of paths) {
    const bytes = await readFile(join(repository, path));
    hash.update(`path:${String(path.length)}:${path}\n`);
    hash.update(`bytes:${String(bytes.length)}\n`);
    hash.update(bytes);
    hash.update("\n");
  }
  return hash.digest("hex");
}

async function writeEvaluatorPython(root: string): Promise<string> {
  const path = join(root, "fixture-evaluator-python");
  const preflight = JSON.stringify({
    executable: path,
    pythonVersion: "3.9.19",
    implementation: "CPython",
    prefix: join(root, "fixture-venv"),
    basePrefix: "/fixture/base-python",
    dependencies: {
      pandas: "2.2.3-fixture",
      pytrec_eval: "0.5-fixture",
      tqdm: "4.67.1-fixture"
    }
  });
  await writeFile(
    path,
    [
      "#!/bin/sh",
      'if [ "$1" = "-I" ] && [ "$2" = "-c" ] && [ "$#" -eq 3 ]; then',
      '  case "$3" in',
      '    *packages_distributions*)',
      '      printf "%s\\n" "Python 3.9 has no packages_distributions" >&2',
      "      exit 91",
      "      ;;",
      "  esac",
      `  printf '%s\\n' '${preflight}'`,
      "  exit 0",
      "fi",
      `exec "${pythonExecutable}" "$@"`,
      ""
    ].join("\n"),
    "utf8"
  );
  await chmod(path, 0o755);
  return path;
}

function runGit(repository: string, args: readonly string[]): string {
  const result = spawnSync(realGitExecutable, args, {
    cwd: repository,
    encoding: "utf8",
    timeout: 30_000
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr || result.stdout}`
    );
  }
  return result.stdout;
}

function findExecutable(name: string): string {
  for (const directory of (process.env["PATH"] ?? "").split(":")) {
    const candidate = join(directory, name);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Unable to find executable: ${name}`);
}

async function writeCorpusZip(corpusDirectory: string): Promise<void> {
  const rawPath = join(corpusDirectory, "fiqa.jsonl");
  const zipPath = `${rawPath}.zip`;
  const lines: string[] = [];
  const fillerCount = 61_022 - 180;
  for (let index = 0; index < 61_022; index += 1) {
    const isRelevant = index >= fillerCount;
    const indexText = String(index);
    const relevantIndexText = String(index - fillerCount);
    lines.push(
      JSON.stringify({
        _id: isRelevant
          ? `doc-${relevantIndexText}`
          : `filler-${indexText}`,
        title: "",
        text: isRelevant
          ? `user rewrite${relevantIndexText}`
          : `user fillerterm${indexText}`
      })
    );
  }
  await writeFile(rawPath, `${lines.join("\n")}\n`, "utf8");
  const zipResult = spawnSync(
    pythonExecutable,
    [
      "-c",
      [
        "import sys, zipfile",
        "with zipfile.ZipFile(sys.argv[2], 'w', zipfile.ZIP_DEFLATED) as archive:",
        "    archive.write(sys.argv[1], arcname='fiqa.jsonl')"
      ].join("\n"),
      rawPath,
      zipPath
    ],
    {
      encoding: "utf8",
      timeout: 30_000
    }
  );
  if (zipResult.error !== undefined) {
    throw zipResult.error;
  }
  if (zipResult.status !== 0) {
    throw new Error(
      `Unable to create synthetic FiQA zip: ${zipResult.stderr}`
    );
  }
  await unlink(rawPath);
}

const fakeFormatChecker = `\
import argparse
import json

parser = argparse.ArgumentParser()
parser.add_argument("--input_file", required=True)
parser.add_argument("--prediction_file", required=True)
parser.add_argument("--mode", required=True)
args = parser.parse_args()

def rows(path):
    with open(path, encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]

expected = rows(args.input_file)
predictions = rows(args.prediction_file)
valid = (
    args.mode == "retrieval_taska"
    and len(expected) == 180
    and [item["task_id"] for item in expected]
        == [item["task_id"] for item in predictions]
    and all(
        item.get("Collection")
        and 0 < len(item.get("contexts", [])) <= 10
        and all(
            isinstance(context.get("document_id"), str)
            and isinstance(context.get("score"), (int, float))
            for context in item["contexts"]
        )
        for item in predictions
    )
)
print("Format is valid for the eval script." if valid else "Found issues.")
`;

const fakeOfficialEvaluator = `\
import argparse
import csv
import json
import math
import os
from judge_utils import SIBLING_IMPORT_MARKER

if SIBLING_IMPORT_MARKER != "pinned-judge-utils-loaded":
    raise RuntimeError("Sibling judge_utils import was not preserved")

parser = argparse.ArgumentParser()
parser.add_argument("--input_file", required=True)
parser.add_argument("--output_file", required=True)
args = parser.parse_args()

script_dir = os.path.dirname(os.path.abspath(__file__))
qrels_path = os.path.join(
    script_dir,
    "../../human/retrieval_tasks_convid/fiqa/qrels/dev.tsv",
)
qrels = {}
with open(qrels_path, encoding="utf-8", newline="") as handle:
    for row in csv.DictReader(handle, delimiter="\\t"):
        if int(row["score"]) > 0:
            qrels.setdefault(row["query-id"], set()).add(row["corpus-id"])

rows = []
with open(args.input_file, encoding="utf-8") as handle:
    for line in handle:
        if not line.strip():
            continue
        item = json.loads(line)
        ranked = [
            context["document_id"]
            for context in sorted(
                item["contexts"],
                key=lambda context: (
                    -float(context["score"]),
                    context["document_id"],
                ),
            )
        ]
        relevant = qrels[item["task_id"]]
        scores = {}
        for cutoff in (1, 3, 5):
            found = [
                rank
                for rank, document_id in enumerate(ranked[:cutoff], start=1)
                if document_id in relevant
            ]
            scores[f"recall_{cutoff}"] = len(found) / len(relevant)
            scores[f"ndcg_cut_{cutoff}"] = (
                sum(1 / math.log2(rank + 1) for rank in found)
                / sum(
                    1 / math.log2(rank + 1)
                    for rank in range(1, min(len(relevant), cutoff) + 1)
                )
            )
        item["retriever_scores"] = scores
        rows.append(item)

with open(args.output_file, "w", encoding="utf-8") as handle:
    for item in rows:
        handle.write(json.dumps(item, sort_keys=True) + "\\n")

recall = [
    sum(item["retriever_scores"][f"recall_{cutoff}"] for item in rows)
    / len(rows)
    for cutoff in (1, 3, 5)
]
ndcg = [
    sum(item["retriever_scores"][f"ndcg_cut_{cutoff}"] for item in rows)
    / len(rows)
    for cutoff in (1, 3, 5)
]
aggregate_path = os.path.splitext(args.output_file)[0] + "_aggregate.csv"
with open(aggregate_path, "w", encoding="utf-8", newline="") as handle:
    writer = csv.DictWriter(
        handle,
        fieldnames=["nDCG", "Recall", "collection", "count"],
    )
    writer.writeheader()
    for collection in (rows[0]["Collection"], "all"):
        writer.writerow({
            "nDCG": str(ndcg),
            "Recall": str(recall),
            "collection": collection,
            "count": len(rows),
        })
`;
