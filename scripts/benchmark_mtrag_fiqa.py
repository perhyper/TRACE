#!/usr/bin/env python3
"""Run the pinned, public MTRAG FiQA retrieval development benchmark.

The runner deliberately keeps downloaded data and generated predictions outside
TRACE. It uses only Python's standard library for corpus indexing and retrieval,
then invokes the evaluator and format checker shipped by the pinned MTRAG
checkout.
"""

from __future__ import annotations

import argparse
import ast
import contextlib
import csv
import hashlib
import json
import math
import os
import platform
import random
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Mapping, Sequence


PINNED_MTRAG_COMMIT = "cc5b1d481b391181b89f7ced860308482e785463"
EXPECTED_PASSAGE_COUNT = 61_022
EXPECTED_QUERY_COUNT = 180
EXPECTED_CONVERSATION_COUNT = 27
BOOTSTRAP_REPLICATES = 10_000
BOOTSTRAP_SEED = 20_260_728
OUTPUT_CONTEXTS = 5
SINGLE_QUERY_CANDIDATES = 10
RRF_SOURCE_DEPTH = 5
RRF_K = 60
COLLECTION = "mt-rag-fiqa-beir-elser-512-100-20240501"
QUERY_TOKEN_PATTERN = re.compile(r"[A-Za-z0-9]+")
TASK_ID_SEPARATOR = "<::>"
FORMAT_SUCCESS_MARKER = "Format is valid for the eval script."
EVALUATOR_SCRIPT_LAUNCHER = """\
import pathlib
import runpy
import sys

script = pathlib.Path(sys.argv[1]).resolve(strict=True)
sys.dont_write_bytecode = True
sys.path.insert(0, str(script.parent))
sys.argv = [str(script), *sys.argv[2:]]
runpy.run_path(str(script), run_name="__main__")
"""
TRACE_FREEZE_SCHEMA_VERSION = "trace.official-benchmark-freeze.v1"
TRACE_FREEZE_STATUS = "frozen-before-registered-generation"
TRACE_FREEZE_RELATIVE_PATH = Path(
    "eval/benchmark/official-v2/freeze.json"
)
TRACE_RUNNER_RELATIVE_PATH = Path("scripts/benchmark_mtrag_fiqa.py")
TRACE_FROZEN_PATH_SET_ALGORITHM = "trace.freeze-tree-hash.v1"
SHA256_PATTERN = re.compile(r"^[a-f0-9]{64}$")
GIT_OBJECT_PATTERN = re.compile(r"^[a-f0-9]{40}$")

RELATIVE_PATHS = {
    "license": Path("LICENSE"),
    "corpus": Path("corpora/passage_level/fiqa.jsonl.zip"),
    "lastTurnQueries": Path(
        "mtrag-human/retrieval_tasks/fiqa/fiqa_lastturn.jsonl"
    ),
    "officialRewriteQueries": Path(
        "mtrag-human/retrieval_tasks/fiqa/fiqa_rewrite.jsonl"
    ),
    "qrels": Path("mtrag-human/retrieval_tasks/fiqa/qrels/dev.tsv"),
    "formatChecker": Path("scripts/evaluation/format_checker.py"),
    "officialEvaluator": Path("scripts/evaluation/run_retrieval_eval.py"),
    "judgeUtils": Path("scripts/evaluation/judge_utils.py"),
    "evaluatorRequirements": Path("scripts/evaluation/requirements.txt"),
    "evaluatorConstraints": Path("scripts/evaluation/constraints.txt"),
}

PINNED_INPUT_SHA256 = {
    "license": "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4",
    "corpus": "59f7cf5b043abe007fdb6521eb281bf055524de4376466e9cb4808466e761ee9",
    "lastTurnQueries": (
        "c491ac98e0ae1bc9f5db26e42fdcbb815ef7111b1fcf26794a7481d6c19ee2e6"
    ),
    "officialRewriteQueries": (
        "88706f60953539e3927b05e3e6c20b39e4d9211df9247cd7de4035ae50ac5f15"
    ),
    "qrels": "a10ec0b5cba634d6c4ad02dd86de715a258ebd313dbcf5fa2d0a77bb0e121abc",
    "formatChecker": (
        "1f4dee1efcb56a9dcf4b987cad1d7ac24db7df22d9f57862ae0d3d89525208f0"
    ),
    "officialEvaluator": (
        "1e6abc6f084220446283011c9fd91cf80d45675508cb9977c60f554176eae3ba"
    ),
    "judgeUtils": (
        "222bd11dc06fcf63144aa09a23ecd7ce8ef2f2bab90bf2943ecabc3e4fd23669"
    ),
    "evaluatorRequirements": (
        "713165bfaae869b99f33731bd54d7a99f06051aa30d2db648d595c4db5ae0151"
    ),
    "evaluatorConstraints": (
        "db814e18c744322cde9ab0d66ef626e6ea26db92bfacfdd839629f8764b57199"
    ),
}
PINNED_CORPUS_MEMBER_SHA256 = (
    "6cf1843115e401b3b33233f34fa1534000095f81a5122508216f4c29df6fff04"
)
PINNED_PREDICTION_SHA256 = {
    "last-turn": (
        "4e9914154f679e6bc7c949796eda15d00631955dcb1e2e6eb31adab4841cae50"
    ),
    "official-reference-rewrite": (
        "4b8db646fea79f048ccd690729f75800800caac9ef08066fe6280060d0c75eff"
    ),
    "deterministic-rrf-union": (
        "c41bccc9e6682c52412085896e57ad3d72e9d514358c2bca31e4098ba9aa632f"
    ),
    "qrels-best-of-diagnostic": (
        "39fa072802b14b2b590afb6968480436e3404dfe0fed45ce622786fc64777411"
    ),
}
PINNED_OFFICIAL_METRICS = {
    "last-turn": {
        "Recall@1": 0.03630,
        "Recall@3": 0.07769,
        "Recall@5": 0.11287,
        "nDCG@1": 0.08889,
        "nDCG@3": 0.08087,
        "nDCG@5": 0.09797,
    },
    "official-reference-rewrite": {
        "Recall@1": 0.04630,
        "Recall@3": 0.10065,
        "Recall@5": 0.14157,
        "nDCG@1": 0.10556,
        "nDCG@3": 0.10063,
        "nDCG@5": 0.11956,
    },
    "deterministic-rrf-union": {
        "Recall@1": 0.04185,
        "Recall@3": 0.09574,
        "Recall@5": 0.13185,
        "nDCG@1": 0.10556,
        "nDCG@3": 0.09699,
        "nDCG@5": 0.11236,
    },
    "qrels-best-of-diagnostic": {
        "Recall@1": 0.05389,
        "Recall@3": 0.12120,
        "Recall@5": 0.16704,
        "nDCG@1": 0.12778,
        "nDCG@3": 0.12282,
        "nDCG@5": 0.14385,
    },
}
PINNED_HIT_DIAGNOSTICS = {
    "hitAt5": {
        "last-turn": 38,
        "official-reference-rewrite": 49,
        "deterministic-rrf-union": 45,
    },
    "vsLastTurn": {
        "official-reference-rewrite": {"rescued": 19, "lost": 8},
        "deterministic-rrf-union": {"rescued": 13, "lost": 6},
    },
}

OFFICIAL_METRIC_FIELDS = {
    "Recall@1": "recall_1",
    "Recall@3": "recall_3",
    "Recall@5": "recall_5",
    "nDCG@1": "ndcg_cut_1",
    "nDCG@3": "ndcg_cut_3",
    "nDCG@5": "ndcg_cut_5",
}


class BenchmarkError(RuntimeError):
    """A reproducibility or benchmark-contract failure."""


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Run the pinned MTRAG FiQA retrieval development benchmark "
            "without committing public data or generated results."
        )
    )
    parser.add_argument(
        "--mtrag-dir",
        type=Path,
        required=True,
        help="Checkout of IBM/mt-rag-benchmark at the required commit.",
    )
    parser.add_argument(
        "--out",
        type=Path,
        required=True,
        help="New JSON result path. Existing files are never overwritten.",
    )
    parser.add_argument(
        "--trace-freeze",
        type=Path,
        required=True,
        help=(
            "Committed TRACE official-v2 freeze manifest at the exact "
            "single freeze commit."
        ),
    )
    parser.add_argument(
        "--evaluator-python",
        type=Path,
        required=True,
        help=(
            "Pre-provisioned Python interpreter containing pandas, "
            "pytrec_eval, and tqdm. The runner never installs dependencies."
        ),
    )
    return parser.parse_args(argv)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def stable_json_line(value: Mapping[str, Any]) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )


def utc_timestamp() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def git_text(
    repository: Path,
    arguments: Sequence[str],
    *,
    timeout_seconds: int = 30,
) -> str:
    git = shutil.which("git")
    if git is None:
        raise BenchmarkError("git is required for benchmark integrity checks")
    process = subprocess.run(
        [git, "-C", str(repository), *arguments],
        check=False,
        capture_output=True,
        text=True,
        timeout=timeout_seconds,
    )
    if process.returncode != 0:
        raise BenchmarkError(
            f"git {' '.join(arguments)} failed in {repository}: "
            f"{process.stderr.strip() or process.stdout.strip()}"
        )
    return process.stdout


