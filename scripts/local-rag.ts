#!/usr/bin/env node
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  unlink,
  writeFile
} from "node:fs/promises";
import {
  isAbsolute,
  join,
  relative,
  resolve,
  sep
} from "node:path";
import { pathToFileURL } from "node:url";

import {
  loadEvidenceBundleFromJsonFile
} from "../src/providers/evidence-bundle.js";
import type {
  EvidenceBundle
} from "../src/providers/evidence-bundle.js";
import {
  runResearch
} from "../src/commands/research.js";
import {
  compileLocalRagResearchPlan,
  localRagCaptureManifestSchema,
  localRagSpecSchema,
  localRagWorkOrderSchema,
  prepareLocalRagWorkOrder
} from "../src/research/local-rag.js";
import type {
  LocalRagCaptureManifest,
  LocalRagContentType,
  LocalRagSpec,
  LocalRagWorkItem,
  LocalRagWorkOrder
} from "../src/research/local-rag.js";
import {
  traceResearchPlanSchema
} from "../src/research/request.js";

const seedFileName = "seed-evidence-bundle.json";
const specificationFileName = "local-rag-spec.json";
const workOrderFileName = "work-order.json";
const manifestFileName = "capture-manifest.json";
const compiledPlanFileName = "compiled-research-plan.json";
const sessionLockFileName = ".local-rag.lock";
const defaultMaximumCaptureBytes = 12 * 1024 * 1024;

export const localRagUsage = [
  "Usage:",
  "  npm run local-rag -- prepare --input <evidence-bundle.json> --spec <local-rag-spec.json> --session <session-dir>",
  "  npm run local-rag -- add --session <session-dir> --work-item <id> --file <document> --source-url <https-url> --title <title> --source-class <class> --capture-method <codex-browser|codex-computer-use|direct-download> --content-type <text/html|application/xhtml+xml|application/json|application/pdf> [--published-date <YYYY-MM-DD>] [--effective-date <YYYY-MM-DD>] [--cohort-peer <name>]",
  "  npm run local-rag -- run --session <session-dir> --out <output-dir>",
  "",
  "The script never invokes Brave. It records capturedAt from the local process clock; callers cannot backdate it. Search snippets, screenshots, OCR, plain-text copies, and agent-authored summaries are not accepted as captures."
].join("\n");

interface PrepareCommand {
  readonly command: "prepare";
  readonly input: string;
  readonly spec: string;
  readonly session: string;
}

interface AddCommand {
  readonly command: "add";
  readonly session: string;
  readonly workItem: string;
  readonly file: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly sourceClass: string;
  readonly captureMethod: string;
  readonly contentType: string;
  readonly publishedDate?: string;
  readonly effectiveDate?: string;
  readonly cohortPeer?: string;
}

interface RunCommand {
  readonly command: "run";
  readonly session: string;
  readonly out: string;
}

type LocalRagCommand = PrepareCommand | AddCommand | RunCommand;

interface LocalRagSession {
  readonly root: string;
  readonly seedPath: string;
  readonly specificationPath: string;
  readonly workOrderPath: string;
  readonly manifestPath: string;
  readonly compiledPlanPath: string;
  readonly bundle: EvidenceBundle;
  readonly specification: LocalRagSpec;
  readonly workOrder: LocalRagWorkOrder;
}

export class LocalRagUsageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "LocalRagUsageError";
  }
}

export async function main(
  argv: readonly string[] = process.argv.slice(2)
): Promise<number> {
  if (
    argv.length === 0 ||
    argv[0] === "--help" ||
    argv[0] === "-h"
  ) {
    console.log(localRagUsage);
    return 0;
  }

  try {
    const result = await runLocalRagCommand(parseLocalRagArgs(argv));
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof LocalRagUsageError) {
      console.error(`${error.message}\n\n${localRagUsage}`);
      return 1;
    }

    throw error;
  }
}

