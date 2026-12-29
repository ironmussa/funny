/**
 * The sentinel (change factory-agent-roles, D10): an incident when a base
 * branch turns red after a factory merge, its one-at-a-time rule, the revert
 * of the merge the sentinel names, and how it closes. Real test DB for the
 * incidents; GitHub, the launcher and the notifier are fakes.
 */
import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import type { CiState } from '@funny/core/github-app';
import type { FactoryIncidentCandidate } from '@funny/shared/contracts/factory';
import { err, ok } from 'neverthrow';

import * as telemetry from '../../../lib/telemetry.js';
import type { FailingCheck, HostCallErrorKind } from '../../../services/factory/host/index.js';
import { createRoleRunner } from '../../../services/factory/role-runner/index.js';
import { createFakeRoleThreads } from '../../../services/factory/role-runner/testing.js';
import {
  createFactoryIncidentsRepository,
  publicIncident,
} from '../../../services/factory/roles/factory-incidents.js';
import { RECHECK_LIMIT_MS } from '../../../services/factory/roles/factory-recheck.js';
import {
  createFactorySentinel,
  INCIDENT_WINDOW_MS,
  SENTINEL_TIMEOUT_MS,
  type SentinelDeps,
} from '../../../services/factory/roles/factory-sentinel.js';
import { createTestDb } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;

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
});

const NOW = Date.parse('2026-11-22T12:00:00.000Z');
const RED: CiState = {
  kind: 'failing',
  checks: [{ name: 'test', conclusion: 'failure', excerpt: 'expected 3, got 2' }],
};
const GREEN: CiState = { kind: 'green' };

const merge = (issueNumber: number, userId = 'alice'): FactoryIncidentCandidate => ({
  issueNumber,
  prUrl: `https://github.com/o/r/pull/${issueNumber + 100}`,
  mergedAt: '2026-11-22T11:00:00.000Z',
  userId,
});

const json = (value: unknown) => ['```json', JSON.stringify(value), '```'].join('\n');

interface World {
  ci: CiState | null;
  /** Why the branch cannot be read, when `ci` is null (default `transient`). */
  unreadable?: HostCallErrorKind;
  /** The factories whose enabler may only read the repository. */
  readers?: string[];
  /** Per-branch CI override (falls back to `ci` when absent). */
  ciByBranch?: Record<string, CiState | null>;
  merges: Array<FactoryIncidentCandidate & { baseBranch?: string | null }>;
  /** What the sentinel's thread says, and how it ended. */
  says: string | null;
  threadStatus: string | null;
  launchFails?: boolean;
  /** The sentinel's agent cannot start (openspec factory-stage-agents). */
  agentError?: string;
  revertFails?: boolean;
  /** The checks of each merged pull request's merge commit; unread (null) when absent. */
  mergeCi?: Record<number, CiState>;
  /** Shared across the world's sentinels, as the watcher shares it across ticks. */
  cleared?: Set<string>;
  /** The commit the branch is at (default the red one). */
  headSha?: string;
  /** The checks of a commit asked by its SHA, once the branch moved past it. */
  commitCi?: Record<string, CiState>;
  /** The host can run failed checks again: which had passed on the same commit, and what it refuses. */
  recheck?: { passed?: string[]; refused?: string };
  now: number;
}

const RED_SHA = 'red-sha-0123456789';