def git_bytes(
    repository: Path,
    arguments: Sequence[str],
    *,
    timeout_seconds: int = 30,
) -> bytes:
    git = shutil.which("git")
    if git is None:
        raise BenchmarkError("git is required for benchmark integrity checks")
    process = subprocess.run(
        [git, "-C", str(repository), *arguments],
        check=False,
        capture_output=True,
        timeout=timeout_seconds,
    )
    if process.returncode != 0:
        message = (
            process.stderr.decode("utf-8", errors="replace").strip()
            or process.stdout.decode("utf-8", errors="replace").strip()
        )
        raise BenchmarkError(
            f"git {' '.join(arguments)} failed in {repository}: {message}"
        )
    return process.stdout


def git_status_snapshot(repository: Path) -> str:
    return git_text(
        repository,
        ["status", "--porcelain", "--untracked-files=all"],
    )


def repository_relative_path(repository: Path, path: Path) -> str:
    try:
        relative = path.resolve().relative_to(repository.resolve())
    except ValueError as error:
        raise BenchmarkError(
            f"Path must stay inside TRACE repository {repository}: {path}"
        ) from error
    if relative == Path("."):
        raise BenchmarkError(f"Expected a file path inside {repository}: {path}")
    return relative.as_posix()


def validate_freeze_relative_path(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise BenchmarkError(f"TRACE freeze {label} must be a relative path")
    if value != value.strip() or "\\" in value:
        raise BenchmarkError(
            f"TRACE freeze {label} must be a normalized POSIX path"
        )
    path = Path(value)
    if path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        raise BenchmarkError(
            f"TRACE freeze {label} must not be absolute or traverse parents"
        )
    return path.as_posix()


def parse_strict_json_bytes(value: bytes, label: str) -> Any:
    def reject_duplicate_keys(
        pairs: Sequence[tuple[str, Any]],
    ) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, item in pairs:
            if key in result:
                raise BenchmarkError(f"{label} repeats JSON key {key!r}")
            result[key] = item
        return result

    try:
        return json.loads(
            value.decode("utf-8"),
            object_pairs_hook=reject_duplicate_keys,
        )
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise BenchmarkError(f"Invalid {label} JSON: {error}") from error


def path_is_covered(path: str, frozen_paths: Sequence[str]) -> bool:
    return any(
        path == frozen_path
        or path.startswith(f"{frozen_path.rstrip('/')}/")
        for frozen_path in frozen_paths
    )


def frozen_path_set_sha256(
    repository: Path,
    definition_commit: str,
    files: Sequence[str],
) -> str:
    digest = hashlib.sha256()
    digest.update(f"{TRACE_FROZEN_PATH_SET_ALGORITHM}\n".encode())
    for path in files:
        file_bytes = git_bytes(
            repository,
            ["show", f"{definition_commit}:{path}"],
        )
        digest.update(f"path:{len(path)}:{path}\n".encode())
        digest.update(f"bytes:{len(file_bytes)}\n".encode())
        digest.update(file_bytes)
        digest.update(b"\n")
    return digest.hexdigest()


def validate_trace_freeze(freeze_path: Path) -> dict[str, Any]:
    freeze_path = freeze_path.resolve()
    if not freeze_path.is_file():
        raise BenchmarkError(
            f"TRACE official-v2 freeze manifest is missing: {freeze_path}"
        )
    trace_root = Path(
        git_text(
            freeze_path.parent,
            ["rev-parse", "--show-toplevel"],
        ).strip()
    ).resolve()
    freeze_relative_path = repository_relative_path(trace_root, freeze_path)
    if freeze_relative_path != TRACE_FREEZE_RELATIVE_PATH.as_posix():
        raise BenchmarkError(
            "TRACE freeze must be the official-v2 manifest at "
            f"{TRACE_FREEZE_RELATIVE_PATH}"
        )

    trace_status = git_status_snapshot(trace_root)
    if trace_status:
        raise BenchmarkError(
            "TRACE worktree must be clean before the official MTRAG run; "
            f"git status was:\n{trace_status}"
        )

    freeze_bytes = freeze_path.read_bytes()
    record = parse_strict_json_bytes(freeze_bytes, "TRACE freeze")
    if not isinstance(record, dict):
        raise BenchmarkError("TRACE freeze JSON must be an object")
    expected_keys = {
        "schemaVersion",
        "benchmarkId",
        "status",
        "definitionCommit",
        "definitionTree",
        "freezeManifestPath",
        "finQaConfigPath",
        "preregistrationPath",
        "frozenPathSetAlgorithm",
        "frozenPaths",
        "frozenFileCount",
        "frozenPathSetSha256",
        "allowedHeadDelta",
        "mtragRepositoryCommit",
    }
    if set(record) != expected_keys:
        raise BenchmarkError(
            "TRACE freeze schema keys differ from the official-v2 contract: "
            f"missing={sorted(expected_keys - set(record))}, "
            f"unexpected={sorted(set(record) - expected_keys)}"
        )

    if record["schemaVersion"] != TRACE_FREEZE_SCHEMA_VERSION:
        raise BenchmarkError("TRACE freeze schemaVersion mismatch")
    if record["status"] != TRACE_FREEZE_STATUS:
        raise BenchmarkError("TRACE freeze status mismatch")
    benchmark_id = record["benchmarkId"]
    if not isinstance(benchmark_id, str) or not benchmark_id.strip():
        raise BenchmarkError("TRACE freeze benchmarkId must be non-empty")
    definition_commit = record["definitionCommit"]
    definition_tree = record["definitionTree"]
    if (
        not isinstance(definition_commit, str)
        or GIT_OBJECT_PATTERN.fullmatch(definition_commit) is None
        or not isinstance(definition_tree, str)
        or GIT_OBJECT_PATTERN.fullmatch(definition_tree) is None
    ):
        raise BenchmarkError(
            "TRACE freeze definition commit/tree must be 40-hex git objects"
        )
    if record["frozenPathSetAlgorithm"] != TRACE_FROZEN_PATH_SET_ALGORITHM:
        raise BenchmarkError("TRACE freeze path-set hash algorithm mismatch")
    if record["mtragRepositoryCommit"] != PINNED_MTRAG_COMMIT:
        raise BenchmarkError(
            "TRACE freeze MTRAG repository commit differs from the runner pin"
        )
    frozen_path_set_hash = record["frozenPathSetSha256"]
    if (
        not isinstance(frozen_path_set_hash, str)
        or SHA256_PATTERN.fullmatch(frozen_path_set_hash) is None
    ):
        raise BenchmarkError(
            "TRACE freeze frozenPathSetSha256 must be lowercase SHA-256"
        )
    frozen_file_count = record["frozenFileCount"]
    if (
        not isinstance(frozen_file_count, int)
        or isinstance(frozen_file_count, bool)
        or frozen_file_count <= 0
    ):
        raise BenchmarkError("TRACE freeze frozenFileCount must be positive")

    freeze_manifest_path = validate_freeze_relative_path(
        record["freezeManifestPath"],
        "freezeManifestPath",
    )
    config_path = validate_freeze_relative_path(
        record["finQaConfigPath"],
        "finQaConfigPath",
    )
    preregistration_path = validate_freeze_relative_path(
        record["preregistrationPath"],
        "preregistrationPath",
    )
    if freeze_manifest_path != freeze_relative_path:
        raise BenchmarkError(
            "TRACE freeze path differs from its committed path lock"
        )
    frozen_paths_value = record["frozenPaths"]
    if not isinstance(frozen_paths_value, list) or not frozen_paths_value:
        raise BenchmarkError("TRACE freeze frozenPaths must be non-empty")
    frozen_paths = [
        validate_freeze_relative_path(value, f"frozenPaths[{index}]")
        for index, value in enumerate(frozen_paths_value)
    ]
    if len(set(frozen_paths)) != len(frozen_paths):
        raise BenchmarkError("TRACE freeze frozenPaths must be unique")
    for required_path in (
        config_path,
        preregistration_path,
        TRACE_RUNNER_RELATIVE_PATH.as_posix(),
    ):
        if not path_is_covered(required_path, frozen_paths):
            raise BenchmarkError(
                f"TRACE freeze path set does not cover {required_path}"
            )
    allowed_head_delta = record["allowedHeadDelta"]
    if allowed_head_delta != [freeze_manifest_path]:
        raise BenchmarkError(
            "TRACE freeze may allow only its own manifest as the HEAD delta"
        )

    current_head = git_text(trace_root, ["rev-parse", "HEAD"]).strip()
    observed_definition_tree = git_text(
        trace_root,
        ["rev-parse", f"{definition_commit}^{{tree}}"],
    ).strip()
    if observed_definition_tree != definition_tree:
        raise BenchmarkError("TRACE definition tree differs from the freeze lock")
    committed_freeze_bytes = git_bytes(
        trace_root,
        ["show", f"HEAD:{freeze_relative_path}"],
    )
    if committed_freeze_bytes != freeze_bytes:
        raise BenchmarkError(
            "TRACE freeze manifest is not the exact committed HEAD blob"
        )
    commit_distance_text = git_text(
        trace_root,
        ["rev-list", "--count", f"{definition_commit}..HEAD"],
    ).strip()
    try:
        commit_distance = int(commit_distance_text)
    except ValueError as error:
        raise BenchmarkError(
            f"Invalid TRACE freeze commit distance: {commit_distance_text}"
        ) from error
    if current_head == definition_commit or commit_distance != 1:
        raise BenchmarkError(
            "TRACE run HEAD must be the single freeze commit immediately "
            "after the definition commit"
        )
    git_text(
        trace_root,
        ["merge-base", "--is-ancestor", definition_commit, "HEAD"],
    )
    changed_paths = sorted(
        line
        for line in git_text(
            trace_root,
            ["diff", "--name-only", definition_commit, "HEAD"],
        ).splitlines()
        if line
    )
    if changed_paths != [freeze_manifest_path]:
        raise BenchmarkError(
            "TRACE freeze commit changed paths other than freeze.json"
        )

    frozen_files = sorted(
        line
        for line in git_text(
            trace_root,
            [
                "ls-tree",
                "-r",
                "--name-only",
                definition_commit,
                "--",
                *frozen_paths,
            ],
        ).splitlines()
        if line
    )
    if len(frozen_files) != frozen_file_count:
        raise BenchmarkError(
            "TRACE frozen file count mismatch: "
            f"expected {frozen_file_count}, observed {len(frozen_files)}"
        )
    observed_path_set_hash = frozen_path_set_sha256(
        trace_root,
        definition_commit,
        frozen_files,
    )
    if observed_path_set_hash != frozen_path_set_hash:
        raise BenchmarkError(
            "TRACE frozen path-set SHA-256 differs from the freeze lock"
        )

    working_path_set_hash = hashlib.sha256()
    working_path_set_hash.update(
        f"{TRACE_FROZEN_PATH_SET_ALGORITHM}\n".encode()
    )
    for path in frozen_files:
        value = (trace_root / path).read_bytes()
        working_path_set_hash.update(f"path:{len(path)}:{path}\n".encode())
        working_path_set_hash.update(f"bytes:{len(value)}\n".encode())
        working_path_set_hash.update(value)
        working_path_set_hash.update(b"\n")
    if working_path_set_hash.hexdigest() != frozen_path_set_hash:
        raise BenchmarkError(
            "TRACE frozen working files differ from the definition commit"
        )

    if TRACE_RUNNER_RELATIVE_PATH.as_posix() not in frozen_files:
        raise BenchmarkError(
            "TRACE frozen tracked file set omits the MTRAG runner"
        )
    frozen_runner_bytes = git_bytes(
        trace_root,
        [
            "show",
            f"{definition_commit}:{TRACE_RUNNER_RELATIVE_PATH.as_posix()}",
        ],
    )
    frozen_runner_sha256 = sha256_bytes(frozen_runner_bytes)
    running_runner_sha256 = sha256_file(Path(__file__).resolve())
    if running_runner_sha256 != frozen_runner_sha256:
        raise BenchmarkError(
            "Executing MTRAG runner differs from the frozen definition"
        )

    config_value = parse_strict_json_bytes(
        (trace_root / config_path).read_bytes(),
        "FinQA official config",
    )
    if (
        not isinstance(config_value, dict)
        or config_value.get("benchmarkId") != benchmark_id
    ):
        raise BenchmarkError(
            "TRACE freeze benchmarkId differs from the frozen FinQA config"
        )

    return {
        "schemaVersion": record["schemaVersion"],
        "benchmarkId": benchmark_id,
        "status": record["status"],
        "manifestPath": freeze_relative_path,
        "manifestSha256": sha256_bytes(freeze_bytes),
        "definitionCommit": definition_commit,
        "definitionTree": definition_tree,
        "runCommit": current_head,
        "frozenPathSetAlgorithm": record["frozenPathSetAlgorithm"],
        "frozenPathSetSha256": observed_path_set_hash,
        "frozenFileCount": len(frozen_files),
        "runnerPath": TRACE_RUNNER_RELATIVE_PATH.as_posix(),
        "frozenRunnerSha256": frozen_runner_sha256,
    }


def preflight_evaluator_python(evaluator_python: Path) -> dict[str, Any]:
    evaluator_python = Path(os.path.abspath(evaluator_python))
    if not evaluator_python.is_file() or not os.access(
        evaluator_python, os.X_OK
    ):
        raise BenchmarkError(
            "Evaluator Python must be an existing executable file: "
            f"{evaluator_python}"
        )

    preflight = r"""
import importlib
import importlib.metadata
import json
import platform
import sys

dependencies = {}
for module_name, distribution_name in (
    ("pandas", "pandas"),
    ("pytrec_eval", "pytrec_eval"),
    ("tqdm", "tqdm"),
):
    importlib.import_module(module_name)
    version = importlib.metadata.version(distribution_name)
    dependencies[module_name] = version

print(json.dumps({
    "executable": sys.executable,
    "pythonVersion": platform.python_version(),
    "implementation": platform.python_implementation(),
    "prefix": sys.prefix,
    "basePrefix": sys.base_prefix,
    "dependencies": dependencies,
}, sort_keys=True))
"""
    process = subprocess.run(
        [str(evaluator_python), "-I", "-c", preflight],
        check=False,
        capture_output=True,
        text=True,
        timeout=30,
    )
    if process.returncode != 0:
        raise BenchmarkError(
            "Evaluator Python preflight failed; provision pandas, "
            "pytrec_eval, and tqdm before running "
            "(the runner never installs them): "
            f"{process.stderr.strip() or process.stdout.strip()}"
        )
    try:
        value = json.loads(process.stdout)
    except json.JSONDecodeError as error:
        raise BenchmarkError(
            "Evaluator Python preflight did not return valid JSON"
        ) from error
    if not isinstance(value, dict):
        raise BenchmarkError("Evaluator Python preflight result must be an object")
    dependencies = value.get("dependencies")
    if (
        not isinstance(dependencies, dict)
        or set(dependencies) != {"pandas", "pytrec_eval", "tqdm"}
        or any(
            not isinstance(version, str) or not version
            for version in dependencies.values()
        )
    ):
        raise BenchmarkError(
            "Evaluator Python preflight did not report exact dependency versions"
        )
    reported_executable = value.get("executable")
    if not isinstance(reported_executable, str) or not reported_executable:
        raise BenchmarkError(
            "Evaluator Python preflight omitted sys.executable"
        )
    reported_path = Path(os.path.abspath(reported_executable))
    canonical_requested_path = (
        evaluator_python.parent.resolve() / evaluator_python.name
    )
    canonical_reported_path = (
        reported_path.parent.resolve() / reported_path.name
    )
    if canonical_reported_path != canonical_requested_path:
        raise BenchmarkError(
            "Evaluator Python reported a different executable: "
            f"requested {evaluator_python}, reported {reported_path}"
        )
    for label in ("pythonVersion", "implementation", "prefix", "basePrefix"):
        if not isinstance(value.get(label), str) or not value[label]:
            raise BenchmarkError(
                f"Evaluator Python preflight omitted {label}"
            )

    return {
        "requestedPath": str(evaluator_python),
        "reportedExecutable": reported_executable,
        "executableSha256": sha256_file(evaluator_python),
        "pythonVersion": value["pythonVersion"],
        "implementation": value["implementation"],
        "prefix": value["prefix"],
        "basePrefix": value["basePrefix"],
        "isolatedFlag": "-I",
        "dependencies": {
            "pandas": dependencies["pandas"],
            "pytrec_eval": dependencies["pytrec_eval"],
            "tqdm": dependencies["tqdm"],
        },
    }


def require_files(mtrag_dir: Path) -> dict[str, Path]:
    if not mtrag_dir.is_dir():
        raise BenchmarkError(f"MTRAG directory does not exist: {mtrag_dir}")

    resolved: dict[str, Path] = {}
    for label, relative_path in RELATIVE_PATHS.items():
        path = mtrag_dir / relative_path
        if not path.is_file():
            raise BenchmarkError(
                f"Required pinned MTRAG file is missing ({label}): {path}"
            )
        resolved[label] = path
    return resolved


def verify_pinned_commit(mtrag_dir: Path) -> str:
    git = shutil.which("git")
    if git is None:
        raise BenchmarkError("git is required to verify the MTRAG checkout")

    process = subprocess.run(
        [git, "-C", str(mtrag_dir), "rev-parse", "HEAD"],
        check=False,
        capture_output=True,
        text=True,
        timeout=30,
    )
    if process.returncode != 0:
        raise BenchmarkError(
            "Unable to resolve the MTRAG checkout commit: "
            f"{process.stderr.strip() or process.stdout.strip()}"
        )

    commit = process.stdout.strip()
    if commit != PINNED_MTRAG_COMMIT:
        raise BenchmarkError(
            "MTRAG commit mismatch: "
            f"expected {PINNED_MTRAG_COMMIT}, observed {commit}"
        )
    return commit


def verify_required_files_match_commit(mtrag_dir: Path) -> None:
    git = shutil.which("git")
    if git is None:
        raise BenchmarkError("git is required to verify pinned MTRAG files")
    process = subprocess.run(
        [
            git,
            "-C",
            str(mtrag_dir),
            "diff",
            "--quiet",
            PINNED_MTRAG_COMMIT,
            "--",
            *[str(path) for path in RELATIVE_PATHS.values()],
        ],
        check=False,
        capture_output=True,
        text=True,
        timeout=30,
    )
    if process.returncode == 1:
        raise BenchmarkError(
            "One or more required MTRAG files differ from the pinned commit"
        )
    if process.returncode != 0:
        raise BenchmarkError(
            "Unable to verify required MTRAG files against the pinned commit: "
            f"{process.stderr.strip() or process.stdout.strip()}"
        )


def validate_license_file(path: Path) -> None:
    prefix = path.read_text(encoding="utf-8", errors="replace")[:1_000]
    if "Apache License" not in prefix or "Version 2.0" not in prefix:
        raise BenchmarkError(
            "Pinned MTRAG LICENSE does not declare Apache License 2.0"
        )


def verify_pinned_input_hashes(
    mtrag_dir: Path,
    observed: Mapping[str, str],
) -> bool:
    mismatches = {
        label: {
            "expected": expected,
            "observed": observed.get(label),
        }
        for label, expected in PINNED_INPUT_SHA256.items()
        if observed.get(label) != expected
    }
    if not mismatches:
        return True

    synthetic_test_allowed = (
        os.environ.get("TRACE_MTRAG_ALLOW_SYNTHETIC_FIXTURE") == "1"
        and not (mtrag_dir / ".git").exists()
    )
    if synthetic_test_allowed:
        return False
    raise BenchmarkError(
        "Pinned MTRAG input SHA-256 mismatch: "
        f"{stable_json_line(mismatches)}"
    )


def validate_canonical_public_results(
    *,
    corpus_member_sha256: str,
    evaluations: Mapping[str, Mapping[str, Any]],
    hit_diagnostics: Mapping[str, Any],
) -> None:
    if corpus_member_sha256 != PINNED_CORPUS_MEMBER_SHA256:
        raise BenchmarkError(
            "Uncompressed FiQA corpus member SHA-256 mismatch: "
            f"expected {PINNED_CORPUS_MEMBER_SHA256}, "
            f"observed {corpus_member_sha256}"
        )
    for arm_id, expected_hash in PINNED_PREDICTION_SHA256.items():
        evaluation = evaluations[arm_id]
        observed_hash = evaluation["predictionSha256"]
        if observed_hash != expected_hash:
            raise BenchmarkError(
                f"Canonical {arm_id} prediction SHA-256 changed: "
                f"expected {expected_hash}, observed {observed_hash}"
            )
        observed_metrics = evaluation["metrics"]
        for metric, expected_value in PINNED_OFFICIAL_METRICS[arm_id].items():
            observed_value = observed_metrics[metric]
            if abs(observed_value - expected_value) > 1e-12:
                raise BenchmarkError(
                    f"Canonical {arm_id} {metric} changed: "
                    f"expected {expected_value}, observed {observed_value}"
                )
    if hit_diagnostics != PINNED_HIT_DIAGNOSTICS:
        raise BenchmarkError(
            "Canonical hit/rescue/loss diagnostics changed: "
            f"expected {stable_json_line(PINNED_HIT_DIAGNOSTICS)}, "
            f"observed {stable_json_line(hit_diagnostics)}"
        )


def load_queries(path: Path) -> list[dict[str, str]]:
    queries: list[dict[str, str]] = []
    seen: set[str] = set()
    with path.open("r", encoding="utf-8") as handle:
        for line_number, raw_line in enumerate(handle, start=1):
            if not raw_line.strip():
                continue
            try:
                item = json.loads(raw_line)
            except json.JSONDecodeError as error:
                raise BenchmarkError(
                    f"Invalid query JSON at {path}:{line_number}: {error}"
                ) from error
            query_id = item.get("_id")
            text = item.get("text")
            if not isinstance(query_id, str) or not query_id:
                raise BenchmarkError(
                    f"Missing query _id at {path}:{line_number}"
                )
            if not isinstance(text, str) or not text.strip():
                raise BenchmarkError(
                    f"Missing query text at {path}:{line_number}"
                )
            if query_id in seen:
                raise BenchmarkError(f"Duplicate query id in {path}: {query_id}")
            seen.add(query_id)
            queries.append({"taskId": query_id, "text": text})

    if len(queries) != EXPECTED_QUERY_COUNT:
        raise BenchmarkError(
            f"Expected {EXPECTED_QUERY_COUNT} queries in {path}, "
            f"observed {len(queries)}"
        )
    return queries


def conversation_id(task_id: str) -> str:
    if TASK_ID_SEPARATOR not in task_id:
        raise BenchmarkError(
            f"MTRAG task id lacks {TASK_ID_SEPARATOR!r}: {task_id}"
        )
    value, turn = task_id.rsplit(TASK_ID_SEPARATOR, maxsplit=1)
    if not value or not turn:
        raise BenchmarkError(f"Invalid MTRAG task id: {task_id}")
    return value


def validate_query_alignment(
    last_turn: Sequence[Mapping[str, str]],
    official_rewrite: Sequence[Mapping[str, str]],
) -> list[str]:
    last_ids = [item["taskId"] for item in last_turn]
    rewrite_ids = [item["taskId"] for item in official_rewrite]
    if last_ids != rewrite_ids:
        raise BenchmarkError(
            "Last-turn and official-reference rewrite query ids or order differ"
        )

    conversations = sorted({conversation_id(task_id) for task_id in last_ids})
    if len(conversations) != EXPECTED_CONVERSATION_COUNT:
        raise BenchmarkError(
            f"Expected {EXPECTED_CONVERSATION_COUNT} FiQA conversations, "
            f"observed {len(conversations)}"
        )
    return conversations


def load_qrels(path: Path, expected_query_ids: set[str]) -> dict[str, set[str]]:
    qrels: dict[str, set[str]] = {}
    with path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle, delimiter="\t")
        required = {"query-id", "corpus-id", "score"}
        if reader.fieldnames is None or not required.issubset(reader.fieldnames):
            raise BenchmarkError(
                f"Qrels header must contain {sorted(required)}: {path}"
            )
        for row_number, row in enumerate(reader, start=2):
            query_id = row["query-id"]
            document_id = row["corpus-id"]
            try:
                score = int(row["score"])
            except (TypeError, ValueError) as error:
                raise BenchmarkError(
                    f"Invalid qrels score at {path}:{row_number}"
                ) from error
            if query_id not in expected_query_ids:
                raise BenchmarkError(
                    f"Qrels contains an unexpected query id: {query_id}"
                )
            if score > 0:
                qrels.setdefault(query_id, set()).add(document_id)

    if set(qrels) != expected_query_ids:
        missing = sorted(expected_query_ids - set(qrels))
        raise BenchmarkError(
            "Every FiQA retrieval query must have a positive qrel; "
            f"missing={missing[:5]}"
        )
    return qrels


