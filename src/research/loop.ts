import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

import { z } from "zod";

import { isoDateTimeSchema } from "../domain/schemas.js";
import {
  evidenceBundleSchema,
  evidenceBundleSourceRecordSchema,
  failedEvidenceNoteSchema,
  normalizeEvidenceBundle
} from "../providers/evidence-bundle.js";
import type {
  EvidenceBundle,
  EvidenceBundleSourceRecord,
  FailedEvidenceNote
} from "../providers/evidence-bundle.js";
import {
  acquiredSourceSchema,
  attemptedSourceUrlsSchema,
  connectorFailureSchema,
  defaultResearchLoopPolicy,
  parseMissingInformation,
  researchIntentForTask,
  researchLoopPolicySchema,
  researchTaskSchema
} from "./contracts.js";
import type {
  ResearchConnector,
  ResearchConnectorContext,
  ResearchConnectorResult,
  ResearchLoopInput,
  ResearchLoopPolicy,
  ResearchLoopResult,
  ResearchRoundResult,
  ResearchStopReason,
  ResearchTask,
  ResearchTaskExecution
} from "./contracts.js";

const mandatoryPeerMarketPositionGapId =
  "missing-peer-market-position";

export class ResearchIntegrityError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ResearchIntegrityError";
  }
}

export async function runBoundedResearchLoop(
  input: ResearchLoopInput
): Promise<ResearchLoopResult> {
  let bundle = evidenceBundleSchema.parse(input.bundle);
  let ledger = normalizeEvidenceBundle(bundle);
  let missingInformation = parseMissingInformation(input.missingInformation);
  const initialMissingInformationIds = new Set(
    missingInformation.map((item) => item.id)
  );
  const policy = resolvePolicy(input.policy);
  const clock = input.now ?? (() => new Date().toISOString());
  const stopwatch = createMonotonicStopwatch(
    input.monotonicNow ?? (() => performance.now())
  );
  const attemptedTaskFingerprints = new Set<string>();
  const attemptedQueryFingerprints = new Set<string>();
  const attemptHistory: ResearchTaskExecution[] = [];
  const rounds: ResearchRoundResult[] = [];
  let tasksExecuted = 0;
  let documentsAcquired = 0;
  let evidenceRecordsAcquired = 0;
  let budgetUnitsConsumed = 0;
  let durationMs = 0;
  let previousRoundHadNoProgress = false;

  const observeDuration = (): number => {
    durationMs = stopwatch.elapsed();
    return durationMs;
  };

  const finish = (stopReason: ResearchStopReason): ResearchLoopResult =>
    buildLoopResult({
      bundle,
      ledger,
      missingInformation,
      initialMissingInformationIds,
      rounds,
      stopReason,
      tasksExecuted,
      documentsAcquired,
      evidenceRecordsAcquired,
      budgetUnitsConsumed,
      durationMs,
      policy
    });

  if (missingInformation.length === 0) {
    observeDuration();
    return finish("complete");
  }

  for (let round = 1; round <= policy.maxRounds; round += 1) {
    if (input.signal?.aborted === true) {
      observeDuration();
      return finish("cancelled");
    }

    if (observeDuration() >= policy.maxDurationMs) {
      return finish("duration-limit");
    }

    const remainingTaskSlots = policy.maxTasks - tasksExecuted;
    const remainingBudgetUnits = policy.maxBudgetUnits - budgetUnitsConsumed;
    const remainingDocumentSlots =
      policy.maxDocuments - documentsAcquired;
    const remainingEvidenceRecordSlots =
      policy.maxEvidenceRecords - evidenceRecordsAcquired;

    if (remainingTaskSlots <= 0) {
      return finish("task-limit");
    }

    if (remainingBudgetUnits <= 0) {
      return finish("budget-exhausted");
    }

    if (remainingDocumentSlots <= 0) {
      return finish("document-limit");
    }

    if (remainingEvidenceRecordSlots <= 0) {
      return finish("evidence-record-limit");
    }

    const plannedTasks = validateAndSortPlannedTasks(
      input.planner.plan({
        bundle,
        ledger,
        missingInformation,
        round,
        remainingRounds: policy.maxRounds - round + 1,
        remainingBudgetUnits,
        remainingTaskSlots,
        remainingTasksThisRound: Math.min(
          policy.maxTasksPerRound,
          remainingTaskSlots
        ),
        remainingDocumentSlots,
        remainingEvidenceRecordSlots,
        remainingDurationMs: Math.max(
          0,
          policy.maxDurationMs - durationMs
        ),
        attemptedTaskFingerprints,
        attemptedQueryFingerprints,
        attemptHistory: [...attemptHistory],
        maxRecoveriesPerMissingInformation:
          policy.maxRecoveriesPerMissingInformation
      }),
      missingInformation,
      input.connectors,
      attemptedTaskFingerprints,
      attemptedQueryFingerprints,
      attemptHistory,
      policy.maxRecoveriesPerMissingInformation
    );
    const ledgerBeforeRound = ledger;
    const eligibleEvidenceIdsBefore = sortedEvidenceIds(ledgerBeforeRound);
    const durationBeforeExecution = observeDuration();

    if (durationBeforeExecution >= policy.maxDurationMs) {
      rounds.push(
        emptyRoundResult(
          round,
          plannedTasks.map((task) => task.id),
          eligibleEvidenceIdsBefore,
          missingInformation,
          "duration-limit"
        )
      );
      return finish("duration-limit");
    }

    if (plannedTasks.length === 0) {
      const stopReason = previousRoundHadNoProgress
        ? "no-new-evidence"
        : "no-tasks";
      const result = emptyRoundResult(
        round,
        [],
        eligibleEvidenceIdsBefore,
        missingInformation,
        stopReason
      );
      rounds.push(result);

      return finish(stopReason);
    }

    const executableTasks = selectExecutableTasks(
      plannedTasks,
      Math.min(policy.maxTasksPerRound, remainingTaskSlots),
      remainingBudgetUnits,
      (
        missingInformation.some(
          (item) => item.id === mandatoryPeerMarketPositionGapId
        ) &&
        !attemptHistory.some(
          (execution) =>
            execution.task.missingInformationId ===
            mandatoryPeerMarketPositionGapId
        )
      )
    );

    if (executableTasks.length === 0) {
      rounds.push({
        round,
        plannedTaskIds: plannedTasks.map((task) => task.id),
        executions: [],
        eligibleEvidenceIdsBefore,
        eligibleEvidenceIdsAfter: eligibleEvidenceIdsBefore,
        newEligibleEvidenceIds: [],
        remainingMissingInformation: missingInformation,
        decision: "budget-exhausted"
      });

      return finish("budget-exhausted");
    }

    const now = isoDateTimeSchema.parse(clock());
    const executions: ResearchTaskExecution[] = [];
    let boundaryStopReason:
      | "document-limit"
      | "evidence-record-limit"
      | "duration-limit"
      | "cancelled"
      | undefined;

    for (const task of executableTasks) {
      if (documentsAcquired >= policy.maxDocuments) {
        boundaryStopReason = "document-limit";
        break;
      }

      if (observeDuration() >= policy.maxDurationMs) {
        boundaryStopReason = "duration-limit";
        break;
      }

      const connector = connectorForTask(task, input.connectors);
      const connectorExecution = await executeConnectorWithinDeadline({
        connector,
        task,
        context: {
          target: bundle.target,
          measurementDate: bundle.measurementDate,
          decisionMode: bundle.decisionMode,
          now,
          signal: input.signal
        },
        remainingDurationMs: Math.max(
          1,
          policy.maxDurationMs - durationMs
        ),
        parentSignal: input.signal
      });
      const rawResult = connectorExecution.result;
      const validatedResult = validateConnectorResult(
        rawResult,
        connector,
        task
      );
      const admission = admitConnectorResult(
        validatedResult,
        bundle,
        policy.maxEvidenceRecords - evidenceRecordsAcquired
      );
      const taskFingerprint = researchTaskFingerprint(task);
      const queryFingerprint = researchQueryFingerprint(task);
      const execution = {
        task,
        taskFingerprint,
        queryFingerprint,
        result: admission.result
      } satisfies ResearchTaskExecution;

      attemptedTaskFingerprints.add(taskFingerprint);
      attemptedQueryFingerprints.add(queryFingerprint);
      attemptHistory.push(execution);
      tasksExecuted += 1;
      budgetUnitsConsumed += task.budgetCost;
      documentsAcquired += admission.documentsAdded;
      evidenceRecordsAcquired += admission.evidenceRecordsAdded;
      executions.push(execution);
      bundle = expandEvidenceBundle(bundle, [execution], round);

      if (connectorExecution.cancelled) {
        boundaryStopReason = connectorExecution.deadlineHit
          ? "duration-limit"
          : "cancelled";
        break;
      }

      if (observeDuration() >= policy.maxDurationMs) {
        boundaryStopReason = "duration-limit";
        break;
      }

      if (
        admission.evidenceRecordLimitHit ||
        evidenceRecordsAcquired >= policy.maxEvidenceRecords
      ) {
        boundaryStopReason = "evidence-record-limit";
        break;
      }

      if (documentsAcquired >= policy.maxDocuments) {
        boundaryStopReason = "document-limit";
        break;
      }
    }

    ledger = normalizeEvidenceBundle(bundle);
    const eligibleEvidenceIdsAfter = sortedEvidenceIds(ledger);
    const newEligibleEvidenceIds = changedEligibleEvidenceIds(
      ledgerBeforeRound,
      ledger
    );
    previousRoundHadNoProgress =
      executions.length > 0 && newEligibleEvidenceIds.length === 0;
    if (
      boundaryStopReason !== "duration-limit" &&
      boundaryStopReason !== "cancelled"
    ) {
      missingInformation = parseMissingInformation(
        input.assessor.assess({
          bundle,
          ledger,
          previousMissingInformation: missingInformation,
          round
        })
      );
    }
    const durationLimitReached =
      boundaryStopReason === "duration-limit" ||
      observeDuration() >= policy.maxDurationMs;
    const decision = decideAfterRound({
      hasMissingInformation: missingInformation.length > 0,
      documentLimitReached:
        boundaryStopReason === "document-limit" ||
        documentsAcquired >= policy.maxDocuments,
      evidenceRecordLimitReached:
        boundaryStopReason === "evidence-record-limit" ||
        evidenceRecordsAcquired >= policy.maxEvidenceRecords,
      durationLimitReached,
      cancelled: boundaryStopReason === "cancelled",
      round,
      policy,
      tasksExecuted,
      budgetUnitsConsumed
    });
    const roundResult: ResearchRoundResult = {
      round,
      plannedTaskIds: plannedTasks.map((task) => task.id),
      executions,
      eligibleEvidenceIdsBefore,
      eligibleEvidenceIdsAfter,
      newEligibleEvidenceIds,
      remainingMissingInformation: missingInformation,
      decision
    };
    rounds.push(roundResult);

    if (decision !== "retry") {
      return finish(decision);
    }
  }

  const finalDurationLimitReached =
    observeDuration() >= policy.maxDurationMs;

  return finish(
    finalDurationLimitReached ? "duration-limit" : "max-rounds"
  );
}

