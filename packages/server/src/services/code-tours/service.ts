/**
 * @domain subdomain: Code Tours
 * @domain subdomain-type: supporting
 * @domain type: service
 * @domain layer: application
 *
 * Persisted PR / Code Code Tours, one active codeTour per thread.
 * Both the browser (tRPC) and a thread's agent (`funny-tour` via runner
 * data operations) go through this service so validation, progress preservation,
 * timeline cards, and live WebSocket updates stay consistent.
 */

import {
  EMPTY_CODE_TOUR_PROGRESS,
  reconcileCodeTourProgress,
  codeTourDocumentSchema,
  codeTourNoteCount,
  codeTourProgressSchema,
  codeTourReferencedFiles,
  codeTourRiskCount,
  type CodeTourDocument,
  type CodeTourListItem,
  type CodeTourProgress,
  type CodeTourRecord,
  type CodeTourUpdatedEventData,
} from '@funny/shared/contracts/code-tour';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import type { CodeTourSummaryValue } from '@funny/shared/runner-data-operations';
import { and, desc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { codeTours, threads } from '../../db/schema.js';
import { authorizer } from '../../lib/server-authorizer.js';
import { relayToUser } from '../browser-events.js';
import { saveThreadEvent } from '../thread-event-repository.js';

export type CodeTourError =
  | { kind: 'not-found'; message: string }
  | { kind: 'invalid'; message: string }
  | { kind: 'storage'; message: string };

type CodeTourRow = typeof codeTours.$inferSelect;

interface ThreadAccessRow {
  id: string;
  userId: string;
  projectId: string | null;
  readOnly: number;
}

export interface CodeTourDeps {
  canViewThread: (userId: string, threadId: string) => Promise<boolean>;
  now: () => Date;
  emit: (userId: string, event: Parameters<typeof relayToUser>[1]) => void;
  recordEvent: typeof saveThreadEvent;
}

const defaultDeps: CodeTourDeps = {
  canViewThread: (userId, threadId) => authorizer.authorize(userId, 'thread', threadId, 'view'),
  now: () => new Date(),
  emit: (userId, event) => relayToUser(userId, event),
  recordEvent: saveThreadEvent,
};

const notFound = (message = 'Thread not found'): CodeTourError => ({
  kind: 'not-found',
  message,
});

const stored = <T>(work: Promise<T>) =>
  ResultAsync.fromPromise(work, (error): CodeTourError => ({
    kind: 'storage',
    message: errorMessage(error),
  }));

function parseRow(row: CodeTourRow): ResultAsync<CodeTourRecord, CodeTourError> {
  const doc = parseStoredJson(codeTourDocumentSchema, row.document, `codeTour ${row.id}`);
  if (!doc.ok) return errAsync({ kind: 'storage', message: doc.error });
  const progress = parseStoredJson(
    codeTourProgressSchema,
    row.progress,
    `codeTour progress ${row.id}`,
  );
  return okAsync({
    id: row.id,
    threadId: row.threadId,
    projectId: row.projectId ?? null,
    title: row.title,
    version: row.version,
    document: doc.value,
    progress: progress.ok ? progress.value : EMPTY_CODE_TOUR_PROGRESS,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

function loadThread(threadId: string): ResultAsync<ThreadAccessRow, CodeTourError> {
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
  deps: CodeTourDeps,
): ResultAsync<ThreadAccessRow, CodeTourError> {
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
): ResultAsync<ThreadAccessRow, CodeTourError> {
  return loadThread(threadId).andThen((thread) => {
    if (thread.userId !== userId) return errAsync<ThreadAccessRow, CodeTourError>(notFound());
    if (thread.readOnly === 1) {
      return errAsync<ThreadAccessRow, CodeTourError>({
        kind: 'invalid',
        message: 'CodeTours cannot be modified in a read-only thread.',
      });
    }
    return okAsync<ThreadAccessRow, CodeTourError>(thread);
  });
}

function emitUpdated(
  deps: CodeTourDeps,
  userId: string,
  threadId: string,
  record: CodeTourRecord | null,
): void {
  deps.emit(userId, {
    type: 'code_tour:updated',
    threadId,
    data: record
      ? { codeTourId: record.id, version: record.version, title: record.title }
      : { codeTourId: null },
  });
}

function emitTimelineCard(
  deps: CodeTourDeps,
  userId: string,
  record: CodeTourRecord,
): ResultAsync<CodeTourRecord, CodeTourError> {
  const { document, threadId, updatedAt } = record;
  const eventData: CodeTourUpdatedEventData = {
    codeTourId: record.id,
    title: record.title,
    version: record.version,
    stepCount: document.steps.length,
    riskCount: codeTourRiskCount(document),
    fileCount: codeTourReferencedFiles(document).length,
  };
  const eventId = crypto.randomUUID();
  return stored(deps.recordEvent(threadId, 'code_tour:updated', { ...eventData }, eventId)).map(
    () => {
      deps.emit(userId, {
        type: 'thread:event',
        threadId,
        data: {
          event: {
            id: eventId,
            threadId,
            type: 'code_tour:updated',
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
  existing: CodeTourRow | undefined,
  document: CodeTourDocument,
): CodeTourProgress {
  if (!existing) return EMPTY_CODE_TOUR_PROGRESS;
  const prev = parseStoredJson(
    codeTourProgressSchema,
    existing.progress,
    `codeTour progress ${existing.id}`,
  );
  return prev.ok ? reconcileCodeTourProgress(document, prev.value) : EMPTY_CODE_TOUR_PROGRESS;
}

async function writeCodeTourRow(
  existing: CodeTourRow | undefined,
  userId: string,
  record: CodeTourRecord,
): Promise<void> {
  if (existing) {
    await db
      .update(codeTours)
      .set({
        title: record.title,
        version: record.version,
        document: JSON.stringify(record.document),
        progress: JSON.stringify(record.progress),
        updatedAt: record.updatedAt,
      })
      .where(eq(codeTours.id, existing.id));
    return;
  }
  await db.insert(codeTours).values({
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

function toListItem(record: CodeTourRecord): CodeTourListItem {
  const { document: doc, progress } = record;
  return {
    id: record.id,
    threadId: record.threadId,
    projectId: record.projectId,
    title: record.title,
    version: record.version,
    baseBranch: doc.baseBranch,
    headBranch: doc.headBranch,
    prNumber: doc.prNumber,
    stepCount: doc.steps.length,
    reviewedStepCount: progress.checkedStepIds.length,
    fileCount: codeTourReferencedFiles(doc).length,
    reviewedFileCount: progress.checkedFiles.length,
    riskCount: codeTourRiskCount(doc),
    noteCount: codeTourNoteCount(doc),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function createCodeTourService(overrides: Partial<CodeTourDeps> = {}) {
  const deps: CodeTourDeps = { ...defaultDeps, ...overrides };

  function listForUser(
    userId: string,
    projectId?: string,
  ): ResultAsync<CodeTourListItem[], CodeTourError> {
    const whereClause = projectId
      ? and(eq(codeTours.userId, userId), eq(codeTours.projectId, projectId))
      : eq(codeTours.userId, userId);
    return stored(
      db.select().from(codeTours).where(whereClause).orderBy(desc(codeTours.updatedAt)),
    ).andThen((rows) => {
      const items: CodeTourListItem[] = [];
      for (const row of rows) {
        const doc = parseStoredJson(codeTourDocumentSchema, row.document, `codeTour ${row.id}`);
        if (!doc.ok) continue;
        const progress = parseStoredJson(
          codeTourProgressSchema,
          row.progress,
          `codeTour progress ${row.id}`,
        );
        items.push(
          toListItem({
            id: row.id,
            threadId: row.threadId,
            projectId: row.projectId ?? null,
            title: row.title,
            version: row.version,
            document: doc.value,
            progress: progress.ok ? progress.value : EMPTY_CODE_TOUR_PROGRESS,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          }),
        );
      }
      return okAsync(items);
    });
  }

  function getForThread(
    userId: string,
    threadId: string,
  ): ResultAsync<CodeTourRecord | null, CodeTourError> {
    return requireViewAccess(userId, threadId, deps).andThen(() =>
      stored(db.select().from(codeTours).where(eq(codeTours.threadId, threadId))).andThen(
        ([row]) => (row ? parseRow(row) : okAsync(null)),
      ),
    );
  }

  function upsertForThread(
    userId: string,
    threadId: string,
    documentInput: CodeTourDocument,
    options: { emitTimelineEvent?: boolean } = {},
  ): ResultAsync<CodeTourRecord, CodeTourError> {
    const parsedDoc = codeTourDocumentSchema.safeParse(documentInput);
    if (!parsedDoc.success) {
      return errAsync({
        kind: 'invalid',
        message: parsedDoc.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      });
    }
    const document = parsedDoc.data;

    return requireWriteAccess(userId, threadId).andThen((thread) =>
      stored(db.select().from(codeTours).where(eq(codeTours.threadId, threadId))).andThen(
        ([existing]) => {
          const nowIso = deps.now().toISOString();
          const record: CodeTourRecord = {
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

          return stored(writeCodeTourRow(existing, thread.userId, record)).andThen(() => {
            emitUpdated(deps, thread.userId, threadId, record);
            return options.emitTimelineEvent
              ? emitTimelineCard(deps, thread.userId, record)
              : okAsync(record);
          });
        },
      ),
    );
  }

  function updateProgress(
    userId: string,
    threadId: string,
    progressInput: CodeTourProgress,
  ): ResultAsync<CodeTourRecord, CodeTourError> {
    const parsedProgress = codeTourProgressSchema.safeParse(progressInput);
    if (!parsedProgress.success) {
      return errAsync({
        kind: 'invalid',
        message: parsedProgress.error.issues.map((i) => i.message).join('; '),
      });
    }

    return requireViewAccess(userId, threadId, deps).andThen((thread) =>
      stored(db.select().from(codeTours).where(eq(codeTours.threadId, threadId))).andThen(
        ([existing]) => {
          if (!existing) return errAsync(notFound('CodeTour not found'));
          return parseRow(existing).andThen((current) => {
            const nextProgress = reconcileCodeTourProgress(current.document, parsedProgress.data);
            const nowIso = deps.now().toISOString();
            return stored(
              db
                .update(codeTours)
                .set({
                  progress: JSON.stringify(nextProgress),
                  updatedAt: nowIso,
                })
                .where(eq(codeTours.id, existing.id)),
            ).map(() => {
              const updated: CodeTourRecord = {
                ...current,
                progress: nextProgress,
                updatedAt: nowIso,
              };
              emitUpdated(deps, thread.userId, threadId, updated);
              return updated;
            });
          });
        },
      ),
    );
  }

  function deleteForThread(userId: string, threadId: string): ResultAsync<void, CodeTourError> {
    return requireWriteAccess(userId, threadId).andThen((thread) =>
      stored(db.delete(codeTours).where(eq(codeTours.threadId, threadId))).map(() => {
        emitUpdated(deps, thread.userId, threadId, null);
      }),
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
    CodeTourError
  > {
    if (!runnerOwnerId) return errAsync(notFound());
    const parsed = parseStoredJson(codeTourDocumentSchema, documentJson, 'codeTour input');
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
      riskCount: codeTourRiskCount(record.document),
      fileCount: codeTourReferencedFiles(record.document).length,
    }));
  }

  function getFromAgent(
    runnerOwnerId: string | null,
    threadId: string,
  ): ResultAsync<CodeTourSummaryValue | null, CodeTourError> {
    if (!runnerOwnerId) return errAsync(notFound());
    return getForThread(runnerOwnerId, threadId).map((record) =>
      record
        ? {
            id: record.id,
            title: record.title,
            version: record.version,
            stepCount: record.document.steps.length,
            riskCount: codeTourRiskCount(record.document),
            fileCount: codeTourReferencedFiles(record.document).length,
            checkedStepCount: record.progress.checkedStepIds.length,
            checkedFileCount: record.progress.checkedFiles.length,
          }
        : null,
    );
  }

  return {
    listForUser,
    getForThread,
    upsertForThread,
    updateProgress,
    deleteForThread,
    upsertFromAgent,
    getFromAgent,
  };
}

export const codeTourService = createCodeTourService();
