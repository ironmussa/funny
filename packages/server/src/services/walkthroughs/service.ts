/**
 * @domain subdomain: Review Walkthroughs
 * @domain subdomain-type: supporting
 * @domain type: service
 * @domain layer: application
 *
 * Persisted PR / Code Review Walkthroughs, one active walkthrough per thread.
 * Both the browser (tRPC) and a thread's agent (`funny-walkthrough` via runner
 * data operations) go through this service so validation, progress preservation,
 * timeline cards, and live WebSocket updates stay consistent.
 */

import {
  EMPTY_WALKTHROUGH_PROGRESS,
  reconcileWalkthroughProgress,
  walkthroughDocumentSchema,
  walkthroughProgressSchema,
  walkthroughReferencedFiles,
  walkthroughRiskCount,
  type WalkthroughDocument,
  type WalkthroughProgress,
  type WalkthroughRecord,
  type WalkthroughUpdatedEventData,
} from '@funny/shared/contracts/walkthrough';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import type { WalkthroughSummaryValue } from '@funny/shared/runner-data-operations';
import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { reviewWalkthroughs, threads } from '../../db/schema.js';
import { authorizer } from '../../lib/server-authorizer.js';
import { relayToUser } from '../browser-events.js';
import { saveThreadEvent } from '../thread-event-repository.js';

export type WalkthroughError =
  | { kind: 'not-found'; message: string }
  | { kind: 'invalid'; message: string }
  | { kind: 'storage'; message: string };

type WalkthroughRow = typeof reviewWalkthroughs.$inferSelect;

interface ThreadAccessRow {
  id: string;
  userId: string;
  projectId: string | null;
  readOnly: number;
}

export interface WalkthroughDeps {
  canViewThread: (userId: string, threadId: string) => Promise<boolean>;
  now: () => Date;
  emit: (userId: string, event: Parameters<typeof relayToUser>[1]) => void;
  recordEvent: typeof saveThreadEvent;
}

const defaultDeps: WalkthroughDeps = {
  canViewThread: (userId, threadId) => authorizer.authorize(userId, 'thread', threadId, 'view'),
  now: () => new Date(),
  emit: (userId, event) => relayToUser(userId, event),
  recordEvent: saveThreadEvent,
};

const notFound = (message = 'Thread not found'): WalkthroughError => ({
  kind: 'not-found',
  message,
});

const stored = <T>(work: Promise<T>) =>
  ResultAsync.fromPromise(work, (error): WalkthroughError => ({
    kind: 'storage',
    message: errorMessage(error),
  }));

