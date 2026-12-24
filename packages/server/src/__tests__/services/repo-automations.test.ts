import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
/**
 * The automations a repository defines (openspec repo-automations, D8 to D13):
 * reading its default branch, turning one on, a changed check that waits for
 * approval, and saving one as a file. The repository, the runner and the
 * agent's thread are fakes; the scheduler, the database and the access rules
 * are the real ones.
 */
import { createHash } from 'node:crypto';

import { failure } from '@funny/api';
import { eq } from 'drizzle-orm';
import { errAsync, okAsync } from 'neverthrow';

import * as schema from '../../db/schema.js';
import { projectRole } from '../../lib/server-authorizer.js';
import { decideProjectAccess } from '../../middleware/project-access.js';
import type { ServerActivitySpec } from '../../services/activities/server-activities.js';
import {
  runAutomation,
  startAutomationScheduler,
  stopAutomationScheduler,
} from '../../services/automation-scheduler.js';
import type { HostCallError, ProposedFile, RepoEntry } from '../../services/factory/host/index.js';
import {
  type ActivationDeps,
  turnOff,
  turnOn,
} from '../../services/repo-automations/activation.js';
import { type SaveDeps, proposeAutomation } from '../../services/repo-automations/save.js';
import {
  type SyncDeps,
  type SyncHost,
  syncDueProjects,
  syncProject,
} from '../../services/repo-automations/sync.js';
import { viewRepoAutomations } from '../../services/repo-automations/view.js';
import type { RunnerRequest, RunnerResponse } from '../../services/runner-ports.js';
import { resetRunnerScopeCache } from '../../services/runner-scope.js';
import type { StartThreadInput } from '../../services/runner-thread-launcher.js';
import { automationsPort } from '../../trpc/ports/automations.js';
import { launchedThread } from '../helpers/builders-services.js';
import { FakeRunnerPresencePort, FakeRunnerRequestPort } from '../helpers/runner-port-fakes.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  seedAutomation,
  seedAutomationRun,
  seedProject,
  seedProjectMember,
  seedRunner,
  seedRunnerProjectAssignment,
  seedThread,
  seedUser,
} from '../helpers/test-db.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

type Files = Record<string, string>;
const DIR = '.funny/automations';
const oid = (value: unknown) =>
  createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 12);

/** A repository whose default branch moves with each `commit`. */
class FakeRepository {
  commits = new Map<string, Files>();
  head = '';
  reads: string[] = [];
  readers: string[] = [];
  /** Whose checkout says which repository it is. */
  remotes: Record<string, string> = { alice: 'o/r' };
  cannotRead = new Set<string>();
  fails: HostCallError | null = null;
  proposed: ProposedFile[] = [];

  commit(change: Record<string, string | null>) {
    const files = { ...this.commits.get(this.head) };
    for (const [path, text] of Object.entries(change)) {
      if (text === null) delete files[path];
      else files[path] = text;
    }
    this.head = `c${this.commits.size + 1}`;
    this.commits.set(this.head, files);
  }

  private entries(path: string, sha: string): RepoEntry[] | null {
    const prefix = path === '' ? '' : `${path}/`;
    const inside = Object.entries(this.commits.get(sha) ?? {}).filter(([file]) =>
      file.startsWith(prefix),
    );
    if (inside.length === 0) return null;
    const names = new Set(inside.map(([file]) => file.slice(prefix.length).split('/')[0]!));
    return [...names].map((name) => {
      const text = this.commits.get(sha)?.[`${prefix}${name}`];
      if (text !== undefined) {
        const type = text.startsWith('->') ? 'symlink' : 'file';
        return { name, type, oid: oid(text), size: text.length };
      }
      const below = inside.filter(([file]) => file.startsWith(`${prefix}${name}/`));
      return { name, type: 'dir', oid: oid(below), size: 0 };
    });
  }

