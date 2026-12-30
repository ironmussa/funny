/**
 * @domain subdomain: Projects
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 *
 * Secret requests (openspec agent-secret-requests). An agent asks its
 * thread's owner for a credential (`create`, from the runner); the owner
 * answers or declines on a private card (`answer` / `decline`, from the
 * browser); the agent learns only the outcome, as a follow-up. A `secret`
 * answer becomes one of the owner's project secrets; a `file` answer is kept
 * encrypted until the thread's runner takes it (`takeFiles`), then wiped.
 *
 * An agent may also ask to DELETE a project secret (`askDeletion`): a request
 * whose `delivery` is `SECRET_DELETION` and whose `shared` names the scope. Only
 * the owner's `approveDeletion` deletes it, with the owner's access at that time.
 *
 * No method returns a value except `takeFiles`, which answers only the
 * thread's own runner (the owner's, or the thread's sandbox), once per value.
 */
import type { ProjectSecretSummary } from '@funny/shared/contracts/project-secrets';
import {
  SECRET_DELETION,
  SECRET_FILE_TTL_MS,
  SECRET_REQUEST_DELIVERIES,
  SECRET_REQUEST_MAX_PENDING_PER_THREAD,
  SECRET_REQUEST_MAX_PER_HOUR,
  SECRET_REQUEST_REASON_MAX_LENGTH,
  SECRET_REQUEST_TTL_MS,
  type SecretRequestView,
} from '@funny/shared/contracts/secret-requests';
import { errorMessage } from '@funny/shared/errors';
import {
  secretNameMessage,
  secretValueMessage,
  validateSecretName,
  validateSecretValue,
} from '@funny/shared/project-secrets';
import type { SecretFileValue } from '@funny/shared/runner-data-operations';
import { ResultAsync, errAsync, okAsync } from 'neverthrow';

import type { AppDatabase } from '../../db/index.js';
import { audit, type AuditMeta } from '../../lib/audit.js';
import type * as keyring from '../../lib/crypto.js';
import { log } from '../../lib/logger.js';
import type { ProjectSecretError, SetProjectSecret } from '../project-secrets.js';
import {
  createSecretRequestStore,
  storedState,
  type SecretRequestRow as Row,
  type SecretRequestStore,
  type SecretRequestThread as ThreadFacts,
} from './store.js';

export type SecretRequestError =
  /** The request or its thread is not the caller's (or does not exist). */
  | { kind: 'not-found'; message: string }
  /** Refused: a runner outside the thread's scope, a read-only thread, … */
  | { kind: 'refused'; message: string }
  | { kind: 'invalid'; message: string }
  /** A limit was reached. */
  | { kind: 'limited'; message: string }
  /** Answered, declined, expired or cancelled already. */
  | { kind: 'conflict'; message: string }
  | { kind: 'forbidden'; message: string }
  | { kind: 'storage'; message: string };

export interface SecretRequestsDeps {
  db: AppDatabase;
  newId: () => string;
  now: () => Date;
  crypto: Pick<typeof keyring, 'encrypt' | 'decrypt'>;
  sandboxThreadOfRunner: (runnerId: string) => Promise<string | null>;
  /** Saves a project secret with the same checks as the settings screen. */
  setProjectSecret: (
    userId: string,
    input: SetProjectSecret,
  ) => ResultAsync<ProjectSecretSummary, ProjectSecretError>;
  /** Deletes a project secret with the same checks as the settings screen. */
  removeProjectSecret: (
    userId: string,
    target: { projectId: string; scope: 'project' | 'user'; name: string; threadId: string },
  ) => ResultAsync<void, ProjectSecretError>;
  /** Whether `userId` may change the project's shared secrets. */
  canManageProject: (userId: string, projectId: string) => Promise<boolean>;
  /** Sends `content` to the thread as a follow-up, signed as its owner. */
  postFollowUp: (ownerId: string, threadId: string, content: string) => Promise<void>;
}

interface Context {
  deps: SecretRequestsDeps;
  store: SecretRequestStore;
}

interface RunnerAsk {
  threadId: string;
  runnerId: string;
  runnerOwnerId: string;
}

export interface SecretAnswer {
  threadId: string;
  requestId: string;
  value: string;
  shared?: boolean;
  allowInSandbox?: boolean;
}

const notFound: SecretRequestError = { kind: 'not-found', message: 'Secret request not found' };