def build_fts_index(corpus_zip: Path, database_path: Path) -> dict[str, Any]:
    member_digest = hashlib.sha256()
    seen_document_ids: set[str] = set()
    passage_count = 0

    connection = sqlite3.connect(database_path)
    try:
        connection.execute("PRAGMA journal_mode=OFF")
        connection.execute("PRAGMA synchronous=OFF")
        try:
            connection.execute(
                "CREATE VIRTUAL TABLE passages USING "
                'fts5(doc_id UNINDEXED, title, text, tokenize="unicode61")'
            )
        except sqlite3.OperationalError as error:
            raise BenchmarkError(
                "This Python sqlite3 build does not provide FTS5"
            ) from error

        with zipfile.ZipFile(corpus_zip) as archive:
            members = [
                member
                for member in archive.infolist()
                if not member.is_dir()
            ]
            if len(members) != 1:
                raise BenchmarkError(
                    "Expected exactly one JSONL member in the FiQA corpus zip"
                )

            batch: list[tuple[str, str, str]] = []
            with archive.open(members[0], "r") as handle:
                for line_number, raw_line in enumerate(handle, start=1):
                    member_digest.update(raw_line)
                    try:
                        item = json.loads(raw_line)
                    except json.JSONDecodeError as error:
                        raise BenchmarkError(
                            "Invalid FiQA corpus JSON at member line "
                            f"{line_number}: {error}"
                        ) from error

                    document_id = item.get("_id", item.get("id"))
                    title = item.get("title", "")
                    text = item.get("text")
                    if not isinstance(document_id, str) or not document_id:
                        raise BenchmarkError(
                            f"Missing FiQA document id at line {line_number}"
                        )
                    if not isinstance(title, str) or not isinstance(text, str):
                        raise BenchmarkError(
                            "FiQA title/text must be strings at line "
                            f"{line_number}"
                        )
                    if document_id in seen_document_ids:
                        raise BenchmarkError(
                            f"Duplicate FiQA document id: {document_id}"
                        )

                    seen_document_ids.add(document_id)
                    batch.append((document_id, title, text))
                    passage_count += 1
                    if len(batch) >= 2_000:
                        connection.executemany(
                            "INSERT INTO passages(doc_id, title, text) "
                            "VALUES (?, ?, ?)",
                            batch,
                        )
                        batch.clear()
                if batch:
                    connection.executemany(
                        "INSERT INTO passages(doc_id, title, text) "
                        "VALUES (?, ?, ?)",
                        batch,
                    )
        connection.commit()

        indexed_count = connection.execute(
            "SELECT count(*) FROM passages"
        ).fetchone()[0]
        if passage_count != EXPECTED_PASSAGE_COUNT:
            raise BenchmarkError(
                f"Expected {EXPECTED_PASSAGE_COUNT} FiQA passages, "
                f"observed {passage_count}"
            )
        if indexed_count != EXPECTED_PASSAGE_COUNT:
            raise BenchmarkError(
                f"FTS5 index count mismatch: {indexed_count}"
            )
    finally:
        connection.close()

    return {
        "passageCount": passage_count,
        "jsonlMemberSha256": member_digest.hexdigest(),
        "sqliteVersion": sqlite3.sqlite_version,
        "ftsTokenizer": "unicode61",
        "rankingFunction": "sqlite-fts5-bm25",
    }