function sentinelFor(world: World, factory = { id: 'f-alice', userId: 'alice', projectId: 'p1' }) {
  const launches: Record<string, unknown>[] = [];
  const reverts: Array<{ pr: number; title: string; body: string }> = [];
  const notices: Array<{ userId: string; body: string }> = [];
  const retired: string[] = [];
  const reruns: string[][] = [];
  const recorded: Array<{ branch: string; sha: string; checks: string[] }> = [];
  let branchReads = 0;
  const mergeReads: number[] = [];
  const deps: SentinelDeps = {
    // The incidents share the test's clock, so "how long it has been open" is the test's.
    incidents: createFactoryIncidentsRepository({
      newId: () => crypto.randomUUID(),
      now: () => new Date(world.now),
    }),
    recentMerges: async (_repo, since) =>
      world.merges.filter((candidate) => candidate.mergedAt >= since),
    agent: async () =>
      world.agentError
        ? err(world.agentError)
        : ok({ provider: 'claude', model: 'sonnet', effort: null }),
    defaultBranch: async () => 'main',
    branchState: async (branch) => {
      branchReads += 1;
      const ofCommit = world.commitCi?.[branch];
      if (ofCommit) return ok({ sha: branch, ci: ofCommit });
      const ci =
        world.ciByBranch && branch in world.ciByBranch ? world.ciByBranch[branch] : world.ci;
      return ci ? ok({ sha: world.headSha ?? RED_SHA, ci }) : err(world.unreadable ?? 'transient');
    },
    mayWrite: async () => !world.readers?.includes(factory.id),
    mergeState: async (pr) => {
      mergeReads.push(pr);
      const ci = world.mergeCi?.[pr];
      return ci ? { sha: `merge-sha-${pr}`, ci } : null;
    },
    cleared: world.cleared,
    recheck: world.recheck && {
      passedElsewhere: async (_sha, checks) =>
        ok(checks.filter((check) => world.recheck?.passed?.includes(check.name))),
      rerun: async (checks) => {
        if (world.recheck?.refused) {
          return err({ kind: 'forbidden', message: world.recheck.refused });
        }
        reruns.push(checks.map((check) => check.name));
        return ok(undefined);
      },
      record: async (input) => {
        recorded.push(input);
      },
    },
    // The sentinel's threads: the role runner on the fake adapter.
    roles: createRoleRunner(
      createFakeRoleThreads({
        overrides: {
          launch: async (body) => {
            if (world.launchFails) return err({ message: 'runner offline' });
            launches.push(body);
            return ok({ threadId: 'sen-1' });
          },
          status: async () => world.threadStatus,
          finalMessage: async () => world.says,
          release: async (threadId) => {
            retired.push(threadId);
          },
        },
      }).port,
    ),
    revert: async (pr, text) => {
      reverts.push({ pr, ...text });
      return world.revertFails
        ? err({ message: 'conflicts with later commits' })
        : ok({ url: 'https://github.com/o/r/pull/900' });
    },
    notify: async (userId, notice) => {
      notices.push({ userId, body: notice.body });
    },
    mode: 'worktree',
    now: () => world.now,
  };
  const sentinel = createFactorySentinel(deps, factory, 'o/r');
  return {
    sentinel,
    launches,
    reverts,
    notices,
    mergeReads,
    retired,
    reruns,
    recorded,
    branchReads: () => branchReads,
  };
}

const world = (over: Partial<World> = {}): World => ({
  ci: RED,
  merges: [merge(12)],
  says: null,
  threadStatus: 'running',
  now: NOW,
  ...over,
});

const incidents = () =>
  testDb.sqlite.query('SELECT * FROM factory_incidents ORDER BY opened_at').all() as Array<{
    id: string;
    state: string;
    result: string | null;
    affected_factories: string | null;
    closed_by: string | null;
  }>;

