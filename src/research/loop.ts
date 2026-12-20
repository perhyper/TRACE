import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

import { z } from "zod";

import {
  isoDateTimeSchema
} from "../domain/schemas.js";
import type {
  ObservedFact
} from "../domain/schemas.js";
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

const mandatoryComparableGapIds = new Set([
  "missing-peer-cohort-prior",
  "missing-peer-market-position"
]);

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
      new Set(
        missingInformation
          .map((item) => item.id)
          .filter(
            (gapId) =>
              mandatoryComparableGapIds.has(gapId) &&
              !attemptHistory.some(
                (execution) =>
                  execution.task.missingInformationId === gapId
              )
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
        task,
        bundle.cohortScope?.excludedPeers.map((peer) => peer.name) ?? []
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
  unattemptedMandatoryGapIds: ReadonlySet<string>
): ResearchTask[] {
  const greedySelection = selectTasksWithinLimits(
    plannedTasks,
    taskLimit,
    remainingBudgetUnits
  );
  const representedMandatoryGapIds = new Set(
    greedySelection
      .map((task) => task.missingInformationId)
      .filter((gapId) => unattemptedMandatoryGapIds.has(gapId))
  );

  if (
    unattemptedMandatoryGapIds.size === 0 ||
    representedMandatoryGapIds.size ===
      unattemptedMandatoryGapIds.size
  ) {
    return greedySelection;
  }

  if (taskLimit <= 0) {
    return greedySelection;
  }

  /*
   * Keep bounded slots and budget for the first custom-cohort and broad-peer
   * attempts. The remaining tasks still use planner priority, and filtering
   * the final set through plannedTasks preserves execution order.
   */
  const reservedTasks: ResearchTask[] = [];
  const reservedGapIds = new Set<string>();
  let reservedBudgetUnits = 0;

  for (const task of plannedTasks) {
    if (
      reservedTasks.length >= taskLimit ||
      !unattemptedMandatoryGapIds.has(
        task.missingInformationId
      ) ||
      reservedGapIds.has(task.missingInformationId) ||
      reservedBudgetUnits + task.budgetCost >
        remainingBudgetUnits
    ) {
      continue;
    }

    reservedTasks.push(task);
    reservedGapIds.add(task.missingInformationId);
    reservedBudgetUnits += task.budgetCost;
  }

  if (reservedTasks.length === 0) {
    return greedySelection;
  }

  const reservedTaskIds = new Set(
    reservedTasks.map((task) => task.id)
  );
  const selectedWithoutReservedTasks = selectTasksWithinLimits(
    plannedTasks.filter((task) => !reservedTaskIds.has(task.id)),
    taskLimit - reservedTasks.length,
    remainingBudgetUnits - reservedBudgetUnits
  );
  const selectedIds = new Set([
    ...reservedTaskIds,
    ...selectedWithoutReservedTasks.map((task) => task.id)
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

function validateConnectorResult(
  rawResult: ResearchConnectorResult,
  connector: ResearchConnector,
  task: ResearchTask,
  excludedCohortPeerNames: readonly string[]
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
      observedFacts: record.observedFacts.map((fact) =>
        scopeObservedFactForTask(
          fact,
          researchIntent,
          task,
          excludedCohortPeerNames
        )
      )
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

function scopeObservedFactForTask(
  fact: ObservedFact,
  researchIntent: ReturnType<typeof researchIntentForTask>,
  task: ResearchTask,
  excludedCohortPeerNames: readonly string[]
): ObservedFact {
  const {
    cohortPeerName: _untrustedCohortPeerName,
    ...unscopedFact
  } = fact;
  void _untrustedCohortPeerName;
  const baseFact = {
    ...unscopedFact,
    researchIntent
  };

  if (
    researchIntent !== "peer-cohort" ||
    fact.metric !== "company-valuation"
  ) {
    return baseFact;
  }

  const allowedPeerNames = cohortPeerNamesForTask(task);

  if (allowedPeerNames.length === 0) {
    return baseFact;
  }

  const attributablePeers = allowedPeerNames.filter((peerName) =>
    cohortPeerIsValuationSubjectOrOwner(
      fact.statement,
      peerName
    )
  );
  const mentionedPeers = allowedPeerNames.filter((peerName) =>
    textMentionsCohortPeer(fact.statement, peerName)
  );
  const mentionsExcludedPeer = excludedCohortPeerNames.some(
    (peerName) =>
      textMentionsCohortPeer(fact.statement, peerName)
  );
  const assignedPeerName =
    typeof task.query["cohortPeerName"] === "string"
      ? task.query["cohortPeerName"]
      : undefined;
  const normalizedAssignedPeerName =
    assignedPeerName === undefined
      ? undefined
      : normalizeCohortPeerText(assignedPeerName);
  const peerName =
    assignedPeerName === undefined
      ? (
          attributablePeers.length === 1 &&
          mentionedPeers.length === 1 &&
          !mentionsExcludedPeer
            ? attributablePeers[0]
            : undefined
        )
      : (
          attributablePeers.some(
            (peerName) =>
              normalizeCohortPeerText(peerName) ===
              normalizedAssignedPeerName
          ) &&
          mentionedPeers.every(
            (peerName) =>
              normalizeCohortPeerText(peerName) ===
              normalizedAssignedPeerName
          ) &&
          !mentionsExcludedPeer
            ? assignedPeerName
            : undefined
        );

  return {
    ...baseFact,
    ...(peerName === undefined ? {} : { cohortPeerName: peerName })
  };
}

function cohortPeerNamesForTask(task: ResearchTask): string[] {
  const singular = task.query["cohortPeerName"];
  const plural = task.query["cohortPeerNames"];
  const candidates = [
    ...(typeof singular === "string" ? [singular] : []),
    ...(Array.isArray(plural)
      ? plural.filter(
          (value): value is string => typeof value === "string"
        )
      : [])
  ];
  const byNormalizedName = new Map<string, string>();

  for (const peerName of candidates) {
    const normalizedName = normalizeCohortPeerText(peerName);

    if (normalizedName.length > 0 && !byNormalizedName.has(normalizedName)) {
      byNormalizedName.set(normalizedName, peerName);
    }
  }

  return [...byNormalizedName.values()].sort(compareStrings);
}

function cohortPeerIsValuationSubjectOrOwner(
  text: string,
  peerName: string
): boolean {
  const textTokens = cohortPeerTokens(text);
  const peerTokenVariants = cohortPeerTokenVariants(peerName);

  return peerTokenVariants.some((peerTokens) =>
    textTokens.some((_, startIndex) => {
      if (
        !tokensMatchAt(textTokens, peerTokens, startIndex)
      ) {
        return false;
      }

      const before = textTokens.slice(0, startIndex);
      const after = textTokens.slice(
        startIndex + peerTokens.length
      );
      const isRelationalObject =
        cohortPeerFollowsRelationalToken(before);

      return (
        (
          !isRelationalObject &&
          hasDirectValuedPredicate(after)
        ) ||
        hasOwnedValuationPredicate(
          after,
          isRelationalObject
        ) ||
        hasValuationOfPeerPredicate(before, after) ||
        (
          !isRelationalObject &&
          (
            hasFinancingValuationPredicate(after) ||
            hasCompanyWithValuationPredicate(after)
          )
        )
      );
    })
  );
}

function cohortPeerTokenVariants(peerName: string): string[][] {
  const candidates = [
    cohortPeerTokens(peerName),
    cohortPeerTokens(stripCohortCorporateSuffix(peerName))
  ];
  const byKey = new Map<string, string[]>();

  for (const tokens of candidates) {
    if (tokens.length > 0) {
      byKey.set(tokens.join("\n"), tokens);
    }
  }

  return [...byKey.values()].sort(
    (left, right) => right.length - left.length
  );
}

function cohortPeerTokens(value: string): string[] {
  return normalizeCohortPeerText(value)
    .split(" ")
    .filter(Boolean);
}

function tokensMatchAt(
  textTokens: readonly string[],
  candidateTokens: readonly string[],
  startIndex: number
): boolean {
  return candidateTokens.every(
    (token, offset) =>
      textTokens[startIndex + offset] === token
  );
}

function startsWithTokens(
  tokens: readonly string[],
  expected: readonly string[]
): boolean {
  return tokensMatchAt(tokens, expected, 0);
}

function cohortPeerFollowsRelationalToken(
  before: readonly string[]
): boolean {
  const precedingToken = before.at(-1);

  return (
    precedingToken === "to" ||
    precedingToken === "of" ||
    precedingToken === "for" ||
    precedingToken === "with" ||
    precedingToken === "by" ||
    precedingToken === "from" ||
    precedingToken === "about" ||
    precedingToken === "against" ||
    precedingToken === "like" ||
    precedingToken === "including" ||
    precedingToken === "than" ||
    precedingToken === "and" ||
    precedingToken === "or" ||
    precedingToken === "versus" ||
    precedingToken === "vs" ||
    precedingToken === "rival"
  );
}

function hasDirectValuedPredicate(
  after: readonly string[]
): boolean {
  return [
    ["was", "valued"],
    ["is", "valued"],
    ["has", "been", "valued"],
    ["had", "been", "valued"]
  ].some((predicate) => startsWithTokens(after, predicate));
}

function hasOwnedValuationPredicate(
  after: readonly string[],
  isRelationalObject: boolean
): boolean {
  const possessiveOffset = after[0] === "s" ? 1 : 0;
  const possessiveValuation = valuationNounLength(
    after,
    possessiveOffset
  );

  if (
    possessiveOffset === 1 &&
    possessiveValuation !== undefined &&
    valuationPredicateStartsAt(
      after,
      possessiveOffset + possessiveValuation
    )
  ) {
    return true;
  }

  const compoundValuation = valuationNounLength(after, 0);

  if (
    !isRelationalObject &&
    compoundValuation !== undefined &&
    valuationPredicateStartsAt(after, compoundValuation)
  ) {
    return true;
  }

  if (
    isRelationalObject ||
    (after[0] !== "had" && after[0] !== "has")
  ) {
    return false;
  }

  const determinerOffset =
    after[1] === "a" ||
    after[1] === "an" ||
    after[1] === "the"
      ? 2
      : 1;
  const valuationLength = valuationNounLength(
    after,
    determinerOffset
  );

  return (
    valuationLength !== undefined &&
    valuationPredicateStartsAt(
      after,
      determinerOffset + valuationLength
    )
  );
}

function hasValuationOfPeerPredicate(
  before: readonly string[],
  after: readonly string[]
): boolean {
  const ownerPrefix = before.slice(-4);
  const hasOwnerPrefix = [
    ["valuation", "of"],
    ["valuation", "for"],
    ["company", "valuation", "of"],
    ["company", "valuation", "for"]
  ].some((prefix) =>
    startsWithTokens(
      ownerPrefix.slice(-prefix.length),
      prefix
    )
  );

  return (
    hasOwnerPrefix &&
    valuationPredicateStartsAt(after, 0)
  );
}

function hasFinancingValuationPredicate(
  after: readonly string[]
): boolean {
  if (
    after[0] !== "raised" &&
    after[0] !== "secured" &&
    after[0] !== "closed" &&
    after[0] !== "completed"
  ) {
    return false;
  }

  const bounded = after.slice(1, 25);
  const valuationIndex = bounded.findIndex(
    (_, index) =>
      valuationNounLength(bounded, index) !== undefined
  );
  const atIndex = bounded
    .slice(0, valuationIndex)
    .findLastIndex((token) => token === "at");

  if (valuationIndex < 0 || atIndex < 0) {
    return false;
  }

  const beforeAt = bounded.slice(0, atIndex);
  const afterAt = bounded.slice(atIndex + 1, valuationIndex);
  const hasValuationAmount = afterAt.some(isNumericToken);

  if (!hasValuationAmount) {
    return false;
  }

  if (after[0] === "raised" || after[0] === "secured") {
    return beforeAt.some(isNumericToken);
  }

  return beforeAt.some(
    (token) =>
      token === "financing" ||
      token === "round" ||
      token === "transaction"
  );
}

function isNumericToken(token: string): boolean {
  return /^\d+$/u.test(token);
}

function hasCompanyWithValuationPredicate(
  after: readonly string[]
): boolean {
  if (after[0] !== "is" && after[0] !== "was") {
    return false;
  }

  const companyIndex = after
    .slice(1, 18)
    .findIndex((token) => token === "company");

  if (companyIndex < 0) {
    return false;
  }

  const absoluteCompanyIndex = companyIndex + 1;

  if (after[absoluteCompanyIndex + 1] !== "with") {
    return false;
  }

  const valuationStart =
    after[absoluteCompanyIndex + 2] === "a" ||
    after[absoluteCompanyIndex + 2] === "an" ||
    after[absoluteCompanyIndex + 2] === "the"
      ? absoluteCompanyIndex + 3
      : absoluteCompanyIndex + 2;

  return valuationNounLength(after, valuationStart) !== undefined;
}

function valuationNounLength(
  tokens: readonly string[],
  startIndex: number
): number | undefined {
  const variants = [
    ["valuation"],
    ["company", "valuation"],
    ["enterprise", "valuation"],
    ["equity", "valuation"],
    ["headline", "valuation"],
    ["implied", "valuation"],
    ["pre", "money", "valuation"],
    ["post", "money", "valuation"]
  ];

  return variants.find((variant) =>
    tokensMatchAt(tokens, variant, startIndex)
  )?.length;
}

function valuationPredicateStartsAt(
  tokens: readonly string[],
  startIndex: number
): boolean {
  const tail = tokens.slice(startIndex);

  return [
    ["of"],
    ["at"],
    ["was"],
    ["is"],
    ["reached"],
    ["stood", "at"],
    ["rose", "to"],
    ["fell", "to"],
    ["equaled"],
    ["equalled"]
  ].some((predicate) => startsWithTokens(tail, predicate));
}

function textMentionsCohortPeer(
  text: string,
  peerName: string
): boolean {
  const textTokens = normalizeCohortPeerText(text)
    .split(" ")
    .filter(Boolean);
  const peerTokens = normalizeCohortPeerText(
    stripCohortCorporateSuffix(peerName)
  )
    .split(" ")
    .filter(Boolean);

  if (peerTokens.length === 0) {
    return false;
  }

  if (peerTokens.length === 1) {
    return textTokens.includes(peerTokens[0] ?? "");
  }

  return textTokens.some((_, startIndex) =>
    peerTokens.every(
      (token, offset) => textTokens[startIndex + offset] === token
    )
  );
}

function stripCohortCorporateSuffix(value: string): string {
  return value.replace(
    /(?:[,\s]+)(?:ag|corp(?:oration)?|gmbh|inc(?:orporated)?|llc|limited|ltd|nv|plc|pte|sa)\.?$/iu,
    ""
  );
}

function normalizeCohortPeerText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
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
  const updatedRecords: EvidenceBundleSourceRecord[] = [];

  for (const record of result.sourceRecords) {
    const existing = recordsById.get(record.id);

    if (existing !== undefined) {
      const merged = mergeCompatibleSourceRecords(existing, record);

      if (stableJson(existing) !== stableJson(merged)) {
        recordsById.set(record.id, merged);
        updatedRecords.push(merged);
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
      sourceRecords: [...updatedRecords, ...acceptedRecords]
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
  const sourceRecordIndexesById = new Map(
    sourceRecords.map((record, index) => [record.id, index] as const)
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
      const existingIndex = sourceRecordIndexesById.get(record.id);

      if (existingIndex === undefined) {
        sourceRecords.push(record);
        sourceRecordIndexesById.set(
          record.id,
          sourceRecords.length - 1
        );
        continue;
      }

      const existing = sourceRecords[existingIndex];

      if (existing === undefined) {
        throw new ResearchIntegrityError(
          `Evidence record index disappeared for ${record.id}`
        );
      }

      sourceRecords[existingIndex] = mergeCompatibleSourceRecords(
        existing,
        record
      );
    }
  }

  return evidenceBundleSchema.parse({
    ...bundle,
    sourceRecords,
    failedNotes
  });
}

function mergeCompatibleSourceRecords(
  existing: EvidenceBundleSourceRecord,
  incoming: EvidenceBundleSourceRecord
): EvidenceBundleSourceRecord {
  const {
    observedFacts: existingFacts,
    ...existingProvenance
  } = existing;
  const {
    observedFacts: incomingFacts,
    ...incomingProvenance
  } = incoming;

  if (stableJson(existingProvenance) !== stableJson(incomingProvenance)) {
    throw new ResearchIntegrityError(
      `Acquired evidence record id ${incoming.id} conflicts with existing provenance`
    );
  }

  const factsBySemanticKey = new Map<string, ObservedFact>();
  const semanticKeyByFactId = new Map<string, string>();

  for (const fact of existingFacts) {
    const {
      id: _sourceFactId,
      ...semanticFact
    } = fact;
    void _sourceFactId;
    const semanticKey = stableJson(semanticFact);

    if (!factsBySemanticKey.has(semanticKey)) {
      factsBySemanticKey.set(semanticKey, fact);
      semanticKeyByFactId.set(fact.id, semanticKey);
    }
  }

  for (const fact of incomingFacts) {
    const {
      id: _sourceFactId,
      ...semanticFact
    } = fact;
    void _sourceFactId;
    const semanticKey = stableJson(semanticFact);

    if (factsBySemanticKey.has(semanticKey)) {
      continue;
    }

    const existingSemanticForId = semanticKeyByFactId.get(fact.id);
    const admittedFact =
      existingSemanticForId === undefined
        ? fact
        : {
            ...fact,
            id: mergedFactId(incoming.id, semanticKey)
          };

    factsBySemanticKey.set(semanticKey, admittedFact);
    semanticKeyByFactId.set(admittedFact.id, semanticKey);
  }

  return evidenceBundleSourceRecordSchema.parse({
    ...existingProvenance,
    observedFacts: [...factsBySemanticKey.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([, fact]) => fact)
  });
}

function mergedFactId(
  recordId: string,
  semanticKey: string
): string {
  const digest = createHash("sha256")
    .update(`${recordId}\n${semanticKey}`)
    .digest("hex")
    .slice(0, 16);

  return `research-fact-${digest}`;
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