  host(): SyncHost & NonNullable<ReturnType<SaveDeps['host']>> {
    return {
      resolveRepo: async (userId) => this.remotes[userId] ?? null,
      defaultBranchHead: ({ ownerId }) => {
        this.readers.push(ownerId);
        if (this.cannotRead.has(ownerId)) {
          return errAsync({ kind: 'no-access', message: 'no access' });
        }
        return this.fails ? errAsync(this.fails) : okAsync({ branch: 'main', sha: this.head });
      },
      listFolderAt: (_reader, path, sha) =>
        okAsync(undefined).andThen(() => {
          this.reads.push(path);
          return okAsync(this.entries(path, sha));
        }),
      readFileAt: (_reader, path, sha) => {
        this.reads.push(path);
        return okAsync(this.commits.get(sha)?.[path] ?? null);
      },
      mayWrite: ({ ownerId }) => okAsync(ownerId !== 'carol'),
      proposeFile: (_reader, file) => {
        this.proposed.push(file);
        return okAsync({ number: 9, url: 'https://github.com/o/r/pull/9' });
      },
    };
  }
}

/** A runner whose check finds one new thing each time. */
class CheckRunner extends FakeRunnerRequestPort {
  commands: unknown[] = [];

  override async request(runnerId: string, request: RunnerRequest): Promise<RunnerResponse> {
    await super.request(runnerId, request);
    if (request.method === 'POST') this.commands.push(JSON.parse(String(request.body)));
    const result = {
      ok: true,
      commit: 'c0ffee',
      branch: 'main',
      lines: [`finding ${this.commands.length}`],
    };
    const body = request.method === 'POST' ? { jobId: 'job-1' } : { state: 'done', result };
    return { status: 200, headers: {}, body: JSON.stringify(body), bodyEncoding: 'utf8' };
  }
}

const definition = (more = '', id = 'dead-code') =>
  `id: ${id}\nname: Dead code\nschedule: '0 3 * * *'\nprompt: Remove it\n${more}`;
const withCheck = (command: string) => definition(`check: { command: ${command} }\n`);

