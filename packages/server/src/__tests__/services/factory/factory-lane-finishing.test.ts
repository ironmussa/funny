/**
 * The agent half of "Finish lane" (openspec factory-lanes, D8): a lane whose
 * picks onto a "Finish into" that lacks its base conflicted is `resolving`;
 * the watcher starts the agent on `factory/finish-build/<lane>`, waits for its
 * turn, asks again while commits are missing, publishes the branch and opens
 * the pull request once it carries every commit, and hands it to a person after three turns.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import type { FactoryLaneBranches } from '../../../services/factory/host/index.js';
import {
  createLaneFinishing,
  handFinishToAgent,
} from '../../../services/factory/lanes/factory-lane-finishing.js';
import { createFactoryLanesRepository } from '../../../services/factory/lanes/factory-lanes.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const OWN = [
  { sha: 'a'.repeat(40), title: 'fix: one' },
  { sha: 'b'.repeat(40), title: 'fix: two' },
];

let ids = 0;
let lanes: ReturnType<typeof createFactoryLanesRepository>;
let factoryId: string;

beforeEach(async () => {
  const testDb = createTestDb();
  ids = 0;
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  const settings = createFactorySettingsService({ newId: () => `f${++ids}` });
  (await settings.save('alice', 'p1', { enabled: true, laneFinishBranch: 'qa' }))._unsafeUnwrap();
  factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
  lanes = createFactoryLanesRepository({ newId: () => `l${++ids}` });
});

const target = { reader: { repo: 'acme/app', ownerId: 'alice', projectId: 'p1' } };

/** Branches whose `factory/finish-build/posthog` carries `carried.value`. */
function fakeBranches(carried: { value: string[] }) {
  const opened: Array<{ head: string; base: string; body: string }> = [];
  const calls: string[] = [];
  const unused = () =>
    errAsync({ kind: 'transient' as const, message: 'not used by the finishing step' });
  const branches: FactoryLaneBranches = {
    ownCommits: () => okAsync(OWN),
    pickedCommits: (_base, branch) =>
      okAsync(new Set(branch === 'factory/finish-build/posthog' ? carried.value : [])),
    openPullRequest: (input) => {
      opened.push(input);
      return okAsync(91);
    },
    branchHead: (branch) => okAsync(`${branch}-head`),
    resetBranch: (branch, sha) => {
      calls.push(`reset ${branch} ${sha}`);
      return okAsync(undefined);
    },
    deleteBranch: (branch) => {
      calls.push(`delete ${branch}`);
      return okAsync(undefined);
    },
    branchContains: unused,
    mergeInto: unused,
    cherryPick: unused,
  };
  return { branches, opened, calls };
}

/** An agent whose thread's turn is `turn.value` (null: the thread is gone). */
function fakeAgent(turn: { value: { status: string; completedAt: string | null } | null }) {
  const started: Array<{ branch: string; baseBranch: string; prompt: string }> = [];
  const followUps: string[] = [];
  return {
    started,
    followUps,
    agent: {
      start: async (input: { branch: string; baseBranch: string; prompt: string }) => {
        started.push(input);
        return { threadId: 'th-1' };
      },
      followUp: async (_threadId: string, content: string) => {
        followUps.push(content);
        return true;
      },
      turn: async () => turn.value,
    },
  };
}

async function resolvingLane() {
  const lane = (
    await lanes.ensure(factoryId, { name: 'posthog', branch: 'lane/posthog' })
  )._unsafeUnwrap();
  expect(await handFinishToAgent({ lanes }, target, lane, 'main', 'qa', Date.now())).toBe(true);
  return (await lanes.find(factoryId, 'posthog'))._unsafeUnwrap()!;
}