export function parseLocalRagArgs(
  argv: readonly string[]
): LocalRagCommand {
  const command = argv[0];

  if (command === "prepare") {
    const flags = parseValueFlags(
      argv.slice(1),
      new Set(["--input", "--spec", "--session"])
    );

    return {
      command,
      input: requiredFlag(flags, "--input"),
      spec: requiredFlag(flags, "--spec"),
      session: requiredFlag(flags, "--session")
    };
  }

  if (command === "add") {
    const flags = parseValueFlags(
      argv.slice(1),
      new Set([
        "--session",
        "--work-item",
        "--file",
        "--source-url",
        "--title",
        "--source-class",
        "--capture-method",
        "--content-type",
        "--published-date",
        "--effective-date",
        "--cohort-peer"
      ])
    );

    return {
      command,
      session: requiredFlag(flags, "--session"),
      workItem: requiredFlag(flags, "--work-item"),
      file: requiredFlag(flags, "--file"),
      sourceUrl: requiredFlag(flags, "--source-url"),
      title: requiredFlag(flags, "--title"),
      sourceClass: requiredFlag(flags, "--source-class"),
      captureMethod: requiredFlag(flags, "--capture-method"),
      contentType: requiredFlag(flags, "--content-type"),
      ...(optionalFlag(flags, "--published-date") === undefined
        ? {}
        : {
            publishedDate: requiredFlag(flags, "--published-date")
          }),
      ...(optionalFlag(flags, "--effective-date") === undefined
        ? {}
        : {
            effectiveDate: requiredFlag(flags, "--effective-date")
          }),
      ...(optionalFlag(flags, "--cohort-peer") === undefined
        ? {}
        : { cohortPeer: requiredFlag(flags, "--cohort-peer") })
    };
  }

  if (command === "run") {
    const flags = parseValueFlags(
      argv.slice(1),
      new Set(["--session", "--out"])
    );

    return {
      command,
      session: requiredFlag(flags, "--session"),
      out: requiredFlag(flags, "--out")
    };
  }

  throw new LocalRagUsageError(
    `Expected local RAG command prepare, add, or run; received ${command ?? "<empty>"}`
  );
}

export async function runLocalRagCommand(
  command: LocalRagCommand
): Promise<unknown> {
  if (command.command === "prepare") {
    return prepareSession(command);
  }

  if (command.command === "add") {
    return withSessionLock(
      command.session,
      () => addCapture(command)
    );
  }

  return withSessionLock(
    command.session,
    () => runSession(command)
  );
}

async function prepareSession(
  command: PrepareCommand
): Promise<unknown> {
  const root = resolve(command.session);

  await requireAbsentOrEmptyDirectory(root);

  const bundle = await loadEvidenceBundleFromJsonFile(command.input);
  const specification = localRagSpecSchema.parse(
    await readJson(command.spec)
  );
  const workOrder = prepareLocalRagWorkOrder(
    bundle,
    specification
  );
  const paths = sessionPaths(root);

  await mkdir(root, { recursive: true });
  await Promise.all([
    writeJson(paths.seedPath, bundle),
    writeJson(paths.specificationPath, specification),
    writeJson(paths.workOrderPath, workOrder)
  ]);

  return {
    command: "prepare",
    status: "prepared",
    session: root,
    seedHash: workOrder.seedHash,
    specHash: workOrder.specHash,
    workItemCount: workOrder.workItems.length,
    workOrder: paths.workOrderPath,
    captureManifest: paths.manifestPath
  };
}