def fts_match_expression(query: str) -> str:
    tokens: list[str] = []
    seen: set[str] = set()
    for token in QUERY_TOKEN_PATTERN.findall(query.lower()):
        if token not in seen:
            seen.add(token)
            tokens.append(token)
    if not tokens:
        raise BenchmarkError(f"Query has no ASCII alphanumeric tokens: {query!r}")
    return " OR ".join(f'"{token}"' for token in tokens)


def retrieve_queries(
    database_path: Path,
    queries: Sequence[Mapping[str, str]],
) -> dict[str, list[dict[str, Any]]]:
    results: dict[str, list[dict[str, Any]]] = {}
    connection = sqlite3.connect(database_path)
    try:
        for query in queries:
            rows = connection.execute(
                "SELECT doc_id, bm25(passages) AS score "
                "FROM passages WHERE passages MATCH ? "
                "ORDER BY score, rowid LIMIT ?",
                (
                    fts_match_expression(query["text"]),
                    SINGLE_QUERY_CANDIDATES,
                ),
            ).fetchall()
            if len(rows) != SINGLE_QUERY_CANDIDATES:
                raise BenchmarkError(
                    f"Retriever returned {len(rows)} candidates for "
                    f"{query['taskId']}; expected {SINGLE_QUERY_CANDIDATES}"
                )
            results[query["taskId"]] = [
                {
                    "documentId": str(row[0]),
                    "rawScore": float(row[1]),
                    "rank": rank,
                }
                for rank, row in enumerate(rows, start=1)
            ]
    finally:
        connection.close()
    return results


