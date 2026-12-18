/**
 * Boards (openspec board-artifacts): an artifact of type `board` whose content
 * is a Whiteboard document, drawn by a thread's agent and read by whoever can
 * view that thread.
 *
 * - Written only for a thread, as its owner, and only to a board of that same
 *   thread (the agent path in `agent.ts` decides who the caller is).
 * - Every accepted edit is the next version, written by compare-and-set on
 *   `version`; a lost race re-applies the edit once to the new current version
 *   (design D4).
 * - Read by the owner always, and by anyone who can view the board's thread
 *   while that thread exists; anyone else gets not-found (design D5).
 */

import type { Applied } from '@dev.fast/whiteboard-document';
import {
  BOARD_MAX_TITLE_LENGTH,
  BOARD_MAX_VERSIONS,
  type BoardArtifact,
} from '@funny/shared/contracts/artifacts';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { artifacts } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { canUserViewThread } from '../thread-access-check.js';
import {
  applyBoardEdit,
  initialBoardDocument,
  storedBoardDocument,
  type BoardDocument,
  type BoardEdit,
} from './board-document.js';
import type { ArtifactError } from './service.js';

type ArtifactRow = typeof artifacts.$inferSelect;

const NS = 'board-artifacts';

/** Where a board's news goes: the thread's timeline and its open viewers. */
export interface BoardEvents {
  created(board: BoardArtifact, ownerId: string): Promise<void>;
  updated(board: BoardArtifact, ownerId: string): void;
}

export interface BoardDeps {
  canViewThread: (userId: string, threadId: string) => Promise<boolean>;
  now: () => Date;
  events: BoardEvents;
}

const notFound = (): ArtifactError => ({ kind: 'not-found', message: 'Board not found' });
const stored = <T>(work: Promise<T>) =>
  ResultAsync.fromPromise(work, (error): ArtifactError => ({
    kind: 'storage',
    message: errorMessage(error),
  }));

const storedEdit = z
  .object({
    type: z.string(),
    targetId: z.string(),
    blockId: z.string(),
    kind: z.string(),
    unit: z.string().optional(),
    linkId: z.string().optional(),
    fields: z.array(z.string()).optional(),
    units: z.array(z.string()).optional(),
  })
  .passthrough();

interface StoredBoard {
  board: BoardArtifact;
  document: BoardDocument;
}

/** A stored board row as its readers get it, with its typed document. */
function readBoardRow(row: ArtifactRow): ResultAsync<StoredBoard, ArtifactError> {
  const document = storedBoardDocument(row.content, `board ${row.id}`);
  if (document.isErr()) return errAsync({ kind: 'storage', message: document.error });
  const lastEdit = row.lastEdit ? parseStoredJson(storedEdit, row.lastEdit, 'last edit') : null;
  return okAsync({
    document: document.value,
    board: {
      id: row.id,
      threadId: row.threadId ?? undefined,
      title: row.title,
      version: row.version,
      document: document.value,
      lastEdit: lastEdit?.ok ? lastEdit.value : undefined,
      createdAt: row.createdAt,
    },
  });
}

const toBoard = (row: ArtifactRow) => readBoardRow(row).map(({ board }) => board);

function boardRow(id: string): ResultAsync<ArtifactRow, ArtifactError> {
  return stored(
    db
      .select()
      .from(artifacts)
      .where(and(eq(artifacts.id, id), eq(artifacts.type, 'board'))),
  ).andThen(([row]) => (row ? okAsync(row) : errAsync(notFound())));
}

/** The board a thread's agent may write: the owner's, drawn in that thread. */
function boardOfThread(
  ownerId: string,
  threadId: string,
  boardId: string,
): ResultAsync<ArtifactRow, ArtifactError> {
  return boardRow(boardId).andThen((row) =>
    row.userId === ownerId && row.threadId === threadId ? okAsync(row) : errAsync(notFound()),
  );
}

export interface CreateBoardInput {
  /** The thread's owner, who owns the board. */
  userId: string;
  threadId: string;
  projectId: string | null;
  title: string;
  /** Blocks to start with, as inserts, so each gets an id. */
  blocks?: BoardEdit[];
}

export interface WrittenBoard {
  board: BoardArtifact;
  /** What the last edit wrote: its target and child ids, for the agent's next edit. */
  applied?: Applied;
}

const defaultDeps = (): Omit<BoardDeps, 'events'> => ({
  canViewThread: (userId, threadId) => canUserViewThread(threadId, userId),
  now: () => new Date(),
});