async function addCapture(
  command: AddCommand
): Promise<unknown> {
  const session = await loadSession(command.session);
  const workItem = session.workOrder.workItems.find(
    (item) => item.id === command.workItem
  );

  if (workItem === undefined) {
    throw new Error(
      `Unknown local RAG work item: ${command.workItem}`
    );
  }

  validatePeerMapping(workItem, command.cohortPeer);

  const sourceBytes = await readBoundedRegularFile(
    command.file,
    defaultMaximumCaptureBytes
  );
  const sha256 = digestBytes(sourceBytes);
  const sourceUrl = canonicalUrl(command.sourceUrl);
  const captureId = `capture-${digestText(
    [
      session.workOrder.seedHash,
      command.workItem,
      sourceUrl,
      sha256
    ].join("\u0000")
  ).slice(0, 24)}`;
  const contentType = command.contentType as LocalRagContentType;
  const relativePath =
    `${captureId}${extensionForContentType(contentType)}`;
  const capturedAt = new Date().toISOString();
  const capture = {
    id: captureId,
    workItemId: command.workItem,
    relativePath,
    sourceUrl,
    sourceTitle: command.title,
    capturedAt,
    captureMethod: command.captureMethod,
    contentType,
    byteLength: sourceBytes.byteLength,
    sha256,
    sourceClass: command.sourceClass,
    ...(command.publishedDate === undefined
      ? {}
      : { publishedDate: command.publishedDate }),
    ...(command.effectiveDate === undefined
      ? {}
      : { effectiveDate: command.effectiveDate }),
    ...(command.cohortPeer === undefined
      ? {}
      : { cohortPeerName: command.cohortPeer })
  };
  const existingManifest = await loadOptionalManifest(session);
  const manifest = localRagCaptureManifestSchema.parse({
    schemaVersion: "trace.local-rag-capture-manifest.v1",
    seedHash: session.workOrder.seedHash,
    specHash: session.workOrder.specHash,
    captures: [
      ...(existingManifest?.captures ?? []),
      capture
    ]
  });
  const destination = resolve(session.root, relativePath);

  assertPathWithinSession(session.root, destination);
  let wroteDestination = false;

  try {
    await writeFile(destination, sourceBytes, { flag: "wx" });
    wroteDestination = true;
    await writeJsonAtomically(session.manifestPath, manifest);
  } catch (error) {
    if (wroteDestination) {
      await unlink(destination).catch(() => undefined);
    }
    throw error;
  }

  return {
    command: "add",
    status: "captured",
    session: session.root,
    captureId,
    workItemId: command.workItem,
    relativePath,
    sourceUrl,
    byteLength: sourceBytes.byteLength,
    sha256,
    captureCount: manifest.captures.length
  };
}

async function runSession(
  command: RunCommand
): Promise<unknown> {
  const session = await loadSession(command.session);
  await assertRegularSessionFile(session.manifestPath);
  const manifest = localRagCaptureManifestSchema.parse(
    await readJson(session.manifestPath)
  );

  await verifyManifestArtifacts(session.root, manifest);

  const compiledPlan = traceResearchPlanSchema.parse(
    compileLocalRagResearchPlan(
      session.workOrder,
      manifest
    )
  );

  await writeJsonAtomically(
    session.compiledPlanPath,
    compiledPlan
  );

  const research = await runResearch({
    command: "research",
    input: session.seedPath,
    plan: session.compiledPlanPath,
    out: resolve(command.out)
  });

  return {
    command: "run",
    status: research.status,
    session: session.root,
    compiledPlan: session.compiledPlanPath,
    research
  };
}

async function loadSession(
  requestedRoot: string
): Promise<LocalRagSession> {
  const root = resolve(requestedRoot);
  const rootStat = await lstat(root);

  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(
      "Local RAG session must be a real directory, not a symlink"
    );
  }

  const canonicalRoot = await realpath(root);
  const paths = sessionPaths(canonicalRoot);
  await Promise.all([
    assertRegularSessionFile(paths.seedPath),
    assertRegularSessionFile(paths.specificationPath),
    assertRegularSessionFile(paths.workOrderPath)
  ]);
  const [bundle, rawSpecification, rawWorkOrder] =
    await Promise.all([
      loadEvidenceBundleFromJsonFile(paths.seedPath),
      readJson(paths.specificationPath),
      readJson(paths.workOrderPath)
    ]);
  const specification = localRagSpecSchema.parse(
    rawSpecification
  );
  const workOrder = localRagWorkOrderSchema.parse(rawWorkOrder);
  const expectedWorkOrder = prepareLocalRagWorkOrder(
    bundle,
    specification
  );

  if (
    JSON.stringify(workOrder) !==
    JSON.stringify(expectedWorkOrder)
  ) {
    throw new Error(
      "Local RAG session pins do not match its seed, specification, and work order"
    );
  }

  return {
    root: canonicalRoot,
    seedPath: paths.seedPath,
    specificationPath: paths.specificationPath,
    workOrderPath: paths.workOrderPath,
    manifestPath: paths.manifestPath,
    compiledPlanPath: paths.compiledPlanPath,
    bundle,
    specification,
    workOrder
  };
}

async function loadOptionalManifest(
  session: LocalRagSession
): Promise<LocalRagCaptureManifest | undefined> {
  try {
    await assertRegularSessionFile(session.manifestPath);
    return localRagCaptureManifestSchema.parse(
      await readJson(session.manifestPath)
    );
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return undefined;
    }

    throw error;
  }
}