export function researchTaskFingerprint(task: ResearchTask): string {
  const parsedTask = researchTaskSchema.parse(task);
  const payload = stableJson({
    connectorId: parsedTask.connectorId,
    sourceType: parsedTask.sourceType,
    query: parsedTask.query
  });

  return createHash("sha256").update(payload).digest("hex");
}

export function researchQueryFingerprint(task: ResearchTask): string {
  const parsedTask = researchTaskSchema.parse(task);
  const payload = canonicalQueryFingerprintPayload(parsedTask.query);

  return createHash("sha256")
    .update(stableJson(payload))
    .digest("hex");
}

function canonicalQueryFingerprintPayload(
  query: ResearchTask["query"]
): ResearchTask["query"] {
  const naturalLanguageQuery = query["query"];

  if (typeof naturalLanguageQuery !== "string") {
    return query;
  }

  const semanticQuery = Object.fromEntries(
    Object.entries(query).filter(
      ([key]) => !queryFingerprintBookkeepingKeys.has(key)
    )
  );

  return {
    ...semanticQuery,
    query: naturalLanguageQuery
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .replace(/\s+/gu, " ")
  };
}

const queryFingerprintBookkeepingKeys = new Set([
  "apiKeyEnv",
  "excludedUrls",
  "maxResults",
  "snippetsAreEvidence",
  "stage"
]);

