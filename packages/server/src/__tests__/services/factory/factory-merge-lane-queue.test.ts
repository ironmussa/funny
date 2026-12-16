/**
 * Following GitHub's merge queue (factory-merge-lane `throughQueue`). Seen in a
 * real run (test-funny-queue #1): the queue merged the pull request, and one
 * reset connection while the factory looked at it again ended the run as failed.
 */
import { describe, expect, test } from 'bun:test';

import type { FactoryMergeWait } from '@funny/shared/contracts/factory-run-waits';
import { errAsync, okAsync } from 'neverthrow';

import type { FactoryPullRequestError } from '../../../services/factory/github/factory-pull-requests.js';
import { createMergeLane } from '../../../services/factory/landing/factory-merge-lane.js';

type Read =
  | 'merged'
  | 'queued'
  | 'not-queued'
  | 'closed'
  | { kind: 'queued'; position: number | null }
  | FactoryPullRequestError;

const isError = (read: Read): read is FactoryPullRequestError =>
  typeof read !== 'string' && 'message' in read;

const unreachable: FactoryPullRequestError = {
  kind: 'github-error',
  message: 'GitHub unreachable: ECONNRESET',
};

const notReached = (): never => {
  throw new Error('throughQueue reached a pull request read it does not need');
};

function laneReading(reads: Read[], enqueued: 'queued' | 'merged' = 'queued') {
  let read = 0;
  const waits: Array<FactoryMergeWait | null> = [];
  const lane = createMergeLane({
    prs: {
      queue: {
        required: () => okAsync(true),
        enqueue: () => okAsync({ kind: enqueued }),
        state: () => {
          const next = reads[Math.min(read++, reads.length - 1)]!;
          if (isError(next)) return errAsync(next);
          return okAsync(typeof next === 'string' ? { kind: next, position: null } : next);
        },
      },
      // throughQueue never reaches these: they fail the test if it does.
      pullHead: notReached,
      baseDistance: notReached,
      updateBranch: notReached,
      commitParents: notReached,
      baseChanges: notReached,
      changedFiles: notReached,
    },
    pullRequest: () => ({ repo: 'o/r', number: 2, userId: 'u1', projectId: 'p1' }),
    branch: 'factory/issue-1',
    signal: new AbortController().signal,
    waitChecks: async () => ({ ok: true }),
    noteWait: async (wait) => {
      waits.push(wait);
    },
    sleep: async () => undefined,
  });
  return {
    throughQueue: () => lane.throughQueue('a'.repeat(40)),
    reads: () => read,
    waits: () => waits,
  };
}

describe('following the merge queue', () => {
  test('a dropped connection while the queue merges is ridden out', async () => {
    const { throughQueue } = laneReading(['queued', unreachable, 'merged']);
    expect(await throughQueue()).toEqual({ kind: 'merged' });
  });

  // A run resumed at its merge after the queue merged its pull request.
  test('a pull request the queue already merged ends merged', async () => {
    const { throughQueue } = laneReading(['merged'], 'merged');
    expect(await throughQueue()).toEqual({ kind: 'merged' });
  });

  test('a few in a row, then an answer, still ends with the answer', async () => {
    const { throughQueue } = laneReading([unreachable, unreachable, unreachable, 'merged']);
    expect(await throughQueue()).toEqual({ kind: 'merged' });
  });

  test('GitHub unreachable for good fails the step, after a bounded number of tries', async () => {
    const { throughQueue, reads } = laneReading([unreachable]);
    expect(await throughQueue()).toMatchObject({ kind: 'failed', error: unreachable.message });
    expect(reads()).toBe(6);
  });

  test('an access error is not retried', async () => {
    const denied: FactoryPullRequestError = { kind: 'no-access', message: 'The App has no access' };
    const { throughQueue, reads } = laneReading([denied, 'merged']);
    expect(await throughQueue()).toMatchObject({ kind: 'failed', error: denied.message });
    expect(reads()).toBe(1);
  });

  test('records its place in the queue while queued, and clears it once it left (#619)', async () => {
    const { throughQueue, waits } = laneReading([
      { kind: 'queued', position: 3 },
      { kind: 'queued', position: 1 },
      { kind: 'queued', position: null },
      'merged',
    ]);
    expect(await throughQueue()).toEqual({ kind: 'merged' });
    expect(waits()).toEqual([
      { kind: 'queue', position: 3 },
      { kind: 'queue', position: 1 },
      { kind: 'queue', position: null },
      null,
    ]);
  });
});
