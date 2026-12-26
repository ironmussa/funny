/**
 * The issues of an automation's findings (openspec repo-automations, D6 and
 * D7), against the real scheduler, database and store. The check, the agent's
 * thread and the issue host are fakes.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import type { AutomationIssues } from '@funny/shared/contracts/automations';
import { eq } from 'drizzle-orm';
import { err, errAsync, ok, okAsync, type Result } from 'neverthrow';

import * as schema from '../../db/schema.js';
import { findingsOf } from '../../services/automation-findings.js';
import {
  findingId,
  harmlessText,
  type IssueAnswer,
} from '../../services/automation-issue-answer.js';
import type {
  AutomationIssueHost,
  AutomationIssuesDeps,
} from '../../services/automation-issues.js';
import * as automationRepo from '../../services/automation-repository.js';
import { onAutomationThreadTerminal } from '../../services/automation-runs.js';
import {
  runAutomation,
  startAutomationScheduler,
  stopAutomationScheduler,
} from '../../services/automation-scheduler.js';
import type { HostCallError } from '../../services/factory/host/index.js';
import type { RunnerRequest, RunnerResponse } from '../../services/runner-ports.js';
import { resetRunnerScopeCache } from '../../services/runner-scope.js';
import type { StartThreadInput } from '../../services/runner-thread-launcher.js';
import { automationsPort } from '../../trpc/ports/automations.js';
import { launchedThread } from '../helpers/builders-services.js';
import { FakeRunnerPresencePort, FakeRunnerRequestPort } from '../helpers/runner-port-fakes.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  seedAutomation,
  seedMessage,
  seedProject,
  seedRunner,
  seedRunnerProjectAssignment,
  seedThread,
  seedUser,
} from '../helpers/test-db.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

/** A runner whose check prints `lines`. */
class CheckRunner extends FakeRunnerRequestPort {
  lines: string[] = [];

  override async request(runnerId: string, request: RunnerRequest): Promise<RunnerResponse> {
    await super.request(runnerId, request);
    const result = { ok: true, commit: 'c0ffee', branch: 'main', lines: this.lines };
    const body = request.method === 'POST' ? { jobId: 'job-1' } : { state: 'done', result };
    return { status: 200, headers: {}, body: JSON.stringify(body), bodyEncoding: 'utf8' };
  }
}

interface FakeIssue {
  title: string;
  body: string;
  labels: string[];
  state: 'open' | 'closed';
}

/** A repository's issues. */
class FakeTracker {
  issues = new Map<number, FakeIssue>();
  subs: Array<[parent: number, child: number]> = [];
  comments: Array<[issue: number, body: string]> = [];
  deleted = new Set<number>();
  /** Runs after an issue is opened and before the caller hears of it. */
  afterCreate: (() => void) | null = null;
  createFails: HostCallError | null = null;
  withoutSubIssues = false;

  host(): AutomationIssueHost {
    return {
      resolveRepo: async () => 'o/r',
      createIssue: (_reader, { title, body, labels = [] }) => {
        if (this.createFails) return errAsync(this.createFails);
        const number = this.issues.size + 1;
        this.issues.set(number, { title, body, labels, state: 'open' });
        this.afterCreate?.();
        return okAsync({ number, url: `https://github.com/o/r/issues/${number}` });
      },
      getIssue: (_reader, number) => {
        const issue = this.issues.get(number);
        return issue && !this.deleted.has(number)
          ? okAsync({ number, title: issue.title, url: '', state: issue.state })
          : errAsync({ kind: 'invalid', message: 'This issue was deleted' });
      },
      listIssues: () =>
        okAsync({
          issues: [...this.issues].flatMap(([number, { state, title, labels }]) =>
            state === 'open'
              ? [{ number, title, state, labels, url: '', assignees: [], updatedAt: '' }]
              : [],
          ),
          nextCursor: null,
        }),
      reopenIssue: (_reader, number) => {
        this.issues.get(number)!.state = 'open';
        return okAsync(undefined);
      },
      commentOnIssue: (_reader, number, body) => {
        this.comments.push([number, body]);
        return okAsync(undefined);
      },
      markedIssues: (_reader, marker) =>
        okAsync(
          [...this.issues].flatMap(([number, { body }]) =>
            body.includes(marker) ? [{ number, body, url: `u/${number}` }] : [],
          ),
        ),
      subIssues: this.withoutSubIssues
        ? null
        : {
            add: (_reader, parent, child) => {
              this.subs.push([parent, child]);
              return okAsync(undefined);
            },
          },
    };
  }