const fail = <T>(error: SecretRequestError) => errAsync<T, SecretRequestError>(error);

function isDelivery(value: string): boolean {
  return SECRET_REQUEST_DELIVERIES.some((delivery) => delivery === value);
}

/** What the agent reads when the request ends; never the value. */
export function outcomeFollowUp(
  row: Pick<Row, 'id' | 'name' | 'delivery' | 'shared'>,
  outcome: 'delivered' | 'declined' | 'expired',
): string {
  if (row.delivery === SECRET_DELETION) return deletionFollowUp(row, outcome);
  const head = `[funny] Your secret request for ${row.name}`;
  if (outcome === 'declined') {
    return (
      `${head} was declined by the user. Do not ask for it in the chat or another way; ` +
      'say what is blocked and go on without it.'
    );
  }
  if (outcome === 'expired') {
    return (
      `${head} expired unanswered. Do not ask for it in the chat; ask again with ` +
      'funny_request_secret only if it is still needed.'
    );
  }
  if (row.delivery === 'file') {
    return (
      `${head} was answered. The value is in the file "$FUNNY_SECRET_FILES_DIR/${row.id}" ` +
      'for 24 hours. Read it only inside the command that needs it, for example ' +
      `tool --token "$(cat "$FUNNY_SECRET_FILES_DIR/${row.id}")". Never print it, copy it ` +
      'or write it anywhere else.'
    );
  }
  const scope = row.shared ? 'a shared project secret' : 'a personal project secret';
  return (
    `${head} was answered and saved as ${scope}. It is in your environment as $${row.name} ` +
    'from this message on. Use it by name; never print it.'
  );
}

function deletionFollowUp(
  row: Pick<Row, 'name' | 'shared'>,
  outcome: 'delivered' | 'declined' | 'expired',
): string {
  const head = `[funny] Your request to delete the ${row.shared ? 'shared' : 'personal'} project secret ${row.name}`;
  if (outcome === 'declined') {
    return `${head} was declined by the user: it was not deleted. Do not ask again.`;
  }
  if (outcome === 'expired') {
    return `${head} expired unanswered: it was not deleted. Ask again only if the user still wants it.`;
  }
  return `${head} was approved: it is deleted.`;
}

/** The reason as the card and the secret's description keep it: one line, bounded. */
function cleanReason(reason: string): string {
  return reason.replace(/\s+/g, ' ').trim().slice(0, SECRET_REQUEST_REASON_MAX_LENGTH);
}

function validateRequest(
  input: { name: string; reason: string; delivery: string },
  projectId: string | null,
): SecretRequestError | null {
  const nameProblem = validateSecretName(input.name);
  if (nameProblem) return { kind: 'invalid', message: secretNameMessage(nameProblem) };
  if (!cleanReason(input.reason)) {
    return { kind: 'invalid', message: 'Say why you need the secret: the user reads it.' };
  }
  if (!isDelivery(input.delivery)) {
    return { kind: 'invalid', message: 'The delivery is `secret` or `file`.' };
  }
  if (input.delivery === 'secret' && !projectId) {
    return {
      kind: 'invalid',
      message: 'A thread without a project cannot keep project secrets: use delivery `file`.',
    };
  }
  return null;
}

/** Refuse a runner request, with an audit record naming the runner. */
function refuse<T>(reason: string, actorId: string, meta: AuditMeta) {
  audit({
    action: 'secret_request.refused',
    actorId,
    detail: `Secret request refused: ${reason}`,
    meta,
  });
  return fail<T>({ kind: 'refused', message: reason });
}

/**
 * The thread the runner asks about, when the runner may act for it: the
 * thread's own sandbox runner, or a runner of the thread's owner (the data
 * scope already checked the project).
 */
function threadForRunner(ctx: Context, ask: RunnerAsk) {
  const meta = { threadId: ask.threadId, runnerId: ask.runnerId };
  return ctx.store
    .thread(ask.threadId)
    .mapErr((e): SecretRequestError => e)
    .andThen((thread) => {
      if (!thread) return refuse<ThreadFacts>('thread not found', ask.runnerOwnerId, meta);
      return ResultAsync.fromSafePromise(ctx.deps.sandboxThreadOfRunner(ask.runnerId)).andThen(
        (bound) => {
          const serves = bound !== null ? bound === thread.id : thread.userId === ask.runnerOwnerId;
          return serves
            ? okAsync<ThreadFacts, SecretRequestError>(thread)
            : refuse<ThreadFacts>('runner does not serve this thread', ask.runnerOwnerId, meta);
        },
      );
    });
}