export function createBoardService(overrides: Partial<BoardDeps> & Pick<BoardDeps, 'events'>) {
  const deps: BoardDeps = { ...defaultDeps(), ...overrides };

  function create(input: CreateBoardInput): ResultAsync<WrittenBoard, ArtifactError> {
    const title = input.title.trim();
    if (!title || title.length > BOARD_MAX_TITLE_LENGTH) {
      return errAsync({
        kind: 'invalid',
        message: `A board needs a title of 1 to ${BOARD_MAX_TITLE_LENGTH} characters`,
      });
    }
    const document = initialBoardDocument(input.blocks ?? []);
    if (document.isErr()) return errAsync({ kind: 'invalid', message: document.error });
    const row: ArtifactRow = {
      id: nanoid(),
      userId: input.userId,
      projectId: input.projectId,
      threadId: input.threadId,
      type: 'board',
      title,
      content: JSON.stringify(document.value),
      createdAt: deps.now().toISOString(),
      version: 1,
      lastEdit: null,
    };
    return stored(db.insert(artifacts).values(row))
      .andThen(() => toBoard(row))
      .andThen((board) => {
        audit({
          action: 'artifact.created',
          actorId: input.userId,
          detail: `Board artifact "${title}" created`,
          meta: { artifactId: row.id, projectId: row.projectId, threadId: row.threadId },
        });
        metric('artifacts.board_written', 1, { type: 'sum', attributes: { op: 'create' } });
        return stored(deps.events.created(board, input.userId)).map(() => ({ board }));
      });
  }

  /** One compare-and-set attempt: the edit on top of `row`, written only if `row` is still current. */
  function attempt(
    row: ArtifactRow,
    edit: BoardEdit,
  ): ResultAsync<{ written: boolean; board?: BoardArtifact; applied?: Applied }, ArtifactError> {
    if (row.version >= BOARD_MAX_VERSIONS) {
      return errAsync({
        kind: 'limit',
        message: `A board has at most ${BOARD_MAX_VERSIONS} versions; start a new board`,
      });
    }
    return readBoardRow(row).andThen((current) => {
      const result = applyBoardEdit(current.document, edit);
      if (result.isErr())
        return errAsync<never, ArtifactError>({ kind: 'invalid', message: result.error });
      const { document, summary, applied } = result.value;
      const next: ArtifactRow = {
        ...row,
        content: JSON.stringify(document),
        version: row.version + 1,
        lastEdit: summary ? JSON.stringify(summary) : null,
      };
      return stored(
        db
          .update(artifacts)
          .set({ content: next.content, version: next.version, lastEdit: next.lastEdit })
          .where(and(eq(artifacts.id, row.id), eq(artifacts.version, row.version)))
          .returning({ id: artifacts.id }),
      ).andThen((rows) =>
        rows.length === 0
          ? okAsync({ written: false })
          : toBoard(next).map((board) => ({ written: true, board, applied })),
      );
    });
  }

  /** Apply one edit, from the board's thread, as its owner. */
  function edit(input: {
    userId: string;
    threadId: string;
    boardId: string;
    edit: BoardEdit;
  }): ResultAsync<WrittenBoard, ArtifactError> {
    const once = () =>
      boardOfThread(input.userId, input.threadId, input.boardId).andThen((row) =>
        attempt(row, input.edit),
      );
    return once()
      .andThen((first) => {
        if (first.written) return okAsync(first);
        metric('artifacts.board_edit_race', 1, { type: 'sum' });
        return once();
      })
      .andThen((outcome) => {
        if (!outcome.written || !outcome.board) {
          return errAsync<WrittenBoard, ArtifactError>({
            kind: 'conflict',
            message: 'The board changed twice while this edit was applied; read it and try again',
          });
        }
        const board = outcome.board;
        metric('artifacts.board_written', 1, { type: 'sum', attributes: { op: 'edit' } });
        try {
          deps.events.updated(board, input.userId);
        } catch (error) {
          log.warn('Board update notice failed', { namespace: NS, error: errorMessage(error) });
        }
        return okAsync<WrittenBoard, ArtifactError>({ board, applied: outcome.applied });
      });
  }

  /** The current board, for its thread's agent. */
  function readForThread(input: {
    userId: string;
    threadId: string;
    boardId: string;
  }): ResultAsync<BoardArtifact, ArtifactError> {
    return boardOfThread(input.userId, input.threadId, input.boardId).andThen(toBoard);
  }

  /** The current board, for a person: its owner, or a viewer of its thread. */
  function read(userId: string, boardId: string): ResultAsync<BoardArtifact, ArtifactError> {
    return boardRow(boardId).andThen((row) => {
      if (row.userId === userId) return toBoard(row);
      if (!row.threadId) return errAsync(notFound());
      return stored(deps.canViewThread(userId, row.threadId)).andThen((allowed) =>
        allowed ? toBoard(row) : errAsync(notFound()),
      );
    });
  }

  return { create, edit, readForThread, read };
}

export type BoardService = ReturnType<typeof createBoardService>;
