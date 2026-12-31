/** Automation run completion from the persisted terminal thread status. */
import { describe, test, expect, beforeAll, beforeEach } from 'bun:test';

import { eq } from 'drizzle-orm';

import * as schema from '../../db/schema.js';
import { onAutomationThreadTerminal } from '../../services/automation-runs.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedAutomation, seedMessage, seedProject, seedThread } from '../helpers/test-db.js';

describe('onAutomationThreadTerminal', () => {
  let t: TestApp;
  const run = (id: string) => {
    const row = t.db
      .select()
      .from(schema.automationRuns)
      .where(eq(schema.automationRuns.id, id))
      .get();
    if (!row) throw new Error(`no automation run ${id}`);
    return row;
  };
  const thread = (id: string) => {
    const row = t.db.select().from(schema.threads).where(eq(schema.threads.id, id)).get();
    if (!row) throw new Error(`no thread ${id}`);
    return row;
  };

  function seedRun(id: string, threadId: string, status = 'running', startedAt?: string) {
    seedThread(t.db, { id: threadId, projectId: 'p1', userId: 'alice' });
    t.db
      .insert(schema.automationRuns)
      .values({
        id,
        automationId: 'a',
        threadId,
        status,
        startedAt: startedAt ?? new Date().toISOString(),
      })
      .run();
  }

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    seedProject(t.db, { id: 'p1', userId: 'alice', path: '/repo' });
    seedAutomation(t.db, { id: 'a', projectId: 'p1', userId: 'alice' });
  });

  test('completed → completed with findings and a summary from the last reply, pending review', async () => {
    seedRun('r1', 't1');
    seedMessage(t.db, {
      threadId: 't1',
      role: 'assistant',
      content: 'first',
      timestamp: '2026-01-01T00:00:00Z',
    });
    seedMessage(t.db, {
      id: 'm2',
      threadId: 't1',
      role: 'assistant',
      content: 'Found 2 issues',
      timestamp: '2026-01-01T00:01:00Z',
    });

    await onAutomationThreadTerminal('t1', 'completed');

    expect(run('r1')).toMatchObject({
      status: 'completed',
      hasFindings: 1,
      summary: 'Found 2 issues',
      triageStatus: 'pending',
    });
    expect(run('r1').completedAt).not.toBeNull();
  });

  test.each(['failed', 'stopped', 'interrupted'])(
    '%s → failed and still visible',
    async (status) => {
      seedRun('r1', 't1');

      await onAutomationThreadTerminal('t1', status);

      expect(run('r1')).toMatchObject({
        status: 'failed',
        hasFindings: 0,
        triageStatus: 'pending',
      });
    },
  );

  test.each([
    ['failed', 'agent'],
    ['stopped', 'agent'],
    ['interrupted', 'interrupted'],
  ])('a thread that ended %s stores the cause %s', async (status, cause) => {
    seedRun('r1', 't1');
    await onAutomationThreadTerminal('t1', status);
    expect(run('r1').failureCause).toBe(cause);
  });

  test('a worktree that could not be prepared is the cause, with its reason', async () => {
    seedRun('r1', 't1');
    t.db
      .insert(schema.threadEvents)
      .values({
        id: 'e1',
        threadId: 't1',
        eventType: 'worktree:created',
        data: JSON.stringify({ ok: false, error: 'the repository could not be fetched: timeout' }),
        createdAt: new Date().toISOString(),
      })
      .run();

    await onAutomationThreadTerminal('t1', 'failed');

    expect(run('r1')).toMatchObject({
      status: 'failed',
      failureCause: 'workspace',
      summary: 'Its workspace could not be prepared: the repository could not be fetched: timeout',
    });
  });

  test('an interrupted run completes when its owner continues the thread', async () => {
    seedRun('r1', 't1');
    await onAutomationThreadTerminal('t1', 'interrupted');
    expect(run('r1')).toMatchObject({ status: 'failed', interruptedAt: expect.any(String) });
    expect(run('r1').summary).toContain('Continue its thread');
    seedMessage(t.db, { threadId: 't1', role: 'assistant', content: 'Done after all' });

    await onAutomationThreadTerminal('t1', 'completed');

    expect(run('r1')).toMatchObject({
      status: 'completed',
      summary: 'Done after all',
      interruptedAt: null,
      failureCause: null,
    });
  });

  test.each(['failed', 'stopped'])('a run that ended %s does not go on', async (status) => {
    seedRun('r1', 't1');
    await onAutomationThreadTerminal('t1', status);

    await onAutomationThreadTerminal('t1', 'completed');

    expect(run('r1').status).toBe('failed');
  });

  test('a second terminal update is a no-op', async () => {
    seedRun('r1', 't1');
    await onAutomationThreadTerminal('t1', 'completed');
    const first = run('r1');

    await onAutomationThreadTerminal('t1', 'failed');

    expect(run('r1')).toEqual(first);
  });

  test('two terminal events at once finish the run once', async () => {
    seedRun('r1', 't1');

    await Promise.all([
      onAutomationThreadTerminal('t1', 'completed'),
      onAutomationThreadTerminal('t1', 'failed'),
    ]);

    // The first write wins; before the compare-and-set the second overwrote it.
    expect(run('r1').status).toBe('completed');
  });

  test('a thread that is not an automation run is ignored', async () => {
    seedThread(t.db, { id: 'plain', projectId: 'p1', userId: 'alice' });

    await onAutomationThreadTerminal('plain', 'completed');

    expect(t.db.select().from(schema.automationRuns).all()).toEqual([]);
  });

  test('threads of finished runs beyond maxRunHistory are archived', async () => {
    t.db.update(schema.automations).set({ maxRunHistory: 2 }).run();
    seedRun('r-old', 't-old', 'completed', '2026-01-01T00:00:00Z');
    seedRun('r-mid', 't-mid', 'completed', '2026-01-02T00:00:00Z');
    seedRun('r-new', 't-new', 'running', '2026-01-03T00:00:00Z');

    await onAutomationThreadTerminal('t-new', 'completed');

    expect(thread('t-old').archived).toBe(1);
    expect(thread('t-mid').archived).toBe(0);
    expect(thread('t-new').archived).toBe(0);
  });
});
