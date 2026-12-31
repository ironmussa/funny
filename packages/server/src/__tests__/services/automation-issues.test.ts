/**
 * The issues of an automation's findings (openspec repo-automations, D6 and
 * D7), against the real scheduler, database and store. The check, the agent's
 * thread and the issue host are fakes.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import type { AutomationIssues } from '@funny/shared/contracts/automations';
import { eq } from 'drizzle-orm';
import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';

import * as schema from '../../db/schema.js';
import { log } from '../../lib/logger.js';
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
import { workspacesSettled } from '../../services/automation-workspace.js';
import type { HostCallError } from '../../services/factory/host/index.js';
import { resetRunnerScopeCache } from '../../services/runner-scope.js';
import { automationsPort } from '../../trpc/ports/automations.js';
import { AutomationRunner } from '../helpers/automation-runner.js';
import { FakeRunnerPresencePort } from '../helpers/runner-port-fakes.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  seedAutomation,
  seedMessage,
  seedProject,
  seedRunner,
  seedRunnerProjectAssignment,
  seedUser,
} from '../helpers/test-db.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

interface FakeIssue {
  title: string;
  body: string;
  labels: string[];
  state: 'open' | 'closed';
}

const LOST_ANSWER: HostCallError = { kind: 'transient', message: 'no answer' };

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
  /** What the next reads of sub-issues answer; then the real ones. */
  listAnswers: Array<HostCallError | Error | null> = [];
  /** The writes of an issue's state, in order. */
  writes: string[] = [];
  /** How the next close fails; with `closed`, it took effect anyway. */
  closeFails: { closed: boolean } | null = null;
  reopenFails = false;
  /** Run once, just before a close takes effect, or just after an issue is read. */
  beforeClose: (() => void) | null = null;
  afterGet: (() => void) | null = null;

  private once(hook: 'beforeClose' | 'afterGet') {
    const run = this[hook];
    this[hook] = null;
    run?.();
  }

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
        if (!issue || this.deleted.has(number)) {
          return errAsync({ kind: 'invalid', message: 'This issue was deleted' });
        }
        const found = { number, title: issue.title, url: '', state: issue.state };
        this.once('afterGet');
        return okAsync(found);
      },
      closeIssue: (_reader, number, reason = 'completed') => {
        this.once('beforeClose');
        this.writes.push(`close #${number} ${reason}`);
        const failure = this.closeFails;
        this.closeFails = null;
        if (!failure || failure.closed) this.issues.get(number)!.state = 'closed';
        return failure ? errAsync(LOST_ANSWER) : okAsync(undefined);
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
        this.writes.push(`reopen #${number}`);
        if (this.reopenFails) return errAsync(LOST_ANSWER);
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
            list: (_reader, parent) => {
              const answer = this.listAnswers.shift();
              if (answer instanceof Error) throw answer;
              if (answer) return errAsync(answer);
              return okAsync(
                this.subs.flatMap(([of, number]) =>
                  of === parent ? [{ number, state: this.issues.get(number)!.state }] : [],
                ),
              );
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
  let runner: AutomationRunner;
  let lines: string[];
  let tracker: FakeTracker;
  let recorded: Parameters<AutomationIssuesDeps['record']>[0][];
  let closes: Array<[userId: string, automationId: string, issue: number]>;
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
  async function check(...found: string[]) {
    lines = found;
    clock = new Date(clock.getTime() + 60_000);
    const before = runner.starts.length;
    await (await runAutomation(automation()))._unsafeUnwrap().finished;
    return runner.starts.length > before;
  }

  /** The run's agent ends with this reply. */
  async function answer(text: string) {
    const { threadId } = runner.starts.at(-1)!;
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
    // The status is stored before the run hears of it.
    runner.finish(threadId);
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
      launch: (input) => runner.launch(input),
    });
  let presence: FakeRunnerPresencePort;

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    t.cleanup();
    resetRunnerScopeCache();
    runner = new AutomationRunner(t);
    lines = [];
    runner.check = () => ({ ok: true, commit: 'c0ffee', branch: 'main', lines });
    presence = new FakeRunnerPresencePort();
    tracker = new FakeTracker();
    recorded = [];
    closes = [];
    mayWork = true;
    asked = [];
    askResult = ok(undefined);
    clock = new Date('2030-01-01T00:00:00.000Z');
    deps = {
      host: () => tracker.host(),
      mayWork: async () => mayWork,
      ownerName: async () => 'Alice',
      record: async (write) => void recorded.push(write),
      recordClose: async ({ id, userId }, issue) => void closes.push([userId, id, issue]),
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

  test('no issue is opened from a thread someone else may write in', async () => {
    await check('a');
    const { threadId } = runner.starts.at(-1)!;
    seedUser(t.db, 'bob');
    t.db
      .insert(schema.threadShares)
      .values({
        threadId,
        sharedWithUserId: 'bob',
        sharedByUserId: 'alice',
        level: 'steer',
        createdAt: clock.toISOString(),
      })
      .run();
    await answer(reply({ issues: [issue('Remove it', 'a')] }));
    expect(tracker.issues.size).toBe(0);
    expect(asked).toEqual([]);
    expect(await lastRun()).toMatchObject({
      status: 'failed',
      summary: expect.stringContaining('shared'),
    });
  });

  test("an issue says where its newest run is in the owner's factory of the project", async () => {
    await check('a', 'b');
    await answer(reply({ issues: [issue('A', 'a'), issue('B', 'b')] }));
    const [sent, unsent] = (await lastRun()).issues!.map(({ number }) => number);
    seedUser(t.db, 'bob');
    seedProject(t.db, { id: 'p2', userId: 'alice', path: '/other' });
    const factory = (id: string, projectId: string, userId: string) =>
      t.db
        .insert(schema.factorySettings)
        .values({ id, projectId, userId, enabled: 1, createdAt: '2030', updatedAt: '2030' })
        .run();
    factory('own', 'p1', 'alice');
    factory('elsewhere', 'p2', 'alice');
    factory('bobs', 'p1', 'bob');
    const factoryRun = (
      id: string,
      factoryId: string,
      issueNumber: number,
      state: string,
      startedAt: string,
    ) =>
      t.db
        .insert(schema.factoryRuns)
        .values({ id, factoryId, issueNumber, state, startedAt, prUrl: 'https://pr' })
        .run();
    factoryRun('old', 'own', sent!, 'failed', '2030-01-01');
    factoryRun('new', 'own', sent!, 'waiting_human', '2030-01-02');
    factoryRun('other-project', 'elsewhere', unsent!, 'merged', '2030-01-03');
    factoryRun('other-user', 'bobs', unsent!, 'merged', '2030-01-03');

    const inbox = (await automationsPort.inbox('alice', {}))._unsafeUnwrap();
    for (const { issues } of [inbox[0]!.run, await lastRun()]) {
      expect(issues!.map(({ number, factory }) => [number, factory])).toEqual([
        [sent!, { state: 'waiting_human', reason: null, delivery: true }],
        [unsent!, null],
      ]);
    }
  });

  test('several findings with one fix are one issue, under the permanent one', async () => {
    await check('a', 'b', 'c', 'd');
    const { content: prompt, roleInputs } = runner.starts[0]!;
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
      issues: [
        {
          number: 2,
          url: 'https://github.com/o/r/issues/2',
          findings: 4,
          findingIds: expect.arrayContaining(['a', 'b', 'c', 'd'].map(id)),
        },
      ],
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

  describe('the permanent issue once its sub-issues are closed', () => {
    const state = (number: number) => tracker.issues.get(number)!.state;
    const close = (...numbers: number[]) => {
      for (const number of numbers) tracker.issues.get(number)!.state = 'closed';
    };
    const nextSweep = async () => {
      clock = new Date(clock.getTime() + 60 * 60_000);
      await sweep();
    };
    const CLOSED = [['alice', 'a', 1]];

    /** The permanent issue #1 with the sub-issues #2 and #3. */
    beforeEach(async () => {
      await check('a', 'b');
      await answer(reply({ issues: [issue('A', 'a'), issue('B', 'b')] }));
      tracker.writes = [];
    });

    test('the sweep closes it as completed and records it once', async () => {
      close(2, 3);
      await nextSweep();
      await nextSweep();
      expect(tracker.writes).toEqual(['close #1 completed']);
      expect(closes).toEqual(CLOSED as typeof closes);
    });

    test('also when the automation is off', async () => {
      t.db.update(schema.automations).set({ enabled: 0 }).run();
      close(2, 3);
      await nextSweep();
      expect(state(1)).toBe('closed');
    });

    test('it stays open while one is open, and closes when that one is', async () => {
      close(2);
      await nextSweep();
      expect(tracker.writes).toEqual([]);
      close(3);
      await nextSweep();
      expect(state(1)).toBe('closed');
    });

    test('it stays open without sub-issues, and closes once it has one that is closed', async () => {
      close(2, 3);
      tracker.subs = [];
      await nextSweep();
      expect(tracker.writes).toEqual([]);
      tracker.subs = [[1, 2]];
      await nextSweep();
      expect(state(1)).toBe('closed');
    });

    test('it stays open when they cannot be read, until the next sweep reads them', async () => {
      close(2, 3);
      tracker.listAnswers = [LOST_ANSWER];
      await nextSweep();
      expect(tracker.writes).toEqual([]);
      await nextSweep();
      expect(state(1)).toBe('closed');
    });

    test('on a host without sub-issues, or for an owner who lost the project, nothing closes', async () => {
      close(2, 3);
      tracker.withoutSubIssues = true;
      await nextSweep();
      tracker.withoutSubIssues = false;
      mayWork = false;
      await nextSweep();
      expect(tracker.writes).toEqual([]);
      mayWork = true;
      await nextSweep();
      expect(state(1)).toBe('closed');
    });

    test('one a person closed is neither written to nor recorded', async () => {
      close(1, 2, 3);
      await nextSweep();
      expect([tracker.writes, closes]).toEqual([[], []]);
      // The same with one the sweep would close.
      tracker.issues.get(1)!.state = 'open';
      await nextSweep();
      expect(closes).toEqual(CLOSED as typeof closes);
    });

    test('the next finding opens the same one again and hangs its issue there', async () => {
      close(2, 3);
      await nextSweep();
      expect(state(1)).toBe('closed');
      await check('a', 'b', 'c');
      await answer(reply({ issues: [issue('C', 'c')] }));
      expect(state(1)).toBe('open');
      expect(tracker.subs.at(-1)).toEqual([1, 4]);
      expect([automation().permanentIssue, tracker.issues.size]).toEqual([1, 4]);
    });

    test('two server processes that sweep at once close and record it once', async () => {
      close(2, 3);
      clock = new Date(clock.getTime() + 60 * 60_000);
      await Promise.all([sweep(), sweep()]);
      expect(tracker.writes).toEqual(['close #1 completed']);
      expect(closes).toEqual(CLOSED as typeof closes);
    });

    test('closed after a run saw it open and before its issue hangs there: it ends open', async () => {
      close(2, 3);
      await check('a', 'b', 'c');
      let closedMeanwhile = '';
      const host = tracker.host();
      deps.host = () => ({
        ...host,
        subIssues: {
          ...host.subIssues!,
          // The sweep runs whole between the run's check and this.
          add: (...input) =>
            ResultAsync.fromSafePromise(sweep()).andThen(() => {
              closedMeanwhile = state(1);
              return host.subIssues!.add(...input);
            }),
        },
      });
      await answer(reply({ issues: [issue('C', 'c')] }));
      expect(closedMeanwhile).toBe('closed');
      expect([state(1), tracker.subs.at(-1)]).toEqual(['open', [1, 4]]);
    });

    test('an issue hung after the sweep read the others: the sweep opens it again', async () => {
      close(2, 3);
      tracker.beforeClose = () => {
        tracker.issues.set(4, { title: 'C', body: '', labels: [], state: 'open' });
        tracker.subs.push([1, 4]);
      };
      await nextSweep();
      expect(tracker.writes).toEqual(['close #1 completed', 'reopen #1']);
      expect([state(1), closes]).toEqual(['open', []]);
    });

    test('a lost issue that is hung from a closed one opens it again', async () => {
      close(2);
      tracker.issues.get(1)!.state = 'closed';
      t.db
        .update(schema.automationFindings)
        .set({ issueNumber: null, issueUrl: null, handledAt: null })
        .where(eq(schema.automationFindings.content, 'b'))
        .run();
      await check('a', 'b');
      expect(finding('b').issueNumber).toBe(3);
      expect(state(1)).toBe('open');
    });

    test('after a close that cannot be checked it is open again, also when that fails at first', async () => {
      close(2, 3);
      tracker.listAnswers = [null, LOST_ANSWER];
      await nextSweep();
      expect([state(1), closes]).toEqual(['open', []]);

      tracker.listAnswers = [null, LOST_ANSWER];
      tracker.reopenFails = true;
      await nextSweep();
      expect(state(1)).toBe('closed');
      tracker.issues.get(3)!.state = 'open';
      tracker.reopenFails = false;
      await nextSweep();
      expect([state(1), closes]).toEqual(['open', []]);
    });

    test('a run that could not open it again leaves that to the next sweep', async () => {
      close(2, 3);
      await check('a', 'b', 'c');
      // Closed just after the run saw it open.
      tracker.afterGet = () => close(1);
      tracker.reopenFails = true;
      await answer(reply({ issues: [issue('C', 'c')] }));
      expect(await lastRun()).toMatchObject({ status: 'completed', summary: 'Issues opened: #4.' });
      expect(state(1)).toBe('closed');
      tracker.reopenFails = false;
      await nextSweep();
      expect([state(1), closes]).toEqual(['open', []]);
    });

    test('a close whose answer was lost is recorded by the next sweep, once', async () => {
      close(2, 3);
      tracker.closeFails = { closed: true };
      await nextSweep();
      expect([state(1), closes]).toEqual(['closed', []]);
      await nextSweep();
      await nextSweep();
      expect(tracker.writes).toEqual(['close #1 completed']);
      expect(closes).toEqual(CLOSED as typeof closes);
    });

    test.each([
      ['a returned error', LOST_ANSWER],
      ['a throw', new Error('broken')],
    ])('%s for one automation stops no other, nor the sweep', async (_what, failure) => {
      seedAutomation(t.db, {
        id: 'b',
        projectId: 'p1',
        userId: 'alice',
        name: 'Other',
        permanentIssue: 4,
        createdAt: '2000-01-01T00:00:00.000Z',
      });
      const other = { title: 'Automation: Other', body: '', labels: [] };
      tracker.issues.set(4, { ...other, state: 'open' });
      tracker.issues.set(5, { ...other, title: 'X', state: 'closed' });
      tracker.subs.push([4, 5]);
      close(2, 3);
      await automationRepo.recordOccurrenceClaim('a', 'old', '2020-01-01T00:00:00.000Z');
      const failures: unknown[] = [];
      const warned = spyOn(log, 'warn').mockImplementation((_message: unknown, meta?: unknown) => {
        failures.push(Object(meta).automationId);
        return log;
      });
      tracker.listAnswers = [failure];
      await nextSweep();
      warned.mockRestore();
      const stillOpen = [1, 4].filter((number) => state(number) === 'open');
      expect(stillOpen).toHaveLength(1);
      expect(failures).toEqual([stillOpen[0] === 1 ? 'a' : 'b']);
      const claims = t.db.select().from(schema.automationOccurrenceClaims).all();
      expect(claims.map(({ nextRunAt }) => nextRunAt)).not.toContain('old');

      await nextSweep();
      expect([state(1), state(4)]).toEqual(['closed', 'closed']);
      expect(closes).toHaveLength(2);
    });

    test('its text says that funny closes it and opens it again', () => {
      const { body } = tracker.issues.get(1)!;
      expect(body).toContain('funny closes this issue when all its sub-issues are closed');
      expect(body).toContain('opens it again with the next finding');
    });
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
      dismissed: [{ id: id('a'), finding: 'a', reason: 'used by a script' }],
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
    expect(runner.starts[0]!.content).toContain('every backslash twice (`\\\\`)');
    await answer(BAD_ESCAPE);
    expect(asked[0]).toContain('not valid JSON');
    expect(asked[0]).toContain('every backslash twice (`\\\\`)');
    // The first end told again says nothing new.
    await onAutomationThreadTerminal('t-1', 'completed', deps);
    expect((await lastRun()).status).toBe('running');
    // The agent still works there.
    await workspacesSettled();
    expect(runner.removed).toEqual([]);

    await answer(reply({ issues: [issue('A', 'a')] }));
    expect(tracker.titles()).toEqual(['A']);
    await workspacesSettled();
    expect(runner.removed).toEqual(['/worktrees/t-1']);
    expect(await lastRun()).toMatchObject({ status: 'completed', summary: 'Issues opened: #2.' });
    expect(failuresShown()).toEqual([]);
  });

  test('an interrupted run its owner continues opens its issues once, in its worktree', async () => {
    await check('a');
    runner.finish('t-1', 'interrupted');
    await onAutomationThreadTerminal('t-1', 'interrupted', deps);
    await workspacesSettled();
    expect(await lastRun()).toMatchObject({ status: 'failed' });
    expect(runner.removed).toEqual([]);

    await answer(reply({ issues: [issue('A', 'a')] }));
    await onAutomationThreadTerminal('t-1', 'completed', deps);
    await workspacesSettled();
    expect(tracker.titles()).toEqual(['A']);
    expect(await lastRun()).toMatchObject({ status: 'completed', summary: 'Issues opened: #2.' });
    expect(runner.removed).toEqual(['/worktrees/t-1']);
  });

  test('an interrupted run continued after a later one opened its issues opens none', async () => {
    await check('a');
    runner.finish('t-1', 'interrupted');
    await onAutomationThreadTerminal('t-1', 'interrupted', deps);
    await check('a');
    await answer(reply({ issues: [issue('A', 'a')] }));

    seedMessage(t.db, {
      threadId: 't-1',
      role: 'assistant',
      content: reply({ issues: [issue('Again', 'a')] }),
    });
    await onAutomationThreadTerminal('t-1', 'completed', deps);
    expect(tracker.titles()).toEqual(['A']);
  });

  test('the worktree of an interrupted run nobody continued goes after three days', async () => {
    await check('a');
    runner.finish('t-1', 'interrupted');
    await onAutomationThreadTerminal('t-1', 'interrupted', deps);
    clock = new Date(clock.getTime() + 2 * 24 * 60 * 60_000);
    await sweep();
    expect(runner.removed).toEqual([]);
    clock = new Date(clock.getTime() + 2 * 24 * 60 * 60_000);
    await sweep();
    expect(runner.removed).toEqual(['/worktrees/t-1']);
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
    expect(runner.starts.at(-1)!.content).toContain('Propose at most 1');
    expect(runner.starts.at(-1)!.roleInputs['findings.md']).toBe(`[${id('c')}] c\n`);
  });

  test('at most 10 issues in one run; what is left out comes back', async () => {
    configure({ mode: 'separate' });
    const lines = Array.from({ length: 12 }, (_, i) => `f${i}`);
    await check(...lines);
    await answer(reply({ issues: lines.map((line) => issue(line, line)) }));
    expect(tracker.issues.size).toBe(10);
    expect((await lastRun()).summary).toContain('Findings left for a later run: 2.');
    await check(...lines);
    const given = runner.starts.at(-1)!.roleInputs['findings.md']!;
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

  describe('opening the issues of a failed run again', () => {
    const { retryIssues } = automationsPort;
    const settled = async () => {
      while ((await lastRun()).status === 'running') await Bun.sleep(1);
    };
    const forbidden: HostCallError = { kind: 'forbidden', message: 'no' };

    test('opens only what is still pending, and the run completes', async () => {
      configure({ mode: 'separate' });
      await check('a', 'b', 'c');
      // The first issue is opened and the second one is refused.
      tracker.afterCreate = () => (tracker.createFails = forbidden);
      await answer(
        reply({
          issues: [issue('A', 'a'), issue('B', 'b')],
          dismissed: [{ finding: id('c'), reason: 'fine' }],
        }),
      );
      const failed = await lastRun();
      expect(failed).toMatchObject({ status: 'failed', failure: 'issues', canRetryIssues: true });
      expect(tracker.titles()).toEqual(['A']);

      tracker.afterCreate = null;
      tracker.createFails = null;
      expect((await retryIssues('alice', failed.id)).isOk()).toBe(true);
      await settled();

      expect(tracker.titles()).toEqual(['A', 'B']);
      const done = await lastRun();
      expect(done).toMatchObject({ status: 'completed', summary: expect.stringContaining('#2') });
      expect(done.failure).toBeUndefined();
      expect(asked).toEqual([]);
      expect((await retryIssues('alice', failed.id)).isErr()).toBe(true);
    });

    test('is asked twice at once: each issue is opened once', async () => {
      configure({ mode: 'separate' });
      await check('a');
      tracker.createFails = forbidden;
      await answer(reply({ issues: [issue('A', 'a')] }));
      tracker.createFails = null;
      const { id: runId } = await lastRun();
      await Promise.all([retryIssues('alice', runId), retryIssues('alice', runId)]);
      await settled();
      expect(tracker.titles()).toEqual(['A']);
    });

    test('leaves the findings a later run was given to that run', async () => {
      configure({ mode: 'separate' });
      await check('a');
      tracker.createFails = forbidden;
      await answer(reply({ issues: [issue('A', 'a')] }));
      tracker.createFails = null;
      const failed = await lastRun();

      await check('a');
      const during = await retryIssues('alice', failed.id);
      expect(during._unsafeUnwrapErr().message).toContain('still in progress');
      runner.finish('t-2', 'failed');
      await onAutomationThreadTerminal('t-2', 'failed', deps);

      const again = (await runs()).find(({ id: runId }) => runId === failed.id)!;
      expect(again.canRetryIssues).toBeUndefined();
      const after = await retryIssues('alice', failed.id);
      expect(after._unsafeUnwrapErr().message).toContain('a later run has them');
      expect(tracker.titles()).toEqual([]);
    });

    test('fails again with the same way out when GitHub still refuses', async () => {
      configure({ mode: 'separate' });
      await check('a');
      tracker.createFails = forbidden;
      await answer(reply({ issues: [issue('A', 'a')] }));
      const { id: runId } = await lastRun();
      await retryIssues('alice', runId);
      await settled();
      expect(await lastRun()).toMatchObject({ failure: 'issues', canRetryIssues: true });
    });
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

  test('a sandbox is refused to a member who has none for the project', async () => {
    const refused = await automationsPort.update('alice', 'a', { runsIn: 'sandbox' });
    expect(refused._unsafeUnwrapErr()).toMatchObject({
      status: 400,
      message: expect.stringContaining('no sandbox for this project'),
    });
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