function validatePeerMapping(
  workItem: LocalRagWorkItem,
  cohortPeer: string | undefined
): void {
  if (workItem.researchIntent !== "peer-cohort") {
    if (cohortPeer !== undefined) {
      throw new LocalRagUsageError(
        "--cohort-peer is valid only for peer-cohort work items"
      );
    }

    return;
  }

  if (cohortPeer === undefined) {
    throw new LocalRagUsageError(
      "--cohort-peer is required for peer-cohort work items"
    );
  }

  const normalizedPeer = normalizePeerName(cohortPeer);

  if (
    !workItem.allowedCohortPeerNames.some(
      (name) => normalizePeerName(name) === normalizedPeer
    )
  ) {
    throw new LocalRagUsageError(
      `--cohort-peer must name the work item's declared peer: ${workItem.allowedCohortPeerNames.join(", ")}`
    );
  }
}

async function verifyManifestArtifacts(
  sessionRoot: string,
  manifest: LocalRagCaptureManifest
): Promise<void> {
  for (const capture of manifest.captures) {
    const path = resolve(sessionRoot, capture.relativePath);

    assertPathWithinSession(sessionRoot, path);

    const stats = await lstat(path);

    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error(
        `Local RAG capture is not a regular file: ${capture.relativePath}`
      );
    }

    const canonicalPath = await realpath(path);
    assertPathWithinSession(sessionRoot, canonicalPath);

    if (
      stats.size <= 0 ||
      stats.size > defaultMaximumCaptureBytes ||
      stats.size !== capture.byteLength
    ) {
      throw new Error(
        `Local RAG capture byte length mismatch: ${capture.relativePath}`
      );
    }

    const bytes = await readFile(path);

    if (bytes.byteLength !== capture.byteLength) {
      throw new Error(
        `Local RAG capture byte length mismatch: ${capture.relativePath}`
      );
    }

    if (digestBytes(bytes) !== capture.sha256) {
      throw new Error(
        `Local RAG capture SHA-256 mismatch: ${capture.relativePath}`
      );
    }
  }
}

async function readBoundedRegularFile(
  inputPath: string,
  maximumBytes: number
): Promise<Uint8Array> {
  const resolvedPath = resolve(inputPath);
  const stats = await lstat(resolvedPath);

  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(
      "A local RAG capture input must be a regular file, not a symlink"
    );
  }

  let fileHandle;

  try {
    fileHandle = await open(
      resolvedPath,
      constants.O_RDONLY | constants.O_NOFOLLOW
    );
    const beforeRead = await fileHandle.stat();

    if (
      !beforeRead.isFile() ||
      beforeRead.size <= 0 ||
      beforeRead.size > maximumBytes
    ) {
      throw new Error(
        `A local RAG capture must be a regular file between 1 and ${String(maximumBytes)} bytes`
      );
    }

    const bytes = await fileHandle.readFile();
    const afterRead = await fileHandle.stat();

    if (
      beforeRead.dev !== stats.dev ||
      beforeRead.ino !== stats.ino ||
      beforeRead.dev !== afterRead.dev ||
      beforeRead.ino !== afterRead.ino ||
      beforeRead.size !== afterRead.size ||
      beforeRead.mtimeMs !== afterRead.mtimeMs ||
      bytes.byteLength !== afterRead.size
    ) {
      throw new Error(
        "Local RAG capture input changed while it was being read"
      );
    }

    return bytes;
  } finally {
    await fileHandle?.close();
  }
}

async function withSessionLock<T>(
  requestedRoot: string,
  action: () => Promise<T>
): Promise<T> {
  const root = resolve(requestedRoot);
  const rootStat = await lstat(root);

  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(
      "Local RAG session must be a real directory, not a symlink"
    );
  }

  const canonicalRoot = await realpath(root);
  const lockPath = join(canonicalRoot, sessionLockFileName);
  let lockHandle;

  try {
    lockHandle = await open(lockPath, "wx");
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      throw new Error(
        "Local RAG session is already being modified or run"
      );
    }

    throw error;
  }

  try {
    await lockHandle.writeFile(
      `${JSON.stringify({
        pid: process.pid,
        createdAt: new Date().toISOString()
      })}\n`,
      "utf8"
    );
    return await action();
  } finally {
    await lockHandle.close().catch(() => undefined);
    await unlink(lockPath).catch(() => undefined);
  }
}

