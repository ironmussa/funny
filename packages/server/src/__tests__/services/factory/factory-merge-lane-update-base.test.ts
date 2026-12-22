/**
 * Bringing the base in without waiting for checks (factory-merge-lane
 * `updateBase`, openspec factory-approval-survives-integration D1): what
 * `merge` does before it parks a high-risk change for a person.
 */
import { describe, expect, test } from 'bun:test';

import type { FactoryMergeWait } from '@funny/shared/contracts/factory-run-waits';
import { errAsync, okAsync } from 'neverthrow';

import { createMergeLane } from '../../../services/factory/landing/factory-merge-lane.js';
import { cleanMergeHost } from '../../helpers/factory-landing-fake.js';

const A = 'a'.repeat(40);
const BASE = 'f'.repeat(40);

type Update = 'updating' | 'conflict';

/**
 * A pull request `behind` commits behind its base. Each accepted update makes
 * a new head (a merge of the old one with the base); `movesAgain` puts the base
 * ahead again after each one.
 */
function laneOn(input: {
  behind: number;
  update?: Update;
  movesAgain?: boolean;
  /** The tree of a commit, when it is not a clean merge's. */
  trees?: Record<string, string>;
  /** Why the host refuses the temporary branch of the clean-merge check. */
  branchRefused?: string;
}) {
  const host = cleanMergeHost(input.trees);
  const refused = input.branchRefused;
  let head = A;
  let behind = input.behind;
  let updates = 0;
  let checksWaited = 0;
  const waits: Array<FactoryMergeWait | null> = [];
  const parents = new Map<string, string[]>();
  const lane = createMergeLane({
    prs: {
      pullHead: () => okAsync({ sha: head, baseRef: 'main', autoMerge: false }),
      baseDistance: (_pr, _base, sha) =>
        okAsync(sha === BASE ? { behindBy: 0, aheadBy: 0 } : { behindBy: behind, aheadBy: 1 }),
      updateBranch: () => {
        if (input.update === 'conflict') {
          return okAsync({ kind: 'conflict' as const, reason: 'merge conflict' });
        }
        updates += 1;
        const next = String(updates).repeat(40);
        parents.set(next, [head, BASE]);
        head = next;
        behind = input.movesAgain ? 1 : 0;
        return okAsync({ kind: 'updating' as const });
      },
      commitParents: (_pr, sha) => okAsync(parents.get(sha) ?? []),
      baseChanges: () => okAsync({ commits: [], files: [] }),
      changedFiles: () => okAsync({ files: [], truncated: false }),
      // updateBase does not use the merge queue.
      queue: null,
      integrationFor: (owner) => {
        const landing = host.integrationFor(owner);
        if (refused) {
          landing.setBranch = () => errAsync({ kind: 'forbidden', message: refused });
        }
        return landing;
      },
    },
    pullRequest: () => ({ repo: 'o/r', number: 2, userId: 'u1', projectId: 'p1' }),
    branch: 'factory/issue-1',
    signal: new AbortController().signal,
    waitChecks: async () => {
      checksWaited += 1;
      return { ok: true };
    },
    noteWait: async (wait) => {
      waits.push(wait);
    },
    sleep: async () => undefined,
  });
  return {
    lane,
    host,
    updates: () => updates,
    checksWaited: () => checksWaited,
    waits: () => waits,
  };
}

describe('updateBase', () => {
  test('a head behind its base is updated, and its checks are not waited on', async () => {
    const { lane, updates, checksWaited } = laneOn({ behind: 3 });

    const result = await lane.updateBase();

    expect(result).toEqual({
      kind: 'current',
      sha: '1'.repeat(40),
      carried: [{ from: A, to: '1'.repeat(40) }],
    });
    expect(updates()).toBe(1);
    expect(checksWaited()).toBe(0);
  });

  // Two parents say nothing of the content: whoever pushes the branch picks the tree.
  test('a merge with anything beyond the base brought in carries nothing', async () => {
    const merged = '1'.repeat(40);
    const { lane, host } = laneOn({ behind: 3, trees: { [merged]: 'something else' } });

    expect(await lane.updateBase()).toEqual({ kind: 'current', sha: merged, carried: [] });
    expect(await lane.isBaseMergeOf(A, merged)).toBe(false);
    expect(await lane.mergesBaseInto(A, merged)).toBe(true);
    // Made again on the host from the reviewed commit and the base; nothing is left behind.
    expect(host.calls.slice(0, 2)).toEqual([`set start-${A}`, `merge ${BASE}`]);
    expect(host.branches.size).toBe(0);
  });

  test('a merge the host would not check carries nothing, and the lane says why', async () => {
    const { lane } = laneOn({ behind: 3, branchRefused: 'Repository rule violations found.' });
    expect(lane.uncheckedMerge()).toBeNull();
    expect(await lane.updateBase()).toMatchObject({ kind: 'current', carried: [] });
    expect(lane.uncheckedMerge()).toBe('Repository rule violations found.');
  });

  test('a head that has its base asks GitHub for no update', async () => {
    const { lane, updates } = laneOn({ behind: 0 });

    expect(await lane.updateBase()).toEqual({ kind: 'current', sha: A, carried: [] });
    expect(updates()).toBe(0);
  });

  test('a conflict is sent back as code', async () => {
    const { lane } = laneOn({ behind: 2, update: 'conflict' });

    const result = await lane.updateBase();

    expect(result.kind).toBe('sent-back');
    expect(result.kind === 'sent-back' && result.why).toBe('conflict');
  });

  test('a base that keeps moving fails after a bounded number of updates', async () => {
    const { lane, updates } = laneOn({ behind: 1, movesAgain: true });

    const result = await lane.updateBase();

    expect(result.kind).toBe('failed');
    expect(updates()).toBe(5);
  });

  test('bringUpToDate still waits for the checks of the updated head', async () => {
    const { lane, checksWaited } = laneOn({ behind: 3 });

    expect((await lane.bringUpToDate()).kind).toBe('current');
    expect(checksWaited()).toBe(1);
  });

  test("bringUpToDate records that it waits on the updated head's checks, then clears it (#619)", async () => {
    const { lane, waits } = laneOn({ behind: 3 });

    await lane.bringUpToDate();

    expect(waits()).toEqual([{ kind: 'ci', pendingChecks: [] }, null]);
  });

  test('updateBase waits on no checks, so it records no wait', async () => {
    const { lane, waits } = laneOn({ behind: 3 });

    await lane.updateBase();

    expect(waits()).toEqual([]);
  });
});

describe('movedSince (openspec factory-merge-fewer-bounces, D1)', () => {
  test('the base moved: the head is the same commit and is behind', async () => {
    expect(await laneOn({ behind: 1 }).lane.movedSince(A)).toBe('base');
  });

  test('the head moved: the pull request is at another commit', async () => {
    expect(await laneOn({ behind: 0 }).lane.movedSince('b'.repeat(40))).toBe('head');
  });

  test('neither moved: what refused the merge is something else', async () => {
    expect(await laneOn({ behind: 0 }).lane.movedSince(A)).toBe('neither');
  });
});