  /** The titles, without the permanent issue. */
  titles = () =>
    [...this.issues.values()].flatMap(({ title }) =>
      title.startsWith('Automation:') ? [] : [title],
    );
}

const id = (line: string) => findingId(findingsOf([line])[0]!.key);
const reply = (answer: Partial<IssueAnswer>) =>
  `Done.\n\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``;
const issue = (title: string, ...lines: string[]) => ({
  title,
  body: `Fix ${title}`,
  findings: lines.map(id),
});

describe('the issues of an automation', () => {
  let t: TestApp;
  let runner: CheckRunner;
  let tracker: FakeTracker;
  let launches: StartThreadInput[];
  let recorded: Parameters<AutomationIssuesDeps['record']>[0][];
  let clock: Date;
  let mayWork: boolean;
  let asked: string[];
  let askResult: Result<void, string>;
  let deps: AutomationIssuesDeps;
  let sweep: () => Promise<void>;

  const automation = () => t.db.select().from(schema.automations).get()!;
  const finding = (line: string) =>
    t.db
      .select()
      .from(schema.automationFindings)
      .all()
      .find((row) => row.content === line)!;
  const runs = async () => (await automationsPort.runs('alice', 'a'))._unsafeUnwrap();
  const lastRun = async () => (await runs())[0]!;
  const configure = (issues: AutomationIssues | null) =>
    t.db
      .update(schema.automations)
      .set({ issuesConfig: issues && JSON.stringify(issues) })
      .run();

  /** One run whose check prints `lines`, until its agent started (or did not). */
  async function check(...lines: string[]) {
    runner.lines = lines;
    clock = new Date(clock.getTime() + 60_000);
    const before = launches.length;
    await (await runAutomation(automation()))._unsafeUnwrap().finished;
    return launches.length > before;
  }

  /** The run's agent ends with this reply. */
  async function answer(text: string) {
    const threadId = `t-${launches.length}`;
    clock = new Date(clock.getTime() + 1000);
    t.db
      .insert(schema.messages)
      .values({
        id: `m-${threadId}-${clock.getTime()}`,
        threadId,
        role: 'assistant',
        content: text,
        timestamp: clock.toISOString(),
      })
      .run();
    await onAutomationThreadTerminal(threadId, 'completed', deps);
  }

  const start = () =>
    startAutomationScheduler({
      ports: { requests: runner, presence },
      createJob: () => ({ stop: () => {}, nextRun: () => new Date('2031-01-01') }),
      startSweep: (onSweep) => {
        sweep = onSweep;
        return { stop: () => {} };
      },
      now: () => clock,
      checkPollMs: 1,
      issues: deps,
      launch: async (input) => {
        launches.push(input);
        const threadId = `t-${launches.length}`;
        seedThread(t.db, { id: threadId, projectId: 'p1', userId: 'alice', status: 'running' });
        return launchedThread(threadId);
      },
    });
  let presence: FakeRunnerPresencePort;

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    t.cleanup();
    resetRunnerScopeCache();
    runner = new CheckRunner();
    presence = new FakeRunnerPresencePort();
    tracker = new FakeTracker();
    launches = [];
    recorded = [];
    mayWork = true;
    asked = [];
    askResult = ok(undefined);
    clock = new Date('2030-01-01T00:00:00.000Z');
    deps = {
      host: () => tracker.host(),
      mayWork: async () => mayWork,
      ownerName: async () => 'Alice',
      record: async (write) => void recorded.push(write),
      askAgent: async (_userId, _threadId, content) => {
        asked.push(content);
        return askResult;
      },
      now: () => clock,
    };
    seedUser(t.db, 'alice');
    seedProject(t.db, { id: 'p1', userId: 'alice', path: '/repo' });
    seedRunner(t.db, {
      id: 'r',
      userId: 'alice',
      token: 'r',
      hostname: 'r',
      role: 'general',
      status: 'online',
    });
    seedRunnerProjectAssignment(t.db, { runnerId: 'r', projectId: 'p1' });
    runner.available.add('r');
    presence.owners.set('r', 'alice');
    seedAutomation(t.db, {
      id: 'a',
      projectId: 'p1',
      userId: 'alice',
      name: 'Dead code',
      checkConfig: JSON.stringify({ command: 'look' }),
    });
    configure({ mode: 'grouped', label: 'maintenance' });
    await start();
  });

  afterEach(() => stopAutomationScheduler());

  test('several findings with one fix are one issue, under the permanent one', async () => {
    await check('a', 'b', 'c', 'd');
    const { prompt, roleInputs } = launches[0]!.body;
    expect(String(prompt)).toContain('Propose at most 5');
    expect(Object(roleInputs)['findings.md']).toStartWith(`[${id('a')}] a\n`);
    await answer(reply({ issues: [issue('Remove them', 'a', 'b', 'c', 'd')] }));

    expect([...tracker.issues.values()].map(({ title, labels }) => [title, labels])).toEqual([
      ['Automation: Dead code', ['maintenance']],
      ['Remove them', ['maintenance']],
    ]);
    expect(tracker.subs).toEqual([[1, 2]]);
    expect(automation().permanentIssue).toBe(1);
    expect(tracker.issues.get(2)!.body).toContain('Opened from funny by Alice');
    expect(await lastRun()).toMatchObject({
      status: 'completed',
      summary: 'Issues opened: #2.',
      issues: [{ number: 2, url: 'https://github.com/o/r/issues/2', findings: 4 }],
    });
    expect(recorded.map(({ userId, input }) => [userId, input.issueNumber])).toEqual([
      ['alice', 1],
      ['alice', 2],
    ]);
  });

  test('a later night uses the same permanent issue, opened again if it was closed', async () => {
    await check('a');
    await answer(reply({ issues: [issue('A', 'a')] }));
    tracker.issues.get(1)!.state = 'closed';
    await check('a', 'b');
    await answer(reply({ issues: [issue('B', 'b')] }));
    expect(tracker.subs).toEqual([
      [1, 2],
      [1, 3],
    ]);
    expect(tracker.issues.get(1)!.state).toBe('open');
  });

  test('a deleted permanent issue is replaced', async () => {
    await check('a');
    await answer(reply({ issues: [issue('A', 'a')] }));
    tracker.deleted.add(1);
    await check('a', 'b');
    await answer(reply({ issues: [issue('B', 'b')] }));
    expect(automation().permanentIssue).toBe(3);
    expect(tracker.subs.at(-1)).toEqual([3, 4]);
  });

  test('a host without sub-issues gets a link on the permanent issue', async () => {
    tracker.withoutSubIssues = true;
    await check('a');
    await answer(reply({ issues: [issue('A', 'a')] }));
    expect(tracker.comments).toEqual([[1, '#2']]);
  });

  test('separate issues have no parent', async () => {
    configure({ mode: 'separate' });
    await check('a', 'b');
    await answer(reply({ issues: [issue('A', 'a'), issue('B', 'b')] }));
    expect(tracker.titles()).toEqual(['A', 'B']);
    expect([tracker.issues.size, tracker.subs, automation().permanentIssue]).toEqual([2, [], null]);
  });

  test('a dismissed finding opens nothing, shows its reason, and is not given again', async () => {
    await check('a');
    await answer(reply({ dismissed: [{ finding: id('a'), reason: 'used by a script' }] }));
    expect(tracker.issues.size).toBe(0);
    expect(await lastRun()).toMatchObject({
      status: 'completed',
      dismissed: [{ finding: 'a', reason: 'used by a script' }],
    });
    expect(await check('a')).toBe(false);
    // Also when it goes and comes back.
    await check();
    expect(await check('a')).toBe(false);
  });

  test('with issues off the result waits in the inbox and nothing is opened', async () => {
    configure(null);
    await check('a');
    await answer('Two files are dead.');
    expect(tracker.issues.size).toBe(0);
    const inbox = (
      await automationsPort.inbox('alice', { triageStatus: 'pending' })
    )._unsafeUnwrap();
    expect(inbox.map((item) => item.run.summary)).toEqual(['Two files are dead.']);
  });

  test.each([
    ['no block', 'I looked at them.'],
    ['a finding it was not given', reply({ issues: [issue('A', 'z')] })],
    ['a finding twice', reply({ issues: [issue('A', 'a'), issue('B', 'a')] })],
    ['nothing decided', reply({ issues: [], dismissed: [] })],
  ])('an answer that is not valid (%s) fails the run and opens nothing', async (_what, text) => {
    await check('a');
    await answer(text);
    // Asked once more, and once only.
    expect([(await lastRun()).status, asked.length]).toEqual(['running', 1]);
    await answer(text);
    expect(asked).toHaveLength(1);
    expect(tracker.issues.size).toBe(0);
    expect((await lastRun()).status).toBe('failed');
    // The findings are given again.
    expect(await check('a')).toBe(true);
  });

  const failuresShown = () =>
    t.db
      .select()
      .from(schema.threadEvents)
      .all()
      .flatMap(({ eventType, data }) => (eventType === 'automation:failed' ? [data] : []));

  /** As an agent wrote it: `\\303` is not an escape JSON has. */
  const BAD_ESCAPE = reply({ issues: [issue('A', 'a')] }).replace('Fix A', 'Prints \\303 twice');

  test('an answer with a broken escape is asked for again, and its issue is opened', async () => {
    await check('a');
    expect(String(launches[0]!.body.prompt)).toContain('every backslash twice (`\\\\`)');
    await answer(BAD_ESCAPE);
    expect(asked[0]).toContain('not valid JSON');
    expect(asked[0]).toContain('every backslash twice (`\\\\`)');
    // The first end told again says nothing new.
    await onAutomationThreadTerminal('t-1', 'completed', deps);
    expect((await lastRun()).status).toBe('running');

    await answer(reply({ issues: [issue('A', 'a')] }));
    expect(tracker.titles()).toEqual(['A']);
    expect(await lastRun()).toMatchObject({ status: 'completed', summary: 'Issues opened: #2.' });
    expect(failuresShown()).toEqual([]);
  });

  test('two ends told at once ask the agent again only once', async () => {
    await check('a');
    const { getAutomation } = automationRepo;
    // The second end read the run before the first one refused its answer.
    const late = spyOn(automationRepo, 'getAutomation').mockImplementationOnce(async (id) => {
      await answer(BAD_ESCAPE);
      return getAutomation(id);
    });
    await onAutomationThreadTerminal('t-1', 'completed', deps);
    late.mockRestore();
    expect(asked).toHaveLength(1);
    expect((await lastRun()).status).toBe('running');
  });

  test('a run that fails with its answer says why in its thread', async () => {
    await check('a');
    askResult = err('the runner is offline');
    await answer(BAD_ESCAPE);
    const { status, summary } = await lastRun();
    expect(status).toBe('failed');
    expect(summary).toContain('not valid JSON');
    expect(summary).toContain('It could not be asked again: the runner is offline.');
    expect(failuresShown()).toEqual([JSON.stringify({ message: summary })]);
  });

  test('an agent that is stopped when asked again fails the run', async () => {
    await check('a');
    await answer(BAD_ESCAPE);
    await onAutomationThreadTerminal('t-1', 'stopped', deps);
    expect(await lastRun()).toMatchObject({ status: 'failed' });
    expect((await lastRun()).summary).toContain('ended stopped when asked again');
  });

  test.each([
    ['before the agent was asked', false],
    ['before it heard the new answer', true],
  ])('a server that stops %s: the sweep settles the run', async (_when, answered) => {
    await check('a');
    const live = deps;
    // The process is gone: the request never returns.
    let reached = () => {};
    const asking = new Promise<void>((resolve) => (reached = resolve));
    deps = {
      ...deps,
      askAgent: () => {
        reached();
        return new Promise<never>(() => {});
      },
    };
    void answer(BAD_ESCAPE);
    await asking;
    deps = live;
    t.db.update(schema.threads).set({ status: 'completed' }).run();
    if (answered) {
      seedMessage(t.db, {
        threadId: 't-1',
        role: 'assistant',
        content: reply({ issues: [issue('A', 'a')] }),
        timestamp: new Date(clock.getTime() + 1000).toISOString(),
      });
    }
    await sweep();
    expect((await lastRun()).status).toBe('running');
    clock = new Date(clock.getTime() + 60 * 60_000);
    await sweep();
    expect((await lastRun()).status).toBe(answered ? 'completed' : 'failed');
    expect([tracker.titles(), asked]).toEqual([answered ? ['A'] : [], []]);
  });

  test('without room no agent starts, the run says so, and the findings wait', async () => {
    configure({ mode: 'grouped', max_open: 2 });
    await check('a', 'b');
    await answer(reply({ issues: [issue('A', 'a'), issue('B', 'b')] }));
    expect(await check('a', 'b', 'c')).toBe(false);
    expect(await lastRun()).toMatchObject({
      status: 'completed',
      summary: 'The limit of 2 open issue(s) is reached: 1 finding(s) wait until one is closed',
    });
    tracker.issues.get(2)!.state = 'closed';
    expect(await check('a', 'b', 'c')).toBe(true);
    expect(String(launches.at(-1)!.body.prompt)).toContain('Propose at most 1');
    expect(Object(launches.at(-1)!.body.roleInputs)['findings.md']).toBe(`[${id('c')}] c\n`);
  });

  test('at most 10 issues in one run; what is left out comes back', async () => {
    configure({ mode: 'separate' });
    const lines = Array.from({ length: 12 }, (_, i) => `f${i}`);
    await check(...lines);
    await answer(reply({ issues: lines.map((line) => issue(line, line)) }));
    expect(tracker.issues.size).toBe(10);
    expect((await lastRun()).summary).toContain('Findings left for a later run: 2.');
    await check(...lines);
    const given = String(Object(launches.at(-1)!.body.roleInputs)['findings.md']);
    expect(given.trim().split('\n')).toHaveLength(2);
  });

  test('an issue closed as not planned is not opened again while its finding is there', async () => {
    await check('a');
    await answer(reply({ issues: [issue('A', 'a')] }));
    tracker.issues.get(2)!.state = 'closed';
    expect(await check('a')).toBe(false);
  });

  test('a server that stops after opening an issue: the sweep finds it and goes on', async () => {
    configure({ mode: 'separate' });
    await check('a', 'b');
    // The process is gone: nothing it would do next happens.
    const gone = new Promise<never>(() => {});
    const host = tracker.host();
    const lost: AutomationIssuesDeps = {
      ...deps,
      host: () => host,
      record: () => gone,
    };
    const opened = new Promise<void>((resolve) => (tracker.afterCreate = resolve));
    const live = deps;
    deps = lost;
    void answer(reply({ issues: [issue('A', 'a'), issue('B', 'b')] }));
    await opened;
    deps = live;
    tracker.afterCreate = null;
    expect(finding('a')).toMatchObject({ issueNumber: null, handledAt: null });

    await sweep();
    expect((await lastRun()).status).toBe('running');
    clock = new Date(clock.getTime() + 60 * 60_000);
    await sweep();
    expect(tracker.titles()).toEqual(['A', 'B']);
    expect(await lastRun()).toMatchObject({
      status: 'completed',
      summary: 'Issues opened: #1, #2.',
    });
    expect(finding('a').issueNumber).toBe(1);
  });

  test('an issue whose answer was lost is found by the next run, before any agent', async () => {
    await check('a');
    await answer(reply({ issues: [issue('A', 'a')] }));
    // As if the server had stopped between opening it and storing it.
    t.db
      .update(schema.automationFindings)
      .set({ issueNumber: null, issueUrl: null, handledAt: null })
      .run();
    expect(await check('a')).toBe(false);
    expect(finding('a').issueNumber).toBe(2);
    expect(tracker.titles()).toEqual(['A']);
  });

  test('a lost permanent issue is found, not opened twice', async () => {
    await check('a');
    await answer(reply({ issues: [issue('A', 'a')] }));
    t.db.update(schema.automations).set({ permanentIssue: null }).run();
    await check('a', 'b');
    await answer(reply({ issues: [issue('B', 'b')] }));
    expect(automation().permanentIssue).toBe(1);
    expect(tracker.issues.size).toBe(3);
  });

  test('two ends of the same thread open its issues once', async () => {
    await check('a');
    const twice = answer(reply({ issues: [issue('A', 'a')] }));
    await Promise.all([twice, onAutomationThreadTerminal('t-1', 'completed', deps)]);
    expect(tracker.titles()).toEqual(['A']);
  });

  test('GitHub refuses: the run fails with why, and the findings are given again', async () => {
    configure({ mode: 'separate' });
    await check('a');
    tracker.createFails = { kind: 'forbidden', message: 'no', detail: 'Resource not accessible' };
    await answer(reply({ issues: [issue('A', 'a')] }));
    expect(await lastRun()).toMatchObject({ status: 'failed' });
    expect((await lastRun()).summary).toContain('Resource not accessible');
    expect(await check('a')).toBe(true);
  });

  test('an owner who lost the project opens nothing', async () => {
    await check('a');
    mayWork = false;
    await answer(reply({ issues: [issue('A', 'a')] }));
    expect(tracker.issues.size).toBe(0);
    expect((await lastRun()).summary).toContain('can no longer act in this project');
  });

  test("the agent's text notifies nobody and carries no marker of funny's", () => {
    expect(harmlessText('ask @bob, `@types/node`')).toBe('ask @\u200Bbob, `@types/node`');
    expect(harmlessText('<!-- funny:automation-issue a x -->')).not.toContain('<!--');
  });

  test('it runs in a worktree; a sandbox is refused until runs can start in one', async () => {
    const refused = await automationsPort.update('alice', 'a', { runsIn: 'sandbox' });
    expect(refused._unsafeUnwrapErr()).toMatchObject({ status: 400 });
    const saved = await automationsPort.update('alice', 'a', { runsIn: 'worktree' });
    expect(saved._unsafeUnwrap().runsIn).toBe('worktree');
  });

  test('issues need a check, and moving to another project forgets the old ones', async () => {
    const refused = await automationsPort.update('alice', 'a', { check: null });
    expect(refused._unsafeUnwrapErr().status).toBe(400);
    const both = await automationsPort.update('alice', 'a', { check: null, issues: null });
    expect(both._unsafeUnwrap().issues).toBeUndefined();

    configure({ mode: 'separate' });
    t.db
      .update(schema.automations)
      .set({ checkConfig: JSON.stringify({ command: 'look' }), permanentIssue: 9 })
      .where(eq(schema.automations.id, 'a'))
      .run();
    await check('a');
    seedProject(t.db, { id: 'p2', userId: 'alice', path: '/other' });
    (await automationsPort.update('alice', 'a', { projectId: 'p2' }))._unsafeUnwrap();
    expect(automation().permanentIssue).toBeNull();
    expect(t.db.select().from(schema.automationFindings).all()).toEqual([]);
  });
});
