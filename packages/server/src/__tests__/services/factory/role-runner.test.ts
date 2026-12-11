/**
 * The role runner (openspec factory-role-runner): a read-only role's thread
 * from adoption or launch to its freed checkout, on the fake adapter; the
 * role thread titles, pinned to the literals threads were started with; and
 * the launch body, equal to the one each role built by hand.
 */
import { describe, expect, test } from 'bun:test';

import { err, ok } from 'neverthrow';
import { z } from 'zod';

import {
  createRoleRunner,
  roleLaunchBody,
  roleOfThreadTitle,
  roleThreadPrefix,
  roleThreadTitle,
  type RoleCheckpoint,
  type RoleRequest,
  type RoleSubject,
  type RunRoleOptions,
} from '../../../services/factory/role-runner/index.js';
import { createFakeRoleThreads } from '../../../services/factory/role-runner/testing.js';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const json = (value: unknown) => ['```json', JSON.stringify(value), '```'].join('\n');
const schema = z.object({ answer: z.string() });
const READ = { schema, reemit: true, who: 'the tester' };
const TRIAGE: RoleSubject = { role: 'triage', issueNumber: 7, issueTitle: 'Fix it' };
const request = (subject: RoleSubject = TRIAGE): RoleRequest => ({
  subject,
  scope: { projectId: 'p1', mode: 'worktree' },
  base: { baseBranch: 'main', baseFromRemote: true },
  agent: { provider: 'claude', model: 'sonnet', effort: null },
  prompt: 'Look.',
});

describe('role thread titles', () => {
  const cases: Array<[RoleSubject, string, string]> = [
    [TRIAGE, '[Factory triage] #7 ', '[Factory triage] #7 Fix it'],
    [
      { role: 'review', issueNumber: 7, issueTitle: 'Fix it', sha: SHA },
      '[Factory review] #7 01234567 ',
      '[Factory review] #7 01234567 Fix it',
    ],
    [
      { role: 'spec', issueNumber: 7, issueTitle: 'Logout' },
      '[Factory spec] #7 ',
      '[Factory spec] #7 Logout',
    ],
    [
      { role: 'sentinel', baseBranch: 'main', redSha: 'red-sha-0123456789' },
      '[Factory sentinel] main red-sha-',
      '[Factory sentinel] main red-sha-',
    ],
  ];

  test.each(cases)('%o is titled as before', (subject, prefix, title) => {
    expect(roleThreadPrefix(subject)).toBe(prefix);
    expect(roleThreadTitle(subject)).toBe(title);
    expect(roleOfThreadTitle(title)).toBe(subject.role);
  });

  test('a title is cut at 200 characters, and its prefix kept', () => {
    const long = roleThreadTitle({ ...TRIAGE, issueTitle: 'x'.repeat(300) });
    expect(long).toHaveLength(200);
    expect(long.startsWith('[Factory triage] #7 ')).toBe(true);
  });

  test('other factory threads are no role', () => {
    expect(roleOfThreadTitle('[Factory] #7 Fix it')).toBeNull();
    expect(roleOfThreadTitle('[Factory sync] main')).toBeNull();
    expect(roleOfThreadTitle('[Factory triaged] #7')).toBeNull();
  });
});

describe('the launch body', () => {
  test('is the one triage and review built (readOnlyRoleLaunch, before the role runner)', () => {
    const now = roleLaunchBody({
      ...request(),
      agent: { provider: 'claude', model: 'opus', effort: null },
      roleInputs: { 'issue.md': '# Issue #7' },
    });
    expect(now).toEqual({
      projectId: 'p1',
      title: '[Factory triage] #7 Fix it',
      mode: 'worktree',
      baseBranch: 'main',
      baseFromRemote: true,
      source: 'factory',
      readOnly: true,
      permissionMode: 'plan',
      disallowedTools: [
        'Edit',
        'Write',
        'MultiEdit',
        'NotebookEdit',
        'ExitPlanMode',
        'AskUserQuestion',
      ],
      provider: 'claude',
      model: 'opus',
      effort: undefined,
      roleInputs: { 'issue.md': '# Issue #7' },
      prompt: 'Look.',
    });
  });

  test('is the one the sentinel wrote by hand', () => {
    const now = roleLaunchBody({
      subject: { role: 'sentinel', baseBranch: 'main', redSha: 'red-sha-0123456789' },
      scope: { projectId: 'p1', mode: 'local' },
      base: { baseBranch: 'main', baseFromRemote: false },
      agent: { provider: 'claude', model: 'sonnet', effort: null },
      prompt: 'Investigate.',
    });
    expect(now).toEqual({
      projectId: 'p1',
      title: '[Factory sentinel] main red-sha-',
      mode: 'local',
      baseBranch: 'main',
      baseFromRemote: false,
      source: 'factory',
      readOnly: true,
      permissionMode: 'plan',
      disallowedTools: [
        'Edit',
        'Write',
        'MultiEdit',
        'NotebookEdit',
        'ExitPlanMode',
        'AskUserQuestion',
      ],
      provider: 'claude',
      model: 'sonnet',
      effort: undefined,
      prompt: 'Investigate.',
    });
  });
});