describe('lane finishing (D8)', () => {
  test('starts the agent on the build branch with the commits it does not carry yet', async () => {
    await resolvingLane();
    const { branches } = fakeBranches({ value: [OWN[0]!.sha] });
    const { agent, started } = fakeAgent({ value: { status: 'running', completedAt: null } });

    await createLaneFinishing({ lanes, branches, agent }, target).tick(factoryId);

    expect(started).toHaveLength(1);
    // From the build branch itself, not `qa`: it already holds the factory's picks.
    expect(started[0]).toMatchObject({
      branch: 'factory/finish-build/posthog',
      baseBranch: 'factory/finish-build/posthog',
    });
    expect(started[0]!.prompt).toContain('git fetch origin factory/finish-build/posthog');
    expect(started[0]!.prompt).toContain(`git cherry-pick -x`);
    expect(started[0]!.prompt).toContain(OWN[1]!.sha);
    expect(started[0]!.prompt).not.toContain(OWN[0]!.sha);
    expect((await lanes.find(factoryId, 'posthog'))._unsafeUnwrap()).toMatchObject({
      finishState: 'resolving',
      finishThreadId: 'th-1',
      finishAttempts: 1,
    });
  });

  test('waits while the turn runs, then publishes the build branch and opens the pull request', async () => {
    await resolvingLane();
    const carried = { value: [OWN[0]!.sha] };
    const turn = { value: { status: 'running', completedAt: null as string | null } };
    const { branches, opened, calls } = fakeBranches(carried);
    const { agent } = fakeAgent(turn);
    const finishing = createLaneFinishing({ lanes, branches, agent }, target);

    await finishing.tick(factoryId); // starts the agent
    await finishing.tick(factoryId); // its turn runs
    expect(opened).toEqual([]);

    carried.value = OWN.map((c) => c.sha);
    turn.value = { status: 'completed', completedAt: '2026-11-30T18:00:00.000Z' };
    await finishing.tick(factoryId);

    expect(calls).toEqual([
      'reset factory/finish/posthog factory/finish-build/posthog-head',
      'delete factory/finish-build/posthog',
    ]);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ head: 'factory/finish/posthog', base: 'qa' });
    expect(opened[0]!.body).toContain("the factory's agent settled them");
    expect((await lanes.find(factoryId, 'posthog'))._unsafeUnwrap()).toMatchObject({
      finishState: 'idle',
      finishPrNumber: 91,
      finishThreadId: null,
    });
  });

  test('asks again while commits are missing, and hands it to a person after three turns', async () => {
    await resolvingLane();
    const turn = { value: { status: 'running', completedAt: null as string | null } };
    const { branches, opened } = fakeBranches({ value: [] });
    const { agent, followUps } = fakeAgent(turn);
    const finishing = createLaneFinishing({ lanes, branches, agent }, target);

    await finishing.tick(factoryId); // attempt 1
    for (const at of ['2026-11-30T18:01:00.000Z', '2026-11-30T18:02:00.000Z']) {
      turn.value = { status: 'completed', completedAt: at };
      await finishing.tick(factoryId); // attempts 2 and 3
      // The same ended turn is judged once.
      await finishing.tick(factoryId);
    }
    expect(followUps).toHaveLength(2);

    turn.value = { status: 'completed', completedAt: '2026-11-30T18:03:00.000Z' };
    await finishing.tick(factoryId);

    expect(opened).toEqual([]);
    const lane = (await lanes.find(factoryId, 'posthog'))._unsafeUnwrap()!;
    expect(lane.finishState).toBe('needs_human');
    expect(lane.finishError).toContain('in 3 attempts');
  });

  test("hands it to a person when the agent's thread is gone", async () => {
    await resolvingLane();
    const { branches } = fakeBranches({ value: [] });
    const turn = { value: { status: 'running', completedAt: null as string | null } as never };
    const { agent } = fakeAgent(turn);
    const finishing = createLaneFinishing({ lanes, branches, agent }, target);

    await finishing.tick(factoryId); // starts the agent
    turn.value = null as never;
    await finishing.tick(factoryId);

    const lane = (await lanes.find(factoryId, 'posthog'))._unsafeUnwrap()!;
    expect(lane.finishState).toBe('needs_human');
    expect(lane.finishError).toContain('thread is gone');
  });
});
