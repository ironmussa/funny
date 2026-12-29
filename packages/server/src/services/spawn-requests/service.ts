/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * Spawn requests (openspec spawn-thread-on-another-runner). An agent asked to
 * start a thread in a project its own runner does not serve
 * (`agent-spawn-thread.ts` decided everything else already). A prompt that runs
 * on another machine is close to a command there, so the thread's owner says
 * yes first, on a card that shows the project, the runner and the prompt.
 *
 * Only a browser session answers (the `spawnRequests` tRPC group): there is no
 * path from a runner's data channel to `approve`. Approving starts exactly the
 * stored request, with every access check made again.
 */

import type { SpawnRequestView } from '@funny/shared/contracts/spawn-requests';
import { errorMessage } from '@funny/shared/errors';
import { err, ok, type Result } from 'neverthrow';

import type { AppDatabase } from '../../db/index.js';
import { audit, type AuditAction } from '../../lib/audit.js';
import { log } from '../../lib/logger.js';
import { createSpawnRequestStore, storedSpawnRequestState, type SpawnRequestRow } from './store.js';

/** A request nobody answered ends after a day. */
export const SPAWN_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
/** Requests one thread may have waiting. */
export const SPAWN_REQUEST_MAX_PENDING = 5;
/** Requests one owner's agents may make per hour. */
export const SPAWN_REQUEST_MAX_PER_HOUR = 20;
/** An approved start with no outcome after this long was cut by a server stop. */
export const SPAWN_REQUEST_START_TIMEOUT_MS = 30 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export interface SpawnRequestError {
  kind: 'not-found' | 'limited' | 'conflict' | 'not-started';
  message: string;
}

/** What an agent asked to start, resolved to a project of the owner. */
export interface SpawnAsk {
  threadId: string;
  ownerId: string;
  projectId: string;
  title: string;
  prompt: string;
  mode: SpawnRequestView['mode'];
  model: string;
}

export interface SpawnRequestsDeps {
  db: AppDatabase;
  newId(): string;
  now(): Date;
  projectName(projectId: string): Promise<string | null>;
  /** The name of the owner's runner that would start a thread in the project. */
  runnerName(ownerId: string, projectId: string): Promise<string | null>;
  /** Start the approved thread, checking the owner's access again; its id, or why not. */
  start(ask: SpawnAsk): Promise<Result<string, string>>;
  /** Sends `content` to the asking thread as a follow-up, signed as its owner. */
  postFollowUp(ownerId: string, threadId: string, content: string): Promise<void>;
}

type Outcome = 'started' | 'failed' | 'declined' | 'expired';

const STORED_MODES = ['local', 'worktree', 'sandbox'] as const;

function askOf(row: SpawnRequestRow): SpawnAsk {
  return {
    threadId: row.threadId,
    ownerId: row.userId,
    projectId: row.projectId,
    title: row.title,
    prompt: row.prompt,
    mode: STORED_MODES.find((mode) => mode === row.mode) ?? 'local',
    model: row.model,
  };
}

/** What the agent reads when its request ends. */
function spawnOutcomeFollowUp(
  row: Pick<SpawnRequestRow, 'title' | 'startedThreadId'>,
  outcome: Outcome,
): string {
  const head = `[funny] Your request to start the thread "${row.title}"`;
  switch (outcome) {
    case 'started':
      return (
        `${head} was approved, and it is running (id ${row.startedThreadId}, link ` +
        `/threads?thread=${row.startedThreadId}). It is on another runner, so funny_read_thread ` +
        'cannot read it from here. Your messages to it wait for the user; its messages to you ' +
        'arrive directly.'
      );
    case 'failed':
      return (
        `${head} was approved, but the server stopped while starting it. It may be running: ` +
        'ask the user to check before you ask for it again.'
      );
    case 'declined':
      return `${head} was declined by the user. Do not ask again; go on without it.`;
    case 'expired':
      return `${head} expired unanswered. Ask again only if it is still needed.`;
  }
}

const conflict = {
  kind: 'conflict',
  message: 'This request takes no answer any more.',
} as const satisfies SpawnRequestError;

