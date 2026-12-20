import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import type { WalkthroughDocument } from '@funny/shared/contracts/walkthrough';
import { eq } from 'drizzle-orm';

import { closeDatabase, db, initDatabase } from '../../db/index.js';
import { autoMigrate } from '../../db/migrate.js';
import { reviewWalkthroughs, threads } from '../../db/schema.js';
import { createWalkthroughService } from '../../services/walkthroughs/service.js';

const OWNER = 'user-walkthrough-owner';
const OTHER = 'user-walkthrough-other';
const THREAD_ID = 'thread-walkthrough-1';
const RO_THREAD_ID = 'thread-walkthrough-ro';

const sampleDoc: WalkthroughDocument = {
  title: 'Auth refactor review',
  summary: 'Splits token verification from session loading.',
  risks: [],
  steps: [
    {
      id: 'step-1',
      title: 'Token parser',
      summary: 'Validates JWT signature.',
      refs: [{ path: 'src/auth/token.ts', startLine: 10, endLine: 40 }],
    },
    {
      id: 'step-2',
      title: 'Middleware wiring',
      summary: 'Connects parser to Hono middleware.',
      refs: [{ path: 'src/middleware/auth.ts', startLine: 5 }],
    },
  ],
};

describe('walkthroughService', () => {
  const emitted: Array<{ userId: string; type: string }> = [];
  const recordedEvents: Array<{ threadId: string; eventType: string }> = [];
  const svc = createWalkthroughService({
    canViewThread: async () => false,
    emit: (userId, event) => {
      emitted.push({ userId, type: event.type });
    },
    recordEvent: async (threadId, eventType) => {
      recordedEvents.push({ threadId, eventType });
    },
  });

  beforeAll(async () => {
    await initDatabase({ sqlitePath: ':memory:' });
    await autoMigrate();
    const now = new Date().toISOString();
    await db
      .insert(threads)
      .values([
        {
          id: THREAD_ID,
          projectId: null,
          userId: OWNER,
          title: 'Walkthrough test thread',
          mode: 'local',
          status: 'idle',
          readOnly: 0,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: RO_THREAD_ID,
          projectId: null,
          userId: OWNER,
          title: 'Read-only thread',
          mode: 'local',
          status: 'idle',
          readOnly: 1,
          createdAt: now,
          updatedAt: now,
        },
      ])
      .onConflictDoNothing();
  });

  beforeEach(async () => {
    emitted.length = 0;
    recordedEvents.length = 0;
    await db.delete(reviewWalkthroughs).where(eq(reviewWalkthroughs.threadId, THREAD_ID));
  });

  afterAll(async () => {
    await db.delete(threads).where(eq(threads.id, THREAD_ID));
    await db.delete(threads).where(eq(threads.id, RO_THREAD_ID));
    await closeDatabase?.();
  });

  test('upserts, bumps version, and reconciles progress across regenerations', async () => {
    const created = await svc.upsertForThread(OWNER, THREAD_ID, sampleDoc, {
      emitTimelineEvent: true,
    });
    expect(created.isOk()).toBe(true);
    const v1 = created._unsafeUnwrap();
    expect(v1.version).toBe(1);
    expect(emitted.map((e) => e.type)).toEqual(['walkthrough:updated', 'thread:event']);
    expect(recordedEvents).toEqual([{ threadId: THREAD_ID, eventType: 'walkthrough:updated' }]);

    const prog = await svc.updateProgress(OWNER, THREAD_ID, {
      checkedStepIds: ['step-1', 'step-2'],
      checkedFiles: ['src/auth/token.ts', 'src/middleware/auth.ts'],
    });
    expect(prog.isOk()).toBe(true);

    // Regenerate dropping step-2: step-1 progress should survive
    const updated = await svc.upsertForThread(OWNER, THREAD_ID, {
      ...sampleDoc,
      title: 'Auth refactor review v2',
      steps: [sampleDoc.steps[0]!],
    });
    expect(updated.isOk()).toBe(true);
    const v2 = updated._unsafeUnwrap();
    expect(v2.version).toBe(2);
    expect(v2.progress.checkedStepIds).toEqual(['step-1']);
    expect(v2.progress.checkedFiles).toEqual(['src/auth/token.ts']);
  });

  test('enforces ownership and read-only restrictions', async () => {
    await svc.upsertForThread(OWNER, THREAD_ID, sampleDoc);

    const otherRead = await svc.getForThread(OTHER, THREAD_ID);
    expect(otherRead.isErr()).toBe(true);
    expect(otherRead._unsafeUnwrapErr().kind).toBe('not-found');

    const roWrite = await svc.upsertForThread(OWNER, RO_THREAD_ID, sampleDoc);
    expect(roWrite.isErr()).toBe(true);
    expect(roWrite._unsafeUnwrapErr().kind).toBe('invalid');
  });

  test('supports agent save/show and deletion', async () => {
    const saved = await svc.upsertFromAgent(OWNER, THREAD_ID, JSON.stringify(sampleDoc));
    expect(saved.isOk()).toBe(true);
    expect(saved._unsafeUnwrap()).toMatchObject({
      title: 'Auth refactor review',
      version: 1,
      stepCount: 2,
      fileCount: 2,
      riskCount: 0,
    });

    const summary = await svc.getFromAgent(OWNER, THREAD_ID);
    expect(summary.isOk()).toBe(true);
    expect(summary._unsafeUnwrap()?.stepCount).toBe(2);

    const deleted = await svc.deleteForThread(OWNER, THREAD_ID);
    expect(deleted.isOk()).toBe(true);

    const after = await svc.getForThread(OWNER, THREAD_ID);
    expect(after._unsafeUnwrap()).toBeNull();
  });
});
