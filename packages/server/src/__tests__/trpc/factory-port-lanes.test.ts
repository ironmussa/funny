import { beforeEach, describe, expect, test } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import { repos } from '../../db/repos.js';
import type { FactoryGithubPort } from '../../services/factory/github/factory-github.js';
import { createFactoryLanesRepository } from '../../services/factory/lanes/factory-lanes.js';
import { createFactoryRunsRepository } from '../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../services/factory/settings/factory-settings.js';
import { lanePortMethods } from '../../trpc/ports/factory-port-lanes.js';
import type { FactoryPortDeps } from '../../trpc/ports/factory-port-shared.js';
import { createTestDb, seedProject, seedProjectMember } from '../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
let ids = 0;

function makeFakeGithub(
  opts: {
    existingPr?: number;
    contains?: boolean;
    unreadable?: boolean;
    /** The lane's own commits (`ownCommits`). */
    own?: Array<{ sha: string; title: string }>;
    /** The commit whose pick conflicts. */
    conflictOn?: string;
    /** The commits a factory branch already carries (`pickedCommits`), by branch. */
    carried?: Record<string, string[]>;
  } = {},
) {
  const opened: Array<{ head: string; base: string; title: string; body: string }> = [];
  /** Descriptions written on an open pull request (`setPullRequestBody`). */
  const rewritten: Array<{ number: number; body: string }> = [];
  /** What was done to branches: `reset <branch> <sha>`, `pick <sha> onto <branch>`, `delete <branch>`. */
  const calls: string[] = [];
  /** The factory's branches that exist, and their heads; any other branch is at `sha-1`. */
  const factoryRefs = new Map<string, string>(
    Object.keys(opts.carried ?? {}).map((branch) => [branch, `${branch}-head`]),
  );
  const headOf = (branch: string) =>
    branch.startsWith('factory/') ? (factoryRefs.get(branch) ?? null) : 'sha-1';
  let nextPr = opts.existingPr ?? 50;
  let openForHead: number | null = opts.existingPr ?? null;

  const github: Pick<
    FactoryGithubPort,
    'resolveRepo' | 'defaultBranch' | 'laneBranches' | 'pullRequests' | 'laneReports'
  > = {
    resolveRepo: async () => 'acme/app',
    defaultBranch: () => okAsync('develop'),
    laneBranches: () => ({
      branchHead: (branch) =>
        opts.unreadable
          ? errAsync({ kind: 'github', message: 'rate limited' } as never)
          : okAsync(headOf(branch)),
      branchContains: () => okAsync(opts.contains ?? true),
      resetBranch: (branch, sha) => {
        calls.push(`reset ${branch} ${sha}`);
        factoryRefs.set(branch, sha);
        return okAsync(undefined);
      },
      mergeInto: () => okAsync('merged' as const),
      deleteBranch: (branch) => {
        calls.push(`delete ${branch}`);
        factoryRefs.delete(branch);
        return okAsync(undefined);
      },
      ownCommits: () => okAsync(opts.own ?? []),
      pickedCommits: (_base, branch) => okAsync(new Set<string>(opts.carried?.[branch] ?? [])),
      cherryPick: (branch, sha) => {
        calls.push(`pick ${sha} onto ${branch}`);
        if (sha === opts.conflictOn) return okAsync('conflict' as const);
        factoryRefs.set(branch, `${sha}-picked`);
        return okAsync('picked' as const);
      },
      openPullRequest: (input) => {
        opened.push(input);
        if (openForHead !== null) return okAsync(openForHead);
        const number = nextPr++;
        openForHead = number;
        return okAsync(number);
      },
    }),
    // SAFETY: finishing a lane reads only the pull request's state.
    pullRequests: { prState: () => okAsync('open') } as never,
    // Only the rewrite is read here; the description's sources are unreadable.
    laneReports: () => ({
      pullRequest: () => errAsync({ kind: 'transient' as const, message: 'not read here' }),
      setPullRequestBody: (number, body) => {
        rewritten.push({ number, body });
        return okAsync(undefined);
      },
      changedFiles: () => errAsync({ kind: 'transient' as const, message: 'not read here' }),
      pickPairs: () => errAsync({ kind: 'transient' as const, message: 'not read here' }),
      commitPatch: () => errAsync({ kind: 'transient' as const, message: 'not read here' }),
      checkRuns: () => errAsync({ kind: 'transient' as const, message: 'not read here' }),
    }),
  };

  return { github: github as FactoryGithubPort, opened, calls, rewritten };
}

