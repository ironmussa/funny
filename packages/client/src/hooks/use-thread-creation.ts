/**
 * Hook that wraps `buildThreadPayload` with the stateful concerns every
 * call-site shared before this refactor: `creating` flag, error toasting,
 * telemetry, and the per-kind `api.create*Thread` call.
 *
 * Call-sites supply `onSuccess(threadId, kind)` so they can branch on the
 * `kind` for navigation / post-creation refreshes (scratch → /scratch/:id,
 * idle → list reload, normal → optional design-aware navigate).
 *
 * NOT responsible for: navigation, design-context awareness, sidebar
 * refresh, `justSubmittedRef`. Those stay at the call-site because they're
 * surface-specific.
 */

import type { Thread } from '@funny/shared';
import { DEFAULT_PROVIDER } from '@funny/shared/models';
import { newThreadId } from '@funny/shared/thread-id';
import { useCallback, useState } from 'react';

import { toast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { createClientLogger } from '@/lib/client-logger';
import { metric, startSpan } from '@/lib/telemetry';
import {
  buildThreadPayload,
  type BuildResult,
  type NormalPayload,
  type SubmitOpts,
  type ThreadKind,
} from '@/lib/thread-payload';
import { toastError } from '@/lib/toast-error';
import { useAuthStore } from '@/stores/auth-store';
import type { OptimisticThreadSeed } from '@/stores/optimistic-thread';
import { type ToolPermission } from '@/stores/settings-store';
import { useThreadStore } from '@/stores/thread-store';

const log = createClientLogger('use-thread-creation');

export interface UseThreadCreationOptions {
  /** Project ID. May be null when isScratch is true. */
  projectId: string | null;
  defaultThreadMode: 'local' | 'worktree';
  toolPermissions: Record<string, ToolPermission>;
  /** Active design context — included in payload when defined. */
  designId?: string;
  /** Forces every submit through the scratch branch. */
  isScratch?: boolean;
  /** Forces idle (e.g. backlog-only screens). */
  forceIdle?: boolean;
  /** Stage to set on idle threads. */
  stage?: 'backlog' | 'planning';
  /**
   * Called after a successful create. `kind` tells the call-site which
   * branch was taken so navigation/refresh logic can differ.
   * Receives the created thread id; the thread object is whatever the
   * specific endpoint returned.
   */
  onSuccess?: (threadId: string, kind: ThreadKind, thread: any) => void | Promise<void>;
  /**
   * Show the thread before the server answers (openspec
   * `optimistic-thread-create`, grid cells only). The hook chooses the id,
   * seeds the unconfirmed thread, and calls `onSeeded` with it before sending.
   * A failed create discards the thread and calls `onFailed`. Idle (backlog)
   * creates stay on the plain path.
   */
  optimistic?: OptimisticCreateHandlers;
}

export interface OptimisticCreateHandlers {
  onSeeded: (threadId: string) => void;
  onFailed: (threadId: string) => void;
}

export interface UseThreadCreationResult {
  creating: boolean;
  /**
   * Submit a new thread. Returns `true` on success, `false` on error
   * (matching the existing PromptInput.onSubmit contract).
   */
  createThread: (prompt: string, opts: SubmitOpts, images?: any[]) => Promise<boolean>;
}

/**
 * Staged files live on the user's runner; a sandbox thread runs on another
 * runner that cannot adopt them.
 */
function rejectsStagedUploads(opts: SubmitOpts): boolean {
  if (!opts.stagedUploads?.length || opts.runtime !== 'sandbox') return false;
  toast.error('Files that are not inlined can only be attached once a sandbox thread has started.');
  return true;
}

function callCreateEndpoint(built: BuildResult, id: string | undefined) {
  if (built.kind === 'scratch') return api.createScratchThread({ ...built.payload, id });
  if (built.kind === 'idle') return api.createIdleThread({ ...built.payload, id });
  return api.createThread({ ...built.payload, id });
}

type SeedPayload = Extract<BuildResult, { kind: 'scratch' | 'normal' }>['payload'];

/** What every unconfirmed thread carries, from either create payload. */
function baseSeed(p: SeedPayload, id: string, userId: string): OptimisticThreadSeed {
  // SAFETY: PromptInput fills provider, model and permission mode from selectors
  // offering only AgentProvider, AgentModel and PermissionMode values; the payload
  // types them as plain strings.
  return {
    id,
    projectId: null,
    userId,
    title: p.title ?? '',
    prompt: p.prompt,
    mode: 'local',
    provider: (p.provider || DEFAULT_PROVIDER) as OptimisticThreadSeed['provider'],
    model: (p.model ?? '') as OptimisticThreadSeed['model'],
    permissionMode: (p.permissionMode ?? 'autoEdit') as OptimisticThreadSeed['permissionMode'],
    images: p.images,
    fileReferences: p.fileReferences,
  };
}

/** The project thread's own fields over the common ones. */
function normalSeed(p: NormalPayload, id: string, userId: string): OptimisticThreadSeed {
  return {
    ...baseSeed(p, id, userId),
    projectId: p.projectId,
    mode: p.mode === 'worktree' ? 'worktree' : 'local',
    // SAFETY: the composer's runtime choice is one of ThreadRuntime's values.
    runtime: p.runtime as OptimisticThreadSeed['runtime'],
    baseBranch: p.baseBranch,
  };
}

/** The unconfirmed thread a create shows from the send onwards (not for idle creates). */
function seedFor(built: BuildResult, id: string, userId: string): OptimisticThreadSeed | null {
  if (built.kind === 'idle') return null;
  if (built.kind === 'normal') return normalSeed(built.payload, id, userId);
  return baseSeed(built.payload, id, userId);
}

/** One create's unconfirmed thread: its id (absent when not optimistic) and how it ends. */
interface OptimisticAttempt {
  id: string | undefined;
  /** The create failed: remove the thread and tell the call-site. */
  fail: () => void;
  /** The server answered with its thread. */
  settle: (created: Thread) => void;
}

const NOT_OPTIMISTIC: OptimisticAttempt = { id: undefined, fail: () => {}, settle: () => {} };

/** Choose the id and seed the thread when the call-site asked for it. */
function beginOptimistic(
  built: BuildResult,
  optimistic: OptimisticCreateHandlers | undefined,
): OptimisticAttempt {
  const userId = useAuthStore.getState().user?.id;
  if (!optimistic || !userId) return NOT_OPTIMISTIC;
  const id = newThreadId();
  const seed = seedFor(built, id, userId);
  if (!seed) return NOT_OPTIMISTIC;
  useThreadStore.getState().seedCreatedThread(seed);
  optimistic.onSeeded(id);
  return {
    id,
    fail: () => {
      useThreadStore.getState().discardCreatedThread(id);
      optimistic.onFailed(id);
    },
    settle: (created) => settleOptimistic(id, created),
  };
}

/** Settle the unconfirmed thread with the server's answer. */
function settleOptimistic(requestedId: string, created: Thread): void {
  const store = useThreadStore.getState();
  // An old runner minted its own id: drop ours, the call-site adopts the returned one.
  if (created.id !== requestedId) {
    store.discardCreatedThread(requestedId);
    return;
  }
  void store.confirmCreatedThread(created);
}

export function useThreadCreation(options: UseThreadCreationOptions): UseThreadCreationResult {
  const [creating, setCreating] = useState(false);
  const {
    projectId,
    isScratch,
    forceIdle,
    stage,
    defaultThreadMode,
    toolPermissions,
    designId,
    onSuccess,
    optimistic,
  } = options;

  const createThread = useCallback(
    async (prompt: string, opts: SubmitOpts, images?: any[]): Promise<boolean> => {
      // Guard inside the hook so call-sites don't all reimplement it.
      if (creating) return false;

      // Capture toolPermissions/designId/stage fresh inside the callback
      // (not the render closure) — avoids stale values when the user toggles
      // permissions mid-compose.
      const built = (() => {
        try {
          return buildThreadPayload({
            projectId,
            prompt,
            opts,
            images,
            isScratch,
            forceIdle,
            stage,
            defaultThreadMode,
            toolPermissions,
            designId,
          });
        } catch (err) {
          log.error('buildThreadPayload threw', {
            error: err instanceof Error ? err.message : String(err),
          });
          return null;
        }
      })();

      if (!built) return false;

      if (rejectsStagedUploads(opts)) return false;

      setCreating(true);
      const span = startSpan('thread.create', {
        attributes: { kind: built.kind, model: opts.model },
      });

      const attempt = beginOptimistic(built, optimistic);

      try {
        const result = await callCreateEndpoint(built, attempt.id);

        if (result.isErr()) {
          attempt.fail();
          toastError(result.error, 'createThread');
          metric('threads.create.error', 1, { type: 'sum', attributes: { kind: built.kind } });
          span.end('ERROR', result.error.message);
          setCreating(false);
          return false;
        }

        metric('threads.create.success', 1, { type: 'sum', attributes: { kind: built.kind } });
        span.end('OK');
        attempt.settle(result.value);

        // Hand off to the call-site BEFORE flipping creating=false so the
        // loader UI stays mounted through any navigation the call-site
        // triggers (avoids a flash of the empty form).
        await onSuccess?.(result.value.id, built.kind, result.value);
        setCreating(false);
        return true;
      } catch (err) {
        log.error('thread create threw', {
          kind: built.kind,
          error: err instanceof Error ? err.message : String(err),
        });
        span.end('ERROR', err instanceof Error ? err.message : String(err));
        attempt.fail();
        setCreating(false);
        return false;
      }
    },
    [
      creating,
      projectId,
      isScratch,
      forceIdle,
      stage,
      defaultThreadMode,
      toolPermissions,
      designId,
      onSuccess,
      optimistic,
    ],
  );

  return { creating, createThread };
}