function followUp(ctx: Context, row: Row, outcome: 'delivered' | 'declined' | 'expired') {
  void ctx.deps
    .postFollowUp(row.userId, row.threadId, outcomeFollowUp(row, outcome))
    .catch((error) =>
      log.warn('Could not tell the agent how its secret request ended', {
        namespace: 'secret-requests',
        requestId: row.id,
        threadId: row.threadId,
        error: errorMessage(error),
      }),
    );
}

function expireDue(ctx: Context, threadId?: string): ResultAsync<number, SecretRequestError> {
  return ctx.store.expireDue(threadId).map((rows) => {
    for (const row of rows) {
      audit({
        action: 'secret_request.expired',
        actorId: row.userId,
        detail: `Secret request for ${row.name} expired`,
        meta: { threadId: row.threadId, requestId: row.id, secretName: row.name },
      });
      followUp(ctx, row, 'expired');
    }
    return rows.length;
  });
}

/**
 * The agent asked for `name` again with the other delivery: `latest` replaces
 * the thread's other pending requests for it, so only one card per name is
 * open and none expires later telling the agent a secret is missing. Silent
 * for the agent; a failure is logged and does not undo the new request.
 */
function cancelSiblings(ctx: Context, latest: Row): ResultAsync<void, SecretRequestError> {
  return ctx.store
    .cancelSiblings(latest.threadId, latest.name, latest.id)
    .map((rows) => {
      for (const row of rows) {
        audit({
          action: 'secret_request.superseded',
          actorId: row.userId,
          detail: `Secret request for ${row.name} replaced by a newer request for it`,
          meta: {
            threadId: row.threadId,
            requestId: row.id,
            replacedByRequestId: latest.id,
            secretName: row.name,
          },
        });
      }
    })
    .orElse((error) => {
      log.warn('Could not cancel the requests a newer secret request replaces', {
        namespace: 'secret-requests',
        requestId: latest.id,
        threadId: latest.threadId,
        error: error.message,
      });
      return okAsync<void, SecretRequestError>(undefined);
    });
}

function checkLimits(ctx: Context, thread: ThreadFacts): ResultAsync<void, SecretRequestError> {
  const hourAgo = new Date(ctx.deps.now().getTime() - 60 * 60 * 1000).toISOString();
  return expireDue(ctx, thread.id)
    .andThen(() => ctx.store.countPending(thread.id))
    .andThen((pending) =>
      pending >= SECRET_REQUEST_MAX_PENDING_PER_THREAD
        ? fail<number>({
            kind: 'limited',
            message: `This thread already has ${pending} secret requests waiting for an answer.`,
          })
        : ctx.store.countSince(thread.userId, hourAgo),
    )
    .andThen((lastHour) =>
      lastHour >= SECRET_REQUEST_MAX_PER_HOUR
        ? fail<void>({
            kind: 'limited',
            message: `At most ${SECRET_REQUEST_MAX_PER_HOUR} secret requests an hour.`,
          })
        : okAsync<void, SecretRequestError>(undefined),
    );
}

function viewDelivery(stored: string): SecretRequestView['delivery'] {
  return stored === 'file' || stored === SECRET_DELETION ? stored : 'secret';
}

/** A request as `viewerId` sees it on the card. */
function view(ctx: Context, row: Row, viewerId: string, thread: ThreadFacts) {
  const isOwner = viewerId === row.userId;
  const pending = row.state === 'pending';
  const asksSecret = isOwner && pending && row.delivery === 'secret' && !!row.projectId;
  const projectId = row.projectId ?? '';
  return ResultAsync.combine([
    asksSecret
      ? ResultAsync.fromSafePromise(ctx.deps.canManageProject(viewerId, projectId))
      : okAsync(false),
    asksSecret ? ctx.store.hasPersonalSecret(projectId, row.userId, row.name) : okAsync(false),
  ])
    .mapErr((e): SecretRequestError => e)
    .map(([canShare, replacesPersonal]): SecretRequestView => ({
      id: row.id,
      threadId: row.threadId,
      name: row.name,
      reason: row.reason,
      delivery: viewDelivery(row.delivery),
      state: storedState(row.state),
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      answeredAt: row.answeredAt,
      shared: row.shared === 1,
      canAnswer: isOwner && pending,
      canShare,
      sandbox: thread.runtime === 'sandbox',
      replacesPersonal,
    }));
}