function resolvePolicy(
  policy: Partial<ResearchLoopPolicy> | undefined
): ResearchLoopPolicy {
  return researchLoopPolicySchema.parse({
    ...defaultResearchLoopPolicy,
    ...policy
  });
}

function validateAndSortPlannedTasks(
  rawTasks: readonly ResearchTask[],
  missingInformation: readonly { readonly id: string }[],
  connectors: ReadonlyMap<string, ResearchConnector>,
  attemptedTaskFingerprints: ReadonlySet<string>,
  attemptedQueryFingerprints: ReadonlySet<string>,
  attemptHistory: readonly ResearchTaskExecution[],
  maxRecoveriesPerMissingInformation: number
): ResearchTask[] {
  const missingInformationIds = new Set(
    missingInformation.map((item) => item.id)
  );
  const taskIds = new Set<string>();
  const fingerprints = new Set<string>();
  const queryFingerprints = new Set<string>();
  const candidates: ResearchTask[] = [];
  const attemptedTasksById = new Map(
    attemptHistory.map((execution) => [
      execution.task.id,
      execution.task
    ] as const)
  );

  for (const rawTask of rawTasks) {
    const task = researchTaskSchema.parse(rawTask);

    if (!missingInformationIds.has(task.missingInformationId)) {
      throw new ResearchIntegrityError(
        `Research task ${task.id} references inactive missing information ${task.missingInformationId}`
      );
    }

    if (taskIds.has(task.id)) {
      throw new ResearchIntegrityError(
        `Research planner produced duplicate task id ${task.id}`
      );
    }

    connectorForTask(task, connectors);
    taskIds.add(task.id);
    const fingerprint = researchTaskFingerprint(task);
    const queryFingerprint = researchQueryFingerprint(task);
    const attemptedTaskWithSameId = attemptedTasksById.get(task.id);

    if (
      attemptedTaskWithSameId !== undefined &&
      !attemptedTaskFingerprints.has(fingerprint) &&
      !attemptedQueryFingerprints.has(queryFingerprint)
    ) {
      throw new ResearchIntegrityError(
        `Research planner reused attempted task id ${task.id} for a different task`
      );
    }

    if (
      attemptedTaskFingerprints.has(fingerprint) ||
      attemptedQueryFingerprints.has(queryFingerprint) ||
      fingerprints.has(fingerprint) ||
      queryFingerprints.has(queryFingerprint)
    ) {
      continue;
    }

    fingerprints.add(fingerprint);
    queryFingerprints.add(queryFingerprint);
    candidates.push(task);
  }

  const historyByMissingInformation = groupExecutionsByMissingInformation(
    attemptHistory
  );
  const plannedRecoveryMissingInformationIds = new Set<string>();
  const tasks: ResearchTask[] = [];

  for (const candidate of candidates.sort(compareTasks)) {
    if (candidate.recovery === undefined) {
      tasks.push(candidate);
      continue;
    }

    if (
      plannedRecoveryMissingInformationIds.has(
        candidate.missingInformationId
      )
    ) {
      continue;
    }

    const history =
      historyByMissingInformation.get(candidate.missingInformationId) ?? [];
    const priorRecoveries = history.filter(
      (execution) => execution.task.recovery !== undefined
    );

    if (priorRecoveries.length >= maxRecoveriesPerMissingInformation) {
      continue;
    }

    validateRecoveryLineage(candidate, history, priorRecoveries);
    plannedRecoveryMissingInformationIds.add(
      candidate.missingInformationId
    );
    tasks.push(candidate);
  }

  return tasks;
}