def rank_predictions(
    query_ids: Sequence[str],
    retrieval: Mapping[str, Sequence[Mapping[str, Any]]],
) -> list[dict[str, Any]]:
    predictions: list[dict[str, Any]] = []
    for query_id in query_ids:
        candidates = retrieval[query_id][:OUTPUT_CONTEXTS]
        predictions.append(
            {
                "task_id": query_id,
                "Collection": COLLECTION,
                "contexts": [
                    {
                        "document_id": candidate["documentId"],
                        "score": float(OUTPUT_CONTEXTS - index),
                    }
                    for index, candidate in enumerate(candidates)
                ],
            }
        )
    return predictions


def rrf_predictions(
    query_ids: Sequence[str],
    last_retrieval: Mapping[str, Sequence[Mapping[str, Any]]],
    rewrite_retrieval: Mapping[str, Sequence[Mapping[str, Any]]],
) -> list[dict[str, Any]]:
    predictions: list[dict[str, Any]] = []
    for query_id in query_ids:
        fused_scores: dict[str, float] = {}
        best_rank: dict[str, int] = {}
        for retrieval in (last_retrieval, rewrite_retrieval):
            for candidate in retrieval[query_id][:RRF_SOURCE_DEPTH]:
                document_id = str(candidate["documentId"])
                rank = int(candidate["rank"])
                fused_scores[document_id] = (
                    fused_scores.get(document_id, 0.0)
                    + 1.0 / (RRF_K + rank)
                )
                best_rank[document_id] = min(
                    best_rank.get(document_id, rank),
                    rank,
                )

        ordered = sorted(
            fused_scores,
            key=lambda document_id: (
                -fused_scores[document_id],
                best_rank[document_id],
                document_id,
            ),
        )[:OUTPUT_CONTEXTS]
        predictions.append(
            {
                "task_id": query_id,
                "Collection": COLLECTION,
                "contexts": [
                    {
                        "document_id": document_id,
                        # pytrec_eval consumes scores rather than JSON order.
                        # Strict rank scores preserve the deterministic RRF
                        # ordering even when raw RRF values tie.
                        "score": float(OUTPUT_CONTEXTS - index),
                    }
                    for index, document_id in enumerate(ordered)
                ],
            }
        )
    return predictions


def write_jsonl(path: Path, rows: Sequence[Mapping[str, Any]]) -> None:
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        for row in rows:
            handle.write(stable_json_line(row))
            handle.write("\n")


def qrels_compatibility_path(mtrag_dir: Path) -> Path:
    return mtrag_dir / "human" / "retrieval_tasks_convid" / "fiqa"


def require_absent_qrels_compatibility_path(mtrag_dir: Path) -> None:
    compatibility_path = qrels_compatibility_path(mtrag_dir)
    if os.path.lexists(compatibility_path):
        raise BenchmarkError(
            "Refusing any pre-existing official-evaluator "
            f"compatibility path: {compatibility_path}"
        )


@contextlib.contextmanager
def temporary_qrels_compatibility_symlink(
    mtrag_dir: Path,
    actual_fiqa_directory: Path,
) -> Iterator[dict[str, Any]]:
    human_directory = mtrag_dir / "human"
    retrieval_directory = human_directory / "retrieval_tasks_convid"
    compatibility_path = qrels_compatibility_path(mtrag_dir)
    require_absent_qrels_compatibility_path(mtrag_dir)

    created_directories: list[Path] = []
    try:
        for directory in (human_directory, retrieval_directory):
            if directory.exists():
                if not directory.is_dir():
                    raise BenchmarkError(
                        f"Compatibility parent is not a directory: {directory}"
                    )
            else:
                directory.mkdir()
                created_directories.append(directory)
        compatibility_path.symlink_to(
            actual_fiqa_directory.resolve(),
            target_is_directory=True,
        )
        yield {
            "created": True,
            "kind": "temporary-directory-symlink",
            "upstreamPatched": False,
            "staleOfficialPath": "human/retrieval_tasks_convid/fiqa",
            "actualPinnedPath": "mtrag-human/retrieval_tasks/fiqa",
        }
    finally:
        if compatibility_path.is_symlink():
            compatibility_path.unlink()
        for directory in reversed(created_directories):
            try:
                directory.rmdir()
            except OSError:
                pass


def run_subprocess(
    command: Sequence[str],
    *,
    timeout_seconds: int = 300,
) -> tuple[subprocess.CompletedProcess[str], float]:
    started = time.perf_counter()
    process = subprocess.run(
        list(command),
        check=False,
        capture_output=True,
        text=True,
        timeout=timeout_seconds,
    )
    elapsed_ms = (time.perf_counter() - started) * 1_000
    if process.returncode != 0:
        raise BenchmarkError(
            f"Pinned official command failed ({process.returncode}): "
            f"{' '.join(command)}\n"
            f"stdout:\n{process.stdout}\n"
            f"stderr:\n{process.stderr}"
        )
    return process, elapsed_ms