/** The request `requestId` of `threadId`, with its thread, when `userId` owns it. */
function ownedRequest(ctx: Context, userId: string, threadId: string, requestId: string) {
  return ResultAsync.combine([ctx.store.thread(threadId), ctx.store.request(threadId, requestId)])
    .mapErr((e): SecretRequestError => e)
    .andThen(([thread, row]) =>
      thread && row && row.userId === userId
        ? okAsync<{ thread: ThreadFacts; row: Row }, SecretRequestError>({ thread, row })
        : fail<{ thread: ThreadFacts; row: Row }>(notFound),
    );
}

/** A `secret` answer: save the project secret, then mark the request delivered. */
function saveAsProjectSecret(
  ctx: Context,
  userId: string,
  saved: Row,
  value: string,
): ResultAsync<Row, SecretRequestError> {
  const reopen = (error: SecretRequestError) =>
    ctx.store
      .transition(saved.id, 'reopen', { answeredAt: null })
      .mapErr((e): SecretRequestError => e)
      .andThen(() => fail<Row>(error));
  if (!saved.projectId) return reopen({ kind: 'invalid', message: 'This thread has no project.' });
  return ctx.deps
    .setProjectSecret(userId, {
      projectId: saved.projectId,
      scope: saved.shared === 1 ? 'project' : 'user',
      name: saved.name,
      value,
      allowInSandbox: saved.allowInSandbox === 1,
      description: saved.reason,
    })
    .orElse((error) =>
      // The request stays open so the owner can answer again.
      reopen(
        error.kind === 'storage'
          ? { kind: 'storage', message: error.message }
          : { kind: error.kind, message: error.message },
      ),
    )
    .andThen(() =>
      ctx.store
        .transition(saved.id, 'deliver', { deliveredAt: ctx.deps.now().toISOString() })
        .mapErr((e): SecretRequestError => e),
    )
    .andThen((delivered) =>
      delivered
        ? okAsync<Row, SecretRequestError>(delivered)
        : fail<Row>({
            kind: 'conflict',
            message: 'The request was cancelled while it was being saved.',
          }),
    );
}

function answer(ctx: Context, userId: string, input: SecretAnswer) {
  const valueProblem = validateSecretValue(input.value);
  if (valueProblem)
    return fail<SecretRequestView>({ kind: 'invalid', message: secretValueMessage(valueProblem) });
  return expireDue(ctx, input.threadId)
    .andThen(() => ownedRequest(ctx, userId, input.threadId, input.requestId))
    .andThen(({ row, thread }) => {
      if (row.delivery === SECRET_DELETION) {
        return fail<SecretRequestView>({
          kind: 'invalid',
          message: 'This request asks to delete a secret: it takes no value.',
        });
      }
      const asSecret = row.delivery === 'secret';
      const shared = asSecret && !!input.shared;
      return ctx.store
        .transition(row.id, 'answer', {
          answeredAt: ctx.deps.now().toISOString(),
          shared: shared ? 1 : 0,
          allowInSandbox: asSecret && input.allowInSandbox ? 1 : 0,
          ciphertext: asSecret ? null : ctx.deps.crypto.encrypt(input.value),
        })
        .mapErr((e): SecretRequestError => e)
        .andThen((saved) => {
          if (!saved) {
            return fail<Row>({
              kind: 'conflict',
              message: 'This request takes no answer any more.',
            });
          }
          audit({
            action: 'secret_request.answered',
            actorId: userId,
            detail: `Secret request for ${saved.name} answered`,
            meta: {
              threadId: saved.threadId,
              requestId: saved.id,
              secretName: saved.name,
              delivery: saved.delivery,
              shared,
            },
          });
          return asSecret
            ? saveAsProjectSecret(ctx, userId, saved, input.value)
            : okAsync<Row, SecretRequestError>(saved);
        })
        .andThen((done) => {
          followUp(ctx, done, 'delivered');
          return view(ctx, done, userId, thread);
        });
    });
}