function makePort(github: FactoryGithubPort, woken: string[]) {
  const settings = createFactorySettingsService({ newId: () => `f${++ids}` });
  const lanes = createFactoryLanesRepository({ newId: () => `l${++ids}` });
  const deps = { settings } as FactoryPortDeps;
  return {
    settings,
    lanes,
    runs: createFactoryRunsRepository({ newId: () => `r${++ids}` }),
    port: lanePortMethods(deps, {
      github: () => github,
      lanes,
      wake: (factoryId) => woken.push(factoryId),
    }),
  };
}

beforeEach(async () => {
  testDb = createTestDb();
  ids = 0;
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  seedProjectMember(testDb.db, { projectId: 'p1', userId: 'bob', role: 'member' });
});

describe('factory port lanes (3.3, 6.6, 8.1)', () => {
  test('lanes lists the caller lanes with label, open runs and PR links, and hides another user factory', async () => {
    const woken: string[] = [];
    const { github } = makeFakeGithub();
    const { settings, lanes, runs, port } = makePort(github, woken);

    (await settings.save('alice', 'p1', { enabled: true }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    const lane = (
      await lanes.ensure(factoryId, { name: 'auth', branch: 'feature/auth' })
    )._unsafeUnwrap();
    (
      await runs.start({
        factoryId,
        issueNumber: 12,
        state: 'working',
        baseBranch: 'feature/auth',
        lane: 'auth',
      })
    )._unsafeUnwrap();

    const aliceLanes = (await port.lanes('alice', 'p1'))._unsafeUnwrap();
    expect(aliceLanes).toHaveLength(1);
    expect(aliceLanes[0]).toMatchObject({
      id: lane.id,
      name: 'auth',
      label: 'lane:auth',
      branch: 'feature/auth',
      state: 'active',
      openRuns: ['#12'],
      syncState: 'idle',
      finishPrNumber: null,
      finishPrUrl: null,
    });

    // Bob has no factory on p1 yet, so he does not see Alice's lanes.
    expect((await port.lanes('bob', 'p1'))._unsafeUnwrap()).toEqual([]);
    // Bob cannot remove, sync or finish Alice's lane (404).
    expect((await port.removeLane('bob', 'p1', 'auth'))._unsafeUnwrapErr().status).toBe(404);
    expect((await port.syncLane('bob', 'p1', 'auth'))._unsafeUnwrapErr().status).toBe(404);
    expect((await port.finishLane('bob', 'p1', 'auth'))._unsafeUnwrapErr().status).toBe(404);
  });

  test('queueLanes lists every lane of the caller factories, with or without runs, and no one else lanes (13.1)', async () => {
    const { github } = makeFakeGithub();
    const { settings, lanes, port } = makePort(github, []);
    seedProject(testDb.db, { id: 'p2', userId: 'alice' });

    // p1 keeps the prefixes of a factory saved before D11; p2 has the defaults.
    (
      await settings.save('alice', 'p1', {
        enabled: true,
        laneLabelPrefix: 'feature:',
        laneBranchPrefix: 'feature/',
      })
    )._unsafeUnwrap();
    (await settings.save('alice', 'p2', { enabled: true }))._unsafeUnwrap();
    (await settings.save('bob', 'p1', { enabled: true }))._unsafeUnwrap();
    const p1 = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    const p2 = (await settings.factoryId('alice', 'p2'))._unsafeUnwrap()!;
    const bobs = (await settings.factoryId('bob', 'p1'))._unsafeUnwrap()!;
    // No run was ever admitted to any of these lanes.
    (await lanes.ensure(p1, { name: 'auth', branch: 'feature/auth' }))._unsafeUnwrap();
    (await lanes.ensure(p2, { name: 'auth', branch: 'lane/auth' }))._unsafeUnwrap();
    (await lanes.ensure(bobs, { name: 'billing', branch: 'feature/billing' }))._unsafeUnwrap();

    // The board shows each lane's sync: p1's waits for a person on its pull request.
    testDb.sqlite.run(
      `UPDATE factory_lanes SET sync_state = 'needs_human', sync_pr_number = 77, sync_error = 'The checks fail.' WHERE branch = 'feature/auth'`,
    );

    const inSync = {
      baseBranch: null,
      finishBranch: null,
      resolvedBaseBranch: 'develop',
      resolvedFinishBranch: 'develop',
      ciWarning: null,
      syncThreadId: null,
      syncAttempts: 0,
      conflicts: null,
      conflictsNote: null,
      openRunCount: 0,
      mergedRunCount: 0,
      syncState: 'idle' as const,
      syncPrNumber: null,
      syncPrUrl: null,
      syncError: null,
      lastSyncedAt: null,
      finishPrNumber: null,
      finishPrUrl: null,
      finishState: 'idle' as const,
      finishThreadId: null,
      finishAnalysisThreadId: null,
      finishError: null,
      readyToFinish: false,
      finishUpToDate: false,
      delivery: null,
      finishReview: null,
      finishComments: { waiting: 0, followUps: [] },
    };
    const listed = (await port.queueLanes('alice'))._unsafeUnwrap();
    expect(listed).toEqual([
      {
        projectId: 'p1',
        name: 'auth',
        label: 'feature:auth',
        branch: 'feature/auth',
        branchUrl: 'https://github.com/acme/app/tree/feature/auth',
        repoUrl: 'https://github.com/acme/app',
        state: 'active',
        syncState: 'needs_human',
        syncPrNumber: 77,
        syncPrUrl: 'https://github.com/acme/app/pull/77',
        syncError: 'The checks fail.',
        lastSyncedAt: null,
        finishPrNumber: null,
        finishPrUrl: null,
        finishState: 'idle',
        finishThreadId: null,
        finishAnalysisThreadId: null,
        finishError: null,
        readyToFinish: false,
        finishUpToDate: false,
        baseBranch: null,
        finishBranch: null,
        resolvedBaseBranch: 'develop',
        resolvedFinishBranch: 'develop',
        ciWarning: null,
        syncThreadId: null,
        syncAttempts: 0,
        conflicts: null,
        conflictsNote: null,
        openRunCount: 0,
        mergedRunCount: 0,
        delivery: null,
        finishReview: null,
        finishComments: { waiting: 0, followUps: [] },
      },
      {
        projectId: 'p2',
        name: 'auth',
        label: 'lane:auth',
        branch: 'lane/auth',
        branchUrl: 'https://github.com/acme/app/tree/lane/auth',
        repoUrl: 'https://github.com/acme/app',
        state: 'active',
        ...inSync,
      },
    ]);
    expect((await port.queueLanes('carol'))._unsafeUnwrap()).toEqual([]);
  });

  test('queueLanes resolves the branch each lane syncs with and finishes into', async () => {
    const { github } = makeFakeGithub();
    const { settings, lanes, port } = makePort(github, []);
    seedProject(testDb.db, { id: 'p2', userId: 'alice' });
    // p1: the factory's own "merge into" and "Finish into"; p2: neither set.
    (
      await settings.save('alice', 'p1', {
        enabled: true,
        baseBranch: 'staging',
        laneFinishBranch: 'release',
      })
    )._unsafeUnwrap();
    (await settings.save('alice', 'p2', { enabled: true }))._unsafeUnwrap();
    const p1 = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    const p2 = (await settings.factoryId('alice', 'p2'))._unsafeUnwrap()!;
    (await lanes.ensure(p1, { name: 'auth', branch: 'lane/auth' }))._unsafeUnwrap();
    (
      await lanes.ensure(p1, {
        name: 'pay',
        branch: 'lane/pay',
        baseBranch: 'next',
        finishBranch: 'main',
      })
    )._unsafeUnwrap();
    (await lanes.ensure(p2, { name: 'docs', branch: 'lane/docs' }))._unsafeUnwrap();

    const listed = (await port.queueLanes('alice'))._unsafeUnwrap();
    const branches = Object.fromEntries(
      listed.map((lane) => [lane.name, [lane.resolvedBaseBranch, lane.resolvedFinishBranch]]),
    );
    expect(branches).toEqual({
      // The factory's settings when the lane has no branches of its own.
      auth: ['staging', 'release'],
      // The lane's own branches win.
      pay: ['next', 'main'],
      // Nothing set anywhere: the repository's default branch, both ways.
      docs: ['develop', 'develop'],
    });
  });

  test('queueLanes says a lane is ready to finish once a run merged into it and none is open, until its final pull request opens', async () => {
    const { github } = makeFakeGithub();
    const { settings, lanes, runs, port } = makePort(github, []);
    (await settings.save('alice', 'p1', { enabled: true }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    const lane = (
      await lanes.ensure(factoryId, { name: 'auth', branch: 'lane/auth' })
    )._unsafeUnwrap();
    const ready = async () => (await port.queueLanes('alice'))._unsafeUnwrap()[0]?.readyToFinish;
    const run = (state: 'merged' | 'working', issueNumber: number) =>
      runs.start({ factoryId, issueNumber, state, baseBranch: 'lane/auth', lane: 'auth' });

    // Nothing merged into the lane yet: there is nothing to finish.
    expect(await ready()).toBe(false);

    (await run('merged', 7))._unsafeUnwrap();
    const open = (await run('working', 8))._unsafeUnwrap();
    expect(await ready()).toBe(false);

    testDb.sqlite.query("UPDATE factory_runs SET state = 'merged' WHERE id = ?").run(open.id);
    expect(await ready()).toBe(true);
    // openspec factory-delivery, D2: merged runs and no finish pull request yet.
    expect((await port.queueLanes('alice'))._unsafeUnwrap()[0]?.delivery).toBe('collecting');

    // A sync under way: the lane is not at rest.
    testDb.sqlite
      .query("UPDATE factory_lanes SET sync_state = 'checking' WHERE id = ?")
      .run(lane.id);
    expect(await ready()).toBe(false);
    testDb.sqlite.query("UPDATE factory_lanes SET sync_state = 'idle' WHERE id = ?").run(lane.id);

    // Its final pull request is open: the board links to it instead.
    testDb.sqlite.query('UPDATE factory_lanes SET finish_pr_number = 90 WHERE id = ?').run(lane.id);
    const listed = (await port.queueLanes('alice'))._unsafeUnwrap()[0];
    expect(listed).toMatchObject({
      readyToFinish: false,
      finishUpToDate: false,
      openRunCount: 0,
      mergedRunCount: 2,
      finishPrNumber: 90,
      finishPrUrl: 'https://github.com/acme/app/pull/90',
      delivery: 'open',
    });
  });

  test('syncLane finds an idle lane up to date at once, retries needs_human, wakes the watcher, and records factory.lane_sync activity', async () => {
    const woken: string[] = [];
    const { github } = makeFakeGithub();
    const { settings, lanes, port } = makePort(github, woken);

    (await settings.save('alice', 'p1', { enabled: true }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    const lane = (
      await lanes.ensure(factoryId, { name: 'auth', branch: 'feature/auth' })
    )._unsafeUnwrap();

    const first = (await port.syncLane('alice', 'p1', 'auth'))._unsafeUnwrap();
    // The lane contains its base's head: it says so, and its last sync is now.
    expect(first).toEqual({ outcome: 'up-to-date', base: 'develop' });
    expect(woken).toEqual([]);
    const synced = (await lanes.find(factoryId, 'auth'))._unsafeUnwrap();
    expect(synced?.syncState).toBe('idle');
    expect(synced?.lastSyncedBaseSha).toBe('sha-1');
    expect(synced?.lastSyncedAt).not.toBeNull();

    // A second click, with the base unchanged, looks again (the watcher would not).
    testDb.sqlite.query('UPDATE factory_lanes SET last_synced_at = NULL WHERE id = ?').run(lane.id);
    expect((await port.syncLane('alice', 'p1', 'auth'))._unsafeUnwrap().outcome).toBe('up-to-date');
    expect((await lanes.find(factoryId, 'auth'))._unsafeUnwrap()?.lastSyncedAt).not.toBeNull();

    // Put the lane in needs_human and retry via syncLane.
    testDb.sqlite
      .query(
        "UPDATE factory_lanes SET sync_state = 'needs_human', sync_error = 'conflicts', sync_started_at = '2026-11-01T00:00:00.000Z' WHERE id = ?",
      )
      .run(lane.id);

    const before = Date.now();
    const retried = (await port.syncLane('alice', 'p1', 'auth'))._unsafeUnwrap();
    expect(retried).toEqual({ outcome: 'retried' });
    // The retried sync's waits count from the retry, not from the sync that failed hours ago.
    const row = (await lanes.find(factoryId, 'auth'))._unsafeUnwrap();
    expect(Date.parse(row?.syncStartedAt ?? '')).toBeGreaterThanOrEqual(before);
    expect(woken).toEqual([factoryId]);

    const activities = await repos.activities().listByUser('alice');
    expect(activities.some((a) => a.kind === 'factory.lane_sync')).toBe(true);
  });

  test('syncLane starts the sync at once when the base has commits the lane lacks', async () => {
    const woken: string[] = [];
    const { github } = makeFakeGithub({ contains: false });
    const { settings, lanes, port } = makePort(github, woken);
    (await settings.save('alice', 'p1', { enabled: true }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'auth', branch: 'feature/auth' }))._unsafeUnwrap();

    const result = (await port.syncLane('alice', 'p1', 'auth'))._unsafeUnwrap();
    expect(result).toEqual({ outcome: 'started', base: 'develop' });
    const row = (await lanes.find(factoryId, 'auth'))._unsafeUnwrap();
    expect(row?.syncState).toBe('merging');
    expect(row?.syncBaseSha).toBe('sha-1');
    expect(woken).toEqual([factoryId]);

    // A click while it syncs starts nothing more.
    expect((await port.syncLane('alice', 'p1', 'auth'))._unsafeUnwrap()).toEqual({
      outcome: 'in-flight',
    });
    expect(woken).toEqual([factoryId]);
  });

  test('syncLane on a paused factory reports a behind lane without starting a sync', async () => {
    const woken: string[] = [];
    const { github } = makeFakeGithub({ contains: false });
    const { settings, lanes, port } = makePort(github, woken);
    (await settings.save('alice', 'p1', { enabled: false }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'auth', branch: 'feature/auth' }))._unsafeUnwrap();

    const result = (await port.syncLane('alice', 'p1', 'auth'))._unsafeUnwrap();
    expect(result).toEqual({ outcome: 'behind', base: 'develop' });
    expect((await lanes.find(factoryId, 'auth'))._unsafeUnwrap()?.syncState).toBe('idle');
    expect(woken).toEqual([]);
  });

  test('syncLane leaves the lane to the watcher when GitHub cannot be read now', async () => {
    const woken: string[] = [];
    const { github } = makeFakeGithub({ unreadable: true });
    const { settings, lanes, port } = makePort(github, woken);
    (await settings.save('alice', 'p1', { enabled: true }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'auth', branch: 'feature/auth' }))._unsafeUnwrap();

    expect((await port.syncLane('alice', 'p1', 'auth'))._unsafeUnwrap()).toEqual({
      outcome: 'requested',
    });
    expect(woken).toEqual([factoryId]);
  });

  test('finishLane refuses while a run is in flight, opens the finish PR listing merged issues, records activity, and returns the same PR on repeat', async () => {
    const woken: string[] = [];
    const { github, opened } = makeFakeGithub();
    const { settings, lanes, runs, port } = makePort(github, woken);

    (await settings.save('alice', 'p1', { enabled: true }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'auth', branch: 'feature/auth' }))._unsafeUnwrap();

    // Seed a merged issue and an in-flight issue on the lane.
    (
      await runs.start({
        factoryId,
        issueNumber: 7,
        issueTitle: 'Add login',
        state: 'merged',
        baseBranch: 'feature/auth',
        lane: 'auth',
      })
    )._unsafeUnwrap();
    const inFlight = (
      await runs.start({
        factoryId,
        issueNumber: 8,
        issueTitle: 'Add logout',
        state: 'working',
        baseBranch: 'feature/auth',
        lane: 'auth',
      })
    )._unsafeUnwrap();

    // Refused while #8 is in flight.
    const refused = await port.finishLane('alice', 'p1', 'auth');
    expect(refused.isErr()).toBe(true);
    expect(refused._unsafeUnwrapErr().status).toBe(400);
    expect(opened).toHaveLength(0);

    // Finish #8, then finish the lane.
    (await runs.updateInFlight(inFlight.id, { state: 'merged' }))._unsafeUnwrap();

    const first = (await port.finishLane('alice', 'p1', 'auth'))._unsafeUnwrap();
    expect(first).toEqual({
      lane: 'auth',
      branch: 'feature/auth',
      base: 'develop',
      prNumber: 50,
      prUrl: 'https://github.com/acme/app/pull/50',
      resolving: false,
    });
    expect(opened).toHaveLength(1);
    expect(opened[0]!.head).toBe('feature/auth');
    expect(opened[0]!.base).toBe('develop');
    expect(opened[0]!.body).toContain('#7 Add login');
    expect(opened[0]!.body).toContain('A person must review and merge it');
    expect(woken).toContain(factoryId);

    const listed = (await port.lanes('alice', 'p1'))._unsafeUnwrap();
    expect(listed[0]!.finishPrNumber).toBe(50);
    expect(listed[0]!.finishPrUrl).toBe('https://github.com/acme/app/pull/50');

    const activities = await repos.activities().listByUser('alice');
    expect(activities.some((a) => a.kind === 'factory.finish_lane')).toBe(true);

    // Asking again returns the same open pull request.
    const second = (await port.finishLane('alice', 'p1', 'auth'))._unsafeUnwrap();
    expect(second.prNumber).toBe(50);
  });

  test('finishLane opens the finish PR into "Finish into" when it is set, not into "merge into"', async () => {
    const woken: string[] = [];
    const { github, opened } = makeFakeGithub();
    const { settings, lanes, port } = makePort(github, woken);

    (await settings.save('alice', 'p1', { enabled: true }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'hotfix', branch: 'lane/hotfix' }))._unsafeUnwrap();
    // "Finish into" is not fixed by the lanes: it only matters when one finishes.
    (
      await settings.save('alice', 'p1', { enabled: true, laneFinishBranch: ' qa ' })
    )._unsafeUnwrap();
    expect((await settings.get('alice', 'p1'))._unsafeUnwrap()!.laneFinishBranch).toBe('qa');

    const finished = (await port.finishLane('alice', 'p1', 'hotfix'))._unsafeUnwrap();
    expect(finished.base).toBe('qa');
    expect(opened[0]!.base).toBe('qa');
    expect(opened[0]!.title).toBe('Finish hotfix: merge lane/hotfix into qa');
  });

  test("finishLane uses the lane's own branches before the factory's settings (D13)", async () => {
    const { github, opened } = makeFakeGithub();
    const { settings, lanes, port } = makePort(github, []);

    (await settings.save('alice', 'p1', { enabled: true, laneFinishBranch: 'qa' }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    // Its send chose both branches: it lands on its own "Finish into".
    (
      await lanes.ensure(factoryId, {
        name: 'pay',
        branch: 'lane/pay',
        baseBranch: 'release',
        finishBranch: 'staging',
      })
    )._unsafeUnwrap();
    // Its send chose where it starts only: the factory's "Finish into" still applies.
    (
      await lanes.ensure(factoryId, { name: 'docs', branch: 'lane/docs', baseBranch: 'release' })
    )._unsafeUnwrap();

    expect((await port.finishLane('alice', 'p1', 'pay'))._unsafeUnwrap().base).toBe('staging');
    expect((await port.finishLane('alice', 'p1', 'docs'))._unsafeUnwrap().base).toBe('qa');
    expect(opened.map((pr) => pr.base)).toEqual(['staging', 'qa']);

    const listed = (await port.lanes('alice', 'p1'))._unsafeUnwrap();
    expect(listed.find((lane) => lane.name === 'pay')).toMatchObject({
      baseBranch: 'release',
      finishBranch: 'staging',
    });
  });

  test('a lane that started from its own branch and has no "Finish into" lands on that branch (D13)', async () => {
    const { github, opened } = makeFakeGithub();
    const { settings, lanes, port } = makePort(github, []);
    (await settings.save('alice', 'p1', { enabled: true }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (
      await lanes.ensure(factoryId, { name: 'docs', branch: 'lane/docs', baseBranch: 'release' })
    )._unsafeUnwrap();

    expect((await port.finishLane('alice', 'p1', 'docs'))._unsafeUnwrap().base).toBe('release');
    expect(opened[0]!.base).toBe('release');
  });

  test("finishLane picks only the lane's own commits onto a finish branch that lacks the lane's base", async () => {
    const own = [
      { sha: 'aaa111', title: 'fix: one' },
      { sha: 'bbb222', title: 'fix: two' },
    ];
    // "qa" does not contain "develop", the branch the lane started from.
    const { github, opened, calls } = makeFakeGithub({ contains: false, own });
    const { settings, lanes, port } = makePort(github, []);
    (await settings.save('alice', 'p1', { enabled: true, laneFinishBranch: 'qa' }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'posthog', branch: 'lane/posthog' }))._unsafeUnwrap();

    const finished = (await port.finishLane('alice', 'p1', 'posthog'))._unsafeUnwrap();
    expect(finished.base).toBe('qa');
    // Picked on the build branch, then published in one move.
    expect(calls).toEqual([
      'reset factory/finish-build/posthog sha-1',
      'pick aaa111 onto factory/finish-build/posthog',
      'pick bbb222 onto factory/finish-build/posthog',
      'reset factory/finish/posthog bbb222-picked',
      'delete factory/finish-build/posthog',
    ]);
    // The pull request comes from the picked branch, and says why.
    expect(opened[0]).toMatchObject({ head: 'factory/finish/posthog', base: 'qa' });
    expect(opened[0]!.body).toContain("only the lane's own 2 commit(s)");
  });

  test('finishLane hands a pick that conflicts to the agent, and refuses another finish meanwhile', async () => {
    const own = [
      { sha: 'aaa111', title: 'fix: one' },
      { sha: 'bbb222', title: 'fix: two' },
    ];
    const woken: string[] = [];
    const { github, opened } = makeFakeGithub({ contains: false, own, conflictOn: 'bbb222' });
    const { settings, lanes, port } = makePort(github, woken);
    (await settings.save('alice', 'p1', { enabled: true, laneFinishBranch: 'qa' }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'posthog', branch: 'lane/posthog' }))._unsafeUnwrap();

    const result = (await port.finishLane('alice', 'p1', 'posthog'))._unsafeUnwrap();
    expect(result).toEqual({
      lane: 'posthog',
      branch: 'factory/finish-build/posthog',
      base: 'qa',
      prNumber: null,
      prUrl: null,
      resolving: true,
      conflict: 'bbb222 fix: two',
    });
    expect(opened).toEqual([]);
    const lane = (await lanes.find(factoryId, 'posthog'))._unsafeUnwrap()!;
    expect(lane).toMatchObject({
      finishState: 'resolving',
      finishInto: 'qa',
      finishFrom: 'develop',
      finishPrNumber: null,
    });
    // The watcher starts the agent on its next tick.
    expect(woken).toEqual([factoryId]);

    const listed = (await port.queueLanes('alice'))._unsafeUnwrap();
    expect(listed[0]).toMatchObject({ finishState: 'resolving', readyToFinish: false });

    const again = (await port.finishLane('alice', 'p1', 'posthog'))._unsafeUnwrapErr();
    expect(again.message).toContain("The factory's agent is building");
  });

  test('finishLane uses a finish branch that already carries every commit of the lane', async () => {
    const own = [
      { sha: 'aaa111', title: 'fix: one' },
      { sha: 'bbb222', title: 'fix: two' },
    ];
    // A person settled the picks on factory/finish/posthog (with -x).
    const { github, opened, calls } = makeFakeGithub({
      contains: false,
      own,
      carried: { 'factory/finish/posthog': ['aaa111', 'bbb222'] },
    });
    const { settings, lanes, port } = makePort(github, []);
    (await settings.save('alice', 'p1', { enabled: true, laneFinishBranch: 'qa' }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'posthog', branch: 'lane/posthog' }))._unsafeUnwrap();

    const result = (await port.finishLane('alice', 'p1', 'posthog'))._unsafeUnwrap();
    expect(result.resolving).toBe(false);
    expect(calls).toEqual([]);
    expect(opened[0]).toMatchObject({ head: 'factory/finish/posthog', base: 'qa' });
  });

  test("a person's picks on the build branch are published, then the pull request opens", async () => {
    const own = [
      { sha: 'aaa111', title: 'fix: one' },
      { sha: 'bbb222', title: 'fix: two' },
    ];
    const { github, opened, calls } = makeFakeGithub({
      contains: false,
      own,
      carried: { 'factory/finish-build/posthog': ['aaa111', 'bbb222'] },
    });
    const { settings, lanes, port } = makePort(github, []);
    (await settings.save('alice', 'p1', { enabled: true, laneFinishBranch: 'qa' }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'posthog', branch: 'lane/posthog' }))._unsafeUnwrap();

    (await port.finishLane('alice', 'p1', 'posthog'))._unsafeUnwrap();
    expect(calls).toEqual([
      'reset factory/finish/posthog factory/finish-build/posthog-head',
      'delete factory/finish-build/posthog',
    ]);
    expect(opened[0]).toMatchObject({ head: 'factory/finish/posthog', base: 'qa' });
  });

  // goliiive #2183: rebuilding after review fixes cut factory/finish/posthog
  // again at qa's head; the pull request was left without commits, GitHub
  // closed it, and the factory opened #2410 in its place.
  test('a rebuild never cuts the published branch, and keeps its open pull request', async () => {
    const own = [
      { sha: 'aaa111', title: 'fix: one' },
      { sha: 'ccc333', title: 'fix: asked in review' },
    ];
    const { github, opened, calls, rewritten } = makeFakeGithub({
      contains: false,
      own,
      existingPr: 2183,
      // The open pull request carries the lane's first fix, not the review fix.
      carried: { 'factory/finish/posthog': ['aaa111'] },
    });
    const { settings, lanes, port } = makePort(github, []);
    (await settings.save('alice', 'p1', { enabled: true, laneFinishBranch: 'qa' }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    const lane = (
      await lanes.ensure(factoryId, { name: 'posthog', branch: 'lane/posthog' })
    )._unsafeUnwrap();
    (await lanes.setFinishPullRequest(lane.id, 2183))._unsafeUnwrap();

    const result = (await port.finishLane('alice', 'p1', 'posthog'))._unsafeUnwrap();

    expect(calls.filter((call) => call.startsWith('reset factory/finish/'))).toEqual([
      'reset factory/finish/posthog ccc333-picked',
    ]);
    expect(calls[0]).toBe('reset factory/finish-build/posthog sha-1');
    expect(result.prNumber).toBe(2183);
    expect((await lanes.find(factoryId, 'posthog'))._unsafeUnwrap()?.finishPrNumber).toBe(2183);
    // Its description is written again for the new commits.
    expect(rewritten).toEqual([{ number: 2183, body: opened[0]!.body }]);
  });

  // The posthog lane in Delivery kept "Update pull request" after it was pressed.
  test('queueLanes says the finish pull request is up to date until a run merges into the lane after it was built', async () => {
    const { github } = makeFakeGithub();
    const { settings, lanes, runs, port } = makePort(github, []);
    (await settings.save('alice', 'p1', { enabled: true }))._unsafeUnwrap();
    const factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    (await lanes.ensure(factoryId, { name: 'auth', branch: 'lane/auth' }))._unsafeUnwrap();
    const merge = async (issueNumber: number, at: string) => {
      const run = (
        await runs.start({
          factoryId,
          issueNumber,
          state: 'merged',
          baseBranch: 'lane/auth',
          lane: 'auth',
        })
      )._unsafeUnwrap();
      testDb.sqlite.query('UPDATE factory_runs SET completed_at = ? WHERE id = ?').run(at, run.id);
    };
    const upToDate = async () =>
      (await port.queueLanes('alice'))._unsafeUnwrap()[0]?.finishUpToDate;

    await merge(7, '2000-01-01T00:00:00.000Z');
    expect(await upToDate()).toBe(false); // no finish pull request yet

    (await port.finishLane('alice', 'p1', 'auth'))._unsafeUnwrap();
    expect(await upToDate()).toBe(true);

    await merge(8, '2999-01-01T00:00:00.000Z');
    expect(await upToDate()).toBe(false);
  });
});