/** `run`'s options for a triage, settling with the answer. */
function options(
  over: Partial<RunRoleOptions<typeof schema, string>> = {},
): RunRoleOptions<typeof schema, string> {
  return {
    read: READ,
    signal: new AbortController().signal,
    request: async () => ok(request()),
    settle: async (value) => value.answer,
    ...over,
  };
}

describe('run', () => {
  test('launches a thread, notes it, reads its answer, settles it, then frees it', async () => {
    const order: string[] = [];
    const fake = createFakeRoleThreads({
      launched: () => ({ says: json({ answer: 'yes' }) }),
      overrides: {
        release: async (id) => {
          order.push(`release ${id}`);
        },
      },
    });
    const runner = createRoleRunner(fake.port);
    const answer = await runner.run(
      TRIAGE,
      options({
        started: async (id) => {
          order.push(`started ${id}`);
        },
        settle: async (value, id) => {
          order.push(`settle ${id}`);
          return value.answer;
        },
      }),
    );
    expect(answer).toEqual({ kind: 'settled', threadId: 'role-1', value: 'yes' });
    expect(fake.launches.map((b) => b.title)).toEqual(['[Factory triage] #7 Fix it']);
    expect(fake.noted).toEqual(['role-1']);
    expect(order).toEqual(['started role-1', 'settle role-1', 'release role-1']);
  });

  test('adopts the thread the run already started, without launching', async () => {
    const fake = createFakeRoleThreads({
      existing: {
        old: {
          title: '[Factory triage] #7 Fix it',
          status: 'completed',
          says: json({ answer: 'a' }),
        },
      },
    });
    const answer = await createRoleRunner(fake.port).run(TRIAGE, options({ adopt: { since: '' } }));
    expect(answer).toMatchObject({ kind: 'settled', threadId: 'old', value: 'a' });
    expect(fake.launches).toEqual([]);
  });

  test("never adopts the excepted thread (a superseded answer's)", async () => {
    const fake = createFakeRoleThreads({
      existing: { old: { title: '[Factory triage] #7 Fix it', status: 'completed', says: null } },
      launched: () => ({ says: json({ answer: 'new' }) }),
    });
    const answer = await createRoleRunner(fake.port).run(
      TRIAGE,
      options({ adopt: { since: '', except: 'old' } }),
    );
    expect(answer).toMatchObject({ kind: 'settled', threadId: 'role-1', value: 'new' });
  });

  test('an adopted thread without an answer is followed by a new one only when asked', async () => {
    const existing = () => ({
      old: { title: '[Factory triage] #7 Fix it', status: 'stopped', says: null },
    });
    const keep = createFakeRoleThreads({ existing: existing() });
    expect(
      await createRoleRunner(keep.port).run(TRIAGE, options({ adopt: { since: '' } })),
    ).toMatchObject({ kind: 'ended', threadId: 'old', status: 'stopped' });
    expect(keep.launches).toEqual([]);

    const again = createFakeRoleThreads({
      existing: existing(),
      launched: () => ({ says: json({ answer: 'b' }) }),
    });
    expect(
      await createRoleRunner(again.port).run(
        TRIAGE,
        options({ adopt: { since: '', relaunchWithoutAnswer: true } }),
      ),
    ).toMatchObject({ kind: 'settled', threadId: 'role-1', value: 'b' });
  });

  test('no request or a failed launch is not-started', async () => {
    const fake = createFakeRoleThreads();
    expect(
      await createRoleRunner(fake.port).run(
        TRIAGE,
        options({ request: async () => err('no base') }),
      ),
    ).toEqual({ kind: 'not-started', error: 'no base' });
    const failing = createFakeRoleThreads({ launchFails: 'runner offline' });
    expect(await createRoleRunner(failing.port).run(TRIAGE, options())).toEqual({
      kind: 'not-started',
      error: 'runner offline',
    });
  });

  test('a thread that ends without completing is ended, and is not freed', async () => {
    const fake = createFakeRoleThreads({
      launched: () => ({ status: 'failed', end: { status: 'failed', reason: 'crashed' } }),
    });
    expect(await createRoleRunner(fake.port).run(TRIAGE, options())).toEqual({
      kind: 'ended',
      threadId: 'role-1',
      status: 'failed',
      reason: 'crashed',
    });
    expect(fake.released).toEqual([]);
  });

  test('an invalid result is asked for once more, then is no-answer', async () => {
    const fixed = createFakeRoleThreads({
      launched: () => ({ says: 'no block', replies: [json({ answer: 'c' })] }),
    });
    expect(await createRoleRunner(fixed.port).run(TRIAGE, options())).toMatchObject({
      kind: 'settled',
      value: 'c',
    });
    expect(fixed.followUps).toHaveLength(1);

    const still = createFakeRoleThreads({
      launched: () => ({ says: 'no block', replies: ['still none'] }),
    });
    expect(await createRoleRunner(still.port).run(TRIAGE, options())).toEqual({
      kind: 'no-answer',
      threadId: 'role-1',
      reason: 'the final message has no fenced json block',
      asked: true,
    });
    expect(still.released).toEqual([]);
  });

  test('a read without re-emit asks nothing', async () => {
    const fake = createFakeRoleThreads({ launched: () => ({ says: 'no block' }) });
    const answer = await createRoleRunner(fake.port).run(
      TRIAGE,
      options({ read: { ...READ, reemit: false } }),
    );
    expect(answer).toMatchObject({ kind: 'no-answer', asked: false });
    expect(fake.followUps).toEqual([]);
  });

  test.each<[RoleCheckpoint, 'stopped' | 'discarded', boolean]>([
    ['launched', 'stopped', true],
    ['ended', 'stopped', true],
    ['ended', 'discarded', false],
    ['read', 'discarded', false],
  ])(
    'at %s, %s ends the run (abandoned: %s), and nothing is settled',
    async (at, kind, abandoned) => {
      const fake = createFakeRoleThreads({ launched: () => ({ says: json({ answer: 'x' }) }) });
      let settled = false;
      const answer = await createRoleRunner(fake.port).run(
        TRIAGE,
        options({
          abandonWhenStopped: true,
          checkpoint: (point) => (point === at ? kind : null),
          settle: async () => {
            settled = true;
            return '';
          },
        }),
      );
      expect(answer).toEqual({ kind, threadId: 'role-1' });
      expect(settled).toBe(false);
      expect(fake.abandoned).toEqual(abandoned ? ['role-1'] : []);
    },
  );

  test('a stopped role does not stop its thread unless asked to', async () => {
    const fake = createFakeRoleThreads();
    const answer = await createRoleRunner(fake.port).run(
      TRIAGE,
      options({ checkpoint: (point) => (point === 'ended' ? 'stopped' : null) }),
    );
    expect(answer.kind).toBe('stopped');
    expect(fake.abandoned).toEqual([]);
  });
});