function parseRow(row: WalkthroughRow): ResultAsync<WalkthroughRecord, WalkthroughError> {
  const doc = parseStoredJson(walkthroughDocumentSchema, row.document, `walkthrough ${row.id}`);
  if (!doc.ok) return errAsync({ kind: 'storage', message: doc.error });
  const progress = parseStoredJson(
    walkthroughProgressSchema,
    row.progress,
    `walkthrough progress ${row.id}`,
  );
  return okAsync({
    id: row.id,
    threadId: row.threadId,
    projectId: row.projectId ?? null,
    title: row.title,
    version: row.version,
    document: doc.value,
    progress: progress.ok ? progress.value : EMPTY_WALKTHROUGH_PROGRESS,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

function loadThread(threadId: string): ResultAsync<ThreadAccessRow, WalkthroughError> {
  return stored(
    db
      .select({
        id: threads.id,
        userId: threads.userId,
        projectId: threads.projectId,
        readOnly: threads.readOnly,
      })
      .from(threads)
      .where(eq(threads.id, threadId)),
  ).andThen(([row]) => (row ? okAsync(row) : errAsync(notFound())));
}

function requireViewAccess(
  userId: string,
  threadId: string,
  deps: WalkthroughDeps,
): ResultAsync<ThreadAccessRow, WalkthroughError> {
  return loadThread(threadId).andThen((thread) => {
    if (thread.userId === userId) return okAsync(thread);
    return stored(deps.canViewThread(userId, threadId)).andThen((allowed) =>
      allowed ? okAsync(thread) : errAsync(notFound()),
    );
  });
}

function requireWriteAccess(
  userId: string,
  threadId: string,
): ResultAsync<ThreadAccessRow, WalkthroughError> {
  return loadThread(threadId).andThen((thread) => {
    if (thread.userId !== userId) return errAsync<ThreadAccessRow, WalkthroughError>(notFound());
    if (thread.readOnly === 1) {
      return errAsync<ThreadAccessRow, WalkthroughError>({
        kind: 'invalid',
        message: 'Walkthroughs cannot be modified in a read-only thread.',
      });
    }
    return okAsync<ThreadAccessRow, WalkthroughError>(thread);
  });
}

function emitUpdated(
  deps: WalkthroughDeps,
  userId: string,
  threadId: string,
  record: WalkthroughRecord | null,
): void {
  deps.emit(userId, {
    type: 'walkthrough:updated',
    threadId,
    data: record
      ? { walkthroughId: record.id, version: record.version, title: record.title }
      : { walkthroughId: null },
  });
}

function emitTimelineCard(
  deps: WalkthroughDeps,
  userId: string,
  record: WalkthroughRecord,
): ResultAsync<WalkthroughRecord, WalkthroughError> {
  const { document, threadId, updatedAt } = record;
  const eventData: WalkthroughUpdatedEventData = {
    walkthroughId: record.id,
    title: record.title,
    version: record.version,
    stepCount: document.steps.length,
    riskCount: walkthroughRiskCount(document),
    fileCount: walkthroughReferencedFiles(document).length,
  };
  const eventId = crypto.randomUUID();
  return stored(deps.recordEvent(threadId, 'walkthrough:updated', { ...eventData }, eventId)).map(
    () => {
      deps.emit(userId, {
        type: 'thread:event',
        threadId,
        data: {
          event: {
            id: eventId,
            threadId,
            type: 'walkthrough:updated',
            data: JSON.stringify(eventData),
            createdAt: updatedAt,
          },
        },
      });
      return record;
    },
  );
}

function nextProgressForDocument(
  existing: WalkthroughRow | undefined,
  document: WalkthroughDocument,
): WalkthroughProgress {
  if (!existing) return EMPTY_WALKTHROUGH_PROGRESS;
  const prev = parseStoredJson(
    walkthroughProgressSchema,
    existing.progress,
    `walkthrough progress ${existing.id}`,
  );
  return prev.ok ? reconcileWalkthroughProgress(document, prev.value) : EMPTY_WALKTHROUGH_PROGRESS;
}

async function writeWalkthroughRow(
  existing: WalkthroughRow | undefined,
  userId: string,
  record: WalkthroughRecord,
): Promise<void> {
  if (existing) {
    await db
      .update(reviewWalkthroughs)
      .set({
        title: record.title,
        version: record.version,
        document: JSON.stringify(record.document),
        progress: JSON.stringify(record.progress),
        updatedAt: record.updatedAt,
      })
      .where(eq(reviewWalkthroughs.id, existing.id));
    return;
  }
  await db.insert(reviewWalkthroughs).values({
    id: record.id,
    threadId: record.threadId,
    projectId: record.projectId,
    userId,
    title: record.title,
    version: record.version,
    document: JSON.stringify(record.document),
    progress: JSON.stringify(record.progress),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

export function createWalkthroughService(overrides: Partial<WalkthroughDeps> = {}) {
  const deps: WalkthroughDeps = { ...defaultDeps, ...overrides };

  function getForThread(
    userId: string,
    threadId: string,
  ): ResultAsync<WalkthroughRecord | null, WalkthroughError> {
    return requireViewAccess(userId, threadId, deps).andThen(() =>
      stored(
        db.select().from(reviewWalkthroughs).where(eq(reviewWalkthroughs.threadId, threadId)),
      ).andThen(([row]) => (row ? parseRow(row) : okAsync(null))),
    );
  }

  function upsertForThread(
    userId: string,
    threadId: string,
    documentInput: WalkthroughDocument,
    options: { emitTimelineEvent?: boolean } = {},
  ): ResultAsync<WalkthroughRecord, WalkthroughError> {
    const parsedDoc = walkthroughDocumentSchema.safeParse(documentInput);
    if (!parsedDoc.success) {
      return errAsync({
        kind: 'invalid',
        message: parsedDoc.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      });
    }
    const document = parsedDoc.data;

    return requireWriteAccess(userId, threadId).andThen((thread) =>
      stored(
        db.select().from(reviewWalkthroughs).where(eq(reviewWalkthroughs.threadId, threadId)),
      ).andThen(([existing]) => {
        const nowIso = deps.now().toISOString();
        const record: WalkthroughRecord = {
          id: existing?.id ?? nanoid(),
          threadId,
          projectId: thread.projectId ?? null,
          title: document.title,
          version: existing ? existing.version + 1 : 1,
          document,
          progress: nextProgressForDocument(existing, document),
          createdAt: existing?.createdAt ?? nowIso,
          updatedAt: nowIso,
        };

        return stored(writeWalkthroughRow(existing, thread.userId, record)).andThen(() => {
          emitUpdated(deps, thread.userId, threadId, record);
          return options.emitTimelineEvent
            ? emitTimelineCard(deps, thread.userId, record)
            : okAsync(record);
        });
      }),
    );
  }

  function updateProgress(
    userId: string,
    threadId: string,
    progressInput: WalkthroughProgress,
  ): ResultAsync<WalkthroughRecord, WalkthroughError> {
    const parsedProgress = walkthroughProgressSchema.safeParse(progressInput);
    if (!parsedProgress.success) {
      return errAsync({
        kind: 'invalid',
        message: parsedProgress.error.issues.map((i) => i.message).join('; '),
      });
    }

    return requireViewAccess(userId, threadId, deps).andThen((thread) =>
      stored(
        db.select().from(reviewWalkthroughs).where(eq(reviewWalkthroughs.threadId, threadId)),
      ).andThen(([existing]) => {
        if (!existing) return errAsync(notFound('Walkthrough not found'));
        return parseRow(existing).andThen((current) => {
          const nextProgress = reconcileWalkthroughProgress(current.document, parsedProgress.data);
          const nowIso = deps.now().toISOString();
          return stored(
            db
              .update(reviewWalkthroughs)
              .set({
                progress: JSON.stringify(nextProgress),
                updatedAt: nowIso,
              })
              .where(eq(reviewWalkthroughs.id, existing.id)),
          ).map(() => {
            const updated: WalkthroughRecord = {
              ...current,
              progress: nextProgress,
              updatedAt: nowIso,
            };
            emitUpdated(deps, thread.userId, threadId, updated);
            return updated;
          });
        });
      }),
    );
  }

  function deleteForThread(userId: string, threadId: string): ResultAsync<void, WalkthroughError> {
    return requireWriteAccess(userId, threadId).andThen((thread) =>
      stored(db.delete(reviewWalkthroughs).where(eq(reviewWalkthroughs.threadId, threadId))).map(
        () => {
          emitUpdated(deps, thread.userId, threadId, null);
        },
      ),
    );
  }

  /** Agent entry point: parses JSON string and upserts with a timeline card. */
  function upsertFromAgent(
    runnerOwnerId: string | null,
    threadId: string,
    documentJson: string,
  ): ResultAsync<
    {
      id: string;
      title: string;
      version: number;
      stepCount: number;
      riskCount: number;
      fileCount: number;
    },
    WalkthroughError
  > {
    if (!runnerOwnerId) return errAsync(notFound());
    const parsed = parseStoredJson(walkthroughDocumentSchema, documentJson, 'walkthrough input');
    if (!parsed.ok) {
      return errAsync({ kind: 'invalid', message: parsed.error });
    }
    return upsertForThread(runnerOwnerId, threadId, parsed.value, {
      emitTimelineEvent: true,
    }).map((record) => ({
      id: record.id,
      title: record.title,
      version: record.version,
      stepCount: record.document.steps.length,
      riskCount: walkthroughRiskCount(record.document),
      fileCount: walkthroughReferencedFiles(record.document).length,
    }));
  }

  function getFromAgent(
    runnerOwnerId: string | null,
    threadId: string,
  ): ResultAsync<WalkthroughSummaryValue | null, WalkthroughError> {
    if (!runnerOwnerId) return errAsync(notFound());
    return getForThread(runnerOwnerId, threadId).map((record) =>
      record
        ? {
            id: record.id,
            title: record.title,
            version: record.version,
            stepCount: record.document.steps.length,
            riskCount: walkthroughRiskCount(record.document),
            fileCount: walkthroughReferencedFiles(record.document).length,
            checkedStepCount: record.progress.checkedStepIds.length,
            checkedFileCount: record.progress.checkedFiles.length,
          }
        : null,
    );
  }

  return {
    getForThread,
    upsertForThread,
    updateProgress,
    deleteForThread,
    upsertFromAgent,
    getFromAgent,
  };
}

export const walkthroughService = createWalkthroughService();