/** The owner approves a deletion: claim the request, delete the secret, close it. */
function approveDeletion(ctx: Context, userId: string, threadId: string, requestId: string) {
  const over: SecretRequestError = {
    kind: 'conflict',
    message: 'This request takes no answer any more.',
  };
  const answeredAt = ctx.deps.now().toISOString();
  return expireDue(ctx, threadId)
    .andThen(() => ownedRequest(ctx, userId, threadId, requestId))
    .andThen(({ row, thread }) => {
      const { projectId } = row;
      if (row.delivery !== SECRET_DELETION || !projectId) {
        return fail<SecretRequestView>({
          kind: 'invalid',
          message: 'This request does not ask to delete a secret.',
        });
      }
      return ctx.store
        .transition(row.id, 'answer', { answeredAt })
        .mapErr((e): SecretRequestError => e)
        .andThen((claimed) =>
          claimed ? okAsync<Row, SecretRequestError>(claimed) : fail<Row>(over),
        )
        .andThen((claimed) =>
          ctx.deps
            .removeProjectSecret(userId, {
              projectId,
              scope: claimed.shared === 1 ? 'project' : 'user',
              name: claimed.name,
              threadId,
            })
            .orElse((error) =>
              // Nothing was deleted: the owner can approve again, or decline.
              ctx.store
                .transition(claimed.id, 'reopen', { answeredAt: null })
                .mapErr((e): SecretRequestError => e)
                .andThen(() => fail<void>({ kind: error.kind, message: error.message })),
            ),
        )
        .andThen(() =>
          ctx.store
            .transition(row.id, 'deliver', { deliveredAt: ctx.deps.now().toISOString() })
            .mapErr((e): SecretRequestError => e),
        )
        .andThen((done) => {
          // Archiving the thread meanwhile may have closed the row: the secret is deleted all the same.
          const ended: Row = done ?? { ...row, state: 'cancelled', answeredAt };
          if (done) followUp(ctx, done, 'delivered');
          return view(ctx, ended, userId, thread);
        });
    });
}

function decline(ctx: Context, userId: string, threadId: string, requestId: string) {
  return ownedRequest(ctx, userId, threadId, requestId).andThen(({ row, thread }) =>
    ctx.store
      .transition(row.id, 'decline', { answeredAt: ctx.deps.now().toISOString() })
      .mapErr((e): SecretRequestError => e)
      .andThen((declined) => {
        if (!declined) {
          return fail<SecretRequestView>({
            kind: 'conflict',
            message: 'This request takes no answer any more.',
          });
        }
        audit({
          action: 'secret_request.declined',
          actorId: userId,
          detail: `Secret request for ${declined.name} declined`,
          meta: { threadId, requestId, secretName: declined.name },
        });
        followUp(ctx, declined, 'declined');
        return view(ctx, declined, userId, thread);
      }),
  );
}

function create(
  ctx: Context,
  input: RunnerAsk & { name: string; reason: string; delivery: string },
) {
  const meta = { threadId: input.threadId, runnerId: input.runnerId, secretName: input.name };
  return threadForRunner(ctx, input)
    .andThen((thread) => {
      if (thread.readOnly === 1)
        return refuse<ThreadFacts>('read-only thread', input.runnerOwnerId, meta);
      if (thread.archived === 1)
        return refuse<ThreadFacts>('archived thread', input.runnerOwnerId, meta);
      const problem = validateRequest(input, thread.projectId);
      return problem
        ? fail<ThreadFacts>(problem)
        : okAsync<ThreadFacts, SecretRequestError>(thread);
    })
    .andThen((thread) =>
      liveFile(ctx, thread, input).andThen((live) =>
        live
          ? okAsync<Row, SecretRequestError>(live)
          : reaskPending(ctx, thread, input).andThen((reused) =>
              reused
                ? okAsync<Row, SecretRequestError>(reused)
                : insertNew(ctx, thread, input).andThen((row) =>
                    cancelSiblings(ctx, row).map(() => row),
                  ),
            ),
      ),
    );
}

interface DeletionAsk {
  /** A thread `agent-secret-deletion.ts` authorized. */
  threadId: string;
  name: string;
  scope: 'project' | 'user';
  reason: string;
}

