import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import type { CodeTourDocument } from '@funny/shared/contracts/code-tour';
import { eq } from 'drizzle-orm';
import { ok } from 'neverthrow';

import { closeDatabase, db, initDatabase } from '../../db/index.js';
import { autoMigrate } from '../../db/migrate.js';
import { codeTours, projects, threads } from '../../db/schema.js';
import { generateCodeTourThread } from '../../services/code-tours/generate.js';
import { createCodeTourService } from '../../services/code-tours/service.js';

const OWNER = 'user-code-tour-owner';
const OTHER = 'user-code-tour-other';
const THREAD_ID = 'thread-code-tour-1';
const RO_THREAD_ID = 'thread-code-tour-ro';

const sampleDoc: CodeTourDocument = {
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

describe('codeTourService', () => {
  const emitted: Array<{ userId: string; type: string }> = [];
  const recordedEvents: Array<{ threadId: string; eventType: string }> = [];
  const svc = createCodeTourService({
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
          title: 'CodeTour test thread',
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
    await db.delete(codeTours).where(eq(codeTours.threadId, THREAD_ID));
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
    expect(emitted.map((e) => e.type)).toEqual(['code_tour:updated', 'thread:event']);
    expect(recordedEvents).toEqual([{ threadId: THREAD_ID, eventType: 'code_tour:updated' }]);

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

  test('generateCodeTourThread spawns a dedicated thread targeting the source thread', async () => {
    const projectId = 'proj-code-tour-gen';
    const srcThreadId = 'thread-code-tour-src';
    const now = new Date().toISOString();
    await db
      .insert(projects)
      .values({ id: projectId, name: 'TourProj', path: '/tmp/tour', userId: OWNER, createdAt: now })
      .onConflictDoNothing();
    await db
      .insert(threads)
      .values({
        id: srcThreadId,
        projectId,
        userId: OWNER,
        title: 'Feature work',
        mode: 'worktree',
        branch: 'feat/tour',
        baseBranch: 'master',
        worktreePath: '/tmp/tour-wt',
        status: 'idle',
        readOnly: 0,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    let capturedPrompt = '';
    const fakePorts = { requests: {} as never };
    const result = await generateCodeTourThread(
      OWNER,
      { threadId: srcThreadId },
      fakePorts,
      async (input) => {
        capturedPrompt = String(input.body.prompt ?? '');
        return ok({ thread: {}, threadId: 'gen-thread-1', runnerId: 'r1' });
      },
    );

    expect(result.isOk()).toBe(true);
    expect(result._unsafeUnwrap()).toEqual({ generatorThreadId: 'gen-thread-1' });
    expect(capturedPrompt).toContain(`--thread ${srcThreadId}`);
    expect(capturedPrompt).toContain('/tmp/tour-wt');

    await db.delete(threads).where(eq(threads.id, srcThreadId));
    await db.delete(projects).where(eq(projects.id, projectId));
  });
});