function groupExecutionsByMissingInformation(
  executions: readonly ResearchTaskExecution[]
): Map<string, ResearchTaskExecution[]> {
  const grouped = new Map<string, ResearchTaskExecution[]>();

  for (const execution of executions) {
    const existing = grouped.get(execution.task.missingInformationId);

    if (existing === undefined) {
      grouped.set(execution.task.missingInformationId, [execution]);
    } else {
      existing.push(execution);
    }
  }

  return grouped;
}

function validateRecoveryLineage(
  task: ResearchTask,
  history: readonly ResearchTaskExecution[],
  priorRecoveries: readonly ResearchTaskExecution[]
): void {
  const recovery = task.recovery;

  if (recovery === undefined) {
    throw new ResearchIntegrityError(
      `Research task ${task.id} is missing recovery lineage metadata`
    );
  }

  const expectedAttempt = priorRecoveries.length + 2;

  if (recovery.attempt !== expectedAttempt) {
    throw new ResearchIntegrityError(
      `Research task ${task.id} declares recovery attempt ${String(recovery.attempt)} but expected ${String(expectedAttempt)}`
    );
  }

  const parentExecution = history.find(
    (execution) => execution.task.id === recovery.parentTaskId
  );

  if (parentExecution === undefined) {
    throw new ResearchIntegrityError(
      `Research task ${task.id} recovery parent ${recovery.parentTaskId} is not in prior attempt history`
    );
  }

  const parent = parentExecution.task;

  if (parent.missingInformationId !== task.missingInformationId) {
    throw new ResearchIntegrityError(
      `Research task ${task.id} recovery parent targets different missing information`
    );
  }

  if (recovery.attempt === 2 && parent.recovery !== undefined) {
    throw new ResearchIntegrityError(
      `Research task ${task.id} attempt 2 must descend from an initial task`
    );
  }

  if (recovery.attempt === 3) {
    const previousRecovery = priorRecoveries.at(-1);

    if (
      previousRecovery === undefined ||
      recovery.parentTaskId !== previousRecovery.task.id
    ) {
      throw new ResearchIntegrityError(
        `Research task ${task.id} attempt 3 must descend from the prior recovery`
      );
    }
  }

  if (
    recovery.recoveryStrategy === "evidence-type-expansion" &&
    parent.connectorId === task.connectorId &&
    parent.sourceType === task.sourceType
  ) {
    throw new ResearchIntegrityError(
      `Research task ${task.id} labels an unchanged evidence type as evidence-type-expansion`
    );
  }
}