/** The agent asks to delete a project secret: a pending request, asked again or new. */
function askDeletion(ctx: Context, ask: DeletionAsk): ResultAsync<Row, SecretRequestError> {
  if (!cleanReason(ask.reason)) {
    return fail<Row>({
      kind: 'invalid',
      message: 'Say why the secret should be deleted: the user reads it.',
    });
  }
  const input = { ...ask, delivery: SECRET_DELETION, shared: ask.scope === 'project' ? 1 : 0 };
  return ctx.store
    .thread(ask.threadId)
    .mapErr((e): SecretRequestError => e)
    .andThen((thread) =>
      thread && thread.archived !== 1
        ? okAsync<ThreadFacts, SecretRequestError>(thread)
        : fail<ThreadFacts>({ kind: 'refused', message: 'This thread is archived.' }),
    )
    .andThen((thread) =>
      reaskPending(ctx, thread, input).andThen((reused) =>
        reused
          ? okAsync<Row, SecretRequestError>(reused)
          : insertNew(ctx, thread, input).andThen((row) => cancelSiblings(ctx, row).map(() => row)),
      ),
    );
}

/**
 * Whether `create` answered with a `file` the owner already gave (its row is
 * `saved` or `delivered`) instead of a request waiting on a card (`pending`).
 */
export function isExistingFile(row: Pick<Row, 'state'>): boolean {
  return row.state === 'saved' || row.state === 'delivered';
}

/** When an existing file goes: its lifetime from the hand-over (or the answer, before it). */
export function fileExpiresAt(row: Pick<Row, 'answeredAt' | 'deliveredAt'>): string | null {
  const from = row.deliveredAt ?? row.answeredAt;
  return from ? new Date(new Date(from).getTime() + SECRET_FILE_TTL_MS).toISOString() : null;
}

/**
 * The agent asks with delivery `file` for a name the owner already answered
 * that way, and the file is still live (often because the answer's message
 * left its context): that request, so no second card asks the owner again.
 * It does not count toward the limits.
 */
function liveFile(
  ctx: Context,
  thread: ThreadFacts,
  input: { name: string; delivery: string },
): ResultAsync<Row | null, SecretRequestError> {
  if (input.delivery !== 'file') return okAsync<Row | null, SecretRequestError>(null);
  return ctx.store
    .liveFileNamed(thread.id, input.name)
    .mapErr((e): SecretRequestError => e)
    .map((row) => {
      if (!row) return null;
      audit({
        action: 'secret_request.file_reused',
        actorId: thread.userId,
        detail: `An agent asked again for the secret ${row.name}; its live file was reused`,
        meta: { threadId: row.threadId, requestId: row.id, secretName: row.name },
      });
      return row;
    });
}

/**
 * The agent asks again for a secret it already asked for and the owner has
 * not answered (often because it did not see the card): the same request,
 * with the new reason and a fresh expiry, instead of a second one. Its card
 * shows again in the new message, and it does not count toward the limits.
 */
function reaskPending(
  ctx: Context,
  thread: ThreadFacts,
  input: { name: string; reason: string; delivery: string; shared?: number },
): ResultAsync<Row | null, SecretRequestError> {
  return expireDue(ctx, thread.id)
    .andThen(() => ctx.store.pendingNamed(thread.id, input.name, input.delivery))
    .andThen((pending) => {
      // A deletion names a scope: the card the owner reads never changes to the other one.
      if (!pending || pending.shared !== (input.shared ?? 0)) {
        return okAsync<Row | null, SecretRequestError>(null);
      }
      const expiresAt = new Date(ctx.deps.now().getTime() + SECRET_REQUEST_TTL_MS).toISOString();
      return ctx.store
        .renew(pending.id, { reason: cleanReason(input.reason), expiresAt })
        .mapErr((e): SecretRequestError => e)
        .map((row) => {
          if (row) {
            audit({
              action: 'secret_request.reasked',
              actorId: thread.userId,
              detail: `An agent asked again for the secret ${row.name}`,
              meta: { threadId: row.threadId, requestId: row.id, secretName: row.name },
            });
          }
          return row;
        });
    });
}

function insertNew(
  ctx: Context,
  thread: ThreadFacts,
  input: { threadId: string; name: string; reason: string; delivery: string; shared?: number },
) {
  return checkLimits(ctx, thread).andThen(() => {
    const now = ctx.deps.now();
    return ctx.store
      .insert({
        id: ctx.deps.newId(),
        threadId: input.threadId,
        userId: thread.userId,
        projectId: thread.projectId || null,
        name: input.name,
        reason: cleanReason(input.reason),
        delivery: input.delivery,
        state: 'pending',
        ciphertext: null,
        shared: input.shared ?? 0,
        allowInSandbox: 0,
        expiresAt: new Date(now.getTime() + SECRET_REQUEST_TTL_MS).toISOString(),
        createdAt: now.toISOString(),
        answeredAt: null,
        deliveredAt: null,
      })
      .mapErr((e): SecretRequestError => e)
      .map((row) => {
        audit({
          action: 'secret_request.created',
          actorId: thread.userId,
          detail: `An agent asked for the secret ${row.name}`,
          meta: {
            threadId: row.threadId,
            requestId: row.id,
            secretName: row.name,
            delivery: row.delivery,
          },
        });
        return row;
      });
  });
}