export function createSpawnRequestsService(deps: SpawnRequestsDeps) {
  const store = createSpawnRequestStore(deps.db);
  const isoAgo = (ms: number) => new Date(deps.now().getTime() - ms).toISOString();

  function record(action: AuditAction, detail: string, row: SpawnRequestRow): void {
    audit({
      action,
      actorId: row.userId,
      detail,
      meta: {
        threadId: row.threadId,
        requestId: row.id,
        projectId: row.projectId,
        startedThreadId: row.startedThreadId,
      },
    });
  }

  /** Tell the agent, without making the owner's click wait for its runner. */
  function tell(row: SpawnRequestRow, outcome: Outcome): void {
    deps.postFollowUp(row.userId, row.threadId, spawnOutcomeFollowUp(row, outcome)).catch((error) =>
      log.warn('Could not tell the agent how its spawn request ended', {
        namespace: 'spawn-requests',
        requestId: row.id,
        threadId: row.threadId,
        error: errorMessage(error),
      }),
    );
  }

  /** End what time ended: unanswered requests, and starts a server stop cut. */
  async function sweep(): Promise<void> {
    for (const row of await store.expireDue(deps.now().toISOString())) {
      record('spawn_request.expired', 'A request to start a thread expired', row);
      tell(row, 'expired');
    }
    for (const row of await store.interruptStale(isoAgo(SPAWN_REQUEST_START_TIMEOUT_MS))) {
      tell(row, 'failed');
    }
  }

  async function viewOf(row: SpawnRequestRow, viewerId: string): Promise<SpawnRequestView> {
    const isOwner = viewerId === row.userId;
    const ask = askOf(row);
    const [projectName, runnerName] = await Promise.all([
      deps.projectName(row.projectId),
      isOwner && ask.mode !== 'sandbox' ? deps.runnerName(row.userId, row.projectId) : null,
    ]);
    return {
      id: row.id,
      threadId: row.threadId,
      projectId: row.projectId,
      projectName: projectName ?? row.projectId,
      runnerName,
      title: row.title,
      prompt: row.prompt,
      mode: ask.mode,
      model: row.model,
      state: storedSpawnRequestState(row.state),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      startedThreadId: row.startedThreadId,
      canAnswer: isOwner && row.state === 'pending',
    };
  }

  async function find(
    threadId: string,
    requestId: string,
  ): Promise<Result<SpawnRequestRow, SpawnRequestError>> {
    await sweep();
    const row = await store.find(threadId, requestId);
    return row ? ok(row) : err({ kind: 'not-found', message: 'Spawn request not found' });
  }

  /** Move the owner's request by the owner's answer, once. */
  async function answered(
    userId: string,
    threadId: string,
    requestId: string,
    event: 'approve' | 'decline',
  ): Promise<Result<SpawnRequestRow, SpawnRequestError>> {
    const found = await find(threadId, requestId);
    if (found.isErr()) return found;
    if (found.value.userId !== userId) {
      return err({ kind: 'not-found', message: 'Spawn request not found' });
    }
    const moved = await store.moveOne(requestId, event, { answeredAt: deps.now().toISOString() });
    return moved ? ok(moved) : err(conflict);
  }

  async function create(ask: SpawnAsk): Promise<Result<string, SpawnRequestError>> {
    await sweep();
    const pending = await store.pendingOf(ask.threadId);
    // The agent asks for the same thing again: the card it already has.
    const same = pending.find(
      (row) =>
        row.projectId === ask.projectId &&
        row.title === ask.title &&
        row.prompt === ask.prompt &&
        row.mode === ask.mode &&
        row.model === ask.model,
    );
    if (same) return ok(same.id);
    if (pending.length >= SPAWN_REQUEST_MAX_PENDING) {
      return err({
        kind: 'limited',
        message: `This thread already has ${pending.length} requests to start threads waiting for the user.`,
      });
    }
    if ((await store.createdSince(ask.ownerId, isoAgo(HOUR_MS))) >= SPAWN_REQUEST_MAX_PER_HOUR) {
      return err({
        kind: 'limited',
        message: `Your agents may ask for ${SPAWN_REQUEST_MAX_PER_HOUR} threads on other runners per hour.`,
      });
    }
    const now = deps.now();
    const { ownerId, ...asked } = ask;
    const row: SpawnRequestRow = {
      ...asked,
      id: deps.newId(),
      userId: ownerId,
      state: 'pending',
      startedThreadId: null,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SPAWN_REQUEST_TTL_MS).toISOString(),
      answeredAt: null,
    };
    await store.insert(row);
    record('spawn_request.created', 'An agent asked to start a thread on another runner', row);
    return ok(row.id);
  }

  // The limits are counted and the row inserted as two steps: one turn's
  // parallel calls would all pass. Asks run one at a time in this process.
  let createTail: Promise<unknown> = Promise.resolve();

  return {
    sweep,

    /** An agent asks; the request's id. */
    create(ask: SpawnAsk): Promise<Result<string, SpawnRequestError>> {
      const run = createTail.then(() => create(ask));
      createTail = run.catch(() => undefined);
      return run;
    },

    /** One request as `viewerId` sees it (the procedure authorized the thread). */
    async get(
      viewerId: string,
      threadId: string,
      requestId: string,
    ): Promise<Result<SpawnRequestView, SpawnRequestError>> {
      const found = await find(threadId, requestId);
      return found.isErr() ? err(found.error) : ok(await viewOf(found.value, viewerId));
    },

    /** The owner approves: the stored request starts, or stays open with why it did not. */
    async approve(
      userId: string,
      threadId: string,
      requestId: string,
    ): Promise<Result<SpawnRequestView, SpawnRequestError>> {
      const approved = await answered(userId, threadId, requestId, 'approve');
      if (approved.isErr()) return err(approved.error);
      const row = approved.value;
      record('spawn_request.approved', 'The owner approved a thread on another runner', row);
      const started = await deps.start(askOf(row));
      if (started.isErr()) {
        await store.moveOne(row.id, 'reopen', { answeredAt: null });
        return err({ kind: 'not-started', message: started.error });
      }
      const done = await store.moveOne(row.id, 'start', { startedThreadId: started.value });
      if (!done) return err(conflict);
      tell(done, 'started');
      return ok(await viewOf(done, userId));
    },

    async decline(
      userId: string,
      threadId: string,
      requestId: string,
    ): Promise<Result<SpawnRequestView, SpawnRequestError>> {
      const declined = await answered(userId, threadId, requestId, 'decline');
      if (declined.isErr()) return err(declined.error);
      record(
        'spawn_request.declined',
        'The owner declined a thread on another runner',
        declined.value,
      );
      tell(declined.value, 'declined');
      return ok(await viewOf(declined.value, userId));
    },

    /** The asking thread was archived or deleted: nothing of it starts any more. */
    cancelForThread: (threadId: string) => store.cancelForThread(threadId),
  };
}