describe('a base branch red after a factory merge', () => {
  test('opens one incident, starts a read-only sentinel and pauses the factory', async () => {
    const { sentinel, launches } = sentinelFor(world());
    const reason = await sentinel.superviseBase();

    expect(reason).toContain('Incident: the base branch main of o/r is red');
    expect(incidents()).toMatchObject([{ state: 'investigating' }]);
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      readOnly: true,
      permissionMode: 'plan',
      source: 'factory',
      baseBranch: 'main',
      title: '[Factory sentinel] main red-sha-',
      provider: 'claude',
      model: 'sonnet',
    });
    const prompt = String(launches[0]?.prompt);
    expect(prompt).toContain('https://github.com/o/r/pull/112');
    expect(prompt).toContain('expected 3, got 2');
  });

  test('red long after any factory merge opens nothing, and the branch is not even read', async () => {
    const old = {
      ...merge(12),
      mergedAt: new Date(NOW - INCIDENT_WINDOW_MS - 60_000).toISOString(),
    };
    const { sentinel, branchReads } = sentinelFor(world({ merges: [old] }));
    expect(await sentinel.superviseBase()).toBeNull();
    expect(incidents()).toEqual([]);
    expect(branchReads()).toBe(0);
  });

  test('green after the last factory merge opens nothing, and is not read again', async () => {
    const shared = world({ mergeCi: { 112: GREEN }, cleared: new Set() });
    const first = sentinelFor(shared);
    expect(await first.sentinel.superviseBase()).toBeNull();
    expect(incidents()).toEqual([]);
    expect(first.launches).toEqual([]);
    // The next tick, same red commit and same merges: the merge commit is not read again.
    const next = sentinelFor(shared);
    expect(await next.sentinel.superviseBase()).toBeNull();
    expect(next.mergeReads).toEqual([]);
  });

  test('only the merges after the newest green merge commit are suspects, with their merge commits', async () => {
    const newest = { ...merge(14), mergedAt: '2026-11-22T11:30:00.000Z' };
    const middle = { ...merge(13), mergedAt: '2026-11-22T11:20:00.000Z' };
    const { sentinel, launches, mergeReads } = sentinelFor(
      world({
        merges: [newest, middle, merge(12)],
        mergeCi: { 114: RED, 113: GREEN, 112: RED },
      }),
    );
    await sentinel.superviseBase();
    // Read back to the green one, and no further.
    expect(mergeReads).toEqual([114, 113]);
    const prompt = String(launches[0]?.prompt);
    expect(prompt).toContain('https://github.com/o/r/pull/114');
    expect(prompt).toContain('merge commit merge-sha-114');
    expect(prompt).not.toContain('https://github.com/o/r/pull/113');
    expect(prompt).not.toContain('https://github.com/o/r/pull/112');
  });

  test('a merge commit whose checks cannot be read stays a suspect', async () => {
    const { sentinel, launches } = sentinelFor(world());
    await sentinel.superviseBase();
    expect(String(launches[0]?.prompt)).toContain('https://github.com/o/r/pull/112 (merged');
  });

  test('a branch that is not red opens nothing', async () => {
    for (const ci of [GREEN, { kind: 'pending' } as CiState]) {
      const { sentinel } = sentinelFor(world({ ci }));
      expect(await sentinel.superviseBase()).toBeNull();
    }
    expect(incidents()).toEqual([]);
  });

  test("a second red, seen by another user's factory, opens no second incident and pauses it too", async () => {
    const shared = world();
    await sentinelFor(shared).sentinel.superviseBase();
    const bob = sentinelFor(shared, { id: 'f-bob', userId: 'bob', projectId: 'p2' });
    const reason = await bob.sentinel.superviseBase();

    expect(reason).toContain('Incident');
    expect(incidents()).toHaveLength(1);
    // Bob's factory did not start a second sentinel; it is recorded as paused by this one.
    expect(bob.launches).toEqual([]);
    expect(JSON.parse(incidents()[0]!.affected_factories!)).toEqual(['f-alice', 'f-bob']);
  });

  test('the base branch green again closes the incident and admissions resume', async () => {
    const shared = world();
    const { sentinel } = sentinelFor(shared);
    await sentinel.superviseBase();
    shared.ci = GREEN;
    expect(await sentinel.superviseBase()).toBeNull();
    expect(incidents()).toMatchObject([{ state: 'closed', closed_by: 'green' }]);
    // A new red after that is a new incident.
    shared.ci = RED;
    expect(await sentinel.superviseBase()).toContain('Incident');
    expect(incidents()).toHaveLength(2);
  });

  test('checks still running neither close the incident nor open another', async () => {
    const shared = world();
    const { sentinel } = sentinelFor(shared);
    await sentinel.superviseBase();
    shared.ci = { kind: 'pending' };
    expect(await sentinel.superviseBase()).toContain('Incident');
    expect(incidents()).toHaveLength(1);
  });

  test('a repository that cannot be read keeps a known incident pausing', async () => {
    const shared = world();
    const { sentinel } = sentinelFor(shared);
    await sentinel.superviseBase();
    shared.ci = null;
    expect(await sentinel.superviseBase()).toContain('Incident');
  });

  test('a user whose read is refused learns nothing of an incident of the repository', async () => {
    const shared = world();
    await sentinelFor(shared).sentinel.superviseBase();
    const bob = { id: 'f-bob', userId: 'bob', projectId: 'p2' };
    shared.ci = null;
    for (const why of ['no-access', 'not-found', 'forbidden', 'transient'] as const) {
      shared.unreadable = why;
      expect(await sentinelFor(shared, bob).sentinel.superviseBase()).toBeNull();
    }
    // Paused by it before, and refused now: nothing either.
    shared.unreadable = 'no-access';
    expect(await sentinelFor(shared).sentinel.superviseBase()).toBeNull();
  });

  test('a factory that may only read the repository opens no incident, and is paused by one', async () => {
    const shared = world({ readers: ['f-bob'] });
    const bob = sentinelFor(shared, { id: 'f-bob', userId: 'bob', projectId: 'p2' });
    expect(await bob.sentinel.superviseBase()).toBeNull();
    expect(incidents()).toEqual([]);
    await sentinelFor(shared).sentinel.superviseBase();
    expect(await bob.sentinel.superviseBase()).toContain('Incident');
    expect(bob.launches).toEqual([]);
  });

  test("an opener that lost its write access does not answer: another factory's sentinel does", async () => {
    const shared = world();
    const alice = sentinelFor(shared);
    const bob = sentinelFor(shared, { id: 'f-bob', userId: 'bob', projectId: 'p2' });
    await alice.sentinel.superviseBase();
    shared.readers = ['f-alice'];
    shared.threadStatus = 'completed';
    shared.says = json({ decision: 'unrelated', reason: 'Trust me.' });
    expect(await alice.sentinel.superviseBase()).toContain('Incident');
    expect(incidents()).toMatchObject([{ state: 'open', result: null, opened_by_factory: '' }]);
    // She does not take it back; Bob, who may write, does.
    await alice.sentinel.superviseBase();
    expect(alice.launches).toHaveLength(1);
    await bob.sentinel.superviseBase();
    expect(bob.launches).toHaveLength(1);
    expect(incidents()).toMatchObject([{ state: 'investigating', opened_by_factory: 'f-bob' }]);
  });

  // openspec factory-lanes, D6: each base branch with recent factory merges has its own incident.
  test('a lane branch turning red opens an incident for that lane only, not main', async () => {
    const shared = world({
      ci: GREEN,
      ciByBranch: { main: GREEN, 'feature/a': RED },
      merges: [
        { ...merge(12), baseBranch: 'main' },
        { ...merge(13), baseBranch: 'feature/a' },
      ],
    });
    const { sentinel, launches } = sentinelFor(shared);
    const blocked = await sentinel.superviseBases();

    expect([...blocked.keys()]).toEqual(['feature/a']);
    expect(blocked.get('feature/a')).toContain('Incident: the base branch feature/a of o/r is red');
    expect(incidents()).toMatchObject([
      { repo: 'o/r', base_branch: 'feature/a', state: 'investigating' },
    ]);
    expect(launches).toHaveLength(1);
    expect(launches[0]?.baseBranch).toBe('feature/a');
  });
});