async function assertRegularSessionFile(
  path: string
): Promise<void> {
  const stats = await lstat(path);

  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(
      `Local RAG session control file must be a regular file: ${path}`
    );
  }
}

async function requireAbsentOrEmptyDirectory(
  directory: string
): Promise<void> {
  try {
    const stats = await lstat(directory);

    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error(
        "Local RAG session path must be a real directory"
      );
    }

    if ((await readdir(directory)).length > 0) {
      throw new Error(
        "Local RAG prepare refuses to overwrite a non-empty session directory"
      );
    }
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return;
    }

    throw error;
  }
}

function assertPathWithinSession(
  sessionRoot: string,
  candidatePath: string
): void {
  const relativePath = relative(sessionRoot, candidatePath);

  if (
    relativePath.length === 0 ||
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error("Local RAG artifact path escapes its session");
  }
}

function sessionPaths(root: string) {
  return {
    seedPath: join(root, seedFileName),
    specificationPath: join(root, specificationFileName),
    workOrderPath: join(root, workOrderFileName),
    manifestPath: join(root, manifestFileName),
    compiledPlanPath: join(root, compiledPlanFileName)
  };
}

function parseValueFlags(
  tokens: readonly string[],
  allowedFlags: ReadonlySet<string>
): ReadonlyMap<string, string> {
  const values = new Map<string, string>();

  for (let index = 0; index < tokens.length; index += 2) {
    const flag = tokens[index];
    const value = tokens[index + 1];

    if (
      flag === undefined ||
      !allowedFlags.has(flag)
    ) {
      throw new LocalRagUsageError(
        `Unknown argument: ${flag ?? "<empty>"}`
      );
    }

    if (values.has(flag)) {
      throw new LocalRagUsageError(
        `Duplicate argument: ${flag}`
      );
    }

    if (value === undefined || value.startsWith("--")) {
      throw new LocalRagUsageError(
        `Missing value for ${flag}`
      );
    }

    values.set(flag, value);
  }

  return values;
}

function requiredFlag(
  values: ReadonlyMap<string, string>,
  name: string
): string {
  const value = values.get(name);

  if (value === undefined) {
    throw new LocalRagUsageError(
      `Missing required argument: ${name}`
    );
  }

  return value;
}

function optionalFlag(
  values: ReadonlyMap<string, string>,
  name: string
): string | undefined {
  return values.get(name);
}

function canonicalUrl(value: string): string {
  try {
    return new URL(value).toString();
  } catch (error) {
    throw new LocalRagUsageError(
      `Invalid --source-url: ${errorMessage(error)}`
    );
  }
}

function extensionForContentType(
  contentType: LocalRagContentType
): string {
  switch (contentType) {
    case "text/html":
      return ".html";
    case "application/xhtml+xml":
      return ".xhtml";
    case "application/json":
      return ".json";
    case "application/pdf":
      return ".pdf";
    default:
      throw new LocalRagUsageError(
        `Unsupported --content-type: ${String(contentType)}`
      );
  }
}

async function readJson(path: string): Promise<unknown> {
  const contents = await readFile(path, "utf8");

  try {
    return JSON.parse(contents) as unknown;
  } catch (error) {
    throw new Error(
      `Invalid JSON in ${path}: ${errorMessage(error)}`
    );
  }
}

async function writeJson(
  path: string,
  value: unknown
): Promise<void> {
  await writeFile(
    path,
    `${JSON.stringify(value, null, 2)}\n`,
    "utf8"
  );
}

async function writeJsonAtomically(
  path: string,
  value: unknown
): Promise<void> {
  const suffix = digestText(
    `${process.pid.toString()}\u0000${Date.now().toString()}\u0000${path}`
  ).slice(0, 16);
  const temporaryPath = `${path}.tmp-${suffix}`;

  try {
    await writeFile(
      temporaryPath,
      `${JSON.stringify(value, null, 2)}\n`,
      { encoding: "utf8", flag: "wx" }
    );
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

function digestBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function digestText(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizePeerName(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNodeError(
  error: unknown
): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

const invokedPath = process.argv[1];

if (
  invokedPath !== undefined &&
  import.meta.url === pathToFileURL(invokedPath).href
) {
  void main()
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error: unknown) => {
      console.error(errorMessage(error));
      process.exitCode = 1;
    });
}