describe('start, poll and read', () => {
  test('start adopts by title when asked, else launches', async () => {
    const fake = createFakeRoleThreads({
      existing: { old: { title: '[Factory spec] #7 Logout', status: 'running', says: null } },
    });
    const runner = createRoleRunner(fake.port);
    const spec = request({ role: 'spec', issueNumber: 7, issueTitle: 'Logout' });
    expect(await runner.start(spec, '')).toEqual(ok('old'));
    expect(await runner.start(spec)).toEqual(ok('role-1'));
  });

  test('a launch without a thread id is an error', async () => {
    const fake = createFakeRoleThreads({
      overrides: { launch: async () => ok({ threadId: undefined }) },
    });
    expect(await createRoleRunner(fake.port).start(request())).toEqual(
      err('the runner returned no thread'),
    );
  });

  test('poll answers where the thread is', async () => {
    const fake = createFakeRoleThreads({
      existing: {
        run: { status: 'running', says: null },
        fail: { status: 'failed', says: null },
        done: { status: 'completed', says: json({ answer: 'd' }) },
        bad: { status: 'completed', says: 'nothing' },
      },
    });
    const runner = createRoleRunner(fake.port);
    const read = { ...READ, reemit: false };
    expect(await runner.poll('gone', read)).toEqual({ kind: 'missing' });
    expect(await runner.poll('run', read)).toEqual({ kind: 'running' });
    expect(await runner.poll('fail', read)).toEqual({ kind: 'ended', status: 'failed' });
    expect(await runner.poll('done', read)).toEqual({ kind: 'answer', value: { answer: 'd' } });
    expect(await runner.poll('bad', read)).toEqual({
      kind: 'no-answer',
      reason: 'the final message has no fenced json block',
    });
  });

  test('a re-emit turn is the runner’s while it is asked for', async () => {
    let during = false;
    const fake = createFakeRoleThreads({
      existing: { t: { status: 'completed', says: 'none', replies: [json({ answer: 'e' })] } },
    });
    const runner = createRoleRunner({
      ...fake.port,
      wait: async (id, signal, after) => {
        during = runner.askingAgain(id);
        return fake.port.wait(id, signal, after);
      },
    });
    expect(await runner.read('t', READ)).toEqual(ok({ answer: 'e' }));
    expect(during).toBe(true);
    expect(runner.askingAgain('t')).toBe(false);
  });

  test('without a follow-up port, an invalid result is final', async () => {
    const fake = createFakeRoleThreads({
      noFollowUp: true,
      existing: { t: { status: 'completed', says: 'none' } },
    });
    const read = await createRoleRunner(fake.port).read('t', READ);
    expect(read._unsafeUnwrapErr()).toEqual({
      reason: 'the final message has no fenced json block; the tester cannot be asked again',
      asked: false,
    });
  });

  test('a release that fails is logged, never thrown', async () => {
    const fake = createFakeRoleThreads({
      overrides: {
        release: async () => {
          throw new Error('runner offline');
        },
      },
    });
    await createRoleRunner(fake.port).release('t');
  });
});