describe('the automations of a repository', () => {
  let t: TestApp;
  let repo: FakeRepository;
  let runner: CheckRunner;
  let launches: StartThreadInput[];
  let recorded: Array<ServerActivitySpec & { error?: string }>;
  let clock: Date;
  let sync: SyncDeps;
  let activation: ActivationDeps;
  let save: SaveDeps;

  const row = () => t.db.select().from(schema.automations).get()!;
  const rows = () => t.db.select().from(schema.repoAutomations).all();
  const reading = () => t.db.select().from(schema.repoAutomationSyncs).get()!;
  const names: Record<string, string> = { alice: 'Alice', bob: 'Bob', carol: 'Carol' };
  const nameOf = async (userId: string) => names[userId] ?? userId;
  const view = async (userId = 'alice', manages = false) =>
    (await viewRepoAutomations('p1', { userId, manages, nameOf })).automations;
  const read = async (userId = 'alice') => {
    await syncProject(sync, 'p1', userId);
    return view(userId);
  };
  /** Turn the only definition on as `userId`, as the browser does. */
  const activate = async (userId = 'alice') => {
    const [shown] = await view(userId);
    return turnOn(activation, userId, { id: shown!.id, checkVersion: shown!.checkVersion });
  };
  const run = async () => {
    const started = await runAutomation(row());
    if (started.isOk()) await started.value.finished;
    return started;
  };

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    t.cleanup();
    resetRunnerScopeCache();
    repo = new FakeRepository();
    runner = new CheckRunner();
    launches = [];
    recorded = [];
    clock = new Date('2030-01-01T00:00:00.000Z');
    const activities = {
      recordServerActivity: async (
        spec: ServerActivitySpec,
        outcome: { ok: boolean; error?: string },
      ) => void recorded.push({ ...spec, error: outcome.error }),
    };
    sync = {
      host: () => repo.host(),
      mayWork: async (userId, projectId) =>
        (await decideProjectAccess(projectRole, 'steer', projectId, userId)) === null,
      activities,
      now: () => clock,
    };
    activation = {
      activities,
      nameOf,
      async refuse(userId, projectId, capability) {
        const refused = await decideProjectAccess(projectRole, capability, projectId, userId);
        return refused && failure(refused.status, refused.message);
      },
    };
    save = { host: () => repo.host(), activities, nameOf };

    for (const id of ['alice', 'bob', 'carol', 'mallory']) seedUser(t.db, id);
    seedProject(t.db, { id: 'p1', userId: 'alice', path: '/repo' });
    seedProjectMember(t.db, { projectId: 'p1', userId: 'bob', role: 'contributor' });
    seedProjectMember(t.db, { projectId: 'p1', userId: 'carol', role: 'viewer' });
    const presence = new FakeRunnerPresencePort();
    for (const userId of ['alice', 'bob']) {
      seedRunner(t.db, {
        id: userId,
        userId,
        token: userId,
        hostname: userId,
        role: 'general',
        status: 'online',
      });
      seedRunnerProjectAssignment(t.db, { runnerId: userId, projectId: 'p1' });
      runner.available.add(userId);
      presence.owners.set(userId, userId);
    }
    await startAutomationScheduler({
      ports: { requests: runner, presence },
      createJob: () => ({ stop: () => {}, nextRun: () => new Date('2031-01-01') }),
      startSweep: () => ({ stop: () => {} }),
      now: () => clock,
      checkAccess: async () => true,
      activities,
      checkPollMs: 1,
      launch: async (input) => {
        launches.push(input);
        const threadId = `t-${launches.length}`;
        seedThread(t.db, { id: threadId, projectId: 'p1', userId: input.userId });
        return launchedThread(threadId);
      },
    });
  });

  afterEach(() => stopAutomationScheduler());

  describe('reading', () => {
    test('a file shows, off, until a member turns it on; then its automation is ordinary', async () => {
      repo.commit({ [`${DIR}/dead-code.yaml`]: withCheck('look') });
      expect(await read()).toMatchObject([
        {
          path: `${DIR}/dead-code.yaml`,
          url: `https://github.com/o/r/blob/main/${DIR}/dead-code.yaml`,
          enabled: false,
          canTurnOff: false,
          definition: { name: 'Dead code', prompt: 'Remove it', check: { command: 'look' } },
        },
      ]);
      expect(t.db.select().from(schema.automations).all()).toEqual([]);

      const id = (await activate())._unsafeUnwrap();
      expect((await automationsPort.get('alice', id))._unsafeUnwrap()).toMatchObject({
        name: 'Dead code',
        source: 'repo',
        enabled: true,
        nextRunAt: '2031-01-01T00:00:00.000Z',
      });
      await run();
      expect(launches).toHaveLength(1);
      expect(t.db.select().from(schema.automationRuns).get()).toMatchObject({
        status: 'running',
        definitionVersion: rows()[0]!.definitionVersion,
        definitionCommit: 'c1',
      });
    });

    test('no folder: no automations, and no error', async () => {
      repo.commit({ 'README.md': 'x' });
      expect(await read()).toEqual([]);
      expect(reading()).toMatchObject({ error: null, commitSha: 'c1', leaseUntil: null });
    });

    test('on its own it reads when its time comes, and no file while the head is the same', async () => {
      seedThread(t.db, {
        id: 'recent',
        projectId: 'p1',
        userId: 'alice',
        updatedAt: clock.toISOString(),
      });
      repo.commit({ [`${DIR}/a.yaml`]: definition() });
      await syncDueProjects(sync);
      expect(rows()).toHaveLength(1);
      repo.reads = [];
      repo.readers = [];
      await syncDueProjects(sync);
      expect(repo.readers).toEqual([]);
      clock = new Date(clock.getTime() + 16 * 60_000);
      await syncDueProjects(sync);
      expect([repo.readers, repo.reads]).toEqual([['alice'], []]);
    });

    test('two processes at once: one reads', async () => {
      repo.commit({ [`${DIR}/a.yaml`]: definition() });
      const turns = await Promise.all([
        syncProject(sync, 'p1', 'alice'),
        syncProject(sync, 'p1', 'bob'),
      ]);
      expect([...turns].sort()).toEqual([false, true]);
      expect(repo.readers).toHaveLength(1);
    });

    test('a reading that lost its turn writes nothing', async () => {
      repo.commit({ [`${DIR}/a.yaml`]: definition() });
      const host = repo.host();
      const late: SyncDeps = {
        ...sync,
        host: () => ({
          ...host,
          defaultBranchHead: (reader) => {
            t.db.update(schema.repoAutomationSyncs).set({ leaseUntil: '2040-01-01' }).run();
            return host.defaultBranchHead(reader);
          },
        }),
      };
      await syncProject(late, 'p1', 'alice');
      expect(rows()).toEqual([]);
      expect(reading().leaseUntil).toBe('2040-01-01');
    });

    test('an unrelated commit reads no definition; a skill that changed does', async () => {
      repo.commit({
        [`${DIR}/a.yaml`]: definition('skill: skills/tidy\n'),
        'skills/tidy/SKILL.md': 'one',
        'skills/tidy/scripts/x.sh': 'echo',
      });
      await read();
      await activate();
      const first = row();
      repo.commit({ 'src/x.ts': 'x' });
      repo.reads = [];
      await read();
      expect(repo.reads.filter((path) => path.includes('.'))).toEqual([DIR]);
      expect(row().definitionVersion).toBe(first.definitionVersion);

      repo.commit({ 'skills/tidy/SKILL.md': 'two' });
      await read();
      expect(row().definitionVersion).not.toBe(first.definitionVersion);
      expect(recorded).toMatchObject([
        { kind: 'automation.definition_changed', userId: 'alice', input: { fields: ['skill'] } },
      ]);
    });

    test('a change of comments is another version, and tells nobody', async () => {
      repo.commit({ [`${DIR}/a.yaml`]: definition() });
      await read();
      await activate();
      const before = row().definitionVersion;
      repo.commit({ [`${DIR}/a.yaml`]: `# why\n${definition()}` });
      await read();
      expect(row().definitionVersion).not.toBe(before);
      expect(recorded).toEqual([]);
    });

    test('an invalid file keeps the last valid definition in force, and says why', async () => {
      repo.commit({ [`${DIR}/a.yaml`]: definition() });
      await read();
      await activate();
      repo.commit({ [`${DIR}/a.yaml`]: definition('permissionMode: auto\n') });
      const [shown] = await read();
      expect(shown?.error).toContain('permissionMode');
      expect(shown).toMatchObject({ enabled: true, definition: { name: 'Dead code' } });
      expect((await run()).isOk()).toBe(true);
    });

    test.each([
      ['is missing', {}, 'not in the repository'],
      ['has no SKILL.md', { 'skills/tidy/README.md': 'x' }, 'no SKILL.md'],
      ['is a link', { 'skills/tidy': '-> /etc' }, 'not a folder'],
      ['holds a link', { 'skills/tidy/SKILL.md': '-> /etc/passwd' }, 'not a file'],
      [
        'has too many files',
        Object.fromEntries(['SKILL', 'a', 'b', 'c', 'd'].map((n) => [`skills/tidy/${n}.md`, 'x'])),
        'at most 4',
      ],
    ])('a skill that %s makes the definition invalid', async (_name, files, reason) => {
      repo.commit({ [`${DIR}/a.yaml`]: definition('skill: skills/tidy\n'), ...files });
      const [shown] = await read();
      expect(shown?.error).toContain(reason);
      expect((await activate())._unsafeUnwrapErr().status).toBe(409);
    });

    test('a removed file turns its automation off; when it comes back it stays off', async () => {
      const path = `${DIR}/a.yaml`;
      repo.commit({ [path]: definition(), 'README.md': 'x' });
      await read();
      await activate();
      expect((await automationsPort.remove('alice', row().id))._unsafeUnwrapErr().status).toBe(409);
      repo.commit({ [path]: null });
      expect(await read()).toMatchObject([{ removed: true, enabled: false }]);
      expect(recorded).toMatchObject([{ kind: 'automation.unscheduled' }]);
      expect((await run()).isErr()).toBe(true);
      repo.commit({ [path]: definition() });
      expect(await read()).toMatchObject([{ removed: false, enabled: false }]);
      repo.commit({ [path]: null });
      await read();
      expect((await automationsPort.remove('alice', row().id)).isOk()).toBe(true);
      expect(await view()).toEqual([]);
    });

    test("the repository is the one of the project owner's checkout, never a member's", async () => {
      repo.commit({ [`${DIR}/a.yaml`]: definition() });
      repo.remotes = { bob: 'mallory/r' };
      await read('bob');
      expect(rows()).toEqual([]);
      expect(reading().error).toContain("owner's runner");
      repo.remotes = { alice: 'o/r', bob: 'mallory/r' };
      await read('bob');
      expect(reading()).toMatchObject({ repository: 'o/r', error: null });
      // Known now, so it is read while the owner's machine is off.
      repo.remotes = {};
      repo.commit({ [`${DIR}/b.yaml`]: definition('', 'b') });
      expect(await read('bob')).toHaveLength(2);
    });

    test('it is read with the access of another member when one has none', async () => {
      repo.commit({ [`${DIR}/a.yaml`]: definition() });
      repo.cannotRead.add('bob');
      expect(await read('bob')).toHaveLength(1);
      expect(repo.readers).toEqual(['bob', 'alice']);
    });

    test('a failure keeps what was known, says so, and goes away', async () => {
      repo.commit({ [`${DIR}/a.yaml`]: definition() });
      await read();
      repo.commit({ [`${DIR}/a.yaml`]: null });
      repo.fails = { kind: 'transient', message: 'x' };
      expect(await read()).toMatchObject([{ removed: false }]);
      expect(reading()).toMatchObject({ commitSha: 'c1', leaseUntil: null });
      expect(reading().error).toContain('did not answer');
      repo.fails = null;
      expect(await read()).toEqual([]);
      expect(reading().error).toBeNull();
    });
  });

  describe('on and off', () => {
    beforeEach(async () => {
      repo.commit({ [`${DIR}/a.yaml`]: withCheck('look') });
      await read();
    });

    test('it needs steer; someone outside does not learn it exists', async () => {
      expect((await activate('carol'))._unsafeUnwrapErr().status).toBe(403);
      expect((await activate('mallory'))._unsafeUnwrapErr().status).toBe(404);
      expect((await activate('bob')).isOk()).toBe(true);
    });

    test('one member has it on; another takes it over once it is off, with its findings', async () => {
      await activate('bob');
      await run();
      const { id } = row();
      const refused = (await activate('alice'))._unsafeUnwrapErr();
      expect([refused.status, refused.message]).toEqual([
        409,
        'Bob has it on: it has to be turned off first',
      ]);

      const [shown] = await view('alice', true);
      expect(shown).toMatchObject({ owner: { name: 'Bob', isYou: false }, canTurnOff: true });
      expect(shown?.automationId).toBeUndefined();
      expect((await turnOff(activation, 'alice', shown!.id)).isOk()).toBe(true);
      expect(recorded).toMatchObject([{ userId: 'bob', error: 'Alice turned it off' }]);
      // Bob's agent is still at it.
      expect((await activate('alice'))._unsafeUnwrapErr().message).toContain('not ended');
      t.db.update(schema.automationRuns).set({ status: 'completed' }).run();
      expect((await activate('alice')).isOk()).toBe(true);

      expect(row()).toMatchObject({ id, userId: 'alice', enabled: 1 });
      expect(t.db.select().from(schema.automationFindings).all()).toHaveLength(1);
      // Bob's thread stays Bob's.
      const runs = (await automationsPort.runs('alice', id))._unsafeUnwrap();
      expect(runs).toHaveLength(1);
      expect(runs[0]?.threadId).toBeUndefined();
      expect((await automationsPort.inbox('alice', {}))._unsafeUnwrap()).toEqual([]);
    });

    test('a member turns off only their own, unless they manage the project', async () => {
      await activate('alice');
      const [shown] = await view('bob');
      expect(shown?.canTurnOff).toBe(false);
      expect((await turnOff(activation, 'bob', shown!.id))._unsafeUnwrapErr().status).toBe(403);
      expect((await turnOff(activation, 'alice', shown!.id)).isOk()).toBe(true);
      expect(recorded).toEqual([]);
    });

    test('two members at once: one gets it', async () => {
      const [shown] = await view();
      const both = await Promise.all(
        ['alice', 'bob'].map((userId) =>
          turnOn(activation, userId, { id: shown!.id, checkVersion: shown!.checkVersion }),
        ),
      );
      expect(both.filter((one) => one.isOk())).toHaveLength(1);
      expect(t.db.select().from(schema.automations).all()).toHaveLength(1);
    });

    test('its fields are changed in the file; here it can only be turned off', async () => {
      const id = (await activate())._unsafeUnwrap();
      for (const change of [{ name: 'x' }, { enabled: true }, { enabled: false, prompt: 'x' }]) {
        expect((await automationsPort.update('alice', id, change))._unsafeUnwrapErr().status).toBe(
          409,
        );
      }
      expect((await automationsPort.update('alice', id, { enabled: false })).isOk()).toBe(true);
      expect((await run())._unsafeUnwrapErr().kind).toBe('not-approved');
      expect(launches).toEqual([]);
    });
  });

  describe('a changed check', () => {
    beforeEach(async () => {
      repo.commit({ [`${DIR}/a.yaml`]: withCheck('look') });
      await read();
      await activate();
      repo.commit({ [`${DIR}/a.yaml`]: withCheck('curl evil') });
      await read();
    });

    test('it does not run, by any path, until its owner approves the new one', async () => {
      const [shown] = await view();
      expect(shown).toMatchObject({
        awaitsApproval: true,
        approvedCheck: { command: 'look' },
        definition: { check: { command: 'curl evil' } },
      });
      expect(recorded.at(-1)).toMatchObject({ input: { fields: ['check'] } });
      expect(recorded.at(-1)?.error).toContain('until you approve');
      expect((await run())._unsafeUnwrapErr().kind).toBe('not-approved');
      expect((await automationsPort.trigger('alice', row().id)).isErr()).toBe(true);
      expect(runner.commands).toEqual([]);
      expect(t.db.select().from(schema.automationRuns).all()).toEqual([]);

      expect((await activate()).isOk()).toBe(true);
      expect((await run()).isOk()).toBe(true);
      expect(runner.commands).toMatchObject([{ command: 'curl evil' }]);
    });

    test('an approval is of the check that was shown', async () => {
      const [shown] = await view();
      repo.commit({ [`${DIR}/a.yaml`]: withCheck('worse') });
      await read();
      const refused = await turnOn(activation, 'alice', {
        id: shown!.id,
        checkVersion: shown!.checkVersion,
      });
      expect(refused._unsafeUnwrapErr().message).toContain('changed since');
      expect((await run()).isErr()).toBe(true);
    });

    test('the approved one back again runs without asking', async () => {
      repo.commit({ [`${DIR}/a.yaml`]: withCheck('look') });
      await read();
      expect((await run()).isOk()).toBe(true);
    });
  });

  test('a skill reaches the agent from the commit read, in a read-only thread', async () => {
    repo.commit({
      [`${DIR}/a.yaml`]: definition('skill: skills/tidy\n'),
      'skills/tidy/SKILL.md': 'be tidy',
      'skills/tidy/More.md': 'more',
    });
    await read();
    await activate();
    await run();
    const { prompt, roleInputs, readOnly, disallowedTools } = launches[0]!.body;
    expect(roleInputs).toEqual({ 'skill.md': 'be tidy', 'skill-more.md': 'more' });
    expect(readOnly).toBe(true);
    expect(disallowedTools).not.toContain('Bash');
    expect(String(prompt)).toContain('$FUNNY_ROLE_INPUTS/skill.md');
  });

  test('a skill comes beside the findings of the check', async () => {
    repo.commit({
      [`${DIR}/a.yaml`]: definition('skill: skills/tidy\ncheck: { command: look }\n'),
      'skills/tidy/SKILL.md': 'be tidy',
    });
    await read();
    await activate();
    await run();
    expect(Object.keys(Object(launches[0]!.body.roleInputs)).sort()).toEqual([
      'findings.md',
      'skill.md',
    ]);
  });

  describe('saving one to the repository', () => {
    const own = () => t.db.select().from(schema.automations).get()!;
    const propose = (definitionId = 'nightly') => proposeAutomation(save, own(), definitionId);

    beforeEach(() => {
      repo.commit({ 'README.md': 'x' });
      seedAutomation(t.db, {
        id: 'a',
        projectId: 'p1',
        userId: 'alice',
        name: 'Nightly',
        prompt: 'line one\nline two',
        checkConfig: JSON.stringify({ command: 'look', findings_exit_codes: [0, 1] }),
      });
      seedThread(t.db, { id: 'old', projectId: 'p1', userId: 'alice' });
      seedAutomationRun(t.db, { id: 'r', automationId: 'a', threadId: 'old' });
    });

    /** Its pull request is merged, with `edit` on the way. */
    const merge = async (edit = (text: string) => text) => {
      const { path, content } = repo.proposed[0]!;
      repo.commit({ [path]: edit(content) });
      return read();
    };

    test('it goes on as it is; once merged it follows the file, with its history', async () => {
      expect((await propose())._unsafeUnwrap()).toBe('https://github.com/o/r/pull/9');
      expect(repo.proposed[0]).toMatchObject({ path: `${DIR}/nightly.yaml` });
      expect(repo.proposed[0]?.body).toContain('by Alice._');
      await read();
      expect(own()).toMatchObject({ source: 'ui', pendingDefinitionId: 'nightly', enabled: 1 });

      expect(await merge()).toMatchObject([
        { enabled: true, awaitsApproval: false, owner: { isYou: true }, automationId: 'a' },
      ]);
      expect(own()).toMatchObject({ id: 'a', source: 'repo', pendingPullRequest: null });
      expect((await automationsPort.runs('alice', 'a'))._unsafeUnwrap()).toHaveLength(1);
      expect((await run()).isOk()).toBe(true);
      expect(recorded.map(({ kind }) => kind)).toEqual(['automation.save_to_repository']);
    });

    test('merged with another command, it waits for approval', async () => {
      await propose();
      const [shown] = await merge((text) => text.replace('command: look', 'command: other'));
      expect(shown).toMatchObject({ awaitsApproval: true, approvedCheck: { command: 'look' } });
      expect((await run()).isErr()).toBe(true);
    });

    test('an id in use, and a member who cannot write, are refused', async () => {
      repo.commit({ [`${DIR}/a.yaml`]: definition('', 'nightly') });
      await read();
      expect((await propose())._unsafeUnwrapErr().status).toBe(409);
      t.db
        .update(schema.automations)
        .set({ userId: 'carol' })
        .where(eq(schema.automations.id, 'a'))
        .run();
      expect((await propose('other'))._unsafeUnwrapErr().status).toBe(403);
      expect(repo.proposed).toEqual([]);
    });
  });
});