/** Hand the thread's answered `file` values to its runner, each once. */
function takeFiles(
  ctx: Context,
  ask: RunnerAsk,
): ResultAsync<SecretFileValue[], SecretRequestError> {
  return threadForRunner(ctx, ask)
    .andThen(() => ctx.store.savedFiles(ask.threadId).mapErr((e): SecretRequestError => e))
    .andThen((rows) =>
      ResultAsync.combine(
        rows.map((row) => {
          const value = row.ciphertext ? ctx.deps.crypto.decrypt(row.ciphertext) : null;
          return ctx.store.takeSaved(row.id).map((taken): SecretFileValue | null => {
            if (!taken || value === null) return null;
            audit({
              action: 'secret_request.delivered',
              actorId: row.userId,
              detail: `Secret ${row.name} handed to the thread's runner as a file`,
              meta: {
                threadId: ask.threadId,
                requestId: row.id,
                runnerId: ask.runnerId,
                secretName: row.name,
              },
            });
            return { requestId: row.id, name: row.name, value };
          });
        }),
      ).mapErr((e): SecretRequestError => e),
    )
    .map((files) => files.filter((file): file is SecretFileValue => file !== null));
}

export function createSecretRequestsService(deps: SecretRequestsDeps) {
  const ctx: Context = { deps, store: createSecretRequestStore(deps) };
  // `create` checks the limits and the pending rows, then inserts and cancels
  // the name's siblings: two parallel asks for one name would cancel each
  // other, and parallel asks would pass the limits. Asks run one at a time.
  let createTail: Promise<unknown> = Promise.resolve();
  const oneAskAtATime = (ask: () => ResultAsync<Row, SecretRequestError>) => {
    const run = createTail.then(ask);
    createTail = run.catch(() => undefined);
    return new ResultAsync(run);
  };
  return {
    expireDue: (threadId?: string) => expireDue(ctx, threadId),
    wipeUntaken: () => ctx.store.wipeUntaken().mapErr((e): SecretRequestError => e),
    /** An agent asks (through its runner) for a secret. */
    create: (input: Parameters<typeof create>[1]) => oneAskAtATime(() => create(ctx, input)),
    /** An agent asks to delete a project secret; the caller authorized its thread. */
    askDeletion: (ask: DeletionAsk) => oneAskAtATime(() => askDeletion(ctx, ask)),
    /** One request as `viewerId` sees it on the card (the procedure authorized the thread). */
    get: (viewerId: string, threadId: string, requestId: string) =>
      expireDue(ctx, threadId)
        .andThen(() =>
          ResultAsync.combine([
            ctx.store.thread(threadId),
            ctx.store.request(threadId, requestId),
          ]).mapErr((e): SecretRequestError => e),
        )
        .andThen(([thread, row]) =>
          thread && row ? view(ctx, row, viewerId, thread) : fail<SecretRequestView>(notFound),
        ),
    /** The thread owner answers. The value is stored encrypted or saved as a project secret. */
    answer: (userId: string, input: SecretAnswer) => answer(ctx, userId, input),
    /** The thread owner approves deleting the secret a request names. */
    approveDeletion: (userId: string, threadId: string, requestId: string) =>
      approveDeletion(ctx, userId, threadId, requestId),
    /** The thread owner declines. */
    decline: (userId: string, threadId: string, requestId: string) =>
      decline(ctx, userId, threadId, requestId),
    takeFiles: (ask: RunnerAsk) => takeFiles(ctx, ask),
    /** The thread was archived or deleted: no request of it is answered or delivered any more. */
    cancelForThread: (threadId: string) =>
      ctx.store.cancelForThread(threadId).mapErr((e): SecretRequestError => e),
  };
}

export type SecretRequestsService = ReturnType<typeof createSecretRequestsService>;