function connectorForTask(
  task: ResearchTask,
  connectors: ReadonlyMap<string, ResearchConnector>
): ResearchConnector {
  const connector = connectors.get(task.connectorId);

  if (connector === undefined) {
    throw new ResearchIntegrityError(
      `Research task ${task.id} references unknown connector ${task.connectorId}`
    );
  }

  if (connector.sourceType !== task.sourceType) {
    throw new ResearchIntegrityError(
      `Research task ${task.id} source type ${task.sourceType} does not match connector ${connector.id} source type ${connector.sourceType}`
    );
  }

  return connector;
}

async function executeConnectorWithinDeadline(input: {
  readonly connector: ResearchConnector;
  readonly task: ResearchTask;
  readonly context: ResearchConnectorContext;
  readonly remainingDurationMs: number;
  readonly parentSignal: AbortSignal | undefined;
}): Promise<{
  readonly result: ResearchConnectorResult;
  readonly cancelled: boolean;
  readonly deadlineHit: boolean;
}> {
  const deadlineController = new AbortController();
  const signal =
    input.parentSignal === undefined
      ? deadlineController.signal
      : AbortSignal.any([input.parentSignal, deadlineController.signal]);
  const timer = setTimeout(() => {
    deadlineController.abort();
  }, input.remainingDurationMs);
  let removeAbortListener = (): void => undefined;

  try {
    if (input.parentSignal?.aborted === true) {
      return {
        result: connectorAbortedResult(
          input.context.now,
          "research-cancelled",
          "The research run was cancelled before the connector started.",
          false
        ),
        cancelled: true,
        deadlineHit: false
      };
    }

    const aborted = new Promise<ResearchConnectorResult>((resolve) => {
      const onAbort = (): void => {
        const deadlineHit = deadlineController.signal.aborted;
        resolve(
          connectorAbortedResult(
            input.context.now,
            deadlineHit
              ? "task-deadline-exceeded"
              : "research-cancelled",
            deadlineHit
              ? "The connector exceeded the remaining research-loop duration."
              : "The research run was cancelled while the connector was active.",
            false
          )
        );
      };

      signal.addEventListener("abort", onAbort, { once: true });
      removeAbortListener = (): void => {
        signal.removeEventListener("abort", onAbort);
      };

      if (signal.aborted) {
        onAbort();
      }
    });
    let result: ResearchConnectorResult;

    try {
      result = await Promise.race([
        input.connector.execute(input.task, {
          ...input.context,
          signal
        }),
        aborted
      ]);
    } catch (error) {
      result = connectorAbortedResult(
        input.context.now,
        "connector-exception",
        `Connector ${input.connector.id} threw unexpectedly: ${truncateError(error)}`,
        true
      );
    }

    const deadlineHit = deadlineController.signal.aborted;
    const cancelled =
      deadlineHit || Boolean(input.parentSignal?.aborted);

    return {
      result,
      cancelled,
      deadlineHit
    };
  } finally {
    clearTimeout(timer);
    removeAbortListener();
  }
}

function connectorAbortedResult(
  attemptedAt: string,
  code: string,
  note: string,
  retryable: boolean
): ResearchConnectorResult {
  return {
    status: "failed",
    failure: connectorFailureSchema.parse({
      stage: "access",
      code,
      note,
      retryable,
      attemptedAt
    })
  };
}

function truncateError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  return message.length <= 800 ? message : `${message.slice(0, 799)}…`;
}

