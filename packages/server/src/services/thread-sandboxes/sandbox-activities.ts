/**
 * @domain subdomain: Thread Sandboxes
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: ThreadSandboxControl, ThreadSandboxStore, ServerActivities
 *
 * Records what funny does to a sandbox on its own (track-funny-actions,
 * design D7): a decorator over `ThreadSandboxControl` for one caller (the
 * idle sweeper, the reconciler, the waker, thread deletion), which knows why
 * it acts. Stopping and waking are recorded only when they fail; destroying
 * a machine is recorded every time. The activity belongs to the sandbox
 * row's owner, read before the operation (a destroy drops the row).
 */
import type { ActivityOrigin } from '@funny/shared';
import { ResultAsync } from 'neverthrow';

import { serverActivities, type ServerActivities } from '../activities/server-activities.js';
import { githubRepoOf } from '../github-app/repo-url.js';
import type { ThreadSandboxControl } from './thread-sandbox-control.js';
import type { ThreadSandboxStore } from './thread-sandbox-store.js';

export type SandboxDestroyReason =
  | 'automation-ended'
  | 'idle'
  | 'thread-deleted'
  | 'reconciled'
  | 'released';

export interface SandboxActivityContext {
  /** Why this caller destroys a machine. */
  destroyReason: SandboxDestroyReason;
  origin: ActivityOrigin;
  store: Pick<ThreadSandboxStore, 'get'>;
  activities?: Pick<ServerActivities, 'recordServerActivity'>;
}

/** The sandbox row's owner and repository, read before the operation. */
interface SandboxOwner {
  id: string;
  repo?: string;
}

type Control = Pick<
  ThreadSandboxControl,
  'stop' | 'resume' | 'destroy' | 'release' | 'retire' | 'recover' | 'abandon'
>;

export function recordingSandboxControl<C extends Partial<Control>>(
  control: C,
  context: SandboxActivityContext,
): C {
  const activities = context.activities ?? serverActivities;

  const ownerOf = async (threadId: string): Promise<SandboxOwner | null> => {
    const row = await context.store.get(threadId);
    if (row.isErr() || !row.value) return null;
    return { id: row.value.userId, repo: githubRepoOf(row.value.repoUrl) ?? undefined };
  };

  /**
   * Reads the row's owner, runs `op`, then records it for that owner (nothing
   * without a row). Recording never fails: a write failure is logged.
   */
  function recorded<T, E extends { message: string }>(
    threadId: string,
    op: () => ResultAsync<T, E>,
    record: (
      owner: SandboxOwner,
      outcome: { ok: true; value: T } | { ok: false; error: E },
    ) => Promise<void>,
  ): ResultAsync<T, E> {
    return new ResultAsync(
      (async () => {
        const owner = await ownerOf(threadId);
        const result = await op();
        if (owner) {
          await record(
            owner,
            result.isOk() ? { ok: true, value: result.value } : { ok: false, error: result.error },
          );
        }
        return result;
      })(),
    );
  }

  const destroyed = (
    threadId: string,
    owner: SandboxOwner,
    outcome: { ok: boolean; error?: string },
    reason: SandboxDestroyReason = context.destroyReason,
  ) =>
    activities.recordServerActivity(
      {
        kind: 'sandbox.destroy',
        userId: owner.id,
        threadId,
        title: 'Destroyed the sandbox',
        // Once the row is gone, only this says where the thread's copy is
        // (`sandbox-backup-cleanup.ts`).
        input: { reason, repo: owner.repo },
        origin: context.origin,
      },
      outcome.ok
        ? { ok: true, effects: [{ effect: 'sandbox-destroyed', target: threadId }] }
        : { ok: false, error: outcome.error ?? 'Failed' },
    );

  const decorated: Partial<Control> = {};
  if (control.stop) {
    const stop = control.stop;
    decorated.stop = (threadId, guard) =>
      recorded(
        threadId,
        () => stop(threadId, guard),
        async (owner, outcome) => {
          // An ephemeral provider destroys the machine instead of stopping it.
          if (outcome.ok && outcome.value !== 'stopped') {
            await destroyed(threadId, owner, { ok: true });
            return;
          }
          await activities.recordServerActivity(
            {
              kind: 'sandbox.stop',
              userId: owner.id,
              threadId,
              title: 'Stop the sandbox',
              input: { reason: context.destroyReason === 'idle' ? 'idle' : 'requested' },
              origin: context.origin,
            },
            outcome.ok ? { ok: true } : { ok: false, error: outcome.error.message },
          );
        },
      );
  }
  if (control.resume) {
    const resume = control.resume;
    decorated.resume = (threadId, signal, options) =>
      recorded(
        threadId,
        () => resume(threadId, signal, options),
        async (owner, outcome) => {
          // It waits for a place: nothing was done to the sandbox.
          if (!outcome.ok && outcome.error.kind === 'refused') return;
          await activities.recordServerActivity(
            {
              kind: 'sandbox.wake',
              userId: owner.id,
              threadId,
              title: 'Wake the sandbox',
              input: {},
              origin: context.origin,
            },
            outcome.ok ? { ok: true } : { ok: false, error: outcome.error.message },
          );
        },
      );
  }
  if (control.destroy) {
    const destroy = control.destroy;
    decorated.destroy = (threadId) =>
      recorded(
        threadId,
        () => destroy(threadId),
        (owner, outcome) =>
          destroyed(
            threadId,
            owner,
            outcome.ok ? { ok: true } : { ok: false, error: outcome.error.message },
          ),
      );
  }
  if (control.release) {
    const release = control.release;
    decorated.release = (threadId) =>
      recorded(
        threadId,
        () => release(threadId),
        async (owner, outcome) => {
          // Nothing to free: nothing was destroyed.
          if (outcome.ok && !outcome.value) return;
          await destroyed(
            threadId,
            owner,
            outcome.ok ? { ok: true } : { ok: false, error: outcome.error.message },
            'released',
          );
        },
      );
  }
  if (control.retire) {
    const retire = control.retire;
    decorated.retire = (threadId) =>
      recorded(
        threadId,
        () => retire(threadId),
        async (owner, outcome) => {
          if (outcome.ok && !outcome.value) return;
          await destroyed(
            threadId,
            owner,
            outcome.ok ? { ok: true } : { ok: false, error: outcome.error.message },
          );
        },
      );
  }
  if (control.abandon) {
    const abandon = control.abandon;
    decorated.abandon = (threadId, reason) =>
      recorded(
        threadId,
        () => abandon(threadId, reason),
        async (owner, outcome) => {
          if (outcome.ok && !outcome.value) return;
          await destroyed(
            threadId,
            owner,
            outcome.ok ? { ok: true } : { ok: false, error: outcome.error.message },
          );
        },
      );
  }
  // SAFETY: decorated sets only the methods control has (each under `if (control.x)`), with Control's signatures.
  return { ...control, ...decorated } as C;
}
