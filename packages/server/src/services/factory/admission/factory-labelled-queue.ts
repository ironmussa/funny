/**
 * Which labelled issues the factory keeps in its queue (automatic mode). Pure:
 * the watcher lists the issues, reads each candidate's history and writes.
 *
 * @domain subdomain: Issue Factory
 * @domain type: domain-service
 * @domain layer: domain
 */

import { FACTORY_ON_HOLD_LABEL } from '@funny/shared/contracts/factory';

import type { FactoryIssue } from '../github/index.js';
import type { FactoryRunView } from '../runs/index.js';
import type { WatchedFactory } from '../settings/index.js';

/** Runs of an issue that may fail before the factory stops re-admitting it. */
export const MAX_ATTEMPTS = 3;

/** Whether an issue whose runs failed `failures` times may be queued again. */
export const mayQueueAgain = (failures: number): boolean => failures < MAX_ATTEMPTS;

/** The changes to the queue's labelled runs. */
export interface LabelledQueueChanges {
  /** Labelled runs that leave the queue, and why. */
  drop: Array<{ run: FactoryRunView; reason: string }>;
  /**
   * Listed issues that may join the queue if their history allows (no run
   * open, none settled, `mayQueueAgain`), in listing order.
   */
  candidates: number[];
}

/** A factory in manual mode takes no issue by its label: its labelled runs leave the queue. */
export function labelledRunsOutOfAutomaticMode(
  waiting: readonly FactoryRunView[],
): LabelledQueueChanges['drop'] {
  return waiting.flatMap((run) =>
    run.source === 'label' ? [{ run, reason: 'the factory is not in automatic mode' }] : [],
  );
}

/**
 * The labelled runs that leave the queue and the labelled issues that may join
 * it, in automatic mode. A labelled run leaves once its issue is no longer
 * listed, but only when the listing is shorter than a page: missing from a
 * full page is not proof the label is gone. An issue already waiting, or
 * carrying the on-hold label, is no candidate.
 */
export function labelledQueueChanges(input: {
  /** The factory's queue. */
  waiting: readonly FactoryRunView[];
  /** The ready issues GitHub listed, oldest first. */
  listed: readonly FactoryIssue[];
  /** The listing's page size. */
  pageSize: number;
}): LabelledQueueChanges {
  const listedNumbers = new Set(input.listed.map((issue) => issue.number));
  const drop =
    input.listed.length < input.pageSize
      ? input.waiting.flatMap((run) =>
          run.source === 'label' && run.issueNumber !== null && !listedNumbers.has(run.issueNumber)
            ? [{ run, reason: 'its issue lost the label or was closed' }]
            : [],
        )
      : [];
  const inQueue = new Set(input.waiting.map((run) => run.issueNumber));
  const candidates = input.listed.flatMap((issue) =>
    // A person (or the factory, putting a run on hold) marked it as blocked.
    issue.labels?.includes(FACTORY_ON_HOLD_LABEL) || inQueue.has(issue.number)
      ? []
      : [issue.number],
  );
  return { drop, candidates };
}

/** Whether a factory in `mode` takes issues by their label. */
export const takesLabelledIssues = (mode: WatchedFactory['mode']): boolean => mode === 'automatic';
