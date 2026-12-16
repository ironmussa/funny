/**
 * A lane's sync with the branch its factory merges into (openspec
 * factory-lanes, D4): the transition table, and the steps over a fake GitHub
 * with the lane row in a real test database (the moves are compare-and-set).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import type { CiState } from '@funny/core/github-app';
import { errAsync, okAsync } from 'neverthrow';

import type { FactoryMergeOutcome } from '../../../services/factory/github/factory-pull-requests.js';
import { RERUN_INTERVAL_MS } from '../../../services/factory/host/blocked-ci.js';
import {
  createLaneSync,
  LANE_SYNC_LIMIT_WAIT_MS,
  LANE_SYNC_MIN_INTERVAL_MS,
  LANE_SYNC_NO_CHECKS_MS,
  LANE_SYNC_TRANSITIONS,
  nextLaneSyncState,
  type LaneSyncDeps,
  type LaneSyncState,
} from '../../../services/factory/lanes/factory-lane-sync.js';
import { createFactoryLanesRepository } from '../../../services/factory/lanes/factory-lanes.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { present } from '../../helpers/builders-services.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
let factoryId: string;
const lanes = createFactoryLanesRepository();
const T0 = Date.parse('2026-11-26T10:00:00Z');

beforeEach(async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  const settings = createFactorySettingsService();
  (await settings.save('alice', 'p1', { enabled: true, baseBranch: 'dev' }))._unsafeUnwrap();
  factoryId = present((await settings.factoryId('alice', 'p1'))._unsafeUnwrap(), 'a factory');
  (await lanes.ensure(factoryId, { name: 'a', branch: 'feature/a' }))._unsafeUnwrap();
});

/** A fake repository: branch heads, which branch contains which commit, and what GitHub answers. */
function world(
  over: {
    merge?: 'merged' | 'nothing' | 'conflict';
    ci?: CiState;
    outcome?: FactoryMergeOutcome;
    holders?: string[];
    /** The factory has an agent for the syncs it cannot settle itself. */
    agent?: boolean;
  } = {},
) {
  const state = {
    heads: { dev: 'dev-2', 'feature/a': 'a-1' } as Record<string, string>,
    contains: {} as Record<string, string[]>,
    merge: over.merge ?? ('merged' as const),
    ci: over.ci ?? ({ kind: 'green' } as CiState),
    outcome:
      over.outcome ??
      ({ kind: 'merged', method: 'merge', branchDeleted: true } as FactoryMergeOutcome),
    holders: over.holders ?? [],
    now: T0,
    calls: [] as string[],
    merges: [] as Array<{ number: number; sha?: string; method?: string }>,
    turns: [] as string[],
    /** The agent's thread: its status and when its last turn ended. */
    thread: null as { status: string; completedAt: string | null } | null,
    started: [] as Array<{ branch: string; baseBranch: string; prompt: string }>,
    followUps: [] as string[],
    /** The check names of each re-run asked of GitHub. */
    reruns: [] as string[][],
    /** The sync pull request's state on GitHub, by number. */
    prStates: {} as Record<number, 'open' | 'merged' | 'closed'>,
    /** The number the next opened pull request gets. */
    nextPr: 77,
  };
  const deps: LaneSyncDeps = {
    lanes,
    now: () => state.now,
    limitReruns: new Map(),
    baseBranch: async () => 'dev',
    branches: {
      branchHead: (branch) => okAsync(state.heads[branch] ?? null),
      branchContains: (branch, sha) => okAsync(state.contains[sha]?.includes(branch) ?? false),
      resetBranch: (branch, sha) => {
        state.calls.push(`reset ${branch} ${sha}`);
        state.heads[branch] = sha;
        return okAsync(undefined);
      },
      mergeInto: (branch, sha) => {
        state.calls.push(`merge ${sha} into ${branch}`);
        return okAsync(state.merge);
      },
      openPullRequest: (input) => {
        state.calls.push(`pr ${input.head} -> ${input.base}`);
        return okAsync(state.nextPr);
      },
      deleteBranch: (branch) => {
        state.calls.push(`delete ${branch}`);
        return okAsync(undefined);
      },
      // A sync picks no commit: only "Finish lane" does.
      ownCommits: () => okAsync([]),
      pickedCommits: () => okAsync(new Set<string>()),
      cherryPick: () => okAsync('empty' as const),
    },
    pullRequests: {
      ciState: () => okAsync(state.ci),
      prState: (pr) => okAsync(state.prStates[pr.number] ?? 'open'),
      pullHead: () => okAsync({ sha: 'sync-head', baseRef: 'feature/a', autoMerge: false }),
      merge: (pr, options) => {
        state.merges.push({ number: pr.number, sha: options?.sha, method: options?.method });
        return okAsync(state.outcome);
      },
      rerunBlockedChecks: (_pr, checks) => {
        state.reruns.push(checks.map((check) => check.name));
        return okAsync(checks.length);
      },
    },
    mergeTurn: {
      holders: async () => [...state.holders],
      take: async (group, holder) => {
        state.turns.push(`take ${group}`);
        state.holders.push(holder);
      },
      release: async (group, holder) => {
        state.turns.push(`release ${group}`);
        state.holders = state.holders.filter((one) => one !== holder);
      },
    },
  };
  if (over.agent) {
    deps.agent = {
      start: async (input) => {
        state.started.push(input);
        state.thread = { status: 'running', completedAt: null };
        return { threadId: 't-sync' };
      },
      followUp: async (_threadId, content) => {
        state.followUps.push(content);
        return true;
      },
      turn: async () => state.thread,
    };
  }
  const sync = createLaneSync(deps, {
    factoryId,
    reader: { repo: 'o/r', ownerId: 'alice', projectId: 'p1' },
  });
  return { state, sync, deps };
}