function selectExecutableTasks(
  plannedTasks: readonly ResearchTask[],
  taskLimit: number,
  remainingBudgetUnits: number,
  reserveUnattemptedPeerMarketPosition: boolean
): ResearchTask[] {
  const greedySelection = selectTasksWithinLimits(
    plannedTasks,
    taskLimit,
    remainingBudgetUnits
  );

  if (
    !reserveUnattemptedPeerMarketPosition ||
    greedySelection.some(isMandatoryPeerMarketPositionTask)
  ) {
    return greedySelection;
  }

  const reservedPeerTask = plannedTasks.find(
    (task) =>
      isMandatoryPeerMarketPositionTask(task) &&
      task.budgetCost <= remainingBudgetUnits
  );

  if (reservedPeerTask === undefined || taskLimit <= 0) {
    return greedySelection;
  }

  /*
   * Keep one bounded slot and its budget for the mandatory first peer attempt.
   * The remaining tasks still use the planner's priority order, and filtering
   * the final set through plannedTasks preserves that order during execution.
   */
  const selectedWithoutPeer = selectTasksWithinLimits(
    plannedTasks.filter((task) => task.id !== reservedPeerTask.id),
    taskLimit - 1,
    remainingBudgetUnits - reservedPeerTask.budgetCost
  );
  const selectedIds = new Set([
    reservedPeerTask.id,
    ...selectedWithoutPeer.map((task) => task.id)
  ]);

  return plannedTasks.filter((task) => selectedIds.has(task.id));
}

function selectTasksWithinLimits(
  plannedTasks: readonly ResearchTask[],
  taskLimit: number,
  remainingBudgetUnits: number
): ResearchTask[] {
  const tasks: ResearchTask[] = [];
  let selectedCost = 0;

  for (const task of plannedTasks) {
    if (tasks.length >= taskLimit) {
      break;
    }

    if (selectedCost + task.budgetCost > remainingBudgetUnits) {
      continue;
    }

    tasks.push(task);
    selectedCost += task.budgetCost;
  }

  return tasks;
}

function isMandatoryPeerMarketPositionTask(
  task: ResearchTask
): boolean {
  return (
    task.missingInformationId ===
    mandatoryPeerMarketPositionGapId
  );
}

function validateConnectorResult(
  rawResult: ResearchConnectorResult,
  connector: ResearchConnector,
  task: ResearchTask
): ResearchConnectorResult {
  const attemptedSourceUrls = attemptedSourceUrlsSchema
    .optional()
    .parse(rawResult.attemptedSourceUrls);

  if (rawResult.status === "failed") {
    return {
      status: "failed",
      failure: connectorFailureSchema.parse(rawResult.failure),
      ...(attemptedSourceUrls === undefined
        ? {}
        : { attemptedSourceUrls })
    };
  }

  const source = acquiredSourceSchema.parse(rawResult.source);
  const parsedSourceRecords = z
    .array(evidenceBundleSourceRecordSchema)
    .parse(rawResult.sourceRecords);
  const researchIntent = researchIntentForTask(task);

  if (
    researchIntent !== "target-gap" &&
    parsedSourceRecords.some((record) =>
      record.observedFacts.some(
        (fact) => fact.subjectRole === "target"
      )
    )
  ) {
    throw new ResearchIntegrityError(
      `Research task ${task.id} declared ${researchIntent} but returned target-scoped facts`
    );
  }

  const sourceRecords = parsedSourceRecords.map((record) =>
    evidenceBundleSourceRecordSchema.parse({
      ...record,
      observedFacts: record.observedFacts.map((fact) => ({
        ...fact,
        researchIntent
      }))
    })
  );

  if (source.connectorId !== connector.id) {
    throw new ResearchIntegrityError(
      `Connector ${connector.id} returned provenance for ${source.connectorId}`
    );
  }

  if (source.sourceType !== task.sourceType) {
    throw new ResearchIntegrityError(
      `Connector ${connector.id} returned source type ${source.sourceType} for task type ${task.sourceType}`
    );
  }

  const retrievedDate = source.retrievedAt.slice(0, 10);

  for (const record of sourceRecords) {
    if (record.retrievedDate !== retrievedDate) {
      throw new ResearchIntegrityError(
        `Evidence record ${record.id} retrieval date does not match acquired-source provenance`
      );
    }

    if (
      record.sourceUrl === source.sourceUrl &&
      source.documentHash !== undefined &&
      record.documentHash?.value !== source.documentHash.value
    ) {
      throw new ResearchIntegrityError(
        `Evidence record ${record.id} does not preserve the acquired document hash`
      );
    }
  }

  return {
    status: "acquired",
    source,
    sourceRecords,
    ...(attemptedSourceUrls === undefined
      ? {}
      : { attemptedSourceUrls })
  };
}

