/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * What a step remembers of the work it started (openspec
 * durable-workflow-runs, D5), kept in its execution's checkpoint: for each try
 * of the step, and each fixer between two tries, the identity of the agent
 * thread or runner step, stored before it is started. A resumed execution
 * begins again at its first try, so a try that failed answers with its stored
 * failure and the one that was working is picked up where it was.
 */
import { createHash } from 'node:crypto';

import type { JsonValue } from '@funny/shared/json';
import type { ActionExecution } from '@funny/workflows/compiler';
import { z } from 'zod';

const workMemory = z.object({
  /** Which piece of work this is: 2 after the first one was stopped with its branch. */
  round: z.number().int().positive(),
  /** The agent thread of the step, chosen before it is created. */
  threadId: z.string().optional(),
  /** The correction the agent is answering (`output_format`). */
  correction: z
    .object({
      count: z.number().int().positive(),
      text: z.string(),
      /** The thread's `completedAt` before it was sent, and when that was. */
      completedAt: z.string().nullable(),
      sentAt: z.string(),
    })
    .optional(),
  /** The question an approval step asked, chosen before it is stored. */
  approvalId: z.string().optional(),
  /** The runner may have started this step: it is asked for it, never told to start it again. */
  asked: z.boolean().optional(),
  /** Since when it waits for the owner's runner (epoch ms). */
  waitingSince: z.number().optional(),
  /** Why it failed. */
  failed: z.string().optional(),
});

type WorkMemory = z.infer<typeof workMemory>;

interface StepMemory {
  origin: number;
  work: Record<string, WorkMemory>;
}

const stepMemory = z
  .object({
    /** The start of the execution the work belongs to: a new start is new work. */
    origin: z.number().int().positive(),
    work: z.record(z.string(), workMemory),
  })
  // A step that calls a workflow keeps its call number beside it.
  .catchall(z.json());

/** What names an execution: the engine's run id, the node, its visit and its start. */
type ExecutionName = Pick<ActionExecution, 'runId' | 'nodeId' | 'visit' | 'attempt'>;

const memoryOf = (execution: ExecutionName & { data?: unknown }): StepMemory =>
  stepMemory.safeParse(execution.data).data ?? { origin: execution.attempt, work: {} };

/** Names a piece of work for the runner. */
const keyOf = (name: ExecutionName, origin: number, slot: string, round: number) =>
  createHash('sha256')
    .update(JSON.stringify([name.runId, name.nodeId, name.visit, origin, slot, round]))
    .digest('hex');

/** The agent threads an execution remembers, the try's before its fixer's. */
export function startedThreads(data: JsonValue | undefined): string[] {
  const work = stepMemory.safeParse(data).data?.work ?? {};
  return Object.values(work).flatMap(({ threadId }) => (threadId === undefined ? [] : [threadId]));
}

/** The threads and runner steps an unfinished execution may still have at work. */
export function unfinishedWork(execution: ExecutionName & { data?: unknown }) {
  const { origin, work } = memoryOf(execution);
  const open = Object.entries(work).filter(([, piece]) => piece.failed === undefined);
  return {
    threadIds: open.flatMap(([, { threadId }]) => (threadId === undefined ? [] : [threadId])),
    stepKeys: open.flatMap(([slot, { asked, round }]) =>
      asked ? [keyOf(execution, origin, slot, round)] : [],
    ),
  };
}

export type StepWork = ReturnType<typeof stepWork>;

/**
 * The memory of one piece of work: a try of the step, or with `fixer` the agent
 * that repairs a failed one.
 */
export function stepWork(execution: ActionExecution, kind: 'try' | 'fixer') {
  const slot = `${kind}-${execution.tryNumber}`;
  const memory = () => memoryOf(execution);
  const current = (): WorkMemory => memory().work[slot] ?? { round: 1 };
  const store = (work: WorkMemory) => {
    const all = memory();
    return execution.checkpoint({ ...all, work: { ...all.work, [slot]: work } });
  };
  return {
    signal: execution.signal,
    current,
    /** Change what is remembered; an undefined field is forgotten. */
    save: (changes: Partial<WorkMemory>) => store({ ...current(), ...changes }),
    /**
     * Forget work that is about to be stopped: the step begins another one if
     * it runs again. A run that already ended has nothing to begin.
     */
    abandon: () => store({ round: current().round + 1 }).catch(() => undefined),
    /** The step was started before: it failed, or was stopped, and begins once more. */
    startedBefore: () => memory().origin > 1 || execution.tryNumber > 1 || current().round > 1,
    /** Names this piece of work for the runner. */
    key: () => keyOf(execution, memory().origin, slot, current().round),
  };
}