const lane = async () => present((await lanes.find(factoryId, 'a'))._unsafeUnwrap(), 'the lane');

describe('the lane sync transitions', () => {
  test.each([
    ['idle', 'start', 'merging'],
    ['merging', 'clean', 'checking'],
    ['merging', 'nothing', 'idle'],
    ['checking', 'merged', 'idle'],
    ['merging', 'conflict', 'resolving'],
    ['checking', 'red', 'resolving'],
    ['checking', 'limited', 'checking'],
    ['checking', 'reopened', 'checking'],
    ['resolving', 'again', 'resolving'],
    ['resolving', 'resolved', 'checking'],
    ['resolving', 'fail', 'needs_human'],
    ['merging', 'fail', 'needs_human'],
    ['checking', 'fail', 'needs_human'],
    ['needs_human', 'retry', 'merging'],
    ['needs_human', 'settle', 'idle'],
  ] as const)('%s --%s--> %s', (from, event, to) => {
    expect(nextLaneSyncState(from, event)).toBe(to);
  });

  test('an event does not apply from a state it does not leave', () => {
    expect(nextLaneSyncState('checking', 'start')).toBeNull();
    expect(nextLaneSyncState('idle', 'merged')).toBeNull();
    expect(nextLaneSyncState('idle', 'retry')).toBeNull();
    const states: LaneSyncState[] = ['idle', 'merging', 'resolving', 'checking', 'needs_human'];
    for (const move of Object.values(LANE_SYNC_TRANSITIONS)) {
      expect(states).toContain(move.to);
    }
  });

  test('two starts at once: one makes the move', async () => {
    const { id } = await lane();
    const [first, second] = await Promise.all([
      lanes.moveSync(id, LANE_SYNC_TRANSITIONS.start),
      lanes.moveSync(id, LANE_SYNC_TRANSITIONS.start),
    ]);
    expect([first._unsafeUnwrap(), second._unsafeUnwrap()].sort()).toEqual([false, true]);
  });
});