function admitConnectorResult(
  result: ResearchConnectorResult,
  bundle: EvidenceBundle,
  remainingEvidenceRecordSlots: number
): {
  readonly result: ResearchConnectorResult;
  readonly documentsAdded: number;
  readonly evidenceRecordsAdded: number;
  readonly evidenceRecordLimitHit: boolean;
} {
  if (result.status === "failed") {
    return {
      result,
      documentsAdded: 0,
      evidenceRecordsAdded: 0,
      evidenceRecordLimitHit: false
    };
  }

  const recordsById = new Map(
    bundle.sourceRecords.map((record) => [record.id, record] as const)
  );
  const newRecords: EvidenceBundleSourceRecord[] = [];

  for (const record of result.sourceRecords) {
    const existing = recordsById.get(record.id);

    if (existing !== undefined) {
      if (stableJson(existing) !== stableJson(record)) {
        throw new ResearchIntegrityError(
          `Acquired evidence record id ${record.id} conflicts with an existing record`
        );
      }

      continue;
    }

    recordsById.set(record.id, record);
    newRecords.push(record);
  }

  const acceptedRecords = newRecords.slice(
    0,
    Math.max(0, remainingEvidenceRecordSlots)
  );

  return {
    result: {
      ...result,
      sourceRecords: acceptedRecords
    },
    documentsAdded: 1,
    evidenceRecordsAdded: acceptedRecords.length,
    evidenceRecordLimitHit: acceptedRecords.length < newRecords.length
  };
}

function expandEvidenceBundle(
  bundle: EvidenceBundle,
  executions: readonly ResearchTaskExecution[],
  round: number
): EvidenceBundle {
  const sourceRecords = [...bundle.sourceRecords];
  const sourceRecordsById = new Map(
    sourceRecords.map((record) => [record.id, record] as const)
  );
  const failedNotes = [...bundle.failedNotes];
  const failedNoteIds = new Set(failedNotes.map((note) => note.id));

  for (const execution of executions) {
    if (execution.result.status === "failed") {
      const failedNote = failureNoteForExecution(execution, round);

      if (!failedNoteIds.has(failedNote.id)) {
        failedNotes.push(failedNote);
        failedNoteIds.add(failedNote.id);
      }

      continue;
    }

    for (const record of execution.result.sourceRecords) {
      const existing = sourceRecordsById.get(record.id);

      if (existing === undefined) {
        sourceRecords.push(record);
        sourceRecordsById.set(record.id, record);
        continue;
      }

      if (stableJson(existing) !== stableJson(record)) {
        throw new ResearchIntegrityError(
          `Acquired evidence record id ${record.id} conflicts with an existing record`
        );
      }
    }
  }

  return evidenceBundleSchema.parse({
    ...bundle,
    sourceRecords,
    failedNotes
  });
}

function failureNoteForExecution(
  execution: ResearchTaskExecution,
  round: number
): FailedEvidenceNote {
  if (execution.result.status !== "failed") {
    throw new ResearchIntegrityError(
      "Cannot create a failed note from an acquired result"
    );
  }

  const { failure } = execution.result;
  const digest = createHash("sha256")
    .update(`${String(round)}\n${execution.task.id}\n${failure.code}`)
    .digest("hex")
    .slice(0, 12);

  return failedEvidenceNoteSchema.parse({
    id: `research-failure-${digest}`,
    stage: failure.stage,
    ...(failure.sourceUrl !== undefined
      ? { sourceUrl: failure.sourceUrl }
      : {}),
    ...(failure.sourceTitle !== undefined
      ? { sourceTitle: failure.sourceTitle }
      : {}),
    attemptedAt: failure.attemptedAt,
    note: `[${failure.code}] ${failure.note}`
  });
}

function decideAfterRound(input: {
  readonly hasMissingInformation: boolean;
  readonly documentLimitReached: boolean;
  readonly evidenceRecordLimitReached: boolean;
  readonly durationLimitReached: boolean;
  readonly cancelled: boolean;
  readonly round: number;
  readonly policy: ResearchLoopPolicy;
  readonly tasksExecuted: number;
  readonly budgetUnitsConsumed: number;
}): "retry" | ResearchStopReason {
  if (!input.hasMissingInformation) {
    return "complete";
  }

  if (input.cancelled) {
    return "cancelled";
  }

  if (input.durationLimitReached) {
    return "duration-limit";
  }

  if (input.documentLimitReached) {
    return "document-limit";
  }

  if (input.evidenceRecordLimitReached) {
    return "evidence-record-limit";
  }

  if (input.round >= input.policy.maxRounds) {
    return "max-rounds";
  }

  if (input.tasksExecuted >= input.policy.maxTasks) {
    return "task-limit";
  }

  if (input.budgetUnitsConsumed >= input.policy.maxBudgetUnits) {
    return "budget-exhausted";
  }

  return "retry";
}