// openspec factory-flaky-base-recheck, D7.
describe("a member's close", () => {
  /** An incident a member closed after the branch was last seen at `seen`. */
  async function closedAt(seen?: string) {
    const shared = world();
    const run = sentinelFor(shared);
    await run.sentinel.superviseBase();
    if (seen) {
      shared.headSha = seen;
      await run.sentinel.superviseBase();
    }
    await createFactoryIncidentsRepository().close(incidents()[0]!.id, 'user-carol');
    return { shared, ...run };
  }

  test('holds while the branch is red at the same commit', async () => {
    const { sentinel, launches } = await closedAt();
    expect(await sentinel.superviseBase()).toBeNull();
    expect(incidents()).toHaveLength(1);
    expect(launches).toHaveLength(1);
  });

  test('holds for the commit the branch had moved to while the incident was open', async () => {
    const { sentinel } = await closedAt('later-red-sha');
    expect(await sentinel.superviseBase()).toBeNull();
    expect(incidents()).toHaveLength(1);
  });

  test('does not hold for another red commit', async () => {
    const { shared, sentinel } = await closedAt();
    shared.headSha = 'another-red-sha';
    expect(await sentinel.superviseBase()).toContain('commit another-red-');
    expect(incidents()).toHaveLength(2);
  });
});