describe('a lane sync', () => {
  test('the base moved: its head is merged on a scratch branch and a pull request opens', async () => {
    const { state, sync } = world();
    await sync.tick();

    expect(state.calls).toEqual([
      'reset factory/sync/a a-1',
      'merge dev-2 into factory/sync/a',
      'pr factory/sync/a -> feature/a',
    ]);
    expect(await lane()).toMatchObject({
      syncState: 'checking',
      syncBaseSha: 'dev-2',
      syncPrNumber: 77,
    });
  });

  test('green checks: merged with a merge commit, in the turn of the lane, and the lane is in sync', async () => {
    const { state, sync } = world();
    await sync.tick();
    await sync.tick();

    expect(state.merges).toEqual([{ number: 77, sha: 'sync-head', method: 'merge' }]);
    expect(state.turns).toEqual(['take merge:o/r:feature/a', 'release merge:o/r:feature/a']);
    expect(state.calls.at(-1)).toBe('delete factory/sync/a');
    expect(await lane()).toMatchObject({
      syncState: 'idle',
      lastSyncedBaseSha: 'dev-2',
      syncPrNumber: null,
      syncError: null,
    });
  });

  test('a lane that already contains the base head starts nothing', async () => {
    const { state, sync } = world();
    state.contains['dev-2'] = ['feature/a'];
    // Never seen to contain its base yet.
    expect((await lane()).lastSyncedAt).toBeNull();
    const before = Date.now();
    await sync.tick();
    expect(state.calls).toEqual([]);
    expect(await lane()).toMatchObject({ syncState: 'idle', lastSyncedBaseSha: 'dev-2' });
    // Seeing that it contains the base is a sync, and its time is recorded.
    const at = Date.parse((await lane()).lastSyncedAt ?? '');
    expect(at).toBeGreaterThanOrEqual(before);
  });

  test('the base moving again within the hour waits for the hour', async () => {
    const { state, sync } = world();
    await sync.tick();
    await sync.tick();
    state.heads.dev = 'dev-3';
    state.now = T0 + LANE_SYNC_MIN_INTERVAL_MS - 1000;
    await sync.tick();
    expect(await lane()).toMatchObject({ syncState: 'idle', lastSyncedBaseSha: 'dev-2' });

    state.now = T0 + LANE_SYNC_MIN_INTERVAL_MS + 1000;
    await sync.tick();
    expect(await lane()).toMatchObject({ syncState: 'checking', syncBaseSha: 'dev-3' });
  });

  test('checks still running: nothing is merged yet', async () => {
    const { state, sync } = world({ ci: { kind: 'pending' } });
    await sync.tick();
    await sync.tick();
    expect(state.merges).toEqual([]);
    expect((await lane()).syncState).toBe('checking');
  });

  test('a conflict waits for a person, and goes on once the lane contains the base', async () => {
    const { state, sync } = world({ merge: 'conflict' });
    await sync.tick();
    const stuck = await lane();
    expect(stuck.syncState).toBe('needs_human');
    expect(stuck.syncError).toContain('conflicts');
    // No pull request: there is nothing to open one from.
    expect(state.calls.filter((call) => call.startsWith('pr '))).toEqual([]);

    // No other sync starts while it waits.
    state.now = T0 + 2 * LANE_SYNC_MIN_INTERVAL_MS;
    await sync.tick();
    expect((await lane()).syncState).toBe('needs_human');

    // A person merged dev into feature/a by hand.
    state.contains['dev-2'] = ['feature/a'];
    await sync.tick();
    expect(await lane()).toMatchObject({
      syncState: 'idle',
      lastSyncedBaseSha: 'dev-2',
      syncError: null,
    });
  });

  test('failing checks wait for a person, with the checks named', async () => {
    const { sync } = world({
      ci: {
        kind: 'failing',
        checks: [{ name: 'test', url: 'u', conclusion: 'failure' }],
      } as CiState,
    });
    await sync.tick();
    await sync.tick();
    const stuck = await lane();
    expect(stuck.syncState).toBe('needs_human');
    expect(stuck.syncError).toContain('test');
  });

  test('no check at all: waits a while, then says the workflows may not run for the branch', async () => {
    const { state, sync } = world({ ci: { kind: 'none' } });
    await sync.tick();
    await sync.tick();
    expect((await lane()).syncState).toBe('checking');

    state.now = T0 + LANE_SYNC_NO_CHECKS_MS + 1000;
    await sync.tick();
    const stuck = await lane();
    expect(stuck.syncState).toBe('needs_human');
    expect(stuck.syncError).toContain('feature/a');
  });

  describe('checks a GitHub limit keeps from running', () => {
    const limited: CiState = {
      kind: 'blocked',
      checks: [
        { name: 'Semgrep', conclusion: 'failure', excerpt: '', cause: 'artifact-quota' },
        { name: 'Labeler', conclusion: 'failure', excerpt: '', cause: 'actions-budget' },
      ],
    };

    test('the sync waits at the checks, names the limit and re-runs them, never the agent', async () => {
      const { state, sync } = world({ ci: limited, agent: true });
      await sync.tick();
      await sync.tick();

      const waiting = await lane();
      expect(waiting.syncState).toBe('checking');
      expect(waiting.syncError).toContain('GitHub Actions artifact storage full');
      expect(waiting.syncError).toContain('GitHub Actions budget exhausted');
      expect(waiting.syncError).toContain('Semgrep');
      expect(waiting.syncAttempts).toBe(0);
      expect(state.started).toEqual([]);
      expect(state.reruns).toEqual([['Semgrep', 'Labeler']]);
    });

    test('still blocked: re-run again only after the interval', async () => {
      const { state, sync } = world({ ci: limited });
      await sync.tick();
      await sync.tick();
      state.now = T0 + RERUN_INTERVAL_MS - 1000;
      await sync.tick();
      expect(state.reruns).toHaveLength(1);

      state.now = T0 + RERUN_INTERVAL_MS + 1000;
      await sync.tick();
      expect(state.reruns).toHaveLength(2);
      expect((await lane()).syncState).toBe('checking');
    });

    test('the limit lifted: the note goes while the checks run, and green merges the sync', async () => {
      const { state, sync } = world({ ci: limited });
      await sync.tick();
      await sync.tick();

      state.ci = { kind: 'pending' };
      await sync.tick();
      expect(await lane()).toMatchObject({ syncState: 'checking', syncError: null });

      state.ci = { kind: 'green' };
      await sync.tick();
      expect(state.merges).toEqual([{ number: 77, sha: 'sync-head', method: 'merge' }]);
      expect(await lane()).toMatchObject({ syncState: 'idle', syncError: null });
    });

    test('a limit that lasts a day goes to a person', async () => {
      const { state, sync } = world({ ci: limited });
      await sync.tick();
      await sync.tick();
      state.now = T0 + LANE_SYNC_LIMIT_WAIT_MS + 1000;
      await sync.tick();
      const stuck = await lane();
      expect(stuck.syncState).toBe('needs_human');
      expect(stuck.syncError).toContain('not lifted in a day');
    });

    test('blocked for another reason (no limit named) still goes to a person', async () => {
      const { state, sync } = world({
        ci: {
          kind: 'blocked',
          checks: [{ name: 'deploy', conclusion: 'action_required', excerpt: '' }],
        },
      });
      await sync.tick();
      await sync.tick();
      expect((await lane()).syncState).toBe('needs_human');
      expect(state.reruns).toEqual([]);
    });
  });

  // A retry puts the scratch branch back at the lane's head, and GitHub closes
  // the pull request that was open from it: it never gets a check again.
  test('a sync pull request closed without merging is replaced, and its checks get their time', async () => {
    const { state, sync } = world({ ci: { kind: 'none' } });
    await sync.tick();
    state.prStates[77] = 'closed';
    state.nextPr = 78;
    state.now = T0 + LANE_SYNC_NO_CHECKS_MS + 1000;
    await sync.tick();

    const replaced = await lane();
    expect(replaced).toMatchObject({ syncState: 'checking', syncPrNumber: 78, syncError: null });

    // The new pull request has its own wait for a first check.
    await sync.tick();
    expect((await lane()).syncState).toBe('checking');
    state.ci = { kind: 'green' };
    await sync.tick();
    expect(state.merges).toEqual([{ number: 78, sha: 'sync-head', method: 'merge' }]);
  });

  test('a repository that refuses merge commits is reported, never squashed', async () => {
    const { state, sync } = world({
      outcome: { kind: 'not-mergeable', reason: 'Merge commits are not allowed' },
    });
    await sync.tick();
    await sync.tick();
    expect(state.merges.every((merge) => merge.method === 'merge')).toBe(true);
    const stuck = await lane();
    expect(stuck.syncState).toBe('needs_human');
    expect(stuck.syncError).toContain('merge commits');
  });

  test('a run of the lane holds the merge group: the sync waits for its turn', async () => {
    const { state, sync } = world({ holders: ['run-1'] });
    await sync.tick();
    await sync.tick();
    expect(state.merges).toEqual([]);
    expect((await lane()).syncState).toBe('checking');

    state.holders = [];
    await sync.tick();
    expect(state.merges).toHaveLength(1);
    expect((await lane()).syncState).toBe('idle');
  });

  test('a sync in flight resumes from the lane row after a restart', async () => {
    const first = world();
    await first.sync.tick();
    // A new process: nothing in memory, only the row.
    const second = world();
    await second.sync.tick();
    expect(second.state.merges).toEqual([{ number: 77, sha: 'sync-head', method: 'merge' }]);
    expect((await lane()).syncState).toBe('idle');
  });

  test('a finished lane is not synced', async () => {
    testDb.sqlite.run(`UPDATE factory_lanes SET state = 'finished'`);
    const { state, sync } = world();
    await sync.tick();
    expect(state.calls).toEqual([]);
  });

  test('GitHub unreadable: the lane stays where it is', async () => {
    const { deps } = world();
    const sync = createLaneSync(
      {
        ...deps,
        branches: {
          ...deps.branches,
          branchHead: () => errAsync({ kind: 'transient' as const, message: '502' }),
        },
      },
      { factoryId, reader: { repo: 'o/r', ownerId: 'alice', projectId: 'p1' } },
    );
    await sync.tick();
    expect((await lane()).syncState).toBe('idle');
  });
});

