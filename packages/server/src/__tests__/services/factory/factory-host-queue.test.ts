/**
 * The host's merge queue is a member a host may lack (openspec
 * factory-host-ports, D4): without one, no base requires it.
 */
import { describe, expect, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import { hostQueueRequired } from '../../../services/factory/engine/factory-action-provider/shared.js';

const pr = { repo: 'o/r', number: 2, userId: 'u1', projectId: 'p1' };

describe('hostQueueRequired', () => {
  test('a host without a merge queue requires it for no base', async () => {
    const required = await hostQueueRequired({ queue: null }, pr, 'main');
    expect(required._unsafeUnwrap()).toBe(false);
  });

  test('a host with a merge queue is asked about the base', async () => {
    const asked: string[] = [];
    const required = await hostQueueRequired(
      {
        queue: {
          required: (_pr, baseRef) => {
            asked.push(baseRef);
            return okAsync(true);
          },
          enqueue: () => okAsync({ kind: 'queued' as const }),
          state: () => okAsync({ kind: 'queued' as const, position: 1 }),
        },
      },
      pr,
      'release',
    );
    expect(required._unsafeUnwrap()).toBe(true);
    expect(asked).toEqual(['release']);
  });
});