// openspec factory-flaky-base-recheck.
describe('a red base branch is checked again first', () => {
  const job = (id: number, over: Partial<FailingCheck> = {}): FailingCheck => ({
    name: 'test (client)',
    conclusion: 'failure',
    excerpt: `job ${id}`,
    url: `https://github.com/o/r/actions/runs/7/job/${id}`,
    ...over,
  });
  const red = (...checks: FailingCheck[]): CiState => ({ kind: 'failing', checks });
  const flakyRows = () =>
    testDb.sqlite
      .query('SELECT title, factory_id, times_seen, pending FROM factory_flaky_tests')
      .all() as Array<{ title: string; factory_id: string; times_seen: number; pending: string }>;

  async function rechecking(over: Partial<World> = {}) {
    const shared = world({
      ci: red(job(1, { failedTests: ['suite > flaky'] })),
      recheck: {},
      ...over,
    });
    const run = sentinelFor(shared);
    const reason = await run.sentinel.superviseBase();
    return { shared, reason, ...run };
  }

  test('its failed jobs run again once: no sentinel, nobody told, admissions wait', async () => {
    const { reason, sentinel, reruns, recorded, launches, notices } = await rechecking();
    expect(reason).toContain('is being checked again (test (client))');
    expect(incidents()).toMatchObject([{ state: 'confirming' }]);
    // The old failure is still what GitHub answers: it keeps waiting.
    expect(await sentinel.superviseBase()).toContain('is being checked again');
    expect(reruns).toEqual([['test (client)']]);
    expect(recorded).toEqual([{ branch: 'main', sha: RED_SHA, checks: ['test (client)'] }]);
    expect(launches).toEqual([]);
    expect(notices).toEqual([]);
  });

  test('two servers in the same tick run them again once', async () => {
    const shared = world({ ci: red(job(1)), recheck: {} });
    const one = sentinelFor(shared);
    const two = sentinelFor(shared, { id: 'f-bob', userId: 'bob', projectId: 'p2' });
    await Promise.all([one.sentinel.superviseBase(), two.sentinel.superviseBase()]);
    expect([...one.reruns, ...two.reruns]).toHaveLength(1);
    expect(incidents()).toHaveLength(1);
  });

  test('they pass: the incident closes as flaky, quietly, and the test is noted', async () => {
    const { shared, sentinel, launches, notices } = await rechecking();
    shared.ci = GREEN;
    expect(await sentinel.superviseBase()).toBeNull();
    expect(incidents()).toMatchObject([{ state: 'closed', closed_by: 'flaky' }]);
    expect(launches).toEqual([]);
    expect(notices).toEqual([]);
    expect(flakyRows()).toMatchObject([
      { title: 'suite > flaky', factory_id: 'f-alice', times_seen: 1 },
    ]);
  });

  test('they fail again: admissions pause and the sentinel gets the new failure', async () => {
    const { shared, sentinel, launches } = await rechecking({
      recheck: { passed: ['test (client)'] },
    });
    shared.ci = red(job(2));
    expect(await sentinel.superviseBase()).toContain(
      'Incident: the base branch main of o/r is red',
    );
    expect(incidents()).toMatchObject([{ state: 'investigating' }]);
    expect(launches).toHaveLength(1);
    expect(String(launches[0]!.prompt)).toContain('job 2');
  });

  test('a refused re-run opens the incident at once', async () => {
    const { reason, launches } = await rechecking({ recheck: { refused: 'needs actions: write' } });
    expect(reason).toContain('looking for the merge');
    expect(incidents()).toMatchObject([{ state: 'investigating' }]);
    expect(launches).toHaveLength(1);
  });

  test('cancelled by a newer push that is red too: confirmed there, with its merges, no second re-run', async () => {
    const { shared, sentinel, reruns, launches } = await rechecking();
    shared.headSha = 'newer-red-sha';
    shared.commitCi = { [RED_SHA]: red(job(2, { conclusion: 'cancelled' })) };
    shared.ci = red(job(3));
    shared.merges = [{ ...merge(13), mergedAt: '2026-11-22T11:50:00.000Z' }, merge(12)];
    expect(await sentinel.superviseBase()).toContain('commit newer-red-sh');
    expect(reruns).toHaveLength(1);
    expect(launches[0]).toMatchObject({ title: '[Factory sentinel] main newer-re' });
    const prompt = String(launches[0]!.prompt);
    expect(prompt).toContain('pull/113');
    expect(prompt).toContain('job 3');
  });

  test('cancelled, and the newer commit still runs its checks: it waits, then closes on green', async () => {
    const { shared, sentinel } = await rechecking();
    shared.headSha = 'newer-sha';
    shared.commitCi = { [RED_SHA]: red(job(2, { conclusion: 'cancelled' })) };
    shared.ci = { kind: 'pending' };
    await sentinel.superviseBase();
    expect(incidents()).toMatchObject([{ state: 'confirming' }]);
    shared.ci = GREEN;
    expect(await sentinel.superviseBase()).toBeNull();
    expect(incidents()).toMatchObject([{ state: 'closed', closed_by: 'green' }]);
    expect(flakyRows()).toEqual([]);
  });

  test('no answer within the limit confirms the failure, and the sentinel has its own time', async () => {
    const { shared, sentinel, launches } = await rechecking();
    shared.now = NOW + RECHECK_LIMIT_MS + 1;
    expect(await sentinel.superviseBase()).toContain('looking for the merge');
    expect(launches).toHaveLength(1);
    shared.now = NOW + SENTINEL_TIMEOUT_MS + 60_000;
    await sentinel.superviseBase();
    expect(incidents()).toMatchObject([{ state: 'investigating' }]);
  });

  test('each outcome is counted once', async () => {
    const spy = spyOn(telemetry, 'metric');
    spy.mockClear();
    const counted = () => {
      const events = spy.mock.calls.map(([, , options]) => options?.attributes?.event);
      spy.mockClear();
      return events;
    };
    const flaky = await rechecking();
    expect(counted()).toEqual(['incident_recheck_started']);
    flaky.shared.ci = GREEN;
    await flaky.sentinel.superviseBase();
    expect(counted()).toEqual(['incident_recheck_flaky']);

    testDb.sqlite.run('DELETE FROM factory_incidents');
    const real = await rechecking();
    counted();
    real.shared.ci = red(job(2));
    await real.sentinel.superviseBase();
    expect(counted()).toEqual(['incident_recheck_confirmed', 'incident_opened']);

    testDb.sqlite.run('DELETE FROM factory_incidents');
    const silent = await rechecking();
    counted();
    silent.shared.now = NOW + RECHECK_LIMIT_MS + 1;
    await silent.sentinel.superviseBase();
    expect(counted()).toEqual(['incident_recheck_unanswered', 'incident_opened']);
    spy.mockRestore();
  });

  test('a commit already checked again is not a second time', async () => {
    const { shared, sentinel, reruns, launches } = await rechecking();
    shared.ci = GREEN;
    await sentinel.superviseBase();
    shared.ci = red(job(9, { name: 'deploy' }));
    expect(await sentinel.superviseBase()).toContain('looking for the merge');
    expect(reruns).toHaveLength(1);
    expect(launches).toHaveLength(1);
  });

  test('each check had passed on the same commit: the factory goes on', async () => {
    const { reason, sentinel, reruns } = await rechecking({
      recheck: { passed: ['test (client)'] },
    });
    expect(reason).toBeNull();
    expect(reruns).toHaveLength(1);
    expect(await sentinel.superviseBase()).toBeNull();
    const shown = await createFactoryIncidentsRepository().activeForFactory('f-alice');
    expect(publicIncident(shown._unsafeUnwrap()!).recheck).toEqual({
      checks: ['test (client)'],
      holds: false,
    });
  });

  test('one check without an earlier pass, or as many as can be named, waits', async () => {
    const two = red(job(1), job(2, { name: 'build' }));
    const { reason } = await rechecking({ ci: two, recheck: { passed: ['build'] } });
    expect(reason).toContain('test (client), build');
    testDb.sqlite.run('DELETE FROM factory_incidents');
    const five = ['a', 'b', 'c', 'd', 'e'];
    const many = await rechecking({
      ci: red(...five.map((name, i) => job(i, { name }))),
      recheck: { passed: five },
    });
    expect(many.reason).toContain('is being checked again');
  });

  test('a member closes it while it holds: nothing opens again for the commit', async () => {
    const { sentinel, reruns } = await rechecking();
    await createFactoryIncidentsRepository().close(incidents()[0]!.id, 'user-carol');
    expect(await sentinel.superviseBase()).toBeNull();
    expect(reruns).toHaveLength(1);
  });

  test('a factory that may only read does not act on the answer', async () => {
    const { shared } = await rechecking();
    shared.readers = ['f-bob'];
    shared.ci = red(job(2));
    const bob = sentinelFor(shared, { id: 'f-bob', userId: 'bob', projectId: 'p2' });
    await bob.sentinel.superviseBase();
    expect(bob.launches).toEqual([]);
    expect(incidents()).toMatchObject([{ state: 'confirming' }]);
  });
});