describe('a lane sync the server cannot settle', () => {
  const failing: CiState = {
    kind: 'failing',
    checks: [{ name: 'test', conclusion: 'failure', excerpt: 'expected 3, got 2' }],
  };

  test('a conflict starts one agent on the scratch branch, and its pushed merge goes to the checks', async () => {
    const { state, sync } = world({ merge: 'conflict', agent: true });
    await sync.tick();

    expect(state.started).toHaveLength(1);
    expect(state.started[0]).toMatchObject({ branch: 'factory/sync/a', baseBranch: 'feature/a' });
    expect(state.started[0]!.prompt).toContain('origin/dev');
    expect(state.started[0]!.prompt).toContain('never a rebase');
    expect(await lane()).toMatchObject({
      syncState: 'resolving',
      syncThreadId: 't-sync',
      syncAttempts: 1,
    });

    // Still working: nothing happens.
    await sync.tick();
    expect((await lane()).syncState).toBe('resolving');

    // Its turn ended with the merge pushed.
    state.thread = { status: 'completed', completedAt: '2026-11-26T10:05:00Z' };
    state.contains['dev-2'] = ['factory/sync/a'];
    await sync.tick();
    expect(await lane()).toMatchObject({ syncState: 'checking', syncPrNumber: 77 });

    await sync.tick();
    expect(state.merges).toEqual([{ number: 77, sha: 'sync-head', method: 'merge' }]);
    expect((await lane()).syncState).toBe('idle');
  });

  test('a turn that ended without the merge pushed is asked again, once per turn', async () => {
    const { state, sync } = world({ merge: 'conflict', agent: true });
    await sync.tick();
    state.thread = { status: 'completed', completedAt: '2026-11-26T10:05:00Z' };
    await sync.tick();
    expect(state.followUps).toHaveLength(1);
    expect(state.followUps[0]).toContain('was not pushed');
    expect(await lane()).toMatchObject({ syncState: 'resolving', syncAttempts: 2 });

    // The same ended turn, looked at again before the follow-up's turn ends: not counted twice.
    await sync.tick();
    await sync.tick();
    expect(state.followUps).toHaveLength(1);
    expect((await lane()).syncAttempts).toBe(2);
  });

  test('after three turns without the merge, a person is asked', async () => {
    const { state, sync } = world({ merge: 'conflict', agent: true });
    await sync.tick();
    for (const minute of [5, 10, 15]) {
      state.thread = { status: 'completed', completedAt: `2026-11-26T10:${minute}:00Z` };
      await sync.tick();
    }
    const stuck = await lane();
    expect(stuck.syncState).toBe('needs_human');
    expect(stuck.syncError).toContain('3 attempts');
    expect(state.followUps).toHaveLength(2);
  });

  test('failing checks after a clean merge go to the agent, then back to the checks', async () => {
    const { state, sync } = world({ ci: failing, agent: true });
    await sync.tick();
    await sync.tick();

    expect(state.started).toHaveLength(1);
    expect(state.started[0]!.prompt).toContain('expected 3, got 2');
    expect(await lane()).toMatchObject({ syncState: 'resolving', syncPrNumber: 77 });

    // The clean merge is on the scratch branch already; the agent pushed a fix.
    state.thread = { status: 'completed', completedAt: '2026-11-26T10:05:00Z' };
    state.contains['dev-2'] = ['factory/sync/a'];
    state.ci = { kind: 'green' };
    await sync.tick();
    expect((await lane()).syncState).toBe('checking');
    await sync.tick();
    expect((await lane()).syncState).toBe('idle');
  });

  test('checks still failing after the agent fixed them use up its attempts', async () => {
    const { state, sync } = world({ ci: failing, agent: true });
    state.contains['dev-2'] = ['factory/sync/a'];
    await sync.tick();
    for (const minute of [5, 10, 15]) {
      await sync.tick(); // checking: red, asks the agent
      state.thread = { status: 'completed', completedAt: `2026-11-26T10:${minute}:00Z` };
      await sync.tick(); // resolving: pushed, back to the checks
    }
    await sync.tick();
    const stuck = await lane();
    expect(stuck.syncState).toBe('needs_human');
    expect(stuck.syncError).toContain('3 attempts');
  });

  test('an agent that cannot start, or whose thread is gone, leaves it to a person', async () => {
    const first = world({ merge: 'conflict', agent: true });
    first.deps.agent!.start = async () => ({ error: 'the runner is offline' });
    await first.sync.tick();
    expect((await lane()).syncError).toContain('the runner is offline');

    testDb.sqlite.run(
      `UPDATE factory_lanes SET sync_state = 'resolving', sync_thread_id = 't-gone', sync_base_sha = 'dev-2'`,
    );
    const second = world({ agent: true });
    await second.sync.tick();
    expect(await lane()).toMatchObject({ syncState: 'needs_human' });
  });

  test('an agent that never finishes is given up on', async () => {
    const { state, sync } = world({ merge: 'conflict', agent: true });
    await sync.tick();
    state.now = T0 + 4 * 60 * 60 * 1000;
    await sync.tick();
    const stuck = await lane();
    expect(stuck.syncState).toBe('needs_human');
    expect(stuck.syncError).toContain('in time');
  });
});