function emptyRoundResult(
  round: number,
  plannedTaskIds: readonly string[],
  eligibleEvidenceIds: readonly string[],
  missingInformation: ResearchRoundResult["remainingMissingInformation"],
  decision: ResearchStopReason
): ResearchRoundResult {
  return {
    round,
    plannedTaskIds,
    executions: [],
    eligibleEvidenceIdsBefore: eligibleEvidenceIds,
    eligibleEvidenceIdsAfter: eligibleEvidenceIds,
    newEligibleEvidenceIds: [],
    remainingMissingInformation: missingInformation,
    decision
  };
}

function buildLoopResult(input: {
  readonly bundle: EvidenceBundle;
  readonly ledger: ReturnType<typeof normalizeEvidenceBundle>;
  readonly missingInformation: ResearchLoopResult["remainingMissingInformation"];
  readonly initialMissingInformationIds: ReadonlySet<string>;
  readonly rounds: readonly ResearchRoundResult[];
  readonly stopReason: ResearchStopReason;
  readonly tasksExecuted: number;
  readonly documentsAcquired: number;
  readonly evidenceRecordsAcquired: number;
  readonly budgetUnitsConsumed: number;
  readonly durationMs: number;
  readonly policy: ResearchLoopPolicy;
}): ResearchLoopResult {
  const remainingIds = new Set(
    input.missingInformation.map((item) => item.id)
  );
  const resolvedMissingInformationIds = [...input.initialMissingInformationIds]
    .filter((id) => !remainingIds.has(id))
    .sort(compareStrings);

  return {
    bundle: input.bundle,
    ledger: input.ledger,
    remainingMissingInformation: input.missingInformation,
    resolvedMissingInformationIds,
    rounds: input.rounds,
    stopReason: input.stopReason,
    tasksExecuted: input.tasksExecuted,
    documentsAcquired: input.documentsAcquired,
    evidenceRecordsAcquired: input.evidenceRecordsAcquired,
    budgetUnitsConsumed: input.budgetUnitsConsumed,
    budgetUnitsRemaining:
      input.policy.maxBudgetUnits - input.budgetUnitsConsumed,
    durationMs: input.durationMs
  };
}

function sortedEvidenceIds(
  ledger: ReturnType<typeof normalizeEvidenceBundle>
): string[] {
  return ledger.evidence.map((record) => record.id).sort(compareStrings);
}

function changedEligibleEvidenceIds(
  before: ReturnType<typeof normalizeEvidenceBundle>,
  after: ReturnType<typeof normalizeEvidenceBundle>
): string[] {
  const beforeFactsByEvidenceId = new Map(
    before.evidence.map(
      (record) =>
        [
          record.id,
          new Set(record.observedFacts.map((fact) => fact.id))
        ] as const
    )
  );
  const changedIds: string[] = [];

  for (const record of after.evidence) {
    const previousFactIds = beforeFactsByEvidenceId.get(record.id);

    if (
      previousFactIds === undefined ||
      record.observedFacts.some((fact) => !previousFactIds.has(fact.id))
    ) {
      changedIds.push(record.id);
    }
  }

  return changedIds.sort(compareStrings);
}

function compareTasks(left: ResearchTask, right: ResearchTask): number {
  const priorityOrder = right.priority - left.priority;

  return priorityOrder !== 0
    ? priorityOrder
    : compareStrings(left.id, right.id);
}

function compareStrings(left: string, right: string): number {
  return left.localeCompare(right);
}

function createMonotonicStopwatch(now: () => number): {
  readonly elapsed: () => number;
} {
  const startedAt = readMonotonicTime(now);
  let previous = startedAt;

  return {
    elapsed: () => {
      const current = readMonotonicTime(now);

      if (current < previous) {
        throw new ResearchIntegrityError(
          "Research loop monotonic clock moved backwards"
        );
      }

      previous = current;

      return current - startedAt;
    }
  };
}

function readMonotonicTime(now: () => number): number {
  const value = now();

  if (!Number.isFinite(value)) {
    throw new ResearchIntegrityError(
      "Research loop monotonic clock must return a finite number"
    );
  }

  return value;
}

function stableJson(value: unknown): string {
  return JSON.stringify(sortJsonValue(value));
}

function sortJsonValue(value: unknown): import("./contracts.js").JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sortJsonValue(item));
  }

  if (typeof value !== "object") {
    throw new ResearchIntegrityError(
      "Research fingerprints require JSON-compatible values"
    );
  }

  const entries = Object.entries(value as Record<string, unknown>);

  return Object.fromEntries(
    entries
      .sort(([leftKey], [rightKey]) => compareStrings(leftKey, rightKey))
      .map(([key, item]) => [key, sortJsonValue(item)])
  );
}