describe("the sentinel's answer", () => {
  /** An incident whose sentinel finished saying `says`. */
  async function answered(says: string | null, over: Partial<World> = {}) {
    const shared = world({ merges: [merge(12, 'alice'), merge(13, 'bob')], ...over });
    const run = sentinelFor(shared);
    await run.sentinel.superviseBase();
    shared.says = says;
    shared.threadStatus = over.threadStatus ?? 'completed';
    const reason = await run.sentinel.superviseBase();
    const [incident] = incidents();
    return { ...run, reason, incident: incident!, result: JSON.parse(incident!.result ?? 'null') };
  }

  test('it names a merge: a revert pull request is opened and that run enabler is told', async () => {
    const { reverts, notices, result, incident, reason } = await answered(
      json({ decision: 'revert', culprit: 113, reason: 'It removed the rounding helper.' }),
    );
    expect(reverts).toHaveLength(1);
    expect(reverts[0]).toMatchObject({ pr: 113, title: 'Revert #113: it broke main' });
    expect(reverts[0]?.body).toContain('It does not merge reverts');
    expect(incident.state).toBe('reported');
    expect(result).toEqual({
      decision: 'revert',
      reason: 'It removed the rounding helper.',
      culpritPrUrl: 'https://github.com/o/r/pull/113',
      revertPrUrl: 'https://github.com/o/r/pull/900',
    });
    // Bob's merge: Bob is told, not everyone.
    expect(notices.map((notice) => notice.userId)).toEqual(['bob']);
    // Still paused: the revert is not merged by the factory.
    expect(reason).toContain('A revert is open: https://github.com/o/r/pull/900');
  });

  test('it cannot name one: every affected enabler is told, and nothing is reverted', async () => {
    const { reverts, notices, result } = await answered(
      json({ decision: 'unknown', reason: 'The failing test is flaky.' }),
    );
    expect(reverts).toEqual([]);
    expect(result).toEqual({ decision: 'unknown', reason: 'The failing test is flaky.' });
    expect(notices.map((notice) => notice.userId).sort()).toEqual(['alice', 'bob']);
  });

  test('it finds no factory merge broke it: the incident closes, quietly, and admissions resume', async () => {
    const { notices, incident, result, reason } = await answered(
      json({ decision: 'unrelated', reason: 'ca4df7e19, a direct merge, broke the mock.' }),
    );
    expect(incident).toMatchObject({ state: 'closed', closed_by: 'unrelated' });
    expect(result).toEqual({
      decision: 'unrelated',
      reason: 'ca4df7e19, a direct merge, broke the mock.',
    });
    expect(reason).toBeNull();
    expect(notices).toEqual([]);
  });

  test('after an unrelated answer only a later factory merge opens a new incident', async () => {
    const shared = world({ merges: [merge(12)] });
    const run = sentinelFor(shared);
    await run.sentinel.superviseBase();
    shared.says = json({ decision: 'unrelated', reason: 'A direct push broke it.' });
    shared.threadStatus = 'completed';
    await run.sentinel.superviseBase();
    // Still red, same merges: nothing reopens.
    expect(await run.sentinel.superviseBase()).toBeNull();
    expect(incidents()).toHaveLength(1);
    // A factory merge after it: a new incident, about that merge only.
    shared.now = NOW + 60 * 60 * 1000;
    shared.merges = [
      { ...merge(20), mergedAt: new Date(NOW + 30 * 60 * 1000).toISOString() },
      merge(12),
    ];
    expect(await run.sentinel.superviseBase()).toContain('Incident');
    expect(incidents()).toHaveLength(2);
    const prompt = String(run.launches[1]?.prompt);
    expect(prompt).toContain('https://github.com/o/r/pull/120');
    expect(prompt).not.toContain('https://github.com/o/r/pull/112');
  });

  test('an invalid result escalates to a person', async () => {
    const { reverts, result, notices } = await answered('I think it is the second one.');
    expect(reverts).toEqual([]);
    expect(result.decision).toBe('escalate');
    expect(result.reason).toContain('gave no result');
    expect(notices).toHaveLength(2);
  });

  // Security audit: a candidate of another repository matched by its number alone.
  test("another repository's merge of the same number is never reverted here", async () => {
    const { reverts, result } = await answered(
      json({ decision: 'revert', culprit: 113, reason: 'It removed the helper.' }),
      { merges: [{ ...merge(13), prUrl: 'https://github.com/o/r-2/pull/113' }] },
    );
    expect(reverts).toEqual([]);
    expect(result.decision).toBe('escalate');
  });

  test('a merge that is not one of the factory candidates is never reverted', async () => {
    const { reverts, result } = await answered(
      json({ decision: 'revert', culprit: 4242, reason: 'Trust me.' }),
    );
    expect(reverts).toEqual([]);
    expect(result.decision).toBe('escalate');
    expect(result.reason).toContain('#4242');
  });

  test('a revert GitHub cannot open is reported without one, to everyone', async () => {
    const { result, notices, reason } = await answered(
      json({ decision: 'revert', culprit: 113, reason: 'It removed the helper.' }),
      { revertFails: true },
    );
    expect(result).toEqual({
      decision: 'revert',
      reason: 'It removed the helper.',
      culpritPrUrl: 'https://github.com/o/r/pull/113',
    });
    expect(notices).toHaveLength(2);
    expect(reason).toContain('A revert could not be opened');
  });

  test('a sentinel thread that failed escalates', async () => {
    const { result, retired } = await answered(null, { threadStatus: 'failed' });
    expect(result.decision).toBe('escalate');
    expect(retired).toEqual(['sen-1']);
  });

  test('its thread is retired once its answer is read, and only then', async () => {
    const { retired } = await answered(json({ decision: 'unknown', reason: 'Flaky.' }));
    expect(retired).toEqual(['sen-1']);
  });

  test('a sentinel still running is waited for, then given up on', async () => {
    const shared = world();
    const run = sentinelFor(shared);
    await run.sentinel.superviseBase();
    await run.sentinel.superviseBase();
    expect(incidents()).toMatchObject([{ state: 'investigating' }]);
    shared.now = NOW + SENTINEL_TIMEOUT_MS + 60_000;
    await run.sentinel.superviseBase();
    expect(incidents()).toMatchObject([{ state: 'reported' }]);
    expect(run.notices).toHaveLength(1);
    // Still running: its checkout stays.
    expect(run.retired).toEqual([]);
  });

  test('a sentinel that cannot start escalates at once', async () => {
    const { sentinel, notices } = sentinelFor(world({ launchFails: true }));
    expect(await sentinel.superviseBase()).toContain('could not name the merge');
    expect(incidents()).toMatchObject([{ state: 'reported' }]);
    expect(notices).toHaveLength(1);
  });

  test('a sentinel that cannot run read-only starts no thread and escalates with the reason', async () => {
    const reason = 'Sentinel runs read-only; "antigravity" cannot.';
    const { sentinel, notices, launches } = sentinelFor(world({ agentError: reason }));
    await sentinel.superviseBase();
    expect(launches).toEqual([]);
    expect(incidents()).toMatchObject([{ state: 'reported' }]);
    expect(incidents()[0]?.result).toContain('antigravity');
    expect(notices).toHaveLength(1);
  });

  test("only the factory that opened the incident reads the sentinel's answer", async () => {
    const shared = world();
    await sentinelFor(shared).sentinel.superviseBase();
    shared.says = json({ decision: 'unknown', reason: 'Flaky.' });
    shared.threadStatus = 'completed';
    const bob = sentinelFor(shared, { id: 'f-bob', userId: 'bob', projectId: 'p2' });
    await bob.sentinel.superviseBase();
    expect(incidents()).toMatchObject([{ state: 'investigating' }]);
    expect(bob.notices).toEqual([]);
  });
});