def parse_aggregate_csv(path: Path) -> dict[str, float]:
    with path.open("r", encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    row = next((candidate for candidate in rows if candidate["collection"] == "all"), None)
    if row is None:
        raise BenchmarkError(f"Official aggregate CSV has no all row: {path}")
    if int(row["count"]) != EXPECTED_QUERY_COUNT:
        raise BenchmarkError(
            f"Official evaluator count mismatch in {path}: {row['count']}"
        )
    try:
        recall = [float(value) for value in ast.literal_eval(row["Recall"])]
        ndcg = [float(value) for value in ast.literal_eval(row["nDCG"])]
    except (SyntaxError, TypeError, ValueError) as error:
        raise BenchmarkError(
            f"Unable to parse official aggregate arrays in {path}"
        ) from error
    if len(recall) != 3 or len(ndcg) != 3:
        raise BenchmarkError(
            "Pinned official evaluator must report Recall and nDCG at 1/3/5"
        )
    metrics = {
        "Recall@1": recall[0],
        "Recall@3": recall[1],
        "Recall@5": recall[2],
        "nDCG@1": ndcg[0],
        "nDCG@3": ndcg[1],
        "nDCG@5": ndcg[2],
    }
    for metric, value in metrics.items():
        require_unit_interval_metric(
            value,
            f"Official aggregate {metric} in {path}",
        )
    return metrics


def require_unit_interval_metric(value: float, label: str) -> float:
    converted = float(value)
    if not math.isfinite(converted) or not 0.0 <= converted <= 1.0:
        raise BenchmarkError(
            f"{label} must be finite and within [0, 1]; observed {value!r}"
        )
    return converted


def load_per_query_scores(path: Path) -> dict[str, dict[str, float]]:
    scores: dict[str, dict[str, float]] = {}
    with path.open("r", encoding="utf-8") as handle:
        for line_number, raw_line in enumerate(handle, start=1):
            if not raw_line.strip():
                continue
            item = json.loads(raw_line)
            task_id = item.get("task_id")
            official_scores = item.get("retriever_scores")
            if not isinstance(task_id, str) or not isinstance(
                official_scores, dict
            ):
                raise BenchmarkError(
                    f"Malformed official evaluator output at {path}:{line_number}"
                )
            converted: dict[str, float] = {}
            for output_name, official_name in OFFICIAL_METRIC_FIELDS.items():
                value = official_scores.get(official_name)
                if (
                    isinstance(value, bool)
                    or not isinstance(value, (int, float))
                ):
                    raise BenchmarkError(
                        f"Missing {official_name} for {task_id} in {path}"
                    )
                converted[output_name] = require_unit_interval_metric(
                    float(value),
                    (
                        f"Official per-query {official_name} for "
                        f"{task_id} in {path}"
                    ),
                )
            scores[task_id] = converted
    if len(scores) != EXPECTED_QUERY_COUNT:
        raise BenchmarkError(
            f"Official per-query score count mismatch in {path}: {len(scores)}"
        )
    return scores


def run_official_evaluation(
    *,
    arm_id: str,
    predictions: Sequence[Mapping[str, Any]],
    input_template: Path,
    scratch_directory: Path,
    format_checker: Path,
    official_evaluator: Path,
    evaluator_python: Path,
) -> dict[str, Any]:
    prediction_path = scratch_directory / f"{arm_id}-predictions.jsonl"
    official_output_path = scratch_directory / f"{arm_id}-official.jsonl"
    aggregate_path = scratch_directory / f"{arm_id}-official_aggregate.csv"
    write_jsonl(prediction_path, predictions)

    format_process, format_ms = run_subprocess(
        [
            str(evaluator_python),
            "-I",
            "-B",
            "-c",
            EVALUATOR_SCRIPT_LAUNCHER,
            str(format_checker),
            "--input_file",
            str(input_template),
            "--prediction_file",
            str(prediction_path),
            "--mode",
            "retrieval_taska",
        ]
    )
    if FORMAT_SUCCESS_MARKER not in format_process.stdout:
        raise BenchmarkError(
            f"Pinned format checker rejected {arm_id}:\n"
            f"{format_process.stdout}\n{format_process.stderr}"
        )

    _, evaluation_ms = run_subprocess(
        [
            str(evaluator_python),
            "-I",
            "-B",
            "-c",
            EVALUATOR_SCRIPT_LAUNCHER,
            str(official_evaluator),
            "--input_file",
            str(prediction_path),
            "--output_file",
            str(official_output_path),
        ]
    )
    if not official_output_path.is_file() or not aggregate_path.is_file():
        raise BenchmarkError(
            f"Pinned official evaluator did not create outputs for {arm_id}"
        )

    return {
        "metrics": parse_aggregate_csv(aggregate_path),
        "perQuery": load_per_query_scores(official_output_path),
        "predictionSha256": sha256_file(prediction_path),
        "officialOutputSha256": sha256_file(official_output_path),
        "officialAggregateSha256": sha256_file(aggregate_path),
        "formatCheckMs": round(format_ms, 3),
        "officialEvaluationMs": round(evaluation_ms, 3),
    }


def best_of_predictions(
    query_ids: Sequence[str],
    last_predictions: Sequence[Mapping[str, Any]],
    rewrite_predictions: Sequence[Mapping[str, Any]],
    last_scores: Mapping[str, Mapping[str, float]],
    rewrite_scores: Mapping[str, Mapping[str, float]],
) -> tuple[list[Mapping[str, Any]], dict[str, int]]:
    last_by_id = {str(item["task_id"]): item for item in last_predictions}
    rewrite_by_id = {
        str(item["task_id"]): item for item in rewrite_predictions
    }
    selected: list[Mapping[str, Any]] = []
    counts = {"last-turn": 0, "official-reference-rewrite": 0}
    for query_id in query_ids:
        last_key = (
            last_scores[query_id]["Recall@5"],
            last_scores[query_id]["nDCG@5"],
        )
        rewrite_key = (
            rewrite_scores[query_id]["Recall@5"],
            rewrite_scores[query_id]["nDCG@5"],
        )
        if rewrite_key > last_key:
            selected.append(rewrite_by_id[query_id])
            counts["official-reference-rewrite"] += 1
        else:
            selected.append(last_by_id[query_id])
            counts["last-turn"] += 1
    return selected, counts


def hit_diagnostics(
    *,
    baseline: Mapping[str, Mapping[str, float]],
    comparisons: Mapping[str, Mapping[str, Mapping[str, float]]],
) -> dict[str, Any]:
    baseline_hits = {
        query_id
        for query_id, scores in baseline.items()
        if scores["Recall@5"] > 0
    }
    hit_counts: dict[str, int] = {"last-turn": len(baseline_hits)}
    changes: dict[str, dict[str, int]] = {}
    for arm_id, per_query in comparisons.items():
        hits = {
            query_id
            for query_id, scores in per_query.items()
            if scores["Recall@5"] > 0
        }
        hit_counts[arm_id] = len(hits)
        changes[arm_id] = {
            "rescued": len(hits - baseline_hits),
            "lost": len(baseline_hits - hits),
        }
    return {
        "hitAt5": hit_counts,
        "vsLastTurn": changes,
    }


def interpolated_percentile(values: Sequence[float], probability: float) -> float:
    if not values:
        raise BenchmarkError("Cannot calculate a percentile of no values")
    ordered = sorted(values)
    position = (len(ordered) - 1) * probability
    lower = int(position)
    upper = min(lower + 1, len(ordered) - 1)
    fraction = position - lower
    return ordered[lower] + (
        ordered[upper] - ordered[lower]
    ) * fraction


def bootstrap_deltas(
    *,
    query_ids: Sequence[str],
    baseline: Mapping[str, Mapping[str, float]],
    comparisons: Mapping[str, Mapping[str, Mapping[str, float]]],
) -> dict[str, Any]:
    by_conversation: dict[str, list[str]] = {}
    for query_id in query_ids:
        by_conversation.setdefault(conversation_id(query_id), []).append(query_id)
    cluster_ids = sorted(by_conversation)
    if len(cluster_ids) != EXPECTED_CONVERSATION_COUNT:
        raise BenchmarkError(
            f"Bootstrap cluster count changed: {len(cluster_ids)}"
        )

    random_generator = random.Random(BOOTSTRAP_SEED)
    sampled_cluster_indices = [
        [
            random_generator.randrange(len(cluster_ids))
            for _ in cluster_ids
        ]
        for _ in range(BOOTSTRAP_REPLICATES)
    ]
    results: dict[str, Any] = {}
    for arm_id, arm_scores in comparisons.items():
        arm_result: dict[str, Any] = {}
        for metric in OFFICIAL_METRIC_FIELDS:
            point_delta = sum(
                arm_scores[query_id][metric] - baseline[query_id][metric]
                for query_id in query_ids
            ) / len(query_ids)
            replicates: list[float] = []
            for sampled_indices in sampled_cluster_indices:
                difference_sum = 0.0
                query_count = 0
                for cluster_index in sampled_indices:
                    for query_id in by_conversation[
                        cluster_ids[cluster_index]
                    ]:
                        difference_sum += (
                            arm_scores[query_id][metric]
                            - baseline[query_id][metric]
                        )
                        query_count += 1
                replicates.append(difference_sum / query_count)
            arm_result[metric] = {
                "pointDelta": point_delta,
                "lower95": interpolated_percentile(replicates, 0.025),
                "upper95": interpolated_percentile(replicates, 0.975),
            }
        results[arm_id] = arm_result
    return {
        "method": "paired-percentile-bootstrap",
        "clusterUnit": "conversation_id",
        "clusterCount": len(cluster_ids),
        "replicates": BOOTSTRAP_REPLICATES,
        "seed": BOOTSTRAP_SEED,
        "confidenceLevel": 0.95,
        "pointEstimator": "equal-weight-per-query-mean",
        "deltasVsLastTurn": results,
    }


def arm_record(
    evaluation: Mapping[str, Any],
    *,
    query_source: str,
    query_executions: int,
    retrieved_candidate_rows: int,
    interpretation: str,
    additional: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    record = {
        "status": "completed",
        "querySource": query_source,
        "budget": {
            "queryExecutionsPerTask": query_executions,
            "candidateRowsBudgetPerTask": retrieved_candidate_rows,
            "servedContextsPerTask": OUTPUT_CONTEXTS,
        },
        "officialMetrics": evaluation["metrics"],
        "predictionSha256": evaluation["predictionSha256"],
        "officialOutputSha256": evaluation["officialOutputSha256"],
        "officialAggregateSha256": evaluation["officialAggregateSha256"],
        "timingsMs": {
            "formatCheck": evaluation["formatCheckMs"],
            "officialEvaluation": evaluation["officialEvaluationMs"],
        },
        "interpretation": interpretation,
    }
    if additional is not None:
        record.update(additional)
    return record


def atomic_write_new_json(path: Path, value: Mapping[str, Any]) -> None:
    if os.path.lexists(path):
        raise BenchmarkError(f"Refusing to overwrite output: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{path.name}.",
        suffix=".tmp",
        dir=path.parent,
    )
    temporary_path = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(
                value,
                handle,
                ensure_ascii=False,
                indent=2,
                sort_keys=True,
            )
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        try:
            os.link(temporary_path, path)
        except FileExistsError as error:
            raise BenchmarkError(
                f"Refusing to overwrite output created during publication: {path}"
            ) from error
    finally:
        if os.path.lexists(temporary_path):
            temporary_path.unlink()


def _run_benchmark_core(
    mtrag_dir: Path,
    output_path: Path,
    evaluator_python: Path,
    evaluator_environment: Mapping[str, Any],
) -> dict[str, Any]:
    total_started = time.perf_counter()
    mtrag_dir = mtrag_dir.resolve()
    output_path = output_path.resolve()
    if os.path.lexists(output_path):
        raise BenchmarkError(f"Refusing to overwrite output: {output_path}")

    commit = verify_pinned_commit(mtrag_dir)
    files = require_files(mtrag_dir)
    verify_required_files_match_commit(mtrag_dir)
    validate_license_file(files["license"])

    last_queries = load_queries(files["lastTurnQueries"])
    rewrite_queries = load_queries(files["officialRewriteQueries"])
    conversations = validate_query_alignment(last_queries, rewrite_queries)
    query_ids = [item["taskId"] for item in last_queries]
    qrels = load_qrels(files["qrels"], set(query_ids))

    input_hashes = {
        label: sha256_file(path)
        for label, path in files.items()
    }
    canonical_inputs_verified = verify_pinned_input_hashes(
        mtrag_dir,
        input_hashes,
    )

    with tempfile.TemporaryDirectory(
        prefix="trace-mtrag-fiqa-benchmark-"
    ) as scratch_name:
        scratch = Path(scratch_name)
        database_path = scratch / "fiqa-fts5.sqlite"

        index_started = time.perf_counter()
        index_metadata = build_fts_index(files["corpus"], database_path)
        index_build_ms = (time.perf_counter() - index_started) * 1_000
        index_sha256 = sha256_file(database_path)

        retrieval_started = time.perf_counter()
        last_retrieval = retrieve_queries(database_path, last_queries)
        last_retrieval_ms = (time.perf_counter() - retrieval_started) * 1_000

        retrieval_started = time.perf_counter()
        rewrite_retrieval = retrieve_queries(database_path, rewrite_queries)
        rewrite_retrieval_ms = (
            time.perf_counter() - retrieval_started
        ) * 1_000

        last_predictions = rank_predictions(query_ids, last_retrieval)
        rewrite_predictions = rank_predictions(query_ids, rewrite_retrieval)
        union_predictions = rrf_predictions(
            query_ids,
            last_retrieval,
            rewrite_retrieval,
        )
        input_template = scratch / "fiqa-retrieval-input.jsonl"
        write_jsonl(
            input_template,
            [
                {
                    "task_id": query_id,
                    "Collection": COLLECTION,
                    "contexts": [],
                }
                for query_id in query_ids
            ],
        )

        with temporary_qrels_compatibility_symlink(
            mtrag_dir,
            files["qrels"].parent.parent,
        ) as compatibility:
            last_evaluation = run_official_evaluation(
                arm_id="last-turn",
                predictions=last_predictions,
                input_template=input_template,
                scratch_directory=scratch,
                format_checker=files["formatChecker"],
                official_evaluator=files["officialEvaluator"],
                evaluator_python=evaluator_python,
            )
            rewrite_evaluation = run_official_evaluation(
                arm_id="official-reference-rewrite",
                predictions=rewrite_predictions,
                input_template=input_template,
                scratch_directory=scratch,
                format_checker=files["formatChecker"],
                official_evaluator=files["officialEvaluator"],
                evaluator_python=evaluator_python,
            )
            union_evaluation = run_official_evaluation(
                arm_id="deterministic-rrf-union",
                predictions=union_predictions,
                input_template=input_template,
                scratch_directory=scratch,
                format_checker=files["formatChecker"],
                official_evaluator=files["officialEvaluator"],
                evaluator_python=evaluator_python,
            )
            best_predictions, selection_counts = best_of_predictions(
                query_ids,
                last_predictions,
                rewrite_predictions,
                last_evaluation["perQuery"],
                rewrite_evaluation["perQuery"],
            )
            best_evaluation = run_official_evaluation(
                arm_id="qrels-best-of-diagnostic",
                predictions=best_predictions,
                input_template=input_template,
                scratch_directory=scratch,
                format_checker=files["formatChecker"],
                official_evaluator=files["officialEvaluator"],
                evaluator_python=evaluator_python,
            )

        retrieval_diagnostics = hit_diagnostics(
            baseline=last_evaluation["perQuery"],
            comparisons={
                "official-reference-rewrite": rewrite_evaluation["perQuery"],
                "deterministic-rrf-union": union_evaluation["perQuery"],
            },
        )
        evaluations = {
            "last-turn": last_evaluation,
            "official-reference-rewrite": rewrite_evaluation,
            "deterministic-rrf-union": union_evaluation,
            "qrels-best-of-diagnostic": best_evaluation,
        }
        if canonical_inputs_verified:
            validate_canonical_public_results(
                corpus_member_sha256=index_metadata["jsonlMemberSha256"],
                evaluations=evaluations,
                hit_diagnostics=retrieval_diagnostics,
            )

        bootstrap_started = time.perf_counter()
        bootstrap = bootstrap_deltas(
            query_ids=query_ids,
            baseline=last_evaluation["perQuery"],
            comparisons={
                "official-reference-rewrite": rewrite_evaluation["perQuery"],
                "deterministic-rrf-union": union_evaluation["perQuery"],
                "qrels-best-of-diagnostic": best_evaluation["perQuery"],
            },
        )
        bootstrap_ms = (time.perf_counter() - bootstrap_started) * 1_000

        result = {
            "schemaVersion": "trace.mtrag-fiqa-retrieval-benchmark.v1",
            "status": "exploratory-development-only",
            "benchmark": {
                "name": "MTRAG FiQA retrieval",
                "officialRepository": "https://github.com/IBM/mt-rag-benchmark",
                "commit": commit,
                "partition": "public-development",
                "collection": COLLECTION,
                "passageCount": index_metadata["passageCount"],
                "queryCount": len(query_ids),
                "conversationCount": len(conversations),
                "positiveQrelQueryCount": len(qrels),
                "canonicalPinnedInputsVerified": (
                    canonical_inputs_verified
                ),
            },
            "method": {
                "index": {
                    "implementation": "python-stdlib-sqlite3",
                    "sqliteVersion": index_metadata["sqliteVersion"],
                    "virtualTable": "fts5",
                    "tokenizer": index_metadata["ftsTokenizer"],
                    "ranking": index_metadata["rankingFunction"],
                    "queryProjection": (
                        "deduplicated lowercase ASCII-alphanumeric tokens "
                        "joined with FTS5 OR"
                    ),
                    "tieBreak": "ascending-sqlite-rowid",
                },
                "rrf": {
                    "deterministic": True,
                    "k": RRF_K,
                    "sourceDepthEach": RRF_SOURCE_DEPTH,
                    "tieBreak": "best-source-rank-then-document-id",
                },
                "officialTools": {
                    "formatChecker": str(
                        RELATIVE_PATHS["formatChecker"]
                    ),
                    "retrievalEvaluator": str(
                        RELATIVE_PATHS["officialEvaluator"]
                    ),
                    "compatibility": compatibility,
                    "pythonExecutable": evaluator_environment[
                        "reportedExecutable"
                    ],
                    "pythonIsolatedFlag": "-I",
                    "pythonBytecodePolicy": (
                        "disabled-with--B-and-sys.dont_write_bytecode"
                    ),
                    "pythonScriptLauncher": (
                        "isolated-runpy-with-pinned-script-parent-only"
                    ),
                    "pythonScriptLauncherSha256": sha256_bytes(
                        EVALUATOR_SCRIPT_LAUNCHER.encode()
                    ),
                },
            },
            "budgetContract": {
                "matchedDimensions": {
                    "candidateRowsBudgetPerTask": SINGLE_QUERY_CANDIDATES,
                    "servedContextsPerTask": OUTPUT_CONTEXTS,
                },
                "nonMatchedDimension": (
                    "static union and qrels best-of use two query executions; "
                    "single-query arms use one"
                ),
                "actualSharedRetrieval": {
                    "queryExecutions": len(query_ids) * 2,
                    "candidateRows": (
                        len(query_ids) * 2 * SINGLE_QUERY_CANDIDATES
                    ),
                },
            },
            "arms": {
                "last-turn": arm_record(
                    last_evaluation,
                    query_source="official-fiqa-lastturn.jsonl",
                    query_executions=1,
                    retrieved_candidate_rows=SINGLE_QUERY_CANDIDATES,
                    interpretation="One-query lexical retrieval baseline.",
                ),
                "official-reference-rewrite": arm_record(
                    rewrite_evaluation,
                    query_source="official-precomputed-mixtral-rewrite",
                    query_executions=1,
                    retrieved_candidate_rows=SINGLE_QUERY_CANDIDATES,
                    interpretation=(
                        "Public reference-input ceiling; this rewrite was not "
                        "generated by TRACE."
                    ),
                ),
                "deterministic-rrf-union": arm_record(
                    union_evaluation,
                    query_source=(
                        "last-turn-plus-official-reference-rewrite"
                    ),
                    query_executions=2,
                    retrieved_candidate_rows=(
                        RRF_SOURCE_DEPTH * 2
                    ),
                    interpretation=(
                        "Cost-expanded static fusion diagnostic, not an "
                        "adaptive TRACE policy."
                    ),
                    additional={
                        "fusion": {
                            "method": "reciprocal-rank-fusion",
                            "k": RRF_K,
                            "sourceDepthEach": RRF_SOURCE_DEPTH,
                        },
                        "budgetAccounting": {
                            "logicalFusionCandidateRowsPerTask": (
                                RRF_SOURCE_DEPTH * 2
                            ),
                            "actualSharedSourceRowsFetchedPerTask": (
                                SINGLE_QUERY_CANDIDATES * 2
                            ),
                            "note": (
                                "The runner shares the two top-10 source "
                                "retrievals with the single-query arms and "
                                "fuses only each top-5 prefix."
                            ),
                        },
                    },
                ),
                "qrels-best-of-diagnostic": arm_record(
                    best_evaluation,
                    query_source=(
                        "evaluation-label selection between last-turn and "
                        "official-reference rewrite"
                    ),
                    query_executions=2,
                    retrieved_candidate_rows=(
                        RRF_SOURCE_DEPTH * 2
                    ),
                    interpretation=(
                        "Qrels-leaking, non-deployable upper-bound diagnostic."
                    ),
                    additional={
                        "usesQrelsForSelection": True,
                        "selectionCounts": selection_counts,
                        "budgetAccounting": {
                            "logicalSelectionCandidateRowsPerTask": (
                                RRF_SOURCE_DEPTH * 2
                            ),
                            "actualSharedSourceRowsFetchedPerTask": (
                                SINGLE_QUERY_CANDIDATES * 2
                            ),
                        },
                    },
                ),
                "trace-generated-rewrite": {
                    "status": "not-run",
                    "reason": "trace-rewrite-adapter-not-implemented",
                    "querySource": None,
                    "officialMetrics": None,
                    "interpretation": (
                        "The official reference rewrite must never be "
                        "relabeled as TRACE output."
                    ),
                },
            },
            "bootstrap": bootstrap,
            "retrievalDiagnostics": retrieval_diagnostics,
            "hashes": {
                "algorithm": "sha256",
                "inputs": input_hashes,
                "corpusJsonlMember": index_metadata[
                    "jsonlMemberSha256"
                ],
                "sqliteIndex": index_sha256,
                "predictions": {
                    "last-turn": last_evaluation["predictionSha256"],
                    "official-reference-rewrite": rewrite_evaluation[
                        "predictionSha256"
                    ],
                    "deterministic-rrf-union": union_evaluation[
                        "predictionSha256"
                    ],
                    "qrels-best-of-diagnostic": best_evaluation[
                        "predictionSha256"
                    ],
                },
            },
            "timingsMs": {
                "indexBuild": round(index_build_ms, 3),
                "retrieval": {
                    "last-turn": round(last_retrieval_ms, 3),
                    "official-reference-rewrite": round(
                        rewrite_retrieval_ms, 3
                    ),
                },
                "bootstrap": round(bootstrap_ms, 3),
                "totalBeforeResultWrite": round(
                    (time.perf_counter() - total_started) * 1_000,
                    3,
                ),
            },
            "environment": {
                "runnerPython": {
                    "executable": sys.executable,
                    "version": platform.python_version(),
                },
                "evaluatorPython": dict(evaluator_environment),
                "platform": platform.platform(),
                "sqlite": sqlite3.sqlite_version,
            },
            "licenses": {
                "pinnedRepository": {
                    "license": "Apache-2.0",
                    "scope": "MTRAG repository code and released annotations",
                    "source": "LICENSE",
                },
                "paper": {
                    "license": "CC-BY-4.0",
                    "scope": "MTRAG paper",
                },
                "upstreamFiqaCorpus": {
                    "license": "CC-BY-SA-4.0",
                    "scope": "Upstream FiQA/BEIR corpus",
                },
                "boundary": (
                    "Repository, paper, and upstream corpus licenses remain "
                    "separate; Apache-2.0 does not replace FiQA's license."
                ),
            },
            "interpretationBoundaries": [
                (
                    "All inputs are public and inspected development data; "
                    "this is not an unseen locked test."
                ),
                (
                    "SQLite FTS5 is a deterministic lexical smoke retriever, "
                    "not an official ELSER or BEIR BM25 reproduction."
                ),
                (
                    "The official-reference rewrite is public Mixtral output, "
                    "not a TRACE-generated rewrite."
                ),
                (
                    "The qrels-best-of arm uses evaluation labels and is "
                    "strictly non-deployable."
                ),
                (
                    "MTRAG FiQA does not score company identity, cutoff "
                    "compliance, source authority, TRACE routing, evidence "
                    "admission, or valuation quality."
                ),
                (
                    "These results cannot establish current TRACE planner or "
                    "end-to-end TRACE superiority."
                ),
            ],
        }

    return result


def run_benchmark(
    mtrag_dir: Path,
    output_path: Path,
    trace_freeze_path: Path,
    evaluator_python: Path,
) -> dict[str, Any]:
    started_at_utc = utc_timestamp()
    wall_started = time.perf_counter()
    mtrag_dir = mtrag_dir.resolve()
    output_path = output_path.resolve()
    if os.path.lexists(output_path):
        raise BenchmarkError(f"Refusing to overwrite output: {output_path}")
    try:
        output_path.relative_to(mtrag_dir)
    except ValueError:
        pass
    else:
        raise BenchmarkError(
            "MTRAG result must be written outside the pinned MTRAG checkout"
        )

    trace_freeze = validate_trace_freeze(trace_freeze_path)
    require_absent_qrels_compatibility_path(mtrag_dir)
    initial_status = git_status_snapshot(mtrag_dir)
    if initial_status:
        raise BenchmarkError(
            "Pinned MTRAG checkout must be clean at benchmark start; "
            f"git status was:\n{initial_status}"
        )

    result: dict[str, Any] | None = None
    evaluator_environment: dict[str, Any] | None = None
    final_status = ""
    try:
        evaluator_environment = preflight_evaluator_python(
            evaluator_python
        )
        result = _run_benchmark_core(
            mtrag_dir,
            output_path,
            Path(evaluator_environment["requestedPath"]),
            evaluator_environment,
        )
    finally:
        final_status = git_status_snapshot(mtrag_dir)
        if final_status != initial_status or final_status:
            raise BenchmarkError(
                "Pinned MTRAG checkout integrity changed during the run; "
                "the complete git status snapshot must remain identical and "
                "clean. "
                f"initial={initial_status!r}, final={final_status!r}"
            )

    if result is None or evaluator_environment is None:
        raise BenchmarkError("MTRAG benchmark ended without a result")
    ended_at_utc = utc_timestamp()
    result["traceFreeze"] = trace_freeze
    result["mtragCheckoutIntegrity"] = {
        "statusCommand": (
            "git status --porcelain --untracked-files=all"
        ),
        "initialClean": initial_status == "",
        "finalClean": final_status == "",
        "snapshotsIdentical": initial_status == final_status,
        "initialStatus": initial_status,
        "finalStatus": final_status,
        "initialStatusSha256": sha256_bytes(initial_status.encode()),
        "finalStatusSha256": sha256_bytes(final_status.encode()),
    }
    result["runTimingUtc"] = {
        "startedAt": started_at_utc,
        "endedAt": ended_at_utc,
        "wallDurationMs": round(
            (time.perf_counter() - wall_started) * 1_000,
            3,
        ),
    }
    atomic_write_new_json(output_path, result)
    return result


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        result = run_benchmark(
            args.mtrag_dir,
            args.out,
            args.trace_freeze,
            args.evaluator_python,
        )
    except (BenchmarkError, OSError, subprocess.SubprocessError) as error:
        print(f"benchmark_mtrag_fiqa: {error}", file=sys.stderr)
        return 1

    summary = {
        "out": str(args.out.resolve()),
        "commit": result["benchmark"]["commit"],
        "traceRunCommit": result["traceFreeze"]["runCommit"],
        "queryCount": result["benchmark"]["queryCount"],
        "conversationCount": result["benchmark"]["conversationCount"],
        "arms": {
            arm_id: arm["status"]
            for arm_id, arm in result["arms"].items()
        },
    }
    print(stable_json_line(summary))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