describe('the incident machine', () => {
  const repo = () => createFactoryIncidentsRepository();
  const opened = async () =>
    (
      await repo().open({
        repo: 'o/r',
        baseBranch: 'main',
        redSha: 'abc',
        candidates: [merge(12)],
        factoryId: 'f1',
      })
    )._unsafeUnwrap()!;

  test('one incident that is not closed per repository and base branch', async () => {
    const first = await opened();
    expect(first.state).toBe('open');
    const second = await repo().open({
      repo: 'o/r',
      baseBranch: 'main',
      redSha: 'def',
      candidates: [],
      factoryId: 'f2',
    });
    expect(second._unsafeUnwrap()).toBeNull();
    // Another base branch, or another repository, has its own.
    const other = await repo().open({
      repo: 'o/r',
      baseBranch: 'release',
      redSha: 'def',
      candidates: [],
      factoryId: 'f2',
    });
    expect(other._unsafeUnwrap()).not.toBeNull();
  });

  test('transitions are refused from the wrong state', async () => {
    const incident = await opened();
    expect((await repo().investigating(incident.id, 't1'))._unsafeUnwrap()).toBe(true);
    // Already investigating: not started twice.
    expect((await repo().investigating(incident.id, 't2'))._unsafeUnwrap()).toBe(false);
    expect(
      (await repo().report(incident.id, { decision: 'unknown', reason: '?' }))._unsafeUnwrap(),
    ).toBe(true);
    expect(
      (await repo().report(incident.id, { decision: 'unknown', reason: '!' }))._unsafeUnwrap(),
    ).toBe(false);
    expect((await repo().close(incident.id, 'alice'))._unsafeUnwrap()).toBe(true);
    // Closed is final: nothing moves it, and it is closed once.
    expect((await repo().close(incident.id, 'bob'))._unsafeUnwrap()).toBe(false);
    expect(
      (await repo().report(incident.id, { decision: 'unknown', reason: '!' }))._unsafeUnwrap(),
    ).toBe(false);
    const stored = (await repo().get(incident.id))._unsafeUnwrap()!;
    expect(stored).toMatchObject({ state: 'closed', sentinelThreadId: 't1' });
    expect(stored.result).toEqual({ decision: 'unknown', reason: '?' });
  });

  test('a re-check is confirmed once, and only from `confirming`', async () => {
    const input = { repo: 'o/r', baseBranch: 'main', redSha: 'abc', candidates: [] };
    const recheck = { holds: true, checks: [] };
    const first = (await repo().open({ ...input, factoryId: 'f1', recheck }))._unsafeUnwrap()!;
    expect(first.state).toBe('confirming');
    expect((await repo().investigating(first.id, 't1'))._unsafeUnwrap()).toBe(false);
    expect((await repo().confirm(first.id, 'f2'))._unsafeUnwrap()).toBe(true);
    expect((await repo().confirm(first.id, 'f1'))._unsafeUnwrap()).toBe(false);
    expect((await repo().get(first.id))._unsafeUnwrap()).toMatchObject({
      state: 'open',
      openedByFactory: 'f2',
    });
    expect((await repo().wasRechecked('o/r', 'main', 'abc'))._unsafeUnwrap()).toBe(true);
    expect((await repo().wasRechecked('o/r', 'main', 'def'))._unsafeUnwrap()).toBe(false);
  });

  test('the incident that paused a factory is found by that factory', async () => {
    const incident = await opened();
    await repo().noteAffected(incident, 'f2');
    expect((await repo().activeForFactory('f2'))._unsafeUnwrap()?.id).toBe(incident.id);
    expect((await repo().activeForFactory('f3'))._unsafeUnwrap()).toBeNull();
    await repo().close(incident.id, 'green');
    expect((await repo().activeForFactory('f2'))._unsafeUnwrap()).toBeNull();
  });
});
